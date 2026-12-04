import { describe, expect, it } from 'vitest';

declare function structuredClone<T>(value: T): T;
import {
  DEMO_SHOCKS,
  LINE_A,
  MIN_SKILL,
  applyShocks,
  computeCapacity,
  rebalance,
  type ProductionLine,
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

    // Naive machine-swap fix benchmark (leaves side-seam bottlenecked at ~60 pcs/h)
    expect(plan.naiveFix.capacity.linePiecesPerHour).toBeGreaterThanOrEqual(59.9);
    expect(plan.naiveFix.capacity.linePiecesPerHour).toBeLessThanOrEqual(60.1);
    expect(plan.naiveFix.sim.outputPerHour).toBeGreaterThanOrEqual(55);
    expect(plan.naiveFix.sim.outputPerHour).toBeLessThanOrEqual(62);
    expect(plan.outputGainVsNaivePerHour).toBeGreaterThan(20);
    expect(plan.outputGainVsNaivePct).not.toBeNull();
    expect(plan.outputGainVsNaivePct!).toBeGreaterThan(40);
    expect(plan.waitPctDropVsNaive).toBeGreaterThan(15);

    // Deterministic output
    const plan2 = rebalance(LINE_A, DEMO_SHOCKS);
    expect(plan2).toEqual(plan);

    // Input line is not mutated
    expect(LINE_A).toEqual(snapshot);

    // Rebalanced line invariants
    const effective = applyShocks(plan.after.line, DEMO_SHOCKS);
    const opById = new Map(plan.after.line.style.operations.map((op) => [op.id, op]));
    const operatorById = new Map(plan.after.line.operators.map((op) => [op.id, op]));
    const usedMachineShares = new Map<string, number>();

    for (const a of plan.after.line.assignments) {
      const nextShare = (usedMachineShares.get(a.machineId) ?? 0) + (a.share ?? 1);
      expect(nextShare).toBeLessThanOrEqual(1.0001);
      usedMachineShares.set(a.machineId, nextShare);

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

  it('recovers when two single-operator operations drop to 0 capacity simultaneously', () => {
    // op-03 (shoulder-join) and op-06 (sleeve-hem) both absent -> two zero-capacity operations.
    // Free/excess skilled operators op-15 (OVERLOCK) and op-08 (FLATLOCK, leaving side-seam with op-09)
    // or op-02 (OVERLOCK) can recover both bottlenecks in sequence.
    const twoZeroLine: ProductionLine = {
      ...LINE_A,
      operators: [
        ...LINE_A.operators,
        { id: 'op-16', name: 'Floater-OL', skills: { OVERLOCK: 0.85 } },
        { id: 'op-17', name: 'Floater-FL', skills: { FLATLOCK: 0.85 } },
      ],
    };
    const shocks = [
      { type: 'ABSENT' as const, operatorId: 'op-03' },
      { type: 'ABSENT' as const, operatorId: 'op-06' },
    ];
    const plan = rebalance(twoZeroLine, shocks);

    expect(plan.before.capacity.linePiecesPerHour).toBe(0);
    expect(plan.after.capacity.linePiecesPerHour).toBeGreaterThan(60);
    expect(plan.after.sim.totalOutput).toBeGreaterThan(0);
  });

  it('generically applies SWAP and multi-operator shared-machine COUPLE on any custom style', () => {
    const customLine: ProductionLine = {
      id: 'line-custom-swap-share',
      name: 'Generic Swap & Shared Machine Test',
      style: {
        styleId: 's-generic',
        name: 'Three Op Style',
        operations: [
          { id: 'c-01', name: 'Heavy Flatlock Hem', smvMin: 0.6, machineType: 'FLATLOCK', predecessors: [] },
          { id: 'c-02', name: 'Light Flatlock Tack', smvMin: 0.35, machineType: 'FLATLOCK', predecessors: ['c-01'] },
          { id: 'c-03', name: 'Fast Pack', smvMin: 0.2, machineType: 'MANUAL', predecessors: ['c-02'] },
        ],
      },
      operators: [
        { id: 'u-1', name: 'Slow-FL', skills: { FLATLOCK: 0.75, MANUAL: 0.85 } },
        { id: 'u-2', name: 'Fast-FL', skills: { FLATLOCK: 1.0, MANUAL: 0.85 } },
        { id: 'u-3', name: 'Cross-Packer', skills: { MANUAL: 1.0, FLATLOCK: 0.9 } },
      ],
      machines: [
        { id: 'M-FL-1', type: 'FLATLOCK' },
        { id: 'M-FL-2', type: 'FLATLOCK' },
        { id: 'M-TB-1', type: 'MANUAL' },
      ],
      assignments: [
        { operatorId: 'u-1', operationId: 'c-01', machineId: 'M-FL-1' }, // 0.75*60/0.6 = 75 pcs/h
        { operatorId: 'u-2', operationId: 'c-02', machineId: 'M-FL-2' }, // 1.0*60/0.35 = 171.4 pcs/h
        { operatorId: 'u-3', operationId: 'c-03', machineId: 'M-TB-1' }, // 1.0*60/0.2 = 300 pcs/h
      ],
      wipCap: 20,
      shiftMinutes: 480,
      dataSource: 'real',
    };

    const plan = rebalance(customLine, []);
    expect(plan.moves.some((m) => m.kind === 'SWAP')).toBe(true);
    expect(plan.after.capacity.linePiecesPerHour).toBeGreaterThanOrEqual(100);
    expect(plan.after.sim.outputPerHour).toBeGreaterThan(95);
  });
});
