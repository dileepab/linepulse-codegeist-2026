import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LINE_A, LINE_B, addWorkingDays } from '../../src/domain';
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
    getJiraIssueAsApp: vi.fn(async (issueKey: string) => {
      const hit = mocks.jiraIssues.get(issueKey);
      if (!hit) {
        throw new Error(`Missing mock Jira issue ${issueKey}`);
      }
      return hit;
    }),
    postIssueComment: vi.fn(async (issueKey: string, paragraphs: string[]) => {
      mocks.comments.push({ issueKey, paragraphs });
    }),
    postIssueCommentAsApp: vi.fn(async (issueKey: string, paragraphs: string[]) => {
      mocks.comments.push({ issueKey, paragraphs });
    }),
  };
});

import {
  commitLineRebalance,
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
        // A past cutoff inside the accepted window (today-30 .. today+366), relative so the test never ages out.
        cutoffDate: new Date(Date.now() - 14 * 86_400_000).toISOString().slice(0, 10),
      },
    });
    expect(res.dataSource).toBe('representative');
    expect(res.poId).toBe('PO-2041');
    expect(res.baseline.outputPerHour).toBeGreaterThan(80);
    expect(res.naiveMachineSwapFix.outputPerHour).toBeGreaterThan(80);
    expect(res.gainVsNaiveFix.extraOutputPerHour).toBe(0);
    expect(res.withRecommendedRebalance.poRiskStatus).toMatch(/AT_RISK|LATE|ON_TRACK/);
    expect(res.linkedJiraIssues?.poIssueKey).toBe('GP-1');
  });

  it('answers a question about a named PO on the line that sews it, not the active line', async () => {
    const s = mocks.getState();
    s.activeLineId = 'line-gsd-body';
    mocks.setState(s);

    const res = await rovoGetPoStatus({ inputs: { poId: 'po-2041' } });
    expect(res.lineId).toBe(LINE_A.id);
    expect(res.poId).toBe('PO-2041');

    const bra = await rovoGetPoStatus({ inputs: { poId: 'PO-BRA-01', lineId: 'line-gsd-bra' } });
    expect(bra.lineId).toBe('line-gsd-bra');

    await expect(rovoGetPoStatus({ inputs: { poId: 'PO-9999' } })).rejects.toThrow(
      /No LinePulse line has export PO PO-9999\. Known POs: PO-2041 \(line-a, line-b, line-c\), PO-BRA-01/
    );
    await expect(rovoGetPoStatus({ inputs: { poId: 'PO-2041', lineId: 'line-gsd-bra' } })).rejects.toThrow(
      'Line line-gsd-bra sews PO-BRA-01, not PO-2041.'
    );
  });

  it("judges a requested line against that line's own PO, not the active line's", async () => {
    const s = mocks.getState();
    s.po = { ...s.po, quantity: 9000 };
    s.poByLine = { 'line-gsd-brief': { ...s.po, id: 'PO-BRIEF-01', styleId: 'gsd-brief-01', lineId: 'line-gsd-brief', quantity: 3100 } };
    mocks.setState(s);

    const bra = await rovoGetPoStatus({ inputs: { lineId: 'line-gsd-bra' } });
    expect(bra.lineId).toBe('line-gsd-bra');
    expect(bra.poId).toBe('PO-BRA-01');
    expect(bra.remainingPieces).toBe(2600 - 800);
    expect(bra.cutoffDate).toBe(s.po.cutoffDate);

    const cutoffOverride = addWorkingDays(new Date().toISOString().slice(0, 10), 5);
    const brief = await rovoGetPoStatus({ inputs: { lineId: 'line-gsd-brief', cutoffDate: cutoffOverride } });
    expect(brief.poId).toBe('PO-BRIEF-01');
    expect(brief.remainingPieces).toBe(3100 - 600);
    expect(brief.cutoffDate).toBe(cutoffOverride);

    const handover = await rovoGetHandoverBrief({ lineId: 'line-gsd-bra' });
    expect(handover.poId).toBe('PO-BRA-01');
    const lineA = await rovoGetPoStatus({ inputs: { lineId: LINE_A.id } });
    expect(lineA.remainingPieces).toBe(9000 - 600);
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
    expect(res.naiveMachineSwapFix.outputPerHour).toBeGreaterThan(50);
    expect(res.naiveMachineSwapFix.outputPerHour).toBeLessThan(65);
    expect(res.gainVsNaiveFix.gainPct).toBeGreaterThan(35);
    expect(res.supervisorRuleOfThumbFix.outputPerHour).toBeGreaterThan(res.naiveMachineSwapFix.outputPerHour);
    expect(res.afterRebalance.outputPerHour).toBeGreaterThanOrEqual(res.supervisorRuleOfThumbFix.outputPerHour);
    expect(res.gainVsSupervisorRule.gainPct).toBeGreaterThan(5);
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

  it('handles an issue event without a summary by fetching the Jira issue', async () => {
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

  it('clears issue shocks and posts Line Recovered comment when disruption transitions to Done (idempotent)', async () => {
    await handleJiraIssueTrigger({ issue: { key: 'GP-2' } });
    expect(mocks.getState().shocksByLine[LINE_A.id]).toHaveLength(2);
    expect(mocks.comments.some((c) => c.paragraphs.join('\n').includes('Naive Fix (Machine Swap Only)'))).toBe(true);
    mocks.comments.length = 0;
    // The trigger fetches the issue, so the mock issue is Done too.
    mocks.jiraIssues.get('GP-2')!.fields.status = { name: 'Done' };

    await handleJiraIssueTrigger({
      issue: {
        key: 'GP-2',
        fields: {
          summary: '[BREAKDOWN] Overlock M-OL-02 Down + [ABSENT] Op-09 (Line A)',
          status: { name: 'Done', statusCategory: { key: 'done' } },
        },
      },
    });

    expect(mocks.getState().shocksByLine[LINE_A.id]).toEqual([]);
    expect(mocks.comments.map((c) => c.issueKey)).toEqual(['GP-1', 'GP-2']);
    expect(mocks.comments[0]!.paragraphs[0]).toContain('[LinePulse Line Recovered]');

    // Repeat Done webhook must be a no-op with zero duplicate recovery comments.
    const countAfterDone = mocks.comments.length;
    await handleJiraIssueTrigger({
      issue: {
        key: 'GP-2',
        fields: {
          summary: '[BREAKDOWN] Overlock M-OL-02 Down + [ABSENT] Op-09 (Line A)',
          status: { name: 'Done', statusCategory: { key: 'done' } },
        },
      },
    });
    expect(mocks.comments).toHaveLength(countAfterDone);
  });

  it('clears only the closed issue shocks when another disruption issue remains open', async () => {
    mocks.jiraIssues.set('GP-3', {
      id: '1003',
      key: 'GP-3',
      fields: {
        summary: '[ABSENT] op-08 absent on Line A',
        description: 'Operator op-08 on leave.',
        labels: ['linepulse-absent'],
        status: { name: 'To Do' },
      },
    });

    await handleJiraIssueTrigger({ issue: { key: 'GP-2' } });
    await handleJiraIssueTrigger({ issue: { key: 'GP-3' } });
    expect(mocks.getState().shocksByLine[LINE_A.id]).toHaveLength(3);
    mocks.jiraIssues.get('GP-2')!.fields.status = { name: 'Done' };

    await handleJiraIssueTrigger({
      issue: {
        key: 'GP-2',
        fields: {
          summary: '[BREAKDOWN] Overlock M-OL-02 Down + [ABSENT] Op-09 (Line A)',
          status: { name: 'Done', statusCategory: { key: 'done' } },
        },
      },
    });

    expect(mocks.getState().shocksByLine[LINE_A.id]).toEqual([
      { type: 'ABSENT', operatorId: 'op-08' },
    ]);
  });

  it('computes Jira alert PO risk from dynamic state.po quantity rather than hardcoded 2400', async () => {
    const s = mocks.getState();
    s.po = {
      ...s.po,
      quantity: 4000,
      completedQty: 600,
    };
    mocks.setState(s);

    await handleJiraIssueTrigger({ issue: { key: 'GP-2' } });
    const poCommentText = mocks.comments[0]!.paragraphs.join('\n');
    expect(poCommentText).toContain('Naive Fix (Machine Swap Only)');
    expect(poCommentText).toContain('Supervisor Rule of Thumb (whole-operator moves)');
    expect(poCommentText).toMatch(/vs supervisor rule/);
    // 3400 pcs remaining over 3 working days (24h) at 89 pcs/h needs 38.2h -> LATE!
    expect(poCommentText).toMatch(/After LinePulse Rebalance:.*PO Risk: LATE/);
  });

  it('commits rebalance onto explicit lineId without mutating a different activeLineId', async () => {
    const s = mocks.getState();
    s.activeLineId = LINE_A.id;
    s.shocksByLine['line-gsd-brief'] = [
      { type: 'MACHINE_DOWN', machineId: 'sn-M-FL-04' },
      { type: 'ABSENT', operatorId: 'sn-op-08' },
    ];
    const lineABefore = JSON.stringify(s.lines.find((l) => l.id === LINE_A.id));

    const committed = await commitLineRebalance(s, {
      lineId: 'line-gsd-brief',
      issueKey: 'GP-5',
      reason: 'Applied from Jira Issue Panel',
    });

    expect(committed.line.id).toBe('line-gsd-brief');
    expect(committed.commentedIssueKeys).toContain('GP-5');
    expect(JSON.stringify(committed.state.lines.find((l) => l.id === LINE_A.id))).toBe(lineABefore);
    expect(committed.plan.moves.some((m) => m.kind === 'COUPLE')).toBe(true);
  });
});
