import { describe, expect, it } from 'vitest';
import {
  DEMO_PO,
  DEMO_SHOCKS,
  GSD_DEMO_SHOCKS_BY_LINE,
  LINE_A,
  PLANT_PRESET,
  buildCustomGsdLine,
  sampleShocksForLine,
  type ProductionLine,
  type ShockEvent,
} from '../../src/domain';
import { computeAlertHash, extractAdfText, parseJiraIssueToShocks } from '../../src/forge/shockParser';

const presetLine = (id: string) => PLANT_PRESET.lines.find((l) => l.id === id)!;

/** Summary, description and labels exactly as the dispatchFloorCall resolver (src/index.ts) writes an Andon call. */
function andonCall(
  line: ProductionLine,
  callType: 'MECHANIC' | 'STORES_TRIM' | 'QUALITY_QC',
  machineId: string,
  poId = 'PO-2041'
) {
  const targetMachine = line.machines.find((m) => m.id === machineId)!;
  const assignedOpId =
    line.assignments.find((a) => a.machineId === targetMachine.id)?.operationId ?? line.style.operations[0]!.id;
  const targetOp = line.style.operations.find((o) => o.id === assignedOpId) ?? line.style.operations[0]!;
  const sqNo = targetOp.seqNo ?? line.style.operations.indexOf(targetOp) + 1;
  let summary: string;
  let deptName: string;
  let slaText: string;
  let labels: string[];
  if (callType === 'STORES_TRIM') {
    summary = `[SUPPLY] Thread / Broken Needle Exchange at ${targetMachine.id} — SQ ${sqNo}: ${targetOp.name} (${line.id})`;
    deptName = 'Trim Stores & Needle Room';
    slaText = '10 min response SLA';
    labels = ['linepulse-andon', 'dept-stores', 'linepulse-supply'];
  } else if (callType === 'QUALITY_QC') {
    summary = `[REWORK] Inline AQL Defect (20%) on ${targetOp.name} (${line.id})`;
    deptName = 'Inline Quality / AQL Team';
    slaText = '15 min response SLA';
    labels = ['linepulse-andon', 'dept-qc', 'linepulse-rework'];
  } else {
    summary = `[BREAKDOWN] ${targetMachine.id} (${targetMachine.machineCode || targetMachine.type}) — Machine Breakdown / Looper Fault (${line.id})`;
    deptName = 'Engineering / Mechanic Dept';
    slaText = '15 min response SLA';
    labels = ['linepulse-andon', 'dept-mechanic', 'linepulse-breakdown'];
  }
  const description = [
    `Shop-Floor Andon Call dispatched from ${line.name} to ${deptName} (${slaText}).`,
    `Workstation: ${targetMachine.id} (SQ ${sqNo} — ${targetOp.name}) | Linked Export PO: ${poId}.`,
    `Off-Standard Policy: Lost minutes beyond SLA are attributed to ${deptName} as off-standard delay.`,
    'Mark this Jira issue Done once resolved on the floor to auto-clear the station hold in LinePulse.',
  ].join(' ');
  return { summary, description, labels, operationId: targetOp.id };
}

/**
 * Shock issue exactly as seedEnterpriseDemo (src/forge/demoSeeder.ts) writes it for a line and its demo shocks:
 * 'current' is today's "… on <line name> (<line id>)" summary, 'legacy' the "(<line id> · <line name>)" one
 * that issues seeded by earlier versions still carry.
 */
function seededShockIssue(
  line: ProductionLine,
  demoShocks: ShockEvent[],
  poId = 'PO-2041',
  poKey = 'GP-1',
  format: 'legacy' | 'current' = 'legacy'
) {
  const downIds = demoShocks.flatMap((s) => (s.type === 'MACHINE_DOWN' ? [s.machineId] : []));
  const absentIds = demoShocks.flatMap((s) => (s.type === 'ABSENT' ? [s.operatorId] : []));
  const shockTitleParts = [
    ...(downIds.length > 0 ? [`[BREAKDOWN] ${downIds.join(', ')} Down`] : []),
    ...(absentIds.length > 0 ? [`[ABSENT] ${absentIds.join(', ')}`] : []),
  ];
  return {
    summary:
      format === 'current'
        ? `${shockTitleParts.join(' + ')} on ${line.name} (${line.id})`
        : `${shockTitleParts.join(' + ')} (${line.id} · ${line.name})`,
    description: [
      `Floor disruption reported on ${line.name}: ${shockTitleParts.join(' and ')}.`,
      `Linked Export Order: ${poId} (${poKey}).`,
      'Review in LinePulse Floor Twin or Rovo Chat to rebalance stations and protect vessel cutoff SLA.',
    ].join(' '),
    labels: ['linepulse-breakdown', 'linepulse-absent'],
  };
}

