import type { ProductionOrder } from './types';

export type PoRiskStatus = 'ON_TRACK' | 'AT_RISK' | 'LATE';

export interface PoRiskResult {
  hoursNeeded: number;
  slackHours: number;
  status: PoRiskStatus;
}

function parseUtcDate(dateStr: string): Date {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!));
}

/**
 * Counts working days from startDate (inclusive) to cutoffDate (exclusive) in UTC.
 * Default workDays: Mon–Sat ([1, 2, 3, 4, 5, 6]).
 */
export function workingDaysBetween(
  startDate: string,
  cutoffDate: string,
  workDays: number[] = [1, 2, 3, 4, 5, 6]
): number {
  const allowed = new Set(workDays);
  const start = parseUtcDate(startDate);
  const end = parseUtcDate(cutoffDate);
  let count = 0;

  for (let cur = new Date(start.getTime()); cur < end; cur.setUTCDate(cur.getUTCDate() + 1)) {
    if (allowed.has(cur.getUTCDay())) {
      count += 1;
    }
  }
  return count;
}

/**
 * Advances startDate by `workingDays` working days in UTC such that
 * `workingDaysBetween(startDate, addWorkingDays(startDate, n)) === n`.
 */
export function addWorkingDays(
  startDate: string,
  workingDays: number,
  workDays: number[] = [1, 2, 3, 4, 5, 6]
): string {
  const allowed = new Set(workDays);
  if (allowed.size === 0 || workingDays <= 0) {
    return startDate;
  }
  const cur = parseUtcDate(startDate);
  let counted = 0;
  while (counted < workingDays) {
    if (allowed.has(cur.getUTCDay())) {
      counted += 1;
    }
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return cur.toISOString().slice(0, 10);
}

/** Evaluates vessel-cutoff risk from remaining quantity, hourly output rate, and available hours. */
export function assessPoRisk(params: {
  remainingQty: number;
  outputPerHour: number;
  productiveHoursAvailable: number;
}): PoRiskResult {
  const { remainingQty, outputPerHour, productiveHoursAvailable } = params;
  if (remainingQty <= 0) {
    return {
      hoursNeeded: 0,
      slackHours: productiveHoursAvailable,
      status: 'ON_TRACK',
    };
  }
  if (outputPerHour <= 0) {
    return {
      hoursNeeded: Infinity,
      slackHours: -Infinity,
      status: 'LATE',
    };
  }

  const hoursNeeded = remainingQty / outputPerHour;
  const slackHours = productiveHoursAvailable - hoursNeeded;

  let status: PoRiskStatus = 'ON_TRACK';
  if (hoursNeeded > productiveHoursAvailable) {
    status = 'LATE';
  } else if (hoursNeeded > 0.9 * productiveHoursAvailable) {
    status = 'AT_RISK';
  }

  return { hoursNeeded, slackHours, status };
}

/** Assesses vessel-cutoff risk for a ProductionOrder starting from todayDate. */
export function assessPo(
  po: ProductionOrder,
  outputPerHour: number,
  todayDate: string,
  shiftHoursPerDay = 8
): PoRiskResult {
  const remainingQty = Math.max(0, po.quantity - po.completedQty);
  const days = workingDaysBetween(todayDate, po.cutoffDate);
  const productiveHoursAvailable = days * shiftHoursPerDay;
  return assessPoRisk({ remainingQty, outputPerHour, productiveHoursAvailable });
}
