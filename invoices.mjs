// Invoice calculation, validation and rendering for bank-transfer billing.
// Pure functions only: no database or network access, so they are easy to test.
// All money is held as integer minor units (cents/pence). Nothing is converted between currencies.
import { createHmac, timingSafeEqual } from 'node:crypto';

export const INVOICE_CURRENCIES = ['GBP', 'USD', 'EUR', 'CHF', 'SEK', 'NOK', 'DKK', 'PLN'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const fail = (message, field) => { const err = new Error(message); err.status = 422; err.field = field; throw err; };
const text = (value, max) => String(value ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);

/** Decimal string or number to integer thousandths or hundredths without float drift. */
function toScaled(value, decimals, label, { min = 0, max }) {
  const raw = String(value ?? '').trim().replace(/,/g, '');
  if (!new RegExp(`^\\d+(\\.\\d{1,${decimals}})?$`).test(raw)) fail(`${label} must be a number with at most ${decimals} decimal places.`, label);
  const [whole, frac = ''] = raw.split('.');
  const scaled = Number(whole) * 10 ** decimals + Number(frac.padEnd(decimals, '0'));
  if (scaled < min * 10 ** decimals || scaled > max * 10 ** decimals) fail(`${label} is out of range.`, label);
  return scaled;
}

export function isoDate(date = new Date()) { return date.toISOString().slice(0, 10); }
export function addDays(iso, days) {
  const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return isoDate(d);
}

/** Validate user input and compute every amount. Throws an Error with status 422 on bad input. */
export function buildInvoice(input = {}, { today = isoDate() } = {}) {
  const customerName = text(input.customerName, 140);
  if (customerName.length < 2) fail('Enter the customer name.', 'customerName');
  const customerEmail = text(input.customerEmail, 254).toLowerCase();
  if (!EMAIL_RE.test(customerEmail)) fail('Enter a valid customer email address.', 'customerEmail');
  const currency = text(input.currency, 3).toUpperCase();
  if (!INVOICE_CURRENCIES.includes(currency)) fail(`Currency must be one of ${INVOICE_CURRENCIES.join(', ')}.`, 'currency');

  const issueDate = input.issueDate ? text(input.issueDate, 10) : today;
  if (!DATE_RE.test(issueDate) || Number.isNaN(Date.parse(issueDate))) fail('Issue date must be YYYY-MM-DD.', 'issueDate');
  const dueInDays = input.dueInDays === undefined || input.dueInDays === '' ? 14 : Number(input.dueInDays);
  if (!Number.isInteger(dueInDays) || dueInDays < 0 || dueInDays > 90) fail('Payment terms must be between 0 and 90 days.', 'dueInDays');

  const taxRateBp = input.taxRatePercent === undefined || input.taxRatePercent === '' ? 0 : toScaled(input.taxRatePercent, 2, 'Tax rate', { max: 30 });
  const taxLabel = text(input.taxLabel, 40) || (taxRateBp > 0 ? 'Tax' : '');

  const rawLines = Array.isArray(input.lines) ? input.lines : [];
  if (rawLines.length < 1 || rawLines.length > 20) fail('Add between 1 and 20 invoice lines.', 'lines');
  const lines = rawLines.map((line, i) => {
    const description = text(line?.description, 300);
    if (description.length < 2) fail(`Line ${i + 1}: enter a description.`, 'lines');
    const quantityMilli = toScaled(line?.quantity ?? 1, 3, `Line ${i + 1} quantity`, { max: 100000 });
    if (quantityMilli === 0) fail(`Line ${i + 1}: quantity must be above zero.`, 'lines');
    const unitPriceMinor = toScaled(line?.unitPrice, 2, `Line ${i + 1} unit price`, { max: 10_000_000 });
    return { description, quantityMilli, unitPriceMinor, amountMinor: Math.round(quantityMilli * unitPriceMinor / 1000) };
  });
  const subtotalMinor = lines.reduce((sum, l) => sum + l.amountMinor, 0);
  if (subtotalMinor <= 0) fail('The invoice total must be above zero.', 'lines');
  const taxMinor = Math.round(subtotalMinor * taxRateBp / 10000);
  return {
    customerName, customerEmail, customerAddress: text(input.customerAddress, 400), customerTaxId: text(input.customerTaxId, 60),
    currency, issueDate, dueDate: addDays(issueDate, dueInDays), taxLabel, taxRateBp,
    lines, subtotalMinor, taxMinor, totalMinor: subtotalMinor + taxMinor, notes: text(input.notes, 1000)
  };
}

export function invoiceNumber(year, sequence) { return `OL-${year}-${String(sequence).padStart(4, '0')}`; }

/** Unguessable, non-stored access token for the customer link. Anyone with the link can view that one invoice. */
export function invoiceToken(id, key) { return createHmac('sha256', key).update(`invoice:${id}`).digest('hex').slice(0, 32); }
export function tokenMatches(id, token, key) {
  const expected = Buffer.from(invoiceToken(id, key)); const given = Buffer.from(String(token ?? ''));
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function formatMoney(minor, currency) {
  const locale = currency === 'USD' ? 'en-US' : 'en-GB';
  return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(minor / 100);
}
const formatQty = milli => (milli % 1000 === 0 ? String(milli / 1000) : (milli / 1000).toString());
const formatDate = iso => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const multiline = value => escapeHtml(value).replace(/\n/g, '<br>');

/** Standalone, printable HTML page. Every dynamic value is escaped. */
export function renderInvoiceHtml(inv, company) {
  const money = minor => escapeHtml(formatMoney(minor, inv.currency));
  const rows = inv.lines.map(l => `<tr><td>${multiline(l.description)}</td><td class="n">${formatQty(l.quantityMilli)}</td><td class="n">${money(l.unitPriceMinor)}</td><td class="n">${money(l.amountMinor)}</td></tr>`).join('');
  const taxRow = inv.taxRateBp > 0
    ? `<tr><td colspan="3" class="n">${escapeHtml(inv.taxLabel)} (${(inv.taxRateBp / 100).toFixed(2).replace(/\.?0+$/, '')}%)</td><td class="n">${money(inv.taxMinor)}</td></tr>`
    : (inv.taxLabel ? `<tr><td colspan="3" class="n">${escapeHtml(inv.taxLabel)}</td><td class="n">${money(0)}</td></tr>` : '');
  const bank = company.bankDetails
    ? `<p>${multiline(company.bankDetails)}</p>`
    : `<p>Bank details are available on request from ${escapeHtml(company.email)}.</p>`;
  const badge = inv.status === 'paid' ? '<span class="badge paid">PAID</span>' : inv.status === 'void' ? '<span class="badge void">VOID</span>' : '';
  const legal = [company.number ? `Company number ${escapeHtml(company.number)}` : '', company.vatNumber ? `VAT number ${escapeHtml(company.vatNumber)}` : ''].filter(Boolean).join(' · ');
  return `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Invoice ${escapeHtml(inv.number)} | ${escapeHtml(company.name)}</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#f3f3f3;font-family:Inter,system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#111;line-height:1.5;-webkit-font-smoothing:antialiased}
.sheet{max-width:820px;margin:24px auto;background:#fff;border-top:8px solid #FFC800;padding:40px 44px;box-shadow:0 2px 12px rgba(0,0,0,.08)}
.top{display:flex;justify-content:space-between;gap:24px;flex-wrap:wrap}
h1{margin:0;font-size:30px;letter-spacing:.04em}
.meta{font-size:14px;color:#444}
.meta b{color:#111}
.badge{display:inline-block;margin-left:10px;padding:2px 10px;border:2px solid;border-radius:6px;font-size:13px;font-weight:800;vertical-align:middle}
.badge.paid{color:#0a7d33}.badge.void{color:#b00020}
.parties{display:flex;gap:40px;flex-wrap:wrap;margin:28px 0}
.parties div{min-width:220px;font-size:14px}
.label{font-size:11px;font-weight:800;letter-spacing:.12em;color:#666;text-transform:uppercase;margin:0 0 4px}
table{width:100%;border-collapse:collapse;margin-top:8px;font-size:14px}
th{background:#0A0A0A;color:#fff;text-align:left;padding:9px 10px;font-size:12px;letter-spacing:.06em;text-transform:uppercase}
td{padding:9px 10px;border-bottom:1px solid #e6e6e6;vertical-align:top}
.n{text-align:right;white-space:nowrap}
th.n{text-align:right}
.total td{font-size:16px;font-weight:800;border-top:2px solid #111;border-bottom:none}
.pay{margin-top:28px;padding:16px 18px;background:#fff8d6;border-left:5px solid #FFC800;font-size:14px}
.pay p{margin:4px 0}
.notes{margin-top:18px;font-size:14px}
.foot{margin-top:28px;font-size:12px;color:#666;border-top:1px solid #e6e6e6;padding-top:12px}
.actions{max-width:820px;margin:16px auto 0;text-align:right}
button{background:#FFC800;border:2px solid #0A0A0A;border-radius:8px;padding:9px 16px;font-weight:800;cursor:pointer}
@media print{body{background:#fff}.sheet{box-shadow:none;margin:0;max-width:none}.actions{display:none}}
</style>
</head>
<body>
<div class="actions"><button type="button" id="print">Print or save as PDF</button></div>
<main class="sheet">
  <div class="top">
    <div><h1>INVOICE${badge}</h1></div>
    <div class="meta"><div><b>Invoice number:</b> ${escapeHtml(inv.number)}</div><div><b>Issue date:</b> ${escapeHtml(formatDate(inv.issueDate))}</div><div><b>Due date:</b> ${escapeHtml(formatDate(inv.dueDate))}</div><div><b>Currency:</b> ${escapeHtml(inv.currency)}</div></div>
  </div>
  <div class="parties">
    <div><p class="label">From</p><b>${escapeHtml(company.name)}</b><br>${multiline(company.address)}<br>${escapeHtml(company.email)}${legal ? `<br>${legal}` : ''}</div>
    <div><p class="label">Bill to</p><b>${escapeHtml(inv.customerName)}</b>${inv.customerAddress ? `<br>${multiline(inv.customerAddress)}` : ''}<br>${escapeHtml(inv.customerEmail)}${inv.customerTaxId ? `<br>Tax ID: ${escapeHtml(inv.customerTaxId)}` : ''}</div>
  </div>
  <table>
    <thead><tr><th>Description</th><th class="n">Qty</th><th class="n">Unit price</th><th class="n">Amount</th></tr></thead>
    <tbody>${rows}
      <tr><td colspan="3" class="n">Subtotal</td><td class="n">${money(inv.subtotalMinor)}</td></tr>
      ${taxRow}
      <tr class="total"><td colspan="3" class="n">Total due (${escapeHtml(inv.currency)})</td><td class="n">${money(inv.totalMinor)}</td></tr>
    </tbody>
  </table>
  <div class="pay">
    <p class="label">How to pay by bank transfer</p>
    ${bank}
    <p>Please use <b>${escapeHtml(inv.number)}</b> as the payment reference and pay in ${escapeHtml(inv.currency)}.</p>
  </div>
  ${inv.notes ? `<div class="notes"><p class="label">Notes</p><p>${multiline(inv.notes)}</p></div>` : ''}
  <p class="foot">${escapeHtml(company.name)} · ${escapeHtml(company.address.replace(/\n/g, ', '))}${legal ? ` · ${legal}` : ''}</p>
</main>
<script>document.getElementById('print').addEventListener('click',function(){window.print()});</script>
</body>
</html>
`;
}
