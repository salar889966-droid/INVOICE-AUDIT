import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, stat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';

const ROOT = new URL('..', import.meta.url).pathname;
const adminEmail = 'first-admin@example.test';
const adminPassword = 'A-Very-Strong-Owner-Password-2026!';
let directory, dbPath, keyPath, baseUrl, child, output = '';

async function freePort() {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}
async function start() {
  output = '';
  child = spawn(process.execPath, ['server.mjs'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(new URL(baseUrl).port),
      APP_URL: baseUrl,
      NODE_ENV: 'production',
      DB_PATH: dbPath,
      BOOTSTRAP_ADMIN_EMAIL: adminEmail,
      BOOTSTRAP_ORG_NAME: 'Operant Labs Test'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', chunk => output += chunk.toString());
  child.stderr.on('data', chunk => output += chunk.toString());
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(baseUrl + '/readyz'); if (r.ok) return; } catch {}
    if (child.exitCode !== null) throw new Error('Server exited before readiness: ' + output);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Server did not become ready: ' + output);
}
async function stop() {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise(resolve => child.once('exit', resolve));
  }
}
async function request(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (options.body !== undefined) headers.set('content-type', 'application/json');
  const response = await fetch(baseUrl + path, { ...options, headers, redirect: 'manual' });
  const body = (response.headers.get('content-type') || '').includes('application/json') ? await response.json() : await response.text();
  return { response, body };
}

test('production first boot creates persistent encryption key and one-time owner setup', async t => {
  directory = await mkdtemp(join(tmpdir(), 'carrier-audit-bootstrap-'));
  dbPath = join(directory, 'carrier-audit.sqlite');
  keyPath = join(directory, '.carrier-audit-encryption-key');
  baseUrl = `http://127.0.0.1:${await freePort()}`;
  t.after(async () => { await stop(); await rm(directory, { recursive: true, force: true }); });

  await start();
  const keyBefore = await readFile(keyPath);
  assert.equal(keyBefore.length, 32);
  assert.equal((await stat(keyPath)).mode & 0o777, 0o600);
  assert.match((await request('/portal')).body, /INITIAL PLATFORM OWNER/);

  const setupLine = output.split(/\r?\n/).find(line => line.includes('platform_owner_setup_required'));
  assert.ok(setupLine, 'server must emit a one-time setup URL for project operators');
  const setupEvent = JSON.parse(setupLine);
  assert.match(setupEvent.setupUrl, /\/portal\?setup=/);
  assert.ok(Date.parse(setupEvent.expiresAt) > Date.now());
  const setupToken = new URL(setupEvent.setupUrl).searchParams.get('setup');
  assert.ok(setupToken && setupToken.length >= 40);

  const inspected = await request('/api/bootstrap/inspect?token=' + encodeURIComponent(setupToken));
  assert.equal(inspected.response.status, 200);
  assert.equal(inspected.body.email, adminEmail);
  assert.equal(inspected.body.organisationName, 'Operant Labs Test');

  const completed = await request('/api/bootstrap/complete', { method: 'POST', headers: { origin: baseUrl }, body: JSON.stringify({ token: setupToken, password: adminPassword }) });
  assert.equal(completed.response.status, 201, JSON.stringify(completed.body));
  assert.equal(completed.body.user.platformAdmin, true);
  assert.equal(completed.body.user.email, adminEmail);
  const cookies = completed.response.headers.getSetCookie().map(cookie => cookie.split(';')[0]).join('; ');
  const me = await request('/api/auth/me', { headers: { cookie: cookies } });
  assert.equal(me.response.status, 200);
  assert.equal(me.body.user.platformAdmin, true);

  const replay = await request('/api/bootstrap/complete', { method: 'POST', headers: { origin: baseUrl }, body: JSON.stringify({ token: setupToken, password: adminPassword }) });
  assert.equal(replay.response.status, 404, 'one-time setup token cannot be reused');

  await stop();
  await start();
  assert.deepEqual(await readFile(keyPath), keyBefore, 'restarts must reuse the same encryption key');
  const login = await request('/api/auth/login', { method: 'POST', body: JSON.stringify({ email: adminEmail, password: adminPassword }) });
  assert.equal(login.response.status, 200, JSON.stringify(login.body));
  assert.equal(login.body.user.platformAdmin, true);
});
