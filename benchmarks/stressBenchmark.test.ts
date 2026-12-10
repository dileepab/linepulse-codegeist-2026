/**
 * 428-scenario absence stress benchmark (`npm run benchmark`).
 *
 * For each of the four shipped lines, every single-operator absence and every
 * two-operator absence is simulated. For each scenario the benchmark compares
 * the realistic supervisor rule of thumb (whole-operator moves only) with the
 * LinePulse rebalance on identical SMVs, skills and machines.
 *
 * It prints the per-line results as a Markdown table (the source of
 * `benchmarks/RESULTS.md`) and asserts the headline numbers published in the
 * README, CLAIMS.md and on Devpost, so they cannot silently drift.
 */
import { describe, expect, it } from 'vitest';
import {
  LINE_A,
  LINE_GSD_BODY,
  LINE_GSD_BRA,
  LINE_GSD_BRIEF,
  rebalance,
  type ProductionLine,
  type ShockEvent,
} from '../src/domain';

interface LineResult {
  name: string;
  operators: number;
  singles: number;
  pairs: number;
  scenarios: number;
  worseThanSupervisor: number;
  supervisorStalls: number;
  linePulseStalls: number;
  medianGainVsSupervisorPct: number | null;
  minGainVsSupervisorPct: number | null;
  maxGainVsSupervisorPct: number | null;
}

const LINES: Array<[string, ProductionLine]> = [
  ['Line A', LINE_A],
  ['GSD-BRA-01', LINE_GSD_BRA],
  ['GSD-BRIEF-01', LINE_GSD_BRIEF],
  ['GSD-BODY-01', LINE_GSD_BODY],
];

const EPS = 1e-9;

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function absenceScenarios(line: ProductionLine): { singles: ShockEvent[][]; pairs: ShockEvent[][] } {
  const ids = line.operators.map((o) => o.id);
  const singles = ids.map((id) => [{ type: 'ABSENT', operatorId: id } as ShockEvent]);
  const pairs: ShockEvent[][] = [];
  for (let i = 0; i < ids.length; i += 1) {
    for (let j = i + 1; j < ids.length; j += 1) {
      pairs.push([
        { type: 'ABSENT', operatorId: ids[i] } as ShockEvent,
        { type: 'ABSENT', operatorId: ids[j] } as ShockEvent,
      ]);
    }
  }
  return { singles, pairs };
}

function runLine(name: string, line: ProductionLine): LineResult {
  const { singles, pairs } = absenceScenarios(line);
  let worseThanSupervisor = 0;
  let supervisorStalls = 0;
  let linePulseStalls = 0;
  const gains: number[] = [];

  for (const shocks of [...singles, ...pairs]) {
    const plan = rebalance(line, shocks);
    const supervisor = plan.supervisorFix.sim.outputPerHour;
    const linePulse = plan.after.sim.outputPerHour;
    if (linePulse < supervisor - EPS) worseThanSupervisor += 1;
    if (supervisor <= EPS) supervisorStalls += 1;
    if (linePulse <= EPS) linePulseStalls += 1;
    if (plan.outputGainVsSupervisorPct !== null) gains.push(plan.outputGainVsSupervisorPct);
  }

  return {
    name,
    operators: line.operators.length,
    singles: singles.length,
    pairs: pairs.length,
    scenarios: singles.length + pairs.length,
    worseThanSupervisor,
    supervisorStalls,
    linePulseStalls,
    medianGainVsSupervisorPct: median(gains),
    minGainVsSupervisorPct: gains.length ? Math.min(...gains) : null,
    maxGainVsSupervisorPct: gains.length ? Math.max(...gains) : null,
  };
}

function pct(value: number | null): string {
  return value === null ? 'n/a (supervisor always stalls)' : `${value >= 0 ? '+' : ''}${value.toFixed(1)}%`;
}

function toMarkdown(results: LineResult[]): string {
  const rows = results.map(
    (r) =>
      `| ${r.name} | ${r.operators} | ${r.singles} + ${r.pairs} = ${r.scenarios} | ${r.worseThanSupervisor} | ` +
      `${r.supervisorStalls} | ${r.linePulseStalls} | ${pct(r.medianGainVsSupervisorPct)} | ` +
      `${pct(r.minGainVsSupervisorPct)} to ${pct(r.maxGainVsSupervisorPct)} |`
  );
  const total = results.reduce(
    (acc, r) => ({
      scenarios: acc.scenarios + r.scenarios,
      worse: acc.worse + r.worseThanSupervisor,
      supStalls: acc.supStalls + r.supervisorStalls,
      lpStalls: acc.lpStalls + r.linePulseStalls,
    }),
    { scenarios: 0, worse: 0, supStalls: 0, lpStalls: 0 }
  );
  return [
    '| Line | Operators | Scenarios (1 absent + 2 absent) | LinePulse worse than supervisor | Supervisor stalls at 0 pcs/h | LinePulse stalls at 0 pcs/h | Median gain vs supervisor (where it runs) | Gain range |',
    '| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |',
    ...rows,
    `| **Total** | | **${total.scenarios}** | **${total.worse}** | **${total.supStalls}** | **${total.lpStalls}** | | |`,
  ].join('\n');
}

describe('428-scenario absence stress benchmark', () => {
  const results = LINES.map(([name, line]) => runLine(name, line));

  it('prints the results table', () => {
    // tsconfig has no Node/DOM lib, so reach the runtime console through globalThis.
    (globalThis as unknown as { console: { log: (text: string) => void } }).console.log(
      `\n${toMarkdown(results)}\n`
    );
    expect(results).toHaveLength(4);
  });

  it('covers 428 scenarios in total', () => {
    expect(results.reduce((n, r) => n + r.scenarios, 0)).toBe(428);
  });

  it('never recommends a plan that simulates worse than the supervisor rule', () => {
    for (const r of results) expect(r.worseThanSupervisor).toBe(0);
  });

  it('matches the published headline numbers (146 supervisor stalls; median gains +39%, +55%, +49%)', () => {
    const byName = Object.fromEntries(results.map((r) => [r.name, r]));
    expect(results.reduce((n, r) => n + r.supervisorStalls, 0)).toBe(146);
    expect(Math.round(byName['Line A']!.medianGainVsSupervisorPct!)).toBe(39);
    expect(Math.round(byName['GSD-BRA-01']!.medianGainVsSupervisorPct!)).toBe(55);
    expect(Math.round(byName['GSD-BODY-01']!.medianGainVsSupervisorPct!)).toBe(49);
  });

  it('only stalls at 0 pcs/h where the supervisor rule stalls too (16 of 428)', () => {
    expect(results.reduce((n, r) => n + r.linePulseStalls, 0)).toBe(16);
    for (const r of results) expect(r.linePulseStalls).toBeLessThanOrEqual(r.supervisorStalls);
  });
});
