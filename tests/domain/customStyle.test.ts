import { describe, expect, it } from 'vitest';
import {
  DomainError,
  LINE_GSD_BODY,
  LINE_GSD_BRA,
  LINE_GSD_BRIEF,
  addSpareMachineToLine,
  buildCustomGsdLine,
  parseGsdPasteText,
  rebalance,
  removeSpareMachineFromLine,
  simulateShift,
  validateLine,
} from '../../src/domain';

describe('customStyle', () => {
  it('parses tab-separated 4-column rows (skipping header) and 3-column CSV rows', () => {
    const tsv = [
      'SQ\tOperation\tM/C\tSMV',
      '1\tJoin shoulders\tOL2N\t0.32',
      '2\tAttach collar\tSNLS\t0.58',
      '3\tClose side seams\tOL2N\t0.44',
    ].join('\n');
    const parsedTsv = parseGsdPasteText(tsv);
    expect(parsedTsv).toHaveLength(3);
    expect(parsedTsv[0]).toEqual({
      seqNo: 1,
      name: 'Join shoulders',
      machineCode: 'OL2N',
      smvMin: 0.32,
    });

    const csv = ['Pocket attach, SNLS, 0.42', 'Hem bottom, FLFB, 0.36'].join('\n');
    const parsedCsv = parseGsdPasteText(csv);
    expect(parsedCsv).toEqual([
      { name: 'Pocket attach', machineCode: 'SNLS', smvMin: 0.42 },
      { name: 'Hem bottom', machineCode: 'FLFB', smvMin: 0.36 },
    ]);
  });

  it('builds a balanced validated custom line for both Mo >= Ops and Mo < Ops (Couple O:P) with spares', () => {
    const ops = [
      { name: 'Join shoulder', machineCode: 'OL2N', smvMin: 0.31 },
      { name: 'Set sleeve', machineCode: 'OL2N', smvMin: 0.55 },
      { name: 'Attach collar', machineCode: 'SNLS', smvMin: 0.68 },
      { name: 'Close side seams', machineCode: 'OL2N', smvMin: 0.48 },
      { name: 'Hem bottom', machineCode: 'FLFB', smvMin: 0.41 },
      { name: 'Bar-tack placket', machineCode: 'BTMC', smvMin: 0.27 },
      { name: 'Final QC & pack', machineCode: 'QC', smvMin: 0.52 },
    ];

    // Mo < Ops -> Couple O:P mode (5 operators covering 7 operations)
    const coupledLine = buildCustomGsdLine({
      styleName: 'Export Polo',
      styleCode: 'GSD-POLO-01',
      manpower: 5,
      operations: ops,
      spareMachines: [{ machineCode: 'OL2N', count: 2 }],
    });
    expect(() => validateLine(coupledLine)).not.toThrow();
    expect(coupledLine.operators).toHaveLength(5);
    expect(coupledLine.style.operations).toHaveLength(7);
    expect(coupledLine.machines).toHaveLength(9); // 7 active seats + 2 spare OL2N

    const sim = simulateShift(coupledLine, []);
    expect(sim.outputPerHour).toBeGreaterThan(50);

    const plan = rebalance(coupledLine, [
      { type: 'MACHINE_DOWN', machineId: coupledLine.assignments[0]!.machineId },
    ]);
    expect(plan.after.sim.outputPerHour).toBeGreaterThan(0);

    // Mo >= Ops -> parallel station staffing (9 operators for 7 ops)
    const parallelLine = buildCustomGsdLine({
      styleName: 'Heavy Polo',
      styleCode: 'GSD-POLO-02',
      manpower: 9,
      operations: ops,
      spareMachines: [],
    });
    expect(() => validateLine(parallelLine)).not.toThrow();
    expect(parallelLine.operators).toHaveLength(9);
    expect(parallelLine.machines).toHaveLength(9);
  });

  it('rejects manpower below ceil(ops / 3)', () => {
    expect(() =>
      buildCustomGsdLine({
        styleName: 'Too Few Operators',
        manpower: 1,
        operations: [
          { name: 'Op 1', machineCode: 'SNLS', smvMin: 0.3 },
          { name: 'Op 2', machineCode: 'OL2N', smvMin: 0.3 },
          { name: 'Op 3', machineCode: 'FLFB', smvMin: 0.3 },
          { name: 'Op 4', machineCode: 'QC', smvMin: 0.3 },
        ],
      })
    ).toThrow(DomainError);
  });

  it('adds standby spare machines cleanly and forbids removing actively assigned machines', () => {
    const baseLine = buildCustomGsdLine({
      styleName: 'Spare Test Tee',
      styleCode: 'SPR-01',
      manpower: 3,
      operations: [
        { name: 'Op 1', machineCode: 'SNLS', smvMin: 0.4 },
        { name: 'Op 2', machineCode: 'OL2N', smvMin: 0.5 },
        { name: 'Op 3', machineCode: 'QC', smvMin: 0.35 },
      ],
      spareMachines: [],
    });
    const { line: withSpare, addedIds } = addSpareMachineToLine(baseLine, 'OL2N', 2);
    expect(addedIds).toHaveLength(2);
    expect(withSpare.machines).toHaveLength(baseLine.machines.length + 2);

    const activeMachineId = baseLine.assignments[0]!.machineId;
    expect(() => removeSpareMachineFromLine(withSpare, activeMachineId)).toThrow(DomainError);

    const afterRemove = removeSpareMachineFromLine(withSpare, addedIds[0]!);
    expect(afterRemove.machines).toHaveLength(baseLine.machines.length + 1);
  });

  it('parses full 8+ column GSD sheets with DES_NO, SPCM, Bight, Attachment, and preserves preset GSD metadata', () => {
    const fullCsv = [
      '# LinePulse GSD Export',
      'SQ_NO,DES_NO,OPERATION_DESCRIPTION,SPCM,MC_TYPE,BIGHT_MM,ATTACHMENTS,SMV_MIN,REMARKS',
      '1,70 80,Attach neckline piping + dechain,8,ZZAG,3.0,P4-E28-U7-5M FOLDER,0.586,3ST ZZAG',
      '2,90,Tack side left shoulder,6,SNLS,,3P INSETOR FOOT,0.200,',
      'TOTAL,,,,,,,0.786,',
    ].join('\n');

    const parsed = parseGsdPasteText(fullCsv);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toMatchObject({
      seqNo: 1,
      desNo: '70 80',
      name: 'Attach neckline piping + dechain',
      spcm: '8',
      machineCode: 'ZZAG',
      bight: '3.0',
      attachment: 'P4-E28-U7-5M FOLDER',
      stitchNote: '3ST ZZAG',
      smvMin: 0.586,
    });

    const built = buildCustomGsdLine({
      styleName: 'Piping Test Bodysuit',
      styleCode: 'GSD-PIPE-01',
      manpower: 2,
      operations: parsed,
    });
    expect(built.style.operations[0]?.attachment).toBe('P4-E28-U7-5M FOLDER');
    expect(built.style.operations[0]?.stitchNote).toBe('3ST ZZAG');
    expect(built.style.operations[1]?.attachment).toBe('3P INSETOR FOOT');

    // Verify anonymized real GSD presets carry authentic sewing setup fields
    expect(LINE_GSD_BRA.style.operations[2]?.attachment).toBe('ELASTIC ATTACH FOOT + DEVICER');
    expect(LINE_GSD_BRIEF.style.operations[2]?.bight).toBe('3.2');
    expect(LINE_GSD_BODY.style.operations[9]?.attachment).toBe('E18-U9-SL+DIVISER');
  });
});
