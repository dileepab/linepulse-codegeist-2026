import {
  assessPo,
  formatCurrencyAmount,
  type Currency,
  type ProductionOrder,
  type RebalancePlan,
  type ShockEvent,
} from '../domain';
import type { DepartmentAttribution } from './shockParser';

export type AdfMark = { type: 'strong' | 'em' | 'code' };

export type AdfStatusColor = 'neutral' | 'purple' | 'blue' | 'red' | 'yellow' | 'green';

export type AdfInlineNode =
  | { type: 'text'; text: string; marks?: AdfMark[] }
  | { type: 'status'; attrs: { text: string; color: AdfStatusColor; localId: string } };

export type AdfParagraphNode = {
  type: 'paragraph';
  content: AdfInlineNode[];
};

export type AdfListNode = {
  type: 'orderedList' | 'bulletList';
  attrs?: { order?: number };
  content: Array<{
    type: 'listItem';
    content: AdfParagraphNode[];
  }>;
};

export type AdfPanelNode = {
  type: 'panel';
  attrs: { panelType: 'info' | 'note' | 'warning' | 'success' | 'error' };
  content: Array<AdfParagraphNode | AdfListNode>;
};

export type AdfTableNode = {
  type: 'table';
  attrs: { isNumberColumnEnabled: boolean; layout: 'default' };
  content: Array<{
    type: 'tableRow';
    content: Array<{
      type: 'tableHeader' | 'tableCell';
      attrs: Record<string, never>;
      content: AdfParagraphNode[];
    }>;
  }>;
};

export type AdfBlockNode = AdfParagraphNode | AdfListNode | AdfPanelNode | AdfTableNode;

export interface AdfDocument {
  type: 'doc';
  version: 1;
  content: AdfBlockNode[];
}

let seqCounter = 1;
function nextLocalId(prefix: string): string {
  seqCounter = (seqCounter % 99999) + 1;
  return `lp-${prefix}-${seqCounter}`;
}

export function adfText(text: string, marks?: AdfMark[]): AdfInlineNode {
  const safe = String(text ?? '').length > 0 ? String(text) : '—';
  return marks && marks.length > 0 ? { type: 'text', text: safe, marks } : { type: 'text', text: safe };
}

export function riskStatusColor(status: string): AdfStatusColor {
  const s = (status || '').toUpperCase();
  if (s === 'ON_TRACK' || s === 'RECOVERED' || s === 'APPLIED') return 'green';
  if (s === 'AT_RISK') return 'yellow';
  if (s === 'LATE' || s === 'DOWN' || s === 'SHOCK') return 'red';
  if (s === 'COUPLE O:P') return 'purple';
  return 'blue';
}

export function adfStatus(label: string, color?: AdfStatusColor, idTag = 'st'): AdfInlineNode {
  const clean = String(label || 'INFO').trim().slice(0, 40) || 'INFO';
  return {
    type: 'status',
    attrs: {
      text: clean,
      color: color ?? riskStatusColor(clean),
      localId: nextLocalId(idTag),
    },
  };
}

export function adfParagraph(inlines: AdfInlineNode[]): AdfParagraphNode {
  return {
    type: 'paragraph',
    content: inlines.length > 0 ? inlines : [adfText('—')],
  };
}

export function adfPanel(
  panelType: 'info' | 'note' | 'warning' | 'success' | 'error',
  blocks: Array<AdfParagraphNode | AdfListNode>
): AdfPanelNode {
  return {
    type: 'panel',
    attrs: { panelType },
    content: blocks.length > 0 ? blocks : [adfParagraph([adfText('—')])],
  };
}

export function adfOrderedList(items: AdfInlineNode[][]): AdfListNode {
  const safeItems = items.length > 0 ? items : [[adfText('No station changes required.')]];
  return {
    type: 'orderedList',
    attrs: { order: 1 },
    content: safeItems.map((inlines) => ({
      type: 'listItem',
      content: [adfParagraph(inlines)],
    })),
  };
}