/** True when every machine/operator a parsed shock names exists on `line`. */
function shocksBelongTo(shocks: ShockEvent[], line: ProductionLine): boolean {
  return shocks.every((s) =>
    s.type === 'MACHINE_DOWN'
      ? line.machines.some((m) => m.id === s.machineId)
      : s.type === 'ABSENT'
        ? line.operators.some((o) => o.id === s.operatorId)
        : line.style.operations.some((o) => o.id === s.operationId)
  );
}

describe('shockParser', () => {
  it('parses friendly machine aliases and absent operators from Jira summary/description', () => {
    const parsed = parseJiraIssueToShocks(
      {
        summary: '[BREAKDOWN] Overlock #2 down on Line A',
        description: {
          type: 'doc',
          version: 1,
          content: [
            {
              type: 'paragraph',
              content: [{ type: 'text', text: 'Operator op-09 is absent. Impacting PO-2041.' }],
            },
          ],
        },
        labels: ['linepulse-breakdown'],
      },
      PLANT_PRESET.lines
    );

    expect(parsed.isDisruption).toBe(true);
    expect(parsed.lineId).toBe('line-a');
    expect(parsed.linkedPoRef).toBe('PO-2041');
    expect(parsed.shocks).toEqual([
      { type: 'MACHINE_DOWN', machineId: 'M-OL-02' },
      { type: 'ABSENT', operatorId: 'op-09' },
    ]);
  });

  it('extracts duration windows and rework spikes accurately', () => {
    const parsed = parseJiraIssueToShocks(
      {
        summary: '[BREAKDOWN] M-FL-01 motor jam for 120 min + [REWORK] side-seam 25%',
        labels: [],
      },
      PLANT_PRESET.lines
    );

    expect(parsed.shocks).toEqual([
      { type: 'MACHINE_DOWN', machineId: 'M-FL-01', durationMin: 120 },
      { type: 'REWORK_SPIKE', operationId: 'side-seam', reworkRate: 0.25 },
    ]);
  });

  it('ignores non-disruption issues cleanly', () => {
    const parsed = parseJiraIssueToShocks(
      { summary: 'Weekly buyer meeting notes', description: 'Discussed fabric shades' },
      PLANT_PRESET.lines
    );
    expect(parsed.isDisruption).toBe(false);
    expect(parsed.shocks).toEqual([]);
  });

  it('produces identical deterministic alert hashes for deduplication', () => {
    const h1 = computeAlertHash(LINE_A, DEMO_SHOCKS, DEMO_PO);
    const h2 = computeAlertHash(LINE_A, [...DEMO_SHOCKS], { ...DEMO_PO });
    expect(h1).toBe(h2);
    expect(extractAdfText('plain text')).toBe('plain text');
  });

  it('matches operator display names (e.g. Body-Op-01) and custom GSD line names + machine aliases', () => {
    const parsedPreset = parseJiraIssueToShocks(
      {
        summary: '[ABSENT] Body-Op-01 and Sanduni on line-gsd-body + [BREAKDOWN] bo-M-OL-06 down',
      },
      PLANT_PRESET.lines
    );
    expect(parsedPreset.lineId).toBe('line-gsd-body');
    expect(parsedPreset.shocks).toEqual([
      { type: 'MACHINE_DOWN', machineId: 'bo-M-OL-06' },
      { type: 'ABSENT', operatorId: 'bo-op-01' },
      { type: 'ABSENT', operatorId: 'bo-op-02' },
    ]);

    const customLine = buildCustomGsdLine({
      styleName: 'Export Polo Shirt',
      styleCode: 'GSD-POLO-01',
      manpower: 3,
      operations: [
        { name: 'Shoulder join', machineCode: 'OL2N', smvMin: 0.35 },
        { name: 'Attach collar', machineCode: 'SNLS', smvMin: 0.55 },
        { name: 'Check & pack', machineCode: 'QC', smvMin: 0.4 },
      ],
    });
    const parsedCustom = parseJiraIssueToShocks(
      {
        summary: '[BREAKDOWN] Overlock #1 down + [ABSENT] GSDPOL-Op-02 on Export Polo Shirt',
      },
      [...PLANT_PRESET.lines, customLine]
    );
    expect(parsedCustom.lineId).toBe(customLine.id);
    expect(parsedCustom.shocks).toEqual([
      { type: 'MACHINE_DOWN', machineId: customLine.machines.find((m) => m.type === 'OVERLOCK')!.id },
      { type: 'ABSENT', operatorId: customLine.operators[1]!.id },
    ]);
  });

  it('routes Trim Stores / Needle Room ([SUPPLY], thread, broken needle) and Mechanic calls with off-standard SLA attribution', () => {
    const trimByMachine = parseJiraIssueToShocks(
      {
        summary: '[SUPPLY] Broken Needle Exchange (Needle Control Room) at M-OL-02 — SQ 4: Attach neck rib (line-a)',
        labels: ['linepulse-andon', 'dept-stores', 'linepulse-supply'],
      },
      PLANT_PRESET.lines
    );
    expect(trimByMachine.isDisruption).toBe(true);
    expect(trimByMachine.shocks).toEqual([{ type: 'MACHINE_DOWN', machineId: 'M-OL-02' }]);
    expect(trimByMachine.departments?.[0]).toMatchObject({
      code: 'STORES_TRIM',
      departmentLabel: 'Trim Stores & Needle Room',
      slaMinutes: 10,
      jiraLabel: 'dept-stores',
    });

    const trimBySqOnly = parseJiraIssueToShocks(
      {
        summary: '[TRIM] Thread cone shortage on SQ 3 (line-a)',
      },
      PLANT_PRESET.lines
    );
    expect(trimBySqOnly.isDisruption).toBe(true);
    expect(trimBySqOnly.shocks).toEqual([{ type: 'MACHINE_DOWN', machineId: 'M-OL-01' }]);
    expect(trimBySqOnly.departments?.[0]?.code).toBe('STORES_TRIM');
  });

  it('does not read Andon response-SLA text or a "from N min" offset as the downtime duration', () => {
    const andonDescription =
      'Shop-Floor Andon Call dispatched from Line A to Engineering / Mechanic Dept (15 min response SLA). ' +
      'Workstation: M-SN-01 (SQ 1 — Neck rib tack (circle)) | Linked Export PO: PO-2041.';
    const mechanic = parseJiraIssueToShocks(
      {
        summary: '[BREAKDOWN] M-SN-01 (SNLS) — Machine Breakdown / Looper Fault (line-a)',
        description: andonDescription,
        labels: ['linepulse-andon', 'dept-mechanic', 'linepulse-breakdown'],
      },
      PLANT_PRESET.lines
    );
    expect(mechanic.shocks).toEqual([{ type: 'MACHINE_DOWN', machineId: 'M-SN-01' }]);

    const supply = parseJiraIssueToShocks(
      {
        summary: '[SUPPLY] Broken Needle Exchange (Needle Control Room) at M-SN-01 — SQ 1: Neck rib tack (circle) (line-a)',
        description: andonDescription.replace('Engineering / Mechanic Dept (15 min', 'Trim Stores & Needle Room (10 min'),
        labels: ['linepulse-andon', 'dept-stores', 'linepulse-supply'],
      },
      PLANT_PRESET.lines
    );
    expect(supply.shocks).toEqual([{ type: 'MACHINE_DOWN', machineId: 'M-SN-01' }]);

    const breached = parseJiraIssueToShocks(
      { summary: '[BREAKDOWN] M-OL-02 down 40 min SLA breached (line-a)' },
      PLANT_PRESET.lines
    );
    expect(breached.shocks).toEqual([{ type: 'MACHINE_DOWN', machineId: 'M-OL-02', durationMin: 40 }]);

    const offset = parseJiraIssueToShocks(
      { summary: '[BREAKDOWN] M-FL-01 down from 60 min for 45 min (line-a)' },
      PLANT_PRESET.lines
    );
    expect(offset.shocks).toEqual([
      { type: 'MACHINE_DOWN', machineId: 'M-FL-01', fromMinute: 60, durationMin: 45 },
    ]);
  });

  it('routes Inline AQL (QC) Andon calls to their own line, not Line A ("inline aql" is not "line a")', () => {
    for (const [lineId, qcMachineId] of [
      ['line-gsd-bra', 'kti-M-QC-01'],
      ['line-gsd-brief', 'sn-M-QC-01'],
      ['line-gsd-body', 'bo-M-QC-01'],
      ['line-b', 'b-M-QC-01'],
      ['line-a', 'M-QC-01'],
    ] as const) {
      const call = andonCall(presetLine(lineId), 'QUALITY_QC', qcMachineId);
      expect(call.summary).toContain('Inline AQL');
      // Whatever the active line, the line written in the call wins.
      for (const activeLineId of ['line-a', lineId]) {
        const parsed = parseJiraIssueToShocks(call, PLANT_PRESET.lines, activeLineId);
        expect(parsed.lineId).toBe(lineId);
        expect(parsed.shocks).toEqual([{ type: 'REWORK_SPIKE', operationId: call.operationId, reworkRate: 0.2 }]);
        expect(parsed.departments?.map((d) => d.code)).toEqual(['QUALITY_QC']);
      }
    }
  });

  it('routes Line B / Line C Andon calls by line and token-bounded machine ids ("b-M-OL-02" is not Line A "M-OL-02")', () => {
    for (const [lineId, machineId] of [
      ['line-b', 'b-M-OL-02'],
      ['line-c', 'c-M-OL-02'],
      ['line-a', 'M-OL-02'],
    ] as const) {
      const line = presetLine(lineId);
      for (const callType of ['MECHANIC', 'STORES_TRIM'] as const) {
        const parsed = parseJiraIssueToShocks(andonCall(line, callType, machineId), PLANT_PRESET.lines, 'line-a');
        expect(parsed.lineId).toBe(lineId);
        expect(parsed.shocks).toEqual([{ type: 'MACHINE_DOWN', machineId }]);
      }
    }

    // Line B's full name beats Line A's shorter "Crew-neck Tee" title; friendly aliases keep working.
    const byName = parseJiraIssueToShocks(
      { summary: '[BREAKDOWN] Overlock #2 down on Line B — Crew-neck Tee, b-op-09 absent' },
      PLANT_PRESET.lines
    );
    expect(byName.lineId).toBe('line-b');
    expect(byName.shocks).toEqual([
      { type: 'MACHINE_DOWN', machineId: 'b-M-OL-02' },
      { type: 'ABSENT', operatorId: 'b-op-09' },
    ]);

    // No line tag at all: an exact machine id decides the line before the active-line fallback, both ways.
    const lineBMachine = parseJiraIssueToShocks({ summary: '[BREAKDOWN] b-M-OL-02 down' }, PLANT_PRESET.lines, 'line-a');
    expect(lineBMachine.lineId).toBe('line-b');
    expect(lineBMachine.shocks).toEqual([{ type: 'MACHINE_DOWN', machineId: 'b-M-OL-02' }]);
    const lineAMachine = parseJiraIssueToShocks({ summary: '[BREAKDOWN] M-OL-02 down' }, PLANT_PRESET.lines, 'line-b');
    expect(lineAMachine.lineId).toBe('line-a');
    expect(lineAMachine.shocks).toEqual([{ type: 'MACHINE_DOWN', machineId: 'M-OL-02' }]);

    // A Line A issue that also mentions Line B's stations: only whole Line A ids / names count.
    const mixed = parseJiraIssueToShocks(
      { summary: '[BREAKDOWN] Line A: M-OL-02 down, b-M-OL-03 also down; op-09 absent, B-Kavindi (b-op-01) on leave' },
      PLANT_PRESET.lines,
      'line-b'
    );
    expect(mixed.lineId).toBe('line-a');
    expect(mixed.shocks).toEqual([
      { type: 'MACHINE_DOWN', machineId: 'M-OL-02' },
      { type: 'ABSENT', operatorId: 'op-09' },
    ]);

    // A style name shared by Lines A/B/C does not override the active line.
    const sharedStyle = parseJiraIssueToShocks(
      { summary: '[BREAKDOWN] Overlock #2 down on Crew-neck Tee' },
      PLANT_PRESET.lines,
      'line-c'
    );
    expect(sharedStyle.lineId).toBe('line-c');
    expect(sharedStyle.shocks).toEqual([{ type: 'MACHINE_DOWN', machineId: 'c-M-OL-02' }]);
  });

  it('routes untagged issues naming operators as the UI shows them ("B-Janani (Op-09)") to their line, not Line A "op-09"', () => {
    // Display names exactly as the preset lines (and the UI's station cards) carry them.
    const opName = (lineId: string, opId: string) => presetLine(lineId).operators.find((o) => o.id === opId)!.name!;
    expect(opName('line-b', 'b-op-09')).toBe('B-Janani (Op-09)');

    const breakdownAndAbsent = parseJiraIssueToShocks(
      { summary: `[BREAKDOWN] Overlock #2 down, ${opName('line-b', 'b-op-09')} absent` },
      PLANT_PRESET.lines,
      'line-b'
    );
    expect(breakdownAndAbsent.lineId).toBe('line-b');
    expect(breakdownAndAbsent.shocks).toEqual([
      { type: 'MACHINE_DOWN', machineId: 'b-M-OL-02' },
      { type: 'ABSENT', operatorId: 'b-op-09' },
    ]);

    // The full Line B name decides even when Line A is the active line.
    for (const activeLineId of ['line-a', 'line-b']) {
      const absent = parseJiraIssueToShocks(
        { summary: `[ABSENT] ${opName('line-b', 'b-op-09')} on leave` },
        PLANT_PRESET.lines,
        activeLineId
      );
      expect(absent.lineId).toBe('line-b');
      expect(absent.shocks).toEqual([{ type: 'ABSENT', operatorId: 'b-op-09' }]);
    }

    const twoOnLineC = parseJiraIssueToShocks(
      { summary: `${opName('line-c', 'c-op-01')} and ${opName('line-c', 'c-op-02')} on leave` },
      PLANT_PRESET.lines,
      'line-c'
    );
    expect(twoOnLineC.lineId).toBe('line-c');
    expect(twoOnLineC.shocks).toEqual([
      { type: 'ABSENT', operatorId: 'c-op-01' },
      { type: 'ABSENT', operatorId: 'c-op-02' },
    ]);

    // A bare "Op-09" is on Lines A, B and C alike, so the active line keeps it (as before).
    const bare = parseJiraIssueToShocks({ summary: '[ABSENT] Op-09 on leave' }, PLANT_PRESET.lines, 'line-b');
    expect(bare.lineId).toBe('line-b');
    expect(bare.shocks).toEqual([{ type: 'ABSENT', operatorId: 'b-op-09' }]);

    // Line A's own display name still routes to Line A from another active line.
    const lineAName = parseJiraIssueToShocks(
      { summary: `[ABSENT] ${opName('line-a', 'op-09')} on leave` },
      PLANT_PRESET.lines,
      'line-b'
    );
    expect(lineAName.lineId).toBe('line-a');
    expect(lineAName.shocks).toEqual([{ type: 'ABSENT', operatorId: 'op-09' }]);
  });

  it('routes the seeded demo shock issue of every preset line to that line', () => {
    for (const line of PLANT_PRESET.lines) {
      // The legacy seeder wrote GSD demo shocks per line and DEMO_SHOCKS (Line A ids) for Lines A/B/C.
      const seededShocks = GSD_DEMO_SHOCKS_BY_LINE[line.id] ?? DEMO_SHOCKS;
      const parsed = parseJiraIssueToShocks(seededShockIssue(line, seededShocks), PLANT_PRESET.lines, 'line-a');
      expect(parsed.lineId).toBe(line.id);
      expect(parsed.isDisruption).toBe(true);
      expect(shocksBelongTo(parsed.shocks, line)).toBe(true);

      // Today's seeder writes the line's own sample shocks: they parse back to exactly those shocks.
      const ownShocks = sampleShocksForLine(line);
      const current = seededShockIssue(line, ownShocks, 'PO-2041', 'GP-1', 'current');
      for (const activeLineId of ['line-a', line.id]) {
        const reparsed = parseJiraIssueToShocks(current, PLANT_PRESET.lines, activeLineId);
        expect(reparsed.lineId).toBe(line.id);
        expect(reparsed.shocks).toHaveLength(ownShocks.length);
        expect(reparsed.shocks).toEqual(expect.arrayContaining(ownShocks));
      }
    }

    const lineB = presetLine('line-b');
    const seededB = seededShockIssue(lineB, DEMO_SHOCKS);
    expect(seededB.summary).toContain('(line-b · Line B — Crew-neck Tee)');
    const lineBOwnIds = parseJiraIssueToShocks(
      seededShockIssue(lineB, [
        { type: 'MACHINE_DOWN', machineId: 'b-M-OL-02' },
        { type: 'ABSENT', operatorId: 'b-op-09' },
      ]),
      PLANT_PRESET.lines
    );
    expect(lineBOwnIds.lineId).toBe('line-b');
    expect(lineBOwnIds.shocks).toEqual([
      { type: 'MACHINE_DOWN', machineId: 'b-M-OL-02' },
      { type: 'ABSENT', operatorId: 'b-op-09' },
    ]);

    const bra = presetLine('line-gsd-bra');
    expect(
      parseJiraIssueToShocks(seededShockIssue(bra, GSD_DEMO_SHOCKS_BY_LINE[bra.id]!), PLANT_PRESET.lines).shocks
    ).toEqual([
      { type: 'MACHINE_DOWN', machineId: 'kti-M-OL-04' },
      { type: 'ABSENT', operatorId: 'kti-op-11' },
      { type: 'ABSENT', operatorId: 'kti-op-14' },
    ]);
  });
});

