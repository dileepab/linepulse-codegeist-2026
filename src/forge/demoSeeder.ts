import {
  DEMO_PO,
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
import { createInitialPlantState, loadPlantState, resetPlantState, savePlantState, type PlantState } from './storage';

/**
 * Idempotently seeds realistic Export PO + Breakdown Jira issues inside an existing project
 * selected by the judge, and stores clean baseline + shock state in Forge KVS.
 */
export async function seedEnterpriseDemo(projectKey: string, todayDate: string): Promise<PlantState> {
  const current = await loadPlantState();

  if (current.seeded && current.seeded.projectKey === projectKey) {
    const [poOk, shockOk] = await Promise.all([
      issueExists(current.seeded.poIssueKey),
      issueExists(current.seeded.shockIssueKey),
    ]);
    if (poOk && shockOk) {
      return current;
    }
  }

  const state = createInitialPlantState(projectKey);
  state.shocksByLine[LINE_A.id] = [...DEMO_SHOCKS];

  const poIssue = await createJiraIssue({
    projectKey,
    summary: `[${DEMO_PO.id}] Export Order — 2,400 Crew-Neck Tees (${LINE_A.name}, Cutoff ${DEMO_PO.cutoffDate})`,
    descriptionParagraphs: [
      `Export purchase order ${DEMO_PO.id} assigned to ${LINE_A.name}.`,
      `Order quantity: ${DEMO_PO.quantity} pcs | Completed: ${DEMO_PO.completedQty} pcs | Vessel cutoff: ${DEMO_PO.cutoffDate}.`,
      'Tracked by LinePulse Execution Twin.',
    ],
    labels: ['linepulse-po'],
  });

  const shockIssue = await createJiraIssue({
    projectKey,
    summary: `[BREAKDOWN] Overlock M-OL-02 Down + [ABSENT] Op-09 (${LINE_A.name})`,
    descriptionParagraphs: [
      'Line A morning floor disruption reported on M-OL-02 (Neck rib attach) and operator op-09 absent (Side seam).',
      `Linked Export Order: ${DEMO_PO.id} (${poIssue.key}).`,
      'Assign or review in LinePulse to rebalance stations and protect vessel cutoff SLA.',
    ],
    labels: ['linepulse-breakdown', 'linepulse-absent'],
  });

  const plan = rebalance(LINE_A, DEMO_SHOCKS);
  const present = applyShocks(LINE_A, DEMO_SHOCKS).presentOperatorIds;
  const beforeEcon = computeShiftEconomics(LINE_A, plan.before.sim, present, state.payroll);
  const afterEcon = computeShiftEconomics(plan.after.line, plan.after.sim, present, state.payroll);
  const diff = compareEconomics(beforeEcon, afterEcon);
  const afterRisk = assessPo(state.po, plan.after.sim.outputPerHour, todayDate);

  const commentLines = buildRiskAlertComment({
    triggerIssueKey: shockIssue.key,
    lineName: LINE_A.name,
    poId: state.po.id,
    cutoffDate: state.po.cutoffDate,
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
