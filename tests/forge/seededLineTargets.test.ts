import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LINE_A, LINE_B, sampleShocksForLine } from '../../src/domain';
import type { JiraIssueRecord } from '../../src/forge/jiraContext';
import { createInitialPlantState, type PlantState } from '../../src/forge/storage';

type ResolverFn = (request: { payload?: unknown; context?: unknown }) => Promise<Record<string, any>>;

const mocks = vi.hoisted(() => {
  let state: PlantState | undefined;
  return {
    resolvers: new Map<string, (request: { payload?: unknown; context?: unknown }) => Promise<Record<string, any>>>(),
    getState: () => state,
    setState: (next: PlantState) => {
      state = next;
    },
    comments: [] as Array<{ issueKey: string; paragraphs: string[] }>,
    jiraIssues: new Map<string, JiraIssueRecord>(),
    /** Issue keys whose DELETE Jira refuses (403). */
    failDelete: new Set<string>(),
    nextIssueNumber: { value: 1 },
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
    // As the real save: a state above the Forge KVS value limit is refused.
    savePlantState: vi.fn(async (next: PlantState) => {
      actual.assertPlantStateFits(next);
      mocks.setState(JSON.parse(JSON.stringify({ ...next, recentEvents: next.recentEvents.slice(0, 15) })) as PlantState);
    }),
  };
});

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
    if (!mocks.jiraIssues.has(issueKey)) {
      throw new actual.JiraHttpError(`Failed to post comment on ${issueKey} (404): Issue does not exist`, 404);
    }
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
    deleteIssueIfExists: vi.fn(async (issueKey: string) => {
      if (mocks.failDelete.has(issueKey)) {
        return { ok: false, status: 403 };
      }
      const existed = mocks.jiraIssues.delete(issueKey);
      return { ok: true, status: existed ? 204 : 404 };
    }),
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
const { PLANT_STATE_MAX_BYTES, plantStateSizeBytes, poAlertKey, poForLine } = await import('../../src/forge/storage');
const { createJiraIssue, deleteIssueIfExists } = await import('../../src/forge/jiraContext');
const indexModule = await import('../../src/index');

async function call(name: string, payload: unknown = {}, context: unknown = {}) {
  const fn = mocks.resolvers.get(name);
  if (!fn) {
    throw new Error(`Resolver ${name} is not defined`);
  }
  return fn({ payload, context });
}

/** An issue a user creates in Jira (e.g. from a Machine QR create link). */
function userCreateIssue(summary: string): string {
  const key = `GP-${mocks.nextIssueNumber.value++}`;
  mocks.jiraIssues.set(key, {
    id: key,
    key,
    fields: { summary, description: '', labels: [], status: { name: 'To Do', statusCategory: { key: 'new' } } },
  });
  return key;
}

function markDone(key: string): void {
  mocks.jiraIssues.get(key)!.fields.status = { name: 'Done', statusCategory: { key: 'done' } };
}

async function trigger(key: string): Promise<void> {
  await indexModule.onJiraIssueEvent({ issue: { key, fields: mocks.jiraIssues.get(key)!.fields } });
}

const commentsOn = (key: string) => mocks.comments.filter((c) => c.issueKey === key);
const state = () => mocks.getState()!;

// Cooldowns are 2 minutes: a test moves Date.now forward instead of waiting.
let clockOffsetMs = 0;
const realNow = Date.now.bind(Date);
const advanceMinutes = (min: number) => {
  clockOffsetMs += min * 60_000;
};

