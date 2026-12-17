import {
  LINE_A,
  assessPo,
  compareEconomics,
  computeShiftEconomics,
  rebalance,
  applyShocks,
  sampleShocksForLine,
  type ProductionOrder,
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
  ensureShockBuckets,
  loadPlantState,
  poAlertKey,
  recomputeLineShocks,
  resetPlantState,
  savePlantState,
  setActiveLine,
  type PlantState,
} from './storage';

/**
 * Idempotently seeds realistic Export PO + Breakdown Jira issues inside an existing project
 * selected by the judge, and stores clean baseline + shock state in Forge KVS. Seeding the line that
 * is already seeded (same project, both issues still there) changes nothing; any other line re-seeds.
 */
export async function seedEnterpriseDemo(
  projectKey: string,
  todayDate: string,
  requestedLineId?: string
): Promise<PlantState> {
  const current = await loadPlantState(todayDate);
  // Demo Jira issues are seeded only for the preset lines, so a custom line seeds Line A (as before).
  const targetLineId =
    requestedLineId &&
    !requestedLineId.startsWith('line-custom-') &&
    current.lines.some((l) => l.id === requestedLineId)
      ? requestedLineId
      : LINE_A.id;

  // Compared with the seeded line, not the active one: the dashboard sends its active line, which
  // selectLine has already made active. A state seeded before the line was stored re-seeds once.
  if (
    current.seeded &&
    current.seeded.projectKey === projectKey &&
    current.seeded.lineId === targetLineId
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
  // Re-seeding resets the demo lines, shocks and PO, but keeps the user's own custom GSD styles
  // and chosen display currency so a judge does not lose work by clicking Seed Jira Demo.
  const customLines = current.lines.filter((l) => l.id.startsWith('line-custom-'));
  if (customLines.length > 0) {
    state.lines.push(...customLines);
    ensureShockBuckets(state);
  }
  state.currency = current.currency ?? state.currency;
  state.issueTypeIdByProject = current.issueTypeIdByProject;
  // The kept custom lines keep their own PO (e.g. a quantity typed in Create Custom Style).
  const keptCustomPos: Record<string, ProductionOrder> = {};
  for (const l of customLines) {
    const remembered = current.po.lineId === l.id ? current.po : current.poByLine?.[l.id];
    if (remembered) {
      keptCustomPos[l.id] = { ...remembered };
    }
  }
  if (Object.keys(keptCustomPos).length > 0) {
    state.poByLine = keptCustomPos;
  }
  // Lines B/C seed their own ids ("b-op-09", "b-M-OL-02") and their own PO, never Line A's.
  const targetLine = state.lines.find((l) => l.id === targetLineId) ?? LINE_A;
  setActiveLine(state, targetLine.id);
  const demoShocks = sampleShocksForLine(targetLine);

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
    // The exact "(<line-id>)" token routes the issue back to this line when it is parsed again.
    summary: `${shockTitleParts.join(' + ')} on ${targetLine.name} (${targetLine.id})`,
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
    lineId: targetLine.id,
    poIssueKey: poIssue.key,
    shockIssueKey: shockIssue.key,
    seededAtIso: new Date().toISOString(),
  };
  state.lastAlertHashes[poAlertKey(poIssue.key, targetLine.id)] = computeAlertHash(targetLine, demoShocks, state.po);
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
