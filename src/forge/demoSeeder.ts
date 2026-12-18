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
  deleteFailureReason,
  deleteIssueIfExists,
  issueExists,
  postIssueComment,
} from './jiraContext';
import { buildRiskAlertAdf } from './richAdf';
import { computeAlertHash } from './shockParser';
import {
  assertPlantStateFits,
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
 * Deletes the previously seeded demo issues. Each issue Jira did not delete (e.g. no delete
 * permission) is named in one warning pushed to `warnings`, e.g. "could not delete GP-1, GP-2 (no
 * permission); close them in Jira so Sync does not track them again": an open demo disruption would
 * be tracked again by the next Sync. Returns the keys of the issues that are gone (deleted, or already
 * deleted).
 */
async function deleteSeededIssues(issueKeys: string[], warnings: string[]): Promise<string[]> {
  const results = await Promise.allSettled(issueKeys.map((key) => deleteIssueIfExists(key)));
  const keysByReason = new Map<string, string[]>();
  const goneKeys: string[] = [];
  results.forEach((result, idx) => {
    const outcome = result.status === 'fulfilled' ? result.value : undefined;
    if (outcome?.ok) {
      goneKeys.push(issueKeys[idx]!);
      return;
    }
    const reason = deleteFailureReason(outcome?.status);
    keysByReason.set(reason, [...(keysByReason.get(reason) ?? []), issueKeys[idx]!]);
  });
  const failedCount = [...keysByReason.values()].reduce((n, keys) => n + keys.length, 0);
  if (failedCount === 0) {
    return goneKeys;
  }
  const them = failedCount === 1 ? 'it' : 'them';
  const named = [...keysByReason.entries()].map(([reason, keys]) => `${keys.join(', ')} (${reason})`).join(', ');
  warnings.push(`could not delete ${named}; close ${them} in Jira so Sync does not track ${them} again`);
  return goneKeys;
}

/** Prefix of a disruption issue's own-shock alert hash in `lastAlertHashes` ("issue:<key>"). */
const ISSUE_HASH_PREFIX = 'issue:';

/**
 * Idempotently seeds realistic Export PO + Breakdown Jira issues inside an existing project
 * selected by the judge, and stores clean baseline + shock state in Forge KVS. Seeding the line that
 * is already seeded (same project, both issues still there) changes nothing; any other line re-seeds.
 * A re-seed deletes the previously seeded issues; those Jira did not delete are named in a warning
 * pushed to `warnings`.
 */
export async function seedEnterpriseDemo(
  projectKey: string,
  todayDate: string,
  requestedLineId?: string,
  warnings: string[] = []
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
  // selectLine has already made active. A state seeded before the line was stored, whose line loadPlantState could not recover, re-seeds once.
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
  // Open floor issues keep their own-shock alert hashes ("issue:<key>"): the next Sync tracks them again
  // without posting the same alert on each of them again. The previously seeded issues that Jira
  // deletes below lose theirs.
  for (const [key, hash] of Object.entries(current.lastAlertHashes ?? {})) {
    if (key.startsWith(ISSUE_HASH_PREFIX)) {
      state.lastAlertHashes[key] = hash;
    }
  }
  // Lines B/C seed their own ids ("b-op-09", "b-M-OL-02") and their own PO, never Line A's.
  const targetLine = state.lines.find((l) => l.id === targetLineId) ?? LINE_A;
  setActiveLine(state, targetLine.id);
  const demoShocks = sampleShocksForLine(targetLine);

  const plan = rebalance(targetLine, demoShocks);
  const present = applyShocks(targetLine, demoShocks).presentOperatorIds;
  const beforeEcon = computeShiftEconomics(targetLine, plan.before.sim, present, state.payroll);
  const afterEcon = computeShiftEconomics(plan.after.line, plan.after.sim, present, state.payroll);
  const diff = compareEconomics(beforeEcon, afterEcon);
  const afterRisk = assessPo(state.po, plan.after.sim.outputPerHour, todayDate);

  /** Records the seeded issues in `target` (the state above, or a copy of it for the size check). */
  const recordSeed = (target: PlantState, poIssueKey: string, shockIssueKey: string): void => {
    target.issueShocksByLine![targetLine.id]![shockIssueKey] = [...demoShocks];
    recomputeLineShocks(target, targetLine.id);
    target.seeded = {
      projectKey,
      lineId: targetLine.id,
      poIssueKey,
      shockIssueKey,
      seededAtIso: new Date().toISOString(),
    };
    target.lastAlertHashes[poAlertKey(poIssueKey, targetLine.id)] = computeAlertHash(
      target.lines.find((l) => l.id === targetLine.id) ?? targetLine,
      demoShocks,
      target.po
    );
    target.recentEvents.unshift({
      id: `seed-${Date.now()}`,
      atIso: new Date().toISOString(),
      issueKey: shockIssueKey,
      summary: `[Seeded] ${shockIssueKey} -> ${poIssueKey}`,
      lineId: targetLine.id,
      shocksApplied: [...demoShocks],
      poRiskStatus: afterRisk.status,
      commentedIssueKeys: [poIssueKey],
    });
  };

  // A seed the plant state could not hold is refused before any Jira issue is created or deleted: a dry
  // run on a copy, under placeholder keys at least as long as the real ones, checks the size it would
  // save (with every carried hash, so dropping the deleted issues' hashes can only make it smaller).
  const dryRun = JSON.parse(JSON.stringify(state)) as PlantState;
  recordSeed(dryRun, `${projectKey}-99999999`, `${projectKey}-99999998`);
  assertPlantStateFits(
    dryRun,
    'Seed Jira Demo',
    0,
    'No Jira issue was created or deleted and no comment was posted.'
  );

  if (current.seeded) {
    const goneKeys = await deleteSeededIssues(
      [current.seeded.poIssueKey, current.seeded.shockIssueKey],
      warnings
    );
    for (const key of goneKeys) {
      delete state.lastAlertHashes[`${ISSUE_HASH_PREFIX}${key}`];
    }
  }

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

  recordSeed(state, poIssue.key, shockIssue.key);
  await savePlantState(state);
  return state;
}

/**
 * Resets KVS plant state and optionally deletes previously seeded Jira issues. The reset always goes
 * ahead; seeded issues Jira did not delete are named in a warning pushed to `warnings`.
 */
export async function resetEnterpriseDemo(deleteSeeded = true, warnings: string[] = []): Promise<PlantState> {
  const current = await loadPlantState();
  const projectKey = current.selectedProjectKey;
  if (deleteSeeded && current.seeded) {
    await deleteSeededIssues([current.seeded.poIssueKey, current.seeded.shockIssueKey], warnings);
  }
  return resetPlantState(projectKey);
}
