import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

test('sales page, SVG assets and enquiry API work on the full platform server', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'carrier-audit-sales-'));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(port),
      APP_URL: base,
      DB_PATH: join(dir, 'platform.sqlite'),
      DATA_DIR: dir,
      DATA_ENCRYPTION_KEY: 'a'.repeat(64)
    },
    stdio: 'ignore'
  });
  t.after(async () => {
    child.kill('SIGTERM');
    if (child.exitCode === null && child.signalCode === null) await new Promise(resolve => child.once('exit', resolve));
    await rm(dir, { recursive: true, force: true });
  });

  let ready = false;
  for (let i = 0; i < 80; i++) {
    if (child.exitCode !== null) throw new Error('Platform server exited before becoming ready');
    try {
      const response = await fetch(`${base}/healthz`);
      if (response.ok) { ready = true; break; }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.equal(ready, true, 'platform server should become healthy');

  const page = await fetch(`${base}/sales`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Carrier Invoice Audit/);

  const asset = await fetch(`${base}/assets/hero-courier.svg`);
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get('content-type') || '', /image\/svg\+xml/);

  const invalid = await fetch(`${base}/api/enquiries`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: base },
    body: JSON.stringify({ name: 'A', workEmail: 'bad', company: '' })
  });
  assert.equal(invalid.status, 400);

  const response = await fetch(`${base}/api/enquiries`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: base },
    body: JSON.stringify({ name: 'Test Contact', workEmail: 'test@example.com', company: 'Example Ltd', annualSpend: '250000' })
  });
  assert.equal(response.status, 201);
  const saved = await readFile(join(dir, 'enquiries.jsonl'), 'utf8');
  assert.match(saved, /test@example\.com/);
});