export function adfTable(headers: string[], rows: AdfInlineNode[][][]): AdfTableNode {
  const colCount = headers.length;
  const headerRow = {
    type: 'tableRow' as const,
    content: headers.map((h) => ({
      type: 'tableHeader' as const,
      attrs: {},
      content: [adfParagraph([adfText(h, [{ type: 'strong' }])])],
    })),
  };
  const bodyRows = rows.map((cells) => ({
    type: 'tableRow' as const,
    content: Array.from({ length: colCount }, (_, idx) => ({
      type: 'tableCell' as const,
      attrs: {},
      content: [adfParagraph(cells[idx] && cells[idx]!.length > 0 ? cells[idx]! : [adfText('—')])],
    })),
  }));
  return {
    type: 'table',
    attrs: { isNumberColumnEnabled: false, layout: 'default' },
    content: [headerRow, ...bodyRows],
  };
}

function summarizeShocksText(shocks: ShockEvent[]): string {
  if (shocks.length === 0) return 'None (Nominal Floor)';
  return shocks
    .map((s) =>
      s.type === 'ABSENT'
        ? `Absent: ${s.operatorId}`
        : s.type === 'MACHINE_DOWN'
          ? `Machine Down: ${s.machineId}${s.durationMin !== undefined ? ` (${s.durationMin} min)` : ''}`
          : `Rework Spike: ${s.operationId} (${Math.round(s.reworkRate * 100)}%)`
    )
    .join(' · ');
}

function formatMoveInlines(move: { kind: string; reason: string }): AdfInlineNode[] {
  if (move.kind === 'COUPLE') {
    return [adfStatus('COUPLE O:P', 'purple', 'cpl'), adfText(` ${move.reason}`)];
  }
  return [adfText(`${move.kind}`, [{ type: 'code' }]), adfText(` — ${move.reason}`)];
}

