import {
  assessPo,
  compareEconomics,
  computeShiftEconomics,
  rebalance,
  applyShocks,
  simulateShift,
  type ProductionOrder,
  type RebalancePlan,
  type ShockEvent,
} from '../domain';
import { getJiraIssueAsApp, postIssueComment, postIssueCommentAsApp } from './jiraContext';
import { buildRecoveryAdf, buildRiskAlertAdf } from './richAdf';
import { computeAlertHash, parseJiraIssueToShocks, type DepartmentAttribution } from './shockParser';
import {
  buildShockSignature,
  ensureShockBuckets,
  isWithinCommentCooldown,
  loadPlantState,
  recomputeLineShocks,
  recordCommentCooldown,
  savePlantState,
  shockKey,
  type PlantState,
} from './storage';

export interface JiraIssueEventPayload {
  selfGenerated?: boolean;
  issue?: {
    id?: string;
    key?: string;
    fields?: {
      summary?: string;
      description?: unknown;
      labels?: string[];
      project?: { key?: string };
      status?: { name?: string; statusCategory?: { key?: string } };
      assignee?: { displayName?: string; accountId?: string } | null;
    };
  };
}

function formatShockList(shocks: ShockEvent[]): string {
  if (shocks.length === 0) {
    return 'None';
  }
  return shocks
    .map((s) =>
      s.type === 'ABSENT'
        ? `Absent: ${s.operatorId}`
        : s.type === 'MACHINE_DOWN'
          ? `Machine Down: ${s.machineId}`
          : `Rework Spike: ${s.operationId} (${Math.round(s.reworkRate * 100)}%)`
    )
    .join(' | ');
}

/** Builds clear Jira comment lines summarizing simulation impact, naive fix benchmark, and rebalance moves. */
export function buildRiskAlertComment(params: {
  triggerIssueKey: string;
  lineName: string;
  po: ProductionOrder;
  shocks: ShockEvent[];
  plan: RebalancePlan;
  todayDate: string;
  extraPieces: number;
  extraRevenueUsd: number;
  departments?: DepartmentAttribution[];
}): string[] {
  const beforeRisk = assessPo(params.po, params.plan.before.sim.outputPerHour, params.todayDate);
  const naiveRisk = assessPo(params.po, params.plan.naiveFix.sim.outputPerHour, params.todayDate);
  const supervisorRisk = assessPo(params.po, params.plan.supervisorFix.sim.outputPerHour, params.todayDate);
  const afterRisk = assessPo(params.po, params.plan.after.sim.outputPerHour, params.todayDate);

  const shockSummary = formatShockList(params.shocks);

  const gainVsNaiveText =
    params.plan.outputGainVsNaivePct !== null && params.plan.outputGainVsNaivePct > 0.05
      ? `+${params.plan.outputGainPerHour.toFixed(1)} pcs/h, +${params.plan.outputGainVsNaivePct.toFixed(0)}% vs naive fix`
      : `+${params.plan.outputGainPerHour.toFixed(1)} pcs/h`;
  const gainVsSupervisorText =
    params.plan.outputGainVsSupervisorPct !== null && params.plan.outputGainVsSupervisorPct > 0.05
      ? `, +${params.plan.outputGainVsSupervisorPct.toFixed(0)}% vs supervisor rule`
      : params.plan.supervisorFix.sim.outputPerHour < 1e-9 && params.plan.after.sim.outputPerHour > 1e-9
        ? ', supervisor rule cannot restart the line'
        : '';

  const topMoves =
    params.plan.moves.length > 0
      ? params.plan.moves.slice(0, 4).map((m, idx) => `${idx + 1}. ${m.reason}`)
      : ['No station changes required; current line assignment already matches optimal capacity.'];

  const deptLine =
    params.departments && params.departments.length > 0
      ? `Department Dispatch & Attribution: ${params.departments.map((d) => `${d.departmentLabel} (${d.slaMinutes}m SLA)`).join(' + ')} — ${params.departments[0]!.offStandardPolicy}`
      : null;

  return [
    `[LinePulse Autonomous Alert] Triggered by ${params.triggerIssueKey} on ${params.lineName}`,
    `Active Shocks: ${shockSummary}`,
    ...(deptLine ? [deptLine] : []),
    `Before Rebalance (Raw Shock): ${params.plan.before.sim.outputPerHour.toFixed(1)} pcs/h | Operator Wait: ${params.plan.before.sim.operatorWaitPct.toFixed(1)}% | PO Risk (${params.po.id}, cutoff ${params.po.cutoffDate}): ${beforeRisk.status}`,
    `Naive Fix (Machine Swap Only): ${params.plan.naiveFix.sim.outputPerHour.toFixed(1)} pcs/h | Operator Wait: ${params.plan.naiveFix.sim.operatorWaitPct.toFixed(1)}% | PO Risk: ${naiveRisk.status}`,
    `Supervisor Rule of Thumb (whole-operator moves): ${params.plan.supervisorFix.sim.outputPerHour.toFixed(1)} pcs/h | Operator Wait: ${params.plan.supervisorFix.sim.operatorWaitPct.toFixed(1)}% | PO Risk: ${supervisorRisk.status}`,
    `After LinePulse Rebalance: ${params.plan.after.sim.outputPerHour.toFixed(1)} pcs/h (${gainVsNaiveText}${gainVsSupervisorText}) | Operator Wait: ${params.plan.after.sim.operatorWaitPct.toFixed(1)}% (-${params.plan.waitPctDrop.toFixed(1)} pts) | PO Risk: ${afterRisk.status}`,
    `Shift Impact: +${params.extraPieces} pcs (+$${params.extraRevenueUsd.toFixed(2)} USD FOB value)`,
    `Recommended Floor Moves:`,
    ...topMoves,
  ];
}

