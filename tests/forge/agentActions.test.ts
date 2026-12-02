import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LINE_A, LINE_B } from '../../src/domain';
import { createInitialPlantState, type PlantState } from '../../src/forge/storage';

const mocks = vi.hoisted(() => {
  let state: PlantState;
  const comments: Array<{ issueKey: string; paragraphs: string[] }> = [];
  const jiraIssues = new Map<
    string,
    {
      id: string;
      key: string;
      fields: {
        summary: string;
        description: string;
        labels: string[];
        status: { name: string };
      };
    }
  >();
  return {
    getState: () => state,
    setState: (next: PlantState) => {
      state = next;
    },
    comments,
    jiraIssues,
  };
});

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
    getJiraIssue: vi.fn(async (issueKey: string) => {
      const hit = mocks.jiraIssues.get(issueKey);
      if (!hit) {
        throw new Error(`Missing mock Jira issue ${issueKey}`);
      }
      return hit;
    }),
    postIssueComment: vi.fn(async (issueKey: string, paragraphs: string[]) => {
      mocks.comments.push({ issueKey, paragraphs });
    }),
  };
});

import {
  postHandoverComment,
  rovoApplyRebalance,
  rovoGetHandoverBrief,
  rovoGetPoStatus,
  rovoPostIssuePlan,
  rovoSimulateShock,
} from '../../src/forge/agentActions';
import { handleJiraIssueTrigger } from '../../src/forge/eventTriggers';
import { isWithinCommentCooldown, recordCommentCooldown } from '../../src/forge/storage';

