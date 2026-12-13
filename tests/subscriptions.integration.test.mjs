import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { randomBytes, scryptSync } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const ROOT = new URL('..', import.meta.url).pathname;
const KEY = randomBytes(32).toString('hex');
let dir, dbPath, baseUrl, child, owner, client, other, plan, trialPlan;
const mk = async () => { const s = createServer(); await new Promise(r => s.listen(0, '127.0.0.1', r)); const p = s.address().port; await new Promise(r => s.close(r)); return p; };
async function request(path, options = {}, session = null) {
  const headers = new Headers(options.headers || {});
  if (options.body !== undefined && !headers.has('content-type')) headers.set('content-type', 'application/json');
  if (session) { headers.set('cookie', session.cookie); if (['POST', 'PUT', 'PATCH', 'DELETE'].includes((options.method || 'GET').toUpperCase())) headers.set('x-csrf-token', session.csrf); }
  const response = await fetch(baseUrl + path, { ...options, headers, redirect: 'manual' });
  const body = (response.headers.get('content-type') || '').includes('json') ? await response.json() : await response.text();
  return { response, body };
}
async function login(email, password) {
  const { response, body } = await request('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) });
  assert.equal(response.status, 200, JSON.stringify(body));
  return { cookie: response.headers.getSetCookie().map(x => x.split(';')[0]).join('; '), csrf: body.csrfToken, user: body.user };
}
const post = (path, body, s) => request(path, { method: 'POST', body: JSON.stringify(body ?? {}) }, s);
function addOrg(db, id, email, role = 'owner') {
  const salt = randomBytes(16).toString('hex'), hash = scryptSync('ClientPass!2026', salt, 64).toString('hex'), now = new Date().toISOString();
  db.prepare('INSERT INTO organisations(id,name,created_at) VALUES(?,?,?)').run('o-' + id, `Org ${id} Ltd`, now);
  db.prepare('INSERT INTO users(id,email,password_hash,password_salt,status,created_at,email_verified_at) VALUES(?,?,?,?,?,?,?)').run('u-' + id, email, hash, salt, 'active', now, now);
  db.prepare('INSERT INTO memberships(organisation_id,user_id,role,created_at) VALUES(?,?,?,?)').run('o-' + id, 'u-' + id, role, now);
}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'carrier-audit-sub-')); dbPath = join(dir, 't.sqlite');
  const port = await mk(); baseUrl = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env: { ...process.env, PORT: String(port), APP_URL: baseUrl, NODE_ENV: 'test', DB_PATH: dbPath, DATA_ENCRYPTION_KEY: KEY, BOOTSTRAP_ADMIN_EMAIL: 'owner@example.test', BOOTSTRAP_ADMIN_PASSWORD: 'OwnerPassword!2026', BILLING_ENABLED: 'true' } });
  for (let i = 0; i < 80; i++) { try { if ((await fetch(baseUrl + '/healthz')).ok) break; } catch {} await new Promise(r => setTimeout(r, 100)); }
  owner = await login('owner@example.test', 'OwnerPassword!2026');
  const db = new DatabaseSync(dbPath); addOrg(db, 'a', 'a@client.test'); addOrg(db, 'b', 'b@client.test'); addOrg(db, 'v', 'viewer@client.test', 'viewer'); db.close();
  client = await login('a@client.test', 'ClientPass!2026'); other = await login('b@client.test', 'ClientPass!2026');
});
after(async () => { child?.kill(); await rm(dir, { recursive: true, force: true }); });

test('only the platform owner manages plans; prices come from the database', async () => {
  assert.equal((await request('/api/plans', {}, client)).response.status, 403);
  assert.equal((await post('/api/plans', { code: 'x-plan', name: 'X', price: '10', currency: 'GBP', interval: 'month' }, client)).response.status, 403);
  const bad = await post('/api/plans', { code: 'starter', name: 'Starter', price: '0', currency: 'GBP', interval: 'month' }, owner); assert.equal(bad.response.status, 422);
  const ok = await post('/api/plans', { code: 'starter', name: 'Starter', description: 'For small shippers', price: '250.00', currency: 'GBP', interval: 'month' }, owner);
  assert.equal(ok.response.status, 201); plan = ok.body.plan; assert.equal(plan.amountMinor, 25000);
  assert.equal((await post('/api/plans', { code: 'starter', name: 'Dup', price: '1', currency: 'GBP', interval: 'month' }, owner)).response.status, 409);
  const t = await post('/api/plans', { code: 'trial-yearly', name: 'Yearly', price: '2500', currency: 'GBP', interval: 'year', trialDays: 14 }, owner); trialPlan = t.body.plan;
  const list = await request('/api/billing/plans', {}, client); assert.equal(list.body.plans.length, 2);
  await post(`/api/plans/${trialPlan.id}/active`, { active: false }, owner);
  assert.equal((await request('/api/billing/plans', {}, client)).body.plans.length, 1);
  const edited = await post(`/api/plans/${plan.id}`, { name: 'Starter', price: '300', currency: 'GBP', interval: 'month' }, owner); assert.equal(edited.body.plan.amountMinor, 30000);
  await post(`/api/plans/${plan.id}`, { name: 'Starter', price: '250', currency: 'GBP', interval: 'month' }, owner);
});

