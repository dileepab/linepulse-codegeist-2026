import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LINE_A, buildCustomGsdLine, createLineDemoPo, sampleShocksForLine, type ShockEvent } from '../../src/domain';
import { todayUtcDate } from '../../src/forge/agentActions';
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
    /** Issue key -> HTTP status its comment POST fails with. */
    failComments: new Map<string, number>(),
    jiraIssues: new Map<string, JiraIssueRecord>(),
    /** When set, getJiraIssueAsApp fails (trigger fallback to the event payload). */
    failAppFetch: { value: false },
    nextIssueNumber: { value: 12 },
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
  const fetchIssue = async (issueKey: string) => {
    const hit = mocks.jiraIssues.get(issueKey);
    if (!hit) {
      throw new actual.JiraHttpError(`Failed to fetch Jira issue ${issueKey} (404): Issue does not exist`, 404);
    }
    return JSON.parse(JSON.stringify(hit)) as JiraIssueRecord;
  };
  const postComment = async (issueKey: string, paragraphs: string[]) => {
    const failStatus = mocks.failComments.get(issueKey);
    if (failStatus) {
      throw new actual.JiraHttpError(`Failed to post comment on ${issueKey} (${failStatus}): nope`, failStatus);
    }
    mocks.comments.push({ issueKey, paragraphs });
  };
  return {
    ...actual,
    listJiraProjects: vi.fn(async () => [{ id: '10000', key: 'GP', name: 'Garment Plant', projectTypeKey: 'software' }]),
    resolveStandardIssueTypeId: vi.fn(async () => '10002'),
    getJiraIssue: vi.fn(fetchIssue),
    getJiraIssueAsApp: vi.fn(async (issueKey: string) => {
      if (mocks.failAppFetch.value) {
        throw new Error('Failed to fetch Jira issue (500): boom');
      }
      return fetchIssue(issueKey);
    }),
    postIssueComment: vi.fn(postComment),
    postIssueCommentAsApp: vi.fn(postComment),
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

const { commitLineRebalance, evaluateScenario, rovoPostIssuePlan } = await import('../../src/forge/agentActions');
const { computeIssueShockHash, handleJiraIssueTrigger, processDisruptionIssue } = await import(
  '../../src/forge/eventTriggers'
);
const {
  PLANT_STATE_MAX_BYTES,
  getBaselineAssignments,
  hasBaselineAssignments,
  plantStateSizeBytes,
  recomputeLineShocks,
  restoreBaselineAssignments,
} = await import('../../src/forge/storage');
const { createJiraIssue, postIssueComment } = await import('../../src/forge/jiraContext');
await import('../../src/index');

async function call(name: string, payload: unknown = {}, context: unknown = {}) {
  const fn = mocks.resolvers.get(name);
  if (!fn) {
    throw new Error(`Resolver ${name} is not defined`);
  }
  return fn({ payload, context });
}

const BRA = 'line-gsd-bra';
const presetAssignments = (lineId: string) =>
  createInitialPlantState('GP').lines.find((l) => l.id === lineId)!.assignments;

function setIssue(key: string, summary: string, opts: { description?: string; labels?: string[]; done?: boolean } = {}) {
  mocks.jiraIssues.set(key, {
    id: key,
    key,
    fields: {
      summary,
      description: opts.description ?? '',
      labels: opts.labels ?? [],
      status: opts.done
        ? { name: 'Done', statusCategory: { key: 'done' } }
        : { name: 'To Do', statusCategory: { key: 'new' } },
    },
  });
}

const commentKeys = () => mocks.comments.map((c) => c.issueKey);

describe('issue flows: best-effort comments, baseline restore, Done issues, dedupe', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.comments.length = 0;
    mocks.failComments.clear();
    mocks.jiraIssues.clear();
    mocks.failAppFetch.value = false;
    mocks.nextIssueNumber.value = 12;
    const initial = createInitialPlantState('GP', todayUtcDate());
    initial.seeded = { projectKey: 'GP', poIssueKey: 'GP-1', shockIssueKey: 'GP-2', seededAtIso: '2026-12-17T00:00:00Z' };
    mocks.setState(initial);
    setIssue('GP-1', '[PO-2041] Export Order — 2,400 Polo (Line A, Cutoff 2026-12-22)', { labels: ['linepulse-po'] });
  });

  describe('T1 comment failures do not abort state saves', () => {
    it('Apply Rebalance saves the line and warns when the seeded PO issue was deleted', async () => {
      mocks.jiraIssues.delete('GP-1');
      mocks.failComments.set('GP-1', 404);
      await call('selectLine', { lineId: BRA, withSampleShocks: true });

      const res = await call('applyRebalance', {});

      expect(res.actionNotice).toContain('plan not posted to Jira');
      expect(res.actionNotice).toContain('Warning: could not comment on GP-1 (issue deleted or not visible)');
      const savedLine = mocks.getState()!.lines.find((l) => l.id === BRA)!;
      expect(savedLine.assignments).not.toEqual(presetAssignments(BRA));
    });

    it('Floor Call dispatch keeps the created issue shocks when the PO comment 404s', async () => {
      mocks.failComments.set('GP-1', 404);

      const res = await call('dispatchFloorCall', { callType: 'MECHANIC', lineId: LINE_A.id, machineId: 'M-OL-02' });

      expect(res.actionNotice).toMatch(/^Dispatched GP-12 .*Warning: could not comment on GP-1 \(issue deleted or not visible\)\.$/);
      expect(mocks.getState()!.issueShocksByLine![LINE_A.id]!['GP-12']).toEqual([
        { type: 'MACHINE_DOWN', machineId: 'M-OL-02' },
      ]);
      expect(commentKeys()).toEqual(['GP-12']);
    });

    it('a Done trigger clears the shocks even when the issue itself cannot be commented on (403)', async () => {
      setIssue('GP-2', '[BREAKDOWN] Overlock M-OL-02 Down + [ABSENT] Op-09 (Line A)');
      await handleJiraIssueTrigger({ issue: { key: 'GP-2' } });
      expect(mocks.getState()!.shocksByLine[LINE_A.id]).toHaveLength(2);
      mocks.comments.length = 0;

      setIssue('GP-2', '[BREAKDOWN] Overlock M-OL-02 Down + [ABSENT] Op-09 (Line A)', { done: true });
      mocks.failComments.set('GP-2', 403);
      await expect(handleJiraIssueTrigger({ issue: { key: 'GP-2' } })).resolves.toBeUndefined();

      expect(mocks.getState()!.shocksByLine[LINE_A.id]).toEqual([]);
      expect(commentKeys()).toEqual(['GP-1']);
      expect(mocks.getState()!.recentEvents[0]!.commentedIssueKeys).toEqual(['GP-1']);
    });

    it('Sync drops the shocks of a deleted tracked issue once, without recovery comments', async () => {
      await call('dispatchFloorCall', { callType: 'MECHANIC', lineId: LINE_A.id, machineId: 'M-OL-02' });
      mocks.jiraIssues.delete('GP-12');
      mocks.failComments.set('GP-12', 404);
      mocks.comments.length = 0;

      const first = await call('syncJiraIssues', { projectKey: 'GP' });

      expect(first.actionNotice).toContain('1 deleted issue(s) dropped');
      expect(commentKeys()).toEqual([]);
      const state = mocks.getState()!;
      expect(state.issueShocksByLine![LINE_A.id]!['GP-12']).toBeUndefined();
      expect(state.shocksByLine[LINE_A.id]).toEqual([]);
      expect(state.recentEvents[0]!.summary).toContain('[Removed] GP-12');

      const second = await call('syncJiraIssues', { projectKey: 'GP' });
      expect(second.actionNotice).not.toContain('deleted issue(s) dropped');
      expect(commentKeys()).toEqual([]);
    });

    it('Sync counts only alerts that reached Jira and does not log one whose every post failed', async () => {
      mocks.failComments.set('GP-1', 404);
      await call('dispatchFloorCall', { callType: 'MECHANIC', lineId: LINE_A.id, machineId: 'M-OL-02' });
      expect(mocks.getState()!.recentEvents).toHaveLength(1);
      mocks.comments.length = 0;

      for (let i = 0; i < 2; i += 1) {
        const res = await call('syncJiraIssues', { projectKey: 'GP' });
        expect(res.actionNotice).toContain('· 0 new alert(s) posted ·');
        expect(res.actionNotice).toContain('Warning: could not comment on GP-1 (issue deleted or not visible)');
      }

      expect(commentKeys()).toEqual([]);
      const events = mocks.getState()!.recentEvents;
      expect(events).toHaveLength(1);
      expect(events[0]!.commentedIssueKeys).toEqual(['GP-12']);
    });

    it('an explicit Analyze still answers on the issue when the PO re-alert fails and no event is logged', async () => {
      await call('dispatchFloorCall', { callType: 'MECHANIC', lineId: LINE_A.id, machineId: 'M-OL-02' });
      await call('runCustomSimulation', {
        lineId: LINE_A.id,
        shocks: [
          { type: 'MACHINE_DOWN', machineId: 'M-OL-02' },
          { type: 'ABSENT', operatorId: 'op-09' },
        ],
      });
      mocks.failComments.set('GP-1', 404);
      mocks.comments.length = 0;

      const res = await rovoPostIssuePlan({ issueKey: 'GP-12' });

      expect(res.posted).toBe(true);
      expect(res.commentedIssueKeys).toEqual(['GP-12']);
      expect(commentKeys()).toEqual(['GP-12']);
      expect(res.commentWarnings).toEqual(['could not comment on GP-1 (issue deleted or not visible)']);
    });
  });

  describe('T2 clearing all shocks after Apply restores the nominal stations', () => {
    it('GSD-BRA: sample disruption -> Apply -> Clear Shocks gives 121.5 pcs/h and 0 moves', async () => {
      await call('selectLine', { lineId: BRA, withSampleShocks: true });
      const applied = await call('applyRebalance', {});
      expect(applied.baseline.sim.outputPerHour).toBeCloseTo(103.3, 1);
      expect(getBaselineAssignments(mocks.getState()!.lines.find((l) => l.id === BRA)!)).toEqual(presetAssignments(BRA));

      const cleared = await call('runCustomSimulation', { lineId: BRA, shocks: [] });

      expect(cleared.baseline.sim.outputPerHour).toBeCloseTo(121.5, 1);
      expect(cleared.rebalancePreview.plan.moves).toHaveLength(0);
      const line = mocks.getState()!.lines.find((l) => l.id === BRA)!;
      expect(line.assignments).toEqual(presetAssignments(BRA));
      expect(hasBaselineAssignments(line)).toBe(false);
    });

    it('keeps the first baseline across a second Apply and restores it on Done recovery', async () => {
      const state = mocks.getState()!;
      const [down, absent1, absent2] = sampleShocksForLine(state.lines.find((l) => l.id === BRA)!) as ShockEvent[];
      state.issueShocksByLine![BRA]!['GP-20'] = [down!, absent1!];
      state.manualShocksByLine![BRA] = [absent2!];
      recomputeLineShocks(state, BRA);
      await commitLineRebalance(state, { lineId: BRA });
      state.manualShocksByLine![BRA] = [];
      recomputeLineShocks(state, BRA);
      await commitLineRebalance(state, { lineId: BRA });
      expect(getBaselineAssignments(state.lines.find((l) => l.id === BRA)!)).toEqual(presetAssignments(BRA));
      mocks.comments.length = 0;

      const done = await processDisruptionIssue(state, { key: 'GP-20', summary: 'BRA breakdown', isDone: true }, todayUtcDate());

      const line = done.state.lines.find((l) => l.id === BRA)!;
      expect(line.assignments).toEqual(presetAssignments(BRA));
      expect(hasBaselineAssignments(line)).toBe(false);
      const recovery = mocks.comments.find((c) => c.issueKey === 'GP-1')!.paragraphs.join('\n');
      expect(recovery).toContain('Current Output: 121.5 pcs/h');
      expect(recovery).not.toContain('Recovery Rebalance Available');
    });

    it('does not restore while shocks remain, and drops a baseline that names a removed machine', () => {
      const state = mocks.getState()!;
      const line = state.lines.find((l) => l.id === LINE_A.id)!;
      const nominal = line.assignments.map((a) => ({ ...a }));
      line.baselineAssignments = nominal;
      line.assignments = nominal.slice(1);
      state.manualShocksByLine![LINE_A.id] = [{ type: 'ABSENT', operatorId: 'op-09' }];
      recomputeLineShocks(state, LINE_A.id);
      expect(line.assignments).toHaveLength(nominal.length - 1);

      line.baselineAssignments = [{ ...nominal[0]!, machineId: 'M-GONE' }, ...nominal.slice(1)];
      expect(restoreBaselineAssignments(state, LINE_A.id)).toBe(false);
      expect(line.baselineAssignments).toBeUndefined();
      expect(line.assignments).toHaveLength(nominal.length - 1);
    });
  });

  describe('T3 issue panel knows about Done issues', () => {
    it('flags a Done issue and previews the line without its shocks', async () => {
      setIssue('GP-2', '[BREAKDOWN] Overlock M-OL-02 Down + [ABSENT] Op-09 (Line A)', { done: true });
      const done = await call('getIssuePanelContext', { issueKey: 'GP-2' });
      expect(done.issueContext.isDone).toBe(true);
      expect(done.issueContext.combinedShocks).toEqual([]);
      expect(done.issueContext.moves).toHaveLength(0);

      setIssue('GP-2', '[BREAKDOWN] Overlock M-OL-02 Down + [ABSENT] Op-09 (Line A)');
      const open = await call('getIssuePanelContext', { issueKey: 'GP-2' });
      expect(open.issueContext.isDone).toBe(false);
      expect(open.issueContext.combinedShocks).toHaveLength(2);
    });
  });

  describe('T4 Analyze & Post Plan only for disruptions and the PO issue', () => {
    it('refuses a non-disruption issue and a Done issue without posting anything', async () => {
      setIssue('GP-7', 'Order more cartons for the packing table');
      await expect(call('postIssuePlan', { issueKey: 'GP-7' })).rejects.toThrow(
        /^GP-7 is not a LinePulse floor disruption/
      );
      setIssue('GP-2', '[BREAKDOWN] Overlock M-OL-02 Down (Line A)', { done: true });
      await expect(rovoPostIssuePlan({ issueKey: 'GP-2' })).rejects.toThrow(/^GP-2 is Done/);
      expect(mocks.comments).toEqual([]);
    });

    it('still posts the current plan onto the Export PO issue', async () => {
      const res = await call('postIssuePlan', { issueKey: 'GP-1' });
      expect(res.actionNotice).toBe('Posted deterministic plan for GP-1 -> GP-1');
      expect(commentKeys()).toEqual(['GP-1']);
    });
  });

  describe('T5 the trigger parses the fetched description and labels', () => {
    it('applies shocks found only in the description, and falls back to the payload when the fetch fails', async () => {
      setIssue('GP-3', 'Line A morning report', { description: 'Overlock M-OL-02 breakdown; op-09 absent today.' });
      await handleJiraIssueTrigger({ issue: { key: 'GP-3', fields: { summary: 'Line A morning report' } } });
      expect(mocks.getState()!.issueShocksByLine![LINE_A.id]!['GP-3']).toHaveLength(2);

      mocks.failAppFetch.value = true;
      await handleJiraIssueTrigger({
        issue: { key: 'GP-4', fields: { summary: '[ABSENT] op-08 absent on Line A' } },
      });
      expect(mocks.getState()!.issueShocksByLine![LINE_A.id]!['GP-4']).toEqual([
        { type: 'ABSENT', operatorId: 'op-08' },
      ]);
    });
  });

  describe('T6 per-issue alert dedupe', () => {
    it('Sync does not re-alert an Andon issue when only other line shocks changed', async () => {
      await call('dispatchFloorCall', { callType: 'MECHANIC', lineId: LINE_A.id, machineId: 'M-OL-02' });
      expect(commentKeys()).toEqual(['GP-1', 'GP-12']);
      mocks.comments.length = 0;

      await call('runCustomSimulation', {
        lineId: LINE_A.id,
        shocks: [
          { type: 'MACHINE_DOWN', machineId: 'M-OL-02' },
          { type: 'ABSENT', operatorId: 'op-09' },
        ],
      });
      await call('syncJiraIssues', { projectKey: 'GP' });
      expect(commentKeys()).toEqual(['GP-1']);
      expect(mocks.getState()!.lastAlertHashes['issue:GP-12']).toBe(
        computeIssueShockHash(LINE_A.id, [{ type: 'MACHINE_DOWN', machineId: 'M-OL-02' }])
      );

      // The issue's own shocks change: it is alerted again.
      const issue = mocks.jiraIssues.get('GP-12')!;
      issue.fields.summary = `${issue.fields.summary} + [ABSENT] op-11`;
      mocks.comments.length = 0;
      await call('syncJiraIssues', { projectKey: 'GP' });
      expect(commentKeys()).toContain('GP-12');
    });

    it('treats a line-wide hash stored by the earlier dedupe as already alerted, then adopts the per-issue hash', async () => {
      await call('dispatchFloorCall', { callType: 'MECHANIC', lineId: LINE_A.id, machineId: 'M-OL-02' });
      const stored = mocks.getState()!;
      // Before the per-issue dedupe, issue:KEY held the same line-wide hash as the PO.
      stored.lastAlertHashes['issue:GP-12'] = stored.lastAlertHashes[`GP-1@${LINE_A.id}`]!;
      stored.commentCooldowns = {};
      mocks.comments.length = 0;

      const res = await call('syncJiraIssues', { projectKey: 'GP' });

      expect(commentKeys()).toEqual([]);
      expect(res.actionNotice).toContain('· 0 new alert(s) posted ·');
      expect(mocks.getState()!.lastAlertHashes['issue:GP-12']).toBe(
        computeIssueShockHash(LINE_A.id, [{ type: 'MACHINE_DOWN', machineId: 'M-OL-02' }])
      );

      const issue = mocks.jiraIssues.get('GP-12')!;
      issue.fields.summary = `${issue.fields.summary} + [ABSENT] op-11`;
      await call('syncJiraIssues', { projectKey: 'GP' });
      expect(commentKeys()).toContain('GP-12');
    });

    it('an explicit Analyze still answers on the issue when the trigger pipeline only re-alerted the PO', async () => {
      await call('dispatchFloorCall', { callType: 'MECHANIC', lineId: LINE_A.id, machineId: 'M-OL-02' });
      await call('runCustomSimulation', {
        lineId: LINE_A.id,
        shocks: [
          { type: 'MACHINE_DOWN', machineId: 'M-OL-02' },
          { type: 'ABSENT', operatorId: 'op-09' },
        ],
      });
      mocks.comments.length = 0;

      const res = await rovoPostIssuePlan({ issueKey: 'GP-12' });

      expect(res.commentedIssueKeys).toEqual(['GP-1', 'GP-12']);
      expect(commentKeys()).toEqual(['GP-1', 'GP-12']);
    });
  });

  describe('T7 every line is judged against its own export PO', () => {
    const expectOnlyLineAPo = () => {
      expect(mocks.comments.length).toBeGreaterThan(0);
      for (const c of mocks.comments) {
        const text = c.paragraphs.join('\n');
        expect(text).toContain('PO-2041');
        expect(text).not.toContain('PO-BRA-01');
      }
    };

    it('Sync / trigger on a Line A issue while the dashboard is on BRA alerts and recovers with PO-2041', async () => {
      await call('selectLine', { lineId: BRA });
      expect(mocks.getState()!.po.id).toBe('PO-BRA-01');
      setIssue('GP-5', '[BREAKDOWN] Overlock M-OL-02 Down (Line A)');

      const synced = await call('syncJiraIssues', { projectKey: 'GP' });

      expect(commentKeys()).toEqual(['GP-1', 'GP-5']);
      expectOnlyLineAPo();
      // The dashboard stays on the line Sync was clicked from; Line A keeps its own PO.
      const state = mocks.getState()!;
      expect(state.activeLineId).toBe(BRA);
      expect(state.po).toMatchObject({ id: 'PO-BRA-01', lineId: BRA });
      expect(state.poByLine?.[LINE_A.id]?.id).toBe('PO-2041');
      expect(synced.po.id).toBe('PO-BRA-01');

      // Back on BRA: an explicit Analyze of the (already alerted) Line A issue still quotes PO-2041.
      await call('selectLine', { lineId: BRA });
      mocks.comments.length = 0;
      const analyzed = await rovoPostIssuePlan({ issueKey: 'GP-5' });
      expect(analyzed.commentedIssueKeys).toContain('GP-5');
      expectOnlyLineAPo();

      // Back on BRA again: the Done trigger's recovery comments quote Line A's PO, and BRA stays active.
      await call('selectLine', { lineId: BRA });
      mocks.comments.length = 0;
      setIssue('GP-5', '[BREAKDOWN] Overlock M-OL-02 Down (Line A)', { done: true });
      await handleJiraIssueTrigger({ issue: { key: 'GP-5' } });
      expect(commentKeys()).toEqual(['GP-1', 'GP-5']);
      expectOnlyLineAPo();
      expect(mocks.getState()!.activeLineId).toBe(BRA);
      expect(mocks.getState()!.po.id).toBe('PO-BRA-01');
    });

    it('Apply Rebalance on another line judges and posts it with that line\'s PO', async () => {
      const state = mocks.getState()!;
      state.poByLine = { [BRA]: { ...createLineDemoPo(BRA, state.po.cutoffDate)!, quantity: 50_000 } };
      state.manualShocksByLine![BRA] = sampleShocksForLine(state.lines.find((l) => l.id === BRA)!);
      recomputeLineShocks(state, BRA);

      const committed = await commitLineRebalance(state, { lineId: BRA });

      expect(committed.afterRisk.status).toBe('LATE');
      expect(committed.state.activeLineId).toBe(BRA);
      expect(committed.state.po).toMatchObject({ id: 'PO-BRA-01', quantity: 50_000 });
      expect(committed.state.poByLine?.[LINE_A.id]?.id).toBe('PO-2041');
      const adf = JSON.stringify(vi.mocked(postIssueComment).mock.calls[0]![2]);
      expect(adf).toContain('PO-BRA-01');
      expect(adf).not.toContain('PO-2041');
    });
  });

  describe('T8 issue-panel Apply commits the plan the panel showed', () => {
    const APPLIED = '[LinePulse Rebalance Applied]';

    it('tracks an open floor call the line lost (after Reset) without an alert comment', async () => {
      setIssue('GP-12', '[BREAKDOWN] Overlock M-OL-02 Down + [ABSENT] Op-09 (Line A)', {
        labels: ['linepulse-andon', 'linepulse-breakdown'],
      });
      expect(mocks.getState()!.issueShocksByLine![LINE_A.id]!['GP-12']).toBeUndefined();
      const panel = (await call('getIssuePanelContext', { issueKey: 'GP-12' })).issueContext;
      expect(panel.moves.length).toBeGreaterThan(0);

      const res = await call('applyRebalance', { issueKey: 'GP-12', lineId: panel.lineId });

      expect(res.actionNotice).toMatch(
        new RegExp(`^Applied ${panel.moves.length} move\\(s\\) on .* → ${panel.afterOutputPerHour.toFixed(1)} pcs/h`)
      );
      expect(mocks.getState()!.issueShocksByLine![LINE_A.id]!['GP-12']).toEqual(panel.parsedShocks);
      expect(commentKeys()).toEqual(['GP-1', 'GP-12']);
      for (const c of mocks.comments) {
        expect(c.paragraphs[0]).toContain(APPLIED);
      }
    });

    it('tracks an issue again after its chip was toggled off', async () => {
      setIssue('GP-2', '[BREAKDOWN] Overlock M-OL-02 Down + [ABSENT] Op-09 (Line A)');
      await handleJiraIssueTrigger({ issue: { key: 'GP-2' } });
      await call('runCustomSimulation', { lineId: LINE_A.id, shocks: [] });
      expect(mocks.getState()!.shocksByLine[LINE_A.id]).toEqual([]);
      const panel = (await call('getIssuePanelContext', { issueKey: 'GP-2' })).issueContext;
      mocks.comments.length = 0;

      const res = await call('applyRebalance', { issueKey: 'GP-2', lineId: panel.lineId });

      expect(panel.moves.length).toBeGreaterThan(0);
      expect(res.actionNotice).toMatch(new RegExp(`^Applied ${panel.moves.length} move\\(s\\)`));
      expect(mocks.getState()!.shocksByLine[LINE_A.id]).toHaveLength(2);
      expect(mocks.comments.every((c) => c.paragraphs[0]!.includes(APPLIED))).toBe(true);
    });
  });

  describe('T9 issue panel of a Done issue the trigger has not cleared yet', () => {
    it('previews the line without the issue\'s shocks and does not save', async () => {
      await call('dispatchFloorCall', { callType: 'MECHANIC', lineId: LINE_A.id, machineId: 'M-OL-02' });
      mocks.jiraIssues.get('GP-12')!.fields.status = { name: 'Done', statusCategory: { key: 'done' } };
      const nominal = evaluateScenario(createInitialPlantState('GP', todayUtcDate()), { lineId: LINE_A.id });

      const res = await call('getIssuePanelContext', { issueKey: 'GP-12' });

      expect(res.issueContext.isDone).toBe(true);
      expect(res.issueContext.combinedShocks).toEqual([]);
      expect(res.shocks).toEqual([]);
      expect(res.issueContext.beforeOutputPerHour).toBeCloseTo(nominal.plan.before.sim.outputPerHour, 6);
      expect(res.issueContext.moves).toHaveLength(0);
      expect(mocks.getState()!.issueShocksByLine![LINE_A.id]!['GP-12']).toEqual([
        { type: 'MACHINE_DOWN', machineId: 'M-OL-02' },
      ]);
    });
  });

  describe('T10 the Export PO alert dedupe is kept per line', () => {
    it('a second Sync with open disruptions on two lines posts nothing and counts no new alert', async () => {
      const braDown = sampleShocksForLine(mocks.getState()!.lines.find((l) => l.id === BRA)!).find(
        (s) => s.type === 'MACHINE_DOWN'
      ) as Extract<ShockEvent, { type: 'MACHINE_DOWN' }>;
      setIssue('GP-5', '[BREAKDOWN] Overlock M-OL-02 Down (Line A)');
      setIssue('GP-6', `[BREAKDOWN] ${braDown.machineId} Down (${BRA})`);

      await call('syncJiraIssues', { projectKey: 'GP' });
      expect(commentKeys().filter((k) => k === 'GP-1')).toHaveLength(2);
      const stored = mocks.getState()!;
      expect(Object.keys(stored.lastAlertHashes).filter((k) => k.startsWith('GP-1')).sort()).toEqual([
        `GP-1@${LINE_A.id}`,
        `GP-1@${BRA}`,
      ]);
      stored.commentCooldowns = {}; // more than 2 minutes later
      mocks.comments.length = 0;

      const second = await call('syncJiraIssues', { projectKey: 'GP' });

      expect(commentKeys()).toEqual([]);
      expect(second.actionNotice).toContain('· 0 new alert(s) posted ·');
    });

    it('adopts a matching line-wide hash stored under the bare PO key, and keys recovery per line', async () => {
      await call('dispatchFloorCall', { callType: 'MECHANIC', lineId: LINE_A.id, machineId: 'M-OL-02' });
      const stored = mocks.getState()!;
      const lineHash = stored.lastAlertHashes[`GP-1@${LINE_A.id}`]!;
      // As written by the earlier line-wide dedupe.
      delete stored.lastAlertHashes[`GP-1@${LINE_A.id}`];
      stored.lastAlertHashes['GP-1'] = lineHash;
      stored.commentCooldowns = {};
      mocks.comments.length = 0;

      await call('syncJiraIssues', { projectKey: 'GP' });

      expect(commentKeys()).toEqual([]);
      expect(mocks.getState()!.lastAlertHashes['GP-1']).toBeUndefined();
      expect(mocks.getState()!.lastAlertHashes[`GP-1@${LINE_A.id}`]).toBe(lineHash);

      mocks.jiraIssues.get('GP-12')!.fields.status = { name: 'Done', statusCategory: { key: 'done' } };
      await handleJiraIssueTrigger({ issue: { key: 'GP-12' } });
      expect(commentKeys()).toEqual(['GP-1', 'GP-12']);
      expect(mocks.getState()!.lastAlertHashes['GP-1']).toBeUndefined();
      expect(mocks.getState()!.lastAlertHashes[`GP-1@${LINE_A.id}`]).not.toBe(lineHash);
    });
  });

  describe('T11 trigger failures reach the Forge log and the trigger log', () => {
    const con = (globalThis as unknown as { console: { warn: (...a: unknown[]) => void; error: (...a: unknown[]) => void } })
      .console;
    const logged = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.map((args) => args.map(String).join(' '));
    let warn: ReturnType<typeof vi.spyOn>;
    let error: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
      warn = vi.spyOn(con, 'warn').mockImplementation(() => undefined);
      error = vi.spyOn(con, 'error').mockImplementation(() => undefined);
    });
    afterEach(() => {
      warn.mockRestore();
      error.mockRestore();
    });

    it('logs every comment warning and records the alert whose every post failed, with the warning', async () => {
      setIssue('GP-5', '[BREAKDOWN] Overlock M-OL-02 Down (Line A)');
      mocks.failComments.set('GP-1', 403);
      mocks.failComments.set('GP-5', 403);

      await handleJiraIssueTrigger({ issue: { key: 'GP-5' } });

      const event = mocks.getState()!.recentEvents[0]!;
      expect(event.issueKey).toBe('GP-5');
      expect(event.commentedIssueKeys).toEqual([]);
      expect(event.summary).toBe(
        '[BREAKDOWN] Overlock M-OL-02 Down (Line A) · Warning: could not comment on GP-1 (no permission to comment); could not comment on GP-5 (no permission to comment)'
      );
      expect(logged(warn)).toEqual([
        '[LinePulse] trigger for GP-5: could not comment on GP-1 (no permission to comment)',
        '[LinePulse] trigger for GP-5: could not comment on GP-5 (no permission to comment)',
      ]);
      expect(logged(error)).toEqual([]);
    });

    it('logs a swallowed issue fetch error (error for 5xx, warning for 404) and a 5xx comment failure', async () => {
      mocks.failAppFetch.value = true;
      mocks.failComments.set('GP-1', 503);

      await handleJiraIssueTrigger({ issue: { key: 'GP-4', fields: { summary: '[ABSENT] op-08 absent on Line A' } } });

      expect(logged(error)).toEqual([
        '[LinePulse] trigger could not fetch GP-4 as the app; using the event payload: Failed to fetch Jira issue (500): boom',
        '[LinePulse] could not comment on GP-1: Failed to post comment on GP-1 (503): nope',
      ]);
      expect(logged(warn)).toEqual(['[LinePulse] trigger for GP-4: could not comment on GP-1 (Jira returned 503)']);

      mocks.failAppFetch.value = false;
      warn.mockClear();
      await handleJiraIssueTrigger({ issue: { key: 'GP-9', fields: { summary: '[ABSENT] op-07 absent on Line A' } } });
      expect(logged(warn)[0]).toBe(
        '[LinePulse] trigger could not fetch GP-9 as the app; using the event payload: Failed to fetch Jira issue GP-9 (404): Issue does not exist'
      );
    });
  });

  describe('T12 a legacy per-issue hash counts as alerted only for unchanged shocks', () => {
    it('re-alerts an issue whose own shocks changed since the legacy hash was stored', async () => {
      await call('dispatchFloorCall', { callType: 'MECHANIC', lineId: LINE_A.id, machineId: 'M-OL-02' });
      const stored = mocks.getState()!;
      stored.lastAlertHashes['issue:GP-12'] = '9f3a2c11'; // line-wide hash written by the earlier dedupe
      stored.commentCooldowns = {};
      const issue = mocks.jiraIssues.get('GP-12')!;
      issue.fields.summary = `${issue.fields.summary} + [ABSENT] op-11`;
      mocks.comments.length = 0;

      await call('syncJiraIssues', { projectKey: 'GP' });

      expect(commentKeys()).toContain('GP-12');
      expect(mocks.getState()!.lastAlertHashes['issue:GP-12']).toBe(
        computeIssueShockHash(LINE_A.id, mocks.getState()!.issueShocksByLine![LINE_A.id]!['GP-12']!)
      );
    });
  });

  describe('T13 the pre-rebalance baseline is stored compactly and the state size is checked', () => {
    const OPS = Array.from({ length: 30 }, (_, i) => ({
      name: `Operation ${i + 1}`,
      machineCode: ['SNLS', 'OL', 'FL', 'BT', 'SNLS', 'DNLS'][i % 6]!,
      smvMin: Number((0.3 + ((i * 7) % 11) / 10).toFixed(2)),
    }));

    it('10 custom styles x 30 operations x 40 operators: Apply on every line stays under 240 KiB and restores', async () => {
      const state = mocks.getState()!;
      for (let s = 0; s < 10; s += 1) {
        state.lines.push(
          buildCustomGsdLine({ styleName: `Export Style ${s}`, styleCode: `GSD-ST${s}`, manpower: 40, operations: OPS })
        );
      }
      const custom = state.lines[6]!;
      const nominal = custom.assignments.map((a) => ({ ...a }));

      for (const line of [...state.lines]) {
        state.manualShocksByLine![line.id] = sampleShocksForLine(line);
        recomputeLineShocks(state, line.id);
        const committed = await commitLineRebalance(state, { lineId: line.id });
        expect(committed.plan.moves.length).toBeGreaterThan(0);
      }

      const saved = mocks.getState()!;
      expect(saved.lines).toHaveLength(16);
      expect(JSON.stringify({ ...saved, recentEvents: saved.recentEvents.slice(0, 15) }).length).toBeLessThan(
        240 * 1024
      );
      const cleared = await call('runCustomSimulation', { lineId: custom.id, shocks: [] });
      expect(cleared.activeLine.assignments).toEqual(nominal);
      expect(hasBaselineAssignments(mocks.getState()!.lines.find((l) => l.id === custom.id)!)).toBe(false);
    }, 30_000);

    it('refuses an Apply whose state would pass the KVS limit before posting any comment', async () => {
      const state = mocks.getState()!;
      state.recentEvents = Array.from({ length: 15 }, (_, i) => ({
        id: `e${i}`,
        atIso: '2026-12-18T00:00:00Z',
        issueKey: `GP-${100 + i}`,
        summary: 'x'.repeat(17 * 1024),
        lineId: LINE_A.id,
        shocksApplied: [],
        poRiskStatus: 'ON_TRACK',
        commentedIssueKeys: [],
      }));
      state.manualShocksByLine![BRA] = sampleShocksForLine(state.lines.find((l) => l.id === BRA)!);
      recomputeLineShocks(state, BRA);
      mocks.setState(state);

      await expect(call('applyRebalance', { lineId: BRA })).rejects.toThrow(
        /^Apply Rebalance on .* was not saved: the LinePulse plant data would be \d+ KiB, above the 240 KiB Forge storage limit\. Click Reset to remove the custom GSD styles, then try again\. No Jira comment was posted\.$/
      );
      expect(mocks.comments).toEqual([]);
      expect(mocks.getState()!.lines.find((l) => l.id === BRA)!.assignments).toEqual(presetAssignments(BRA));
    });
  });

  describe('T14 alert paths check the state size before posting anything', () => {
    const con = (globalThis as unknown as { console: { error: (...a: unknown[]) => void } }).console;
    const logged = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.map((args) => args.map(String).join(' '));
    let error: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
      error = vi.spyOn(con, 'error').mockImplementation(() => undefined);
    });
    afterEach(() => {
      error.mockRestore();
    });

    /** Pads the stored state so that only `roomBytes` are left below the 240 KiB KVS value limit. */
    const leaveRoom = (roomBytes: number): string => {
      const state = mocks.getState()!;
      const pad: Record<string, string> = { ...(state.issueTypeIdByProject ?? {}), PAD: '' };
      state.issueTypeIdByProject = pad;
      pad.PAD = 'x'.repeat(PLANT_STATE_MAX_BYTES - plantStateSizeBytes(state) - roomBytes);
      mocks.setState(state);
      return JSON.stringify(state);
    };
    // Above the 256-byte warning reserve, below the ~600 bytes a new Line A floor-call alert adds.
    const ROOM = 400;
    const NOT_SAVED = (action: string, note: string) =>
      new RegExp(
        `^${action} was not saved: the LinePulse plant data would be \\d+ KiB, above the 240 KiB Forge storage limit\\. Click Reset to remove the custom GSD styles, then try again\\. ${note}$`
      );

    it('refuses a Floor Call the state could not hold before its Jira issue is created', async () => {
      const before = leaveRoom(ROOM);

      await expect(
        call('dispatchFloorCall', { callType: 'MECHANIC', lineId: LINE_A.id, machineId: 'M-OL-02' })
      ).rejects.toThrow(NOT_SAVED('This floor call', 'No Jira issue was created and no comment was posted\\.'));

      expect(createJiraIssue).not.toHaveBeenCalled();
      expect(mocks.comments).toEqual([]);
      expect(JSON.stringify(mocks.getState())).toBe(before);
    });

    it('still dispatches a Floor Call that fits, and saves under the limit', async () => {
      leaveRoom(ROOM + 1024);

      const res = await call('dispatchFloorCall', { callType: 'MECHANIC', lineId: LINE_A.id, machineId: 'M-OL-02' });

      expect(res.actionNotice).toMatch(/^Dispatched GP-12 /);
      expect(commentKeys()).toEqual(['GP-1', 'GP-12']);
      expect(plantStateSizeBytes(mocks.getState()!)).toBeLessThanOrEqual(PLANT_STATE_MAX_BYTES);
    });

    it('a Jira trigger the state could not hold posts nothing, keeps the state and logs the refusal', async () => {
      setIssue('GP-12', '[BREAKDOWN] Overlock M-OL-02 Down (Line A)');
      const before = leaveRoom(ROOM);

      await expect(handleJiraIssueTrigger({ issue: { key: 'GP-12' } })).resolves.toBeUndefined();

      expect(mocks.comments).toEqual([]);
      expect(JSON.stringify(mocks.getState())).toBe(before);
      const errors = logged(error);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatch(
        NOT_SAVED('\\[LinePulse\\] trigger for GP-12: The LinePulse alert for GP-12', 'No Jira comment was posted\\.')
      );
    });

    it('a Done recovery that does not fit in full still clears the station hold, without its trigger-log event', async () => {
      await call('dispatchFloorCall', { callType: 'MECHANIC', lineId: LINE_A.id, machineId: 'M-OL-02' });
      mocks.comments.length = 0;
      setIssue('GP-12', mocks.jiraIssues.get('GP-12')!.fields.summary as string, { done: true });
      leaveRoom(0);
      const eventsBefore = mocks.getState()!.recentEvents.map((e) => e.id);
      const warn = vi.spyOn(con as unknown as { warn: (...a: unknown[]) => void }, 'warn').mockImplementation(
        () => undefined
      );

      await handleJiraIssueTrigger({ issue: { key: 'GP-12' } });

      const saved = mocks.getState()!;
      expect(Object.values(saved.issueShocksByLine!).some((byIssue) => byIssue['GP-12'])).toBe(false);
      expect(saved.shocksByLine[LINE_A.id]).toEqual([]);
      expect(saved.recentEvents.map((e) => e.id)).toEqual(eventsBefore);
      expect(plantStateSizeBytes(saved)).toBeLessThanOrEqual(PLANT_STATE_MAX_BYTES);
      expect(commentKeys()).toEqual(['GP-1', 'GP-12']);
      expect(logged(error)).toEqual([]);
      expect(logged(warn)[0]).toContain(
        'The LinePulse recovery of GP-12 was saved without its trigger-log entry: the LinePulse plant data is close to the Forge storage limit'
      );
      warn.mockRestore();
    });

    it('Sync posts nothing for a refused issue, still drops a deleted one, and alerts once there is room', async () => {
      // GP-50 was deleted in Jira while it still holds a large Line A station hold.
      const state = mocks.getState()!;
      state.issueShocksByLine![LINE_A.id]!['GP-50'] = LINE_A.operators.slice(0, 12).map(
        (o): ShockEvent => ({ type: 'ABSENT', operatorId: o.id })
      );
      recomputeLineShocks(state, LINE_A.id);
      mocks.setState(state);
      setIssue('GP-12', '[BREAKDOWN] Overlock M-OL-02 Down (Line A)');
      leaveRoom(ROOM);

      const first = await call('syncJiraIssues', { projectKey: 'GP' });

      expect(mocks.comments).toEqual([]);
      expect(first.actionNotice).toContain('· 0 new alert(s) posted ·');
      expect(first.actionNotice).toContain('1 deleted issue(s) dropped');
      expect(first.actionNotice).toContain(
        'Warning: GP-12 not saved and not commented on: the LinePulse plant data would pass the 240 KiB Forge storage limit'
      );
      const saved = mocks.getState()!;
      expect(saved.issueShocksByLine![LINE_A.id]!['GP-50']).toBeUndefined();
      expect(Object.values(saved.issueShocksByLine!).some((byIssue) => byIssue['GP-12'])).toBe(false);

      // Dropping GP-50 freed room: the next Sync alerts GP-12 once, and the one after posts nothing.
      const second = await call('syncJiraIssues', { projectKey: 'GP' });
      expect(second.actionNotice).toContain('· 1 new alert(s) posted ·');
      expect(second.actionNotice).not.toContain('Warning');
      expect(commentKeys()).toEqual(['GP-1', 'GP-12']);
      await call('syncJiraIssues', { projectKey: 'GP' });
      expect(commentKeys()).toEqual(['GP-1', 'GP-12']);
    });

    it('Analyze & Post Plan refuses before posting when its dedupe entries would not fit', async () => {
      const before = leaveRoom(0);

      await expect(rovoPostIssuePlan({ issueKey: 'GP-1' })).rejects.toThrow(
        NOT_SAVED('The LinePulse plan for GP-1', 'No Jira comment was posted\\.')
      );

      expect(mocks.comments).toEqual([]);
      expect(JSON.stringify(mocks.getState())).toBe(before);
    });
  });
});
