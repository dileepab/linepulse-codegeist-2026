import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEMO_SHOCKS, GSD_DEMO_SHOCKS_BY_LINE, LINE_A, LINE_B, LINE_GSD_BRA, createLineDemoPo } from '../../src/domain';
import {
  buildLinePo,
  createInitialPlantState,
  loadPlantState,
  poForLine,
  seededPoIssueKeyForLine,
  type PlantState,
} from '../../src/forge/storage';

const kvsStore = vi.hoisted(() => new Map<string, unknown>());

vi.mock('@forge/kvs', () => ({
  kvs: {
    get: vi.fn(async (key: string) => kvsStore.get(key)),
    set: vi.fn(async (key: string, val: unknown) => {
      kvsStore.set(key, JSON.parse(JSON.stringify(val)));
    }),
  },
}));

const STATE_KEY = 'linepulse:plant-state:v1';
const today = () => new Date().toISOString().slice(0, 10);

/**
 * A state saved before each line kept its own PO: no `poByLine`, and the one PO still on Line A while
 * `activeLineId` is another line (an Order Qty typed there was stored on it).
 */
function legacyState(activeLineId: string, quantity: number): PlantState {
  const state = createInitialPlantState('GP', today());
  state.activeLineId = activeLineId;
  state.po = { ...state.po, lineId: LINE_A.id, quantity };
  delete state.poByLine;
  return state;
}

describe('loadPlantState re-homes a pre-today PO to the active line', () => {
  beforeEach(() => {
    kvsStore.clear();
  });

  it('keeps an Order Qty typed on Line B on Line B after the deploy, not on Line A', async () => {
    kvsStore.set(STATE_KEY, legacyState(LINE_B.id, 3000));

    const state = await loadPlantState(today());

    expect(state.po.lineId).toBe(LINE_B.id);
    expect(poForLine(state, LINE_B.id).quantity).toBe(3000);
    // Line A gets its own demo PO back.
    expect(poForLine(state, LINE_A.id)).toEqual(buildLinePo(LINE_A, state.po.cutoffDate));
    expect(poForLine(state, LINE_A.id).quantity).not.toBe(3000);
    expect((kvsStore.get(STATE_KEY) as PlantState).po.lineId).toBe(LINE_B.id);
  });

  it('leaves the PO alone once lines keep their own PO, or when the active line has another style', async () => {
    const withPoByLine = legacyState(LINE_B.id, 3000);
    withPoByLine.poByLine = {};
    kvsStore.set(STATE_KEY, withPoByLine);
    expect((await loadPlantState(today())).po.lineId).toBe(LINE_A.id);

    kvsStore.clear();
    kvsStore.set(STATE_KEY, legacyState('line-gsd-bra', 3000));
    expect((await loadPlantState(today())).po.lineId).toBe(LINE_A.id);
  });
});

/**
 * A state as the 2c5d360 seeder (the code in production before per-line seeding) saved it after Seed
 * Jira Demo on `lineId`: `seeded` without its line, the seeded shock issue tracked on that line, the
 * PO alert hash under the bare PO key and the "[Seeded]" trigger-log event; no `poByLine`.
 */
function seededBeforeLineId(lineId: string): PlantState {
  const state = createInitialPlantState('GP', today());
  const shocks = GSD_DEMO_SHOCKS_BY_LINE[lineId] ?? DEMO_SHOCKS;
  state.activeLineId = lineId;
  state.po = createLineDemoPo(lineId, state.po.cutoffDate) ?? state.po;
  state.issueShocksByLine![lineId]!['GP-2'] = [...shocks];
  state.shocksByLine[lineId] = [...shocks];
  state.seeded = {
    projectKey: 'GP',
    poIssueKey: 'GP-1',
    shockIssueKey: 'GP-2',
    seededAtIso: new Date().toISOString(),
  };
  state.lastAlertHashes['GP-1'] = '1a2b3c4d';
  state.recentEvents.unshift({
    id: `seed-${Date.now()}`,
    atIso: new Date().toISOString(),
    issueKey: 'GP-2',
    summary: '[Seeded] GP-2 -> GP-1',
    lineId,
    shocksApplied: [...shocks],
    poRiskStatus: 'AT RISK',
    commentedIssueKeys: ['GP-1'],
  });
  delete state.poByLine;
  return state;
}

