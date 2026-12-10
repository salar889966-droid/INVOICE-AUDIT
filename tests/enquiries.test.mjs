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


import { listEnquiries as _list } from '../enquiries.mjs';
import { mkdtemp as _mk, writeFile as _wf, rm as _rm } from 'node:fs/promises';
import { tmpdir as _tmp } from 'node:os';
import { join as _join } from 'node:path';
import _test from 'node:test';
import _assert from 'node:assert/strict';

_test('listEnquiries returns newest first and skips corrupt lines', async () => {
  const dir = await _mk(_join(_tmp(), 'enq-list-'));
  try {
    _assert.deepEqual(await _list({ dataDir: dir }), []);
    await _wf(_join(dir, 'enquiries.jsonl'),
      JSON.stringify({ id: 'a', createdAt: '2026-12-01T10:00:00Z', name: 'Old', workEmail: 'o@x.co', company: 'X' }) + '\n' +
      'not json\n\n' +
      JSON.stringify({ id: 'b', createdAt: '2026-12-02T10:00:00Z', name: 'New', workEmail: 'n@x.co', company: 'Y', annualSpend: 300000 }) + '\n');
    const rows = await _list({ dataDir: dir });
    _assert.deepEqual(rows.map(r => r.id), ['b', 'a']);
    _assert.equal(rows[0].annualSpend, 300000);
  } finally { await _rm(dir, { recursive: true, force: true }); }
});

test('enquiry accepts optional country and currency and rejects unknown currencies', () => {
  const ok = validateEnquiry({ name: 'Test Shipper', workEmail: 'ops@example.com', company: 'Example Inc', country: 'United States', currency: 'usd' });
  assert.equal(ok.ok, true); assert.equal(ok.value.currency, 'USD'); assert.equal(ok.value.country, 'United States');
  const none = validateEnquiry({ name: 'Test Shipper', workEmail: 'ops@example.com', company: 'Example Inc' });
  assert.equal(none.ok, true); assert.equal(none.value.currency, null);
  const bad = validateEnquiry({ name: 'Test Shipper', workEmail: 'ops@example.com', company: 'Example Inc', currency: 'XYZ' });
  assert.equal(bad.ok, false); assert.ok(bad.errors.currency);
});
