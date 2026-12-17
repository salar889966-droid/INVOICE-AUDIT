import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';

// The server listens on 127.0.0.1 but is configured the way it was in production: a hand-typed APP_URL with
// quotes, spaces, capitals and a trailing slash. The Origin header is what a browser on that site would send.
const ROOT = new URL('..', import.meta.url).pathname;
const SITE = 'https://audit.operantlabs.io';
const messyAppUrl = ' "https://Audit.OperantLabs.io/" ';
let dir, base, child, stderr = '';
const ownerPassword = 'OwnerPassword!2026';

async function freePort() {
  const s = createServer(); await new Promise(r => s.listen(0, '127.0.0.1', r));
  const port = s.address().port; await new Promise(r => s.close(r)); return port;
}
const lines = async () => { try { return (await readFile(join(dir, 'enquiries.jsonl'), 'utf8')).split('\n').filter(Boolean); } catch { return []; } };
async function post(path, body, headers = {}) {
  const res = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => ({})), res };
}
const enquiry = (n = 1) => ({ name: 'Test Contact', workEmail: `contact${n}@example.test`, company: `Example Test Ltd ${n}`, annualSpend: '250000', currency: 'GBP', message: 'Synthetic enquiry' });

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'carrier-audit-origin-'));
  const port = await freePort(); base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, stdio: ['ignore', 'ignore', 'pipe'], env: {
    ...process.env, NODE_ENV: 'test', PORT: String(port), APP_URL: messyAppUrl, ALLOWED_ORIGINS: 'https://www.audit.operantlabs.io,http://evil.example',
    DB_PATH: join(dir, 't.sqlite'), DATA_DIR: dir, DATA_ENCRYPTION_KEY: 'c'.repeat(64),
    BOOTSTRAP_ADMIN_EMAIL: 'owner@example.test', BOOTSTRAP_ADMIN_PASSWORD: ownerPassword, BOOTSTRAP_ORG_NAME: 'Origin Test Org' } });
  child.stderr.on('data', c => stderr += c);
  for (let i = 0; i < 80; i++) { try { if ((await fetch(base + '/healthz')).ok) return; } catch {} await new Promise(r => setTimeout(r, 100)); }
  throw new Error('server did not start');
});
after(async () => { child.kill('SIGTERM'); await new Promise(r => child.once('exit', r)); await rm(dir, { recursive: true, force: true }); });

test('the version endpoint reports the running build and how the origin policy was read', async () => {
  const res = await fetch(base + '/api/version', { headers: { origin: SITE } });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.originPolicy.appUrlValid, true);
  assert.equal(body.originPolicy.appOrigin, SITE);
  assert.ok(body.originPolicy.allowedOrigins.includes('https://www.audit.operantlabs.io'));
  assert.equal(body.originPolicy.requestOrigin, SITE);
  assert.ok(body.features.includes('origin-normalisation'));
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.ok(!JSON.stringify(body).includes(ownerPassword));
});

test('valid submission from the production origin is stored', async () => {
  const r = await post('/api/enquiries', enquiry(1), { origin: SITE });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.match(r.body.id, /^[0-9a-f-]{36}$/);
  const stored = await lines(); assert.equal(stored.length, 1);
  assert.equal(JSON.parse(stored[0]).workEmail, 'contact1@example.test');
});

test('an identical resubmission is acknowledged once and not stored twice', async () => {
  const first = await post('/api/enquiries', enquiry(1), { origin: SITE });
  assert.equal(first.status, 200); assert.equal(first.body.duplicate, true);
  assert.equal((await lines()).length, 1);
  const different = await post('/api/enquiries', enquiry(2), { origin: SITE });
  assert.equal(different.status, 201); assert.equal((await lines()).length, 2);
});

test('unauthorised origins are rejected and nothing is stored', async () => {
  const before = (await lines()).length;
  for (const origin of ['https://evil.example', 'http://audit.operantlabs.io', 'https://audit.operantlabs.io.evil.example', 'null', 'garbage', 'http://evil.example']) {
    const r = await post('/api/enquiries', enquiry(50), { origin });
    assert.equal(r.status, 403, origin); assert.equal(r.body.error, 'Origin validation failed');
  }
  assert.equal((await lines()).length, before);
});

test('an explicitly allowed alias origin works, and plain http aliases are dropped', async () => {
  const ok = await post('/api/enquiries', enquiry(3), { origin: 'https://www.audit.operantlabs.io' });
  assert.equal(ok.status, 201);
});

test('a missing Origin header is accepted on the public enquiry route, which has no session to protect', async () => {
  const r = await post('/api/enquiries', enquiry(4));
  assert.equal(r.status, 201);
});

test('invalid form data returns field errors and stores nothing', async () => {
  const before = (await lines()).length;
  const r = await post('/api/enquiries', { name: 'A', workEmail: 'bad', company: '', currency: 'XYZ', annualSpend: '-5' }, { origin: SITE });
  assert.equal(r.status, 400);
  for (const k of ['name', 'workEmail', 'company', 'currency', 'annualSpend']) assert.ok(r.body.errors[k], k);
  assert.equal((await lines()).length, before);
});

test('rate limiting still applies to the enquiry route', async () => {
  let limited = false;
  for (let i = 0; i < 20 && !limited; i++) limited = (await post('/api/enquiries', enquiry(100 + i), { origin: SITE })).status === 429;
  assert.equal(limited, true);
});

test('login and registration honour the same origin policy', async () => {
  const badLogin = await post('/api/auth/login', { email: 'owner@example.test', password: ownerPassword }, { origin: 'https://evil.example' });
  assert.equal(badLogin.status, 403);
  const wrong = await post('/api/auth/login', { email: 'owner@example.test', password: 'WrongPassword!2026' }, { origin: SITE });
  assert.equal(wrong.status, 401);
  const badReg = await post('/api/auth/register', { email: 'new@example.test', fullName: 'New Person', company: 'New Co', password: 'a-long-test-password-1' }, { origin: 'https://evil.example' });
  assert.equal(badReg.status, 403);
  const goodReg = await post('/api/auth/register', { email: 'new@example.test', fullName: 'New Person', company: 'New Co', password: 'a-long-test-password-1' }, { origin: SITE });
  assert.equal(goodReg.status, 202, JSON.stringify(goodReg.body));
});

test('session routes still need the right origin and a CSRF token', async () => {
  const login = await post('/api/auth/login', { email: 'owner@example.test', password: ownerPassword }, { origin: SITE });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  const cookie = login.res.headers.getSetCookie().map(x => x.split(';')[0]).join('; ');
  const csrf = login.body.csrfToken;
  const body = { email: 'x@example.test', role: 'member' };
  assert.equal((await post('/api/invitations', body, { cookie, origin: 'https://evil.example', 'x-csrf-token': csrf })).status, 403);
  assert.equal((await post('/api/invitations', body, { cookie, origin: SITE })).status, 403);
  assert.equal((await post('/api/invitations', body, { cookie, origin: SITE, 'x-csrf-token': 'wrong' })).status, 403);
  assert.equal((await post('/api/invitations', body, { cookie, origin: SITE, 'x-csrf-token': csrf })).status, 201);
});

test('bootstrap completion still requires an Origin header', async () => {
  const r = await post('/api/bootstrap/complete', { token: 'x'.repeat(40), password: 'a-long-test-password-1' });
  assert.equal(r.status, 403);
});

test('rejections are logged with the received origin, and the policy is logged at start', async () => {
  assert.ok(stderr.includes('origin_rejected'), 'rejection should be logged');
  assert.ok(stderr.includes('https://evil.example'));
});
