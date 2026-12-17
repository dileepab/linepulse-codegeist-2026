/**
 * Pins every number in the README "Verified Simulation & Line-Balancing Benchmarks" table (and
 * CLAIMS.md row 3), so the published 4-tier table cannot drift from the domain.
 *
 * Each row rebalances the line once under its sample disruption (Line A: DEMO_SHOCKS; the three GSD
 * lines: GSD_DEMO_SHOCKS_BY_LINE). The tiers are plan.before (Raw Shock), plan.naiveFix (Naive Swap),
 * plan.supervisorFix (Supervisor Rule) and plan.after (LinePulse); pcs/h and wait % are shown with
 * one decimal, as in the Jira ADF table.
 *
 * The README table itself and the README hero image (docs/linepulse-hero.svg) are read as text and
 * checked against the same numbers and the same Line A demo plan.
 */
/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest';
import readmeMd from '../../README.md?raw';
import heroSvg from '../../docs/linepulse-hero.svg?raw';
import {
  DEMO_SHOCKS,
  GSD_DEMO_SHOCKS_BY_LINE,
  LINE_A,
  LINE_GSD_BODY,
  LINE_GSD_BRA,
  LINE_GSD_BRIEF,
  assessPo,
  createDemoPo,
  rebalance,
  type ProductionLine,
  type ShockEvent,
} from '../../src/domain';

interface ReadmeRow {
  name: string;
  line: ProductionLine;
  shocks: ShockEvent[];
  /** Staffing & Ops column: operators (Mo), operations (SQ), total SMV. */
  operators: number;
  operations: number;
  totalSmv: string;
  /** Raw Shock, Naive Swap, Supervisor Rule, LinePulse (pcs/h). */
  outputPerHour: [number, number, number, number];
  /** Operator Wait column: Supervisor -> LinePulse (%). */
  waitPct: [number, number];
  /** Gain vs Supervisor column, rounded to a whole percent; null where the supervisor rule stalls. */
  gainVsSupervisorPct: number | null;
  /** "+67% vs naive" (Line A only). */
  gainVsNaivePct?: number;
}

function gsdShocks(line: ProductionLine): ShockEvent[] {
  const shocks = GSD_DEMO_SHOCKS_BY_LINE[line.id];
  if (!shocks) {
    throw new Error(`No sample disruption for ${line.id}`);
  }
  return shocks;
}

const README_TABLE: ReadmeRow[] = [
  {
    name: 'Line A',
    line: LINE_A,
    shocks: DEMO_SHOCKS,
    operators: 15,
    operations: 12,
    totalSmv: '5.550',
    outputPerHour: [0.0, 59.4, 89.0, 99.0],
    waitPct: [25.4, 17.4],
    gainVsSupervisorPct: 11,
    gainVsNaivePct: 67,
  },
  {
    name: 'GSD-BRA-01',
    line: LINE_GSD_BRA,
    shocks: gsdShocks(LINE_GSD_BRA),
    operators: 16,
    operations: 14,
    totalSmv: '6.936',
    outputPerHour: [0.0, 0.0, 66.6, 103.3],
    waitPct: [37.6, 8.0],
    gainVsSupervisorPct: 55,
  },
  {
    name: 'GSD-BRIEF-01',
    line: LINE_GSD_BRIEF,
    shocks: gsdShocks(LINE_GSD_BRIEF),
    operators: 8,
    operations: 11,
    totalSmv: '3.002',
    outputPerHour: [0.0, 0.0, 0.0, 118.9],
    waitPct: [92.0, 6.4],
    gainVsSupervisorPct: null,
  },
  {
    name: 'GSD-BODY-01',
    line: LINE_GSD_BODY,
    shocks: gsdShocks(LINE_GSD_BODY),
    operators: 16,
    operations: 16,
    totalSmv: '8.691',
    outputPerHour: [0.0, 0.0, 67.1, 88.6],
    waitPct: [29.0, 10.7],
    gainVsSupervisorPct: 32,
  },
];

/** The value rounds to exactly the digit the README prints. */
function expectReadmeValue(actual: number, readme: number): void {
  expect(actual).toBeCloseTo(readme, 1);
  expect(actual.toFixed(1)).toBe(readme.toFixed(1));
}

