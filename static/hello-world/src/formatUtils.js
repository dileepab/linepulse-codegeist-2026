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