test('subscribe raises an invoice; marking it paid activates the subscription; one live subscription per organisation', async () => {
  assert.equal((await post('/api/billing/subscribe', { planId: plan.id }, await login('viewer@client.test', 'ClientPass!2026'))).response.status, 403);
  assert.equal((await post('/api/billing/subscribe', { planId: 'nope' }, client)).response.status, 404);
  const sub = await post('/api/billing/subscribe', { planId: plan.id }, client);
  assert.equal(sub.response.status, 201); assert.equal(sub.body.subscription.status, 'incomplete'); assert.ok(sub.body.invoice.number.startsWith('OL-'));
  assert.equal((await post('/api/billing/subscribe', { planId: plan.id }, client)).response.status, 409);
  const page = await request(new URL(sub.body.invoice.viewUrl).pathname + new URL(sub.body.invoice.viewUrl).search); assert.equal(page.response.status, 200); assert.match(page.body, /Starter subscription/);
  // a client cannot mark their own invoice paid
  assert.equal((await post(`/api/invoices/${sub.body.invoice.id}/status`, { status: 'paid' }, client)).response.status, 403);
  const before = await request('/api/billing/subscription', {}, client); assert.equal(before.body.subscription.status, 'incomplete'); assert.equal(before.body.invoices[0].totalMinor, 25000);
  const paid = await post(`/api/invoices/${sub.body.invoice.id}/status`, { status: 'paid', paymentReference: 'FPS 9876' }, owner); assert.equal(paid.response.status, 200);
  const after_ = await request('/api/billing/subscription', {}, client);
  assert.equal(after_.body.subscription.status, 'active'); assert.ok(after_.body.subscription.currentPeriodEnd > after_.body.subscription.currentPeriodStart);
  assert.equal(after_.body.subscription.renewalDate, after_.body.subscription.currentPeriodEnd);
  // reopening a paid subscription invoice is refused
  assert.equal((await post(`/api/invoices/${sub.body.invoice.id}/status`, { status: 'issued' }, owner)).response.status, 409);
  // another organisation sees nothing of it
  assert.equal((await request('/api/billing/subscription', {}, other)).body.subscription, null);
});

test('price changes do not touch existing subscriptions; cancellation is requested and takes effect at period end', async () => {
  await post(`/api/plans/${plan.id}`, { name: 'Starter', price: '999', currency: 'GBP', interval: 'month' }, owner);
  const s = (await request('/api/billing/subscription', {}, client)).body.subscription; assert.equal(s.amountMinor, 25000);
  const c = await post('/api/billing/subscription/cancel', {}, client); assert.equal(c.body.subscription.cancelRequested, true); assert.equal(c.body.subscription.status, 'active');
  assert.equal((await post('/api/billing/subscription/cancel', {}, other)).response.status, 404);
});

test('voiding the first invoice cancels an unpaid subscription so the organisation can start again', async () => {
  const s = await post('/api/billing/subscribe', { planId: plan.id }, other); assert.equal(s.response.status, 201);
  await post(`/api/invoices/${s.body.invoice.id}/status`, { status: 'void' }, owner);
  assert.equal((await request('/api/billing/subscription', {}, other)).body.subscription.status, 'cancelled');
  const again = await post('/api/billing/subscribe', { planId: plan.id }, other); assert.equal(again.response.status, 201);
});