describe('README 4-tier benchmark table', () => {
  it.each(README_TABLE.map((row) => [row.name, row] as const))(
    '%s: staffing, pcs/h per tier, operator wait and gain match the README row',
    (_name, row) => {
      const totalSmv = row.line.style.operations.reduce((sum, op) => sum + op.smvMin, 0);
      expect(row.line.operators).toHaveLength(row.operators);
      expect(row.line.style.operations).toHaveLength(row.operations);
      expect(totalSmv.toFixed(3)).toBe(row.totalSmv);

      const plan = rebalance(row.line, row.shocks);
      const tiers = [plan.before, plan.naiveFix, plan.supervisorFix, plan.after];
      tiers.forEach((tier, i) => expectReadmeValue(tier.sim.outputPerHour, row.outputPerHour[i]!));
      expectReadmeValue(plan.supervisorFix.sim.operatorWaitPct, row.waitPct[0]);
      expectReadmeValue(plan.after.sim.operatorWaitPct, row.waitPct[1]);

      if (row.gainVsSupervisorPct === null) {
        expect(plan.outputGainVsSupervisorPct).toBeNull();
      } else {
        expect(plan.outputGainVsSupervisorPct).not.toBeNull();
        expect(Math.round(plan.outputGainVsSupervisorPct!)).toBe(row.gainVsSupervisorPct);
      }
      if (row.gainVsNaivePct !== undefined) {
        expect(plan.outputGainVsNaivePct).not.toBeNull();
        expect(Math.round(plan.outputGainVsNaivePct!)).toBe(row.gainVsNaivePct);
      }
    }
  );

  it('GSD-BRIEF-01: only Couple O:P restarts the line (8 operators on 11 operations)', () => {
    const plan = rebalance(LINE_GSD_BRIEF, gsdShocks(LINE_GSD_BRIEF));
    expect(plan.naiveFix.sim.outputPerHour).toBe(0);
    expect(plan.supervisorFix.sim.outputPerHour).toBe(0);
    expect(plan.after.sim.outputPerHour).toBeGreaterThan(0);
    expect(plan.moves.some((m) => m.kind === 'COUPLE')).toBe(true);
  });
});

