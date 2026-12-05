import { describe, expect, it } from 'vitest';
import {
  DEMO_SHOCKS,
  GSD_DEMO_SHOCKS_BY_LINE,
  LINE_A,
  LINE_GSD_BODY,
  LINE_GSD_BRA,
  LINE_GSD_BRIEF,
  rebalance,
  type ProductionLine,
  type ShockEvent,
} from '../../src/domain';

const SUPERVISOR_MOVE_KINDS = new Set(['REMOVE_ABSENT', 'MACHINE_SWAP', 'REASSIGN']);

const SAMPLE_CASES: Array<[string, ProductionLine, ShockEvent[]]> = [
  ['Line A', LINE_A, DEMO_SHOCKS],
  ['GSD-BRA-01', LINE_GSD_BRA, GSD_DEMO_SHOCKS_BY_LINE[LINE_GSD_BRA.id] ?? []],
  ['GSD-BRIEF-01', LINE_GSD_BRIEF, GSD_DEMO_SHOCKS_BY_LINE[LINE_GSD_BRIEF.id] ?? []],
  ['GSD-BODY-01', LINE_GSD_BODY, GSD_DEMO_SHOCKS_BY_LINE[LINE_GSD_BODY.id] ?? []],
];

describe('supervisor rule-of-thumb baseline', () => {
  it('fills the Line A side-seam gap with a whole helper (~89 pcs/h) and LinePulse still beats it', () => {
    const plan = rebalance(LINE_A, DEMO_SHOCKS);

    expect(plan.supervisorFix.sim.outputPerHour).toBeGreaterThan(plan.naiveFix.sim.outputPerHour + 20);
    expect(plan.supervisorFix.capacity.linePiecesPerHour).toBeGreaterThanOrEqual(85);
    expect(
      plan.supervisorFix.moves.some((m) => m.kind === 'REASSIGN' && m.toOperationId === 'side-seam')
    ).toBe(true);

    expect(plan.outputGainVsSupervisorPerHour).toBeGreaterThan(5);
    expect(plan.outputGainVsSupervisorPct).not.toBeNull();
    expect(plan.outputGainVsSupervisorPct!).toBeGreaterThan(8);
    expect(plan.waitPctDropVsSupervisor).toBeGreaterThan(5);
  });

  it.each(SAMPLE_CASES)(
    '%s: supervisor uses whole-operator moves only and sits between naive swap and LinePulse',
    (_name, line, shocks) => {
      const plan = rebalance(line, shocks);

      for (const move of plan.supervisorFix.moves) {
        expect(SUPERVISOR_MOVE_KINDS.has(move.kind)).toBe(true);
        expect(move.share).toBeUndefined();
      }
      expect(plan.supervisorFix.sim.outputPerHour).toBeGreaterThanOrEqual(plan.naiveFix.sim.outputPerHour - 1e-9);
      expect(plan.after.sim.outputPerHour).toBeGreaterThanOrEqual(plan.supervisorFix.sim.outputPerHour - 1e-9);
    }
  );

  it('cannot staff GSD-BRIEF-01 sub-unity line without Couple O:P, while LinePulse recovers it', () => {
    const plan = rebalance(LINE_GSD_BRIEF, GSD_DEMO_SHOCKS_BY_LINE[LINE_GSD_BRIEF.id] ?? []);
    expect(plan.supervisorFix.sim.outputPerHour).toBe(0);
    expect(plan.outputGainVsSupervisorPct).toBeNull();
    expect(plan.after.sim.outputPerHour).toBeGreaterThan(100);
    expect(plan.moves.some((m) => m.kind === 'COUPLE')).toBe(true);
  });

  it('never recommends a plan worse than the supervisor rule across every single-operator absence', () => {
    for (const [, line] of SAMPLE_CASES) {
      for (const operator of line.operators) {
        const plan = rebalance(line, [{ type: 'ABSENT', operatorId: operator.id }]);
        expect(plan.after.sim.outputPerHour).toBeGreaterThanOrEqual(plan.supervisorFix.sim.outputPerHour - 1e-9);
      }
    }
  }, 60000);
});
