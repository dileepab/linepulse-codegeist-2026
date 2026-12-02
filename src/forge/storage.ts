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
  recentEvents: TriggerEventRecord[];
}

const STATE_KEY = 'linepulse:plant-state:v1';

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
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
