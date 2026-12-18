import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GSD_DEMO_SHOCKS_BY_LINE, LINE_A, LINE_GSD_BRA, createLineDemoPo } from '../../src/domain';
import type { JiraIssueRecord } from '../../src/forge/jiraContext';
import { createInitialPlantState, recomputeLineShocks, type PlantState } from '../../src/forge/storage';

// The real storage runs (loadPlantState migrations, savePlantState, Reset) on an in-memory Forge KVS;
// Jira and the resolver are mocked.
type ResolverFn = (request: { payload?: unknown; context?: unknown }) => Promise<Record<string, any>>;

const mocks = vi.hoisted(() => ({
  kvs: new Map<string, unknown>(),
  resolvers: new Map<string, (request: { payload?: unknown; context?: unknown }) => Promise<Record<string, any>>>(),
  comments: [] as Array<{ issueKey: string; paragraphs: string[] }>,
  warnings: [] as string[],
  jiraIssues: new Map<string, JiraIssueRecord>(),
  nextIssueNumber: { value: 1 },
}));

vi.mock('@forge/kvs', () => ({
  kvs: {
    get: vi.fn(async (key: string) => mocks.kvs.get(key)),
    set: vi.fn(async (key: string, val: unknown) => {
      mocks.kvs.set(key, JSON.parse(JSON.stringify(val)));
    }),
  },
}));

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
    logWarning: vi.fn((message: string) => {
      mocks.warnings.push(message);
    }),
    listJiraProjects: vi.fn(async () => [{ id: '10000', key: 'GP', name: 'Garment Plant', projectTypeKey: 'software' }]),
    resolveStandardIssueTypeId: vi.fn(async () => '10002'),
    getJiraIssue: vi.fn(fetchIssue),
    getJiraIssueAsApp: vi.fn(fetchIssue),
    postIssueComment: vi.fn(postComment),
    postIssueCommentAsApp: vi.fn(postComment),
    issueExists: vi.fn(async (issueKey: string) => mocks.jiraIssues.has(issueKey)),
    deleteIssueIfExists: vi.fn(async (issueKey: string) => {
      const existed = mocks.jiraIssues.delete(issueKey);
      return { ok: true, status: existed ? 204 : 404 };
    }),
    searchOpenProjectIssues: vi.fn(async () =>
      Array.from(mocks.jiraIssues.values()).filter((i) => i.fields.status?.statusCategory?.key !== 'done')
    ),
  };
});

const indexModule = await import('../../src/index');

const STATE_KEY = 'linepulse:plant-state:v1';
const today = () => new Date().toISOString().slice(0, 10);

async function call(name: string, payload: unknown = {}) {
  const fn = mocks.resolvers.get(name);
  if (!fn) {
    throw new Error(`Resolver ${name} is not defined`);
  }
  return fn({ payload, context: {} });
}

/** An open issue a user creates in Jira (e.g. from a Machine QR create link). */
function userCreateIssue(summary: string, key = `GP-${mocks.nextIssueNumber.value++}`): string {
  mocks.jiraIssues.set(key, {
    id: key,
    key,
    fields: { summary, description: '', labels: [], status: { name: 'To Do', statusCategory: { key: 'new' } } },
  });
  return key;
}

async function trigger(key: string): Promise<void> {
  await indexModule.onJiraIssueEvent({ issue: { key, fields: mocks.jiraIssues.get(key)!.fields } });
}

const stored = () => JSON.parse(JSON.stringify(mocks.kvs.get(STATE_KEY))) as PlantState;
const commentsOn = (key: string) => mocks.comments.filter((c) => c.issueKey === key);
const trackedLines = (state: PlantState, key: string) =>
  Object.entries(state.issueShocksByLine ?? {}).flatMap(([lineId, byIssue]) => (byIssue[key] ? [lineId] : []));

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

const skippedWarning = (key: string, lineId: string) =>
  `${key} names line ${lineId}, which LinePulse no longer has; it was skipped`;

beforeEach(() => {
  mocks.kvs.clear();
  mocks.comments.length = 0;
  mocks.warnings.length = 0;
  mocks.jiraIssues.clear();
  mocks.nextIssueNumber.value = 1;
});

