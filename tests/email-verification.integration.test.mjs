import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { randomBytes, scryptSync } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mailConfigured, verificationEmail, activationEmail } from '../mail.mjs';

const ROOT = new URL('..', import.meta.url).pathname;
const SECRET = 'smtp-secret-do-not-leak';
let dir, dbPath, mailFile, baseUrl, child, output = '', owner;

async function freePort() { const s = createServer(); await new Promise(r => s.listen(0, '127.0.0.1', r)); const p = s.address().port; await new Promise(r => s.close(r)); return p; }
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
async function mails() { try { return (await readFile(mailFile, 'utf8')).trim().split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } }
const linkFrom = mail => new URL(mail.text.match(/https?:\/\/\S+/)[0]);
const reg = (n) => ({ fullName: 'Jane Buyer', company: `Buyer ${n} Ltd`, email: `jane${n}@buyer.example`, password: 'A-long-password-2026' });

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'carrier-audit-mail-')); dbPath = join(dir, 't.sqlite'); mailFile = join(dir, 'mail.jsonl');
  const port = await freePort(); baseUrl = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env: { ...process.env, PORT: String(port), APP_URL: baseUrl, NODE_ENV: 'test', DB_PATH: dbPath, DATA_ENCRYPTION_KEY: randomBytes(32).toString('hex'), BOOTSTRAP_ADMIN_EMAIL: 'owner@example.test', BOOTSTRAP_ADMIN_PASSWORD: 'OwnerPassword!2026', MAIL_TRANSPORT: 'capture', MAIL_CAPTURE_FILE: mailFile, SMTP_PASS: SECRET, VERIFY_RESEND_COOLDOWN_SECONDS: '0' } });
  child.stdout.on('data', c => output += c); child.stderr.on('data', c => output += c);
  for (let i = 0; i < 80; i++) { try { if ((await fetch(baseUrl + '/healthz')).ok) break; } catch {} await new Promise(r => setTimeout(r, 100)); }
  owner = await login('owner@example.test', 'OwnerPassword!2026');
});
after(async () => { child?.kill(); await rm(dir, { recursive: true, force: true }); });

test('mail templates escape input and mailConfigured follows the environment', () => {
  const m = verificationEmail({ name: '<b>Eve</b>', url: 'https://x.test/v?token=a', hours: 24 });
  assert.ok(!m.html.includes('<b>Eve</b>')); assert.match(m.html, /&lt;b&gt;Eve/); assert.match(m.text, /24 hours/);
  assert.match(activationEmail({ name: 'A', company: 'C & D', url: 'https://x.test/portal' }).html, /C &amp; D/);
  assert.equal(mailConfigured({}), false); assert.equal(mailConfigured({ SMTP_HOST: 'smtp.example.test' }), true);
});

test('register emails a link; approval needs the confirmed email; the link works once; activation email follows', async () => {
  const r = reg(1);
  assert.equal((await request('/api/auth/register', { method: 'POST', body: JSON.stringify(r) })).response.status, 202);
  const [m] = (await mails()).filter(x => x.to === r.email); assert.ok(m); assert.match(m.subject, /Confirm your email/);
  const link = linkFrom(m); assert.equal(link.pathname, '/verify-email');
  // pending and unconfirmed: sign-in explains, approval refused
  const early = await request('/api/auth/login', { method: 'POST', body: JSON.stringify({ email: r.email, password: r.password }) });
  assert.equal(early.response.status, 403); assert.match(early.body.error, /Confirm your email/);
  const list = await request('/api/registrations', {}, owner); const row = list.body.registrations.find(x => x.email === r.email);
  assert.equal(row.emailConfirmed, false); assert.equal(list.body.emailConfirmationRequired, true);
  assert.equal((await request(`/api/registrations/${row.id}/approve`, { method: 'POST', body: '{}' }, owner)).response.status, 409);
  // page loads, bad token rejected, real token works exactly once
  assert.equal((await request('/verify-email')).response.status, 200);
  assert.equal((await request('/api/auth/verify-email', { method: 'POST', body: JSON.stringify({ token: 'x'.repeat(40) }) })).response.status, 400);
  const token = link.searchParams.get('token');
  assert.equal((await request('/api/auth/verify-email', { method: 'POST', body: JSON.stringify({ token }) })).response.status, 200);
  assert.equal((await request('/api/auth/verify-email', { method: 'POST', body: JSON.stringify({ token }) })).response.status, 400);
  // now the sign-in message is about approval, approval succeeds and sends the activation email
  const wait = await request('/api/auth/login', { method: 'POST', body: JSON.stringify({ email: r.email, password: r.password }) });
  assert.match(wait.body.error, /waiting for approval/);
  assert.equal((await request(`/api/registrations/${row.id}/approve`, { method: 'POST', body: '{}' }, owner)).response.status, 200);
  assert.ok((await mails()).some(x => x.to === r.email && /workspace is ready/.test(x.subject)));
  const session = await login(r.email, r.password); assert.equal(session.user.role, 'owner');
  const status = await request('/api/billing/status', {}, session); assert.equal(status.response.status, 200); assert.equal(status.body.billingEnabled, false);
});

