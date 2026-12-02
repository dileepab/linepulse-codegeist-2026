export function riskBadgeClass(status) {
  if (status === 'ON_TRACK') return 'lp-badge lp-badge-green';
  if (status === 'AT_RISK') return 'lp-badge lp-badge-amber';
  return 'lp-badge lp-badge-red';
}

export function formatMoney(amountLkr, currency, fxLkrPerUsd) {
  if (amountLkr === null || amountLkr === undefined) return '—';
  if (currency === 'LKR') {
    return `LKR ${Math.round(amountLkr).toLocaleString()}`;
  }
  return `$${(amountLkr / fxLkrPerUsd).toFixed(2)}`;
}
