import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildInvoice, invoiceNumber, invoiceToken, tokenMatches, renderInvoiceHtml, formatMoney } from '../invoices.mjs';

const base = { customerName: 'Acme Logistics Ltd', customerEmail: 'ap@acme.example', currency: 'GBP', lines: [{ description: 'Carrier invoice audit', quantity: 1, unitPrice: 500 }] };

test('buildInvoice computes totals in integer minor units', () => {
  const inv = buildInvoice({ ...base, taxRatePercent: 20, taxLabel: 'VAT', lines: [{ description: 'Item A', quantity: 3, unitPrice: 33.33 }, { description: 'Item B', quantity: 0.5, unitPrice: 10 }] }, { today: '2026-12-10' });
  assert.equal(inv.subtotalMinor, 10499);
  assert.equal(inv.taxMinor, Math.round(10499 * 0.2));
  assert.equal(inv.totalMinor, inv.subtotalMinor + inv.taxMinor);
  assert.equal(inv.issueDate, '2026-12-10');
  assert.equal(inv.dueDate, '2026-12-24');
});

test('buildInvoice rejects bad input with status 422', () => {
  const bad = [
    { ...base, customerName: '' }, { ...base, customerEmail: 'nope' }, { ...base, currency: 'JPY' },
    { ...base, lines: [] }, { ...base, lines: [{ description: '', quantity: 1, unitPrice: 5 }] },
    { ...base, lines: [{ description: 'x', quantity: 0, unitPrice: 5 }] }, { ...base, lines: [{ description: 'x', quantity: 1, unitPrice: -1 }] },
    { ...base, taxRatePercent: 99 }, { ...base, dueInDays: 500 }
  ];
  for (const input of bad) assert.throws(() => buildInvoice(input), e => e.status === 422, JSON.stringify(input).slice(0, 80));
});

test('invoice numbers, tokens and HTML escaping', () => {
  assert.equal(invoiceNumber(2026, 7), 'OL-2026-0007');
  const key = Buffer.alloc(32, 1), id = 'a'.repeat(32), t = invoiceToken(id, key);
  assert.equal(t.length, 32); assert.ok(tokenMatches(id, t, key));
  assert.ok(!tokenMatches(id, t.replace(/.$/, c => c === '0' ? '1' : '0'), key)); assert.ok(!tokenMatches(id, '', key)); assert.ok(!tokenMatches(id, null, key));
  const inv = { ...buildInvoice({ ...base, customerName: '<script>alert(1)</script>', notes: '"><img src=x>' }), number: 'OL-2026-0001', status: 'issued' };
  const html = renderInvoiceHtml(inv, { name: 'Operant Labs', address: 'London\nUK', email: 'billing@operantlabs.io', bankDetails: null });
  assert.ok(!html.includes('<script>alert(1)'));
  assert.ok(!html.includes('<img src=x>'));
  assert.match(html, /OL-2026-0001/);
  assert.match(formatMoney(123456, 'GBP'), /1,234\.56/);
});

test('every local module imported by server.mjs is copied into the Docker image', async () => {
  const server = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
  const docker = await readFile(new URL('../Dockerfile', import.meta.url), 'utf8');
  const copy = docker.split('\n').find(l => /^COPY server\.mjs/.test(l)) || '';
  for (const m of server.matchAll(/from '\.\/([\w.-]+\.mjs)'/g)) assert.ok(copy.includes(m[1]), `${m[1]} missing from Dockerfile COPY`);
});
