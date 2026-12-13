// Subscription plan validation and billing-period arithmetic. Pure functions, no database access.
// Prices live in the database (plans table), never in code. Money is integer minor units.
import { INVOICE_CURRENCIES, addDays, isoDate } from './invoices.mjs';

export const PLAN_INTERVALS = ['month', 'year'];
const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const fail = (message, field) => { const e = new Error(message); e.status = 422; e.field = field; throw e; };

/** Decimal string to integer minor units without float drift. */
function priceToMinor(value) {
  const raw = String(value ?? '').trim().replace(/,/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) fail('Price must be a number with at most two decimal places.', 'price');
  const [whole, frac = ''] = raw.split('.');
  const minor = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  if (minor <= 0 || minor > 100_000_000) fail('Price is out of range.', 'price');
  return minor;
}

export function validatePlan(input = {}) {
  const code = text(input.code, 40).toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(code)) fail('Plan code must be 2 to 40 characters: lower case letters, numbers and hyphens.', 'code');
  const name = text(input.name, 80); if (name.length < 2) fail('Enter a plan name.', 'name');
  const currency = text(input.currency, 3).toUpperCase();
  if (!INVOICE_CURRENCIES.includes(currency)) fail(`Currency must be one of ${INVOICE_CURRENCIES.join(', ')}.`, 'currency');
  const interval = text(input.interval, 5).toLowerCase();
  if (!PLAN_INTERVALS.includes(interval)) fail('Billing interval must be month or year.', 'interval');
  const trialDays = input.trialDays === undefined || input.trialDays === '' ? 0 : Number(input.trialDays);
  if (!Number.isInteger(trialDays) || trialDays < 0 || trialDays > 90) fail('Trial period must be between 0 and 90 days.', 'trialDays');
  return { code, name, description: text(input.description, 400), amountMinor: priceToMinor(input.price), currency, interval, trialDays };
}

/** Add whole months or years to an ISO date, clamping to the last day of the month (31 Jan + 1 month = 28/29 Feb). */
export function addInterval(iso, interval, count = 1) {
  const [y, m, d] = iso.split('-').map(Number);
  const months = interval === 'year' ? 12 * count : count;
  const total = (m - 1) + months; const ny = y + Math.floor(total / 12); const nm = ((total % 12) + 12) % 12;
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  return isoDate(new Date(Date.UTC(ny, nm, Math.min(d, last))));
}

export const RENEWAL_NOTICE_DAYS = 14;
export const INVOICE_DUE_DAYS = 14;

/** Should a renewal invoice be raised now? */
export function renewalInvoiceDue(sub, today = isoDate()) {
  if (!['active', 'trialing'].includes(sub.status) || sub.cancelRequestedAt || !sub.currentPeriodEnd) return false;
  return sub.currentPeriodEnd <= addDays(today, RENEWAL_NOTICE_DAYS);
}
