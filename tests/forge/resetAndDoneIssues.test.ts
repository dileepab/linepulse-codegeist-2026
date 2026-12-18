import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LINE_A, sampleShocksForLine } from '../../src/domain';
import { todayUtcDate } from '../../src/forge/agentActions';
import { createInitialPlantState, ensureShockBuckets, recomputeLineShocks, type PlantState } from '../../src/forge/storage';

// The project compiles against lib ES2022 only (no Node / DOM typings); vitest runs on Node, which has console.
declare const console: { warn(...data: unknown[]): void; error(...data: unknown[]): void };

type ResolverFn = (request: { payload?: unknown; context?: unknown }) => Promise<Record<string, any>>;

const mocks = vi.hoisted(() => {
  let state: unknown;
  return {
    resolvers: new Map<string, ResolverFn>(),
    getState: () => state,
    setState: (next: unknown) => {
      state = next;
    },
    issues: new Map<string, { summary: string; labels: string[]; done: boolean }>(),
    /** HTTP status Jira answers to DELETE, per issue key (default 204). */
    deleteStatus: new Map<string, number>(),
    deleted: [] as string[],
    nextKey: 100,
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
    loadPlantState: vi.fn(async () => JSON.parse(JSON.stringify(mocks.getState()))),
    savePlantState: vi.fn(async (next: unknown) => {
      mocks.setState(JSON.parse(JSON.stringify(next)));
    }),
    resetPlantState: vi.fn(async (projectKey: string | null = null) => {
      const fresh = actual.createInitialPlantState(projectKey);
      mocks.setState(JSON.parse(JSON.stringify(fresh)));
      return fresh;
    }),
  };
});

vi.mock('../../src/forge/jiraContext', async () => {
  const actual = await vi.importActual<typeof import('../../src/forge/jiraContext')>('../../src/forge/jiraContext');
  return {
    ...actual,
    listJiraProjects: vi.fn(async () => [{ id: '10000', key: 'GP', name: 'Garment Plant', projectTypeKey: 'software' }]),
    resolveStandardIssueTypeId: vi.fn(async () => '10002'),
    getJiraIssue: vi.fn(async (key: string) => {
      const issue = mocks.issues.get(key)!;
      return {
        id: key,
        key,
        fields: {
          summary: issue.summary,
          description: '',
          labels: issue.labels,
          status: issue.done
            ? { name: 'Done', statusCategory: { key: 'done' } }
            : { name: 'To Do', statusCategory: { key: 'new' } },
        },
      };
    }),
    createJiraIssue: vi.fn(async () => {
      const key = `GP-${mocks.nextKey++}`;
      return { id: key, key };
    }),
    postIssueComment: vi.fn(async () => undefined),
    issueExists: vi.fn(async () => true),
    // Jira's answer is simulated in the real deleteIssueIfExists contract: 2xx / 404 deleted, else not.
    deleteIssueIfExists: vi.fn(async (key: string) => {
      mocks.deleted.push(key);
      const status = mocks.deleteStatus.get(key) ?? 204;
      return { ok: status < 300 || status === 404, status };
    }),
  };
});

await import('../../src/index');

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

