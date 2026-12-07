import { describe, expect, it } from 'vitest';
import {
  DEMO_PO,
  DEMO_SHOCKS,
  LINE_A,
  PLANT_PRESET,
  buildCustomGsdLine,
} from '../../src/domain';
import { computeAlertHash, extractAdfText, parseJiraIssueToShocks } from '../../src/forge/shockParser';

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
});
