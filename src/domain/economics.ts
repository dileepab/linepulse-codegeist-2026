import type { SimulationResult } from './simulator';
import type { Currency, ProductionLine } from './types';

export interface PayrollConfig {
  dailyBasePayLKR: number;
  attendanceBonusPerDayLKR: number;
  teamIncentivePerPieceLKR: number;
  targetPiecesPerShift: number;
  overheadPerShiftLKR: number;
  fxLkrPerUsd: number;
  fobPricePerPieceUSD: number;
}

/**
 * Representative payroll and costing defaults for demonstration; configurable per plant
 * and not real factory figures.
 */
export const REPRESENTATIVE_PAYROLL: PayrollConfig = {
  dailyBasePayLKR: 2000,
  attendanceBonusPerDayLKR: 200,
  teamIncentivePerPieceLKR: 5,
  targetPiecesPerShift: 650,
  overheadPerShiftLKR: 60000,
  fxLkrPerUsd: 300,
  fobPricePerPieceUSD: 4.5,
};

export interface OperatorLedgerRow {
  operatorId: string;
  basePayLKR: number;
  attendanceBonusLKR: number;
  teamBonusLKR: number;
  totalLKR: number;
}

export interface ShiftEconomics {
  output: number;
  labourCostLKR: number;
  teamIncentivePoolLKR: number;
  costPerMinuteLKR: number;
  labourCostPerPieceLKR: number | null;
  revenueUSD: number;
  ledger: OperatorLedgerRow[];
}

export interface EconomicsComparison {
  extraPieces: number;
  extraRevenueUSD: number;
  labourCostPerPieceDeltaLKR: number | null;
  extraIncentivePerOperatorLKR: number;
}

export const SUPPORTED_CURRENCIES: readonly Currency[] = [
  'USD',
  'EUR',
  'VND',
  'BDT',
  'INR',
  'LKR',
  'MXN',
];

/** Representative FX multipliers per 1 USD for global apparel manufacturing hubs (LKR uses PayrollConfig.fxLkrPerUsd). */
export const USD_FX_RATES: Record<Exclude<Currency, 'LKR'>, number> = {
  USD: 1,
  EUR: 0.92,
  VND: 25400,
  BDT: 120,
  INR: 84.5,
  MXN: 20.2,
};

export function isSupportedCurrency(value: string | undefined | null): value is Currency {
  return Boolean(value && (SUPPORTED_CURRENCIES as readonly string[]).includes(value));
}

/** Converts an LKR amount into the requested display currency. */
export function toCurrency(amountLKR: number, currency: Currency, fxLkrPerUsd: number): number {
  if (currency === 'LKR') {
    return amountLKR;
  }
  const usd = amountLKR / fxLkrPerUsd;
  return usd * USD_FX_RATES[currency];
}

/** Formats an LKR-denominated amount into a human-readable global currency string. */
export function formatCurrencyAmount(
  amountLKR: number | null | undefined,
  currency: Currency,
  fxLkrPerUsd: number
): string {
  if (amountLKR === null || amountLKR === undefined || !Number.isFinite(amountLKR)) {
    return '—';
  }
  const converted = toCurrency(amountLKR, currency, fxLkrPerUsd);
  switch (currency) {
    case 'LKR':
      return `LKR ${Math.round(converted)}`;
    case 'VND':
      return `₫${Math.round(converted).toLocaleString('en-US')}`;
    case 'BDT':
      return Math.abs(converted) < 20 && converted !== 0
        ? `৳${converted.toFixed(1)}`
        : `৳${Math.round(converted).toLocaleString('en-US')}`;
    case 'EUR':
      return `€${converted.toFixed(2)}`;
    case 'INR':
      return `₹${converted.toFixed(2)}`;
    case 'MXN':
      return `MX$${converted.toFixed(2)}`;
    case 'USD':
    default:
      return `$${converted.toFixed(2)}`;
  }
}

/**
 * Computes shift labour cost, CPM, unit labour cost, FOB revenue, and an exact
 * cent-rounded operator bonus ledger.
 */
export function computeShiftEconomics(
  line: ProductionLine,
  sim: SimulationResult,
  presentOperatorIds: Set<string>,
  cfg: PayrollConfig = REPRESENTATIVE_PAYROLL
): ShiftEconomics {
  const presentIds = line.operators
    .filter((op) => presentOperatorIds.has(op.id))
    .map((op) => op.id);
  const presentCount = presentIds.length;
  const output = sim.totalOutput;

  const teamIncentivePoolLKR =
    Math.max(0, output - cfg.targetPiecesPerShift) * cfg.teamIncentivePerPieceLKR;
  const fixedPayPerOp = cfg.dailyBasePayLKR + cfg.attendanceBonusPerDayLKR;
  const labourCostLKR = presentCount * fixedPayPerOp + teamIncentivePoolLKR;
  const denomMinutes = presentCount * line.shiftMinutes;
  const costPerMinuteLKR = denomMinutes > 0 ? (labourCostLKR + cfg.overheadPerShiftLKR) / denomMinutes : 0;
  const labourCostPerPieceLKR = output > 0 ? labourCostLKR / output : null;
  const revenueUSD = output * cfg.fobPricePerPieceUSD;

  const poolCents = Math.round(teamIncentivePoolLKR * 100);
  const baseShareCents = presentCount > 0 ? Math.floor(poolCents / presentCount) : 0;
  const remainderCents = presentCount > 0 ? poolCents - baseShareCents * presentCount : 0;

  const ledger: OperatorLedgerRow[] = presentIds.map((operatorId, idx) => {
    const cents = baseShareCents + (idx < remainderCents ? 1 : 0);
    const teamBonusLKR = cents / 100;
    return {
      operatorId,
      basePayLKR: cfg.dailyBasePayLKR,
      attendanceBonusLKR: cfg.attendanceBonusPerDayLKR,
      teamBonusLKR,
      totalLKR: fixedPayPerOp + teamBonusLKR,
    };
  });

  return {
    output,
    labourCostLKR,
    teamIncentivePoolLKR,
    costPerMinuteLKR,
    labourCostPerPieceLKR,
    revenueUSD,
    ledger,
  };
}

/** Summarizes economic gains between before and after shift runs. */
export function compareEconomics(before: ShiftEconomics, after: ShiftEconomics): EconomicsComparison {
  const extraPieces = after.output - before.output;
  const extraRevenueUSD = after.revenueUSD - before.revenueUSD;
  const labourCostPerPieceDeltaLKR =
    before.labourCostPerPieceLKR !== null && after.labourCostPerPieceLKR !== null
      ? after.labourCostPerPieceLKR - before.labourCostPerPieceLKR
      : null;

  const beforeAvgIncentive =
    before.ledger.length > 0 ? before.teamIncentivePoolLKR / before.ledger.length : 0;
  const afterAvgIncentive =
    after.ledger.length > 0 ? after.teamIncentivePoolLKR / after.ledger.length : 0;

  return {
    extraPieces,
    extraRevenueUSD,
    labourCostPerPieceDeltaLKR,
    extraIncentivePerOperatorLKR: afterAvgIncentive - beforeAvgIncentive,
  };
}
