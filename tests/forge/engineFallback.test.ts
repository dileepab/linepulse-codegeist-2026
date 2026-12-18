import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LINE_A, type ShockEvent } from '../../src/domain';
import { todayUtcDate } from '../../src/forge/agentActions';
import { createInitialPlantState, ensureShockBuckets, recomputeLineShocks, type PlantState } from '../../src/forge/storage';

// The project compiles against lib ES2022 only (no Node / DOM typings); vitest runs on Node, which has console.
declare const console: { warn(...data: unknown[]): void; error(...data: unknown[]): void };

/**
 * Defence in depth for a rebalance engine error: whatever shock makes the engine throw, the dashboard
 * still loads, Sync and the Jira trigger skip only that issue with a warning, and a floor call is
 * refused with a short message. The engine error is simulated (the real `rebalance` throws whenever the
 * line's shocks include the sentinel breakdown below), so these tests do not depend on an engine bug.
 */
const SENTINEL_MACHINE = 'M-FL-03';
const ENGINE_MESSAGE = 'Machine "M-FL-04" is assigned more than once.';

type ResolverFn = (request: { payload?: unknown; context?: unknown }) => Promise<Record<string, any>>;
type FakeIssue = { key: string; summary: string; labels: string[]; done?: boolean };

const mocks = vi.hoisted(() => {
  let state: unknown;
  return {
    resolvers: new Map<string, ResolverFn>(),
    getState: () => state,
    setState: (next: unknown) => {
      state = next;
    },
    issues: new Map<string, { key: string; summary: string; labels: string[]; done?: boolean }>(),
    created: [] as string[],
    failNextSave: null as Error | null,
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

vi.mock('../../src/domain', async () => {
  const actual = await vi.importActual<typeof import('../../src/domain')>('../../src/domain');
  return {
    ...actual,
    rebalance: vi.fn((line: Parameters<typeof actual.rebalance>[0], shocks: ShockEvent[] = []) => {
      if (shocks.some((s) => s.type === 'MACHINE_DOWN' && s.machineId === SENTINEL_MACHINE)) {
        throw new actual.DomainError(ENGINE_MESSAGE);
      }
      return actual.rebalance(line, shocks);
    }),
  };
});

vi.mock('../../src/forge/storage', async () => {
  const actual = await vi.importActual<typeof import('../../src/forge/storage')>('../../src/forge/storage');
  return {
    ...actual,
    loadPlantState: vi.fn(async () => JSON.parse(JSON.stringify(mocks.getState()))),
    savePlantState: vi.fn(async (next: unknown) => {
      if (mocks.failNextSave) {
        const err = mocks.failNextSave;
        mocks.failNextSave = null;
        throw err;
      }
      mocks.setState(JSON.parse(JSON.stringify(next)));
    }),
  };
});

vi.mock('../../src/forge/jiraContext', async () => {
  const actual = await vi.importActual<typeof import('../../src/forge/jiraContext')>('../../src/forge/jiraContext');
  const record = (key: string) => {
    const issue = mocks.issues.get(key);
    if (!issue) {
      throw new actual.JiraHttpError(`Failed to fetch Jira issue ${key} (404): gone`, 404);
    }
    return {
      id: key,
      key,
      fields: {
        summary: issue.summary,
        description: '',
        labels: issue.labels,
        project: { key: 'GP' },
        status: issue.done
          ? { name: 'Done', statusCategory: { key: 'done' } }
          : { name: 'To Do', statusCategory: { key: 'new' } },
      },
    };
  };
  return {
    ...actual,
    listJiraProjects: vi.fn(async () => [{ id: '10000', key: 'GP', name: 'Garment Plant', projectTypeKey: 'software' }]),
    resolveStandardIssueTypeId: vi.fn(async () => '10002'),
    getJiraIssue: vi.fn(async (key: string) => record(key)),
    getJiraIssueAsApp: vi.fn(async (key: string) => record(key)),
    searchOpenProjectIssues: vi.fn(async () =>
      [...mocks.issues.keys()].filter((k) => !mocks.issues.get(k)!.done).map((k) => record(k))
    ),
    createJiraIssue: vi.fn(async () => {
      const key = `GP-${90 + mocks.created.length}`;
      mocks.created.push(key);
      return { id: key, key };
    }),
    postIssueComment: vi.fn(async () => undefined),
    postIssueCommentAsApp: vi.fn(async () => undefined),
    deleteIssueIfExists: vi.fn(async () => ({ ok: true, status: 204 })),
    issueExists: vi.fn(async () => true),
  };
});

const { createJiraIssue, postIssueComment } = await import('../../src/forge/jiraContext');
const { rebalance } = await import('../../src/domain');
const { onJiraIssueEvent } = await import('../../src/index');

async function call(name: string, payload: unknown = {}, context: unknown = {}) {
  const fn = mocks.resolvers.get(name);
  if (!fn) {
    throw new Error(`Resolver ${name} is not defined`);
  }
  return JSON.parse(JSON.stringify(await fn({ payload, context }))) as Record<string, any>;
}

function stored(): PlantState {
  return JSON.parse(JSON.stringify(mocks.getState())) as PlantState;
}

function addIssue(issue: FakeIssue): void {
  mocks.issues.set(issue.key, issue);
}

/** "[LinePulse] …" lines written with console.error. */
function linePulseErrorLogs(spy: ReturnType<typeof vi.spyOn>): string[] {
  return spy.mock.calls.map((args: unknown[]) => String(args[0])).filter((line: string) => line.startsWith('[LinePulse]'));
}

const SENTINEL_SHOCK: ShockEvent = { type: 'MACHINE_DOWN', machineId: SENTINEL_MACHINE };

describe('a rebalance engine error never locks LinePulse', () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.issues.clear();
    mocks.created.length = 0;
    mocks.failNextSave = null;
    mocks.setState(createInitialPlantState('GP', todayUtcDate()));
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('the dashboard loads without the shock the engine fails on, with a short warning', async () => {
    const state = stored();
    ensureShockBuckets(state);
    state.manualShocksByLine![LINE_A.id] = [{ type: 'ABSENT', operatorId: 'op-09' }, SENTINEL_SHOCK];
    recomputeLineShocks(state, LINE_A.id);
    mocks.setState(state);

    const res = await call('getDashboardState');

    expect(res.activeLineId).toBe(LINE_A.id);
    expect(res.shocks).toEqual([{ type: 'ABSENT', operatorId: 'op-09' }]);
    expect(res.skippedShocks).toEqual([SENTINEL_SHOCK]);
    expect(res.engineWarning).toMatch(/^Warning: /);
    expect(res.engineWarning).toContain(`Machine Down: ${SENTINEL_MACHINE}`);
    expect(res.engineWarning).toContain(ENGINE_MESSAGE.replace(/\.$/, ''));
    expect(res.engineWarning).not.toMatch(/\n\s+at /);
    // The rest of the payload is built from the evaluated shocks, the handover brief included.
    expect(res.rebalancePreview.plan.after.sim.outputPerHour).toBeGreaterThan(0);
    expect(res.handoverBrief.lineId).toBe(LINE_A.id);
    expect(linePulseErrorLogs(errorSpy).some((l) => l.includes(`could not evaluate ${LINE_A.id}`))).toBe(true);
    // The stored state is not changed by the fallback.
    expect(stored().shocksByLine[LINE_A.id]).toContainEqual(SENTINEL_SHOCK);
  });

  it('a normal dashboard load has no warning and no skipped shocks', async () => {
    const res = await call('getDashboardState');

    expect(res.engineWarning).toBeUndefined();
    expect(res.skippedShocks).toEqual([]);
  });

  it('the issue panel of an issue the engine fails on still loads, with the warning', async () => {
    addIssue({ key: 'GP-11', summary: `[BREAKDOWN] ${SENTINEL_MACHINE} Down (${LINE_A.id})`, labels: ['linepulse-breakdown'] });

    const res = await call('getIssuePanelContext', { issueKey: 'GP-11' });

    expect(res.issueContext.issueKey).toBe('GP-11');
    expect(res.issueContext.isDisruption).toBe(true);
    expect(res.skippedShocks).toEqual([SENTINEL_SHOCK]);
    expect(res.engineWarning).toContain(`Machine Down: ${SENTINEL_MACHINE}`);
  });

  it("the issue panel's warning says to edit or close the issue when the left-out shock is the issue's own", async () => {
    addIssue({ key: 'GP-11', summary: `[BREAKDOWN] ${SENTINEL_MACHINE} Down (${LINE_A.id})`, labels: ['linepulse-breakdown'] });

    const res = await call('getIssuePanelContext', { issueKey: 'GP-11' });

    expect(res.engineWarning).toMatch(/so the figures leave it out\. Edit or close GP-11 to remove it\.$/);
    expect(res.engineWarning).not.toContain('Reset');
  });

  it("the issue panel's warning keeps the dashboard / Reset advice for a left-out shock the line stores", async () => {
    const state = stored();
    ensureShockBuckets(state);
    state.manualShocksByLine![LINE_A.id] = [SENTINEL_SHOCK];
    recomputeLineShocks(state, LINE_A.id);
    mocks.setState(state);
    addIssue({ key: 'GP-12', summary: `[ABSENT] op-09 (${LINE_A.id})`, labels: ['linepulse-absent'] });

    const res = await call('getIssuePanelContext', { issueKey: 'GP-12' });

    expect(res.skippedShocks).toEqual([SENTINEL_SHOCK]);
    expect(res.engineWarning).toMatch(/Clear it on the LinePulse dashboard or click Reset\.$/);
    expect(res.engineWarning).not.toContain('GP-12');
  });

  it("the issue panel names the issue for a left-out shock LinePulse tracks for that open issue", async () => {
    // After Sync or a trigger the issue's own shock is also stored: clearing it on the dashboard or Reset
    // would not help, as the panel adds the issue's shocks back.
    const state = stored();
    ensureShockBuckets(state);
    state.issueShocksByLine![LINE_A.id] = { 'GP-11': [SENTINEL_SHOCK] };
    recomputeLineShocks(state, LINE_A.id);
    mocks.setState(state);
    addIssue({ key: 'GP-11', summary: `[BREAKDOWN] ${SENTINEL_MACHINE} Down (${LINE_A.id})`, labels: ['linepulse-breakdown'] });

    const res = await call('getIssuePanelContext', { issueKey: 'GP-11' });

    expect(res.skippedShocks).toEqual([SENTINEL_SHOCK]);
    expect(res.engineWarning).toMatch(/so the figures leave it out\. Edit or close GP-11 to remove it\.$/);
    expect(res.engineWarning).not.toContain('Reset');
  });

  it('the issue panel names the issue and the dashboard for a left-out shock both of them hold', async () => {
    const state = stored();
    ensureShockBuckets(state);
    state.manualShocksByLine![LINE_A.id] = [SENTINEL_SHOCK];
    state.issueShocksByLine![LINE_A.id] = { 'GP-11': [SENTINEL_SHOCK] };
    recomputeLineShocks(state, LINE_A.id);
    mocks.setState(state);
    addIssue({ key: 'GP-11', summary: `[BREAKDOWN] ${SENTINEL_MACHINE} Down (${LINE_A.id})`, labels: ['linepulse-breakdown'] });

    const res = await call('getIssuePanelContext', { issueKey: 'GP-11' });

    expect(res.engineWarning).toMatch(
      /so the figures leave it out\. Edit or close GP-11, and clear it on the LinePulse dashboard or click Reset\.$/
    );
  });

  it('a refused floor call offers Reset only when the line has stored shocks', async () => {
    const callOnSentinel = () =>
      call('dispatchFloorCall', { projectKey: 'GP', lineId: LINE_A.id, callType: 'MECHANIC', machineId: SENTINEL_MACHINE }).catch(
        (e: unknown) => e as Error
      );

    // A line without shocks: the call's own shock is the one the engine cannot take.
    const clean = await callOnSentinel();
    expect(clean.message).toMatch(/No Jira issue was created\.$/);
    expect(clean.message).not.toContain('Reset');

    const state = stored();
    ensureShockBuckets(state);
    state.manualShocksByLine![LINE_A.id] = [{ type: 'ABSENT', operatorId: 'op-09' }];
    recomputeLineShocks(state, LINE_A.id);
    mocks.setState(state);
    const withShocks = await callOnSentinel();
    expect(withShocks.message).toMatch(/No Jira issue was created\. Clear a shock on this line or click Reset, then try again\.$/);
    expect(createJiraIssue).not.toHaveBeenCalled();
  });

  it('Sync skips an issue the engine fails on with a logged warning and still processes the others', async () => {
    addIssue({ key: 'GP-11', summary: `[BREAKDOWN] ${SENTINEL_MACHINE} Down (${LINE_A.id})`, labels: ['linepulse-breakdown'] });
    addIssue({ key: 'GP-12', summary: `[ABSENT] op-09 (${LINE_A.id})`, labels: ['linepulse-absent'] });

    const res = await call('syncJiraIssues', { projectKey: 'GP' });

    expect(res.actionNotice).toContain('Synced 2 open GP issue(s)');
    expect(res.actionNotice).toContain(`Warning: could not process GP-11 (${ENGINE_MESSAGE.replace(/\.$/, '')})`);
    const byIssue = stored().issueShocksByLine![LINE_A.id]!;
    expect(byIssue['GP-11']).toBeUndefined();
    expect(byIssue['GP-12']).toEqual([{ type: 'ABSENT', operatorId: 'op-09' }]);
    expect(linePulseErrorLogs(errorSpy).some((l) => l.startsWith('[LinePulse] Sync could not process GP-11'))).toBe(true);
  });

  /** GP-13 holds op-09 on Line A; the line also has the sentinel breakdown, so its recovery fails. */
  function stateWithDoneIssueTheEngineFailsOn(): void {
    const state = stored();
    ensureShockBuckets(state);
    state.issueShocksByLine![LINE_A.id]!['GP-13'] = [{ type: 'ABSENT', operatorId: 'op-09' }];
    state.manualShocksByLine![LINE_A.id] = [SENTINEL_SHOCK];
    recomputeLineShocks(state, LINE_A.id);
    mocks.setState(state);
    addIssue({ key: 'GP-13', summary: `[ABSENT] op-09 (${LINE_A.id})`, labels: ['linepulse-absent'], done: true });
  }

  it('Sync keeps the station hold of a Done issue whose recovery the engine fails on, with a warning', async () => {
    stateWithDoneIssueTheEngineFailsOn();

    const res = await call('syncJiraIssues', { projectKey: 'GP' });

    expect(res.actionNotice).toContain('0 recovered issue(s) cleared');
    expect(res.actionNotice).toContain(
      `Warning: could not process GP-13 (${ENGINE_MESSAGE.replace(/\.$/, '')}); its station hold stays until a later Sync clears it`
    );
    expect(stored().issueShocksByLine![LINE_A.id]!['GP-13']).toEqual([{ type: 'ABSENT', operatorId: 'op-09' }]);
    // The dashboard part of the answer still loads, without the shock the engine fails on.
    expect(res.skippedShocks).toEqual([SENTINEL_SHOCK]);
  });

  it('the Done trigger whose recovery the engine fails on says the station hold was not cleared', async () => {
    stateWithDoneIssueTheEngineFailsOn();

    await expect(
      onJiraIssueEvent({ issue: { key: 'GP-13', fields: { summary: mocks.issues.get('GP-13')!.summary } } })
    ).resolves.toBeUndefined();

    const event = stored().recentEvents[0]!;
    expect(event.issueKey).toBe('GP-13');
    expect(event.summary).toContain('[Not processed]');
    expect(event.summary).toContain('its station hold was not cleared');
    expect(stored().issueShocksByLine![LINE_A.id]!['GP-13']).toBeDefined();
  });

  it('the Jira trigger logs the engine error and adds a warning to the trigger log instead of throwing', async () => {
    addIssue({ key: 'GP-11', summary: `[BREAKDOWN] ${SENTINEL_MACHINE} Down (${LINE_A.id})`, labels: ['linepulse-breakdown'] });

    await expect(
      onJiraIssueEvent({ issue: { key: 'GP-11', fields: { summary: mocks.issues.get('GP-11')!.summary } } })
    ).resolves.toBeUndefined();

    const event = stored().recentEvents[0]!;
    expect(event.issueKey).toBe('GP-11');
    expect(event.summary).toContain('[Not processed]');
    expect(event.summary).toContain(`Warning: LinePulse could not process this issue (${ENGINE_MESSAGE.replace(/\.$/, '')})`);
    expect(event.commentedIssueKeys).toEqual([]);
    expect(stored().issueShocksByLine![LINE_A.id]!['GP-11']).toBeUndefined();
    expect(linePulseErrorLogs(errorSpy).some((l) => l.startsWith('[LinePulse] trigger for GP-11 could not be processed'))).toBe(true);
  });

  it('a floor call the engine cannot take is refused with a short message and no Jira issue', async () => {
    const err = await call('dispatchFloorCall', {
      projectKey: 'GP',
      lineId: LINE_A.id,
      callType: 'MECHANIC',
      machineId: SENTINEL_MACHINE,
    }).catch((e: unknown) => e as Error);

    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/^This floor call was not dispatched: LinePulse could not rebalance /);
    expect((err as Error).message).toContain(ENGINE_MESSAGE.replace(/\.$/, ''));
    expect((err as Error).message).toContain('No Jira issue was created.');
    expect((err as Error).message).not.toContain('\n');
    expect(createJiraIssue).not.toHaveBeenCalled();
  });

  it('a floor call whose processing fails after its issue was created returns a warning, not an error', async () => {
    mocks.failNextSave = new Error('KVS unavailable');

    const res = await call('dispatchFloorCall', {
      projectKey: 'GP',
      lineId: LINE_A.id,
      callType: 'MECHANIC',
      machineId: 'M-OL-02',
    });

    expect(mocks.created).toEqual(['GP-90']);
    expect(res.actionNotice).toContain('Dispatched GP-90');
    expect(res.actionNotice).toContain('Warning: LinePulse could not process GP-90 (KVS unavailable)');
  });

  /** Line A holds op-09 for the open issue GP-12 (tracked) and the sentinel breakdown as a manual chip. */
  function stateWithTrackedIssueAndSentinelChip(): void {
    const state = stored();
    ensureShockBuckets(state);
    state.issueShocksByLine![LINE_A.id]!['GP-12'] = [{ type: 'ABSENT', operatorId: 'op-09' }];
    state.manualShocksByLine![LINE_A.id] = [SENTINEL_SHOCK];
    recomputeLineShocks(state, LINE_A.id);
    mocks.setState(state);
    addIssue({ key: 'GP-12', summary: `[ABSENT] op-09 (${LINE_A.id})`, labels: ['linepulse-absent'] });
  }

  it('Sync says a tracked issue it could not process keeps its last saved shocks', async () => {
    stateWithTrackedIssueAndSentinelChip();

    const res = await call('syncJiraIssues', { projectKey: 'GP' });

    expect(res.actionNotice).toContain(
      `Warning: could not process GP-12 (${ENGINE_MESSAGE.replace(/\.$/, '')}); LinePulse keeps its last saved shocks (this update was not saved)`
    );
    expect(res.actionNotice).not.toContain('its shocks were not saved');
    expect(stored().issueShocksByLine![LINE_A.id]!['GP-12']).toEqual([{ type: 'ABSENT', operatorId: 'op-09' }]);
  });

  it('the trigger log says a tracked issue it could not process keeps its last saved shocks', async () => {
    stateWithTrackedIssueAndSentinelChip();

    await onJiraIssueEvent({ issue: { key: 'GP-12', fields: { summary: mocks.issues.get('GP-12')!.summary } } });

    const event = stored().recentEvents[0]!;
    expect(event.issueKey).toBe('GP-12');
    expect(event.summary).toContain('LinePulse keeps its last saved shocks (this update was not saved)');
    expect(event.summary).not.toContain('its shocks were not saved');
  });

  it('repeated failing triggers for one issue keep one "[Not processed]" event in the trigger log', async () => {
    const state = stored();
    state.recentEvents = [
      {
        id: 'earlier-alert',
        atIso: new Date(0).toISOString(),
        issueKey: 'GP-5',
        summary: '[ABSENT] op-02 alert',
        lineId: LINE_A.id,
        shocksApplied: [{ type: 'ABSENT', operatorId: 'op-02' }],
        poRiskStatus: 'AT_RISK',
        commentedIssueKeys: ['GP-5'],
      },
    ];
    mocks.setState(state);
    addIssue({ key: 'GP-11', summary: `[BREAKDOWN] ${SENTINEL_MACHINE} Down (${LINE_A.id})`, labels: ['linepulse-breakdown'] });

    for (let i = 0; i < 3; i += 1) {
      await onJiraIssueEvent({ issue: { key: 'GP-11', fields: { summary: mocks.issues.get('GP-11')!.summary } } });
    }

    const events = stored().recentEvents;
    expect(events.filter((e) => e.issueKey === 'GP-11' && e.summary.startsWith('[Not processed]'))).toHaveLength(1);
    expect(events[0]!.issueKey).toBe('GP-11');
    expect(events.map((e) => e.id)).toContain('earlier-alert');
    expect(events).toHaveLength(2);
  });

  it('posting the handover sheet of a line the engine fails on is refused with a short message', async () => {
    const state = stored();
    ensureShockBuckets(state);
    state.manualShocksByLine![LINE_A.id] = [{ type: 'ABSENT', operatorId: 'op-09' }, SENTINEL_SHOCK];
    recomputeLineShocks(state, LINE_A.id);
    mocks.setState(state);

    const err = await call('postHandoverToJira', { issueKey: 'GP-1', lineId: LINE_A.id }).catch((e: unknown) => e as Error);

    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/^The handover sheet was not posted: LinePulse could not rebalance /);
    expect((err as Error).message).toContain(`Machine Down: ${SENTINEL_MACHINE} (${ENGINE_MESSAGE.replace(/\.$/, '')})`);
    expect((err as Error).message).toContain('Clear it on the LinePulse dashboard or click Reset');
    expect((err as Error).message).not.toContain('\n');
    expect(postIssueComment).not.toHaveBeenCalled();
    expect(linePulseErrorLogs(errorSpy).some((l) => l.startsWith(`[LinePulse] handover sheet of ${LINE_A.id} not posted`))).toBe(
      true
    );
  });

  it('a handover failure that is not the engine error keeps its own message', async () => {
    const state = stored();
    ensureShockBuckets(state);
    state.manualShocksByLine![LINE_A.id] = [SENTINEL_SHOCK];
    recomputeLineShocks(state, LINE_A.id);
    state.seeded = null;
    mocks.setState(state);

    await expect(call('postHandoverToJira', { lineId: LINE_A.id })).rejects.toThrow(
      'Seed a Jira demo or select an issue first before posting Shift Handover.'
    );
  });

  it('the issue panel searches for the shocks to leave out once, not again for the handover brief', async () => {
    const state = stored();
    ensureShockBuckets(state);
    const storedShocks: ShockEvent[] = [
      { type: 'ABSENT', operatorId: 'op-02' },
      SENTINEL_SHOCK,
      { type: 'ABSENT', operatorId: 'op-09' },
      { type: 'MACHINE_DOWN', machineId: 'M-OL-02' },
    ];
    state.manualShocksByLine![LINE_A.id] = storedShocks;
    recomputeLineShocks(state, LINE_A.id);
    mocks.setState(state);
    addIssue({ key: 'GP-14', summary: `[ABSENT] op-05 (${LINE_A.id})`, labels: ['linepulse-absent'] });
    vi.mocked(rebalance).mockClear();

    const res = await call('getIssuePanelContext', { issueKey: 'GP-14' });

    const combined = res.issueContext.combinedShocks as ShockEvent[];
    expect(combined).toHaveLength(storedShocks.length + 1);
    expect(res.skippedShocks).toEqual([SENTINEL_SHOCK]);
    expect(res.handoverBrief.lineId).toBe(LINE_A.id);
    // One search over the panel's shocks (all, none, then one at a time) and two tries for the brief
    // (stored shocks, then stored shocks without the one left out); a second search would add 5 more.
    expect(vi.mocked(rebalance).mock.calls.length).toBeLessThanOrEqual(combined.length + 2 + 2);
  });
});
