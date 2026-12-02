import {
  DEMO_SHOCKS,
  LINE_A,
  assessPo,
  compareEconomics,
  computeShiftEconomics,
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
export async function seedEnterpriseDemo(projectKey: string, todayDate: string): Promise<PlantState> {
  const current = await loadPlantState(todayDate);

  if (current.seeded && current.seeded.projectKey === projectKey) {
    const [poOk, shockOk] = await Promise.all([
      issueExists(current.seeded.poIssueKey),
      issueExists(current.seeded.shockIssueKey),
    ]);
    if (poOk && shockOk) {
      return current;
    }
  }

  const state = createInitialPlantState(projectKey, todayDate);

  const poIssue = await createJiraIssue({
    projectKey,
    summary: `[${state.po.id}] Export Order — ${state.po.quantity.toLocaleString('en-US')} Crew-Neck Tees (${LINE_A.name}, Cutoff ${state.po.cutoffDate})`,
    descriptionParagraphs: [
      `Export purchase order ${state.po.id} assigned to ${LINE_A.name}.`,
      `Order quantity: ${state.po.quantity} pcs | Completed: ${state.po.completedQty} pcs | Vessel cutoff: ${state.po.cutoffDate}.`,
      'Tracked by LinePulse Execution Twin.',
    ],
    labels: ['linepulse-po'],
  });

  const shockIssue = await createJiraIssue({
    projectKey,
    summary: `[BREAKDOWN] Overlock M-OL-02 Down + [ABSENT] Op-09 (${LINE_A.name})`,
    descriptionParagraphs: [
      'Line A morning floor disruption reported on M-OL-02 (Neck rib attach) and operator op-09 absent (Side seam).',
      `Linked Export Order: ${state.po.id} (${poIssue.key}).`,
      'Review in LinePulse Floor Twin or Rovo Chat to rebalance stations and protect vessel cutoff SLA.',
    ],
    labels: ['linepulse-breakdown', 'linepulse-absent'],
  });

  state.issueShocksByLine![LINE_A.id]![shockIssue.key] = [...DEMO_SHOCKS];
  recomputeLineShocks(state, LINE_A.id);

  const plan = rebalance(LINE_A, DEMO_SHOCKS);
  const present = applyShocks(LINE_A, DEMO_SHOCKS).presentOperatorIds;
  const beforeEcon = computeShiftEconomics(LINE_A, plan.before.sim, present, state.payroll);
  const afterEcon = computeShiftEconomics(plan.after.line, plan.after.sim, present, state.payroll);
  const diff = compareEconomics(beforeEcon, afterEcon);
  const afterRisk = assessPo(state.po, plan.after.sim.outputPerHour, todayDate);

  const commentLines = buildRiskAlertComment({
    triggerIssueKey: shockIssue.key,
    lineName: LINE_A.name,
    po: state.po,
    shocks: DEMO_SHOCKS,
    plan,
    todayDate,
    extraPieces: diff.extraPieces,
    extraRevenueUsd: diff.extraRevenueUSD,
  });

  await postIssueComment(poIssue.key, commentLines);

  state.seeded = {
    projectKey,
    poIssueKey: poIssue.key,
    shockIssueKey: shockIssue.key,
    seededAtIso: new Date().toISOString(),
  };
  state.lastAlertHashes[poIssue.key] = computeAlertHash(LINE_A, DEMO_SHOCKS, state.po);
  state.recentEvents.unshift({
    id: `seed-${Date.now()}`,
    atIso: new Date().toISOString(),
    issueKey: shockIssue.key,
    summary: `[Seeded] ${shockIssue.key} -> ${poIssue.key}`,
    lineId: LINE_A.id,
    shocksApplied: [...DEMO_SHOCKS],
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