describe('Rovo & MCP agentActions', () => {
  beforeEach(() => {
    mocks.comments.length = 0;
    mocks.jiraIssues.clear();
    const initial = createInitialPlantState('GP');
    initial.seeded = {
      projectKey: 'GP',
      poIssueKey: 'GP-1',
      shockIssueKey: 'GP-2',
      seededAtIso: '2026-12-02T00:00:00.000Z',
    };
    mocks.setState(initial);
    mocks.jiraIssues.set('GP-2', {
      id: '1002',
      key: 'GP-2',
      fields: {
        summary: '[BREAKDOWN] Overlock M-OL-02 Down + [ABSENT] Op-09 (Line A)',
        description: 'Morning breakdown on M-OL-02 and op-09 absent.',
        labels: ['linepulse-breakdown'],
        status: { name: 'To Do' },
      },
    });
  });

  it('checks PO vessel cutoff status with nested Rovo inputs and override deadline', async () => {
    const res = await rovoGetPoStatus({
      inputs: {
        lineId: LINE_A.id,
        cutoffDate: '2026-12-03',
      },
    });
    expect(res.dataSource).toBe('representative');
    expect(res.poId).toBe('PO-2041');
    expect(res.baseline.outputPerHour).toBeGreaterThan(80);
    expect(res.withRecommendedRebalance.poRiskStatus).toMatch(/AT_RISK|LATE|ON_TRACK/);
    expect(res.linkedJiraIssues?.poIssueKey).toBe('GP-1');
  });

  it('simulates Jira breakdown context without mutating persisted state', async () => {
    const res = await rovoSimulateShock({
      inputs: {
        downMachineIds: 'M-SN-02',
        absentOperatorIds: 'op-09',
      },
      context: { jira: { issueKey: 'GP-2' } },
    });

    expect(res.inspectedIssueKey).toBe('GP-2');
    expect(res.before.outputPerHour).toBe(0);
    expect(res.afterRebalance.outputPerHour).toBeGreaterThan(75);
    expect(res.moves.length).toBeGreaterThan(0);
    // Simulation should remain read-only on KVS state.
    expect(mocks.getState().shocksByLine[LINE_A.id]).toEqual([]);
  });

  it('produces LKR shift handover & fair bonus payouts', async () => {
    const brief = await rovoGetHandoverBrief({
      lineId: LINE_B.id,
      currency: 'LKR',
    });
    expect(brief.lineId).toBe(LINE_B.id);
    expect(brief.currency).toBe('LKR');
    expect(brief.operatorPayAndAssignments).toHaveLength(LINE_B.operators.length);
    expect(brief.shiftEconomics.totalWageBillLkr).toBeGreaterThan(brief.shiftEconomics.totalWageBillUsd);
  });

  it('commits rebalance to storage and deduplicates PO + issue comment targets', async () => {
    const s = mocks.getState();
    s.shocksByLine[LINE_A.id] = [
      { type: 'ABSENT', operatorId: 'op-09' },
      { type: 'MACHINE_DOWN', machineId: 'M-OL-02' },
    ];
    mocks.setState(s);

    const res = await rovoApplyRebalance({
      inputs: {
        issueKey: 'GP-1',
        reason: 'Approved by floor supervisor via Rovo Chat',
      },
    });
    expect(res.applied).toBe(true);
    expect(res.newOutputPerHour).toBeGreaterThan(80);
    // GP-1 is both seeded poIssueKey and explicit issueKey -> only 1 comment!
    expect(res.commentedIssueKeys).toEqual(['GP-1']);
    expect(mocks.comments).toHaveLength(1);
    expect(mocks.comments[0]!.paragraphs[0]).toContain('[LinePulse Rebalance Applied]');
  });

  it('posts analysis plan onto trigger issue and PO even if triggered manually again', async () => {
    const first = await rovoPostIssuePlan({ context: { jira: { issueKey: 'GP-2' } } });
    expect(first.posted).toBe(true);
    expect(first.commentedIssueKeys).toEqual(['GP-1', 'GP-2']);

    // Second invocation bypasses background dedupe so an explicit @LinePulse request always answers.
    const second = await rovoPostIssuePlan({ issueKey: 'GP-2' });
    expect(second.posted).toBe(true);
    expect(mocks.comments.length).toBeGreaterThanOrEqual(4);
  });

  it('handles assigned:issue webhook fallback when summary is omitted by fetching Jira issue', async () => {
    await handleJiraIssueTrigger({
      issue: {
        key: 'GP-2',
      },
    });
    expect(mocks.comments).toHaveLength(2);
    expect(mocks.comments.map((c) => c.issueKey)).toEqual(['GP-1', 'GP-2']);

    // Repeat identical trigger should deduplicate with zero extra comments.
    await handleJiraIssueTrigger({
      issue: {
        key: 'GP-2',
      },
    });
    expect(mocks.comments).toHaveLength(2);
  });

  it('comments on newly assigned breakdown issue without re-spamming already alerted PO', async () => {
    const s = mocks.getState();
    const { computeAlertHash } = await import('../../src/forge/shockParser');
    const shocks = [
      { type: 'MACHINE_DOWN' as const, machineId: 'M-OL-02' },
      { type: 'ABSENT' as const, operatorId: 'op-09' },
    ];
    s.shocksByLine[LINE_A.id] = shocks;
    s.lastAlertHashes['GP-1'] = computeAlertHash(LINE_A, shocks, s.po);
    mocks.setState(s);

    await handleJiraIssueTrigger({ issue: { key: 'GP-2' } });
    expect(mocks.comments.map((c) => c.issueKey)).toEqual(['GP-2']);
  });

  it('enforces 2-minute per-(issue, shock) cooldown across manual action and webhook trigger', async () => {
    const s = mocks.getState();
    const now = Date.now();
    recordCommentCooldown(s, 'GP-2', 'A:op-09|M:M-OL-02', now);
    expect(isWithinCommentCooldown(s, 'GP-2', 'A:op-09|M:M-OL-02', now + 30_000)).toBe(true);
    expect(isWithinCommentCooldown(s, 'GP-2', 'A:op-09|M:M-OL-02', now + 121_000)).toBe(false);

    // Explicitly invoking rovoPostIssuePlan sets cooldown so an immediate follow-up trigger skips cleanly.
    await rovoPostIssuePlan({ issueKey: 'GP-2' });
    const countAfterManual = mocks.comments.length;
    const latestState = mocks.getState();
    latestState.lastAlertHashes = {}; // Even if hash was cleared, 2-min cooldown stops echo!
    mocks.setState(latestState);

    await handleJiraIssueTrigger({ issue: { key: 'GP-2' } });
    expect(mocks.comments).toHaveLength(countAfterManual);
  });

  it('posts structured Shift Handover & Bonus Sheet comment to linked Jira PO', async () => {
    const s = mocks.getState();
    const res = await postHandoverComment(s, { currency: 'LKR' });
    expect(res.posted).toBe(true);
    expect(res.targetIssueKey).toBe('GP-1');
    expect(mocks.comments).toHaveLength(1);
    expect(mocks.comments[0]!.paragraphs[0]).toContain('[LinePulse Shift Handover & Fair Bonus Sheet]');
    expect(mocks.comments[0]!.paragraphs.join('\n')).toContain('LKR');
  });
});
