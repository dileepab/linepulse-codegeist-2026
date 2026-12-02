import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addWorkingDays } from '../../src/domain';
import { createInitialPlantState, loadPlantState, type PlantState } from '../../src/forge/storage';

const kvsStore = vi.hoisted(() => new Map<string, unknown>());

vi.mock('@forge/kvs', () => ({
  kvs: {
    get: vi.fn(async (key: string) => kvsStore.get(key)),
    set: vi.fn(async (key: string, val: unknown) => {
      kvsStore.set(key, JSON.parse(JSON.stringify(val)));
    }),
  },
}));

describe('storage relative PO cutoff healing', () => {
  beforeEach(() => {
    kvsStore.clear();
  });

  it('refreshes stale non-custom PO cutoff dates on load while preserving custom judge cutoffs', async () => {
    const stale = createInitialPlantState('GP', '2026-12-02');
    stale.po.cutoffDate = '2026-12-11';
    stale.poCutoffCustom = false;
    kvsStore.set('linepulse:plant-state:v1', stale);

    const refreshed = await loadPlantState('2027-01-10');
    expect(refreshed.po.cutoffDate).toBe(addWorkingDays('2027-01-10', 3));

    const custom: PlantState = {
      ...refreshed,
      po: { ...refreshed.po, cutoffDate: '2026-12-11' },
      poCutoffCustom: true,
    };
    kvsStore.set('linepulse:plant-state:v1', custom);

    const preserved = await loadPlantState('2027-01-10');
    expect(preserved.po.cutoffDate).toBe('2026-12-11');
  });
});
