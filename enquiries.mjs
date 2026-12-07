// Enquiry validation + storage for the Carrier Audit sales page.
// Standalone module — no dependency on the INVOICE-AUDIT MVP code.
// Storage is a JSONL file (one JSON object per line). No email is sent
// from here; enquiries are stored for the Operant Labs team to follow up
// at info@operantlabs.io. No personal data is sent anywhere else.
import { appendFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function validateEnquiry(input = {}) {
  const errors = {};
  const name = String(input.name ?? '').trim();
  const workEmail = String(input.workEmail ?? input.email ?? '').trim();
  const company = String(input.company ?? '').trim();
  const annualSpend = input.annualSpend === '' || input.annualSpend == null ? null : Number(input.annualSpend);
  const message = String(input.message ?? '').trim();

  if (name.length < 2) errors.name = 'Please give your full name.';
  if (!EMAIL_RE.test(workEmail)) errors.workEmail = 'Please give a valid work email address.';
  if (company.length < 2) errors.company = 'Please give your company name.';
  if (annualSpend !== null && (!Number.isFinite(annualSpend) || annualSpend < 0)) {
    errors.annualSpend = 'Annual parcel spend must be a number of 0 or more, or left blank.';
  }
  if (message.length > 2000) errors.message = 'Please keep your message under 2,000 characters.';
  return { ok: Object.keys(errors).length === 0, errors, value: { name, workEmail, company, annualSpend, message } };
}

export async function storeEnquiry(input = {}, { dataDir } = {}) {
  const checked = validateEnquiry(input);
  if (!checked.ok) {
    const err = new Error('Enquiry validation failed');
    err.status = 400; err.errors = checked.errors; throw err;
  }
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
  return { id: record.id, createdAt: record.createdAt };
}
