import { kvs } from '@forge/kvs';
import {
  LINE_A,
  PLANT_PRESET,
  REPRESENTATIVE_PAYROLL,
  addWorkingDays,
  createDemoPo,
  createLineDemoPo,
  workingDaysBetween,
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
  po: ProductionOrder;
  poCutoffCustom?: boolean;
  payroll: PayrollConfig;
  shocksByLine: Record<string, ShockEvent[]>;
  issueShocksByLine?: Record<string, Record<string, ShockEvent[]>>;
  manualShocksByLine?: Record<string, ShockEvent[]>;
  seeded: {
    projectKey: string;
    poIssueKey: string;
    shockIssueKey: string;
    seededAtIso: string;
  } | null;
  lastAlertHashes: Record<string, string>;
  commentCooldowns?: Record<string, number>;
  recentEvents: TriggerEventRecord[];
}

const STATE_KEY = 'linepulse:plant-state:v1';
export const COMMENT_COOLDOWN_MS = 2 * 60 * 1000;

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

/** Ensures per-issue and manual shock buckets exist on loaded/created PlantState. */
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
  }
}

/**
 * Recomputes `state.shocksByLine[lineId]` by merging manual UI shocks and all active
 * per-issue shocks cleanly.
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
  return list;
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
    if (!existing.poCutoffCustom && workingDaysBetween(todayDate, existing.po.cutoffDate) < 3) {
      existing.po = {
        ...existing.po,
        cutoffDate: addWorkingDays(todayDate, 3),
      };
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

/** Persists PlantState to Forge KVS. */
export async function savePlantState(state: PlantState): Promise<void> {
  // Trim event history to keep KVS payload compact (<240 KB limit).
  const trimmed: PlantState = {
    ...state,
    recentEvents: state.recentEvents.slice(0, 15),
  };
  await kvs.set(STATE_KEY, trimmed);
}

/** Resets PlantState to clean baseline while optionally preserving selected project key. */
export async function resetPlantState(preserveProjectKey: string | null = null): Promise<PlantState> {
  const fresh = createInitialPlantState(preserveProjectKey);
  await kvs.set(STATE_KEY, fresh);
  return fresh;
}
