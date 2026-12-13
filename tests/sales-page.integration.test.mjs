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

  const rootPage = await fetch(`${base}/`);
  assert.equal(rootPage.status, 200);
  assert.match(await rootPage.text(), /Carrier Invoice Audit/, 'the root domain should serve the public sales page');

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

test('legal pages, robots, sitemap, logo and SEO tags are served', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'carrier-audit-seo-'));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: process.cwd(),
    env: { ...process.env, NODE_ENV: 'test', PORT: String(port), APP_URL: base, DB_PATH: join(dir, 'platform.sqlite'), DATA_DIR: dir, DATA_ENCRYPTION_KEY: 'a'.repeat(64) },
    stdio: 'ignore'
  });
  t.after(async () => {
    child.kill('SIGTERM');
    if (child.exitCode === null && child.signalCode === null) await new Promise(resolve => child.once('exit', resolve));
    await rm(dir, { recursive: true, force: true });
  });
  let ready = false;
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(`${base}/healthz`)).ok) { ready = true; break; } } catch {}
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.equal(ready, true);

  const sales = await (await fetch(`${base}/sales`)).text();
  assert.match(sales, new RegExp(`<link rel="canonical" href="${base}/sales">`));
  assert.match(sales, /<meta name="robots" content="noindex, nofollow">/, 'local and railway.app hosts must not be indexed');
  assert.doesNotMatch(sales, /\{\{(APP_URL|ROBOTS)\}\}/, 'template tokens must be replaced');
  assert.doesNotMatch(sales, /raw\.githubusercontent\.com/, 'logo must be self-hosted');
  assert.doesNotMatch(sales, /Sifted|33\.3%|41\.9%/, 'unsourced claims must stay removed');
  assert.match(sales, /href="\/privacy"/);
  assert.match(sales, /href="\/terms"/);
  const ld = sales.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  assert.ok(ld, 'structured data present');
  JSON.parse(ld[1].replaceAll(base, 'http://example.test'));

  for (const path of ['/privacy', '/terms']) {
    const res = await fetch(`${base}${path}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');
    assert.match(await res.text(), /Operant Labs Internationnal Limited/);
  }
  const logo = await fetch(`${base}/assets/logo.png`);
  assert.equal(logo.status, 200);
  assert.equal(logo.headers.get('content-type'), 'image/png');
  const robots = await (await fetch(`${base}/robots.txt`)).text();
  assert.match(robots, /Disallow: \//);
  assert.equal((await fetch(`${base}/sitemap.xml`)).status, 404);
  assert.equal((await fetch(`${base}/privacy`, { method: 'HEAD' })).status, 200, 'HEAD on public pages');
  assert.equal((await fetch(`${base}/api/enquiries`)).status, 401, 'enquiry list requires a signed-in platform owner');
  const demoPage = await (await fetch(`${base}/sales`)).text(); assert.match(demoPage, /id="demoBtn"/);
  const demo = await (await fetch(`${base}/api/demo`)).json(); assert.equal(demo.demo, true); assert.ok(demo.rows.length >= 1);
  for (const f of ['bricolage.woff2','inter.woff2']) { const r = await fetch(`${base}/assets/${f}`); assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'font/woff2'); assert.ok((await r.arrayBuffer()).byteLength > 10000); }
  assert.equal((await fetch(`${base}/assets/nope.png`)).status, 404);
});
