/** Deterministic invoice reconciliation rules for the CarrierAudit prototype. */
export function parseCsv(text) {
  const line = String(text).split(/\r?\n/, 1)[0] || '';
  const delimiter = (line.match(/;/g) || []).length > (line.match(/,/g) || []).length ? ';' : ',';
  const matrix = []; let row = []; let cell = ''; let quoted = false;
  for (let i = 0; i < String(text).length; i++) {
    const c = String(text)[i];
    if (c === '"') { if (quoted && String(text)[i + 1] === '"') { cell += '"'; i++; } else quoted = !quoted; }
    else if (c === delimiter && !quoted) { row.push(cell.trim()); cell = ''; }
    else if ((c === '\n' || c === '\r') && !quoted) { if (c === '\r' && String(text)[i + 1] === '\n') i++; row.push(cell.trim()); if (row.some(v => v !== '')) matrix.push(row); row = []; cell = ''; }
    else cell += c;
  }
  row.push(cell.trim()); if (row.some(v => v !== '')) matrix.push(row);
  if (matrix.length < 2) return [];
  const headers = matrix[0].map(v => v.replace(/^\uFEFF/, '').trim());
  return matrix.slice(1).map(values => Object.fromEntries(headers.map((h, i) => [h, values[i] ?? ''])));
}
export function parseNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  let s = String(value ?? '').trim().replace(/[€£$\s]/g, ''); if (!s) return 0;
  if (s.includes(',') && s.includes('.')) s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else if (s.includes(',')) s = s.replace(',', '.');
  const n = Number(s); return Number.isFinite(n) ? n : 0;
}
const round = n => Math.round((n + Number.EPSILON) * 100) / 100;
const truthy = v => ['1','true','yes','y','si','sì'].includes(String(v ?? '').trim().toLowerCase());
/** Currencies the rules can reconcile. Every figure in one audit must be in the one chosen currency: nothing is ever converted. */
export const CURRENCIES = { EUR: '€', GBP: '£', USD: '$', CHF: 'CHF ', SEK: 'SEK ', NOK: 'NOK ', DKK: 'DKK ', PLN: 'PLN ' };
export const WEIGHT_UNITS = ['kg', 'lb'];
const first = (row, names) => { for (const n of names) if (row[n] !== undefined) return row[n]; return undefined; };
/** Accepted CSV headers, in priority order. Legacy *_eur and *_kg headers are accepted when the audit uses EUR and kg. */
export function fieldNames(currency = 'EUR', weightUnit = 'kg') {
  const c = String(currency).toLowerCase(), u = weightUnit;
  return {
    invoice: {
      billedWeight: [`billed_weight_${u}`, 'billed_weight', 'chargeable_weight'],
      base: [`base_charge_${c}`, 'base_charge', 'net_amount', 'amount'],
      fuel: [`fuel_surcharge_${c}`, 'fuel_surcharge'],
      remote: [`remote_surcharge_${c}`, 'remote_surcharge'],
      other: [`other_surcharge_${c}`, 'other_surcharge'],
      total: [`total_charge_${c}`, 'total_charge', 'total_net', 'amount']
    },
    shipment: { actualWeight: [`actual_weight_${u}`, 'actual_weight', 'manifest_weight'] },
    tariff: {
      included: [`included_weight_${u}`, 'included_weight'],
      baseRate: [`base_rate_${c}`, 'base_rate'],
      extraRate: [`extra_${u}_rate_${c}`, `extra_${u}_rate`, 'extra_weight_rate'],
      fuelPct: ['fuel_pct', 'fuel_percent'],
      remoteFee: [`remote_fee_${c}`, 'remote_fee'],
      tolerance: [`tolerance_${c}`, 'tolerance']
    }
  };
}
/** Header problems that would otherwise make a check silently do nothing. */
export function checkColumns({ invoices = [], shipments = [], tariffs = [] }, currency = 'EUR', weightUnit = 'kg') {
  const f = fieldNames(currency, weightUnit); const out = [];
  const has = (rows, names) => rows.length === 0 || rows.some(r => first(r, names) !== undefined);
  const need = (rows, group, key, label, level) => { if (!has(rows, f[group][key])) out.push({ level, message: `${label} column not found. Accepted headers: ${f[group][key].join(', ')}.` }); };
  need(invoices, 'invoice', 'total', 'Invoice total', 'error');
  need(invoices, 'invoice', 'billedWeight', 'Invoice billed weight', 'warning');
  need(shipments, 'shipment', 'actualWeight', 'Manifest weight', 'warning');
  need(tariffs, 'tariff', 'baseRate', 'Tariff base rate', 'error');
  need(tariffs, 'tariff', 'included', 'Tariff included weight', 'warning');
  need(tariffs, 'tariff', 'extraRate', 'Tariff extra weight rate', 'warning');
  return out;
}
export function runAudit({ invoices = [], shipments = [], tariffs = [], currency = 'EUR', weightUnit = 'kg' }) {
  const cur = String(currency).toUpperCase();
  if (!Object.hasOwn(CURRENCIES, cur)) throw new Error(`Unsupported currency ${cur}`);
  if (!WEIGHT_UNITS.includes(weightUnit)) throw new Error(`Unsupported weight unit ${weightUnit}`);
  const f = fieldNames(cur, weightUnit); const sym = CURRENCIES[cur]; const money = n => `${sym}${n.toFixed(2)}`;
  const weightTolerance = weightUnit === 'lb' ? .55 : .25;
  const num = (row, names) => parseNumber(first(row, names));
  const shipmentMap = new Map(shipments.filter(s => String(s.shipment_id ?? '').trim()).map(s => [String(s.shipment_id).trim(), s]));
  const tariffMap = new Map(tariffs.filter(t => String(t.service ?? '').trim()).map(t => [String(t.service).trim().toUpperCase(), t]));
  const counts = new Map();
  for (const x of invoices) { const k = `${x.invoice_number ?? ''}::${x.shipment_id ?? ''}`; counts.set(k, (counts.get(k) || 0) + 1); }
  const rows = invoices.map((x, i) => {
    const invoiceNumber = String(x.invoice_number ?? '').trim() || '—'; const shipmentId = String(x.shipment_id ?? '').trim(); const service = String(x.service ?? '').trim().toUpperCase();
    const billedWeight = num(x, f.invoice.billedWeight); const base = num(x, f.invoice.base); const fuel = num(x, f.invoice.fuel); const remote = num(x, f.invoice.remote); const other = num(x, f.invoice.other); const billedTotal = num(x, f.invoice.total);
    const flags = []; const flag = (code, severity, message, amount = 0) => flags.push({ code, severity, message, amount: round(amount) });
    const lineCurrency = String(x.currency ?? '').trim().toUpperCase();
    const currencyMismatch = lineCurrency !== '' && lineCurrency !== cur;
    if (currencyMismatch) flag('currency_mismatch', 'high', `Line currency ${lineCurrency} differs from the audit currency ${cur}. No conversion is applied, so this line is not price checked.`);
    const componentTotal = round(base + fuel + remote + other);
    if (Math.abs(componentTotal - billedTotal) > .02) flag('invoice_math', 'high', `Components total ${money(componentTotal)} but line total is ${money(billedTotal)}.`);
    const duplicate = `${invoiceNumber}::${shipmentId}`;
    if (shipmentId && counts.get(duplicate) > 1) flag('duplicate_line', 'high', 'Shipment reference appears more than once on this invoice. Confirm whether the repeated charge is legitimate.');
    if (!shipmentId) flag('missing_reference', 'high', 'Invoice line has no shipment reference and cannot be matched.');
    const shipment = shipmentMap.get(shipmentId);
    if (!shipment && shipmentId) flag('unmatched_shipment', 'high', 'Shipment reference was not found in the uploaded manifest.');
    let expectedTotal = null; let variance = null; let candidateVariance = 0; let actualWeight = null;
    if (shipment) {
      actualWeight = num(shipment, f.shipment.actualWeight);
      if (truthy(shipment.cancelled)) flag('cancelled_shipment', 'high', 'Manifest marks this shipment as cancelled, but an invoice charge is present.');
      if (billedWeight > 0 && billedWeight - actualWeight > Math.max(weightTolerance, actualWeight * .1)) flag('weight_mismatch', 'medium', `Billed weight ${billedWeight.toFixed(2)} ${weightUnit} exceeds manifest weight ${actualWeight.toFixed(2)} ${weightUnit}.`);
      const tariff = tariffMap.get(String(shipment.service ?? service).trim().toUpperCase()) || tariffMap.get(service);
      if (!tariff) flag('missing_tariff', 'medium', `No tariff uploaded for service ${service || 'unknown'}; price comparison was skipped.`);
      else if (!currencyMismatch) {
        const included = num(tariff, f.tariff.included); const baseRate = num(tariff, f.tariff.baseRate); const extraRate = num(tariff, f.tariff.extraRate); const fuelPct = num(tariff, f.tariff.fuelPct); const remoteFee = truthy(shipment.remote_area) ? num(tariff, f.tariff.remoteFee) : 0;
        expectedTotal = round(baseRate + Math.max(0, actualWeight - included) * extraRate + (baseRate + Math.max(0, actualWeight - included) * extraRate) * fuelPct / 100 + remoteFee);
        variance = round(billedTotal - expectedTotal); const tolerance = Math.max(.02, num(tariff, f.tariff.tolerance) || .20);
        if (variance > tolerance) flag('rate_variance', 'high', `Billed ${money(billedTotal)}; simplified tariff estimate is ${money(expectedTotal)}. Validate contract scope and surcharges.`, variance);
        else if (variance < -tolerance) flag('below_expected', 'low', `Billed amount is below the simplified tariff estimate (${money(expectedTotal)}); check for credits or discounts.`);
      }
    }
    if (other > 0) flag('other_surcharge', 'medium', `Other surcharge of ${money(other)} is not modelled in the uploaded tariff.`, other);
    const unsafe = flags.some(f => ['duplicate_line', 'cancelled_shipment', 'unmatched_shipment', 'missing_reference', 'invoice_math', 'currency_mismatch'].includes(f.code));
    if (!unsafe && variance > 0) candidateVariance = variance;
    return { id: `${invoiceNumber}-${shipmentId || i}-${i}`, invoiceNumber, invoiceDate: String(x.invoice_date ?? ''), shipmentId, service, billedWeight, actualWeight, billedTotal: round(billedTotal), expectedTotal, variance, candidateVariance: round(candidateVariance), flags, status: flags.length ? 'review' : 'matched' };
  });
  const flagged = rows.filter(r => r.flags.length);
  return { currency: cur, weightUnit, rows, summary: { invoiceLines: rows.length, flaggedLines: flagged.length, cleanLines: rows.length - flagged.length, highSeverityLines: flagged.filter(r => r.flags.some(f => f.severity === 'high')).length, totalBilled: round(rows.reduce((s, r) => s + r.billedTotal, 0)), potentialVariance: round(rows.reduce((s, r) => s + r.candidateVariance, 0)), unmatchedShipments: rows.filter(r => r.flags.some(f => f.code === 'unmatched_shipment')).length } };
}
export function downloadCsv(rows, { currency = 'EUR', weightUnit = 'kg' } = {}) {
  const c = String(currency).toLowerCase();
  const headers = ['invoice_number','invoice_date','shipment_id','service',`billed_weight_${weightUnit}`,`billed_total_${c}`,`expected_total_${c}`,`variance_${c}`,`candidate_variance_${c}`,'flag_codes','flag_messages'];
  const q = v => { let value = String(v ?? ''); if (/^[\s\u0000-\u001f]*[=+\-@]/.test(value)) value = "'" + value; return `"${value.replace(/"/g, '""')}"`; };
  return [headers.map(q).join(','), ...rows.map(r => [r.invoiceNumber,r.invoiceDate,r.shipmentId,r.service,r.billedWeight,r.billedTotal.toFixed(2),r.expectedTotal == null ? '' : r.expectedTotal.toFixed(2),r.variance == null ? '' : r.variance.toFixed(2),r.candidateVariance.toFixed(2),r.flags.map(f => f.code).join('|'),r.flags.map(f => f.message).join(' | ')].map(q).join(','))].join('\r\n');
}