/** Rich ADF comment for autonomous floor disruption alerts (4-tier table + colored Jira lozenges + moves). */
export function buildRiskAlertAdf(params: {
  triggerIssueKey: string;
  lineName: string;
  po: ProductionOrder;
  shocks: ShockEvent[];
  plan: RebalancePlan;
  todayDate: string;
  extraPieces: number;
  extraRevenueUsd: number;
  currency?: Currency;
  fxLkrPerUsd?: number;
  departments?: DepartmentAttribution[];
}): AdfDocument {
  const beforeRisk = assessPo(params.po, params.plan.before.sim.outputPerHour, params.todayDate);
  const naiveRisk = assessPo(params.po, params.plan.naiveFix.sim.outputPerHour, params.todayDate);
  const supRisk = assessPo(params.po, params.plan.supervisorFix.sim.outputPerHour, params.todayDate);
  const afterRisk = assessPo(params.po, params.plan.after.sim.outputPerHour, params.todayDate);

  const supGainLabel =
    params.plan.outputGainVsSupervisorPct !== null && params.plan.outputGainVsSupervisorPct > 0.5
      ? ` (+${params.plan.outputGainVsSupervisorPct.toFixed(0)}% vs Sup)`
      : params.plan.supervisorFix.sim.outputPerHour < 1e-9 && params.plan.after.sim.outputPerHour > 1e-9
        ? ' (restarts stalled line)'
        : '';

  const cur = params.currency ?? 'USD';
  const fx = params.fxLkrPerUsd ?? 305;
  const fobDisplay =
    cur === 'USD'
      ? `+$${params.extraRevenueUsd.toFixed(2)} USD`
      : `+${formatCurrencyAmount(params.extraRevenueUsd * fx, cur, fx)} (${cur}) / +$${params.extraRevenueUsd.toFixed(2)} USD`;

  const panelTone =
    afterRisk.status === 'ON_TRACK' ? 'warning' : afterRisk.status === 'AT_RISK' ? 'warning' : 'error';

  const moveItems =
    params.plan.moves.length > 0
      ? params.plan.moves.slice(0, 6).map(formatMoveInlines)
      : [[adfText('No station changes required; current line assignment already matches optimal capacity.')]];

  const depts = params.departments ?? [];
  const deptInlines: AdfInlineNode[] = [];
  if (depts.length > 0) {
    deptInlines.push(adfText('Dispatched To: ', [{ type: 'strong' }]));
    depts.forEach((d, idx) => {
      if (idx > 0) deptInlines.push(adfText(' + '));
      const badgeColor =
        d.code === 'STORES_TRIM' ? 'purple' : d.code === 'MECHANIC' ? 'blue' : d.code === 'QUALITY_QC' ? 'yellow' : 'neutral';
      deptInlines.push(
        adfStatus(`${d.departmentLabel.toUpperCase()} · ${d.slaMinutes}M SLA`, badgeColor, `dp${idx}`)
      );
    });
    deptInlines.push(
      adfText(`  |  `),
      adfText('Off-Standard Attribution: ', [{ type: 'strong' }]),
      adfText(depts[0]!.offStandardPolicy)
    );
  }

  return {
    type: 'doc',
    version: 1,
    content: [
      adfPanel(panelTone, [
        adfParagraph([
          adfText('LinePulse Autonomous Floor Alert ', [{ type: 'strong' }]),
          adfStatus(beforeRisk.status, undefined, 'raw'),
          adfText(' → '),
          adfStatus(afterRisk.status, undefined, 'aft'),
          adfText(` · Triggered by ${params.triggerIssueKey} on ${params.lineName}`),
        ]),
        adfParagraph([
          adfText('Active Shocks: ', [{ type: 'strong' }]),
          adfText(summarizeShocksText(params.shocks)),
          adfText('  |  '),
          adfText('Export PO: ', [{ type: 'strong' }]),
          adfText(`${params.po.id} (Cutoff ${params.po.cutoffDate})`),
        ]),
        ...(deptInlines.length > 0 ? [adfParagraph(deptInlines)] : []),
      ]),
      adfTable(
        ['Simulation Tier', 'Output Rate', 'Shift Total', 'Operator Wait', 'PO Cutoff SLA'],
        [
          [
            [adfText('1. Raw Floor Shock')],
            [adfText(`${params.plan.before.sim.outputPerHour.toFixed(1)} pcs/h`)],
            [adfText(`${params.plan.before.sim.totalOutput} pcs`)],
            [adfText(`${params.plan.before.sim.operatorWaitPct.toFixed(1)}%`)],
            [adfStatus(beforeRisk.status, undefined, 't1')],
          ],
          [
            [adfText('2. Naive Machine Swap')],
            [adfText(`${params.plan.naiveFix.sim.outputPerHour.toFixed(1)} pcs/h`)],
            [adfText(`${params.plan.naiveFix.sim.totalOutput} pcs`)],
            [adfText(`${params.plan.naiveFix.sim.operatorWaitPct.toFixed(1)}%`)],
            [adfStatus(naiveRisk.status, undefined, 't2')],
          ],
          [
            [adfText('3. Supervisor Rule of Thumb')],
            [adfText(`${params.plan.supervisorFix.sim.outputPerHour.toFixed(1)} pcs/h`)],
            [adfText(`${params.plan.supervisorFix.sim.totalOutput} pcs`)],
            [adfText(`${params.plan.supervisorFix.sim.operatorWaitPct.toFixed(1)}%`)],
            [adfStatus(supRisk.status, undefined, 't3')],
          ],
          [
            [adfText('4. LinePulse Rebalance (Couple O:P)', [{ type: 'strong' }])],
            [adfText(`${params.plan.after.sim.outputPerHour.toFixed(1)} pcs/h${supGainLabel}`, [{ type: 'strong' }])],
            [adfText(`${params.plan.after.sim.totalOutput} pcs`, [{ type: 'strong' }])],
            [adfText(`${params.plan.after.sim.operatorWaitPct.toFixed(1)}%`, [{ type: 'strong' }])],
            [adfStatus(afterRisk.status, undefined, 't4')],
          ],
        ]
      ),
      adfParagraph([
        adfText('Shift Economic Protection: ', [{ type: 'strong' }]),
        adfText(`+${params.extraPieces} garment pcs · ${fobDisplay} FOB value protected`),
      ]),
      adfParagraph([adfText('Recommended GSD Station & Couple O:P Moves:', [{ type: 'strong' }])]),
      adfOrderedList(moveItems),
    ],
  };
}

