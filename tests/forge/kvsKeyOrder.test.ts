import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LINE_A, sampleShocksForLine } from '../../src/domain';
import type { JiraIssueRecord } from '../../src/forge/jiraContext';
import { createInitialPlantState, type PlantState } from '../../src/forge/storage';

// Forge KVS hands a saved object back with its keys sorted (seen on the live site). This store does
// the same, so every save and load below goes through the real storage code and that reordering.
const mocks = vi.hoisted(() => {
  const sortKeys = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(sortKeys)
      : value !== null && typeof value === 'object'
        ? Object.fromEntries(
            Object.entries(value as Record<string, unknown>)
              .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
              .map(([k, v]) => [k, sortKeys(v)])
          )
        : value;
  return {
    sortKeys,
    kvsStore: new Map<string, unknown>(),
    resolvers: new Map<string, (request: { payload?: unknown; context?: unknown }) => Promise<Record<string, any>>>(),
    comments: [] as Array<{ issueKey: string; paragraphs: string[] }>,
    jiraIssues: new Map<string, JiraIssueRecord>(),
    nextIssueNumber: { value: 1 },
  };
});

vi.mock('@forge/kvs', () => ({
  kvs: {
    get: vi.fn(async (key: string) =>
      mocks.kvsStore.has(key) ? mocks.sortKeys(JSON.parse(JSON.stringify(mocks.kvsStore.get(key)))) : undefined
    ),
    set: vi.fn(async (key: string, value: unknown) => {
      mocks.kvsStore.set(key, mocks.sortKeys(JSON.parse(JSON.stringify(value))));
    }),
    delete: vi.fn(async (key: string) => {
      mocks.kvsStore.delete(key);
    }),
  },
}));

vi.mock('@forge/resolver', () => ({
  default: class {
    define(key: string, fn: (request: { payload?: unknown; context?: unknown }) => Promise<Record<string, any>>) {
      mocks.resolvers.set(key, fn);
      return this;
    }
    getDefinitions() {
      return async () => undefined;
    }
  },
}));

vi.mock('../../src/forge/jiraContext', async () => {
  const actual = await vi.importActual<typeof import('../../src/forge/jiraContext')>('../../src/forge/jiraContext');
  const fetchIssue = async (issueKey: string) => {
    const hit = mocks.jiraIssues.get(issueKey);
    if (!hit) {
      throw new actual.JiraHttpError(`Failed to fetch Jira issue ${issueKey} (404): Issue does not exist`, 404);
    }
    return JSON.parse(JSON.stringify(hit)) as JiraIssueRecord;
  };
  const postComment = async (issueKey: string, paragraphs: string[]) => {
    mocks.comments.push({ issueKey, paragraphs });
  };
  return {
    ...actual,
    listJiraProjects: vi.fn(async () => [{ id: '10000', key: 'GP', name: 'Garment Plant', projectTypeKey: 'software' }]),
    resolveStandardIssueTypeId: vi.fn(async () => '10002'),
    getJiraIssue: vi.fn(fetchIssue),
    getJiraIssueAsApp: vi.fn(fetchIssue),
    postIssueComment: vi.fn(postComment),
    postIssueCommentAsApp: vi.fn(postComment),
    issueExists: vi.fn(async (issueKey: string) => mocks.jiraIssues.has(issueKey)),
    deleteIssueIfExists: vi.fn(async (issueKey: string) => ({ ok: true, status: mocks.jiraIssues.delete(issueKey) ? 204 : 404 })),
    createJiraIssue: vi.fn(async (params: { projectKey: string; summary: string; descriptionParagraphs: string[]; labels: string[] }) => {
      const key = `${params.projectKey}-${mocks.nextIssueNumber.value++}`;
      mocks.jiraIssues.set(key, {
        id: key,
        key,
        fields: {
          summary: params.summary,
          description: actual.buildAdfDocument(params.descriptionParagraphs),
          labels: params.labels,
          status: { name: 'To Do', statusCategory: { key: 'new' } },
        },
      });
      return { id: key, key };
    }),
    searchOpenProjectIssues: vi.fn(async () =>
      Array.from(mocks.jiraIssues.values()).filter((i) => i.fields.status?.statusCategory?.key !== 'done')
    ),
  };
});

const { computeAlertHash } = await import('../../src/forge/shockParser');
const { computeIssueShockHash } = await import('../../src/forge/eventTriggers');
const { loadPlantState, poForLine } = await import('../../src/forge/storage');
const { stableStringify } = await import('../../src/forge/stableJson');
const indexModule = await import('../../src/index');

async function call(name: string, payload: unknown = {}) {
  const fn = mocks.resolvers.get(name);
  if (!fn) {
    throw new Error(`Resolver ${name} is not defined`);
  }
  return fn({ payload, context: {} });
}

