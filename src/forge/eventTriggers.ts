import {
  assessPo,
  compareEconomics,
  computeShiftEconomics,
  rebalance,
  applyShocks,
  type RebalancePlan,
  type ShockEvent,
} from '../domain';
import { getJiraIssue, postIssueComment } from './jiraContext';
import { computeAlertHash, parseJiraIssueToShocks } from './shockParser';
import {
  buildShockSignature,
  isWithinCommentCooldown,
  loadPlantState,
  recordCommentCooldown,
  savePlantState,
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

/** Builds clear Jira comment lines summarizing simulation impact and recommended rebalance moves. */
export function buildRiskAlertComment(params: {
  triggerIssueKey: string;
  lineName: string;
  poId: string;
  cutoffDate: string;
  shocks: ShockEvent[];
  plan: RebalancePlan;
  todayDate: string;
  extraPieces: number;
  extraRevenueUsd: number;
}): string[] {
  const beforeRisk = assessPo(
    {
      id: params.poId,
      styleId: params.plan.after.line.style.styleId,
      lineId: params.plan.after.line.id,
      quantity: 2400,
      completedQty: 600,
      cutoffDate: params.cutoffDate,
    },
    params.plan.before.sim.outputPerHour,
    params.todayDate
  );
  const afterRisk = assessPo(
    {
      id: params.poId,
      styleId: params.plan.after.line.style.styleId,
      lineId: params.plan.after.line.id,
      quantity: 2400,
      completedQty: 600,
      cutoffDate: params.cutoffDate,
    },
    params.plan.after.sim.outputPerHour,
    params.todayDate
  );

  const shockSummary = params.shocks
    .map((s) =>
      s.type === 'ABSENT'
        ? `Absent: ${s.operatorId}`
        : s.type === 'MACHINE_DOWN'
          ? `Machine Down: ${s.machineId}`
          : `Rework Spike: ${s.operationId} (${Math.round(s.reworkRate * 100)}%)`
    )
    .join(' | ');

  const topMoves =
    params.plan.moves.length > 0
      ? params.plan.moves.slice(0, 4).map((m, idx) => `${idx + 1}. ${m.reason}`)
      : ['No station changes required; current line assignment already matches optimal capacity.'];

  return [
    `[LinePulse Autonomous Alert] Triggered by ${params.triggerIssueKey} on ${params.lineName}`,
    `Active Shocks: ${shockSummary}`,
    `Before Rebalance: ${params.plan.before.sim.outputPerHour.toFixed(1)} pcs/h | Operator Wait: ${params.plan.before.sim.operatorWaitPct.toFixed(1)}% | PO Risk (${params.poId}, cutoff ${params.cutoffDate}): ${beforeRisk.status}`,
    `After Rebalance: ${params.plan.after.sim.outputPerHour.toFixed(1)} pcs/h (+${params.plan.outputGainPerHour.toFixed(1)} pcs/h) | Operator Wait: ${params.plan.after.sim.operatorWaitPct.toFixed(1)}% (-${params.plan.waitPctDrop.toFixed(1)} pts) | PO Risk: ${afterRisk.status}`,
    `Shift Impact: +${params.extraPieces} pcs (+$${params.extraRevenueUsd.toFixed(2)} USD FOB value)`,
    `Recommended Floor Moves:`,
    ...topMoves,
  ];
}

function mergeShocks(existing: ShockEvent[], incoming: ShockEvent[]): ShockEvent[] {
  const byKey = new Map<string, ShockEvent>();
  for (const s of [...existing, ...incoming]) {
    const key =
      s.type === 'ABSENT'
        ? `ABSENT:${s.operatorId}`
        : s.type === 'MACHINE_DOWN'
          ? `DOWN:${s.machineId}`
          : `REWORK:${s.operationId}`;
    byKey.set(key, s);
  }
  return Array.from(byKey.values());
}

/** Runs simulation + rebalance for a disruption issue and posts deduplicated Jira comments. */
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
  todayDate: string
): Promise<{ handled: boolean; state: PlantState }> {
  if (issue.isDone) {
    return { handled: false, state };
  }

  const parsed = parseJiraIssueToShocks(
    { summary: issue.summary, description: issue.description, labels: issue.labels },
    state.lines,
    state.activeLineId
  );

  if (!parsed.isDisruption) {
    return { handled: false, state };
  }

  if (issue.projectKey && !state.selectedProjectKey) {
    state.selectedProjectKey = issue.projectKey;
  }

  const line = state.lines.find((l) => l.id === parsed.lineId) ?? state.lines[0]!;
  const updatedShocks = mergeShocks(state.shocksByLine[line.id] ?? [], parsed.shocks);
  state.shocksByLine[line.id] = updatedShocks;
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

  const commentParagraphs = buildRiskAlertComment({
    triggerIssueKey: issue.key,
    lineName: line.name,
    poId: state.po.id,
    cutoffDate: state.po.cutoffDate,
    shocks: updatedShocks,
    plan,
    todayDate,
    extraPieces: diff.extraPieces,
    extraRevenueUsd: diff.extraRevenueUSD,
  });

  const commentedKeys: string[] = [];
  if (targetPoIssueKey && targetPoIssueKey !== issue.key && !poAlreadyAlerted) {
    await postIssueComment(targetPoIssueKey, commentParagraphs);
    state.lastAlertHashes[targetPoIssueKey] = hash;
    recordCommentCooldown(state, targetPoIssueKey, shockSignature, nowMs);
    commentedKeys.push(targetPoIssueKey);
  }
  if (!issueAlreadyAlerted) {
    await postIssueComment(issue.key, commentParagraphs);
    state.lastAlertHashes[issueDedupeKey] = hash;
    recordCommentCooldown(state, issue.key, shockSignature, nowMs);
    commentedKeys.push(issue.key);
  }

  state.recentEvents.unshift({
    id: `${Date.now()}-${issue.key}`,
    atIso: new Date().toISOString(),
    issueKey: issue.key,
    summary: issue.summary,
    lineId: line.id,
    shocksApplied: updatedShocks,
    poRiskStatus: afterRisk.status,
    commentedIssueKeys: commentedKeys,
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
    const fetched = await getJiraIssue(issueKey);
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
    todayDate
  );
}
