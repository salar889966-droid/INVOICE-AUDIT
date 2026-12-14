// Enquiry validation + storage for the Carrier Audit sales page.
// Standalone module — no dependency on the INVOICE-AUDIT MVP code.
// Storage is a JSONL file (one JSON object per line). No email is sent
// from here; enquiries are stored for the Operant Labs team to follow up
// at info@operantlabs.io. No personal data is sent anywhere else.
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID, createHash } from 'node:crypto';

export const ENQUIRY_CURRENCIES = ['GBP', 'USD', 'EUR', 'CHF', 'SEK', 'NOK', 'DKK', 'PLN'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function validateEnquiry(input = {}) {
  const errors = {};
  const name = String(input.name ?? '').trim();
  const workEmail = String(input.workEmail ?? input.email ?? '').trim();
  const company = String(input.company ?? '').trim();
  const annualSpend = input.annualSpend === '' || input.annualSpend == null ? null : Number(input.annualSpend);
  const message = String(input.message ?? '').trim();
  const country = String(input.country ?? '').trim().slice(0, 80);
  const currencyRaw = String(input.currency ?? '').trim().toUpperCase();
  const currency = currencyRaw === '' ? null : currencyRaw;
  if (currency !== null && !ENQUIRY_CURRENCIES.includes(currency)) errors.currency = 'Choose one of the listed currencies.';

  if (name.length < 2) errors.name = 'Please give your full name.';
  if (!EMAIL_RE.test(workEmail)) errors.workEmail = 'Please give a valid work email address.';
  if (company.length < 2) errors.company = 'Please give your company name.';
  if (annualSpend !== null && (!Number.isFinite(annualSpend) || annualSpend < 0)) {
    errors.annualSpend = 'Annual parcel spend must be a number of 0 or more, or left blank.';
  }
  if (message.length > 2000) errors.message = 'Please keep your message under 2,000 characters.';
  return { ok: Object.keys(errors).length === 0, errors, value: { name, workEmail, company, annualSpend, message, country, currency } };
}

// A double click, a slow connection followed by a retry, or a browser re-send should not create two records.
// An identical enquiry (same email, company and message) inside this window is acknowledged with the original id.
// Held in memory: it survives nothing across a restart, which is acceptable for a short anti-double-submit window.
export const DUPLICATE_WINDOW_MS = 10 * 60_000;
const recent = new Map();
function duplicateKey(v) {
  return createHash('sha256').update([v.workEmail.toLowerCase(), v.company.toLowerCase(), v.message].join('\u0000')).digest('hex');
}

export async function storeEnquiry(input = {}, { dataDir, now = Date.now() } = {}) {
  const checked = validateEnquiry(input);
  if (!checked.ok) {
    const err = new Error('Enquiry validation failed');
    err.status = 400; err.errors = checked.errors; throw err;
  }
  const key = duplicateKey(checked.value);
  for (const [k, v] of recent) if (now - v.at > DUPLICATE_WINDOW_MS) recent.delete(k);
  const earlier = recent.get(key);
  if (earlier) return { id: earlier.id, createdAt: earlier.createdAt, duplicate: true };
  const dir = dataDir ?? process.env.DATA_DIR ?? join(dirname(fileURLToPath(import.meta.url)), 'data');
  await mkdir(dir, { recursive: true });
  const record = {
    id: randomUUID(),
    createdAt: new Date().toISOString(),
    ...checked.value,
    source: 'carrier-audit-sales-page',
    followUpEmail: 'info@operantlabs.io',
  };
  await appendFile(join(dir, 'enquiries.jsonl'), JSON.stringify(record) + '\n', 'utf8');
  recent.set(key, { id: record.id, createdAt: record.createdAt, at: now });
  if (recent.size > 2000) recent.delete(recent.keys().next().value);
  return { id: record.id, createdAt: record.createdAt, duplicate: false };
}

// Newest first. Skips blank or corrupt lines rather than failing the whole list.
export async function listEnquiries({ dataDir, limit = 200 } = {}) {
  const dir = dataDir ?? process.env.DATA_DIR ?? join(dirname(fileURLToPath(import.meta.url)), 'data');
  let text = '';
  try { text = await readFile(join(dir, 'enquiries.jsonl'), 'utf8'); }
  catch (err) { if (err.code === 'ENOENT') return []; throw err; }
  const rows = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      rows.push({
        id: String(r.id ?? ''), createdAt: String(r.createdAt ?? ''), name: String(r.name ?? ''),
        workEmail: String(r.workEmail ?? ''), company: String(r.company ?? ''),
        annualSpend: r.annualSpend ?? null, message: String(r.message ?? ''),
        country: String(r.country ?? ''), currency: r.currency ? String(r.currency) : null
      });
    } catch { /* ignore a corrupt line */ }
  }
  return rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, Math.max(1, Math.min(1000, Number(limit) || 200)));
}
