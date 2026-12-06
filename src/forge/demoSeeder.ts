import {
  DEMO_SHOCKS,
  GSD_DEMO_SHOCKS_BY_LINE,
  LINE_A,
  assessPo,
  compareEconomics,
  computeShiftEconomics,
  createLineDemoPo,
  rebalance,
  applyShocks,
} from '../domain';
import { buildRiskAlertComment } from './eventTriggers';
import {
  createJiraIssue,
  deleteIssueIfExists,
  issueExists,
  postIssueComment,
} from './jiraContext';
import { buildRiskAlertAdf } from './richAdf';
import { computeAlertHash } from './shockParser';
import {
  createInitialPlantState,
  loadPlantState,
  recomputeLineShocks,
  resetPlantState,
  savePlantState,
  type PlantState,
} from './storage';

/**
 * Idempotently seeds realistic Export PO + Breakdown Jira issues inside an existing project
 * selected by the judge, and stores clean baseline + shock state in Forge KVS.
 */
export async function seedEnterpriseDemo(
  projectKey: string,
  todayDate: string,
  requestedLineId?: string
): Promise<PlantState> {
  const current = await loadPlantState(todayDate);
  const targetLineId =
    requestedLineId && current.lines.some((l) => l.id === requestedLineId)
      ? requestedLineId
      : LINE_A.id;

  if (
    current.seeded &&
    current.seeded.projectKey === projectKey &&
    current.activeLineId === targetLineId
  ) {
    const [poOk, shockOk] = await Promise.all([
      issueExists(current.seeded.poIssueKey),
      issueExists(current.seeded.shockIssueKey),
    ]);
    if (poOk && shockOk) {
      return current;
    }
  }

  if (current.seeded) {
    await Promise.allSettled([
      deleteIssueIfExists(current.seeded.shockIssueKey),
      deleteIssueIfExists(current.seeded.poIssueKey),
    ]);
  }

  const state = createInitialPlantState(projectKey, todayDate);
  const targetLine = state.lines.find((l) => l.id === targetLineId) ?? LINE_A;
  state.activeLineId = targetLine.id;
  const customPo = createLineDemoPo(targetLine.id, state.po.cutoffDate);
  if (customPo) {
    state.po = customPo;
  }
  const demoShocks = GSD_DEMO_SHOCKS_BY_LINE[targetLine.id] ?? DEMO_SHOCKS;

  const poIssue = await createJiraIssue({
    projectKey,
    summary: `[${state.po.id}] Export Order — ${state.po.quantity.toLocaleString('en-US')} ${targetLine.style.name} (${targetLine.name}, Cutoff ${state.po.cutoffDate})`,
    descriptionParagraphs: [
      `Export purchase order ${state.po.id} assigned to ${targetLine.name}.`,
      `Order quantity: ${state.po.quantity} pcs | Completed: ${state.po.completedQty} pcs | Vessel cutoff: ${state.po.cutoffDate}.`,
      'Tracked by LinePulse Execution Twin.',
    ],
    labels: ['linepulse-po'],
  });

  const downIds = demoShocks
    .filter((s): s is Extract<typeof s, { type: 'MACHINE_DOWN' }> => s.type === 'MACHINE_DOWN')
    .map((s) => s.machineId);
  const absentIds = demoShocks
    .filter((s): s is Extract<typeof s, { type: 'ABSENT' }> => s.type === 'ABSENT')
    .map((s) => s.operatorId);
  const shockTitleParts = [
    ...(downIds.length > 0 ? [`[BREAKDOWN] ${downIds.join(', ')} Down`] : []),
    ...(absentIds.length > 0 ? [`[ABSENT] ${absentIds.join(', ')}`] : []),
  ];

  const shockIssue = await createJiraIssue({
    projectKey,
    summary: `${shockTitleParts.join(' + ')} (${targetLine.id} · ${targetLine.name})`,
    descriptionParagraphs: [
      `Floor disruption reported on ${targetLine.name}: ${shockTitleParts.join(' and ')}.`,
      `Linked Export Order: ${state.po.id} (${poIssue.key}).`,
      'Review in LinePulse Floor Twin or Rovo Chat to rebalance stations and protect vessel cutoff SLA.',
    ],
    labels: ['linepulse-breakdown', 'linepulse-absent'],
  });

  state.issueShocksByLine![targetLine.id]![shockIssue.key] = [...demoShocks];
  recomputeLineShocks(state, targetLine.id);

  const plan = rebalance(targetLine, demoShocks);
  const present = applyShocks(targetLine, demoShocks).presentOperatorIds;
  const beforeEcon = computeShiftEconomics(targetLine, plan.before.sim, present, state.payroll);
  const afterEcon = computeShiftEconomics(plan.after.line, plan.after.sim, present, state.payroll);
  const diff = compareEconomics(beforeEcon, afterEcon);
  const afterRisk = assessPo(state.po, plan.after.sim.outputPerHour, todayDate);

  const alertParams = {
    triggerIssueKey: shockIssue.key,
    lineName: targetLine.name,
    po: state.po,
    shocks: demoShocks,
    plan,
    todayDate,
    extraPieces: diff.extraPieces,
    extraRevenueUsd: diff.extraRevenueUSD,
    currency: state.currency,
    fxLkrPerUsd: state.payroll.fxLkrPerUsd,
  };
  const commentLines = buildRiskAlertComment(alertParams);
  const alertAdf = buildRiskAlertAdf(alertParams);

  await postIssueComment(poIssue.key, commentLines, alertAdf);

  state.seeded = {
    projectKey,
    poIssueKey: poIssue.key,
    shockIssueKey: shockIssue.key,
    seededAtIso: new Date().toISOString(),
  };
  state.lastAlertHashes[poIssue.key] = computeAlertHash(targetLine, demoShocks, state.po);
  state.recentEvents.unshift({
    id: `seed-${Date.now()}`,
    atIso: new Date().toISOString(),
    issueKey: shockIssue.key,
    summary: `[Seeded] ${shockIssue.key} -> ${poIssue.key}`,
    lineId: targetLine.id,
    shocksApplied: [...demoShocks],
    poRiskStatus: afterRisk.status,
    commentedIssueKeys: [poIssue.key],
  });

  await savePlantState(state);
  return state;
}

/** Resets KVS plant state and optionally deletes previously seeded Jira issues. */
export async function resetEnterpriseDemo(deleteSeededIssues = true): Promise<PlantState> {
  const current = await loadPlantState();
  const projectKey = current.selectedProjectKey;
  if (deleteSeededIssues && current.seeded) {
    await Promise.allSettled([
      deleteIssueIfExists(current.seeded.shockIssueKey),
      deleteIssueIfExists(current.seeded.poIssueKey),
    ]);
  }
  return resetPlantState(projectKey);
}