describe('loadPlantState fills in the line of a seed stored before seeded.lineId existed', () => {
  beforeEach(() => {
    kvsStore.clear();
  });

  it('takes the line the seed was made for and saves it, so other lines stop alerting its PO issue', async () => {
    const legacy = seededBeforeLineId(LINE_GSD_BRA.id);
    expect(seededPoIssueKeyForLine(legacy, LINE_A.id)).toBe('GP-1');
    kvsStore.set(STATE_KEY, legacy);

    const state = await loadPlantState(today());

    expect(state.seeded).toEqual({ ...legacy.seeded, lineId: LINE_GSD_BRA.id });
    expect((kvsStore.get(STATE_KEY) as PlantState).seeded?.lineId).toBe(LINE_GSD_BRA.id);
    expect(seededPoIssueKeyForLine(state, LINE_GSD_BRA.id)).toBe('GP-1');
    expect(seededPoIssueKeyForLine(state, LINE_A.id)).toBeNull();
    expect(seededPoIssueKeyForLine(state, LINE_B.id)).toBeNull();
  });

  it('takes the "[Seeded]" event\'s line over the line tracking the shock issue (2c5d360 Line B seed)', async () => {
    // The 2c5d360 seeder gave Line B Line A's demo shocks ("M-OL-02", "op-09"); its Sync then moved the
    // shock issue to Line A. The "[Seeded]" event still names the line the seed was made for.
    const legacy = seededBeforeLineId(LINE_B.id);
    legacy.issueShocksByLine![LINE_A.id]!['GP-2'] = legacy.issueShocksByLine![LINE_B.id]!['GP-2']!;
    delete legacy.issueShocksByLine![LINE_B.id]!['GP-2'];
    legacy.shocksByLine[LINE_A.id] = legacy.shocksByLine[LINE_B.id]!;
    legacy.shocksByLine[LINE_B.id] = [];
    const syncEvent = { id: 'sync-1', summary: '[BREAKDOWN] M-OL-02 Down + [ABSENT] op-09', lineId: LINE_A.id };
    legacy.recentEvents.unshift({ ...legacy.recentEvents[0]!, ...syncEvent });
    kvsStore.set(STATE_KEY, legacy);

    const state = await loadPlantState(today());

    expect(state.seeded?.lineId).toBe(LINE_B.id);
    expect(seededPoIssueKeyForLine(state, LINE_B.id)).toBe('GP-1');
    expect(seededPoIssueKeyForLine(state, LINE_A.id)).toBeNull();
  });

  it('falls back to the line that tracks the shock issue once the "[Seeded]" event is trimmed', async () => {
    const legacy = seededBeforeLineId(LINE_GSD_BRA.id);
    legacy.recentEvents = [];
    kvsStore.set(STATE_KEY, legacy);

    const state = await loadPlantState(today());

    expect(state.seeded?.lineId).toBe(LINE_GSD_BRA.id);
    expect((kvsStore.get(STATE_KEY) as PlantState).seeded?.lineId).toBe(LINE_GSD_BRA.id);
  });

  it('takes the "[Seeded]" trigger-log event once the shock issue is no longer tracked (marked Done)', async () => {
    const legacy = seededBeforeLineId(LINE_GSD_BRA.id);
    delete legacy.issueShocksByLine![LINE_GSD_BRA.id]!['GP-2'];
    legacy.shocksByLine[LINE_GSD_BRA.id] = [];
    kvsStore.set(STATE_KEY, legacy);

    const state = await loadPlantState(today());

    expect(state.seeded?.lineId).toBe(LINE_GSD_BRA.id);
    expect((kvsStore.get(STATE_KEY) as PlantState).seeded?.lineId).toBe(LINE_GSD_BRA.id);
  });

  it('leaves the line unset when neither is left, and the PO issue keeps hearing about every line', async () => {
    const legacy = seededBeforeLineId(LINE_GSD_BRA.id);
    delete legacy.issueShocksByLine![LINE_GSD_BRA.id]!['GP-2'];
    legacy.shocksByLine[LINE_GSD_BRA.id] = [];
    legacy.recentEvents = [];
    kvsStore.set(STATE_KEY, legacy);

    const state = await loadPlantState(today());

    expect(state.seeded).toEqual(legacy.seeded);
    expect(state.seeded?.lineId).toBeUndefined();
    expect(seededPoIssueKeyForLine(state, LINE_A.id)).toBe('GP-1');
    expect(seededPoIssueKeyForLine(state, LINE_GSD_BRA.id)).toBe('GP-1');
  });
});
