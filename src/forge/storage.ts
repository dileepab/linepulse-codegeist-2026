import { kvs } from '@forge/kvs';
import { stableStringify } from './stableJson';
import {
  DEMO_PO,
  LINE_A,
  PLANT_PRESET,
  REPRESENTATIVE_PAYROLL,
  addWorkingDays,
  createDemoPo,
  createLineDemoPo,
  workingDaysBetween,
  type Assignment,
  type Currency,
  type PayrollConfig,
  type ProductionLine,
  type ProductionOrder,
  type ShockEvent,
} from '../domain';

export interface TriggerEventRecord {
  id: string;
  atIso: string;
  issueKey: string;
  summary: string;
  lineId: string;
  shocksApplied: ShockEvent[];
  poRiskStatus: string;
  commentedIssueKeys: string[];
  departmentBadge?: string;
}

export interface PlantState {
  version: number;
  selectedProjectKey: string | null;
  activeLineId: string;
  currency: Currency;
  lines: ProductionLine[];
  /** The export PO of the active line (`po.lineId === activeLineId`); its cutoffDate is the plant-wide vessel cutoff. */
  po: ProductionOrder;
  /**
   * The PO each other line had when it stopped being the active line (id, style, quantity, completed),
   * so a typed quantity survives a line round trip. Its cutoffDate is not used: every line takes the
   * current `po.cutoffDate`. Read it through poForLine.
   */
  poByLine?: Record<string, ProductionOrder>;
  poCutoffCustom?: boolean;
  payroll: PayrollConfig;
  shocksByLine: Record<string, ShockEvent[]>;
  issueShocksByLine?: Record<string, Record<string, ShockEvent[]>>;
  manualShocksByLine?: Record<string, ShockEvent[]>;
  seeded: {
    projectKey: string;
    /**
     * The line the demo issues were seeded for. A seed stored before it was gets it filled in by
     * loadPlantState when that line can still be told (legacySeedLineId); it stays absent otherwise.
     */
    lineId?: string;
    poIssueKey: string;
    shockIssueKey: string;
    seededAtIso: string;
  } | null;
  lastAlertHashes: Record<string, string>;
  commentCooldowns?: Record<string, number>;
  recentEvents: TriggerEventRecord[];
  /** Standard (non-subtask) issue type id per Jira project key, fetched once for Machine QR create links. */
  issueTypeIdByProject?: Record<string, string>;
}

const STATE_KEY = 'linepulse:plant-state:v1';
export const COMMENT_COOLDOWN_MS = 2 * 60 * 1000;
/** Forge KVS rejects a value larger than 240 KiB; the whole plant state is one value. */
export const PLANT_STATE_MAX_BYTES = 240 * 1024;
/** A vessel cutoff must fall within [today − 30 days, today + 366 days]; PO risk counts working days one by one. */
export const CUTOFF_MAX_PAST_DAYS = 30;
export const CUTOFF_MAX_FUTURE_DAYS = 366;

function shiftUtcDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** True when `cutoffDate` is a real YYYY-MM-DD date within [today − 30 days, today + 366 days]. */
export function isCutoffDateInWindow(cutoffDate: unknown, todayDate: string): cutoffDate is string {
  if (typeof cutoffDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(cutoffDate)) {
    return false;
  }
  const parsed = new Date(`${cutoffDate}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== cutoffDate) {
    return false;
  }
  return (
    cutoffDate >= shiftUtcDays(todayDate, -CUTOFF_MAX_PAST_DAYS) &&
    cutoffDate <= shiftUtcDays(todayDate, CUTOFF_MAX_FUTURE_DAYS)
  );
}

/** Throws a user-facing Error unless `cutoffDate` passes isCutoffDateInWindow; returns it otherwise. */
export function assertValidCutoffDate(cutoffDate: unknown, todayDate: string): string {
  if (!isCutoffDateInWindow(cutoffDate, todayDate)) {
    throw new Error(
      `Vessel cutoff "${String(cutoffDate)}" is not valid: enter a YYYY-MM-DD date between ${shiftUtcDays(todayDate, -CUTOFF_MAX_PAST_DAYS)} and ${shiftUtcDays(todayDate, CUTOFF_MAX_FUTURE_DAYS)}.`
    );
  }
  return cutoffDate;
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Builds a stable canonical shock signature for (issueKey, shockSignature) 2-min cooldown keys. */
export function buildShockSignature(shocks: ShockEvent[]): string {
  return shocks
    .map((s) =>
      s.type === 'ABSENT'
        ? `A:${s.operatorId}`
        : s.type === 'MACHINE_DOWN'
          ? `M:${s.machineId}`
          : `R:${s.operationId}`
    )
    .sort()
    .join('|');
}

/**
 * Dedupe key of the Export PO issue's alerts about one line (`lastAlertHashes` and comment cooldowns):
 * the PO issue is alerted once per state of each line, so open disruptions on two lines do not make
 * every Sync re-post the PO alert for both.
 */
export function poAlertKey(poIssueKey: string, lineId: string): string {
  return `${poIssueKey}@${lineId}`;
}

/**
 * The seeded Export PO issue that alerts, recoveries and Apply plans about `lineId` go to: the seeded PO
 * issue only for the line it was seeded for (it cites that line's own PO), or for every line when the
 * seed predates the stored line and loadPlantState could not tell it (`seeded.lineId` absent). Null for
 * any other line, which posts only to its own disruption issue.
 */
export function seededPoIssueKeyForLine(state: PlantState, lineId: string): string | null {
  const seeded = state.seeded;
  if (!seeded?.poIssueKey) {
    return null;
  }
  return !seeded.lineId || seeded.lineId === lineId ? seeded.poIssueKey : null;
}

/**
 * The line a seed stored before `seeded.lineId` existed was made for: the line of its
 * "[Seeded] <shock> -> <PO>" trigger-log event (the seeder's target line), else, once that event is
 * trimmed (only the latest 15 are kept), the line whose tracked issues hold its shock issue; undefined
 * when neither is left. The event comes first because the old code's Sync moved a Line B or C seed's
 * shock issue (it named Line A's machine and operator) to Line A.
 */
function legacySeedLineId(state: PlantState): string | undefined {
  const seeded = state.seeded;
  if (!seeded) {
    return undefined;
  }
  const seedSummary = `[Seeded] ${seeded.shockIssueKey} -> ${seeded.poIssueKey}`;
  const seedEvent = state.recentEvents.find((e) => e.summary === seedSummary);
  if (seedEvent && state.lines.some((l) => l.id === seedEvent.lineId)) {
    return seedEvent.lineId;
  }
  return state.lines.find((l) => state.issueShocksByLine?.[l.id]?.[seeded.shockIssueKey])?.id;
}

/** Checks whether an automated trigger comment for (issueKey, shockSignature) is in its 2-min cooldown window. */
export function isWithinCommentCooldown(
  state: PlantState,
  issueKey: string,
  shockSignature: string,
  nowMs: number = Date.now()
): boolean {
  const lastAt = state.commentCooldowns?.[`${issueKey}:${shockSignature}`];
  return typeof lastAt === 'number' && nowMs - lastAt < COMMENT_COOLDOWN_MS;
}

/** Records a comment timestamp for (issueKey, shockSignature) so overlapping agent/trigger calls do not double-post. */
export function recordCommentCooldown(
  state: PlantState,
  issueKey: string,
  shockSignature: string,
  nowMs: number = Date.now()
): void {
  const next: Record<string, number> = {};
  const cutoff = nowMs - COMMENT_COOLDOWN_MS;
  for (const [k, ts] of Object.entries(state.commentCooldowns ?? {})) {
    if (ts > cutoff) {
      next[k] = ts;
    }
  }
  next[`${issueKey}:${shockSignature}`] = nowMs;
  state.commentCooldowns = next;
}

/** Canonical identity key for deduplicating shocks across issue and manual sources. */
export function shockKey(s: ShockEvent): string {
  if (s.type === 'ABSENT') {
    return `ABSENT:${s.operatorId.toLowerCase()}`;
  }
  if (s.type === 'MACHINE_DOWN') {
    return `DOWN:${s.machineId.toLowerCase()}`;
  }
  return `REWORK:${s.operationId.toLowerCase()}`;
}

/**
 * Ensures per-issue and manual shock buckets exist on loaded/created PlantState. A line with no shocks
 * in any bucket but still holding a pre-rebalance baseline (e.g. a custom line kept by Seed Jira Demo,
 * whose shocks are reset without recomputeLineShocks) gets its nominal stations back.
 */
export function ensureShockBuckets(state: PlantState): void {
  if (!state.issueShocksByLine) {
    state.issueShocksByLine = {};
  }
  if (!state.manualShocksByLine) {
    state.manualShocksByLine = {};
  }
  for (const line of state.lines) {
    if (!state.issueShocksByLine[line.id]) {
      state.issueShocksByLine[line.id] = {};
    }
    if (!state.manualShocksByLine[line.id]) {
      state.manualShocksByLine[line.id] = [];
    }
    if (!state.shocksByLine[line.id]) {
      state.shocksByLine[line.id] = [];
    }
    const hasShocks =
      state.shocksByLine[line.id]!.length > 0 ||
      state.manualShocksByLine[line.id]!.length > 0 ||
      Object.values(state.issueShocksByLine[line.id]!).some((shocks) => shocks.length > 0);
    if (hasBaselineAssignments(line) && !hasShocks) {
      restoreBaselineAssignments(state, line.id);
    }
  }
}

/**
 * The pre-rebalance station assignment of a line, stored compactly on the line (the full list would
 * repeat every assignment of every rebalanced line and can push the plant state past the KVS limit).
 */
export interface AssignmentBaseline {
  /** Fingerprint of `line.assignments` when the baseline was stored: the indices below point into that list. */
  of: string;
  /**
   * The baseline assignments in order: a number is the index of an equal assignment in
   * `line.assignments`; an object is an assignment the rebalance changed or removed.
   */
  rows: Array<number | Assignment>;
}

/** A plant-state line with its compact pre-rebalance baseline (`assignmentBaseline`). */
type LineWithBaseline = ProductionLine & { assignmentBaseline?: AssignmentBaseline };

/** The compact baseline's check of the stations it was stored against (key order does not count). */
function fingerprintAssignments(assignments: Assignment[], stringify: (v: unknown) => string = stableStringify): string {
  const payload = stringify(assignments);
  let hash = 2166136261;
  for (let i = 0; i < payload.length; i++) {
    hash ^= payload.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${assignments.length}:${payload.length}:${(hash >>> 0).toString(16)}`;
}

/** True when the line keeps a pre-rebalance baseline (compact, or a full `baselineAssignments` list saved earlier). */
export function hasBaselineAssignments(line: ProductionLine): boolean {
  return Boolean(line.baselineAssignments || (line as LineWithBaseline).assignmentBaseline);
}

/**
 * The full pre-rebalance assignment kept on the line (a copy), or undefined when it has none, or when
 * its compact form no longer matches the line's assignments (they were changed by something other
 * than a committed rebalance, which re-stores the baseline).
 */
export function getBaselineAssignments(line: ProductionLine): Assignment[] | undefined {
  if (line.baselineAssignments) {
    return line.baselineAssignments.map((a) => ({ ...a }));
  }
  const compact = (line as LineWithBaseline).assignmentBaseline;
  // A baseline stored before the check ignored key order still counts while the keys keep their order.
  if (
    !compact ||
    (compact.of !== fingerprintAssignments(line.assignments) &&
      compact.of !== fingerprintAssignments(line.assignments, (v) => JSON.stringify(v)))
  ) {
    return undefined;
  }
  const restored: Assignment[] = [];
  for (const row of compact.rows) {
    const assignment = typeof row === 'number' ? line.assignments[row] : row;
    if (!assignment) {
      return undefined;
    }
    restored.push({ ...assignment });
  }
  return restored;
}

/**
 * Keeps `baseline` on the line compactly, against its current assignments: every baseline
 * assignment still on the line is stored as its index, only the ones the rebalance changed or
 * removed in full. Replaces any baseline the line had.
 */
export function setBaselineAssignments(line: ProductionLine, baseline: Assignment[]): void {
  delete line.baselineAssignments;
  const indexByAssignment = new Map<string, number>();
  line.assignments.forEach((a, i) => {
    const k = stableStringify(a);
    if (!indexByAssignment.has(k)) {
      indexByAssignment.set(k, i);
    }
  });
  (line as LineWithBaseline).assignmentBaseline = {
    of: fingerprintAssignments(line.assignments),
    rows: baseline.map((a) => indexByAssignment.get(stableStringify(a)) ?? { ...a }),
  };
}

/** Removes the line's pre-rebalance baseline (either form). */
export function clearBaselineAssignments(line: ProductionLine): void {
  delete line.baselineAssignments;
  delete (line as LineWithBaseline).assignmentBaseline;
}

/** Re-stores every full `baselineAssignments` list (saved before the compact form) compactly. */
export function compactBaselineAssignments(state: PlantState): void {
  for (const line of state.lines) {
    if (line.baselineAssignments) {
      setBaselineAssignments(line, line.baselineAssignments);
    }
  }
}

/**
 * Puts back the station assignment saved by the first committed rebalance and removes it. A baseline
 * that names an operator, operation or machine no longer on the line, or whose compact form no
 * longer matches the line's assignments, is dropped without restoring. Returns true when the
 * assignment was restored.
 */
export function restoreBaselineAssignments(state: PlantState, lineId: string): boolean {
  const line = state.lines.find((l) => l.id === lineId);
  if (!line || !hasBaselineAssignments(line)) {
    return false;
  }
  const baseline = getBaselineAssignments(line);
  clearBaselineAssignments(line);
  if (!baseline) {
    return false;
  }
  const operatorIds = new Set(line.operators.map((o) => o.id));
  const operationIds = new Set(line.style.operations.map((op) => op.id));
  const machineIds = new Set(line.machines.map((m) => m.id));
  const stillValid = baseline.every(
    (a) => operatorIds.has(a.operatorId) && operationIds.has(a.operationId) && machineIds.has(a.machineId)
  );
  if (stillValid) {
    line.assignments = baseline.map((a) => ({ ...a }));
  }
  return stillValid;
}

/**
 * Recomputes `state.shocksByLine[lineId]` by merging manual UI shocks and all active
 * per-issue shocks cleanly. Every path that clears shocks (Clear Shocks, chip toggles, Done
 * recovery, Sync) ends here, so once the line has no shocks left its pre-rebalance station
 * assignment is restored.
 */
export function recomputeLineShocks(state: PlantState, lineId: string): ShockEvent[] {
  ensureShockBuckets(state);
  const merged = new Map<string, ShockEvent>();
  for (const s of state.manualShocksByLine![lineId] ?? []) {
    merged.set(shockKey(s), s);
  }
  for (const issueShocks of Object.values(state.issueShocksByLine![lineId] ?? {})) {
    for (const s of issueShocks) {
      merged.set(shockKey(s), s);
    }
  }
  const list = Array.from(merged.values());
  state.shocksByLine[lineId] = list;
  if (list.length === 0) {
    restoreBaselineAssignments(state, lineId);
  }
  return list;
}

/**
 * A copy of the state without the shocks of `issueKey` on any line, as the Done trigger / Sync would
 * leave it (a line left without shocks gets its pre-rebalance stations back). For previews; the
 * given state is not changed.
 */
export function withoutIssueShocks(state: PlantState, issueKey: string): PlantState {
  const copy = cloneJson(state);
  ensureShockBuckets(copy);
  for (const [lineId, byIssue] of Object.entries(copy.issueShocksByLine!)) {
    if (byIssue[issueKey]) {
      delete byIssue[issueKey];
      recomputeLineShocks(copy, lineId);
    }
  }
  return copy;
}

/**
 * The demo export PO for a line, with the given vessel cutoff date: a custom line gets a 1,500 pcs PO,
 * a GSD preset its own demo PO, and Line A / B / C the PO-2041 demo order stamped with their own line id.
 */
export function buildLinePo(line: ProductionLine, cutoffDate: string): ProductionOrder {
  if (line.id.startsWith('line-custom-')) {
    return {
      id: `PO-${line.id.replace(/^line-custom-/, '').toUpperCase()}`,
      styleId: line.style.styleId,
      lineId: line.id,
      quantity: 1500,
      completedQty: 0,
      cutoffDate,
    };
  }
  return (
    createLineDemoPo(line.id, cutoffDate) ?? {
      ...DEMO_PO,
      styleId: line.style.styleId,
      lineId: line.id,
      cutoffDate,
    }
  );
}

/**
 * The export PO of `lineId`: the stored PO when it belongs to that line, else the PO the line had when
 * it was last active (`poByLine`, ignored when its style no longer matches the line), else the line's
 * demo PO. Every line takes the current plant-wide vessel cutoff `state.po.cutoffDate`.
 */
export function poForLine(state: PlantState, lineId: string): ProductionOrder {
  const line = state.lines.find((l) => l.id === lineId);
  if (!line || state.po.lineId === lineId) {
    return state.po;
  }
  const remembered = state.poByLine?.[lineId];
  if (remembered && remembered.lineId === lineId && remembered.styleId === line.style.styleId) {
    return { ...remembered, cutoffDate: state.po.cutoffDate };
  }
  return buildLinePo(line, state.po.cutoffDate);
}

/**
 * Makes `lineId` the active line and `state.po` its own PO. The PO being replaced is remembered in
 * `poByLine` under its own line id, so coming back to that line restores it. A no-op when the line is
 * already active with its own PO, or when `lineId` is not a line of the plant.
 */
export function setActiveLine(state: PlantState, lineId: string): void {
  if (!state.lines.some((l) => l.id === lineId)) {
    return;
  }
  if (state.activeLineId === lineId && state.po.lineId === lineId) {
    return;
  }
  const nextPo = poForLine(state, lineId);
  if (state.po.lineId !== lineId) {
    state.poByLine = { ...(state.poByLine ?? {}), [state.po.lineId]: { ...state.po } };
  }
  state.activeLineId = lineId;
  state.po = nextPo;
}

/** Builds a clean default state from representative and anonymized real GSD apparel presets. */
export function createInitialPlantState(
  selectedProjectKey: string | null = null,
  todayDate: string = new Date().toISOString().slice(0, 10)
): PlantState {
  const lines = PLANT_PRESET.lines.map((l) => cloneJson(l));
  const shocksByLine: Record<string, ShockEvent[]> = {};
  const issueShocksByLine: Record<string, Record<string, ShockEvent[]>> = {};
  const manualShocksByLine: Record<string, ShockEvent[]> = {};
  for (const l of lines) {
    shocksByLine[l.id] = [];
    issueShocksByLine[l.id] = {};
    manualShocksByLine[l.id] = [];
  }
  return {
    version: 1,
    selectedProjectKey,
    activeLineId: LINE_A.id,
    currency: 'USD',
    lines,
    po: createDemoPo(todayDate, 3),
    poCutoffCustom: false,
    payroll: { ...REPRESENTATIVE_PAYROLL },
    shocksByLine,
    issueShocksByLine,
    manualShocksByLine,
    seeded: null,
    lastAlertHashes: {},
    commentCooldowns: {},
    recentEvents: [],
  };
}

/**
 * Loads persisted PlantState from Forge KVS, initializing defaults on first run,
 * migrating newly added or legacy GSD preset lines, and auto-healing stale relative PO cutoff dates.
 */
export async function loadPlantState(
  todayDate: string = new Date().toISOString().slice(0, 10)
): Promise<PlantState> {
  const existing = await kvs.get<PlantState>(STATE_KEY);
  if (existing && existing.version === 1 && Array.isArray(existing.lines) && existing.lines.length > 0) {
    let dirty = false;
    const presetById = new Map(PLANT_PRESET.lines.map((l) => [l.id, l]));
    existing.lines = existing.lines.map((l) => {
      const replacement = presetById.get(l.id);
      if (replacement) {
        if (l.style?.styleId !== replacement.style.styleId) {
          dirty = true;
          return cloneJson(replacement);
        }
        // Auto-upgrade legacy code-only operator labels (e.g. "Body-Op-01") to named preset labels while preserving custom edits
        const presetOpNameById = new Map(replacement.operators.map((o) => [o.id, o.name]));
        let upgradedNames = false;
        const nextOperators = (l.operators ?? []).map((op) => {
          const presetName = presetOpNameById.get(op.id);
          if (
            presetName &&
            op.name !== presetName &&
            /^(?:[A-Za-z]+-)?Op-\d+$/i.test((op.name ?? '').trim())
          ) {
            upgradedNames = true;
            return { ...op, name: presetName };
          }
          return op;
        });

        // Auto-heal any preset line previously saved with unstaffed (0-assignment) operations
        const assignedOps = new Set((l.assignments ?? []).map((a) => a.operationId));
        const hasMissingOp = (l.style?.operations ?? []).some((op) => !assignedOps.has(op.id));
        if (hasMissingOp) {
          const presetMachineIds = new Set(replacement.machines.map((m) => m.id));
          const extraMachines = (l.machines ?? []).filter((m) => !presetMachineIds.has(m.id));
          dirty = true;
          return {
            ...cloneJson(replacement),
            operators: nextOperators,
            machines: [...cloneJson(replacement.machines), ...cloneJson(extraMachines)],
          };
        }
        if (upgradedNames) {
          dirty = true;
          return { ...l, operators: nextOperators };
        }
      }
      return l;
    });
    const existingIds = new Set(existing.lines.map((l) => l.id));
    for (const presetLine of PLANT_PRESET.lines) {
      if (!existingIds.has(presetLine.id)) {
        existing.lines.push(cloneJson(presetLine));
        dirty = true;
      }
    }
    // Before each line kept its own PO (no `poByLine` yet), the one PO stayed on Line A while Line B or
    // C was active, and an Order Qty typed there was stored on it. It belongs to the active line when
    // that line has the PO's style: re-homed there, so the typed quantity stays where it was typed.
    const activeLine = existing.lines.find((l) => l.id === existing.activeLineId);
    if (
      !existing.poByLine &&
      existing.po &&
      activeLine &&
      existing.po.lineId !== activeLine.id &&
      activeLine.style?.styleId === existing.po.styleId
    ) {
      existing.po = { ...existing.po, lineId: activeLine.id };
      dirty = true;
    }
    if (existing.po && existing.po.lineId.startsWith('line-gsd-')) {
      const targetPreset = presetById.get(existing.po.lineId);
      if (targetPreset && existing.po.styleId !== targetPreset.style.styleId) {
        const updatedPo = createLineDemoPo(existing.po.lineId, existing.po.cutoffDate);
        if (updatedPo) {
          existing.po = updatedPo;
          dirty = true;
        }
      }
    }
    ensureShockBuckets(existing);
    // A seed stored before its line was counts for every line (seededPoIssueKeyForLine): its PO issue
    // would get every line's alerts, Apply plans and handovers. Its line is filled in when it can be told.
    if (existing.seeded && !existing.seeded.lineId) {
      const seededLineId = legacySeedLineId(existing);
      if (seededLineId) {
        existing.seeded = { ...existing.seeded, lineId: seededLineId };
        dirty = true;
      }
    }
    // A custom cutoff outside the allowed window (e.g. a 6-digit-year typo saved before validation existed)
    // is healed back to the rolling default too: PO risk would otherwise loop day by day and time out.
    const cutoffInWindow = isCutoffDateInWindow(existing.po.cutoffDate, todayDate);
    if (
      !cutoffInWindow ||
      (!existing.poCutoffCustom && workingDaysBetween(todayDate, existing.po.cutoffDate) < 3)
    ) {
      existing.po = {
        ...existing.po,
        cutoffDate: addWorkingDays(todayDate, 3),
      };
      if (!cutoffInWindow) {
        existing.poCutoffCustom = false;
      }
      dirty = true;
    }
    if (dirty) {
      await kvs.set(STATE_KEY, existing);
    }
    return existing;
  }
  const initial = createInitialPlantState(null, todayDate);
  await kvs.set(STATE_KEY, initial);
  return initial;
}

/** The value savePlantState writes: the state with its event history trimmed to the latest 15. */
function toStoredPlantState(state: PlantState): PlantState {
  return {
    ...state,
    recentEvents: state.recentEvents.slice(0, 15),
  };
}

function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/** Size in bytes of the JSON value savePlantState would write for `state`. */
export function plantStateSizeBytes(state: PlantState): number {
  return utf8ByteLength(JSON.stringify(toStoredPlantState(state)));
}

/** The user-facing error of a change refused because the plant state would pass the KVS value limit. */
export class PlantStateTooLargeError extends Error {
  /** Size in bytes the stored plant state would have had. */
  readonly bytes: number;

  /**
   * `action` names what was not saved (e.g. "Apply Rebalance on Line A"); `note` is appended, e.g.
   * "No Jira comment was posted." for a change refused before its comments.
   */
  constructor(action: string, bytes: number, note?: string) {
    const kib = (n: number) => Math.ceil(n / 1024);
    super(
      `${action} was not saved: the LinePulse plant data would be ${kib(bytes)} KiB, above the ${kib(PLANT_STATE_MAX_BYTES)} KiB Forge storage limit. Click Reset to remove the custom GSD styles, then try again.${note ? ` ${note}` : ''}`
    );
    this.name = 'PlantStateTooLargeError';
    this.bytes = bytes;
  }
}

/**
 * Throws a PlantStateTooLargeError when `state` (plus `reserveBytes` still to be added to it) would
 * not fit in one Forge KVS value. `action` names what was not saved, e.g. "Apply Rebalance"; `note`
 * is appended to the message.
 */
export function assertPlantStateFits(state: PlantState, action = 'This change', reserveBytes = 0, note?: string): void {
  const bytes = plantStateSizeBytes(state) + reserveBytes;
  if (bytes > PLANT_STATE_MAX_BYTES) {
    throw new PlantStateTooLargeError(action, bytes, note);
  }
}

/** Persists PlantState to Forge KVS (one value; a state above the KVS size limit fails with a clear message). */
export async function savePlantState(state: PlantState): Promise<void> {
  // Trim event history to keep KVS payload compact (<240 KB limit).
  const trimmed = toStoredPlantState(state);
  assertPlantStateFits(trimmed);
  await kvs.set(STATE_KEY, trimmed);
}

/** Resets PlantState to clean baseline while optionally preserving selected project key. */
export async function resetPlantState(preserveProjectKey: string | null = null): Promise<PlantState> {
  const fresh = createInitialPlantState(preserveProjectKey);
  await kvs.set(STATE_KEY, fresh);
  return fresh;
}
