import { describe, expect, it } from 'vitest';
import {
  GSD_DEMO_SHOCKS_BY_LINE,
  LINE_GSD_BODY,
  LINE_GSD_BRA,
  LINE_GSD_BRIEF,
  computeGsdMetrics,
  rebalance,
  simulateShift,
  validateLine,
  type ProductionLine,
} from '../../src/domain';

describe('GSD real apparel line presets & Couple O:P job-sharing', () => {
  it('validates all 3 anonymized real GSD lines (including same-machine BTMC coupling)', () => {
    expect(() => validateLine(LINE_GSD_BRA)).not.toThrow();
    expect(() => validateLine(LINE_GSD_BRIEF)).not.toThrow();
    expect(() => validateLine(LINE_GSD_BODY)).not.toThrow();
  });

  it('matches printed GSD Target Pcs table and Balancing Time on GSD-BRA-01 (16 Mo) and GSD-BRIEF-01 (8 Mo)', () => {
    const braGsd = computeGsdMetrics(LINE_GSD_BRA);
    expect(braGsd.manpower).toBe(16);
    expect(braGsd.balancingTimeMin).toBeCloseTo(0.43, 2);
    expect(braGsd.targetRows[0]).toEqual({
      manpower: 16,
      pct120: 166,
      pct100: 138,
      pct80: 111,
      pct70: 97,
    });
    expect(braGsd.targetRows[1]).toEqual({
      manpower: 15,
      pct120: 156,
      pct100: 130,
      pct80: 104,
      pct70: 91,
    });
    expect(braGsd.targetRows[2]).toEqual({
      manpower: 14,
      pct120: 145,
      pct100: 121,
      pct80: 97,
      pct70: 85,
    });

    const briefGsd = computeGsdMetrics(LINE_GSD_BRIEF);
    expect(briefGsd.totalSmv).toBeCloseTo(3.002, 3);
    expect(briefGsd.manpower).toBe(8);
    expect(briefGsd.balancingTimeMin).toBeCloseTo(0.38, 2);
    expect(briefGsd.coupledOperatorIds.length).toBeGreaterThanOrEqual(5);
    expect(briefGsd.targetRows[0]).toEqual({
      manpower: 8,
      pct120: 192,
      pct100: 160,
      pct80: 128,
      pct70: 112,
    });
    expect(briefGsd.targetRows[2]).toEqual({
      manpower: 6,
      pct120: 144,
      pct100: 120,
      pct80: 96,
      pct70: 84,
    });
  });

  it('runs 11 operations with only 8 operators on GSD-BRIEF-01 and recovers when manpower drops to 6 operators', () => {
    const baselineSim = simulateShift(LINE_GSD_BRIEF, []);
    expect(baselineSim.unstaffedOperationIds).toEqual([]);
    expect(baselineSim.outputPerHour).toBeGreaterThan(125);

    // Drop 2 operators -> only 6 operators left for 11 operations + 1 DNFC machine down!
    const shocks = [
      { type: 'ABSENT' as const, operatorId: 'sn-op-08' },
      { type: 'ABSENT' as const, operatorId: 'sn-op-04' },
      { type: 'MACHINE_DOWN' as const, machineId: 'sn-M-FL-04' },
    ];
    const plan = rebalance(LINE_GSD_BRIEF, shocks);

    expect(plan.before.sim.outputPerHour).toBe(0);
    // Naive machine swap alone cannot staff empty operations when operators (6) < operations (11)
    expect(plan.naiveFix.sim.outputPerHour).toBe(0);
    // LinePulse Couple O:P shares operators across multiple low-SMV ops and keeps all 11 operations running!
    expect(plan.moves.some((m) => m.kind === 'COUPLE')).toBe(true);
    expect(plan.after.sim.unstaffedOperationIds).toEqual([]);
    expect(plan.after.sim.outputPerHour).toBeGreaterThan(85);
  });

  it('recovers all 3 real GSD lines from their sample floor shocks', () => {
    for (const line of [LINE_GSD_BRA, LINE_GSD_BRIEF, LINE_GSD_BODY]) {
      const shocks = GSD_DEMO_SHOCKS_BY_LINE[line.id]!;
      const plan = rebalance(line, shocks);
      expect(plan.before.sim.outputPerHour).toBe(0);
      expect(plan.after.sim.outputPerHour).toBeGreaterThan(75);
      expect(() => validateLine(plan.after.line)).not.toThrow();
    }
  });

  it('supports same-machine Couple O:P when no spare machine exists', () => {
    const tightMachineLine: ProductionLine = {
      id: 'tight-btmc',
      name: 'Same-Machine Couple Test',
      style: {
        styleId: 's-btmc',
        name: 'Two Bartack Ops',
        operations: [
          { id: 'bt-1', name: 'Tack Left Spike', smvMin: 0.25, machineType: 'BARTACK', predecessors: [] },
          { id: 'bt-2', name: 'Tack Right Spike', smvMin: 0.25, machineType: 'BARTACK', predecessors: ['bt-1'] },
        ],
      },
      operators: [
        { id: 'w-1', name: 'W-1', skills: { BARTACK: 1.0 } },
        { id: 'w-2', name: 'W-2', skills: { BARTACK: 1.0 } },
      ],
      machines: [
        { id: 'M-BT-01', type: 'BARTACK' },
        { id: 'M-BT-02', type: 'BARTACK' },
      ],
      assignments: [
        { operatorId: 'w-1', operationId: 'bt-1', machineId: 'M-BT-01' },
        { operatorId: 'w-2', operationId: 'bt-2', machineId: 'M-BT-02' },
      ],
      wipCap: 20,
      shiftMinutes: 480,
      dataSource: 'real',
    };

    // Both w-2 absent AND M-BT-02 broken -> only 1 operator (w-1) and 1 Bartack (M-BT-01) left for 2 operations!
    const plan = rebalance(tightMachineLine, [
      { type: 'ABSENT', operatorId: 'w-2' },
      { type: 'MACHINE_DOWN', machineId: 'M-BT-02' },
    ]);

    expect(plan.before.sim.outputPerHour).toBe(0);
    expect(plan.naiveFix.sim.outputPerHour).toBe(0);
    expect(plan.moves.some((m) => m.kind === 'COUPLE' && m.toMachineId === 'M-BT-01')).toBe(true);
    expect(plan.after.sim.outputPerHour).toBeGreaterThan(105);
  });
});
