import { describe, expect, it } from 'vitest';

declare function structuredClone<T>(value: T): T;
import {
  DEMO_SHOCKS,
  LINE_A,
  MIN_SKILL,
  applyShocks,
  computeCapacity,
  rebalance,
} from '../../src/domain';

describe('balancer', () => {
  it('recovers LINE_A from DEMO_SHOCKS with op-04 swap, op-15 reassign, and capacity >= 85', () => {
    const snapshot = structuredClone(LINE_A);
    const plan = rebalance(LINE_A, DEMO_SHOCKS);

    expect(plan.before.sim.totalOutput).toBe(0);

    expect(
      plan.moves.some((m) => m.kind === 'MACHINE_SWAP' && m.operatorId === 'op-04' && m.toMachineId !== null)
    ).toBe(true);
    expect(
      plan.moves.some(
        (m) => m.kind === 'REASSIGN' && m.operatorId === 'op-15' && m.toOperationId === 'side-seam'
      )
    ).toBe(true);

    expect(plan.after.capacity.linePiecesPerHour).toBeGreaterThanOrEqual(85);
    expect(plan.after.sim.outputPerHour).toBeGreaterThan(plan.before.sim.outputPerHour);
    expect(plan.waitPctDrop).toBeGreaterThan(0);

    // Deterministic output
    const plan2 = rebalance(LINE_A, DEMO_SHOCKS);
    expect(plan2).toEqual(plan);

    // Input line is not mutated
    expect(LINE_A).toEqual(snapshot);

    // Rebalanced line invariants
    const effective = applyShocks(plan.after.line, DEMO_SHOCKS);
    const opById = new Map(plan.after.line.style.operations.map((op) => [op.id, op]));
    const operatorById = new Map(plan.after.line.operators.map((op) => [op.id, op]));
    const usedMachines = new Set<string>();

    for (const a of plan.after.line.assignments) {
      expect(usedMachines.has(a.machineId)).toBe(false);
      usedMachines.add(a.machineId);

      expect(effective.presentOperatorIds.has(a.operatorId)).toBe(true);
      const op = opById.get(a.operationId)!;
      const operator = operatorById.get(a.operatorId)!;
      expect(operator.skills[op.machineType] ?? 0).toBeGreaterThanOrEqual(MIN_SKILL);
    }
  });

  it('never decreases analytic capacity when run with no shocks', () => {
    const beforeCap = computeCapacity(LINE_A, applyShocks(LINE_A, []));
    const plan = rebalance(LINE_A, []);
    expect(plan.after.capacity.linePiecesPerHour).toBeGreaterThanOrEqual(beforeCap.linePiecesPerHour);
  });
});
