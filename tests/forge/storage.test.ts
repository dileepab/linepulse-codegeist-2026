import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEMO_PO, addWorkingDays, createDemoPo, createLineDemoPo } from '../../src/domain';
import { buildCustomGsdLine } from '../../src/domain/customStyle';
import {
  PLANT_STATE_MAX_BYTES,
  PlantStateTooLargeError,
  assertPlantStateFits,
  assertValidCutoffDate,
  buildLinePo,
  createInitialPlantState,
  ensureShockBuckets,
  getBaselineAssignments,
  isCutoffDateInWindow,
  loadPlantState,
  poForLine,
  restoreBaselineAssignments,
  savePlantState,
  setActiveLine,
  setBaselineAssignments,
  type PlantState,
} from '../../src/forge/storage';
import { kvs } from '@forge/kvs';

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

    // A past custom cutoff inside the 30-day window is kept as typed (it shows LATE, not a silent reset).
    const custom: PlantState = {
      ...nextDay,
      po: { ...nextDay.po, cutoffDate: '2026-12-14' },
      poCutoffCustom: true,
    };
    kvsStore.set('linepulse:plant-state:v1', custom);

    const preserved = await loadPlantState('2027-01-12');
    expect(preserved.po.cutoffDate).toBe('2026-12-14');
    expect(preserved.poCutoffCustom).toBe(true);
  });

  it('heals a stored custom cutoff outside [today - 30 days, today + 366 days] back to the rolling default', async () => {
    for (const badCutoff of ['275760-01-01', '20266-12-24', '2026-02-30', '2025-11-16', '2027-12-19', '']) {
      const bricked = createInitialPlantState('GP', '2026-12-17');
      bricked.po = { ...bricked.po, cutoffDate: badCutoff };
      bricked.poCutoffCustom = true;
      kvsStore.set('linepulse:plant-state:v1', bricked);

      const healed = await loadPlantState('2026-12-17');
      expect(healed.po.cutoffDate).toBe(addWorkingDays('2026-12-17', 3));
      expect(healed.poCutoffCustom).toBe(false);
      expect((kvsStore.get('linepulse:plant-state:v1') as PlantState).po.cutoffDate).toBe(
        addWorkingDays('2026-12-17', 3)
      );
    }

    const farButValid = createInitialPlantState('GP', '2026-12-17');
    farButValid.po = { ...farButValid.po, cutoffDate: '2027-12-18' };
    farButValid.poCutoffCustom = true;
    kvsStore.set('linepulse:plant-state:v1', farButValid);
    expect((await loadPlantState('2026-12-17')).po.cutoffDate).toBe('2027-12-18');
  });

  it('accepts only real YYYY-MM-DD vessel cutoffs within the window and explains a rejected one', () => {
    expect(isCutoffDateInWindow('2026-11-17', '2026-12-17')).toBe(true);
    expect(isCutoffDateInWindow('2027-12-18', '2026-12-17')).toBe(true);
    expect(isCutoffDateInWindow('2026-11-16', '2026-12-17')).toBe(false);
    expect(isCutoffDateInWindow('2027-12-19', '2026-12-17')).toBe(false);
    expect(isCutoffDateInWindow('2027-02-29', '2026-12-17')).toBe(false);
    expect(isCutoffDateInWindow('2026-12-24T00:00', '2026-12-17')).toBe(false);
    expect(isCutoffDateInWindow(20261224, '2026-12-17')).toBe(false);
    expect(assertValidCutoffDate('2026-12-24', '2026-12-17')).toBe('2026-12-24');
    expect(() => assertValidCutoffDate('275760-12-24', '2026-12-17')).toThrow(
      'Vessel cutoff "275760-12-24" is not valid: enter a YYYY-MM-DD date between 2026-11-17 and 2027-12-18.'
    );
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

describe('ensureShockBuckets baseline restore', () => {
  it('puts back the pre-rebalance stations of a line left with no shocks, and keeps them while shocks remain', () => {
    const state = createInitialPlantState('GP', '2026-12-17');
    const [lineA, lineB, lineC] = state.lines;
    const nominal = [lineA!, lineB!, lineC!].map((l) => l.assignments.map((a) => ({ ...a })));
    [lineA!, lineB!, lineC!].forEach((l, i) => {
      l.baselineAssignments = nominal[i]!;
      l.assignments = nominal[i]!.slice(1);
    });
    delete state.shocksByLine[lineA!.id];
    state.shocksByLine[lineB!.id] = [{ type: 'ABSENT', operatorId: nominal[1]![0]!.operatorId }];
    // A manual shock not yet merged into shocksByLine still counts as a shock.
    state.manualShocksByLine = { [lineC!.id]: [{ type: 'ABSENT', operatorId: nominal[2]![0]!.operatorId }] };

    ensureShockBuckets(state);

    expect(state.shocksByLine[lineA!.id]).toEqual([]);
    expect(lineA!.assignments).toEqual(nominal[0]);
    expect(lineA!.baselineAssignments).toBeUndefined();
    for (const [i, l] of [lineB!, lineC!].entries()) {
      expect(l.assignments).toEqual(nominal[i + 1]!.slice(1));
      expect(l.baselineAssignments).toEqual(nominal[i + 1]);
    }
  });
});

describe('per-line export PO', () => {
  beforeEach(() => {
    kvsStore.clear();
  });

  it('stamps the Line B / Line C demo PO with their own line id (Line A unchanged)', () => {
    const state = createInitialPlantState('GP', '2026-12-17');
    const cutoff = state.po.cutoffDate;
    expect(buildLinePo(state.lines.find((l) => l.id === 'line-a')!, cutoff)).toEqual(createDemoPo('2026-12-17', 3));
    for (const lineId of ['line-b', 'line-c']) {
      const line = state.lines.find((l) => l.id === lineId)!;
      expect(buildLinePo(line, cutoff)).toEqual({ ...DEMO_PO, styleId: line.style.styleId, lineId, cutoffDate: cutoff });
      expect(poForLine(state, lineId).lineId).toBe(lineId);
    }
  });

  it('setActiveLine remembers the PO it leaves, restores it on return and keeps one plant-wide cutoff', () => {
    const state = createInitialPlantState('GP', '2026-12-17');
    state.po = { ...state.po, quantity: 3000, completedQty: 900 };

    setActiveLine(state, 'line-gsd-bra');
    expect(state.activeLineId).toBe('line-gsd-bra');
    expect(state.po).toEqual(createLineDemoPo('line-gsd-bra', addWorkingDays('2026-12-17', 3)));
    expect(state.poByLine?.['line-a']).toMatchObject({ id: 'PO-2041', quantity: 3000, completedQty: 900 });

    // The vessel cutoff typed on BRA is the cutoff Line A's PO comes back with.
    state.po = { ...state.po, cutoffDate: '2027-01-05' };
    setActiveLine(state, 'line-a');
    expect(state.po).toEqual({ ...createDemoPo('2026-12-17', 3), quantity: 3000, completedQty: 900, cutoffDate: '2027-01-05' });
    expect(state.poByLine?.['line-gsd-bra']?.id).toBe('PO-BRA-01');

    const before = JSON.stringify(state);
    setActiveLine(state, 'line-a');
    setActiveLine(state, 'line-unknown');
    expect(JSON.stringify(state)).toBe(before);

    // A stored PO of another line on the active line (saved by earlier versions) is moved to its own line.
    state.activeLineId = 'line-b';
    setActiveLine(state, 'line-b');
    expect(state.po).toMatchObject({ id: 'PO-2041', lineId: 'line-b', quantity: DEMO_PO.quantity });
    expect(state.poByLine?.['line-a']?.quantity).toBe(3000);

    // A remembered PO whose style no longer matches the line (preset migrated) is not reused.
    state.poByLine!['line-gsd-brief'] = { ...createLineDemoPo('line-gsd-brief', '2026-12-22')!, styleId: 'gsd-legacy', quantity: 5 };
    expect(poForLine(state, 'line-gsd-brief')).toEqual(createLineDemoPo('line-gsd-brief', state.po.cutoffDate));
  });

  it('loads a stored Line B or custom-line PO as it was (the GSD style healing leaves them alone)', async () => {
    const custom = buildCustomGsdLine({
      styleName: 'Export Polo Shirt',
      styleCode: 'GSD-POLO-01',
      manpower: 3,
      operations: [
        { name: 'Join shoulder seams', machineCode: 'OL2N', smvMin: 0.31 },
        { name: 'Attach collar', machineCode: 'SNLS', smvMin: 0.64 },
        { name: 'Hem bottom', machineCode: 'FLFB', smvMin: 0.41 },
      ],
    });
    for (const lineId of ['line-b', custom.id]) {
      const stored = createInitialPlantState('GP', '2026-12-17');
      stored.lines.push(custom);
      setActiveLine(stored, lineId);
      stored.po = { ...stored.po, quantity: 777 };
      kvsStore.set('linepulse:plant-state:v1', stored);

      const loaded = await loadPlantState('2026-12-17');
      expect(loaded.activeLineId).toBe(lineId);
      expect(loaded.po).toEqual(stored.po);
      expect(loaded.poByLine).toEqual(stored.poByLine);
    }
  });
});

describe('compact pre-rebalance baseline', () => {
  it('stores the assignments still on the line as indices and restores the full list exactly', () => {
    const state = createInitialPlantState('GP', '2026-12-18');
    const line = state.lines.find((l) => l.id === 'line-gsd-bra')!;
    const nominal = line.assignments.map((a) => ({ ...a }));
    // A rebalance moved the first station and dropped the last one.
    line.assignments = [{ ...nominal[0]!, machineId: nominal[1]!.machineId, share: 0.5 }, ...nominal.slice(1, -1)];

    setBaselineAssignments(line, nominal);

    expect(line.baselineAssignments).toBeUndefined();
    const stored = (line as unknown as { assignmentBaseline: { rows: unknown[] } }).assignmentBaseline;
    expect(stored.rows.filter((r) => typeof r !== 'number')).toEqual([nominal[0], nominal[nominal.length - 1]]);
    expect(JSON.stringify(stored).length).toBeLessThan(JSON.stringify(nominal).length / 3);
    expect(getBaselineAssignments(line)).toEqual(nominal);
    expect(restoreBaselineAssignments(state, line.id)).toBe(true);
    expect(line.assignments).toEqual(nominal);
  });

  it('drops a compact baseline whose stations were changed outside a rebalance, without restoring', () => {
    const state = createInitialPlantState('GP', '2026-12-18');
    const line = state.lines.find((l) => l.id === 'line-a')!;
    const nominal = line.assignments.map((a) => ({ ...a }));
    line.assignments = nominal.slice(1);
    setBaselineAssignments(line, nominal);
    line.assignments = nominal.slice(2);

    expect(getBaselineAssignments(line)).toBeUndefined();
    expect(restoreBaselineAssignments(state, line.id)).toBe(false);
    expect(line.assignments).toEqual(nominal.slice(2));
    expect((line as unknown as { assignmentBaseline?: unknown }).assignmentBaseline).toBeUndefined();
  });
});

describe('savePlantState size limit', () => {
  beforeEach(() => {
    kvsStore.clear();
    vi.mocked(kvs.set).mockClear();
  });

  it('refuses a state above the 240 KiB KVS value limit with a clear message and writes nothing', async () => {
    const state = createInitialPlantState('GP', '2026-12-18');
    state.lines[0]!.name = 'x'.repeat(PLANT_STATE_MAX_BYTES);

    await expect(savePlantState(state)).rejects.toThrow(
      /^This change was not saved: the LinePulse plant data would be \d+ KiB, above the 240 KiB Forge storage limit\./
    );
    expect(kvs.set).not.toHaveBeenCalled();

    state.lines[0]!.name = 'Line A';
    await savePlantState(state);
    expect(kvs.set).toHaveBeenCalledTimes(1);
  });

  it('throws a PlantStateTooLargeError carrying the size, the reserve counted and the note appended', () => {
    const state = createInitialPlantState('GP', '2026-12-18');
    state.lines[0]!.name = 'x'.repeat(PLANT_STATE_MAX_BYTES - 40 * 1024);

    expect(() => assertPlantStateFits(state, 'The LinePulse alert for GP-12')).not.toThrow();
    let caught: unknown;
    try {
      assertPlantStateFits(state, 'The LinePulse alert for GP-12', 48 * 1024, 'No Jira comment was posted.');
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(PlantStateTooLargeError);
    expect((caught as PlantStateTooLargeError).bytes).toBeGreaterThan(PLANT_STATE_MAX_BYTES);
    expect((caught as Error).message).toMatch(
      /^The LinePulse alert for GP-12 was not saved: the LinePulse plant data would be \d+ KiB, above the 240 KiB Forge storage limit\. Click Reset to remove the custom GSD styles, then try again\. No Jira comment was posted\.$/
    );
  });
});
