import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEMO_SHOCKS,
  LINE_A,
  addWorkingDays,
  createLineDemoPo,
  rebalance,
  sampleShocksForLine,
  validateLine,
  type ShockEvent,
} from '../../src/domain';
import { todayUtcDate } from '../../src/forge/agentActions';
import { createInitialPlantState, type PlantState } from '../../src/forge/storage';

type ResolverFn = (request: { payload?: unknown; context?: unknown }) => Promise<Record<string, any>>;

const mocks = vi.hoisted(() => {
  let state: PlantState | undefined;
  return {
    resolvers: new Map<string, ResolverFn>(),
    getState: () => state,
    setState: (next: PlantState) => {
      state = next;
    },
    comments: [] as Array<{ issueKey: string; paragraphs: string[] }>,
  };
});

vi.mock('@forge/resolver', () => ({
  default: class {
    define(key: string, fn: ResolverFn) {
      mocks.resolvers.set(key, fn);
      return this;
    }
    getDefinitions() {
      return async () => undefined;
    }
  },
}));

vi.mock('../../src/forge/storage', async () => {
  const actual = await vi.importActual<typeof import('../../src/forge/storage')>('../../src/forge/storage');
  return {
    ...actual,
    loadPlantState: vi.fn(async () => JSON.parse(JSON.stringify(mocks.getState())) as PlantState),
    savePlantState: vi.fn(async (next: PlantState) => {
      mocks.setState(JSON.parse(JSON.stringify(next)) as PlantState);
    }),
  };
});

vi.mock('../../src/forge/jiraContext', async () => {
  const actual = await vi.importActual<typeof import('../../src/forge/jiraContext')>('../../src/forge/jiraContext');
  return {
    ...actual,
    listJiraProjects: vi.fn(async () => [
      { id: '10000', key: 'GP', name: 'Garment Plant', projectTypeKey: 'software' },
      { id: '10001', key: 'BAD', name: 'No Access', projectTypeKey: 'software' },
    ]),
    resolveStandardIssueTypeId: vi.fn(async (projectKey: string) => {
      if (projectKey === 'BAD') {
        throw new Error('Failed to load project "BAD" metadata (403)');
      }
      return '10002';
    }),
    postIssueComment: vi.fn(async (issueKey: string, paragraphs: string[]) => {
      mocks.comments.push({ issueKey, paragraphs });
    }),
    createJiraIssue: vi.fn(async () => ({ id: '10099', key: 'GP-99' })),
    getJiraIssue: vi.fn(async (issueKey: string) => ({
      id: issueKey,
      key: issueKey,
      fields: {
        summary: '[BREAKDOWN] kti-M-OL-04 Down (line-gsd-bra)',
        description: '',
        labels: ['linepulse-breakdown'],
        status: { name: 'To Do', statusCategory: { key: 'new' } },
      },
    })),
  };
});

const { createJiraIssue, resolveStandardIssueTypeId } = await import('../../src/forge/jiraContext');
const { savePlantState } = await import('../../src/forge/storage');
await import('../../src/index');

async function call(name: string, payload: unknown = {}, context: unknown = {}) {
  const fn = mocks.resolvers.get(name);
  if (!fn) {
    throw new Error(`Resolver ${name} is not defined`);
  }
  return fn({ payload, context });
}

const POLO_STYLE = {
  styleName: 'Export Polo Shirt',
  styleCode: 'GSD-POLO-01',
  manpower: 5,
  operations: [
    { name: 'Join shoulder seams', machineCode: 'OL2N', smvMin: 0.31 },
    { name: 'Attach collar', machineCode: 'SNLS', smvMin: 0.64 },
    { name: 'Hem bottom', machineCode: 'FLFB', smvMin: 0.41 },
    { name: 'Side seam', machineCode: 'OL2N', smvMin: 0.7 },
  ],
};

