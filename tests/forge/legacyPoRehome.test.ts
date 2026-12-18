import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LINE_A, LINE_B } from '../../src/domain';
import {
  buildLinePo,
  createInitialPlantState,
  loadPlantState,
  poForLine,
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
