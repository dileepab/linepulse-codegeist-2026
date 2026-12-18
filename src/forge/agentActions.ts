import {
  applyShocks,
  assessPo,
  compareEconomics,
  computeCapacity,
  computeShiftEconomics,
  formatCurrencyAmount,
  isSupportedCurrency,
  rebalance,
  toCurrency,
  type Currency,
  type ProductionLine,
  type ProductionOrder,
  type ShockEvent,
} from '../domain';
import { buildRiskAlertComment, computeIssueShockHash, isIssueTracked, processDisruptionIssue } from './eventTriggers';
import { getJiraIssue, isIssueStatusDone, logJiraFailure, postIssueComment, tryPostComment } from './jiraContext';
import { buildHandoverAdf, buildRebalanceAppliedAdf, buildRiskAlertAdf } from './richAdf';
import { computeAlertHash, parseJiraIssueToShocks } from './shockParser';
import { stableStringify } from './stableJson';
import {
  assertPlantStateFits,
  assertValidCutoffDate,
  buildShockSignature,
  clearBaselineAssignments,
  compactBaselineAssignments,
  ensureShockBuckets,
  getBaselineAssignments,
  loadPlantState,
  poAlertKey,
  poForLine,
  recomputeLineShocks,
  recordCommentCooldown,
  savePlantState,
  seededPoIssueKeyForLine,
  setActiveLine,
  setBaselineAssignments,
  type PlantState,
} from './storage';

export interface ActionRuntimeContext {
  jira?: {
    issueKey?: string;
    projectKey?: string;
  };
}

export interface ActionRequestPayload {
  inputs?: Record<string, unknown>;
  context?: ActionRuntimeContext;
  [key: string]: unknown;
}

export function todayUtcDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function extractInputs(
  payload: ActionRequestPayload | undefined,
  runtimeContext?: ActionRuntimeContext
): { inputs: Record<string, unknown>; issueKeyFromContext?: string } {
  const raw = payload ?? {};
  const nested =
    raw.inputs && typeof raw.inputs === 'object' && !Array.isArray(raw.inputs)
      ? (raw.inputs as Record<string, unknown>)
      : raw;
  const ctx =
    (raw.context && typeof raw.context === 'object' ? (raw.context as ActionRuntimeContext) : undefined) ??
    runtimeContext;
  const issueKeyFromContext = typeof ctx?.jira?.issueKey === 'string' ? ctx.jira.issueKey.trim() : undefined;
  return { inputs: nested, issueKeyFromContext };
}

