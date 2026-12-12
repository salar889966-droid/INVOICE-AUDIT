// Backup, verify and restore for the Carrier Audit SQLite database.
// Usage:
//   node backup.mjs backup [destination.sqlite]     consistent snapshot (default: <db dir>/backups/carrieraudit-<timestamp>.sqlite)
//   node backup.mjs verify <backup.sqlite>           integrity check plus table row counts
//   node backup.mjs restore <backup.sqlite> [target] copy a verified backup to target (default: DB_PATH); refuses to overwrite unless --force
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, copyFileSync, statSync, readdirSync, unlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const IS_PROD = process.env.NODE_ENV === 'production';
const ROOT = dirname(fileURLToPath(import.meta.url));
export const defaultDbPath = () => process.env.DB_PATH || (IS_PROD ? '/data/carrieraudit.sqlite' : join(ROOT, 'data', 'carrieraudit.sqlite'));

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');
const q = p => `'${String(p).replace(/'/g, "''")}'`;

export function backupDatabase(dbPath, destination) {
  if (!existsSync(dbPath)) throw new Error(`Database not found at ${dbPath}`);
  const dest = resolve(destination || join(dirname(dbPath), 'backups', `carrieraudit-${stamp()}.sqlite`));
  if (existsSync(dest)) throw new Error(`Destination already exists: ${dest}`);
  mkdirSync(dirname(dest), { recursive: true });
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try { db.exec(`VACUUM INTO ${q(dest)}`); } finally { db.close(); }
  return dest;
}

export function verifyDatabase(file) {
  if (!existsSync(file)) throw new Error(`File not found: ${file}`);
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const integrity = db.prepare('PRAGMA integrity_check').all().map(r => Object.values(r)[0]);
    const fk = db.prepare('PRAGMA foreign_key_check').all();
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(r => r.name);
    const counts = Object.fromEntries(tables.map(t => [t, Number(db.prepare(`SELECT COUNT(*) AS n FROM "${t.replace(/"/g, '""')}"`).get().n)]));
    const ok = integrity.length === 1 && integrity[0] === 'ok' && fk.length === 0;
    return { ok, integrity, foreignKeyViolations: fk.length, tables: counts, bytes: statSync(file).size };
  } finally { db.close(); }
}

export function restoreDatabase(backup, target, { force = false } = {}) {
  const check = verifyDatabase(backup);
  if (!check.ok) throw new Error('Backup failed verification, not restoring.');
  if (existsSync(target) && !force) throw new Error(`Target exists: ${target}. Re-run with --force after stopping the app and taking a backup of the current file.`);
  mkdirSync(dirname(target), { recursive: true });
  if (existsSync(target)) copyFileSync(target, `${target}.before-restore-${stamp()}`);
  for (const ext of ['-wal', '-shm']) if (existsSync(target + ext)) unlinkSync(target + ext);
  copyFileSync(backup, target);
  return verifyDatabase(target);
}

export function pruneBackups(dir, keep = 14) {
  if (!existsSync(dir)) return [];
  const files = readdirSync(dir).filter(f => /^carrieraudit-.*\.sqlite$/.test(f)).sort();
  const remove = files.slice(0, Math.max(0, files.length - keep));
  for (const f of remove) unlinkSync(join(dir, f));
  return remove;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, a, b, ...rest] = process.argv.slice(2);
  const force = process.argv.includes('--force');
  try {
    if (cmd === 'backup') {
      const dest = backupDatabase(defaultDbPath(), a && !a.startsWith('--') ? a : undefined);
      const v = verifyDatabase(dest);
      console.log(JSON.stringify({ backup: dest, ...v }, null, 2));
      if (!v.ok) process.exit(2);
      console.log('Note: the encryption key file (.carrier-audit-encryption-key next to the database, or DATA_ENCRYPTION_KEY) is NOT in this backup. Without that key, encrypted audit data cannot be read. Store it separately.');
    } else if (cmd === 'verify' && a) {
      const v = verifyDatabase(a); console.log(JSON.stringify(v, null, 2)); process.exit(v.ok ? 0 : 2);
    } else if (cmd === 'restore' && a) {
      const target = b && !b.startsWith('--') ? b : defaultDbPath();
      console.log(JSON.stringify(restoreDatabase(a, target, { force }), null, 2));
    } else {
      console.error('Usage: node backup.mjs backup [dest] | verify <file> | restore <backup> [target] [--force]'); process.exit(1);
    }
  } catch (e) { console.error(e.message); process.exit(1); }
}
