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

  it('refreshes stale or <3-working-day non-custom PO cutoffs on load while preserving custom cutoffs', async () => {
    const stale = createInitialPlantState('GP', '2026-12-02');
    stale.po.cutoffDate = '2026-12-11';
    stale.poCutoffCustom = false;
    kvsStore.set('linepulse:plant-state:v1', stale);

    const refreshed = await loadPlantState('2027-01-10');
    expect(refreshed.po.cutoffDate).toBe(addWorkingDays('2027-01-10', 3));

    // Next-day load when remaining working days dropped from 3 to 2 also rolls forward to 3 working days
    const nextDay = await loadPlantState('2027-01-12');
    expect(nextDay.po.cutoffDate).toBe(addWorkingDays('2027-01-12', 3));

    const custom: PlantState = {
      ...nextDay,
      po: { ...nextDay.po, cutoffDate: '2026-12-11' },
      poCutoffCustom: true,
    };
    kvsStore.set('linepulse:plant-state:v1', custom);

    const preserved = await loadPlantState('2027-01-12');
    expect(preserved.po.cutoffDate).toBe('2026-12-11');
  });

  it('migrates legacy GSD styleId and PO id to anonymized GSD-BRA-01 preset on load', async () => {
    const legacy = createInitialPlantState('GP', '2026-12-03');
    const braLine = legacy.lines.find((l) => l.id === 'line-gsd-bra')!;
    braLine.style.styleId = 'gsd-legacy-bra';
    braLine.style.name = 'Legacy Bra';
    legacy.po = {
      id: 'PO-LEGACY-BRA',
      styleId: braLine.style.styleId,
      lineId: 'line-gsd-bra',
      quantity: 2600,
      completedQty: 800,
      cutoffDate: '2026-12-07',
    };
    kvsStore.set('linepulse:plant-state:v1', legacy);

    const migrated = await loadPlantState('2026-12-03');
    const updatedBra = migrated.lines.find((l) => l.id === 'line-gsd-bra')!;
    expect(updatedBra.style.styleId).toBe('gsd-bra-01');
    expect(updatedBra.name).toContain('GSD-BRA-01');
    expect(migrated.po.id).toBe('PO-BRA-01');
  });

  it('auto-heals preset lines previously saved with missing operation assignments while keeping extra spares', async () => {
    const corrupted = createInitialPlantState('GP', '2026-12-04');
    const bodyLine = corrupted.lines.find((l) => l.id === 'line-gsd-body')!;
    bodyLine.assignments = bodyLine.assignments.filter(
      (a) => a.operationId !== 'bo-12' && a.operationId !== 'bo-13'
    );
    bodyLine.machines.push({ id: 'bo-M-OL-09', type: 'OVERLOCK', machineCode: 'OL2N' });
    kvsStore.set('linepulse:plant-state:v1', corrupted);

    const healed = await loadPlantState('2026-12-04');
    const updatedBody = healed.lines.find((l) => l.id === 'line-gsd-body')!;
    const assignedOps = new Set(updatedBody.assignments.map((a) => a.operationId));
    expect(assignedOps.has('bo-12')).toBe(true);
    expect(assignedOps.has('bo-13')).toBe(true);
    expect(updatedBody.machines.some((m) => m.id === 'bo-M-OL-09')).toBe(true);
  });

  it('auto-upgrades legacy code-only operator names while preserving custom edited names', async () => {
    const legacy = createInitialPlantState('GP', '2026-12-04');
    const bodyLine = legacy.lines.find((l) => l.id === 'line-gsd-body')!;
    bodyLine.operators[0]!.name = 'Body-Op-01';
    bodyLine.operators[1]!.name = 'Custom Supervisor Pick';
    kvsStore.set('linepulse:plant-state:v1', legacy);

    const loaded = await loadPlantState('2026-12-04');
    const updatedBody = loaded.lines.find((l) => l.id === 'line-gsd-body')!;
    expect(updatedBody.operators[0]!.name).toBe('Nimali (Body-Op-01)');
    expect(updatedBody.operators[1]!.name).toBe('Custom Supervisor Pick');
  });
});
