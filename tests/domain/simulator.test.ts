import { describe, expect, it } from 'vitest';

declare const performance: { now(): number };
import {
  LINE_A,
  applyShocks,
  computeCapacity,
  simulateShift,
  type ProductionLine,
} from '../../src/domain';

describe('simulator', () => {
  it('produces identical results across repeated deterministic runs', () => {
    const r1 = simulateShift(LINE_A, []);
    const r2 = simulateShift(LINE_A, []);
    expect(r1).toEqual(r2);
  });

  it('outputs 60 pieces on a single-op line with SMV 1.0 and efficiency 1.0 over 60 minutes', () => {
    const line: ProductionLine = {
      id: 'single-60',
      name: 'Single 60',
      style: {
        styleId: 's1',
        name: 'Single',
        operations: [{ id: 'op1', name: 'Op 1', smvMin: 1.0, machineType: 'SNLS', predecessors: [] }],
      },
      operators: [{ id: 'w1', name: 'W1', skills: { SNLS: 1.0 } }],
      machines: [{ id: 'm1', type: 'SNLS' }],
      assignments: [{ operatorId: 'w1', operationId: 'op1', machineId: 'm1' }],
      wipCap: 10,
      shiftMinutes: 60,
      dataSource: 'representative',
    };

    const res = simulateShift(line, []);
    expect(res.totalOutput).toBe(60);
    expect(res.outputPerHour).toBe(60);
  });

  it('shows downstream starvation on a serial slow-upstream line', () => {
    const line: ProductionLine = {
      id: 'slow-up',
      name: 'Slow Upstream',
      style: {
        styleId: 'serial-2',
        name: 'Serial 2',
        operations: [
          { id: 'up', name: 'Upstream', smvMin: 1.0, machineType: 'SNLS', predecessors: [] },
          { id: 'down', name: 'Downstream', smvMin: 0.5, machineType: 'MANUAL', predecessors: ['up'] },
        ],
      },
      operators: [
        { id: 'w1', name: 'W1', skills: { SNLS: 1.0 } },
        { id: 'w2', name: 'W2', skills: { MANUAL: 1.0 } },
      ],
      machines: [
        { id: 'm1', type: 'SNLS' },
        { id: 'm2', type: 'MANUAL' },
      ],
      assignments: [
        { operatorId: 'w1', operationId: 'up', machineId: 'm1' },
        { operatorId: 'w2', operationId: 'down', machineId: 'm2' },
      ],
      wipCap: 10,
      shiftMinutes: 120,
      dataSource: 'representative',
    };

    const res = simulateShift(line, []);
    const downStation = res.stations.find((s) => s.operationId === 'down')!;
    expect(downStation.starvedSec).toBeGreaterThan(0);
    expect(res.outputPerHour).toBeGreaterThanOrEqual(58);
    expect(res.outputPerHour).toBeLessThanOrEqual(60.5);
  });

  it('shows upstream blocking on a serial slow-downstream line with wipCap 1', () => {
    const line: ProductionLine = {
      id: 'slow-down',
      name: 'Slow Downstream',
      style: {
        styleId: 'serial-2b',
        name: 'Serial 2b',
        operations: [
          { id: 'up', name: 'Upstream', smvMin: 0.5, machineType: 'SNLS', predecessors: [] },
          { id: 'down', name: 'Downstream', smvMin: 1.0, machineType: 'MANUAL', predecessors: ['up'] },
        ],
      },
      operators: [
        { id: 'w1', name: 'W1', skills: { SNLS: 1.0 } },
        { id: 'w2', name: 'W2', skills: { MANUAL: 1.0 } },
      ],
      machines: [
        { id: 'm1', type: 'SNLS' },
        { id: 'm2', type: 'MANUAL' },
      ],
      assignments: [
        { operatorId: 'w1', operationId: 'up', machineId: 'm1' },
        { operatorId: 'w2', operationId: 'down', machineId: 'm2' },
      ],
      wipCap: 1,
      shiftMinutes: 60,
      dataSource: 'representative',
    };

    const res = simulateShift(line, []);
    const upStation = res.stations.find((s) => s.operationId === 'up')!;
    expect(upStation.blockedSec).toBeGreaterThan(0);
  });

  it('simulates LINE_A baseline between 0.85x and 1.0x of analytic capacity', () => {
    const cap = computeCapacity(LINE_A, applyShocks(LINE_A, []));
    const sim = simulateShift(LINE_A, []);

    expect(sim.outputPerHour).toBeGreaterThanOrEqual(0.85 * cap.linePiecesPerHour);
    expect(sim.outputPerHour).toBeLessThanOrEqual(cap.linePiecesPerHour + 1e-6);
  });

  it('outputs 0 and reports unstaffedOperationIds when an operation has no stations', () => {
    const unstaffedLine: ProductionLine = {
      ...LINE_A,
      assignments: LINE_A.assignments.filter((a) => a.operationId !== 'inline-qc'),
    };
    const sim = simulateShift(unstaffedLine, []);
    expect(sim.totalOutput).toBe(0);
    expect(sim.unstaffedOperationIds).toContain('inline-qc');
  });

  it('reduces output when a MACHINE_DOWN window hits a bottleneck machine', () => {
    const base = simulateShift(LINE_A, []);
    const down = simulateShift(LINE_A, [
      { type: 'MACHINE_DOWN', machineId: 'M-FL-01', fromMinute: 60, durationMin: 120 },
    ]);
    expect(down.totalOutput).toBeLessThan(base.totalOutput);
  });

  it('simulates a full 480-minute LINE_A shift in under 500 ms', () => {
    const t0 = performance.now();
    const res = simulateShift(LINE_A, []);
    const elapsedMs = performance.now() - t0;

    expect(res.totalOutput).toBeGreaterThan(0);
    expect(elapsedMs).toBeLessThan(500);
  });
});
