import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

async function freePort() {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

// The first pilot release created audits with CHECK(currency = 'EUR'). Existing production data must survive the upgrade.
test('an EUR-only audits table is rebuilt in place, keeping rows and indexes', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'carrier-audit-migrate-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'old.sqlite');
  const old = new DatabaseSync(dbPath);
  old.exec(`CREATE TABLE audits (
    id TEXT PRIMARY KEY, organisation_id TEXT NOT NULL, created_by TEXT NOT NULL, invoice_reference TEXT NOT NULL,
    currency TEXT NOT NULL CHECK(currency = 'EUR'), period_label TEXT NOT NULL, line_count INTEGER NOT NULL,
    flagged_count INTEGER NOT NULL, billed_total_cents INTEGER NOT NULL, candidate_variance_cents INTEGER NOT NULL,
    payload_ciphertext TEXT NOT NULL, payload_nonce TEXT NOT NULL, payload_tag TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL)`);
  old.prepare(`INSERT INTO audits VALUES('a1','org1','u1','OLD-INVOICE','EUR','Oct 2026',10,2,123456,789,'ct','nonce','tag','2026-11-01T00:00:00Z','2099-01-01T00:00:00Z')`).run();
  old.close();

  const port = await freePort();
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: process.cwd(),
    env: { ...process.env, NODE_ENV: 'test', PORT: String(port), APP_URL: `http://127.0.0.1:${port}`, DB_PATH: dbPath, DATA_DIR: dir, DATA_ENCRYPTION_KEY: 'b'.repeat(64) },
    stdio: 'ignore'
  });
  t.after(async () => { child.kill('SIGTERM'); if (child.exitCode === null && child.signalCode === null) await new Promise(r => child.once('exit', r)); });
  let ready = false;
  for (let i = 0; i < 80 && !ready; i++) {
    try { ready = (await fetch(`http://127.0.0.1:${port}/healthz`)).ok; } catch {}
    if (!ready) await new Promise(r => setTimeout(r, 50));
  }
  assert.equal(ready, true, 'server must start on an old database');

  const db = new DatabaseSync(dbPath, { readOnly: true });
  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE name='audits'").get().sql;
  assert.doesNotMatch(sql, /currency\s*=\s*'EUR'/);
  assert.match(sql, /weight_unit/);
  const row = db.prepare('SELECT * FROM audits WHERE id=?').get('a1');
  assert.equal(row.invoice_reference, 'OLD-INVOICE');
  assert.equal(row.billed_total_cents, 123456);
  assert.equal(row.weight_unit, 'kg');
  const indexes = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='audits'").all().map(i => i.name);
  assert.ok(indexes.includes('idx_audits_org_created') && indexes.includes('idx_audits_expiry'));
  assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='audits_rebuilt'").get().n, 0);
  db.close();
});