/** Builds a Jira recovery comment when a disruption ticket transitions to Done. */
export function buildRecoveryComment(params: {
  issueKey: string;
  lineName: string;
  po: ProductionOrder;
  clearedShocks: ShockEvent[];
  remainingShocks: ShockEvent[];
  currentOutputPerHour: number;
  currentWaitPct: number;
  recoveredRiskStatus: string;
  recoveredPlan: RebalancePlan;
}): string[] {
  const lines = [
    `[LinePulse Line Recovered] ${params.issueKey} marked Done on ${params.lineName}`,
    `Cleared Shocks: ${formatShockList(params.clearedShocks)}`,
    `Remaining Active Shocks: ${formatShockList(params.remainingShocks)}`,
    `Current Output: ${params.currentOutputPerHour.toFixed(1)} pcs/h | Operator Wait: ${params.currentWaitPct.toFixed(1)}% | PO Risk (${params.po.id}, cutoff ${params.po.cutoffDate}): ${params.recoveredRiskStatus}`,
  ];
  if (params.recoveredPlan.moves.length > 0) {
    lines.push(
      `Recovery Rebalance Available: ${params.recoveredPlan.after.sim.outputPerHour.toFixed(1)} pcs/h after re-seating returning operators (click Apply Rebalance in LinePulse).`
    );
  }
  return lines;
}

