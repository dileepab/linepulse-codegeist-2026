export const CURRENCY_OPTIONS = [
  { code: 'USD', label: 'USD ($) · Global FOB' },
  { code: 'EUR', label: 'EUR (€) · Europe' },
  { code: 'VND', label: 'VND (₫) · Vietnam' },
  { code: 'BDT', label: 'BDT (৳) · Bangladesh' },
  { code: 'INR', label: 'INR (₹) · India' },
  { code: 'LKR', label: 'LKR (Rs.) · Sri Lanka' },
  { code: 'MXN', label: 'MXN (MX$) · Mexico' },
];

const USD_FX_RATES = {
  USD: 1,
  EUR: 0.92,
  VND: 25400,
  BDT: 120,
  INR: 84.5,
  MXN: 20.2,
};

export function riskBadgeClass(status) {
  if (status === 'ON_TRACK') return 'lp-badge lp-badge-green';
  if (status === 'AT_RISK') return 'lp-badge lp-badge-amber';
  return 'lp-badge lp-badge-red';
}

export function formatMoney(amountLkr, currency, fxLkrPerUsd) {
  if (amountLkr === null || amountLkr === undefined || !Number.isFinite(amountLkr)) return '—';
  if (currency === 'LKR') {
    return `LKR ${Math.round(amountLkr).toLocaleString('en-US')}`;
  }
  const usd = amountLkr / (fxLkrPerUsd || 300);
  const rate = USD_FX_RATES[currency] ?? 1;
  const val = usd * rate;
  switch (currency) {
    case 'VND':
      return `₫${Math.round(val).toLocaleString('en-US')}`;
    case 'BDT':
      return Math.abs(val) < 20 && val !== 0
        ? `৳${val.toFixed(1)}`
        : `৳${Math.round(val).toLocaleString('en-US')}`;
    case 'EUR':
      return `€${val.toFixed(2)}`;
    case 'INR':
      return `₹${val.toFixed(2)}`;
    case 'MXN':
      return `MX$${val.toFixed(2)}`;
    case 'USD':
    default:
      return `$${val.toFixed(2)}`;
  }
}

/**
 * Splits MACHINE_DOWN shocks into full-shift breakdowns and short stoppages (e.g. a timed
 * "down for 45 min" ticket), returning stoppage minutes per machine. Mirrors the domain rule in
 * applyShocks: a shock without durationMin lasts the whole shift, windows are clipped to the shift
 * and merged per machine, and a machine down for the whole shift is a breakdown.
 */
export function splitMachineDowntime(shocks, shiftMinutes = 480) {
  const windowsByMachine = new Map();
  for (const s of shocks || []) {
    if (!s || s.type !== 'MACHINE_DOWN') continue;
    const fromMin = Number(s.fromMinute) || 0;
    const rawDur = s.durationMin === undefined || s.durationMin === null ? NaN : Number(s.durationMin);
    const durMin = Number.isFinite(rawDur) ? rawDur : shiftMinutes;
    const start = Math.max(0, fromMin);
    const end = Math.min(shiftMinutes, Math.max(start, fromMin + durMin));
    const list = windowsByMachine.get(s.machineId) || [];
    if (end > start) list.push([start, end]);
    windowsByMachine.set(s.machineId, list);
  }
  const fullDown = new Set();
  const stopMin = new Map();
  for (const [machineId, windows] of windowsByMachine.entries()) {
    if (windows.length === 0) continue;
    windows.sort((a, b) => a[0] - b[0]);
    let total = 0;
    let [curStart, curEnd] = windows[0];
    for (const [st, en] of windows.slice(1)) {
      if (st <= curEnd) {
        curEnd = Math.max(curEnd, en);
      } else {
        total += curEnd - curStart;
        [curStart, curEnd] = [st, en];
      }
    }
    total += curEnd - curStart;
    if (total >= shiftMinutes) {
      fullDown.add(machineId);
    } else if (total > 0) {
      stopMin.set(machineId, total);
    }
  }
  return { fullDown, stopMin };
}
