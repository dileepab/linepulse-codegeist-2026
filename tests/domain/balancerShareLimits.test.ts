/**
 * rebalance() must never book a machine (or an operator) above 100% of the shift. Before the fix,
 * a COUPLE trial rescaled the candidate's own shares up to fill their idle time and checked only the
 * target machine, so a machine the candidate shared with someone else went above 100% and
 * computeCapacity threw 'Machine "X" is assigned more than once' — on a fresh site, after
 * Sample shocks -> Apply -> one more machine-chip click.
 */
import { describe, expect, it } from 'vitest';
import {
  LINE_GSD_BODY,
  LINE_GSD_BRA,
  LINE_GSD_BRIEF,
  buildCustomGsdLine,
  rebalance,
  sampleShocksForLine,
  validateLine,
  type ProductionLine,
  type RebalancePlan,
  type ShockEvent,
} from '../../src/domain';

function bookedShares(line: ProductionLine): { machines: Map<string, number>; operators: Map<string, number> } {
  const machines = new Map<string, number>();
  const operators = new Map<string, number>();
  for (const a of line.assignments) {
    machines.set(a.machineId, (machines.get(a.machineId) ?? 0) + (a.share ?? 1));
    operators.set(a.operatorId, (operators.get(a.operatorId) ?? 0) + (a.share ?? 1));
  }
  return { machines, operators };
}

function expectEveryPlanWithinOneShift(plan: RebalancePlan): void {
  for (const line of [plan.naiveFix.line, plan.supervisorFix.line, plan.after.line]) {
    expect(() => validateLine(line)).not.toThrow();
    const { machines, operators } = bookedShares(line);
    for (const total of [...machines.values(), ...operators.values()]) {
      expect(total).toBeLessThanOrEqual(1.0001);
    }
  }
}

/** The line as the UI stores it after "Sample shocks" + "Apply Rebalance". */
function appliedWithSampleShocks(line: ProductionLine): { line: ProductionLine; shocks: ShockEvent[] } {
  const shocks = sampleShocksForLine(line);
  return { line: rebalance(line, shocks).after.line, shocks };
}

describe('rebalance keeps every machine within one shift', () => {
  it('GSD-BRIEF: Sample shocks -> Apply -> flatlock sn-M-FL-05 down no longer throws on sn-M-TB-01', () => {
    const applied = appliedWithSampleShocks(LINE_GSD_BRIEF);
    const shocks: ShockEvent[] = [...applied.shocks, { type: 'MACHINE_DOWN', machineId: 'sn-M-FL-05' }];

    const plan = rebalance(applied.line, shocks);

    expectEveryPlanWithinOneShift(plan);
    // The line keeps running on the remaining flatlocks, and never below the supervisor rule.
    expect(plan.after.sim.outputPerHour).toBeGreaterThan(0);
    expect(plan.after.sim.outputPerHour).toBeGreaterThanOrEqual(plan.supervisorFix.sim.outputPerHour);
  });

  // The other single-chip cases the exhaustive search reproduced on the applied sample-shock plan.
  const customPolo = buildCustomGsdLine({
    styleName: 'Mens Polo',
    styleCode: 'GSD-POLO-01',
    manpower: 16,
    operations: Array.from({ length: 12 }, (_, i) => ({
      name: `Step ${i + 1}`,
      machineCode: ['SNLS', 'OL', 'FL', 'BT', 'SNLS', 'DNLS', 'MANUAL'][i % 7]!,
      smvMin: 0.35 + ((i * 7) % 11) / 10,
    })),
  });
  it.each([
    ['GSD-BRA-01', 'kti-M-SN-02', LINE_GSD_BRA],
    ['GSD-BODY-01', 'bo-M-ZZ-01', LINE_GSD_BODY],
    ['custom GSD-POLO-01', 'cus-gsd-polo-01-M-OL-03', customPolo],
  ] as const)('%s: Sample shocks -> Apply -> %s down no longer throws', (_label, machineId, line) => {
    const applied = appliedWithSampleShocks(line);
    const plan = rebalance(applied.line, [...applied.shocks, { type: 'MACHINE_DOWN', machineId }]);
    expectEveryPlanWithinOneShift(plan);
  });

  it('a whole-operator move skips a machine that another operator still shares', () => {
    // op-x (99%) and op-y (1%) share M-1. op-z is absent, so Close is empty. Moving op-x to Close
    // frees "its" machine M-1, but op-y still has 1% of it: the supervisor rule and REASSIGN must
    // pick another machine (or another operator) instead of booking M-1 at 101%.
    const line: ProductionLine = {
      id: 'line-shared-machine',
      name: 'Shared machine',
      style: {
        styleId: 's-shared',
        name: 'Three lockstitch operations',
        operations: [
          { id: 'w-a', name: 'Attach', smvMin: 0.5, machineType: 'SNLS', predecessors: [] },
          { id: 'w-b', name: 'Tack', smvMin: 0.1, machineType: 'SNLS', predecessors: ['w-a'] },
          { id: 'w-c', name: 'Close', smvMin: 0.5, machineType: 'SNLS', predecessors: ['w-b'] },
        ],
      },
      operators: [
        { id: 'op-w', name: 'W', skills: { SNLS: 0.9 } },
        { id: 'op-x', name: 'X', skills: { SNLS: 1.0 } },
        { id: 'op-y', name: 'Y', skills: { SNLS: 1.0 } },
        { id: 'op-z', name: 'Z', skills: { SNLS: 1.0 } },
      ],
      machines: [
        { id: 'M-1', type: 'SNLS' },
        { id: 'M-2', type: 'SNLS' },
        { id: 'M-3', type: 'SNLS' },
      ],
      assignments: [
        { operatorId: 'op-x', operationId: 'w-a', machineId: 'M-1', share: 0.99 },
        { operatorId: 'op-w', operationId: 'w-a', machineId: 'M-2' },
        { operatorId: 'op-y', operationId: 'w-b', machineId: 'M-1', share: 0.01 },
        { operatorId: 'op-z', operationId: 'w-c', machineId: 'M-3' },
      ],
      wipCap: 20,
      shiftMinutes: 480,
      dataSource: 'representative',
    };

    const plan = rebalance(line, [{ type: 'ABSENT', operatorId: 'op-z' }]);

    expectEveryPlanWithinOneShift(plan);
    expect(plan.supervisorFix.capacity.perOperation['w-c']!.piecesPerHour).toBeGreaterThan(0);
    expect(plan.after.capacity.perOperation['w-c']!.piecesPerHour).toBeGreaterThan(0);
  });
});