describe('an issue naming a line id the plant no longer has', () => {
  const poloLine = buildCustomGsdLine({
    styleName: 'Export Polo Shirt',
    styleCode: 'GSD-POLO-01',
    manpower: 3,
    operations: [
      { name: 'Shoulder join', machineCode: 'OL2N', smvMin: 0.35 },
      { name: 'Attach collar', machineCode: 'SNLS', smvMin: 0.55 },
      { name: 'Check & pack', machineCode: 'QC', smvMin: 0.4 },
    ],
  });
  /** Summary exactly as the Floor Sheet's Machine QR create link writes it (FloorSheetDialog.jsx). */
  const machineQrSummary = (line: ProductionLine, machineId: string) => `[BREAKDOWN] ${machineId} Down (${line.id})`;

  it('reads no line or machine from a Machine QR issue of a custom line removed by Reset', () => {
    const machineId = poloLine.machines[0]!.id;
    const summary = machineQrSummary(poloLine, machineId);

    const whileThere = parseJiraIssueToShocks({ summary }, [...PLANT_PRESET.lines, poloLine], 'line-a');
    expect(whileThere.lineId).toBe(poloLine.id);
    expect(whileThere.shocks).toEqual([{ type: 'MACHINE_DOWN', machineId }]);
    expect(whileThere.unknownLineId).toBeUndefined();

    // After Reset: not a phantom "Machine Down: M-OL-01" on Line A.
    const afterReset = parseJiraIssueToShocks({ summary }, PLANT_PRESET.lines, 'line-a');
    expect(afterReset).toMatchObject({ isDisruption: false, shocks: [], unknownLineId: poloLine.id, lineId: 'line-a' });
    expect(afterReset.departments).toBeUndefined();
    // Labels do not bring the guess back.
    const withLabels = parseJiraIssueToShocks(
      { summary, labels: ['linepulse-breakdown', 'dept-mechanic'] },
      PLANT_PRESET.lines,
      'line-b'
    );
    expect(withLabels).toMatchObject({ isDisruption: false, shocks: [], unknownLineId: poloLine.id, lineId: 'line-b' });
  });

  it('reads no line or machine for a removed custom line whose id ends in "-" (12-character slug cut)', () => {
    const polo = [
      { name: 'Shoulder join', machineCode: 'OL2N', smvMin: 0.35 },
      { name: 'Attach collar', machineCode: 'SNLS', smvMin: 0.55 },
      { name: 'Check & pack', machineCode: 'QC', smvMin: 0.4 },
    ];
    // No style code: the slug is cut from the dialog's default style name, "export-polo-shirt".
    const noCode = buildCustomGsdLine({ styleName: 'Export Polo Shirt', manpower: 3, operations: polo });
    const summerCode = buildCustomGsdLine({
      styleName: 'Polo',
      styleCode: 'SUMMER-POLO-2027',
      manpower: 3,
      operations: polo,
    });
    // A second code with the same slug gets "-2" (createCustomStyle), as its "cus-<slug>-" ids do.
    const summerDuplicate: ProductionLine = {
      ...summerCode,
      id: `${summerCode.id}-2`,
      machines: summerCode.machines.map((m) => ({ ...m, id: m.id.replace('cus-summer-polo-', 'cus-summer-polo--2') })),
    };
    expect([noCode.id, summerCode.id, summerDuplicate.id]).toEqual([
      'line-custom-export-polo-',
      'line-custom-summer-polo-',
      'line-custom-summer-polo--2',
    ]);

    for (const line of [noCode, summerCode, summerDuplicate]) {
      const machineId = line.machines[0]!.id;
      const summary = machineQrSummary(line, machineId);
      const whileThere = parseJiraIssueToShocks({ summary }, [...PLANT_PRESET.lines, line], 'line-a');
      expect(whileThere).toMatchObject({ lineId: line.id, shocks: [{ type: 'MACHINE_DOWN', machineId }] });
      expect(whileThere.unknownLineId).toBeUndefined();

      const afterReset = parseJiraIssueToShocks({ summary }, PLANT_PRESET.lines, 'line-a');
      expect(afterReset).toMatchObject({ isDisruption: false, shocks: [], unknownLineId: line.id });
    }
  });

  it('skips any LinePulse line id the plant does not have, in the summary or the description', () => {
    expect(
      parseJiraIssueToShocks({ summary: '[BREAKDOWN] Overlock #2 Down (line-d)' }, PLANT_PRESET.lines)
    ).toMatchObject({ isDisruption: false, unknownLineId: 'line-d' });
    expect(
      parseJiraIssueToShocks(
        { summary: '[ABSENT] op-09 on leave', description: 'Reported from line-gsd-polo by the floor clerk.' },
        PLANT_PRESET.lines
      )
    ).toMatchObject({ isDisruption: false, shocks: [], unknownLineId: 'line-gsd-polo' });
  });

  it("keeps today's routing when no line id, or a line id of the plant, is named", () => {
    const noLineId = parseJiraIssueToShocks(
      { summary: '[BREAKDOWN] Overlock #2 down at the line-end QC table' },
      PLANT_PRESET.lines
    );
    expect(noLineId).toMatchObject({
      isDisruption: true,
      lineId: 'line-a',
      shocks: [{ type: 'MACHINE_DOWN', machineId: 'M-OL-02' }],
    });
    expect(noLineId.unknownLineId).toBeUndefined();

    const knownAndRemoved = parseJiraIssueToShocks(
      { summary: '[BREAKDOWN] b-M-OL-02 Down (line-b)', description: `Moved here from ${poloLine.id}.` },
      PLANT_PRESET.lines
    );
    expect(knownAndRemoved).toMatchObject({
      isDisruption: true,
      lineId: 'line-b',
      shocks: [{ type: 'MACHINE_DOWN', machineId: 'b-M-OL-02' }],
    });
    expect(knownAndRemoved.unknownLineId).toBeUndefined();
  });
});