/** Rich ADF comment when a floor rebalance is committed to Forge KVS. */
export function buildRebalanceAppliedAdf(params: {
  lineName: string;
  po: ProductionOrder;
  plan: RebalancePlan;
  afterRiskStatus: string;
  extraPieces: number;
  extraRevenueUsd: number;
  currency: Currency;
  fxLkrPerUsd: number;
  reason?: string;
}): AdfDocument {
  const fobDisplay =
    params.currency === 'USD'
      ? `+$${params.extraRevenueUsd.toFixed(2)} USD`
      : `+${formatCurrencyAmount(params.extraRevenueUsd * params.fxLkrPerUsd, params.currency, params.fxLkrPerUsd)} (${params.currency})`;

  const moveItems =
    params.plan.moves.length > 0
      ? params.plan.moves.map(formatMoveInlines)
      : [[adfText('Station assignment was already at optimal capacity.')]];

  const panelBlocks: Array<AdfParagraphNode | AdfListNode> = [
    adfParagraph([
      adfText('LinePulse Rebalance Committed ', [{ type: 'strong' }]),
      adfStatus('APPLIED', 'green', 'app'),
      adfText(' · PO Status: '),
      adfStatus(params.afterRiskStatus, undefined, 'po'),
      adfText(` (${params.po.id}, Cutoff ${params.po.cutoffDate})`),
    ]),
    adfParagraph([
      adfText('Committed Output: ', [{ type: 'strong' }]),
      adfText(
        `${params.plan.after.sim.outputPerHour.toFixed(1)} pcs/h (+${params.plan.outputGainPerHour.toFixed(1)} pcs/h) · Wait: ${params.plan.after.sim.operatorWaitPct.toFixed(1)}% · Shift Gain: +${params.extraPieces} pcs (${fobDisplay} FOB)`
      ),
    ]),
  ];
  if (params.reason) {
    panelBlocks.push(adfParagraph([adfText('Note: ', [{ type: 'strong' }]), adfText(params.reason)]));
  }

  return {
    type: 'doc',
    version: 1,
    content: [
      adfPanel('success', panelBlocks),
      adfParagraph([adfText(`Active Floor Moves on ${params.lineName}:`, [{ type: 'strong' }])]),
      adfOrderedList(moveItems),
    ],
  };
}

/** Rich ADF comment when a disruption ticket transitions to Done and shocks auto-clear. */
export function buildRecoveryAdf(params: {
  issueKey: string;
  lineName: string;
  po: ProductionOrder;
  clearedShocks: ShockEvent[];
  remainingShocks: ShockEvent[];
  currentOutputPerHour: number;
  currentWaitPct: number;
  recoveredRiskStatus: string;
  recoveredPlan: RebalancePlan;
}): AdfDocument {
  const blocks: Array<AdfParagraphNode | AdfListNode> = [
    adfParagraph([
      adfText('LinePulse Line Recovered ', [{ type: 'strong' }]),
      adfStatus('RECOVERED', 'green', 'rec'),
      adfText(` · ${params.issueKey} marked Done on ${params.lineName}`),
    ]),
    adfParagraph([
      adfText('Cleared Shocks: ', [{ type: 'strong' }]),
      adfText(summarizeShocksText(params.clearedShocks)),
      adfText('  |  '),
      adfText('Remaining Shocks: ', [{ type: 'strong' }]),
      adfText(summarizeShocksText(params.remainingShocks)),
    ]),
    adfParagraph([
      adfText('Restored Line Rate: ', [{ type: 'strong' }]),
      adfText(`${params.currentOutputPerHour.toFixed(1)} pcs/h · Wait: ${params.currentWaitPct.toFixed(1)}% · PO ${params.po.id}: `),
      adfStatus(params.recoveredRiskStatus, undefined, 'recpo'),
    ]),
  ];
  if (params.recoveredPlan.moves.length > 0) {
    blocks.push(
      adfParagraph([
        adfText('Optional Re-Seating Available: ', [{ type: 'strong' }]),
        adfText(
          `${params.recoveredPlan.after.sim.outputPerHour.toFixed(1)} pcs/h reachable by re-seating returning operators in LinePulse.`
        ),
      ])
    );
  }
  return {
    type: 'doc',
    version: 1,
    content: [adfPanel('success', blocks)],
  };
}