/** Runs simulation + rebalance for a disruption issue, or clears shocks and posts recovery when Done. */
export async function processDisruptionIssue(
  state: PlantState,
  issue: {
    key: string;
    summary: string;
    description?: unknown;
    labels?: string[];
    projectKey?: string;
    isDone?: boolean;
  },
  todayDate: string,
  commentPoster: typeof postIssueComment = postIssueComment
): Promise<{ handled: boolean; state: PlantState }> {
  ensureShockBuckets(state);

  if (issue.isDone) {
    const affectedLineIds: string[] = [];
    const clearedShocks: ShockEvent[] = [];
    for (const [lineId, byIssue] of Object.entries(state.issueShocksByLine!)) {
      const existingForIssue = byIssue[issue.key];
      if (existingForIssue && existingForIssue.length > 0) {
        affectedLineIds.push(lineId);
        clearedShocks.push(...existingForIssue);
        delete byIssue[issue.key];
        recomputeLineShocks(state, lineId);
      }
    }

    if (affectedLineIds.length === 0) {
      return { handled: false, state };
    }

    const primaryLineId = affectedLineIds.includes(state.activeLineId)
      ? state.activeLineId
      : affectedLineIds[0]!;
    const line = state.lines.find((l) => l.id === primaryLineId) ?? state.lines[0]!;
    const remainingShocks = state.shocksByLine[line.id] ?? [];
    const recoveredSim = simulateShift(line, remainingShocks);
    const recoveredPlan = rebalance(line, remainingShocks);
    const recoveredRisk = assessPo(state.po, recoveredSim.outputPerHour, todayDate);

    const recoveryParagraphs = buildRecoveryComment({
      issueKey: issue.key,
      lineName: line.name,
      po: state.po,
      clearedShocks,
      remainingShocks,
      currentOutputPerHour: recoveredSim.outputPerHour,
      currentWaitPct: recoveredSim.operatorWaitPct,
      recoveredRiskStatus: recoveredRisk.status,
      recoveredPlan,
    });
    const recoveryAdf = buildRecoveryAdf({
      issueKey: issue.key,
      lineName: line.name,
      po: state.po,
      clearedShocks,
      remainingShocks,
      currentOutputPerHour: recoveredSim.outputPerHour,
      currentWaitPct: recoveredSim.operatorWaitPct,
      recoveredRiskStatus: recoveredRisk.status,
      recoveredPlan,
    });

    const commentedKeys: string[] = [];
    const targetPoIssueKey = state.seeded?.poIssueKey ?? null;
    const recoverySig = `RECOVERED:${buildShockSignature(clearedShocks)}`;
    const nowMs = Date.now();

    if (targetPoIssueKey && targetPoIssueKey !== issue.key) {
      await commentPoster(targetPoIssueKey, recoveryParagraphs, recoveryAdf);
      state.lastAlertHashes[targetPoIssueKey] = computeAlertHash(line, remainingShocks, state.po);
      recordCommentCooldown(state, targetPoIssueKey, recoverySig, nowMs);
      commentedKeys.push(targetPoIssueKey);
    }
    await commentPoster(issue.key, recoveryParagraphs, recoveryAdf);
    delete state.lastAlertHashes[`issue:${issue.key}`];
    recordCommentCooldown(state, issue.key, recoverySig, nowMs);
    commentedKeys.push(issue.key);

    state.recentEvents.unshift({
      id: `${Date.now()}-${issue.key}-recovered`,
      atIso: new Date().toISOString(),
      issueKey: issue.key,
      summary: `[Recovered] ${issue.summary}`,
      lineId: line.id,
      shocksApplied: remainingShocks,
      poRiskStatus: recoveredRisk.status,
      commentedIssueKeys: commentedKeys,
    });

    await savePlantState(state);
    return { handled: true, state };
  }

  const parsed = parseJiraIssueToShocks(
    { summary: issue.summary, description: issue.description, labels: issue.labels },
    state.lines,
    state.activeLineId
  );

  if (!parsed.isDisruption) {
    let removedAny = false;
    for (const [lineId, byIssue] of Object.entries(state.issueShocksByLine!)) {
      if (byIssue[issue.key]) {
        delete byIssue[issue.key];
        recomputeLineShocks(state, lineId);
        removedAny = true;
      }
    }
    if (removedAny) {
      await savePlantState(state);
    }
    return { handled: false, state };
  }

  if (issue.projectKey && !state.selectedProjectKey) {
    state.selectedProjectKey = issue.projectKey;
  }

  const line = state.lines.find((l) => l.id === parsed.lineId) ?? state.lines[0]!;
  for (const [otherLineId, byIssue] of Object.entries(state.issueShocksByLine!)) {
    if (otherLineId !== line.id && byIssue[issue.key]) {
      delete byIssue[issue.key];
      recomputeLineShocks(state, otherLineId);
    }
  }

  // Migrate any legacy pre-populated shocksByLine entries into manualShocksByLine before overwriting per-issue bucket.
  const lineIssueBuckets = state.issueShocksByLine![line.id]!;
  const lineManualBucket = state.manualShocksByLine![line.id]!;
  if (
    Object.keys(lineIssueBuckets).length === 0 &&
    lineManualBucket.length === 0 &&
    (state.shocksByLine[line.id]?.length ?? 0) > 0
  ) {
    const incomingKeys = new Set(parsed.shocks.map(shockKey));
    state.manualShocksByLine![line.id] = (state.shocksByLine[line.id] ?? []).filter(
      (s) => !incomingKeys.has(shockKey(s))
    );
  }

  lineIssueBuckets[issue.key] = parsed.shocks;
  const updatedShocks = recomputeLineShocks(state, line.id);
  state.activeLineId = line.id;

  const hash = computeAlertHash(line, updatedShocks, state.po);
  const shockSignature = buildShockSignature(updatedShocks);
  const nowMs = Date.now();
  const targetPoIssueKey = state.seeded?.poIssueKey ?? null;
  const issueDedupeKey = `issue:${issue.key}`;
  const poAlreadyAlerted = targetPoIssueKey
    ? state.lastAlertHashes[targetPoIssueKey] === hash ||
      isWithinCommentCooldown(state, targetPoIssueKey, shockSignature, nowMs)
    : true;
  const issueAlreadyAlerted =
    state.lastAlertHashes[issueDedupeKey] === hash ||
    isWithinCommentCooldown(state, issue.key, shockSignature, nowMs);

  if (issueAlreadyAlerted && poAlreadyAlerted) {
    await savePlantState(state);
    return { handled: false, state };
  }

  const plan = rebalance(line, updatedShocks);
  const present = applyShocks(line, updatedShocks).presentOperatorIds;
  const beforeEcon = computeShiftEconomics(line, plan.before.sim, present, state.payroll);
  const afterEcon = computeShiftEconomics(plan.after.line, plan.after.sim, present, state.payroll);
  const diff = compareEconomics(beforeEcon, afterEcon);
  const afterRisk = assessPo(state.po, plan.after.sim.outputPerHour, todayDate);

  const alertParams = {
    triggerIssueKey: issue.key,
    lineName: line.name,
    po: state.po,
    shocks: updatedShocks,
    plan,
    todayDate,
    extraPieces: diff.extraPieces,
    extraRevenueUsd: diff.extraRevenueUSD,
    currency: state.currency,
    fxLkrPerUsd: state.payroll.fxLkrPerUsd,
    departments: parsed.departments,
  };
  const commentParagraphs = buildRiskAlertComment(alertParams);
  const alertAdf = buildRiskAlertAdf(alertParams);

  const commentedKeys: string[] = [];
  if (targetPoIssueKey && targetPoIssueKey !== issue.key && !poAlreadyAlerted) {
    await commentPoster(targetPoIssueKey, commentParagraphs, alertAdf);
    state.lastAlertHashes[targetPoIssueKey] = hash;
    recordCommentCooldown(state, targetPoIssueKey, shockSignature, nowMs);
    commentedKeys.push(targetPoIssueKey);
  }
  if (!issueAlreadyAlerted) {
    await commentPoster(issue.key, commentParagraphs, alertAdf);
    state.lastAlertHashes[issueDedupeKey] = hash;
    recordCommentCooldown(state, issue.key, shockSignature, nowMs);
    commentedKeys.push(issue.key);
  }

  const deptBadge =
    parsed.departments && parsed.departments.length > 0
      ? parsed.departments.map((d) => `${d.departmentLabel} · ${d.slaMinutes}m SLA`).join(' + ')
      : undefined;

  state.recentEvents.unshift({
    id: `${Date.now()}-${issue.key}`,
    atIso: new Date().toISOString(),
    issueKey: issue.key,
    summary: issue.summary,
    lineId: line.id,
    shocksApplied: updatedShocks,
    poRiskStatus: afterRisk.status,
    commentedIssueKeys: commentedKeys,
    ...(deptBadge ? { departmentBadge: deptBadge } : {}),
  });

  await savePlantState(state);
  return { handled: true, state };
}

