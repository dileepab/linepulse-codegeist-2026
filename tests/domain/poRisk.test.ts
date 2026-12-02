import { describe, expect, it } from 'vitest';
import {
  addWorkingDays,
  assessPo,
  assessPoRisk,
  createDemoPo,
  workingDaysBetween,
  type ProductionOrder,
} from '../../src/domain';

describe('poRisk', () => {
  it('counts 6 working days between Mon 2026-12-07 and Mon 2026-12-14 (skipping Sunday)', () => {
    expect(workingDaysBetween('2026-12-07', '2026-12-14')).toBe(6);
  });

  it('adds working days accurately across weekdays, Sundays, and Jan 2027 judging dates', () => {
    expect(addWorkingDays('2026-12-07', 3)).toBe('2026-12-10');
    expect(workingDaysBetween('2026-12-07', addWorkingDays('2026-12-07', 3))).toBe(3);

    // Spanning Sunday (Sat Dec 12 -> skips Dec 13 Sun -> Mon Dec 14, Tue Dec 15)
    expect(addWorkingDays('2026-12-12', 3)).toBe('2026-12-16');
    expect(workingDaysBetween('2026-12-12', addWorkingDays('2026-12-12', 3))).toBe(3);

    // Starting on Sunday during Jan 2027 judging (Sun Jan 10 -> Mon, Tue, Wed -> Jan 14)
    expect(addWorkingDays('2027-01-10', 3)).toBe('2027-01-14');
    expect(workingDaysBetween('2027-01-10', '2027-01-14')).toBe(3);
  });

  it('keeps demo PO realistic in Jan 2027: LATE under naive fix (~60 pcs/h), ON_TRACK after LinePulse (89 pcs/h)', () => {
    const today = '2027-01-10';
    const po = createDemoPo(today, 3);
    const naiveRisk = assessPo(po, 59.5, today);
    const rebalancedRisk = assessPo(po, 89, today);

    expect(naiveRisk.status).toBe('LATE');
    expect(rebalancedRisk.status).toBe('ON_TRACK');
    expect(rebalancedRisk.slackHours).toBeGreaterThan(2);
  });

  it('classifies ON_TRACK, AT_RISK, and LATE status boundaries accurately', () => {
    expect(
      assessPoRisk({ remainingQty: 90, outputPerHour: 10, productiveHoursAvailable: 10 }).status
    ).toBe('ON_TRACK'); // 9.0 <= 0.9 * 10
    expect(
      assessPoRisk({ remainingQty: 91, outputPerHour: 10, productiveHoursAvailable: 10 }).status
    ).toBe('AT_RISK'); // 9.1 > 9.0 and <= 10
    expect(
      assessPoRisk({ remainingQty: 101, outputPerHour: 10, productiveHoursAvailable: 10 }).status
    ).toBe('LATE'); // 10.1 > 10
  });

  it('returns LATE and Infinity hoursNeeded when outputPerHour is 0', () => {
    const po: ProductionOrder = {
      id: 'PO-1',
      styleId: 's',
      lineId: 'l',
      quantity: 500,
      completedQty: 100,
      cutoffDate: '2026-12-14',
    };
    const res = assessPo(po, 0, '2026-12-07');
    expect(res.status).toBe('LATE');
    expect(res.hoursNeeded).toBe(Infinity);
  });
});
