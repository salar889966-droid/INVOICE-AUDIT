import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateEnquiry, storeEnquiry } from '../enquiries.mjs';

test('enquiry validation: rejects bad email, short name/company', () => {
  const r = validateEnquiry({ name: 'A', workEmail: 'not-an-email', company: '' });
  assert.equal(r.ok, false);
  assert.ok(r.errors.workEmail);
  assert.ok(r.errors.name);
  assert.ok(r.errors.company);
});

test('enquiry validation: accepts a complete enquiry', () => {
  const r = validateEnquiry({ name: 'Test Shipper', workEmail: 'ops@example.co.uk', company: 'Example Ltd', annualSpend: '1000000', message: 'UPS and FedEx' });
  assert.equal(r.ok, true);
});

test('enquiry storage: stores one valid enquiry as JSONL in a temp dir', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'enquiry-test-'));
  try {
    const saved = await storeEnquiry({ name: 'Test Shipper', workEmail: 'ops@example.co.uk', company: 'Example Ltd' }, { dataDir: dir });
    assert.ok(saved.id);
    const lines = (await readFile(join(dir, 'enquiries.jsonl'), 'utf8')).trim().split('\n');
    assert.equal(lines.length, 1);
    const rec = JSON.parse(lines[0]);
    assert.equal(rec.workEmail, 'ops@example.co.uk');
    assert.equal(rec.followUpEmail, 'info@operantlabs.io');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