describe('an open issue of a line the plant no longer has', () => {
  it('is skipped by Sync and by its trigger after Reset, with a warning and no phantom Line A shock or comment', async () => {
    const created = await call('createCustomStyle', POLO_STYLE);
    const customLineId = created.activeLineId as string;
    const machineId = stored().lines.find((l) => l.id === customLineId)!.machines[0]!.id;
    const qr = userCreateIssue(`[BREAKDOWN] ${machineId} Down (${customLineId})`);
    await trigger(qr);
    expect(trackedLines(stored(), qr)).toEqual([customLineId]);
    expect(commentsOn(qr)).toHaveLength(1);

    await call('resetDemoScenario');
    expect(stored().lines.some((l) => l.id === customLineId)).toBe(false);

    const synced = await call('syncJiraIssues', { projectKey: 'GP' });
    expect(synced.actionNotice).toContain(skippedWarning(qr, customLineId));
    expect(trackedLines(stored(), qr)).toEqual([]);
    expect(stored().shocksByLine[LINE_A.id]).toEqual([]);
    expect(stored().recentEvents.filter((e) => e.issueKey === qr)).toEqual([]);

    // An edit of the issue: the trigger writes the warning to the Forge log.
    await trigger(qr);
    expect(mocks.warnings).toContain(`trigger for ${qr}: ${skippedWarning(qr, customLineId)}`);
    expect(trackedLines(stored(), qr)).toEqual([]);
    expect(stored().shocksByLine[LINE_A.id]).toEqual([]);
    expect(commentsOn(qr)).toHaveLength(1);
    expect(mocks.comments).toHaveLength(1);
  });

  it('is skipped too when the removed line id ends in "-" (no style code; "-2" copy of a cut slug)', async () => {
    const cases = [
      { styles: [{ ...POLO_STYLE, styleCode: '' }], lineId: 'line-custom-export-polo-' },
      {
        styles: [
          { ...POLO_STYLE, styleCode: 'SUMMER-POLO-2027' },
          { ...POLO_STYLE, styleCode: 'SUMMER-POLO-2028' },
        ],
        lineId: 'line-custom-summer-polo--2',
      },
    ];
    for (const { styles, lineId } of cases) {
      mocks.kvs.clear();
      mocks.jiraIssues.clear();
      mocks.comments.length = 0;
      mocks.warnings.length = 0;
      let created: Record<string, any> = {};
      for (const style of styles) {
        created = await call('createCustomStyle', style);
      }
      expect(created.activeLineId).toBe(lineId);
      const machineId = stored().lines.find((l) => l.id === lineId)!.machines[0]!.id;
      const qr = userCreateIssue(`[BREAKDOWN] ${machineId} Down (${lineId})`);
      await trigger(qr);
      expect(trackedLines(stored(), qr)).toEqual([lineId]);

      await call('resetDemoScenario');
      const synced = await call('syncJiraIssues', { projectKey: 'GP' });
      expect(synced.actionNotice).toContain(skippedWarning(qr, lineId));
      await trigger(qr);
      expect(mocks.warnings).toContain(`trigger for ${qr}: ${skippedWarning(qr, lineId)}`);
      expect(trackedLines(stored(), qr)).toEqual([]);
      expect(stored().shocksByLine[LINE_A.id]).toEqual([]);
      expect(commentsOn(qr)).toHaveLength(1);
      expect(mocks.comments).toHaveLength(1);
    }
  });

  it('drops a phantom shock an earlier version tracked for it, without a comment (Sync and trigger)', async () => {
    for (const path of ['sync', 'trigger'] as const) {
      mocks.kvs.clear();
      mocks.jiraIssues.clear();
      mocks.comments.length = 0;
      mocks.warnings.length = 0;
      const qr = userCreateIssue('[BREAKDOWN] cus-gsd-polo-01-M-OL-01 Down (line-custom-gsd-polo-01)', 'GP-7');
      const before = createInitialPlantState('GP', today());
      before.issueShocksByLine![LINE_A.id]![qr] = [{ type: 'MACHINE_DOWN', machineId: 'M-OL-01' }];
      recomputeLineShocks(before, LINE_A.id);
      mocks.kvs.set(STATE_KEY, before);

      if (path === 'sync') {
        const synced = await call('syncJiraIssues', { projectKey: 'GP' });
        expect(synced.actionNotice).toContain(skippedWarning(qr, 'line-custom-gsd-polo-01'));
      } else {
        await trigger(qr);
        expect(mocks.warnings).toContain(`trigger for ${qr}: ${skippedWarning(qr, 'line-custom-gsd-polo-01')}`);
      }
      expect(trackedLines(stored(), qr)).toEqual([]);
      expect(stored().shocksByLine[LINE_A.id]).toEqual([]);
      expect(mocks.comments).toEqual([]);
    }
  });
});

describe('a seed stored before seeded.lineId existed', () => {
  it("no longer sends another line's alert to its PO issue once loaded, and still alerts it about its own line", async () => {
    // As the 2c5d360 seeder left a Seed Jira Demo on BRA: no seeded.lineId.
    const legacy = createInitialPlantState('GP', today());
    const braShocks = GSD_DEMO_SHOCKS_BY_LINE[LINE_GSD_BRA.id]!;
    legacy.activeLineId = LINE_GSD_BRA.id;
    legacy.po = createLineDemoPo(LINE_GSD_BRA.id, legacy.po.cutoffDate)!;
    const poKey = userCreateIssue(`[PO-BRA-01] Export Order (${LINE_GSD_BRA.name})`);
    const shockKey = userCreateIssue(`[BREAKDOWN] kti-M-OL-04 Down (${LINE_GSD_BRA.id} · ${LINE_GSD_BRA.name})`);
    legacy.issueShocksByLine![LINE_GSD_BRA.id]![shockKey] = [...braShocks];
    recomputeLineShocks(legacy, LINE_GSD_BRA.id);
    legacy.seeded = {
      projectKey: 'GP',
      poIssueKey: poKey,
      shockIssueKey: shockKey,
      seededAtIso: new Date().toISOString(),
    };
    delete legacy.poByLine;
    mocks.kvs.set(STATE_KEY, legacy);

    const lineAQr = userCreateIssue('[BREAKDOWN] M-SN-01 Down (line-a)');
    await trigger(lineAQr);
    expect(stored().seeded?.lineId).toBe(LINE_GSD_BRA.id);
    expect(commentsOn(lineAQr)).toHaveLength(1);
    expect(commentsOn(poKey)).toHaveLength(0);

    const braQr = userCreateIssue(`[BREAKDOWN] kti-M-SN-01 Down (${LINE_GSD_BRA.id})`);
    await trigger(braQr);
    expect(commentsOn(braQr)).toHaveLength(1);
    expect(commentsOn(poKey)).toHaveLength(1);
    expect(commentsOn(poKey)[0]!.paragraphs[0]).toContain(`Triggered by ${braQr} on ${LINE_GSD_BRA.name}`);
  });
});
