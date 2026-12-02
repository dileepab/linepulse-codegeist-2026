import { describe, expect, it } from 'vitest';
import { assessPo, assessPoRisk, workingDaysBetween, type ProductionOrder } from '../../src/domain';

describe('poRisk', () => {
  it('counts 6 working days between Mon 2026-12-07 and Mon 2026-12-14 (skipping Sunday)', () => {
    expect(workingDaysBetween('2026-12-07', '2026-12-14')).toBe(6);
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
