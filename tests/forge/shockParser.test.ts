import { describe, expect, it } from 'vitest';
import { DEMO_PO, DEMO_SHOCKS, LINE_A, PLANT_PRESET } from '../../src/domain';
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
});
