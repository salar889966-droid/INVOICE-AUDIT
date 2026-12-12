import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { backupDatabase, verifyDatabase, restoreDatabase, pruneBackups } from '../backup.mjs';

function makeDb(dir) {
  const path = join(dir, 'live.sqlite');
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE orgs(id INTEGER PRIMARY KEY, name TEXT); CREATE TABLE audits(id INTEGER PRIMARY KEY, org_id INTEGER REFERENCES orgs(id), payload BLOB);');
  db.prepare('INSERT INTO orgs(name) VALUES (?)').run('Acme');
  db.prepare('INSERT INTO audits(org_id, payload) VALUES (?, ?)').run(1, Buffer.from('secret-bytes'));
  return { path, db };
}

test('backup is a consistent copy that verifies and restores with the same rows', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bk-'));
  const { path, db } = makeDb(dir);
  const dest = backupDatabase(path, join(dir, 'out', 'b1.sqlite'));
  db.prepare('INSERT INTO orgs(name) VALUES (?)').run('Added after backup');
  db.close();
  const v = verifyDatabase(dest);
  assert.equal(v.ok, true); assert.deepEqual(v.tables, { audits: 1, orgs: 1 });
  const target = join(dir, 'restored.sqlite');
  const r = restoreDatabase(dest, target);
  assert.equal(r.ok, true);
  const rdb = new DatabaseSync(target, { readOnly: true });
  assert.equal(Buffer.from(rdb.prepare('SELECT payload FROM audits').get().payload).toString(), 'secret-bytes');
  rdb.close();
});

test('restore refuses to overwrite without force and keeps a copy when forced', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bk-'));
  const { path, db } = makeDb(dir); db.close();
  const dest = backupDatabase(path, join(dir, 'b.sqlite'));
  assert.throws(() => restoreDatabase(dest, path), /Target exists/);
  restoreDatabase(dest, path, { force: true });
  const kept = readdirSync(dir).filter(f => f.startsWith('live.sqlite.before-restore-'));
  assert.equal(kept.length, 1);
});

test('verify rejects a corrupt file and backup refuses an existing destination', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bk-'));
  const { path, db } = makeDb(dir); db.close();
  const bad = join(dir, 'bad.sqlite'); writeFileSync(bad, 'this is not a database file at all, just text'.repeat(50));
  assert.throws(() => verifyDatabase(bad));
  assert.throws(() => restoreDatabase(bad, join(dir, 'x.sqlite')));
  const dest = backupDatabase(path, join(dir, 'ok.sqlite'));
  assert.throws(() => backupDatabase(path, dest), /already exists/);
  assert.throws(() => backupDatabase(join(dir, 'missing.sqlite')), /not found/);
});

test('pruneBackups keeps only the newest files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bk-'));
  for (const n of ['a', 'b', 'c', 'd']) writeFileSync(join(dir, `carrieraudit-2026-12-0${n === 'a' ? 1 : n === 'b' ? 2 : n === 'c' ? 3 : 4}.sqlite`), 'x');
  const removed = pruneBackups(dir, 2);
  assert.equal(removed.length, 2); assert.ok(!existsSync(join(dir, removed[0])));
});