/** Forge trigger entrypoint for avi:jira:created:issue, updated:issue, and assigned:issue. */
export async function handleJiraIssueTrigger(event: JiraIssueEventPayload): Promise<void> {
  if (event.selfGenerated) {
    return;
  }
  const issueKey = event.issue?.key;
  if (!issueKey) {
    return;
  }

  let summary = event.issue?.fields?.summary;
  let description = event.issue?.fields?.description;
  let labels = event.issue?.fields?.labels;
  let projectKey = event.issue?.fields?.project?.key;
  let statusObj = event.issue?.fields?.status;

  if (!summary) {
    const fetched = await getJiraIssueAsApp(issueKey);
    summary = fetched.fields.summary;
    description = description ?? fetched.fields.description;
    labels = labels ?? fetched.fields.labels;
    statusObj = statusObj ?? fetched.fields.status;
  }
  if (!summary) {
    return;
  }

  const isDone =
    statusObj?.statusCategory?.key === 'done' || statusObj?.name?.toLowerCase() === 'done';
  const state = await loadPlantState();
  const todayDate = new Date().toISOString().slice(0, 10);

  await processDisruptionIssue(
    state,
    {
      key: issueKey,
      summary,
      description,
      labels,
      projectKey,
      isDone,
    },
    todayDate,
    postIssueCommentAsApp
  );
}
