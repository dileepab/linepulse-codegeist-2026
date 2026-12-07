import { describe, expect, it } from 'vitest';
import { DEMO_SHOCKS, LINE_A, createDemoPo, rebalance } from '../../src/domain';
import {
  buildHandoverAdf,
  buildRebalanceAppliedAdf,
  buildRecoveryAdf,
  buildRiskAlertAdf,
  type AdfDocument,
} from '../../src/forge/richAdf';
// @ts-expect-error JS module imported directly for deterministic QR unit verification
import { buildQrSvgData, encodeQrMatrix } from '../../static/hello-world/src/qrSvg.js';

function collectAdfNodes(node: unknown, out: Array<Record<string, unknown>> = []): Array<Record<string, unknown>> {
  if (!node || typeof node !== 'object') return out;
  const obj = node as Record<string, unknown>;
  if (typeof obj.type === 'string') {
    out.push(obj);
  }
  if (Array.isArray(obj.content)) {
    for (const child of obj.content) {
      collectAdfNodes(child, out);
    }
  }
  return out;
}

function assertValidJiraAdf(doc: AdfDocument) {
  expect(doc.type).toBe('doc');
  expect(doc.version).toBe(1);
  expect(doc.content.length).toBeGreaterThan(0);

  const allNodes = collectAdfNodes(doc);
  for (const n of allNodes) {
    if (n.type === 'text') {
      expect(typeof n.text).toBe('string');
      expect((n.text as string).length).toBeGreaterThan(0);
    }
    if (n.type === 'status') {
      const attrs = n.attrs as { text: string; color: string; localId: string };
      expect(attrs.text.length).toBeGreaterThan(0);
      expect(['neutral', 'purple', 'blue', 'red', 'yellow', 'green']).toContain(attrs.color);
      expect(attrs.localId.length).toBeGreaterThan(0);
    }
    if (n.type === 'panel') {
      const children = (n.content as Array<{ type: string }>) || [];
      // Jira ADF v1 forbids nesting `table` inside `panel`
      expect(children.some((c) => c.type === 'table')).toBe(false);
    }
  }
}

