// Savings estimator — pure, testable logic for the Carrier Audit sales page.
// No claim is made about a typical saving. The visitor enters THEIR OWN
// assumed discrepancy rate. The 43% / 11% / 15% audit figures are shown
// separately on the page as research findings, not as a saving rate.
export function estimateSavings(annualSpendGBP, assumedRatePct) {
  const spend = Number(annualSpendGBP);
  const rate = Number(assumedRatePct);
  if (!Number.isFinite(spend) || spend < 0) throw new Error('Annual parcel spend must be a number of 0 or more.');
  if (!Number.isFinite(rate) || rate < 0 || rate > 100) throw new Error('Assumed rate must be between 0 and 100.');
  const candidate = Math.round(spend * rate / 100 * 100) / 100;
  return { annualSpendGBP: spend, assumedRatePct: rate, candidateAmountGBP: candidate };
}

export function formatGBP(n) {
  return new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP', maximumFractionDigits: 0 }).format(n);
}