/** Rich ADF Shift Handover & Fair Operator Bonus Ledger table in any of the 7 global currencies. */
export function buildHandoverAdf(params: {
  lineName: string;
  dataSource: string;
  currency: Currency;
  fxLkrPerUsd: number;
  poId: string;
  cutoffDate: string;
  poRiskAfterRebalance: string;
  projectedOutputPerHour: number;
  operatorWaitPct: number;
  lineEfficiencyPct: number;
  totalWageBillLkr: number;
  totalTeamBonusPoolLkr: number;
  unitLabourCostLkr: number | null;
  rows: Array<{
    operatorName: string;
    operationName: string;
    machineId: string;
    isCoupled: boolean;
    basePayLkr: number;
    attendanceBonusLkr: number;
    pieceBonusLkr: number;
    totalPayLkr: number;
  }>;
}): AdfDocument {
  const fmt = (lkr: number) => formatCurrencyAmount(lkr, params.currency, params.fxLkrPerUsd);
  const unitTxt = params.unitLabourCostLkr !== null ? `${fmt(params.unitLabourCostLkr)} / pc` : '—';

  const tableRows = params.rows.slice(0, 16).map((r) => [
    [adfText(r.operatorName, [{ type: 'strong' }])],
    r.isCoupled
      ? [adfStatus('COUPLE O:P', 'purple', 'hc'), adfText(` ${r.operationName}`)]
      : [adfText(r.operationName)],
    [adfText(r.machineId, [{ type: 'code' }])],
    [adfText(fmt(r.basePayLkr + r.attendanceBonusLkr))],
    [adfText(fmt(r.pieceBonusLkr))],
    [adfText(fmt(r.totalPayLkr), [{ type: 'strong' }])],
  ]);

  return {
    type: 'doc',
    version: 1,
    content: [
      adfPanel('info', [
        adfParagraph([
          adfText('LinePulse Shift Handover & Fair Bonus Ledger ', [{ type: 'strong' }]),
          adfStatus(params.poRiskAfterRebalance, undefined, 'hpo'),
          adfText(` · ${params.lineName} (${params.dataSource} data)`),
        ]),
        adfParagraph([
          adfText('Export PO: ', [{ type: 'strong' }]),
          adfText(`${params.poId} (Cutoff ${params.cutoffDate}) · Output: ${params.projectedOutputPerHour.toFixed(1)} pcs/h · Efficiency: ${params.lineEfficiencyPct.toFixed(1)}% · Wait: ${params.operatorWaitPct.toFixed(1)}%`),
        ]),
        adfParagraph([
          adfText(`Payroll Summary (${params.currency}): `, [{ type: 'strong' }]),
          adfText(
            `Total Shift Wage Bill: ${fmt(params.totalWageBillLkr)} · Team Bonus Pool: ${fmt(params.totalTeamBonusPoolLkr)} · Unit Labour: ${unitTxt}`
          ),
        ]),
      ]),
      adfTable(
        [
          'Operator',
          'Assigned Operation(s)',
          'Machine Seat',
          `Base + Att. (${params.currency})`,
          `Team Bonus (${params.currency})`,
          `Total Pay (${params.currency})`,
        ],
        tableRows
      ),
    ],
  };
}
