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
import {
  getJiraIssueAsApp,
  isIssueStatusDone,
  logError,
  logJiraFailure,
  logWarning,
  postIssueComment,
  postIssueCommentAsApp,
  tryPostComment,
} from './jiraContext';
import { buildRecoveryAdf, buildRiskAlertAdf } from './richAdf';
import { computeAlertHash, parseJiraIssueToShocks, type DepartmentAttribution } from './shockParser';
import { stableStringify } from './stableJson';
import {
  PlantStateTooLargeError,
  assertPlantStateFits,
  buildShockSignature,
  ensureShockBuckets,
  isWithinCommentCooldown,
  loadPlantState,
  poAlertKey,
  poForLine,
  recomputeLineShocks,
  recordCommentCooldown,
  savePlantState,
  seededPoIssueKeyForLine,
  setActiveLine,
  shockKey,
  type PlantState,
  type TriggerEventRecord,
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

/**
 * A short one-line text of an error for a notice or the trigger log: the first line of its message
 * (never a stack), without a trailing period, cut to 160 characters.
 */
export function shortErrorText(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const firstLine = (raw.split('\n')[0] ?? '').trim().replace(/\.+$/, '');
  const text = firstLine || (err instanceof Error ? err.name : 'unknown error');
  return text.length > 160 ? `${text.slice(0, 157)}...` : text;
}

/** An error's detail for the Forge log: its stack when there is one, else its message. */
export function errorLogDetail(err: unknown): string {
  return err instanceof Error ? (err.stack ?? err.message) : String(err);
}

/** True when LinePulse holds shocks of this issue on some line (Sync or a trigger tracked it). */
export function isIssueTracked(state: PlantState, issueKey: string): boolean {
  return Object.values(state.issueShocksByLine ?? {}).some((byIssue) => (byIssue[issueKey]?.length ?? 0) > 0);
}

/**
 * The end of the warning for an open issue LinePulse could not process (nothing of the failed call is
 * saved; `state` is the stored state): an issue LinePulse already tracks keeps its last saved shocks,
 * a new one is not tracked.
 */
export function openIssueNotProcessedOutcome(state: PlantState, issueKey: string): string {
  return isIssueTracked(state, issueKey)
    ? 'LinePulse keeps its last saved shocks (this update was not saved)'
    : 'its shocks were not saved';
}

/** poRiskStatus of a trigger-log event for an issue LinePulse could not process. */
const NOT_PROCESSED_STATUS = 'NOT PROCESSED';

/** "Absent: op-09 | Machine Down: M-OL-02" for comments, notices and warnings. */
export function formatShockList(shocks: ShockEvent[]): string {
  if (shocks.length === 0) {
    return 'None';
  }
  return shocks
    .map((s) =>
      s.type === 'ABSENT'
        ? `Absent: ${s.operatorId}`
        : s.type === 'MACHINE_DOWN'
          ? `Machine Down: ${s.machineId}${s.durationMin !== undefined ? ` (${s.durationMin} min)` : ''}`
          : `Rework Spike: ${s.operationId} (${Math.round(s.reworkRate * 100)}%)`
    )
    .join(' | ');
}

/**
 * Dedupe hash for a disruption issue's own alert comment: its line plus its own parsed shocks, so the
 * issue is alerted again only when its own shocks change (other line changes re-alert the PO only).
 */
export function computeIssueShockHash(
  lineId: string,
  shocks: ShockEvent[],
  stringify: (value: unknown) => string = stableStringify
): string {
  const canonical = [...shocks].sort((a, b) => shockKey(a).localeCompare(shockKey(b)));
  const payload = stringify({ lineId, shocks: canonical });
  let hash = 2166136261;
  for (let i = 0; i < payload.length; i++) {
    hash ^= payload.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `own:${(hash >>> 0).toString(16)}`;
}

/** A trigger-log summary with the comment warnings of the event appended, so the log shows a failed post. */
function summaryWithWarnings(summary: string, warnings: string[]): string {
  const unique = Array.from(new Set(warnings));
  return unique.length > 0 ? `${summary} · Warning: ${unique.join('; ')}` : summary;
}

/**
 * Room kept in the pre-post size check for what a failed post adds to the saved state: its comment
 * warning appended to the logged event's summary (about 70 bytes per post, two posts at most).
 */
const COMMENT_WARNING_RESERVE_BYTES = 256;

/**
 * Checks, before any comment is posted, that the state saved after the posts fits in one Forge KVS
 * value: a copy of `state` with the logged `event` and what `recordPosts` adds when every post
 * succeeds (dedupe hashes, cooldowns), plus the warning reserve. Throws a PlantStateTooLargeError
 * otherwise, so a refused alert or recovery posts nothing and later Syncs do not post it again.
 */
function assertFitsAfterPosts(
  state: PlantState,
  event: TriggerEventRecord,
  recordPosts: (target: PlantState) => void,
  action: string,
  note: string
): void {
  const projected: PlantState = {
    ...state,
    lastAlertHashes: { ...state.lastAlertHashes },
    recentEvents: [event, ...state.recentEvents],
  };
  recordPosts(projected);
  assertPlantStateFits(projected, action, COMMENT_WARNING_RESERVE_BYTES, note);
}

/**
 * The stored Export PO alert hash of a line. A hash under the bare PO issue key was written by the
 * earlier line-wide dedupe for whichever line alerted last: the line whose current hash it matches
 * adopts it (once; the bare key is then removed), so the migration posts nothing again.
 */
function readPoAlertHash(state: PlantState, poIssueKey: string, lineId: string, currentHash: string): string | undefined {
  const key = poAlertKey(poIssueKey, lineId);
  const legacy = state.lastAlertHashes[poIssueKey];
  if (legacy !== undefined && legacy === currentHash && state.lastAlertHashes[key] === undefined) {
    state.lastAlertHashes[key] = legacy;
    delete state.lastAlertHashes[poIssueKey];
  }
  return state.lastAlertHashes[key];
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

/**
 * Runs simulation + rebalance for a disruption issue, or clears shocks and posts recovery when Done.
 * A deleted issue (`isDeleted`) has its shocks dropped without any comment. A Done or deleted issue
 * with no tracked shocks only loses its own-shock alert hash, if it has one (handled: false). Comments are best-effort:
 * a failed post adds a short entry to `commentWarnings` (also appended to the logged event's summary)
 * and the state is saved anyway. An alert whose every post failed is logged as an event only with
 * `logFailedAlerts` (the Jira trigger, which has no screen to show the warning on; Sync would log it
 * again on every run). `commentedIssueKeys` lists the issues actually commented on by this call. An open
 * issue that names only a line id the plant no longer has is not tracked (shocks it held are dropped)
 * and gets no comment; a warning in `commentWarnings` names it.
 *
 * The saved state's size is checked before any comment is posted: a state that would pass the Forge
 * KVS value limit throws a PlantStateTooLargeError (message: `options.action` was not saved …
 * `options.note`) with nothing posted and nothing saved; the `state` object is left changed, so the
 * caller discards it (Sync reloads the saved state). A Done or deleted issue's recovery that would not
 * fit in full is saved with its cleared shocks only (no trigger-log event, cooldowns or PO hash) rather
 * than refused. With `dryRun` the call only runs that check (on
 * the `state` given, which it changes: pass a copy) and neither posts nor saves, e.g. before an issue
 * is created.
 */
export async function processDisruptionIssue(
  state: PlantState,
  issue: {
    key: string;
    summary: string;
    description?: unknown;
    labels?: string[];
    projectKey?: string;
    isDone?: boolean;
    isDeleted?: boolean;
  },
  todayDate: string,
  commentPoster: typeof postIssueComment = postIssueComment,
  options: { logFailedAlerts?: boolean; dryRun?: boolean; action?: string; note?: string } = {}
): Promise<{ handled: boolean; state: PlantState; commentWarnings: string[]; commentedIssueKeys: string[] }> {
  ensureShockBuckets(state);
  const commentWarnings: string[] = [];
  const note = options.note ?? 'No Jira comment was posted.';
  // A dry run checks the size where the real call would save.
  const persist = async (next: PlantState, action: string): Promise<void> =>
    options.dryRun ? assertPlantStateFits(next, options.action ?? action, 0, note) : savePlantState(next);

  if (issue.isDone || issue.isDeleted) {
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
      // Nothing tracked to recover, but the issue may still hold its own-shock alert hash: Seed Jira Demo
      // keeps the hashes of open floor issues whose shocks only the next Sync tracks again. It is dropped
      // as a recovery drops it, so the issue is alerted again if it is reopened. Removing it only shrinks
      // the state.
      const ownHashKey = `issue:${issue.key}`;
      if (state.lastAlertHashes[ownHashKey] !== undefined) {
        delete state.lastAlertHashes[ownHashKey];
        await persist(state, `The LinePulse recovery of ${issue.key}`);
      }
      return { handled: false, state, commentWarnings, commentedIssueKeys: [] };
    }

    const primaryLineId = affectedLineIds.includes(state.activeLineId)
      ? state.activeLineId
      : affectedLineIds[0]!;
    const line = state.lines.find((l) => l.id === primaryLineId) ?? state.lines[0]!;
    // The recovered line is judged against its own PO, even when the dashboard shows another line.
    const linePo = poForLine(state, line.id);
    const remainingShocks = state.shocksByLine[line.id] ?? [];
    const recoveredSim = simulateShift(line, remainingShocks);
    const recoveredPlan = rebalance(line, remainingShocks);
    const recoveredRisk = assessPo(linePo, recoveredSim.outputPerHour, todayDate);
    // The trigger log shows each event's PO risk after the LinePulse plan, matching alert events.
    const recoveredPlanRisk = assessPo(linePo, recoveredPlan.after.sim.outputPerHour, todayDate);

    const recoveryParagraphs = buildRecoveryComment({
      issueKey: issue.key,
      lineName: line.name,
      po: linePo,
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
      po: linePo,
      clearedShocks,
      remainingShocks,
      currentOutputPerHour: recoveredSim.outputPerHour,
      currentWaitPct: recoveredSim.operatorWaitPct,
      recoveredRiskStatus: recoveredRisk.status,
      recoveredPlan,
    });

    const commentedKeys: string[] = [];
    // Only the PO issue seeded for this line is told about it (it cites this line's own PO).
    const targetPoIssueKey = seededPoIssueKeyForLine(state, line.id);
    const recoverySig = `RECOVERED:${buildShockSignature(clearedShocks)}`;
    const nowMs = Date.now();
    const poRecoveryTarget =
      !issue.isDeleted && targetPoIssueKey && targetPoIssueKey !== issue.key ? targetPoIssueKey : null;
    const recordPoRecovery = (target: PlantState, poIssueKey: string) => {
      // The PO dedupe is per line: this line's next alert compares against its recovered state.
      const poKey = poAlertKey(poIssueKey, line.id);
      target.lastAlertHashes[poKey] = computeAlertHash(line, remainingShocks, linePo);
      recordCommentCooldown(target, poKey, recoverySig, nowMs);
    };
    const buildRecoveryEvent = (commentedIssueKeys: string[]): TriggerEventRecord => ({
      id: `${Date.now()}-${issue.key}-${issue.isDeleted ? 'removed' : 'recovered'}`,
      atIso: new Date().toISOString(),
      issueKey: issue.key,
      summary: summaryWithWarnings(
        issue.isDeleted
          ? `[Removed] ${issue.key} no longer exists in Jira; its station hold was cleared`
          : `[Recovered] ${issue.summary}`,
        commentWarnings
      ),
      lineId: line.id,
      shocksApplied: remainingShocks,
      poRiskStatus: recoveredPlanRisk.status,
      commentedIssueKeys,
    });

    delete state.lastAlertHashes[`issue:${issue.key}`];
    const recoveryAction = options.action ?? `The LinePulse recovery of ${issue.key}`;
    // A Done or deleted issue is not refused for size (clearing its shocks frees room): when the full
    // recovery (its trigger-log event, cooldowns and PO hash) would not fit, only the cleared shocks are
    // saved. Only a state that would still not fit then is refused, before any comment is posted.
    let clearedShocksOnly = false;
    try {
      assertFitsAfterPosts(
        state,
        buildRecoveryEvent([...(poRecoveryTarget ? [poRecoveryTarget] : []), ...(issue.isDeleted ? [] : [issue.key])]),
        (target) => {
          if (poRecoveryTarget) recordPoRecovery(target, poRecoveryTarget);
          if (!issue.isDeleted) recordCommentCooldown(target, issue.key, recoverySig, nowMs);
        },
        recoveryAction,
        note
      );
    } catch (err) {
      if (!(err instanceof PlantStateTooLargeError)) {
        throw err;
      }
      assertPlantStateFits(state, recoveryAction, 0, note);
      clearedShocksOnly = true;
    }
    if (options.dryRun) {
      return { handled: true, state, commentWarnings, commentedIssueKeys: [] };
    }

    if (
      poRecoveryTarget &&
      (await tryPostComment(commentPoster, poRecoveryTarget, recoveryParagraphs, recoveryAdf, commentWarnings))
    ) {
      if (!clearedShocksOnly) recordPoRecovery(state, poRecoveryTarget);
      commentedKeys.push(poRecoveryTarget);
    }
    if (
      !issue.isDeleted &&
      (await tryPostComment(commentPoster, issue.key, recoveryParagraphs, recoveryAdf, commentWarnings))
    ) {
      if (!clearedShocksOnly) recordCommentCooldown(state, issue.key, recoverySig, nowMs);
      commentedKeys.push(issue.key);
    }

    if (clearedShocksOnly) {
      // Its shocks are no longer tracked, so a repeated Done event or a later Sync finds nothing to post.
      logWarning(
        `${recoveryAction} was saved without its trigger-log entry: the LinePulse plant data is close to the Forge storage limit`
      );
    } else {
      state.recentEvents.unshift(buildRecoveryEvent(commentedKeys));
    }

    await savePlantState(state);
    return { handled: true, state, commentWarnings, commentedIssueKeys: commentedKeys };
  }

  const parsed = parseJiraIssueToShocks(
    { summary: issue.summary, description: issue.description, labels: issue.labels },
    state.lines,
    state.activeLineId
  );

  if (!parsed.isDisruption) {
    // An issue written for a line the plant no longer has (e.g. a Machine QR issue of a custom line
    // removed by Reset) is skipped like any issue LinePulse does not recognise, with a warning saying so.
    if (parsed.unknownLineId) {
      commentWarnings.push(
        `${issue.key} names line ${parsed.unknownLineId}, which LinePulse no longer has; it was skipped`
      );
    }
    let removedAny = false;
    for (const [lineId, byIssue] of Object.entries(state.issueShocksByLine!)) {
      if (byIssue[issue.key]) {
        delete byIssue[issue.key];
        recomputeLineShocks(state, lineId);
        removedAny = true;
      }
    }
    if (removedAny) {
      await persist(state, `The LinePulse update of ${issue.key}`);
    }
    return { handled: false, state, commentWarnings, commentedIssueKeys: [] };
  }

  if (issue.projectKey && !state.selectedProjectKey) {
    state.selectedProjectKey = issue.projectKey;
  }

  const line = state.lines.find((l) => l.id === parsed.lineId) ?? state.lines[0]!;
  // The issue's own shocks as tracked before this update (on its line, else on the line it moves
  // from), for the legacy-hash check below.
  const previousLineId = state.issueShocksByLine![line.id]?.[issue.key]
    ? line.id
    : Object.keys(state.issueShocksByLine!).find((id) => state.issueShocksByLine![id]?.[issue.key]);
  const previousIssueHash = previousLineId
    ? computeIssueShockHash(previousLineId, state.issueShocksByLine![previousLineId]![issue.key]!)
    : undefined;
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
  // The issue's line becomes active with its own PO (the PO of the line it leaves is remembered).
  setActiveLine(state, line.id);
  const linePo = poForLine(state, line.id);

  // The PO dedupe covers the whole line (assignments + all line shocks + PO), kept per line so open
  // disruptions on two lines do not re-alert the PO on every Sync; the issue's own comment is
  // deduped on its own shocks, so a change elsewhere on the line does not re-alert this issue.
  const hash = computeAlertHash(line, updatedShocks, linePo);
  const shockSignature = buildShockSignature(updatedShocks);
  const issueHash = computeIssueShockHash(line.id, parsed.shocks);
  const issueShockSignature = buildShockSignature(parsed.shocks);
  const nowMs = Date.now();
  // Only the PO issue seeded for this line is alerted (it cites this line's own PO); a line without one
  // alerts its own disruption issue only.
  const targetPoIssueKey = seededPoIssueKeyForLine(state, line.id);
  const poDedupeKey = targetPoIssueKey ? poAlertKey(targetPoIssueKey, line.id) : null;
  const issueDedupeKey = `issue:${issue.key}`;
  const poAlreadyAlerted =
    targetPoIssueKey && poDedupeKey
      ? readPoAlertHash(state, targetPoIssueKey, line.id, hash) === hash ||
        isWithinCommentCooldown(state, poDedupeKey, shockSignature, nowMs)
      : true;
  // A stored hash without the "own:" prefix was written by the earlier line-wide dedupe when this
  // issue was alerted. It still counts as alerted only when the issue's own shocks are unchanged
  // since (its tracked shocks before this update): then the per-issue hash is adopted; otherwise it
  // is dropped and the issue is alerted again.
  const storedIssueHash = state.lastAlertHashes[issueDedupeKey];
  const legacyIssueHash = storedIssueHash !== undefined && !storedIssueHash.startsWith('own:');
  const legacyStillAlerted = legacyIssueHash && previousIssueHash === issueHash;
  if (legacyStillAlerted) {
    state.lastAlertHashes[issueDedupeKey] = issueHash;
  } else if (legacyIssueHash) {
    delete state.lastAlertHashes[issueDedupeKey];
  }
  // An "own:" hash stored before key order stopped counting was built from freshly parsed shocks,
  // whose keys keep one order, so it still counts; the new hash is adopted.
  const ownStillAlerted =
    storedIssueHash !== undefined &&
    storedIssueHash !== issueHash &&
    storedIssueHash === computeIssueShockHash(line.id, parsed.shocks, (v) => JSON.stringify(v));
  if (ownStillAlerted) {
    state.lastAlertHashes[issueDedupeKey] = issueHash;
  }
  const issueAlreadyAlerted =
    legacyStillAlerted ||
    ownStillAlerted ||
    storedIssueHash === issueHash ||
    isWithinCommentCooldown(state, issue.key, issueShockSignature, nowMs);

  if (issueAlreadyAlerted && poAlreadyAlerted) {
    await persist(state, `The LinePulse update of ${issue.key}`);
    return { handled: false, state, commentWarnings, commentedIssueKeys: [] };
  }

  const plan = rebalance(line, updatedShocks);
  const present = applyShocks(line, updatedShocks).presentOperatorIds;
  const beforeEcon = computeShiftEconomics(line, plan.before.sim, present, state.payroll);
  const afterEcon = computeShiftEconomics(plan.after.line, plan.after.sim, present, state.payroll);
  const diff = compareEconomics(beforeEcon, afterEcon);
  const afterRisk = assessPo(linePo, plan.after.sim.outputPerHour, todayDate);

  const alertParams = {
    triggerIssueKey: issue.key,
    lineName: line.name,
    po: linePo,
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

  const poTarget =
    targetPoIssueKey && poDedupeKey && targetPoIssueKey !== issue.key && !poAlreadyAlerted
      ? { issueKey: targetPoIssueKey, dedupeKey: poDedupeKey }
      : null;
  const recordPoAlert = (target: PlantState, dedupeKey: string) => {
    target.lastAlertHashes[dedupeKey] = hash;
    recordCommentCooldown(target, dedupeKey, shockSignature, nowMs);
  };
  const recordIssueAlert = (target: PlantState) => {
    target.lastAlertHashes[issueDedupeKey] = issueHash;
    recordCommentCooldown(target, issue.key, issueShockSignature, nowMs);
  };
  const deptBadge =
    parsed.departments && parsed.departments.length > 0
      ? parsed.departments.map((d) => `${d.departmentLabel} · ${d.slaMinutes}m SLA`).join(' + ')
      : undefined;
  const buildAlertEvent = (commentedIssueKeys: string[]): TriggerEventRecord => ({
    id: `${Date.now()}-${issue.key}`,
    atIso: new Date().toISOString(),
    issueKey: issue.key,
    summary: summaryWithWarnings(issue.summary, commentWarnings),
    lineId: line.id,
    shocksApplied: updatedShocks,
    poRiskStatus: afterRisk.status,
    commentedIssueKeys,
    ...(deptBadge ? { departmentBadge: deptBadge } : {}),
  });

  assertFitsAfterPosts(
    state,
    buildAlertEvent([...(poTarget ? [poTarget.issueKey] : []), ...(issueAlreadyAlerted ? [] : [issue.key])]),
    (target) => {
      if (poTarget) recordPoAlert(target, poTarget.dedupeKey);
      if (!issueAlreadyAlerted) recordIssueAlert(target);
    },
    options.action ?? `The LinePulse alert for ${issue.key}`,
    note
  );
  if (options.dryRun) {
    return { handled: true, state, commentWarnings, commentedIssueKeys: [] };
  }

  const commentedKeys: string[] = [];
  if (
    poTarget &&
    (await tryPostComment(commentPoster, poTarget.issueKey, commentParagraphs, alertAdf, commentWarnings))
  ) {
    recordPoAlert(state, poTarget.dedupeKey);
    commentedKeys.push(poTarget.issueKey);
  }
  if (
    !issueAlreadyAlerted &&
    (await tryPostComment(commentPoster, issue.key, commentParagraphs, alertAdf, commentWarnings))
  ) {
    recordIssueAlert(state);
    commentedKeys.push(issue.key);
  }

  // When every attempted post failed, nothing reached Jira: the shocks are saved and the caller shows
  // the warning, but no alert is logged (a retry on each Sync would otherwise flood the trigger log),
  // except for the Jira trigger (`logFailedAlerts`), whose warning has no other place to show.
  const allPostsFailed = commentedKeys.length === 0 && commentWarnings.length > 0;
  if (!allPostsFailed || options.logFailedAlerts) {
    state.recentEvents.unshift(buildAlertEvent(commentedKeys));
  }

  await savePlantState(state);
  return { handled: true, state, commentWarnings, commentedIssueKeys: commentedKeys };
}

/**
 * Forge trigger entrypoint for avi:jira:created:issue and avi:jira:updated:issue (assigning an issue
 * also sends updated:issue). The issue is always fetched as the app so the description and labels are
 * parsed too; the event payload is the fallback when the fetch fails.
 */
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

  try {
    const fetched = await getJiraIssueAsApp(issueKey);
    summary = fetched.fields.summary || summary;
    description = fetched.fields.description ?? description;
    labels = fetched.fields.labels ?? labels;
    statusObj = fetched.fields.status ?? statusObj;
    projectKey = fetched.fields.project?.key ?? projectKey;
  } catch (err) {
    // Keep the event payload's fields when the issue cannot be fetched (logged for `forge logs`).
    logJiraFailure(`trigger could not fetch ${issueKey} as the app; using the event payload`, err);
  }
  if (!summary) {
    return;
  }

  const isDone = isIssueStatusDone(statusObj);
  const state = await loadPlantState();
  const todayDate = new Date().toISOString().slice(0, 10);

  // Comments are best-effort here too: a deleted PO issue or a missing permission no longer fails the
  // trigger. Nobody sees this call's warnings on screen, so each goes to the Forge log, and an alert
  // whose every post failed is still logged in the trigger log with its warning.
  let result: Awaited<ReturnType<typeof processDisruptionIssue>>;
  try {
    result = await processDisruptionIssue(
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
      postIssueCommentAsApp,
      { logFailedAlerts: true }
    );
  } catch (err) {
    // A state that would pass the KVS value limit is refused before any comment is posted; the
    // stored state is unchanged and the refusal goes to the Forge log (the trigger log cannot hold it).
    if (err instanceof PlantStateTooLargeError) {
      logError(`trigger for ${issueKey}: ${err.message}`);
      return;
    }
    // Any other failure (e.g. the rebalance engine throwing on the issue's shocks) does not fail the
    // trigger without a trace: it goes to the Forge log with its detail, and the trigger log shows a
    // short warning. Nothing of the failed call is saved, as with Sync, which skips the issue too.
    logError(`trigger for ${issueKey} could not be processed: ${errorLogDetail(err)}`);
    await recordTriggerFailure({ key: issueKey, summary, description, labels, isDone }, err);
    return;
  }
  for (const warning of result.commentWarnings) {
    logWarning(`trigger for ${issueKey}: ${warning}`);
  }
}

/**
 * Adds a "[Not processed]" event with a short warning to the trigger log of the stored state (the
 * failed call's changes are not saved). It replaces the issue's earlier "[Not processed]" event, so
 * repeated failing triggers of one issue (edit, assign, transition) keep one row and do not push real
 * alerts out of the trigger log. A failure to save it is only written to the Forge log.
 */
async function recordTriggerFailure(
  issue: { key: string; summary: string; description?: unknown; labels?: string[]; isDone: boolean },
  err: unknown
): Promise<void> {
  try {
    const state = await loadPlantState();
    let lineId = state.activeLineId;
    try {
      lineId = parseJiraIssueToShocks(
        { summary: issue.summary, description: issue.description, labels: issue.labels },
        state.lines,
        state.activeLineId
      ).lineId;
    } catch {
      // Keep the active line when the issue cannot be parsed either.
    }
    state.recentEvents = state.recentEvents.filter(
      (e) => !(e.issueKey === issue.key && e.poRiskStatus === NOT_PROCESSED_STATUS)
    );
    state.recentEvents.unshift({
      id: `${Date.now()}-${issue.key}-not-processed`,
      atIso: new Date().toISOString(),
      issueKey: issue.key,
      summary: `[Not processed] ${issue.summary} · Warning: LinePulse could not process this issue (${shortErrorText(err)}); ${
        issue.isDone
          ? 'its station hold was not cleared (Sync tries again)'
          : openIssueNotProcessedOutcome(state, issue.key)
      }`,
      lineId,
      shocksApplied: [],
      poRiskStatus: NOT_PROCESSED_STATUS,
      commentedIssueKeys: [],
    });
    await savePlantState(state);
  } catch (logErr) {
    logError(`trigger for ${issue.key}: the failure could not be added to the trigger log: ${shortErrorText(logErr)}`);
  }
}