beforeEach(() => {
  clockOffsetMs = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + clockOffsetMs);
  mocks.comments.length = 0;
  mocks.jiraIssues.clear();
  mocks.failDelete.clear();
  mocks.nextIssueNumber.value = 1;
  mocks.setState(createInitialPlantState('GP'));
  vi.mocked(createJiraIssue).mockClear();
  vi.mocked(deleteIssueIfExists).mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('re-seeding keeps the alert hashes of open floor issues', () => {
  it('does not post the same alert again on an open floor issue after Seed Jira Demo on another line', async () => {
    await call('seedDemoScenario', { projectKey: 'GP', lineId: LINE_A.id });
    const qr = userCreateIssue('[BREAKDOWN] M-SN-01 Down (line-a)');
    await trigger(qr);
    expect(commentsOn(qr)).toHaveLength(1);
    const qrHash = state().lastAlertHashes[`issue:${qr}`];
    expect(qrHash).toBeDefined();

    advanceMinutes(3);
    await call('seedDemoScenario', { projectKey: 'GP', lineId: LINE_B.id });
    expect(state().lastAlertHashes[`issue:${qr}`]).toBe(qrHash);

    advanceMinutes(3);
    await call('syncJiraIssues', { projectKey: 'GP' });
    advanceMinutes(3);
    await call('syncJiraIssues', { projectKey: 'GP' });
    // Sync tracks the open issue again (its shocks are back on Line A) without a second identical alert.
    expect(state().issueShocksByLine?.[LINE_A.id]?.[qr]).toEqual([{ type: 'MACHINE_DOWN', machineId: 'M-SN-01' }]);
    expect(commentsOn(qr)).toHaveLength(1);
  });

  it('drops the hashes of the seeded issues it deleted and keeps those of seeded issues Jira did not delete', async () => {
    await call('seedDemoScenario', { projectKey: 'GP', lineId: LINE_A.id });
    const first = state().seeded!;
    await call('syncJiraIssues', { projectKey: 'GP' });
    expect(state().lastAlertHashes[`issue:${first.shockIssueKey}`]).toBeDefined();

    // Deleted: its hash goes with it.
    await call('seedDemoScenario', { projectKey: 'GP', lineId: LINE_B.id });
    expect(state().lastAlertHashes[`issue:${first.shockIssueKey}`]).toBeUndefined();

    // Not deleted (no permission): it stays open and keeps its hash, so the next Sync does not re-alert it.
    advanceMinutes(3);
    await call('syncJiraIssues', { projectKey: 'GP' });
    const second = state().seeded!;
    const secondHash = state().lastAlertHashes[`issue:${second.shockIssueKey}`];
    expect(secondHash).toBeDefined();
    mocks.failDelete.add(second.shockIssueKey);
    const res = await call('seedDemoScenario', { projectKey: 'GP', lineId: LINE_A.id });
    expect(res.actionNotice).toContain(`could not delete ${second.shockIssueKey} (no permission)`);
    expect(state().lastAlertHashes[`issue:${second.shockIssueKey}`]).toBe(secondHash);
    const before = commentsOn(second.shockIssueKey).length;
    advanceMinutes(3);
    await call('syncJiraIssues', { projectKey: 'GP' });
    expect(commentsOn(second.shockIssueKey)).toHaveLength(before);
  });

  it('alerts a carried-over floor issue again when it is marked Done before the next Sync and then reopened', async () => {
    await call('seedDemoScenario', { projectKey: 'GP', lineId: LINE_A.id });
    const qr = userCreateIssue('[BREAKDOWN] M-SN-01 Down (line-a)');
    await trigger(qr);
    expect(commentsOn(qr)).toHaveLength(1);

    advanceMinutes(3);
    await call('seedDemoScenario', { projectKey: 'GP', lineId: LINE_B.id });
    // Re-seeded: its hash is carried over, its shocks are tracked again only by the next Sync.
    expect(state().lastAlertHashes[`issue:${qr}`]).toBeDefined();
    expect(state().issueShocksByLine?.[LINE_A.id]?.[qr]).toBeUndefined();

    // Done before any Sync: nothing is tracked to recover, but the carried hash goes as a recovery's would.
    advanceMinutes(3);
    markDone(qr);
    await trigger(qr);
    expect(state().lastAlertHashes[`issue:${qr}`]).toBeUndefined();
    expect(commentsOn(qr)).toHaveLength(1);

    // Reopened: the machine is down again, so the issue is alerted again.
    advanceMinutes(30);
    mocks.jiraIssues.get(qr)!.fields.status = { name: 'To Do', statusCategory: { key: 'new' } };
    await trigger(qr);
    expect(commentsOn(qr)).toHaveLength(2);
    expect(commentsOn(qr).at(-1)!.paragraphs[0]).toContain(`Triggered by ${qr} on ${LINE_A.name}`);
  });
});

describe('the seeded Export PO issue hears only about its own line', () => {
  it('alerts only the floor issue, not the PO issue seeded for another line', async () => {
    await call('seedDemoScenario', { projectKey: 'GP', lineId: LINE_B.id });
    const poKey = state().seeded!.poIssueKey;
    const poCommentsAfterSeed = commentsOn(poKey).length;
    const qr = userCreateIssue('[BREAKDOWN] M-SN-01 Down (line-a)');

    await trigger(qr);
    advanceMinutes(3);
    await call('syncJiraIssues', { projectKey: 'GP' });

    expect(commentsOn(qr)).toHaveLength(1);
    expect(commentsOn(poKey)).toHaveLength(poCommentsAfterSeed);
  });

  it('still alerts the PO issue seeded for the same line', async () => {
    await call('seedDemoScenario', { projectKey: 'GP', lineId: LINE_A.id });
    const poKey = state().seeded!.poIssueKey;
    const before = commentsOn(poKey).length;
    const qr = userCreateIssue('[BREAKDOWN] M-SN-01 Down (line-a)');

    await trigger(qr);

    expect(commentsOn(qr)).toHaveLength(1);
    expect(commentsOn(poKey)).toHaveLength(before + 1);
    expect(commentsOn(poKey).at(-1)!.paragraphs[0]).toContain(`Triggered by ${qr} on ${LINE_A.name}`);
  });

  it('keeps alerting the PO issue about every line for a seed stored before its line was', async () => {
    await call('seedDemoScenario', { projectKey: 'GP', lineId: LINE_B.id });
    const legacy = state();
    delete legacy.seeded!.lineId;
    mocks.setState(legacy);
    const poKey = legacy.seeded!.poIssueKey;
    const before = commentsOn(poKey).length;
    const qr = userCreateIssue('[BREAKDOWN] M-SN-01 Down (line-a)');

    await trigger(qr);

    expect(commentsOn(poKey)).toHaveLength(before + 1);
  });

  it('posts a Done floor issue recovery only on that issue when the PO issue is seeded for another line', async () => {
    await call('seedDemoScenario', { projectKey: 'GP', lineId: LINE_B.id });
    const poKey = state().seeded!.poIssueKey;
    const qr = userCreateIssue('[BREAKDOWN] M-SN-01 Down (line-a)');
    await trigger(qr);
    const poBefore = commentsOn(poKey).length;

    advanceMinutes(3);
    markDone(qr);
    await trigger(qr);

    expect(state().issueShocksByLine?.[LINE_A.id]?.[qr]).toBeUndefined();
    expect(commentsOn(qr).at(-1)!.paragraphs[0]).toContain('[LinePulse Line Recovered]');
    expect(commentsOn(poKey)).toHaveLength(poBefore);
  });

  it('does not post an Apply on another line to the seeded PO issue, and says no issue is linked', async () => {
    await call('seedDemoScenario', { projectKey: 'GP', lineId: LINE_B.id });
    const poKey = state().seeded!.poIssueKey;
    const poBefore = commentsOn(poKey).length;
    await call('selectLine', { lineId: LINE_A.id, withSampleShocks: true });

    const res = await call('applyRebalance', { lineId: LINE_A.id });
    // Started from the PO issue of Line B, it is still not told about Line A.
    advanceMinutes(3);
    await call('applyRebalance', { lineId: LINE_A.id, issueKey: poKey });

    expect(commentsOn(poKey)).toHaveLength(poBefore);
    expect(res.actionNotice).toMatch(/· plan not posted: no linked Jira issue for this line\.$/);
  });

  it('posts an issue plan only on the issue when the PO issue is seeded for another line', async () => {
    await call('seedDemoScenario', { projectKey: 'GP', lineId: LINE_B.id });
    const poKey = state().seeded!.poIssueKey;
    const poBefore = commentsOn(poKey).length;
    const qr = userCreateIssue('[BREAKDOWN] M-SN-01 Down (line-a)');

    const first = await call('postIssuePlan', { issueKey: qr });
    const second = await call('postIssuePlan', { issueKey: qr });

    expect(first.actionNotice).toContain(`-> ${qr}`);
    expect(second.actionNotice).toContain(`-> ${qr}`);
    expect(commentsOn(qr)).toHaveLength(2);
    expect(commentsOn(poKey)).toHaveLength(poBefore);
  });

  it("posts the seeded PO issue's own plan about the line it was seeded for, also when its text names no line", async () => {
    await call('seedDemoScenario', { projectKey: 'GP', lineId: LINE_B.id });
    const poKey = state().seeded!.poIssueKey;
    // Edited in Jira so that neither its summary nor its description names a line.
    mocks.jiraIssues.get(poKey)!.fields.summary = '[PO-2041] Export Order';
    mocks.jiraIssues.get(poKey)!.fields.description = '';
    await call('selectLine', { lineId: LINE_A.id });
    const poBefore = commentsOn(poKey).length;

    await call('postIssuePlan', { issueKey: poKey });

    expect(commentsOn(poKey)).toHaveLength(poBefore + 1);
    expect(commentsOn(poKey).at(-1)!.paragraphs[0]).toContain(`Triggered by ${poKey} on ${LINE_B.name}`);
  });
});

describe('Sync keeps the line the person is looking at', () => {
  it('returns to the line Sync was clicked from after processing issues of other lines', async () => {
    await call('seedDemoScenario', { projectKey: 'GP', lineId: LINE_A.id });
    userCreateIssue('[BREAKDOWN] M-SN-01 Down (line-a)');
    await call('selectLine', { lineId: LINE_B.id });
    userCreateIssue(`[BREAKDOWN] ${LINE_B.machines[0]!.id} Down (${LINE_B.id})`);
    await call('selectLine', { lineId: LINE_A.id });

    const res = await call('syncJiraIssues', { projectKey: 'GP' });

    expect(res.actionNotice).toMatch(/new alert\(s\) posted/);
    expect(state().activeLineId).toBe(LINE_A.id);
    expect(state().po.lineId).toBe(LINE_A.id);
    expect(Object.keys(state().issueShocksByLine?.[LINE_B.id] ?? {})).toHaveLength(1);
  });
});

describe('handover sheet and Rovo linked issues follow the seeded line', () => {
  it("does not post a line's handover on another line's seeded PO issue", async () => {
    await call('seedDemoScenario', { projectKey: 'GP', lineId: LINE_B.id });
    const poKey = state().seeded!.poIssueKey;
    const before = commentsOn(poKey).length;
    await call('selectLine', { lineId: LINE_A.id });

    await expect(call('postHandoverToJira', { lineId: LINE_A.id })).rejects.toThrow(/no seeded Export PO issue/);
    expect(commentsOn(poKey)).toHaveLength(before);

    await call('selectLine', { lineId: LINE_B.id });
    const res = await call('postHandoverToJira', { lineId: LINE_B.id });
    expect(res.actionNotice).toContain(poKey);
    expect(commentsOn(poKey)).toHaveLength(before + 1);
  });

  it("refuses the dashboard's old payload that names another line's seeded PO issue", async () => {
    await call('seedDemoScenario', { projectKey: 'GP', lineId: LINE_B.id });
    const poKey = state().seeded!.poIssueKey;
    const before = commentsOn(poKey).length;
    await call('selectLine', { lineId: LINE_A.id });

    // What the dashboard's Handover tab sent on Line A: the seeded PO issue (of Line B) and Line A.
    await expect(
      call('postHandoverToJira', { issueKey: poKey, lineId: LINE_A.id, currency: 'USD' })
    ).rejects.toThrow(/^This line has no seeded Export PO issue\. Click Seed Jira Demo on this line/);
    expect(commentsOn(poKey)).toHaveLength(before);

    // A seed stored without its line still covers every line.
    const legacy = state();
    delete legacy.seeded!.lineId;
    mocks.setState(legacy);
    const res = await call('postHandoverToJira', { issueKey: poKey, lineId: LINE_A.id, currency: 'USD' });
    expect(res.actionNotice).toContain(poKey);
    expect(commentsOn(poKey)).toHaveLength(before + 1);
  });

  it("keeps the issue panel's handover onto its own issue, the seeded PO issue included", async () => {
    await call('seedDemoScenario', { projectKey: 'GP', lineId: LINE_B.id });
    const poKey = state().seeded!.poIssueKey;
    const before = commentsOn(poKey).length;
    await call('selectLine', { lineId: LINE_A.id });
    const qr = userCreateIssue('[BREAKDOWN] M-SN-01 Down (line-a)');

    // The panel sends its own issue and that issue's line.
    const onFloorIssue = await call('postHandoverToJira', { issueKey: qr, lineId: LINE_A.id, currency: 'USD' });
    const onPoIssue = await call('postHandoverToJira', { issueKey: poKey, lineId: LINE_B.id, currency: 'USD' });

    expect(onFloorIssue.actionNotice).toContain(qr);
    expect(commentsOn(qr).at(-1)!.paragraphs[0]).toContain(LINE_A.name);
    expect(onPoIssue.actionNotice).toContain(poKey);
    expect(commentsOn(poKey)).toHaveLength(before + 1);
    expect(commentsOn(poKey).at(-1)!.paragraphs[0]).toContain(LINE_B.name);
  });

  it('lists the seeded issues in get-po-status only for their own line', async () => {
    const { rovoGetPoStatus } = await import('../../src/forge/agentActions');
    await call('seedDemoScenario', { projectKey: 'GP', lineId: LINE_B.id });
    const poKey = state().seeded!.poIssueKey;
    expect((await rovoGetPoStatus({ lineId: LINE_B.id })).linkedJiraIssues?.poIssueKey).toBe(poKey);
    expect((await rovoGetPoStatus({ lineId: LINE_A.id })).linkedJiraIssues).toBeNull();
  });
});

describe('Apply records the PO alert hash of the committed line', () => {
  it('does not re-alert the PO issue with a zero-gain alert on the Sync after Apply', async () => {
    await call('seedDemoScenario', { projectKey: 'GP', lineId: LINE_A.id });
    const poKey = state().seeded!.poIssueKey;
    advanceMinutes(3);
    await call('syncJiraIssues', { projectKey: 'GP' });
    advanceMinutes(3);
    await call('applyRebalance', {});
    const afterApply = commentsOn(poKey).length;
    expect(commentsOn(poKey).at(-1)!.paragraphs[0]).toContain('[LinePulse Rebalance Applied]');
    const s = state();
    const line = s.lines.find((l) => l.id === LINE_A.id)!;
    expect(s.lastAlertHashes[poAlertKey(poKey, LINE_A.id)]).toBe(
      computeAlertHash(line, s.shocksByLine[LINE_A.id]!, poForLine(s, LINE_A.id))
    );

    advanceMinutes(3);
    await call('syncJiraIssues', { projectKey: 'GP' });
    advanceMinutes(3);
    await call('syncJiraIssues', { projectKey: 'GP' });

    expect(commentsOn(poKey)).toHaveLength(afterApply);
  });
});

describe('near the Forge storage limit', () => {
  /** Pads the stored state so that `roomBytes` stay free below the KVS value limit. */
  function padStoredState(roomBytes: number): void {
    const s = state();
    const pad: Record<string, string> = { ...(s.issueTypeIdByProject ?? {}), PAD: '' };
    s.issueTypeIdByProject = pad;
    pad.PAD = 'x'.repeat(PLANT_STATE_MAX_BYTES - plantStateSizeBytes(s) - roomBytes);
    mocks.setState(s);
  }

  it('refuses Seed Jira Demo before creating, deleting or commenting on any Jira issue', async () => {
    await call('seedDemoScenario', { projectKey: 'GP', lineId: LINE_A.id });
    const seededBefore = state().seeded;
    const commentsBefore = mocks.comments.length;
    vi.mocked(createJiraIssue).mockClear();
    padStoredState(50);

    await expect(call('seedDemoScenario', { projectKey: 'GP', lineId: LINE_B.id })).rejects.toThrow(
      /^Seed Jira Demo was not saved: .*No Jira issue was created or deleted and no comment was posted\.$/
    );

    expect(createJiraIssue).not.toHaveBeenCalled();
    expect(deleteIssueIfExists).not.toHaveBeenCalled();
    expect(mocks.comments).toHaveLength(commentsBefore);
    expect(state().seeded).toEqual(seededBefore);
  });

  it('clears a Done issue that does not fit in full, without its trigger-log event', async () => {
    await call('seedDemoScenario', { projectKey: 'GP', lineId: LINE_A.id });
    const { poIssueKey, shockIssueKey } = state().seeded!;
    expect(state().shocksByLine[LINE_A.id]).toEqual(sampleShocksForLine(LINE_A));
    padStoredState(0);
    const eventsBefore = state().recentEvents.map((e) => e.id);

    advanceMinutes(3);
    markDone(shockIssueKey);
    await trigger(shockIssueKey);

    const s = state();
    expect(s.shocksByLine[LINE_A.id]).toEqual([]);
    expect(s.issueShocksByLine?.[LINE_A.id]?.[shockIssueKey]).toBeUndefined();
    expect(s.recentEvents.map((e) => e.id)).toEqual(eventsBefore);
    expect(plantStateSizeBytes(s)).toBeLessThanOrEqual(PLANT_STATE_MAX_BYTES);
    expect(commentsOn(shockIssueKey).at(-1)!.paragraphs[0]).toContain('[LinePulse Line Recovered]');
    expect(commentsOn(poIssueKey).at(-1)!.paragraphs[0]).toContain('[LinePulse Line Recovered]');

    // A repeated Done event finds nothing left to clear or post.
    const commentsAfter = mocks.comments.length;
    await trigger(shockIssueKey);
    expect(mocks.comments).toHaveLength(commentsAfter);
  });
});
