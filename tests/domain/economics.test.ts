import { describe, expect, it } from 'vitest';
import {
  DEMO_SHOCKS,
  LINE_A,
  REPRESENTATIVE_PAYROLL,
  applyShocks,
  compareEconomics,
  computeShiftEconomics,
  rebalance,
  toCurrency,
  type PayrollConfig,
  type ProductionLine,
  type SimulationResult,
} from '../../src/domain';

describe('economics', () => {
  const miniLine: ProductionLine = {
    id: 'mini',
    name: 'Mini',
    style: {
      styleId: 's',
      name: 'S',
      operations: [{ id: 'op1', name: 'Op 1', smvMin: 1, machineType: 'SNLS', predecessors: [] }],
    },
    operators: [
      { id: 'o1', name: 'O1', skills: { SNLS: 1 } },
      { id: 'o2', name: 'O2', skills: { SNLS: 1 } },
      { id: 'o3', name: 'O3', skills: { SNLS: 1 } },
    ],
    machines: [
      { id: 'm1', type: 'SNLS' },
      { id: 'm2', type: 'SNLS' },
      { id: 'm3', type: 'SNLS' },
    ],
    assignments: [],
    wipCap: 10,
    shiftMinutes: 100,
    dataSource: 'representative',
  };

  const makeSim = (totalOutput: number): SimulationResult => ({
    totalOutput,
    outputPerHour: totalOutput / (miniLine.shiftMinutes / 60),
    stations: [],
    operations: [],
    operatorWaitPct: 0,
    lineEfficiencyPct: 0,
    unstaffedOperationIds: [],
    idleOperatorIds: [],
    bottleneckOperationId: 'op1',
  });

  const cfg: PayrollConfig = {
    dailyBasePayLKR: 1000,
    attendanceBonusPerDayLKR: 200,
    teamIncentivePerPieceLKR: 10,
    targetPiecesPerShift: 50,
    overheadPerShiftLKR: 2400,
    fxLkrPerUsd: 300,
    fobPricePerPieceUSD: 5,
  };

  it('computes hand-verified CPM, labour cost, and 0 incentive pool below target', () => {
    const present = new Set(['o1', 'o2', 'o3']);
    const econ = computeShiftEconomics(miniLine, makeSim(40), present, cfg);

    expect(econ.teamIncentivePoolLKR).toBe(0);
    expect(econ.labourCostLKR).toBe(3 * 1200);
    expect(econ.costPerMinuteLKR).toBeCloseTo((3600 + 2400) / (3 * 100), 6);
    expect(econ.labourCostPerPieceLKR).toBeCloseTo(3600 / 40, 6);
    expect(econ.revenueUSD).toBe(200);
    expect(econ.ledger.reduce((s, r) => s + r.teamBonusLKR, 0)).toBe(0);
  });

  it('splits the incentive pool across present operators with exact cent remainder matching', () => {
    const present = new Set(['o1', 'o2', 'o3']);
    // 1 piece over target => 10 LKR split across 3 operators => 3.34 + 3.33 + 3.33 = 10.00
    const econ = computeShiftEconomics(miniLine, makeSim(51), present, cfg);

    expect(econ.teamIncentivePoolLKR).toBe(10);
    expect(econ.ledger.map((r) => r.teamBonusLKR)).toEqual([3.34, 3.33, 3.33]);
    const ledgerSum = econ.ledger.reduce((s, r) => s + r.teamBonusLKR, 0);
    expect(Math.round(ledgerSum * 100)).toBe(Math.round(econ.teamIncentivePoolLKR * 100));
  });

  it('converts and formats global apparel hub currencies cleanly (USD, EUR, VND, BDT, INR, LKR, MXN)', () => {
    expect(toCurrency(3000, 'LKR', 300)).toBe(3000);
    expect(toCurrency(3000, 'USD', 300)).toBe(10);
    expect(toCurrency(3000, 'EUR', 300)).toBeCloseTo(9.2, 5);
    expect(toCurrency(3000, 'VND', 300)).toBe(254000);
    expect(toCurrency(3000, 'BDT', 300)).toBe(1200);
    expect(toCurrency(3000, 'INR', 300)).toBeCloseTo(845, 5);
    expect(toCurrency(3000, 'MXN', 300)).toBeCloseTo(202, 5);
  });

  it('returns null labourCostPerPieceLKR when output is 0', () => {
    const present = new Set(['o1', 'o2', 'o3']);
    const econ = computeShiftEconomics(miniLine, makeSim(0), present, cfg);
    expect(econ.labourCostPerPieceLKR).toBeNull();
  });

  it('shows positive extraPieces when comparing before and after demo rebalance', () => {
    const plan = rebalance(LINE_A, DEMO_SHOCKS);
    const present = applyShocks(LINE_A, DEMO_SHOCKS).presentOperatorIds;
    const beforeEcon = computeShiftEconomics(LINE_A, plan.before.sim, present, REPRESENTATIVE_PAYROLL);
    const afterEcon = computeShiftEconomics(
      plan.after.line,
      plan.after.sim,
      present,
      REPRESENTATIVE_PAYROLL
    );
    const diff = compareEconomics(beforeEcon, afterEcon);

    expect(diff.extraPieces).toBeGreaterThan(0);
    expect(diff.extraRevenueUSD).toBeGreaterThan(0);
    expect(diff.labourCostPerPieceDeltaLKR).toBeNull();
  });
});