test('resend revokes the earlier link and issues a working new one; expired links are refused', async () => {
  const r = reg(2);
  await request('/api/auth/register', { method: 'POST', body: JSON.stringify(r) });
  const first = linkFrom((await mails()).filter(x => x.to === r.email).at(-1)).searchParams.get('token');
  assert.equal((await request('/api/auth/resend-verification', { method: 'POST', body: JSON.stringify({ email: r.email }) })).response.status, 202);
  assert.equal((await request('/api/auth/resend-verification', { method: 'POST', body: JSON.stringify({ email: 'nobody@nowhere.example' }) })).response.status, 202);
  const sent = (await mails()).filter(x => x.to === r.email); assert.equal(sent.length, 2);
  assert.equal((await request('/api/auth/verify-email', { method: 'POST', body: JSON.stringify({ token: first }) })).response.status, 400);
  const second = linkFrom(sent[1]).searchParams.get('token');
  const db = new DatabaseSync(dbPath);
  db.prepare("UPDATE email_verifications SET expires_at='2000-01-01T00:00:00.000Z' WHERE revoked_at IS NULL AND used_at IS NULL").run(); db.close();
  assert.equal((await request('/api/auth/verify-email', { method: 'POST', body: JSON.stringify({ token: second }) })).response.status, 400);
});

test('a user without a verified email can sign in but cannot use billing routes', async () => {
  const db = new DatabaseSync(dbPath); const salt = randomBytes(16).toString('hex'); const hash = scryptSync('UnverifiedPass!2026', salt, 64).toString('hex'); const now = new Date().toISOString();
  db.prepare("INSERT INTO organisations(id,name,created_at) VALUES('o-unv','Unverified Ltd',?)").run(now);
  db.prepare("INSERT INTO users(id,email,password_hash,password_salt,status,created_at) VALUES('u-unv','unv@example.test',?,?,'active',?)").run(hash, salt, now);
  db.prepare("INSERT INTO memberships(organisation_id,user_id,role,created_at) VALUES('o-unv','u-unv','owner',?)").run(now); db.close();
  const s = await login('unv@example.test', 'UnverifiedPass!2026');
  const r = await request('/api/billing/status', {}, s); assert.equal(r.response.status, 403); assert.equal(r.body.code, 'email_not_verified');
});

test('tokens are stored hashed, the email log has no bodies, and secrets never reach logs or mail', async () => {
  const db = new DatabaseSync(dbPath);
  const link = linkFrom((await mails()).find(x => /Confirm your email/.test(x.subject))); const token = link.searchParams.get('token');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM email_verifications WHERE token_hash=?').get(token).c, 0);
  const cols = db.prepare('PRAGMA table_info(email_log)').all().map(c => c.name); assert.deepEqual(cols.sort(), ['created_at', 'error', 'id', 'status', 'template', 'to_email']);
  assert.ok(db.prepare("SELECT COUNT(*) c FROM email_log WHERE status='sent'").get().c >= 3); db.close();
  assert.ok(!output.includes(SECRET)); assert.ok(!(await readFile(mailFile, 'utf8')).includes(SECRET));
});