test('billing stays closed to clients when BILLING_ENABLED is not true', async () => {
  const port = await mk(); const url = `http://127.0.0.1:${port}`;
  const dir2 = await mkdtemp(join(tmpdir(), 'carrier-audit-sub2-'));
  const c2 = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env: { ...process.env, PORT: String(port), APP_URL: url, NODE_ENV: 'test', DB_PATH: join(dir2, 't.sqlite'), DATA_ENCRYPTION_KEY: randomBytes(32).toString('hex'), BOOTSTRAP_ADMIN_EMAIL: 'o@example.test', BOOTSTRAP_ADMIN_PASSWORD: 'OwnerPassword!2026', BILLING_ENABLED: '' } });
  try {
    for (let i = 0; i < 80; i++) { try { if ((await fetch(url + '/healthz')).ok) break; } catch {} await new Promise(r => setTimeout(r, 100)); }
    const l = await fetch(url + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'o@example.test', password: 'OwnerPassword!2026' }) });
    const cookie = l.headers.getSetCookie().map(x => x.split(';')[0]).join('; ');
    const r = await fetch(url + '/api/billing/plans', { headers: { cookie } }); assert.equal(r.status, 403); assert.equal((await r.json()).code, 'billing_disabled');
    const st = await fetch(url + '/api/billing/status', { headers: { cookie } }); assert.equal((await st.json()).billingEnabled, false);
  } finally { c2.kill(); await rm(dir2, { recursive: true, force: true }); }
});

async function restart() {
  child.kill(); await new Promise(r => child.once('exit', r));
  const port = await mk(); baseUrl = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env: { ...process.env, PORT: String(port), APP_URL: baseUrl, NODE_ENV: 'test', DB_PATH: dbPath, DATA_ENCRYPTION_KEY: KEY, BILLING_ENABLED: 'true' } });
  for (let i = 0; i < 80; i++) { try { if ((await fetch(baseUrl + '/healthz')).ok) break; } catch {} await new Promise(r => setTimeout(r, 100)); }
  owner = await login('owner@example.test', 'OwnerPassword!2026'); client = await login('a@client.test', 'ClientPass!2026');
}
const setSub = (sql, ...args) => { const db = new DatabaseSync(dbPath); db.prepare(sql).run(...args); db.close(); };
const day = n => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);

test('renewal invoices are raised inside the notice window, once; unpaid periods go past due; a late payment restores them', async () => {
  setSub("UPDATE subscriptions SET current_period_end=?,renewal_date=?,cancel_requested_at=NULL WHERE organisation_id='o-a'", day(5), day(5));
  await restart();
  let r = await request('/api/billing/subscription', {}, client);
  assert.equal(r.body.invoices.length, 2); const renewal = r.body.invoices.find(i => i.kind === 'renewal');
  assert.equal(renewal.periodStart, day(5)); assert.equal(renewal.status, 'issued'); assert.equal(renewal.totalMinor, 25000);
  await restart(); r = await request('/api/billing/subscription', {}, client); assert.equal(r.body.invoices.length, 2);
  // the period lapses without payment
  setSub("UPDATE subscriptions SET current_period_end=?,renewal_date=? WHERE organisation_id='o-a'", day(-1), day(-1));
  setSub("UPDATE subscription_invoices SET period_start=? WHERE invoice_id=?", day(-1), renewal.id);
  await restart(); r = await request('/api/billing/subscription', {}, client); assert.equal(r.body.subscription.status, 'past_due');
  // the owner confirms the bank transfer: the subscription is active again and runs to the end of the renewal period
  await post(`/api/invoices/${renewal.id}/status`, { status: 'paid', paymentReference: 'FPS 1' }, owner);
  r = await request('/api/billing/subscription', {}, client); assert.equal(r.body.subscription.status, 'active'); assert.ok(r.body.subscription.currentPeriodEnd > day(20));
});

test('a subscription with a cancellation request ends when its paid period ends, and trials start without an invoice', async () => {
  setSub("UPDATE subscriptions SET cancel_requested_at=?,current_period_end=?,renewal_date=? WHERE organisation_id='o-a'", new Date().toISOString(), day(-1), day(-1));
  await restart();
  let r = await request('/api/billing/subscription', {}, client); assert.equal(r.body.subscription.status, 'cancelled');
  await post(`/api/plans/${trialPlan.id}/active`, { active: true }, owner);
  const t = await post('/api/billing/subscribe', { planId: trialPlan.id }, client);
  assert.equal(t.response.status, 201); assert.equal(t.body.subscription.status, 'trialing'); assert.equal(t.body.invoice, null);
  assert.equal(t.body.subscription.currentPeriodEnd, day(14));
});