function onLine(state: PlantState, lineId: string, shocks: ShockEvent[]): boolean {
  const line = state.lines.find((l) => l.id === lineId)!;
  return shocks.every((s) =>
    s.type === 'ABSENT'
      ? line.operators.some((o) => o.id === s.operatorId)
      : s.type === 'MACHINE_DOWN'
        ? line.machines.some((m) => m.id === s.machineId)
        : line.style.operations.some((op) => op.id === s.operationId)
  );
}

describe('dashboard resolvers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.comments.length = 0;
    mocks.setState(createInitialPlantState('GP', todayUtcDate()));
  });

  it('loads a sample disruption that exists on Line B and on a custom style (not Line A ids)', async () => {
    const lineB = await call('selectLine', { lineId: 'line-b', withSampleShocks: true });
    const expectedB = [
      { type: 'ABSENT', operatorId: 'b-op-09' },
      { type: 'MACHINE_DOWN', machineId: 'b-M-OL-02' },
    ];
    expect(lineB.sampleShocks).toEqual(expectedB);
    expect(mocks.getState()!.shocksByLine['line-b']).toEqual(expectedB);
    expect(lineB.baseline.sim.outputPerHour).toBe(0);

    const created = await call('createCustomStyle', POLO_STYLE);
    const customId = created.activeLineId as string;
    expect(onLine(mocks.getState()!, customId, created.sampleShocks)).toBe(true);
    expect(created.sampleShocks).toHaveLength(2);

    await call('selectLine', { lineId: customId, withSampleShocks: true });
    const customShocks = mocks.getState()!.shocksByLine[customId]!;
    expect(customShocks).toEqual(created.sampleShocks);
    expect(onLine(mocks.getState()!, customId, customShocks)).toBe(true);

    const lineA = await call('selectLine', { lineId: 'line-a', withSampleShocks: true });
    expect(lineA.sampleShocks).toEqual(DEMO_SHOCKS);
  });

  it("switches to the new line's PO on a line switch while keeping a custom vessel cutoff", async () => {
    const customCutoff = addWorkingDays(todayUtcDate(), 10);
    const state = mocks.getState()!;
    state.activeLineId = 'line-gsd-bra';
    state.po = { ...createLineDemoPo('line-gsd-bra', customCutoff)!, quantity: 999 };
    state.poCutoffCustom = true;
    mocks.setState(state);

    const body = await call('selectLine', { lineId: 'line-gsd-body' });
    expect(body.po).toEqual(createLineDemoPo('line-gsd-body', customCutoff));
    expect(mocks.getState()!.poCutoffCustom).toBe(true);

    const lineA = await call('selectLine', { lineId: 'line-a' });
    expect(lineA.po.id).toBe('PO-2041');
    expect(lineA.po.styleId).toBe(LINE_A.style.styleId);
    expect(lineA.po.cutoffDate).toBe(customCutoff);

    // Re-selecting the active line keeps the PO edits under a custom cutoff (as before).
    const edited = mocks.getState()!;
    edited.po = { ...edited.po, quantity: 777 };
    mocks.setState(edited);
    const same = await call('selectLine', { lineId: 'line-a' });
    expect(same.po.quantity).toBe(777);
  });

  it('keeps the PO quantity typed for each line across a line round trip, under one vessel cutoff', async () => {
    const created = await call('createCustomStyle', { ...POLO_STYLE, poQuantity: 900 });
    const customId = created.activeLineId as string;
    expect(created.po).toMatchObject({ id: 'PO-GSD-POLO-01', lineId: customId, quantity: 900 });

    const lineB = await call('selectLine', { lineId: 'line-b' });
    expect(lineB.po).toMatchObject({ id: 'PO-2041', lineId: 'line-b' });
    expect(mocks.getState()!.po.lineId).toBe('line-b');

    // A PO edit applies to the line's own PO: a lineId in the payload does not move it to another line.
    const cutoff = addWorkingDays(todayUtcDate(), 6);
    const edited = await call('runCustomSimulation', { lineId: 'line-b', po: { quantity: 1234, cutoffDate: cutoff, lineId: 'line-a' } });
    expect(edited.po).toMatchObject({ lineId: 'line-b', quantity: 1234, cutoffDate: cutoff });

    const backToCustom = await call('selectLine', { lineId: customId });
    expect(backToCustom.po).toEqual({ ...created.po, cutoffDate: cutoff });
    // Re-selecting the active line (e.g. with a sample disruption) keeps its PO too.
    const again = await call('selectLine', { lineId: customId, withSampleShocks: true });
    expect(again.po.quantity).toBe(900);

    const backToB = await call('selectLine', { lineId: 'line-b' });
    expect(backToB.po).toMatchObject({ id: 'PO-2041', lineId: 'line-b', quantity: 1234, cutoffDate: cutoff });
    const lineA = await call('selectLine', { lineId: 'line-a' });
    expect(lineA.po).toMatchObject({ id: 'PO-2041', lineId: 'line-a', quantity: 2400, cutoffDate: cutoff });
  });

  it('links a floor call on another line to that line\'s PO and makes it active', async () => {
    const res = await call('dispatchFloorCall', { callType: 'MECHANIC', lineId: 'line-gsd-bra' });
    expect(res.activeLineId).toBe('line-gsd-bra');
    expect(res.po.id).toBe('PO-BRA-01');
    expect(mocks.getState()!.po).toMatchObject({ id: 'PO-BRA-01', lineId: 'line-gsd-bra' });
    expect(vi.mocked(createJiraIssue).mock.calls[0]![0].descriptionParagraphs.join('\n')).toContain(
      'Linked Export PO: PO-BRA-01.'
    );
  });

  it('rejects an out-of-range vessel cutoff without saving it', async () => {
    const before = JSON.stringify(mocks.getState());
    await expect(call('runCustomSimulation', { po: { cutoffDate: '275760-12-24' } })).rejects.toThrow(
      /Vessel cutoff "275760-12-24" is not valid/
    );
    await expect(call('runCustomSimulation', { po: { cutoffDate: '2026-02-30' } })).rejects.toThrow(
      /Vessel cutoff/
    );
    await expect(call('createCustomStyle', { ...POLO_STYLE, poCutoffDate: '20266-12-24' })).rejects.toThrow(
      /Vessel cutoff "20266-12-24" is not valid/
    );
    expect(savePlantState).not.toHaveBeenCalled();
    expect(JSON.stringify(mocks.getState())).toBe(before);

    const okCutoff = addWorkingDays(todayUtcDate(), 5);
    const ok = await call('runCustomSimulation', { po: { cutoffDate: okCutoff } });
    expect(ok.po.cutoffDate).toBe(okCutoff);
    expect(mocks.getState()!.poCutoffCustom).toBe(true);
  });

  it('returns an action notice with the applied moves, output change and commented issues', async () => {
    const state = mocks.getState()!;
    state.manualShocksByLine!['line-a'] = DEMO_SHOCKS.map((s) => ({ ...s }));
    state.shocksByLine['line-a'] = DEMO_SHOCKS.map((s) => ({ ...s }));
    state.seeded = { projectKey: 'GP', poIssueKey: 'GP-1', shockIssueKey: 'GP-2', seededAtIso: '2026-12-17T00:00:00Z' };
    mocks.setState(state);
    const plan = rebalance(LINE_A, DEMO_SHOCKS);

    const res = await call('applyRebalance', {});

    expect(res.actionNotice).toBe(
      `Applied ${plan.moves.length} move(s) on ${LINE_A.name}: ${plan.before.sim.outputPerHour.toFixed(1)} → ${plan.after.sim.outputPerHour.toFixed(1)} pcs/h · plan posted to GP-1.`
    );
    expect(mocks.comments.map((c) => c.issueKey)).toEqual(['GP-1']);
  });

  it('rejects a custom style code that already exists on any line (case-insensitive)', async () => {
    await call('createCustomStyle', POLO_STYLE);
    const linesAfterFirst = mocks.getState()!.lines.length;

    await expect(call('createCustomStyle', { ...POLO_STYLE, styleCode: ' gsd-polo-01 ' })).rejects.toThrow(
      /Style code "GSD-POLO-01" already exists/
    );
    await expect(call('createCustomStyle', { ...POLO_STYLE, styleCode: 'gsd-bra-01' })).rejects.toThrow(
      /Style code "GSD-BRA-01" already exists on GSD-BRA-01/
    );
    expect(mocks.getState()!.lines).toHaveLength(linesAfterFirst);

    const other = await call('createCustomStyle', { ...POLO_STYLE, styleCode: 'GSD-POLO-02' });
    expect(other.lines).toHaveLength(linesAfterFirst + 1);
  });

  it('gives distinct asset and PO ids to two style codes that share the 12-character id slug', async () => {
    const first = await call('createCustomStyle', { ...POLO_STYLE, styleCode: 'GSD-POLO-SHIRT-01' });
    const second = await call('createCustomStyle', { ...POLO_STYLE, styleCode: 'GSD-POLO-SHIRT-02' });
    expect(first.activeLineId).toBe('line-custom-gsd-polo-shi');
    expect(second.activeLineId).toBe('line-custom-gsd-polo-shi-2');
    expect(first.po.id).not.toBe(second.po.id);

    const state = mocks.getState()!;
    const a = state.lines.find((l) => l.id === first.activeLineId)!;
    const b = state.lines.find((l) => l.id === second.activeLineId)!;
    const idsOf = (l: typeof a) => [
      ...l.style.operations.map((op) => op.id),
      ...l.operators.map((o) => o.id),
      ...l.machines.map((m) => m.id),
    ];
    const aIds = new Set(idsOf(a));
    expect(idsOf(b).filter((id) => aIds.has(id))).toEqual([]);
    expect(b.operators[0]!.id).toBe('cus-gsd-polo-shi-2-op-01');
    expect(() => validateLine(b)).not.toThrow();
    expect(rebalance(b, sampleShocksForLine(b)).after.sim.outputPerHour).toBeGreaterThan(0);

    const backToA = await call('selectLine', { lineId: a.id });
    const backToB = await call('selectLine', { lineId: b.id });
    expect(backToA.po.id).not.toBe(backToB.po.id);
  });

  it('adds the selected project issue type id, fetched once per project, and survives a failed lookup', async () => {
    const first = await call('getDashboardState');
    expect(first.selectedProjectIssueTypeId).toBe('10002');
    expect(mocks.getState()!.issueTypeIdByProject).toEqual({ GP: '10002' });

    const second = await call('getDashboardState');
    expect(second.selectedProjectIssueTypeId).toBe('10002');
    expect(resolveStandardIssueTypeId).toHaveBeenCalledTimes(1);

    const bad = await call('selectProject', { projectKey: 'BAD' });
    expect(bad.selectedProjectKey).toBe('BAD');
    expect(bad).not.toHaveProperty('selectedProjectIssueTypeId');

    const back = await call('selectProject', { projectKey: 'GP' });
    expect(back.selectedProjectIssueTypeId).toBe('10002');
    expect(resolveStandardIssueTypeId).toHaveBeenCalledTimes(2);
  });
});

describe('issue panel PO', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.setState(createInitialPlantState('GP', todayUtcDate()));
  });

  it("shows the issue line's own PO when the dashboard is on another line", async () => {
    expect(mocks.getState()!.activeLineId).toBe('line-a');
    const panel = await call('getIssuePanelContext', { issueKey: 'GP-7' });
    expect(panel.issueContext.lineId).toBe('line-gsd-bra');
    expect(panel.po.id).toBe(createLineDemoPo('line-gsd-bra', mocks.getState()!.po.cutoffDate)!.id);
    // The stored dashboard PO is untouched.
    expect(mocks.getState()!.po.lineId).toBe('line-a');
  });
});