/** Numbers in one README table cell, e.g. "`25.4%` → `17.4%`" -> [25.4, 17.4]. */
function cellNumbers(cell: string): number[] {
  return [...cell.matchAll(/\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
}

describe('README.md table text', () => {
  it.each(README_TABLE.map((row) => [row.name, row] as const))(
    '%s: the published row shows the pinned numbers',
    (name, row) => {
      const line = readmeMd.split('\n').find((l) => l.startsWith(`| **\`${name}\`**`));
      expect(line, `README row for ${name}`).toBeDefined();
      // ['', name, staffing, raw, naive, supervisor, linepulse, gain, wait, '']
      const cells = line!.split('|').map((c) => c.trim());
      expect(cells).toHaveLength(10);

      const [operators, operations, smv] = cellNumbers(cells[2]!);
      expect([operators, operations]).toEqual([row.operators, row.operations]);
      expect(smv!.toFixed(3)).toBe(row.totalSmv);
      const tiers = cells.slice(3, 7).map((c) => cellNumbers(c)[0]!.toFixed(1));
      expect(tiers).toEqual(row.outputPerHour.map((v) => v.toFixed(1)));
      expect(cellNumbers(cells[8]!).map((v) => v.toFixed(1))).toEqual(row.waitPct.map((v) => v.toFixed(1)));

      const gain = cellNumbers(cells[7]!);
      if (row.gainVsSupervisorPct === null) {
        expect(gain).toEqual([]);
      } else {
        expect(gain[0]).toBe(row.gainVsSupervisorPct);
        expect(gain[1]).toBe(row.gainVsNaivePct);
      }
    }
  );
});

interface SvgText {
  x: number;
  y: number;
  text: string;
}

interface SvgSeat {
  x: number;
  y: number;
  width: number;
  height: number;
  sq: number;
  status: string;
}

function svgTexts(svg: string): SvgText[] {
  return [...svg.matchAll(/<text x="([\d.]+)" y="([\d.]+)"[^>]*>([^<]*)<\/text>/g)].map((m) => ({
    x: Number(m[1]),
    y: Number(m[2]),
    text: m[3]!.replace(/&quot;/g, '"').replace(/&amp;/g, '&'),
  }));
}

/** U-line seat boxes (44 px tall) with their "SQ n · ..." label and status line. */
function svgSeats(svg: string): SvgSeat[] {
  const texts = svgTexts(svg);
  return [...svg.matchAll(/<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="44"/g)].map((m) => {
    const [x, y, width, height] = [Number(m[1]), Number(m[2]), Number(m[3]), 44];
    const inside = texts.filter((t) => t.x >= x && t.x <= x + width && t.y >= y && t.y <= y + height);
    const label = inside.find((t) => /^SQ \d+ · /.test(t.text));
    expect(label, `seat label inside rect at ${x},${y}`).toBeDefined();
    const status = inside.find((t) => t !== label);
    return { x, y, width, height, sq: Number(label!.text.match(/^SQ (\d+)/)![1]), status: status?.text ?? '' };
  });
}

/** The seat whose box edge the point touches (2 px tolerance). */
function seatAt(seats: SvgSeat[], px: number, py: number): SvgSeat {
  const seat = seats.find(
    (s) => px >= s.x && px <= s.x + s.width && py >= s.y - 2 && py <= s.y + s.height + 2
  );
  expect(seat, `seat at ${px},${py}`).toBeDefined();
  return seat!;
}

describe('README hero image (docs/linepulse-hero.svg) matches the Line A demo plan', () => {
  const plan = rebalance(LINE_A, DEMO_SHOCKS);
  const texts = svgTexts(heroSvg).map((t) => t.text);
  const opBySq = new Map(LINE_A.style.operations.map((op) => [op.seqNo, op]));
  const coupled = plan.after.line.assignments.filter((a) => (a.share ?? 1) < 1);

  it('shows the same tier outputs, gains and PO status as the domain', () => {
    const monday = '2026-12-07';
    const po = createDemoPo(monday, 3);
    const status = (pcsPerHour: number) => assessPo(po, pcsPerHour, monday).status;
    const pcs = (v: number) => v.toFixed(1);

    expect(texts).toContain(`Raw Shock: ${pcs(plan.before.sim.outputPerHour)} pcs/h (Line Stalled)`);
    expect(texts).toContain(
      `Naive Machine Swap: ${pcs(plan.naiveFix.sim.outputPerHour)} pcs/h (${status(plan.naiveFix.sim.outputPerHour)})`
    );
    expect(texts).toContain(`Supervisor Rule of Thumb: ${pcs(plan.supervisorFix.sim.outputPerHour)} pcs/h`);
    expect(texts).toContain(
      `LinePulse Rebalance: ${pcs(plan.after.sim.outputPerHour)} pcs/h (${status(plan.after.sim.outputPerHour)})`
    );
    expect(texts).toContain(
      `Line A: +${Math.round(plan.outputGainVsSupervisorPct!)}% vs Supervisor Rule · +${Math.round(plan.outputGainVsNaivePct!)}% vs Naive`
    );
    const gsd = [LINE_GSD_BRA, LINE_GSD_BRIEF, LINE_GSD_BODY].map((line) =>
      pcs(rebalance(line, gsdShocks(line)).after.sim.outputPerHour)
    );
    expect(texts).toContain(`Bra: ${gsd[0]}/h · Brief: ${gsd[1]}/h · Body: ${gsd[2]}/h`);
  });

  it('labels each "Couple" seat with the share the plan gives that operator there', () => {
    const coupleSeats = svgSeats(heroSvg).filter((s) => /Couple/.test(s.status));
    expect(coupleSeats.length).toBeGreaterThan(0);
    for (const seat of coupleSeats) {
      const pct = Number(seat.status.match(/(\d+)%/)![1]);
      const op = opBySq.get(seat.sq)!;
      const shares = coupled.filter((a) => a.operationId === op.id).map((a) => Math.round(a.share! * 100));
      expect(shares, `SQ ${seat.sq} "${seat.status}"`).toContain(pct);
    }
  });

  it('draws the Couple O:P walking arc between two seats that one operator shares, with its bundle size', () => {
    const arc = heroSvg.match(/<!-- Coupled Walking Arc -->\s*<path d="([^"]+)"/);
    expect(arc).not.toBeNull();
    const pts = cellNumbers(arc![1]!);
    const seats = svgSeats(heroSvg);
    const from = seatAt(seats, pts[0]!, pts[1]!);
    const to = seatAt(seats, pts[pts.length - 2]!, pts[pts.length - 1]!);
    const fromOp = opBySq.get(from.sq)!;
    const toOp = opBySq.get(to.sq)!;

    const operatorId = coupled.find(
      (a) =>
        a.operationId === fromOp.id &&
        coupled.some((b) => b.operatorId === a.operatorId && b.operationId === toOp.id)
    )?.operatorId;
    expect(operatorId, `one operator coupled across SQ ${from.sq} and SQ ${to.sq}`).toBeDefined();

    // Same bundle rule as the U-line seat card: pieces sewn in the operator's share of a 10-minute cycle.
    const operator = LINE_A.operators.find((o) => o.id === operatorId)!;
    const bundle = (opId: string) => {
      const op = LINE_A.style.operations.find((o) => o.id === opId)!;
      const share = coupled.find((a) => a.operatorId === operatorId && a.operationId === opId)!.share!;
      const raw = Math.max(1, Math.round((share * 10 * (operator.skills[op.machineType] ?? 1)) / op.smvMin));
      return Math.min(LINE_A.wipCap, raw);
    };
    const pill = texts.find((t) => /^Sew ~\d+ pcs → switch/.test(t));
    expect(pill).toBeDefined();
    expect([bundle(fromOp.id), bundle(toOp.id)]).toContain(Number(pill!.match(/~(\d+)/)![1]));
  });
});