async function trigger(key: string): Promise<void> {
  await indexModule.onJiraIssueEvent({ issue: { key, fields: mocks.jiraIssues.get(key)!.fields } });
}

const commentsOn = (key: string) => mocks.comments.filter((c) => c.issueKey === key);
const savedState = () => mocks.kvsStore.get('linepulse:plant-state:v1') as PlantState;

// Cooldowns are 2 minutes: a test moves Date.now forward instead of waiting.
let clockOffsetMs = 0;
const realNow = Date.now.bind(Date);
const advanceMinutes = (min: number) => {
  clockOffsetMs += min * 60_000;
};

beforeEach(() => {
  clockOffsetMs = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + clockOffsetMs);
  mocks.kvsStore.clear();
  mocks.comments.length = 0;
  mocks.jiraIssues.clear();
  mocks.nextIssueNumber.value = 1;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('state loaded back from Forge KVS with its keys in another order', () => {
  it('hashes a line and PO the same whatever the order of their keys', () => {
    const state = createInitialPlantState('GP');
    const line = state.lines.find((l) => l.id === LINE_A.id)!;
    const po = poForLine(state, LINE_A.id);
    const shocks = sampleShocksForLine(LINE_A);
    expect(computeAlertHash(mocks.sortKeys(line) as typeof line, mocks.sortKeys(shocks) as typeof shocks, mocks.sortKeys(po) as typeof po)).toBe(
      computeAlertHash(line, shocks, po)
    );
    expect(stableStringify({ b: 1, a: { d: 2, c: [{ f: 3, e: 4 }] } })).toBe('{"a":{"c":[{"e":4,"f":3}],"d":2},"b":1}');
  });

  it('posts the seeded Export PO alert once, not again on the next Sync', async () => {
    await call('getDashboardState');
    await call('seedDemoScenario', { projectKey: 'GP', lineId: LINE_A.id });
    const { poIssueKey, shockIssueKey } = savedState().seeded!;
    // Jira's created-issue trigger runs for both seeded issues, then the supervisor syncs twice.
    await trigger(poIssueKey);
    await trigger(shockIssueKey);
    advanceMinutes(3);
    await call('syncJiraIssues', { projectKey: 'GP' });
    advanceMinutes(3);
    const second = await call('syncJiraIssues', { projectKey: 'GP' });

    expect(commentsOn(poIssueKey)).toHaveLength(1);
    expect(second.actionNotice).toContain('0 new alert(s)');
  });

  it('still counts an issue alert hash stored before key order stopped counting', async () => {
    await call('getDashboardState');
    await call('seedDemoScenario', { projectKey: 'GP', lineId: LINE_A.id });
    const { shockIssueKey } = savedState().seeded!;
    await trigger(shockIssueKey);
    const before = commentsOn(shockIssueKey).length;
    // The hash an earlier version stored: the same shocks, keys in the parser's own order.
    const oldHash = computeIssueShockHash(LINE_A.id, sampleShocksForLine(LINE_A), (v) => JSON.stringify(v));
    expect(oldHash).not.toBe(computeIssueShockHash(LINE_A.id, sampleShocksForLine(LINE_A)));
    savedState().lastAlertHashes[`issue:${shockIssueKey}`] = oldHash;
    advanceMinutes(3);
    await call('syncJiraIssues', { projectKey: 'GP' });

    expect(commentsOn(shockIssueKey)).toHaveLength(before);
    expect(savedState().lastAlertHashes[`issue:${shockIssueKey}`]).toBe(
      computeIssueShockHash(LINE_A.id, sampleShocksForLine(LINE_A))
    );
  });

  it('keeps the stations from before Apply, so clearing the shocks re-seats the line', async () => {
    await call('getDashboardState');
    const nominal = (await loadPlantState()).lines.find((l) => l.id === LINE_A.id)!.assignments;
    await call('runCustomSimulation', { lineId: LINE_A.id, shocks: sampleShocksForLine(LINE_A) });
    await call('applyRebalance', { lineId: LINE_A.id });
    const applied = (await loadPlantState()).lines.find((l) => l.id === LINE_A.id)!.assignments;
    expect(stableStringify(applied)).not.toBe(stableStringify(nominal));

    // A second Apply under the same shocks keeps the first baseline (not the already-moved stations).
    await call('applyRebalance', { lineId: LINE_A.id });
    await call('runCustomSimulation', { lineId: LINE_A.id, shocks: [] });
    const reseated = (await loadPlantState()).lines.find((l) => l.id === LINE_A.id)!.assignments;
    expect(stableStringify(reseated)).toBe(stableStringify(nominal));
  });
});
