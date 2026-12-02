import { kvs } from '@forge/kvs';
import {
  DEMO_PO,
  LINE_A,
  LINE_B,
  LINE_C,
  REPRESENTATIVE_PAYROLL,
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
}

export interface PlantState {
  version: number;
  selectedProjectKey: string | null;
  activeLineId: string;
  currency: Currency;
  lines: ProductionLine[];
  po: ProductionOrder;
  payroll: PayrollConfig;
  shocksByLine: Record<string, ShockEvent[]>;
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

/** Builds a clean default state from representative apparel presets. */
export function createInitialPlantState(selectedProjectKey: string | null = null): PlantState {
  return {
    version: 1,
    selectedProjectKey,
    activeLineId: LINE_A.id,
    currency: 'USD',
    lines: [cloneJson(LINE_A), cloneJson(LINE_B), cloneJson(LINE_C)],
    po: { ...DEMO_PO },
    payroll: { ...REPRESENTATIVE_PAYROLL },
    shocksByLine: {
      [LINE_A.id]: [],
      [LINE_B.id]: [],
      [LINE_C.id]: [],
    },
    seeded: null,
    lastAlertHashes: {},
    commentCooldowns: {},
    recentEvents: [],
  };
}

/** Loads persisted PlantState from Forge KVS, initializing defaults on first run. */
export async function loadPlantState(): Promise<PlantState> {
  const existing = await kvs.get<PlantState>(STATE_KEY);
  if (existing && existing.version === 1 && Array.isArray(existing.lines) && existing.lines.length > 0) {
    return existing;
  }
  const initial = createInitialPlantState();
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