function asTrimmedString(val: unknown): string | undefined {
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

function asPositiveNumber(val: unknown): number | undefined {
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) return val;
  if (typeof val === 'string' && val.trim().length > 0) {
    const parsed = Number(val);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return undefined;
}

function parseCsvIds(raw: unknown): string[] {
  if (typeof raw !== 'string') return [];
  return raw
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function resolveLine(state: PlantState, lineIdInput?: string): ProductionLine {
  const normalized = lineIdInput?.trim().toLowerCase();
  if (normalized) {
    const match = state.lines.find(
      (l) => l.id.toLowerCase() === normalized || l.name.toLowerCase().includes(normalized)
    );
    if (match) return match;
  }
  return state.lines.find((l) => l.id === state.activeLineId) ?? state.lines[0]!;
}

/**
 * The line that sews export PO `poIdInput`: the active line when its PO is that one, else the line the
 * plant's current PO belongs to, else the first such line. Undefined when no line has that PO.
 */
function lineIdForPo(state: PlantState, poIdInput: string): string | undefined {
  const wanted = poIdInput.trim().toLowerCase();
  const matches = state.lines.filter((l) => poForLine(state, l.id).id.toLowerCase() === wanted);
  return (
    matches.find((l) => l.id === state.activeLineId) ??
    matches.find((l) => l.id === state.po.lineId) ??
    matches[0]
  )?.id;
}

/** "PO-2041 (line-a, line-b), PO-BRA-01 (line-gsd-bra)" for an unknown-PO message. */
function knownPoList(state: PlantState): string {
  const linesByPo = new Map<string, string[]>();
  for (const l of state.lines) {
    const id = poForLine(state, l.id).id;
    linesByPo.set(id, [...(linesByPo.get(id) ?? []), l.id]);
  }
  return Array.from(linesByPo, ([po, ids]) => `${po} (${ids.join(', ')})`).join(', ');
}

function normalizeOperatorId(rawId: string, line: ProductionLine): string {
  const hit = line.operators.find((op) => op.id.toLowerCase() === rawId.toLowerCase());
  return hit ? hit.id : rawId;
}

function normalizeMachineId(rawId: string, line: ProductionLine): string {
  const hit = line.machines.find((m) => m.id.toLowerCase() === rawId.toLowerCase());
  return hit ? hit.id : rawId;
}

function normalizeOperationId(rawId: string, line: ProductionLine): string {
  const hit = line.style.operations.find(
    (op) => op.id.toLowerCase() === rawId.toLowerCase() || op.name.toLowerCase().includes(rawId.toLowerCase())
  );
  return hit ? hit.id : rawId;
}

/** True for the linked Export PO issue: the seeded PO key, the "linepulse-po" label, or a "[PO-" summary. */
export function isLinePulsePoIssue(
  state: PlantState,
  issue: { key: string; fields: { summary?: string; labels?: string[] } }
): boolean {
  return (
    issue.key === state.seeded?.poIssueKey ||
    (issue.fields.labels ?? []).includes('linepulse-po') ||
    (issue.fields.summary ?? '').includes('[PO-')
  );
}

export function mergeShockLists(base: ShockEvent[], incoming: ShockEvent[]): ShockEvent[] {
  const byKey = new Map<string, ShockEvent>();
  for (const s of [...base, ...incoming]) {
    const key =
      s.type === 'ABSENT'
        ? `ABSENT:${s.operatorId.toLowerCase()}`
        : s.type === 'MACHINE_DOWN'
          ? `DOWN:${s.machineId.toLowerCase()}`
          : `REWORK:${s.operationId.toLowerCase()}`;
    byKey.set(key, s);
  }
  return Array.from(byKey.values());
}

/**
 * Evaluates baseline + optimal rebalance metrics without mutating KVS storage. The line is judged
 * against its own PO (poForLine), with `poOverride` applied on top.
 */
export function evaluateScenario(
  state: PlantState,
  options: {
    lineId?: string;
    shocks?: ShockEvent[];
    poOverride?: Partial<ProductionOrder>;
    todayDate?: string;
  } = {}
) {
  const line = resolveLine(state, options.lineId);
  const shocks = options.shocks ?? state.shocksByLine[line.id] ?? [];
  const po: ProductionOrder = { ...poForLine(state, line.id), ...(options.poOverride ?? {}) };
  const today = options.todayDate ?? todayUtcDate();

  const effective = applyShocks(line, shocks);
  const capacity = computeCapacity(line, effective);
  const plan = rebalance(line, shocks);
  const beforeEcon = computeShiftEconomics(line, plan.before.sim, effective.presentOperatorIds, state.payroll);
  const naiveEcon = computeShiftEconomics(
    plan.naiveFix.line,
    plan.naiveFix.sim,
    effective.presentOperatorIds,
    state.payroll
  );
  const afterEcon = computeShiftEconomics(plan.after.line, plan.after.sim, effective.presentOperatorIds, state.payroll);
  const econDiff = compareEconomics(beforeEcon, afterEcon);
  const econDiffVsNaive = compareEconomics(naiveEcon, afterEcon);
  const supervisorEcon = computeShiftEconomics(
    plan.supervisorFix.line,
    plan.supervisorFix.sim,
    effective.presentOperatorIds,
    state.payroll
  );
  const econDiffVsSupervisor = compareEconomics(supervisorEcon, afterEcon);
  const beforePoRisk = assessPo(po, plan.before.sim.outputPerHour, today);
  const naivePoRisk = assessPo(po, plan.naiveFix.sim.outputPerHour, today);
  const supervisorPoRisk = assessPo(po, plan.supervisorFix.sim.outputPerHour, today);
  const afterPoRisk = assessPo(po, plan.after.sim.outputPerHour, today);

  return {
    line,
    shocks,
    effective,
    po,
    today,
    capacity,
    plan,
    beforeEcon,
    naiveEcon,
    afterEcon,
    econDiff,
    econDiffVsNaive,
    supervisorEcon,
    econDiffVsSupervisor,
    beforePoRisk,
    naivePoRisk,
    supervisorPoRisk,
    afterPoRisk,
  };
}

/**
 * Before an Apply Rebalance from a Jira issue: when `issueKey` is an open LinePulse disruption whose
 * parsed shocks are not all tracked in its line's issue bucket (an open floor call after Reset or
 * re-seed, or an issue whose chip was toggled off), adds them there, as the issue panel previews
 * them merged into the line, so the commit uses the plan the panel showed. No alert comment is
 * posted. Nothing changes when the issue cannot be fetched, is Done, is not a disruption, or names
 * another line than `lineId`. Returns the issue's line id when its shocks were added.
 */
export async function trackOpenIssueShocks(
  state: PlantState,
  issueKey: string,
  lineId?: string
): Promise<string | undefined> {
  let issue: Awaited<ReturnType<typeof getJiraIssue>>;
  try {
    issue = await getJiraIssue(issueKey);
  } catch (err) {
    logJiraFailure(`Apply Rebalance could not check ${issueKey}; applying the line's tracked shocks`, err);
    return undefined;
  }
  if (isIssueStatusDone(issue.fields.status)) {
    return undefined;
  }
  const parsed = parseJiraIssueToShocks(
    { summary: issue.fields.summary, description: issue.fields.description, labels: issue.fields.labels },
    state.lines,
    state.activeLineId
  );
  if (!parsed.isDisruption || parsed.shocks.length === 0) {
    return undefined;
  }
  if (lineId && resolveLine(state, lineId).id !== parsed.lineId) {
    return undefined;
  }
  ensureShockBuckets(state);
  const bucket = state.issueShocksByLine![parsed.lineId];
  if (!bucket) {
    return undefined;
  }
  const tracked = new Set((bucket[issue.key] ?? []).map((s) => stableStringify(s)));
  if (parsed.shocks.every((s) => tracked.has(stableStringify(s)))) {
    return undefined;
  }
  // An issue is tracked on one line only (as the trigger does).
  for (const [otherLineId, byIssue] of Object.entries(state.issueShocksByLine!)) {
    if (otherLineId !== parsed.lineId && byIssue[issue.key]) {
      delete byIssue[issue.key];
      recomputeLineShocks(state, otherLineId);
    }
  }
  bucket[issue.key] = mergeShockLists(bucket[issue.key] ?? [], parsed.shocks);
  recomputeLineShocks(state, parsed.lineId);
  return parsed.lineId;
}

/**
 * Shared mutation helper used by both the UI resolver and Rovo Agent/MCP actions
 * to commit optimal line rebalances to Forge KVS and update Jira issues cleanly.
 */
export async function commitLineRebalance(
  state: PlantState,
  options: {
    lineId?: string;
    issueKey?: string;
    reason?: string;
    todayDate?: string;
  } = {}
) {
  const targetLine = resolveLine(state, options.lineId);
  const idx = state.lines.findIndex((l) => l.id === targetLine.id);
  const line = state.lines[idx]!;
  const shocks = state.shocksByLine[line.id] ?? [];
  const today = options.todayDate ?? todayUtcDate();
  const linePo = poForLine(state, line.id);

  const plan = rebalance(line, shocks);
  const present = applyShocks(line, shocks).presentOperatorIds;
  const beforeEcon = computeShiftEconomics(line, plan.before.sim, present, state.payroll);
  const afterEcon = computeShiftEconomics(plan.after.line, plan.after.sim, present, state.payroll);
  const econDiff = compareEconomics(beforeEcon, afterEcon);
  const afterRisk = assessPo(linePo, plan.after.sim.outputPerHour, today);

  if (plan.after.sim.outputPerHour > 0) {
    // Keep the stations from before the first rebalance under these shocks; recomputeLineShocks puts
    // them back once the line has no shocks left, so returning operators are re-seated. The baseline
    // is re-stored compactly against the new stations (only what the rebalances changed in full).
    const baseline =
      getBaselineAssignments(line) ?? (shocks.length > 0 ? line.assignments.map((a) => ({ ...a })) : undefined);
    const afterLine = plan.after.line;
    clearBaselineAssignments(afterLine);
    if (baseline) {
      setBaselineAssignments(afterLine, baseline);
    }
    state.lines[idx] = afterLine;
  }
  setActiveLine(state, line.id);
  compactBaselineAssignments(state);

  const noteLine = options.reason ? `Reason: ${options.reason}` : undefined;
  const moveSummary =
    plan.moves.length > 0
      ? plan.moves.map((m, i) => `${i + 1}. ${m.reason}`)
      : ['Station assignment was already at optimal capacity.'];

  const commentParagraphs = [
    `[LinePulse Rebalance Applied] ${line.name} updated.`,
    `New Output: ${plan.after.sim.outputPerHour.toFixed(1)} pcs/h (+${plan.outputGainPerHour.toFixed(1)} pcs/h) | Operator Wait: ${plan.after.sim.operatorWaitPct.toFixed(1)}% | PO Risk: ${afterRisk.status}.`,
    `Shift Economic Gain: +${econDiff.extraPieces} pcs (+$${econDiff.extraRevenueUSD.toFixed(2)} USD FOB)`,
    ...(noteLine ? [noteLine] : []),
    ...moveSummary,
  ];

  const appliedAdf = buildRebalanceAppliedAdf({
    lineName: line.name,
    po: linePo,
    plan,
    afterRiskStatus: afterRisk.status,
    extraPieces: econDiff.extraPieces,
    extraRevenueUsd: econDiff.extraRevenueUSD,
    currency: state.currency,
    fxLkrPerUsd: state.payroll.fxLkrPerUsd,
    reason: options.reason,
  });

  const commentedIssueKeys: string[] = [];
  const commentWarnings: string[] = [];
  // The seeded PO issue gets the plan only for the line it was seeded for (it cites that line's own PO),
  // also when Apply was started from it; a line without one posts only to the issue Apply came from.
  const poIssueKey = seededPoIssueKeyForLine(state, line.id);
  const otherLinePoIssueKey = state.seeded?.poIssueKey !== poIssueKey ? state.seeded?.poIssueKey : undefined;
  const targets = Array.from(
    new Set(
      [poIssueKey, options.issueKey?.trim()].filter(
        (k): k is string => Boolean(k) && k !== otherLinePoIssueKey
      )
    )
  );
  const shockSignature = buildShockSignature(shocks);
  // The PO issue's cooldown is per line, like its trigger alert dedupe.
  const cooldownKeyOf = (key: string) => (key === state.seeded?.poIssueKey ? poAlertKey(key, line.id) : key);
  // Once the plan is posted to the PO issue, its alert dedupe hash is the committed line's, so the next
  // Sync does not post the same line state to it again as a zero-gain alert.
  const poAlertHash =
    poIssueKey && targets.includes(poIssueKey)
      ? computeAlertHash(state.lines[idx]!, shocks, poForLine(state, line.id))
      : undefined;
  // Fail before any comment is posted when the new state could not be saved (KVS value size limit);
  // the caller's state object is left changed, so callers discard it (each request loads its own).
  assertPlantStateFits(
    state,
    `Apply Rebalance on ${line.name}`,
    targets.reduce(
      (n, key) =>
        n +
        cooldownKeyOf(key).length +
        shockSignature.length +
        32 +
        (key === poIssueKey && poAlertHash ? poAlertKey(key, line.id).length + poAlertHash.length + 8 : 0),
      0
    ),
    'No Jira comment was posted.'
  );
  const nowMs = Date.now();
  for (const key of targets) {
    if (await tryPostComment(postIssueComment, key, commentParagraphs, appliedAdf, commentWarnings)) {
      recordCommentCooldown(state, cooldownKeyOf(key), shockSignature, nowMs);
      if (key === poIssueKey && poAlertHash) {
        state.lastAlertHashes[poAlertKey(key, line.id)] = poAlertHash;
      }
      commentedIssueKeys.push(key);
    }
  }

  await savePlantState(state);
  return { state, line: plan.after.line, plan, afterRisk, econDiff, commentedIssueKeys, commentWarnings };
}

/** Rovo/MCP Action 1: Check Export PO vessel cutoff status & current line bottlenecks. */
export async function rovoGetPoStatus(payload?: ActionRequestPayload, context?: ActionRuntimeContext) {
  const { inputs } = extractInputs(payload, context);
  const state = await loadPlantState();
  const rawCutoffOverride = asTrimmedString(inputs.cutoffDate);
  // A typo such as a 6-digit year would make the day-by-day cutoff check run until the action times out.
  const cutoffOverride = rawCutoffOverride ? assertValidCutoffDate(rawCutoffOverride, todayUtcDate()) : undefined;
  let lineId = asTrimmedString(inputs.lineId);
  // A question about a named PO ("Will PO-2041 make its cutoff?") is answered on the line that sews
  // it, not on whichever line the dashboard has open.
  const poId = asTrimmedString(inputs.poId);
  if (poId) {
    const poLineId = lineIdForPo(state, poId);
    if (!poLineId) {
      throw new Error(`No LinePulse line has export PO ${poId}. Known POs: ${knownPoList(state)}.`);
    }
    if (lineId) {
      const requested = resolveLine(state, lineId);
      const requestedPoId = poForLine(state, requested.id).id;
      if (requestedPoId.toLowerCase() !== poId.toLowerCase()) {
        throw new Error(`Line ${requested.id} sews ${requestedPoId}, not ${poId}. Ask with one of them, or leave the line out.`);
      }
    } else {
      lineId = poLineId;
    }
  }

  const evalResult = evaluateScenario(state, {
    lineId,
    poOverride: cutoffOverride ? { cutoffDate: cutoffOverride } : undefined,
  });
  const remainingPieces = Math.max(0, evalResult.po.quantity - evalResult.po.completedQty);

  return {
    dataSource: evalResult.line.dataSource,
    lineId: evalResult.line.id,
    lineName: evalResult.line.name,
    poId: evalResult.po.id,
    cutoffDate: evalResult.po.cutoffDate,
    remainingPieces,
    activeShocks: evalResult.shocks,
    baseline: {
      outputPerHour: evalResult.plan.before.sim.outputPerHour,
      shiftTotalPieces: evalResult.plan.before.sim.totalOutput,
      operatorWaitPct: evalResult.plan.before.sim.operatorWaitPct,
      lineEfficiencyPct: evalResult.plan.before.sim.lineEfficiencyPct,
      bottleneckOperationId: evalResult.plan.before.sim.bottleneckOperationId,
      poRiskStatus: evalResult.beforePoRisk.status,
      slackHours: evalResult.beforePoRisk.slackHours,
    },
    naiveMachineSwapFix: {
      outputPerHour: evalResult.plan.naiveFix.sim.outputPerHour,
      shiftTotalPieces: evalResult.plan.naiveFix.sim.totalOutput,
      operatorWaitPct: evalResult.plan.naiveFix.sim.operatorWaitPct,
      lineEfficiencyPct: evalResult.plan.naiveFix.sim.lineEfficiencyPct,
      bottleneckOperationId: evalResult.plan.naiveFix.sim.bottleneckOperationId,
      poRiskStatus: evalResult.naivePoRisk.status,
      slackHours: evalResult.naivePoRisk.slackHours,
    },
    gainVsNaiveFix: {
      extraOutputPerHour: evalResult.plan.outputGainVsNaivePerHour,
      gainPct: evalResult.plan.outputGainVsNaivePct,
      waitPctDrop: evalResult.plan.waitPctDropVsNaive,
      extraShiftPieces: evalResult.econDiffVsNaive.extraPieces,
      extraFobRevenueUsd: evalResult.econDiffVsNaive.extraRevenueUSD,
    },
    supervisorRuleOfThumbFix: {
      description:
        'Whole-operator moves a floor supervisor would make by hand (fill vacant stations, move helpers to the slowest station); no Couple O:P splitting.',
      outputPerHour: evalResult.plan.supervisorFix.sim.outputPerHour,
      shiftTotalPieces: evalResult.plan.supervisorFix.sim.totalOutput,
      operatorWaitPct: evalResult.plan.supervisorFix.sim.operatorWaitPct,
      bottleneckOperationId: evalResult.plan.supervisorFix.sim.bottleneckOperationId,
      poRiskStatus: evalResult.supervisorPoRisk.status,
    },
    gainVsSupervisorRule: {
      extraOutputPerHour: evalResult.plan.outputGainVsSupervisorPerHour,
      gainPct: evalResult.plan.outputGainVsSupervisorPct,
      waitPctDrop: evalResult.plan.waitPctDropVsSupervisor,
      extraShiftPieces: evalResult.econDiffVsSupervisor.extraPieces,
    },
    withRecommendedRebalance: {
      outputPerHour: evalResult.plan.after.sim.outputPerHour,
      shiftTotalPieces: evalResult.plan.after.sim.totalOutput,
      operatorWaitPct: evalResult.plan.after.sim.operatorWaitPct,
      lineEfficiencyPct: evalResult.plan.after.sim.lineEfficiencyPct,
      bottleneckOperationId: evalResult.plan.after.sim.bottleneckOperationId,
      poRiskStatus: evalResult.afterPoRisk.status,
      slackHours: evalResult.afterPoRisk.slackHours,
      extraShiftPieces: evalResult.econDiff.extraPieces,
      extraFobRevenueUsd: evalResult.econDiff.extraRevenueUSD,
      recommendedMoveCount: evalResult.plan.moves.length,
      recommendedMoves: evalResult.plan.moves.map((m) => m.reason),
    },
    // Only the issues seeded for this line (or a seed that predates per-line seeding).
    linkedJiraIssues:
      state.seeded && seededPoIssueKeyForLine(state, evalResult.line.id)
        ? { poIssueKey: state.seeded.poIssueKey, shockIssueKey: state.seeded.shockIssueKey }
        : null,
  };
}

/** Rovo/MCP Action 2: Simulate floor shocks or inspect a Jira disruption issue without mutating KVS. */
export async function rovoSimulateShock(payload?: ActionRequestPayload, context?: ActionRuntimeContext) {
  const { inputs, issueKeyFromContext } = extractInputs(payload, context);
  const state = await loadPlantState();
  const explicitIssueKey = asTrimmedString(inputs.issueKey) ?? issueKeyFromContext;
  let targetLine = resolveLine(state, asTrimmedString(inputs.lineId));
  let jiraParsedShocks: ShockEvent[] = [];

  if (explicitIssueKey) {
    const issue = await getJiraIssue(explicitIssueKey);
    const parsed = parseJiraIssueToShocks(
      {
        summary: issue.fields.summary,
        description: issue.fields.description,
        labels: issue.fields.labels,
      },
      state.lines,
      targetLine.id
    );
    targetLine = resolveLine(state, parsed.lineId);
    jiraParsedShocks = parsed.shocks;
  }

  const manualShocks: ShockEvent[] = [];
  for (const rawOp of parseCsvIds(inputs.absentOperatorIds)) {
    manualShocks.push({ type: 'ABSENT', operatorId: normalizeOperatorId(rawOp, targetLine) });
  }
  for (const rawMach of parseCsvIds(inputs.downMachineIds)) {
    manualShocks.push({ type: 'MACHINE_DOWN', machineId: normalizeMachineId(rawMach, targetLine) });
  }
  const reworkOp = asTrimmedString(inputs.reworkOperationId);
  const reworkPct = asPositiveNumber(inputs.reworkRatePct);
  if (reworkOp && reworkPct !== undefined) {
    const clampedRate = Math.min(0.9, Math.max(0.01, reworkPct / 100));
    manualShocks.push({
      type: 'REWORK_SPIKE',
      operationId: normalizeOperationId(reworkOp, targetLine),
      reworkRate: clampedRate,
    });
  }

  const baseShocks = state.shocksByLine[targetLine.id] ?? [];
  const combinedShocks = mergeShockLists(baseShocks, [...jiraParsedShocks, ...manualShocks]);

  const orderQty = asPositiveNumber(inputs.orderQty);
  const rawCutoffDate = asTrimmedString(inputs.cutoffDate);
  const cutoffDate = rawCutoffDate ? assertValidCutoffDate(rawCutoffDate, todayUtcDate()) : undefined;
  const evalResult = evaluateScenario(state, {
    lineId: targetLine.id,
    shocks: combinedShocks,
    poOverride: {
      ...(orderQty ? { quantity: Math.round(orderQty) } : {}),
      ...(cutoffDate ? { cutoffDate } : {}),
    },
  });
  const fx = state.payroll.fxLkrPerUsd;

  return {
    dataSource: evalResult.line.dataSource,
    inspectedIssueKey: explicitIssueKey ?? null,
    lineId: evalResult.line.id,
    lineName: evalResult.line.name,
    simulatedShocks: evalResult.shocks,
    before: {
      outputPerHour: evalResult.plan.before.sim.outputPerHour,
      shiftTotalPieces: evalResult.plan.before.sim.totalOutput,
      operatorWaitPct: evalResult.plan.before.sim.operatorWaitPct,
      lineEfficiencyPct: evalResult.plan.before.sim.lineEfficiencyPct,
      bottleneckOperationId: evalResult.plan.before.sim.bottleneckOperationId,
      poRiskStatus: evalResult.beforePoRisk.status,
      slackHours: evalResult.beforePoRisk.slackHours,
    },
    naiveMachineSwapFix: {
      outputPerHour: evalResult.plan.naiveFix.sim.outputPerHour,
      shiftTotalPieces: evalResult.plan.naiveFix.sim.totalOutput,
      operatorWaitPct: evalResult.plan.naiveFix.sim.operatorWaitPct,
      lineEfficiencyPct: evalResult.plan.naiveFix.sim.lineEfficiencyPct,
      bottleneckOperationId: evalResult.plan.naiveFix.sim.bottleneckOperationId,
      poRiskStatus: evalResult.naivePoRisk.status,
      slackHours: evalResult.naivePoRisk.slackHours,
    },
    gainVsNaiveFix: {
      extraOutputPerHour: evalResult.plan.outputGainVsNaivePerHour,
      gainPct: evalResult.plan.outputGainVsNaivePct,
      waitPctDrop: evalResult.plan.waitPctDropVsNaive,
      extraShiftPieces: evalResult.econDiffVsNaive.extraPieces,
      extraFobRevenueUsd: evalResult.econDiffVsNaive.extraRevenueUSD,
    },
    supervisorRuleOfThumbFix: {
      description:
        'Whole-operator moves a floor supervisor would make by hand (fill vacant stations, move helpers to the slowest station); no Couple O:P splitting.',
      outputPerHour: evalResult.plan.supervisorFix.sim.outputPerHour,
      shiftTotalPieces: evalResult.plan.supervisorFix.sim.totalOutput,
      operatorWaitPct: evalResult.plan.supervisorFix.sim.operatorWaitPct,
      bottleneckOperationId: evalResult.plan.supervisorFix.sim.bottleneckOperationId,
      poRiskStatus: evalResult.supervisorPoRisk.status,
    },
    gainVsSupervisorRule: {
      extraOutputPerHour: evalResult.plan.outputGainVsSupervisorPerHour,
      gainPct: evalResult.plan.outputGainVsSupervisorPct,
      waitPctDrop: evalResult.plan.waitPctDropVsSupervisor,
      extraShiftPieces: evalResult.econDiffVsSupervisor.extraPieces,
    },
    afterRebalance: {
      outputPerHour: evalResult.plan.after.sim.outputPerHour,
      shiftTotalPieces: evalResult.plan.after.sim.totalOutput,
      operatorWaitPct: evalResult.plan.after.sim.operatorWaitPct,
      lineEfficiencyPct: evalResult.plan.after.sim.lineEfficiencyPct,
      bottleneckOperationId: evalResult.plan.after.sim.bottleneckOperationId,
      poRiskStatus: evalResult.afterPoRisk.status,
      slackHours: evalResult.afterPoRisk.slackHours,
    },
    economicsImpact: {
      extraPieces: evalResult.econDiff.extraPieces,
      extraFobRevenueUsd: evalResult.econDiff.extraRevenueUSD,
      extraFobRevenueLkr: Number((evalResult.econDiff.extraRevenueUSD * fx).toFixed(2)),
      extraIncentivePerOperatorLkr: evalResult.econDiff.extraIncentivePerOperatorLKR,
    },
    moves: evalResult.plan.moves,
  };
}

/** Builds structured Shift Handover & Fair Operator Bonus payload shared by Rovo, MCP, and Jira fallback export. */
export function buildHandoverBriefData(
  state: PlantState,
  options: { lineId?: string; currency?: string } = {}
) {
  const currencyRaw = asTrimmedString(options.currency)?.toUpperCase();
  const currency: Currency = isSupportedCurrency(currencyRaw) ? currencyRaw : state.currency;
  const evalResult = evaluateScenario(state, { lineId: asTrimmedString(options.lineId) });
  const fx = state.payroll.fxLkrPerUsd;

  const assignmentByOp = new Map<string, { operationNames: string[]; machineIds: string[] }>();
  for (const a of evalResult.plan.after.line.assignments) {
    const op = evalResult.plan.after.line.style.operations.find((o) => o.id === a.operationId);
    const baseName = op?.name ?? a.operationId;
    const shareLabel =
      a.share !== undefined && a.share < 0.999
        ? `${baseName} (${Math.round(a.share * 100)}%)`
        : baseName;
    const prev = assignmentByOp.get(a.operatorId) ?? { operationNames: [], machineIds: [] };
    prev.operationNames.push(shareLabel);
    if (!prev.machineIds.includes(a.machineId)) {
      prev.machineIds.push(a.machineId);
    }
    assignmentByOp.set(a.operatorId, prev);
  }
  const opNameById = new Map(evalResult.plan.after.line.operators.map((op) => [op.id, op.name]));
  const toUsd = (lkr: number) => Number(toCurrency(lkr, 'USD', fx).toFixed(2));

  return {
    dataSource: evalResult.line.dataSource,
    lineId: evalResult.line.id,
    lineName: evalResult.line.name,
    currency,
    poId: evalResult.po.id,
    cutoffDate: evalResult.po.cutoffDate,
    poRiskAfterRebalance: evalResult.afterPoRisk.status,
    projectedOutputPerHour: evalResult.plan.after.sim.outputPerHour,
    operatorWaitPct: evalResult.plan.after.sim.operatorWaitPct,
    lineEfficiencyPct: evalResult.plan.after.sim.lineEfficiencyPct,
    shiftEconomics: {
      unitLabourCostUsd:
        evalResult.afterEcon.labourCostPerPieceLKR !== null
          ? toUsd(evalResult.afterEcon.labourCostPerPieceLKR)
          : null,
      unitLabourCostLkr: evalResult.afterEcon.labourCostPerPieceLKR,
      totalTeamBonusPoolUsd: toUsd(evalResult.afterEcon.teamIncentivePoolLKR),
      totalTeamBonusPoolLkr: evalResult.afterEcon.teamIncentivePoolLKR,
      totalWageBillUsd: toUsd(evalResult.afterEcon.labourCostLKR),
      totalWageBillLkr: evalResult.afterEcon.labourCostLKR,
    },
    operatorPayAndAssignments: evalResult.afterEcon.ledger.map((row) => {
      const assign = assignmentByOp.get(row.operatorId);
      return {
        operatorId: row.operatorId,
        operatorName: opNameById.get(row.operatorId) ?? row.operatorId,
        operationName:
          assign && assign.operationNames.length > 0 ? assign.operationNames.join(' + ') : 'Unassigned',
        machineId:
          assign && assign.machineIds.length > 0 ? assign.machineIds.join(' + ') : 'None',
        isCoupled: Boolean(assign && assign.operationNames.length > 1),
        basePayUsd: toUsd(row.basePayLKR),
        basePayLkr: row.basePayLKR,
        attendanceBonusUsd: toUsd(row.attendanceBonusLKR),
        attendanceBonusLkr: row.attendanceBonusLKR,
        pieceBonusUsd: toUsd(row.teamBonusLKR),
        pieceBonusLkr: row.teamBonusLKR,
        totalPayUsd: toUsd(row.totalLKR),
        totalPayLkr: row.totalLKR,
      };
    }),
  };
}

/** Rovo/MCP Action 3: Produce Shift Handover & Fair Operator Bonus sheet in USD/LKR. */
export async function rovoGetHandoverBrief(payload?: ActionRequestPayload, context?: ActionRuntimeContext) {
  const { inputs } = extractInputs(payload, context);
  const state = await loadPlantState();
  return buildHandoverBriefData(state, {
    lineId: asTrimmedString(inputs.lineId),
    currency: asTrimmedString(inputs.currency),
  });
}

/** Posts structured Shift Handover & Fair Operator Bonus summary to a Jira PO or disruption issue (Jira-only compatible fallback). */
export async function postHandoverComment(
  state: PlantState,
  options: { issueKey?: string; lineId?: string; currency?: string } = {}
) {
  // Default target: the seeded Export PO issue, but only for the line it was seeded for, so a
  // handover never lands on another line's PO issue (also when that issue is named explicitly).
  const handoverLineId = asTrimmedString(options.lineId) ?? state.activeLineId;
  const explicitKey = asTrimmedString(options.issueKey);
  const otherLinePoIssue =
    explicitKey !== undefined &&
    explicitKey === state.seeded?.poIssueKey &&
    !seededPoIssueKeyForLine(state, handoverLineId);
  const targetKey = otherLinePoIssue
    ? undefined
    : (explicitKey ?? seededPoIssueKeyForLine(state, handoverLineId) ?? undefined);
  if (!targetKey) {
    throw new Error(
      state.seeded?.poIssueKey
        ? 'This line has no seeded Export PO issue. Click Seed Jira Demo on this line, or post the handover from the issue panel of one of its Jira issues.'
        : 'Seed a Jira demo or select an issue first before posting Shift Handover.'
    );
  }
  const brief = buildHandoverBriefData(state, { lineId: options.lineId, currency: options.currency });
  const fx = state.payroll.fxLkrPerUsd;
  const topRows = brief.operatorPayAndAssignments.slice(0, 6).map((row) => {
    const pay = formatCurrencyAmount(row.totalPayLkr, brief.currency, fx);
    return `- ${row.operatorName}: ${row.operationName} [${row.machineId}] -> ${pay}`;
  });
  const totalWage = formatCurrencyAmount(brief.shiftEconomics.totalWageBillLkr, brief.currency, fx);
  const bonusPool = formatCurrencyAmount(brief.shiftEconomics.totalTeamBonusPoolLkr, brief.currency, fx);

  const handoverAdf = buildHandoverAdf({
    lineName: brief.lineName,
    dataSource: brief.dataSource,
    currency: brief.currency,
    fxLkrPerUsd: fx,
    poId: brief.poId,
    cutoffDate: brief.cutoffDate,
    poRiskAfterRebalance: brief.poRiskAfterRebalance,
    projectedOutputPerHour: brief.projectedOutputPerHour,
    operatorWaitPct: brief.operatorWaitPct,
    lineEfficiencyPct: brief.lineEfficiencyPct,
    totalWageBillLkr: brief.shiftEconomics.totalWageBillLkr,
    totalTeamBonusPoolLkr: brief.shiftEconomics.totalTeamBonusPoolLkr,
    unitLabourCostLkr: brief.shiftEconomics.unitLabourCostLkr,
    rows: brief.operatorPayAndAssignments,
  });

  await postIssueComment(
    targetKey,
    [
      `[LinePulse Shift Handover & Fair Bonus Sheet] ${brief.lineName} (${brief.dataSource} data)`,
      `Export Order: ${brief.poId} (Cutoff ${brief.cutoffDate}) | PO Risk: ${brief.poRiskAfterRebalance} | Output: ${brief.projectedOutputPerHour.toFixed(1)} pcs/h | Wait: ${brief.operatorWaitPct.toFixed(1)}% | Efficiency: ${brief.lineEfficiencyPct.toFixed(1)}%`,
      `Shift Wage Bill (${brief.currency}): ${totalWage} | Team Bonus Pool: ${bonusPool}`,
      `Station Roster (Top ${topRows.length} of ${brief.operatorPayAndAssignments.length} operators):`,
      ...topRows,
    ],
    handoverAdf
  );

  return { posted: true, targetIssueKey: targetKey, brief };
}

/** Rovo/MCP Action 4: Apply optimal rebalance to Forge KVS and comment on Jira PO/trigger issues. */
export async function rovoApplyRebalance(payload?: ActionRequestPayload, context?: ActionRuntimeContext) {
  const { inputs, issueKeyFromContext } = extractInputs(payload, context);
  const state = await loadPlantState();
  const committed = await commitLineRebalance(state, {
    lineId: asTrimmedString(inputs.lineId),
    issueKey: asTrimmedString(inputs.issueKey) ?? issueKeyFromContext,
    reason: asTrimmedString(inputs.reason),
  });

  return {
    applied: true,
    lineId: committed.line.id,
    lineName: committed.line.name,
    newOutputPerHour: committed.plan.after.sim.outputPerHour,
    newOperatorWaitPct: committed.plan.after.sim.operatorWaitPct,
    poRiskStatus: committed.afterRisk.status,
    extraPieces: committed.econDiff.extraPieces,
    extraFobRevenueUsd: committed.econDiff.extraRevenueUSD,
    commentedIssueKeys: committed.commentedIssueKeys,
    commentWarnings: committed.commentWarnings,
    movesApplied: committed.plan.moves.length,
  };
}

/**
 * Rovo/MCP Action 5: Analyze a Jira disruption work item and post a deterministic risk + rebalance
 * plan onto that issue (and the Export PO issue seeded for its line), bypassing dedupe when explicitly
 * requested by a user/agent.
 * Refuses a Done issue and an issue that is neither a floor disruption nor the Export PO issue.
 */
export async function rovoPostIssuePlan(payload?: ActionRequestPayload, context?: ActionRuntimeContext) {
  const { inputs, issueKeyFromContext } = extractInputs(payload, context);
  const issueKey = asTrimmedString(inputs.issueKey) ?? issueKeyFromContext;
  if (!issueKey) {
    throw new Error('Provide a Jira issueKey (e.g. "GP-2") or invoke this action from a Jira work item.');
  }

  const state = await loadPlantState();
  const issue = await getJiraIssue(issueKey);
  const today = todayUtcDate();
  const parsed = parseJiraIssueToShocks(
    { summary: issue.fields.summary, description: issue.fields.description, labels: issue.fields.labels },
    state.lines,
    state.activeLineId
  );
  if (isIssueStatusDone(issue.fields.status)) {
    // Only a disruption (or an issue whose shocks LinePulse tracks) ever held a station, as the panel's
    // Resolved banner; a Done Export PO or unrelated issue did not.
    throw new Error(
      parsed.isDisruption || isIssueTracked(state, issue.key)
        ? `${issue.key} is Done: LinePulse cleared its station hold when it was resolved, so no plan was posted. Reopen it to analyze it again.`
        : `${issue.key} is Done, so no plan was posted. Reopen it to analyze it.`
    );
  }
  if (!parsed.isDisruption && !isLinePulsePoIssue(state, issue)) {
    throw new Error(
      `${issue.key} is not a LinePulse floor disruption: no machine breakdown, absent operator or rework spike was found in its summary, description or labels, and it is not the linked Export PO issue. Nothing was posted.`
    );
  }

  // Run standard trigger pipeline first; if already deduplicated by the background trigger,
  // post a fresh explicit agent summary anyway so the assigned agent always answers on the issue.
  const triggerResult = await processDisruptionIssue(
    state,
    {
      key: issue.key,
      summary: issue.fields.summary,
      description: issue.fields.description,
      labels: issue.fields.labels,
      isDone: false,
    },
    today
  );
  const commentWarnings = [...triggerResult.commentWarnings];
  // Use the keys this call actually commented on: when every trigger post failed, no event is logged,
  // so recentEvents[0] may be an older event.
  const alreadyCommented = triggerResult.commentedIssueKeys;
  const latest = alreadyCommented.length > 0 ? triggerResult.state.recentEvents[0] : undefined;

  if (alreadyCommented.includes(issue.key)) {
    return {
      posted: true,
      issueKey: issue.key,
      poRiskStatus: latest?.poRiskStatus ?? 'UNKNOWN',
      commentedIssueKeys: alreadyCommented,
      commentWarnings,
    };
  }

  // The issue's own line (for the seeded PO issue: the line it was seeded for, else the line its text
  // names, else the active line) and its PO.
  const seeded = triggerResult.state.seeded;
  const planLineId =
    !parsed.isDisruption && seeded?.lineId && issue.key === seeded.poIssueKey ? seeded.lineId : parsed.lineId;
  const evalResult = evaluateScenario(triggerResult.state, { lineId: planLineId });
  const alertParams = {
    triggerIssueKey: issue.key,
    lineName: evalResult.line.name,
    po: evalResult.po,
    shocks: evalResult.shocks,
    plan: evalResult.plan,
    todayDate: today,
    extraPieces: evalResult.econDiff.extraPieces,
    extraRevenueUsd: evalResult.econDiff.extraRevenueUSD,
    currency: triggerResult.state.currency,
    fxLkrPerUsd: triggerResult.state.payroll.fxLkrPerUsd,
  };
  const commentLines = buildRiskAlertComment(alertParams);
  const alertAdf = buildRiskAlertAdf(alertParams);

  // The seeded PO issue gets the plan only for the line it was seeded for (it cites that line's own PO);
  // as the issue itself, its plan is about that line too (planLineId).
  const targets = Array.from(
    new Set(
      [issue.key, seededPoIssueKeyForLine(triggerResult.state, evalResult.line.id)].filter((k): k is string =>
        Boolean(k)
      )
    )
  ).filter((k) => !alreadyCommented.includes(k));
  const shockSignature = buildShockSignature(evalResult.shocks);
  const nowMs = Date.now();
  const recordPlanPosted = (target: PlantState, key: string) => {
    if (key === issue.key && parsed.isDisruption) {
      // Same per-issue dedupe as the trigger, so a later Sync does not post this alert again.
      target.lastAlertHashes[`issue:${key}`] = computeIssueShockHash(parsed.lineId, parsed.shocks);
      recordCommentCooldown(target, key, buildShockSignature(parsed.shocks), nowMs);
    } else if (key === target.seeded?.poIssueKey) {
      // The PO issue's cooldown is per line, like its trigger alert dedupe.
      recordCommentCooldown(target, poAlertKey(key, evalResult.line.id), shockSignature, nowMs);
    } else {
      recordCommentCooldown(target, key, shockSignature, nowMs);
    }
  };
  // Fail before posting when the dedupe entries of these posts would not fit in the saved state.
  const projected: PlantState = {
    ...triggerResult.state,
    lastAlertHashes: { ...triggerResult.state.lastAlertHashes },
  };
  targets.forEach((key) => recordPlanPosted(projected, key));
  assertPlantStateFits(
    projected,
    `The LinePulse plan for ${issue.key}`,
    0,
    alreadyCommented.length > 0
      ? `No plan comment was posted (the alert on ${alreadyCommented.join(', ')} was already posted and saved).`
      : 'No Jira comment was posted.'
  );
  const commentedIssueKeys = [...alreadyCommented];
  for (const key of targets) {
    if (await tryPostComment(postIssueComment, key, commentLines, alertAdf, commentWarnings)) {
      recordPlanPosted(triggerResult.state, key);
      commentedIssueKeys.push(key);
    }
  }
  await savePlantState(triggerResult.state);

  return {
    posted: commentedIssueKeys.length > 0,
    issueKey: issue.key,
    poRiskStatus: evalResult.afterPoRisk.status,
    commentedIssueKeys,
    commentWarnings: Array.from(new Set(commentWarnings)),
  };
}
