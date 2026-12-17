import { describe, expect, it } from 'vitest';
import {
  DEMO_SHOCKS,
  GSD_DEMO_SHOCKS_BY_LINE,
  LINE_A,
  LINE_B,
  LINE_C,
  LINE_GSD_BODY,
  LINE_GSD_BRA,
  LINE_GSD_BRIEF,
  buildCustomGsdLine,
  rebalance,
  sampleShocksForLine,
  type ProductionLine,
  type ShockEvent,
} from '../../src/domain';

function expectShocksOnLine(line: ProductionLine, shocks: ShockEvent[]): void {
  const operatorIds = new Set(line.operators.map((o) => o.id));
  const machineIds = new Set(line.machines.map((m) => m.id));
  for (const s of shocks) {
    if (s.type === 'ABSENT') expect(operatorIds.has(s.operatorId)).toBe(true);
    if (s.type === 'MACHINE_DOWN') expect(machineIds.has(s.machineId)).toBe(true);
  }
}

function polo(spareMachines?: Array<{ machineCode: string; count: number }>): ProductionLine {
  return buildCustomGsdLine({
    styleName: 'Export Polo Shirt',
    styleCode: 'GSD-POLO-01',
    manpower: 5,
    operations: [
      { name: 'Join shoulder seams', machineCode: 'OL2N', smvMin: 0.31 },
      { name: 'Attach collar', machineCode: 'SNLS', smvMin: 0.64 },
      { name: 'Hem bottom', machineCode: 'FLFB', smvMin: 0.41 },
      { name: 'Side seam', machineCode: 'OL2N', smvMin: 0.7 },
    ],
    ...(spareMachines ? { spareMachines } : {}),
  });
}

describe('sampleShocksForLine', () => {
  it('keeps the exact preset sample objects for Line A and the GSD lines', () => {
    expect(sampleShocksForLine(LINE_A)).toBe(DEMO_SHOCKS);
    for (const line of [LINE_GSD_BRA, LINE_GSD_BRIEF, LINE_GSD_BODY]) {
      expect(sampleShocksForLine(line)).toBe(GSD_DEMO_SHOCKS_BY_LINE[line.id]);
    }
  });

  it("maps Line A's sample onto derived Line B / C ids, so the disruption really hits that line", () => {
    expect(sampleShocksForLine(LINE_B)).toEqual([
      { type: 'ABSENT', operatorId: 'b-op-09' },
      { type: 'MACHINE_DOWN', machineId: 'b-M-OL-02' },
    ]);
    expect(sampleShocksForLine(LINE_C)).toEqual([
      { type: 'ABSENT', operatorId: 'c-op-09' },
      { type: 'MACHINE_DOWN', machineId: 'c-M-OL-02' },
    ]);
    const plan = rebalance(LINE_B, sampleShocksForLine(LINE_B));
    expect(plan.before.sim.outputPerHour).toBe(0);
    expect(plan.after.sim.outputPerHour).toBeGreaterThan(0);
    expect(plan.moves.some((m) => m.kind === 'MACHINE_SWAP' && m.fromMachineId === 'b-M-OL-02')).toBe(true);
  });

  it('picks one absent assigned operator and one machine with a free spare on a custom style', () => {
    const line = polo();
    const shocks = sampleShocksForLine(line);
    expect(shocks.map((s) => s.type)).toEqual(['ABSENT', 'MACHINE_DOWN']);
    expectShocksOnLine(line, shocks);
    expect(sampleShocksForLine(polo())).toEqual(shocks);

    const absent = shocks[0] as Extract<ShockEvent, { type: 'ABSENT' }>;
    const down = shocks[1] as Extract<ShockEvent, { type: 'MACHINE_DOWN' }>;
    expect(line.assignments.some((a) => a.operatorId === absent.operatorId)).toBe(true);
    const downOwner = line.assignments.find((a) => a.machineId === down.machineId)!;
    expect(downOwner.operatorId).not.toBe(absent.operatorId);

    const plan = rebalance(line, shocks);
    const swap = plan.moves.find((m) => m.kind === 'MACHINE_SWAP' && m.fromMachineId === down.machineId);
    expect(swap?.toMachineId).toBeTruthy();
    expect(plan.after.sim.outputPerHour).toBeGreaterThan(plan.before.sim.outputPerHour);
  });

  it("falls back to a machine of the absent operator's type when the custom style has no standby spare", () => {
    const line = polo([]);
    const shocks = sampleShocksForLine(line);
    expectShocksOnLine(line, shocks);
    expect(shocks.map((s) => s.type)).toEqual(['ABSENT', 'MACHINE_DOWN']);
    const down = shocks[1] as Extract<ShockEvent, { type: 'MACHINE_DOWN' }>;
    const swap = rebalance(line, shocks).moves.find(
      (m) => m.kind === 'MACHINE_SWAP' && m.fromMachineId === down.machineId
    );
    expect(swap?.toMachineId).toBeTruthy();
  });

  it('does not make the one operator nobody else can cover absent (a lone DNLS operator), so the plan recovers', () => {
    const line = buildCustomGsdLine({
      styleName: 'Export Polo Shirt',
      styleCode: 'GSD-POLO-DN',
      manpower: 8,
      spareMachines: [
        { machineCode: 'OL2N', count: 1 },
        { machineCode: 'SNLS', count: 1 },
      ],
      operations: [
        { name: 'Fuse collar & cuff interlining', machineCode: 'MANU', smvMin: 0.24 },
        { name: 'Attach pocket to front panel', machineCode: 'SNLS', smvMin: 0.42 },
        { name: 'Join placket to front', machineCode: 'SNLS', smvMin: 0.56 },
        { name: 'Join shoulder seams', machineCode: 'OL2N', smvMin: 0.31 },
        { name: 'Set sleeves (armhole overlock)', machineCode: 'OL2N', smvMin: 0.52 },
        { name: 'Attach collar + collar topstitch', machineCode: 'DNLS', smvMin: 0.74 },
        { name: 'Close side seams with care label', machineCode: 'OL2N', smvMin: 0.48 },
        { name: 'Hem bottom & sleeve openings', machineCode: 'FLFB', smvMin: 0.41 },
        { name: 'Bar-tack placket box (x2)', machineCode: 'BTMC', smvMin: 0.28 },
        { name: 'Final trim, QC check & polybag pack', machineCode: 'QC', smvMin: 0.62 },
      ],
    });
    const dnlsOperator = line.assignments.find(
      (a) => line.machines.find((m) => m.id === a.machineId)!.type === 'DNLS'
    )!.operatorId;
    expect(line.operators.filter((o) => o.id !== dnlsOperator).every((o) => o.skills.DNLS === undefined)).toBe(true);

    const shocks = sampleShocksForLine(line);
    expectShocksOnLine(line, shocks);
    expect(shocks.map((s) => s.type)).toEqual(['ABSENT', 'MACHINE_DOWN']);
    expect((shocks[0] as Extract<ShockEvent, { type: 'ABSENT' }>).operatorId).not.toBe(dnlsOperator);

    const plan = rebalance(line, shocks);
    expect(plan.before.sim.outputPerHour).toBe(0);
    expect(plan.after.sim.outputPerHour).toBeGreaterThan(0);
    expect(plan.moves.some((m) => m.kind === 'MACHINE_SWAP')).toBe(true);
  });
});