/** A plant state seeded on Line A: Export PO GP-1 and the open disruption GP-2 holding its stations. */
function seededState(): PlantState {
  const state = createInitialPlantState('GP', todayUtcDate());
  ensureShockBuckets(state);
  state.issueShocksByLine![LINE_A.id]!['GP-2'] = sampleShocksForLine(LINE_A);
  recomputeLineShocks(state, LINE_A.id);
  state.seeded = {
    projectKey: 'GP',
    lineId: LINE_A.id,
    poIssueKey: 'GP-1',
    shockIssueKey: 'GP-2',
    seededAtIso: new Date().toISOString(),
  };
  return state;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.issues.clear();
  mocks.deleteStatus.clear();
  mocks.deleted.length = 0;
  mocks.nextKey = 100;
  mocks.setState(seededState());
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('Reset and re-seed name the seeded issues Jira did not delete', () => {
  it('Reset still resets, and warns which issues are still open in Jira', async () => {
    mocks.deleteStatus.set('GP-1', 403);
    mocks.deleteStatus.set('GP-2', 403);

    const res = await call('resetDemoScenario');

    expect(mocks.deleted.sort()).toEqual(['GP-1', 'GP-2']);
    expect(res.seeded).toBeNull();
    expect(res.shocks).toEqual([]);
    expect(stored().seeded).toBeNull();
    expect(res.actionNotice).toBe(
      'Demo data reset · Warning: could not delete GP-1, GP-2 (no permission); close them in Jira so Sync does not track them again.'
    );
  });

  it('names each failure with its reason, and a 404 (already deleted) is no failure', async () => {
    mocks.deleteStatus.set('GP-1', 404);
    mocks.deleteStatus.set('GP-2', 500);

    const res = await call('resetDemoScenario');

    expect(res.actionNotice).toBe(
      'Demo data reset · Warning: could not delete GP-2 (Jira returned 500); close it in Jira so Sync does not track it again.'
    );
  });

  it('a Reset during a Jira outage fails before it deletes or resets anything', async () => {
    const { listJiraProjects } = await import('../../src/forge/jiraContext');
    vi.mocked(listJiraProjects).mockRejectedValueOnce(new Error('Failed to list Jira projects (503): unavailable'));
    const before = stored();

    await expect(call('resetDemoScenario')).rejects.toThrow('Failed to list Jira projects (503)');

    expect(mocks.deleted).toEqual([]);
    expect(stored()).toEqual(before);
    expect(stored().seeded?.poIssueKey).toBe('GP-1');
  });

  it('a Reset whose deletes succeed shows no warning', async () => {
    const res = await call('resetDemoScenario');

    expect(mocks.deleted.sort()).toEqual(['GP-1', 'GP-2']);
    expect(res.actionNotice).toBeUndefined();
  });

  it('a re-seed on another line warns about the old seeded issues it could not delete', async () => {
    mocks.deleteStatus.set('GP-1', 403);
    mocks.deleteStatus.set('GP-2', 403);

    const res = await call('seedDemoScenario', { projectKey: 'GP', lineId: 'line-b' });

    expect(res.seeded.lineId).toBe('line-b');
    expect(res.actionNotice).toBe(
      `Seeded ${res.seeded.poIssueKey} and ${res.seeded.shockIssueKey} · Warning: could not delete GP-1, GP-2 (no permission); close them in Jira so Sync does not track them again.`
    );
  });
});

describe('the issue panel shows "Resolved" only for a Done disruption', () => {
  const panelContext = (key: string) => ({ extension: { type: 'jira:issuePanel', issue: { key } } });

  it('a Done Export PO issue keeps the live line view with Analyze / Apply available', async () => {
    mocks.issues.set('GP-1', {
      summary: `[PO-2041] Export Order — 1,500 Crew-neck Tee (${LINE_A.name})`,
      labels: ['linepulse-po'],
      done: true,
    });

    const res = await call('getIssuePanelContext', { issueKey: 'GP-1' }, panelContext('GP-1'));

    expect(res.issueContext.isPoIssue).toBe(true);
    expect(res.issueContext.isDone).toBe(false);
    // The open disruption GP-2 still holds its stations.
    expect(res.issueContext.combinedShocks).toEqual(sampleShocksForLine(LINE_A));
  });

  it('an unrelated Done issue is not shown as resolved', async () => {
    mocks.issues.set('GP-7', { summary: 'Order new canteen chairs', labels: [], done: true });

    const res = await call('getIssuePanelContext', { issueKey: 'GP-7' }, panelContext('GP-7'));

    expect(res.issueContext.isDisruption).toBe(false);
    expect(res.issueContext.isDone).toBe(false);
  });

  it('a Done disruption is shown as resolved, without its shocks', async () => {
    mocks.issues.set('GP-2', {
      summary: `[BREAKDOWN] M-OL-02 Down + [ABSENT] op-09 on ${LINE_A.name} (${LINE_A.id})`,
      labels: ['linepulse-breakdown', 'linepulse-absent'],
      done: true,
    });

    const res = await call('getIssuePanelContext', { issueKey: 'GP-2' }, panelContext('GP-2'));

    expect(res.issueContext.isDone).toBe(true);
    expect(res.issueContext.combinedShocks).toEqual([]);
  });

  it('statusDone flags every Done issue, so the panel can turn Analyze off', async () => {
    mocks.issues.set('GP-1', { summary: `[PO-2041] Export Order (${LINE_A.name})`, labels: ['linepulse-po'], done: true });
    mocks.issues.set('GP-7', { summary: 'Order new canteen chairs', labels: [], done: true });
    mocks.issues.set('GP-8', { summary: 'Order new canteen chairs', labels: [], done: false });

    const po = await call('getIssuePanelContext', { issueKey: 'GP-1' }, panelContext('GP-1'));
    const other = await call('getIssuePanelContext', { issueKey: 'GP-7' }, panelContext('GP-7'));
    const open = await call('getIssuePanelContext', { issueKey: 'GP-8' }, panelContext('GP-8'));

    expect([po.issueContext.statusDone, po.issueContext.isDone]).toEqual([true, false]);
    expect([other.issueContext.statusDone, other.issueContext.isDone]).toEqual([true, false]);
    expect([open.issueContext.statusDone, open.issueContext.isDone]).toEqual([false, false]);
  });

  it('Analyze refuses a Done PO or unrelated issue without claiming it held a station', async () => {
    const { postIssueComment } = await import('../../src/forge/jiraContext');
    mocks.issues.set('GP-1', { summary: `[PO-2041] Export Order (${LINE_A.name})`, labels: ['linepulse-po'], done: true });
    mocks.issues.set('GP-7', { summary: 'Order new canteen chairs', labels: [], done: true });
    mocks.issues.set('GP-9', { summary: `[ABSENT] op-05 (${LINE_A.id})`, labels: [], done: true });

    for (const key of ['GP-1', 'GP-7']) {
      const err = (await call('postIssuePlan', { issueKey: key }).catch((e: unknown) => e)) as Error;
      expect(err.message).toBe(`${key} is Done, so no plan was posted. Reopen it to analyze it.`);
    }
    // A Done disruption, or an issue whose shocks LinePulse tracks (GP-2), did hold its stations.
    mocks.issues.set('GP-2', { summary: 'Fixed, thanks', labels: [], done: true });
    for (const key of ['GP-9', 'GP-2']) {
      await expect(call('postIssuePlan', { issueKey: key })).rejects.toThrow(
        new RegExp(`^${key} is Done: LinePulse cleared its station hold when it was resolved`)
      );
    }
    expect(postIssueComment).not.toHaveBeenCalled();
  });

  it('a Done issue whose shocks LinePulse tracks is resolved even when its text no longer parses', async () => {
    mocks.issues.set('GP-2', { summary: 'Fixed, thanks', labels: [], done: true });

    const res = await call('getIssuePanelContext', { issueKey: 'GP-2' }, panelContext('GP-2'));

    expect(res.issueContext.isDisruption).toBe(false);
    expect(res.issueContext.isDone).toBe(true);
  });
});