describe('Rich Atlassian Document Format (ADF) & Zero-Egress ISO QR', () => {
  it('builds schema-valid 4-tier Risk Alert ADF with native table, status lozenges, and Couple O:P badges', () => {
    const po = createDemoPo('2026-12-06', 3);
    const plan = rebalance(LINE_A, DEMO_SHOCKS);
    const doc = buildRiskAlertAdf({
      triggerIssueKey: 'DES-2',
      lineName: LINE_A.name,
      po,
      shocks: DEMO_SHOCKS,
      plan,
      todayDate: '2026-12-06',
      extraPieces: 792,
      extraRevenueUsd: 3564,
      currency: 'LKR',
      fxLkrPerUsd: 305,
    });

    assertValidJiraAdf(doc);
    const nodes = collectAdfNodes(doc);
    const tables = nodes.filter((n) => n.type === 'table');
    expect(tables).toHaveLength(1);
    const rows = (tables[0]!.content as unknown[]) || [];
    expect(rows).toHaveLength(5); // 1 header + 4 benchmark tiers

    const statuses = nodes
      .filter((n) => n.type === 'status')
      .map((n) => (n.attrs as { text: string; color: string }).text);
    expect(statuses).toContain('LATE');
    expect(statuses).toContain('ON_TRACK');
    expect(statuses).toContain('COUPLE O:P');
  });

  it('includes department dispatch SLA badge and off-standard operator bonus protection in Risk Alert ADF', () => {
    const po = createDemoPo('2026-12-07', 3);
    const plan = rebalance(LINE_A, [{ type: 'MACHINE_DOWN', machineId: 'M-OL-02' }]);
    const doc = buildRiskAlertAdf({
      triggerIssueKey: 'DES-12',
      lineName: LINE_A.name,
      po,
      shocks: [{ type: 'MACHINE_DOWN', machineId: 'M-OL-02' }],
      plan,
      todayDate: '2026-12-07',
      extraPieces: 316,
      extraRevenueUsd: 1422,
      departments: [
        {
          code: 'STORES_TRIM',
          departmentLabel: 'Trim Stores & Needle Room',
          slaMinutes: 10,
          jiraLabel: 'dept-stores',
          offStandardPolicy:
            'Off-standard material/needle wait attributed to Trim Stores & Needle Room SLA (operator efficiency & fair bonus protected).',
        },
      ],
    });

    assertValidJiraAdf(doc);
    const nodes = collectAdfNodes(doc);
    const statuses = nodes
      .filter((n) => n.type === 'status')
      .map((n) => (n.attrs as { text: string }).text);
    expect(statuses).toContain('TRIM STORES & NEEDLE ROOM · 10M SLA');
  });

  it('builds schema-valid Rebalance Applied, Done Recovery, and Multi-Currency Handover ADF documents', () => {
    const po = createDemoPo('2026-12-06', 3);
    const plan = rebalance(LINE_A, DEMO_SHOCKS);

    const applied = buildRebalanceAppliedAdf({
      lineName: LINE_A.name,
      po,
      plan,
      afterRiskStatus: 'ON_TRACK',
      extraPieces: 792,
      extraRevenueUsd: 3564,
      currency: 'VND',
      fxLkrPerUsd: 305,
      reason: 'Supervisor committed from Issue Panel',
    });
    assertValidJiraAdf(applied);

    const recovery = buildRecoveryAdf({
      issueKey: 'DES-2',
      lineName: LINE_A.name,
      po,
      clearedShocks: DEMO_SHOCKS,
      remainingShocks: [],
      currentOutputPerHour: 112.5,
      currentWaitPct: 11.2,
      recoveredRiskStatus: 'ON_TRACK',
      recoveredPlan: rebalance(LINE_A, []),
    });
    assertValidJiraAdf(recovery);

    const handover = buildHandoverAdf({
      lineName: LINE_A.name,
      dataSource: 'representative',
      currency: 'LKR',
      fxLkrPerUsd: 305,
      poId: po.id,
      cutoffDate: po.cutoffDate,
      poRiskAfterRebalance: 'ON_TRACK',
      projectedOutputPerHour: 99,
      operatorWaitPct: 17.4,
      lineEfficiencyPct: 65.4,
      totalWageBillLkr: 31500,
      totalTeamBonusPoolLkr: 4200,
      unitLabourCostLkr: 39.77,
      rows: [
        {
          operatorName: 'Kavindi (Op-01)',
          operationName: 'Neck rib tack (60%) + Thread trim (40%)',
          machineId: 'M-SN-01 + M-MAN-02',
          isCoupled: true,
          basePayLkr: 1850,
          attendanceBonusLkr: 250,
          pieceBonusLkr: 310,
          totalPayLkr: 2410,
        },
      ],
    });
    assertValidJiraAdf(handover);
  });

  it('encodes deterministic ISO/IEC 18004 QR matrices and crisp SVG paths with zero network calls', () => {
    const shortMat = encodeQrMatrix('https://one-atlas-cxqx.atlassian.net/browse/DES-1');
    expect(shortMat.length).toBe(29); // Version 3 (17 + 4*3 = 29x29)
    // Verify 7x7 finder corners are dark at (0,0), (0,size-1), (size-1,0)
    expect(shortMat[0][0]).toBe(1);
    expect(shortMat[0][28]).toBe(1);
    expect(shortMat[28][0]).toBe(1);

    const longUrl =
      'https://one-atlas-cxqx.atlassian.net/secure/CreateIssue.jspa?pid=10000&summary=%5BBREAKDOWN%5D+M-OL-02+Down+(line-a)';
    const svg = buildQrSvgData(longUrl, 2);
    expect(svg.dim).toBe(45); // Version 6 (41) + 2*2 quiet zone = 45
    expect(svg.pathD.startsWith('M')).toBe(true);
    expect(svg.pathD.length).toBeGreaterThan(500);
  });
});
