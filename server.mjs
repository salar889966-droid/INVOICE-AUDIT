import { normalizeOrigin, buildAllowedOrigins, checkOrigin } from './origin.mjs';
import http from 'node:http';
import { readFile, mkdir, open, chmod } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import {
  createCipheriv, createDecipheriv, createHash, randomBytes,
  scryptSync, timingSafeEqual
} from 'node:crypto';
import { parseCsv, runAudit, downloadCsv, checkColumns, CURRENCIES, WEIGHT_UNITS } from './mvp/audit-engine.mjs';
import { storeEnquiry, listEnquiries } from './enquiries.mjs';
import { mailConfigured, sendMail, verificationEmail, activationEmail, paymentConfirmedEmail } from './mail.mjs';
import { validatePlan, addInterval, renewalInvoiceDue, INVOICE_DUE_DAYS } from './billing.mjs';
import { buildInvoice, invoiceNumber, invoiceToken, tokenMatches, renderInvoiceHtml, isoDate, addDays, formatMoney } from './invoices.mjs';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const NODE_ENV = process.env.NODE_ENV || 'development';
const IS_PROD = NODE_ENV === 'production';
const MAX_BODY_BYTES = Math.max(1, Number(process.env.MAX_UPLOAD_MB || 20)) * 1024 * 1024;
const SESSION_TTL_HOURS = Math.min(24, Math.max(1, Number(process.env.SESSION_TTL_HOURS || 12)));
const INVITE_TTL_HOURS = Math.min(168, Math.max(1, Number(process.env.INVITE_TTL_HOURS || 72)));
const RETENTION_DAYS = Math.min(365, Math.max(7, Number(process.env.AUDIT_RETENTION_DAYS || 90)));
const STARTED_AT = new Date().toISOString();
const APP_URL_RAW = String(process.env.APP_URL || `http://localhost:${PORT}`);
const APP_URL = normalizeOrigin(APP_URL_RAW) || APP_URL_RAW.trim().replace(/\/$/, '');
const ALLOWED_ORIGINS = buildAllowedOrigins(APP_URL_RAW, process.env.ALLOWED_ORIGINS);
console.log(JSON.stringify({level:'info',event:'origin_policy',appUrl:APP_URL,allowedOrigins:[...ALLOWED_ORIGINS],appUrlValid:Boolean(normalizeOrigin(APP_URL_RAW))}));
/** Sends 403 and returns true when the request's Origin header is not allowed. */
function rejectBadOrigin(req, res, options) {
  const verdict = checkOrigin(req.headers.origin, ALLOWED_ORIGINS, options);
  if (verdict.ok) return false;
  console.warn(JSON.stringify({level:'warn',event:'origin_rejected',reason:verdict.reason,method:req.method,path:String(req.url||'').split('?')[0].slice(0,120),receivedOrigin:String(req.headers.origin||'').slice(0,200),allowedOrigins:[...ALLOWED_ORIGINS]}));
  json(res,403,{error:'Origin validation failed'});
  return true;
}
const DB_PATH = process.env.DB_PATH || (IS_PROD ? '/data/carrieraudit.sqlite' : join(ROOT, 'data', 'carrieraudit.sqlite'));
const COOKIE_NAME = IS_PROD ? '__Host-caa_session' : 'caa_session';
const CSRF_COOKIE_NAME = 'caa_csrf';


async function loadEncryptionKey() {
  const raw = process.env.DATA_ENCRYPTION_KEY;
  if (raw) {
    const key = /^[a-f0-9]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
    if (key.length !== 32) throw new Error('DATA_ENCRYPTION_KEY must be 32 bytes encoded as 64 hex characters or base64');
    return key;
  }
  // Closed-pilot fallback: generate once and keep the key on the persistent data volume.
  const keyPath = join(dirname(DB_PATH), '.carrier-audit-encryption-key');
  try {
    const handle = await open(keyPath, 'wx', 0o600);
    const generated = randomBytes(32);
    try { await handle.writeFile(generated); await handle.sync(); }
    finally { await handle.close(); }
    await chmod(keyPath, 0o600);
    console.info(JSON.stringify({level:'info',event:'encryption_key_initialized'}));
    return generated;
  } catch (error) { if (error.code !== 'EEXIST') throw error; }
  const existing = await readFile(keyPath);
  if (existing.length !== 32) throw new Error('Persistent encryption key file is invalid; do not replace it while encrypted audit data exists');
  await chmod(keyPath, 0o600);
  return existing;
}

await mkdir(dirname(DB_PATH), { recursive: true });
const ENCRYPTION_KEY = await loadEncryptionKey();
const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA foreign_keys = ON;
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = FULL;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS organisations (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('active','disabled')),
    is_platform_admin INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    last_login_at TEXT
  );
  CREATE TABLE IF NOT EXISTS memberships (
    organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK(role IN ('owner','admin','member','viewer')),
    created_at TEXT NOT NULL,
    PRIMARY KEY (organisation_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS registrations (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    full_name TEXT NOT NULL,
    company TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('pending','approved','rejected')),
    created_at TEXT NOT NULL,
    decided_at TEXT
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    csrf_hash TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);
  CREATE TABLE IF NOT EXISTS invitations (
    id TEXT PRIMARY KEY,
    organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
    email TEXT NOT NULL COLLATE NOCASE,
    role TEXT NOT NULL CHECK(role IN ('owner','admin','member','viewer')),
    token_hash TEXT NOT NULL UNIQUE,
    created_by TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    accepted_at TEXT,
    revoked_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_invites_org ON invitations(organisation_id, created_at DESC);
  CREATE TABLE IF NOT EXISTS audits (
    id TEXT PRIMARY KEY,
    organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
    created_by TEXT NOT NULL REFERENCES users(id),
    invoice_reference TEXT NOT NULL,
    currency TEXT NOT NULL CHECK(length(currency) = 3),
    weight_unit TEXT NOT NULL DEFAULT 'kg',
    period_label TEXT NOT NULL,
    line_count INTEGER NOT NULL,
    flagged_count INTEGER NOT NULL,
    billed_total_cents INTEGER NOT NULL,
    candidate_variance_cents INTEGER NOT NULL,
    payload_ciphertext TEXT NOT NULL,
    payload_nonce TEXT NOT NULL,
    payload_tag TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_audits_org_created ON audits(organisation_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_audits_expiry ON audits(expires_at);
  CREATE TABLE IF NOT EXISTS audit_log (
    id TEXT PRIMARY KEY,
    organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
    actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    action TEXT NOT NULL,
    resource_type TEXT NOT NULL,
    resource_id TEXT,
    metadata_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_audit_log_org_created ON audit_log(organisation_id, created_at DESC);
  CREATE TABLE IF NOT EXISTS bootstrap_setups (
    id TEXT PRIMARY KEY, email TEXT NOT NULL COLLATE NOCASE, organisation_name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_bootstrap_setups_expiry ON bootstrap_setups(expires_at);
`);
// Forward-compatible additive migration for previously created pilot databases.
const userColumns = db.prepare('PRAGMA table_info(users)').all().map(column => column.name);
if (!userColumns.includes('is_platform_admin')) db.exec('ALTER TABLE users ADD COLUMN is_platform_admin INTEGER NOT NULL DEFAULT 0');
if (!userColumns.includes('email_verified_at')) {
  db.exec('ALTER TABLE users ADD COLUMN email_verified_at TEXT');
  db.exec('UPDATE users SET email_verified_at=created_at WHERE email_verified_at IS NULL'); // accounts that exist were created by the platform owner or an invitation
}
const registrationColumns = db.prepare('PRAGMA table_info(registrations)').all().map(column => column.name);
if (!registrationColumns.includes('email_verified_at')) db.exec('ALTER TABLE registrations ADD COLUMN email_verified_at TEXT');
db.exec(`
  CREATE TABLE IF NOT EXISTS email_verifications (
    id TEXT PRIMARY KEY,
    registration_id TEXT NOT NULL REFERENCES registrations(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at TEXT,
    revoked_at TEXT
  );
  CREATE TABLE IF NOT EXISTS email_log (
    id TEXT PRIMARY KEY,
    to_email TEXT NOT NULL,
    template TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('sent','failed')),
    error TEXT,
    created_at TEXT NOT NULL
  );
`);
db.exec(`
  CREATE TABLE IF NOT EXISTS plans (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    amount_minor INTEGER NOT NULL CHECK(amount_minor > 0),
    currency TEXT NOT NULL CHECK(length(currency) = 3),
    interval TEXT NOT NULL CHECK(interval IN ('month','year')),
    trial_days INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS subscriptions (
    id TEXT PRIMARY KEY,
    organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
    plan_id TEXT NOT NULL REFERENCES plans(id),
    plan_name TEXT NOT NULL,
    amount_minor INTEGER NOT NULL,
    currency TEXT NOT NULL,
    interval TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('incomplete','trialing','active','past_due','cancelled')),
    start_date TEXT,
    current_period_start TEXT,
    current_period_end TEXT,
    renewal_date TEXT,
    cancel_requested_at TEXT,
    cancelled_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_subscriptions_org ON subscriptions(organisation_id, created_at DESC);
  CREATE TABLE IF NOT EXISTS subscription_invoices (
    invoice_id TEXT PRIMARY KEY REFERENCES invoices(id),
    subscription_id TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
    period_start TEXT NOT NULL,
    period_end TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('initial','renewal'))
  );
`);
// Pilot databases created before multi-currency support have CHECK(currency = 'EUR') on audits. SQLite cannot alter a CHECK,
// so rebuild the table once, keeping every row, and add the weight_unit column.
const auditsDefinition = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='audits'").get()?.sql || '';
if (/currency\s*=\s*'EUR'/.test(auditsDefinition)) {
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN');
  try {
    db.exec(`CREATE TABLE audits_rebuilt (
      id TEXT PRIMARY KEY,
      organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
      created_by TEXT NOT NULL REFERENCES users(id),
      invoice_reference TEXT NOT NULL,
      currency TEXT NOT NULL CHECK(length(currency) = 3),
      weight_unit TEXT NOT NULL DEFAULT 'kg',
      period_label TEXT NOT NULL,
      line_count INTEGER NOT NULL,
      flagged_count INTEGER NOT NULL,
      billed_total_cents INTEGER NOT NULL,
      candidate_variance_cents INTEGER NOT NULL,
      payload_ciphertext TEXT NOT NULL,
      payload_nonce TEXT NOT NULL,
      payload_tag TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    )`);
    db.exec(`INSERT INTO audits_rebuilt (id,organisation_id,created_by,invoice_reference,currency,weight_unit,period_label,line_count,flagged_count,billed_total_cents,candidate_variance_cents,payload_ciphertext,payload_nonce,payload_tag,created_at,expires_at)
      SELECT id,organisation_id,created_by,invoice_reference,currency,'kg',period_label,line_count,flagged_count,billed_total_cents,candidate_variance_cents,payload_ciphertext,payload_nonce,payload_tag,created_at,expires_at FROM audits`);
    db.exec('DROP TABLE audits');
    db.exec('ALTER TABLE audits_rebuilt RENAME TO audits');
    db.exec('CREATE INDEX IF NOT EXISTS idx_audits_org_created ON audits(organisation_id, created_at DESC)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_audits_expiry ON audits(expires_at)');
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  finally { db.exec('PRAGMA foreign_keys = ON'); }
}

db.exec(`
  CREATE TABLE IF NOT EXISTS invoices (
    id TEXT PRIMARY KEY,
    number TEXT NOT NULL UNIQUE,
    customer_name TEXT NOT NULL,
    customer_email TEXT NOT NULL,
    customer_address TEXT NOT NULL DEFAULT '',
    customer_tax_id TEXT NOT NULL DEFAULT '',
    currency TEXT NOT NULL CHECK(length(currency) = 3),
    issue_date TEXT NOT NULL,
    due_date TEXT NOT NULL,
    tax_label TEXT NOT NULL DEFAULT '',
    tax_rate_bp INTEGER NOT NULL DEFAULT 0,
    lines_json TEXT NOT NULL,
    subtotal_minor INTEGER NOT NULL,
    tax_minor INTEGER NOT NULL,
    total_minor INTEGER NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'issued' CHECK(status IN ('issued','paid','void')),
    paid_at TEXT,
    payment_reference TEXT,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_invoices_created ON invoices(created_at DESC);
  CREATE TABLE IF NOT EXISTS invoice_counters (year INTEGER PRIMARY KEY, last_number INTEGER NOT NULL);
`);
// Seller details shown on invoices. Bank details are supplied per currency through Railway variables, never stored in code.
const envText = value => String(value || '').replace(/\\n/g, '\n').trim();
const COMPANY = {
  name: process.env.COMPANY_NAME || 'Operant Labs Internationnal Limited',
  address: envText(process.env.COMPANY_ADDRESS) || 'Office 1212, 182 to 184 High Street, North Area 1/1\nEast Ham, London\nUnited Kingdom',
  email: process.env.INVOICE_EMAIL || 'billing@operantlabs.io',
  number: process.env.COMPANY_NUMBER || '',
  vatNumber: process.env.COMPANY_VAT_NUMBER || ''
};
const bankDetailsFor = currency => envText(process.env[`BANK_DETAILS_${currency}`]);

const nowIso = () => new Date().toISOString();
const uuid = () => randomBytes(16).toString('hex');
const sha256 = value => createHash('sha256').update(value).digest('hex');
const VERIFY_TTL_HOURS = Math.min(72, Math.max(1, Number(process.env.EMAIL_VERIFY_TTL_HOURS || 24)));
const VERIFY_RESEND_COOLDOWN_MS = Math.max(0, Number(process.env.VERIFY_RESEND_COOLDOWN_SECONDS ?? 60)) * 1000;
async function deliverEmail(to, template, content) {
  const id = randomBytes(16).toString('hex');
  try {
    await sendMail({ to, ...content });
    db.prepare("INSERT INTO email_log(id,to_email,template,status,error,created_at) VALUES(?,?,?, 'sent',NULL,?)").run(id,to,template,new Date().toISOString());
    return true;
  } catch (error) {
    db.prepare("INSERT INTO email_log(id,to_email,template,status,error,created_at) VALUES(?,?,?, 'failed',?,?)").run(id,to,template,String(error?.code || error?.message || 'send failed').slice(0,120),new Date().toISOString());
    console.warn(JSON.stringify({ level: 'warn', event: 'email_send_failed', template }));
    return false;
  }
}
/** Revoke earlier links, store a hashed single-use token and email the link. */
async function issueVerification(reg) {
  const now = new Date().toISOString();
  db.prepare('UPDATE email_verifications SET revoked_at=? WHERE registration_id=? AND used_at IS NULL AND revoked_at IS NULL').run(now,reg.id);
  const token = randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO email_verifications(id,registration_id,token_hash,created_at,expires_at) VALUES(?,?,?,?,?)')
    .run(randomBytes(16).toString('hex'),reg.id,sha256(token),now,new Date(Date.now()+VERIFY_TTL_HOURS*3600_000).toISOString());
  const url = `${APP_URL}/verify-email?token=${encodeURIComponent(token)}`;
  return deliverEmail(reg.email,'verification',verificationEmail({ name: reg.full_name, url, hours: VERIFY_TTL_HOURS }));
}
const json = (res, status, data, headers = {}) => {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'same-origin',
    'x-frame-options': 'DENY',
    'permissions-policy': 'camera=(), microphone=(), geolocation=()',
    ...(IS_PROD ? { 'strict-transport-security': 'max-age=31536000; includeSubDomains' } : {}),
    ...headers
  });
  res.end(body);
};
function encryptJson(value) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', ENCRYPTION_KEY, nonce);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return { ciphertext: ciphertext.toString('base64'), nonce: nonce.toString('base64'), tag: cipher.getAuthTag().toString('base64') };
}
function decryptJson(record) {
  const decipher = createDecipheriv('aes-256-gcm', ENCRYPTION_KEY, Buffer.from(record.payload_nonce, 'base64'));
  decipher.setAuthTag(Buffer.from(record.payload_tag, 'base64'));
  const plain = Buffer.concat([decipher.update(Buffer.from(record.payload_ciphertext, 'base64')), decipher.final()]);
  return JSON.parse(plain.toString('utf8'));
}
function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  return { salt, hash: scryptSync(password, salt, 64).toString('hex') };
}
function passwordMatches(password, salt, stored) {
  const actual = scryptSync(password, salt, 64);
  const expected = Buffer.from(stored, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
function cookieValue(req, name) {
  const cookieHeader = String(req.headers.cookie || '');
  for (const part of cookieHeader.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) return decodeURIComponent(part.slice(index + 1).trim());
  }
  return '';
}
function setSessionCookie(res, token, csrf, maxAge) {
  const secure = IS_PROD ? '; Secure' : '';
  res.setHeader('set-cookie', [
    `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`,
    `${CSRF_COOKIE_NAME}=${encodeURIComponent(csrf)}; Path=/; SameSite=Strict; Max-Age=${maxAge}${secure}`
  ]);
}
function clearSessionCookie(res) {
  const secure = IS_PROD ? '; Secure' : '';
  res.setHeader('set-cookie', [
    `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure}`,
    `${CSRF_COOKIE_NAME}=; Path=/; SameSite=Strict; Max-Age=0${secure}`
  ]);
}
function createSession(userId) {
  const token = randomBytes(32).toString('base64url');
  const csrf = randomBytes(32).toString('base64url');
  const created = new Date();
  const expires = new Date(created.getTime() + SESSION_TTL_HOURS * 3600_000);
  db.prepare(`INSERT INTO sessions(token_hash,csrf_hash,user_id,created_at,expires_at,last_seen_at) VALUES(?,?,?,?,?,?)`)
    .run(sha256(token), sha256(csrf), userId, created.toISOString(), expires.toISOString(), created.toISOString());
  return { token, csrf, expiresAt: expires.toISOString() };
}
function getSession(req) {
  const token = cookieValue(req, COOKIE_NAME);
  if (!token || token.length > 256) return null;
  const row = db.prepare(`SELECT s.token_hash,s.csrf_hash,s.expires_at,u.id AS user_id,u.email,u.status,u.is_platform_admin,u.email_verified_at,
      m.organisation_id,m.role,o.name AS organisation_name
    FROM sessions s JOIN users u ON u.id=s.user_id
    JOIN memberships m ON m.user_id=u.id JOIN organisations o ON o.id=m.organisation_id
    WHERE s.token_hash=? AND s.expires_at>? AND u.status='active' LIMIT 1`).get(sha256(token), nowIso());
  if (!row) return null;
  db.prepare('UPDATE sessions SET last_seen_at=? WHERE token_hash=?').run(nowIso(), row.token_hash);
  return { tokenHash: row.token_hash, csrfHash: row.csrf_hash, userId: row.user_id, email: row.email, orgId: row.organisation_id, orgName: row.organisation_name, role: row.role, platformAdmin: Boolean(row.is_platform_admin), emailVerified: Boolean(row.email_verified_at) };
}
function requireCsrf(req, session) {
  const token = String(req.headers['x-csrf-token'] || '');
  const cookieToken = cookieValue(req, CSRF_COOKIE_NAME);
  if (!token || token.length > 256 || token !== cookieToken || !timingSafeEqual(Buffer.from(sha256(token)), Buffer.from(session.csrfHash))) {
    const err = new Error('CSRF validation failed'); err.status = 403; throw err;
  }
}
function requireRole(session, allowed = ['owner','admin']) {
  if (!allowed.includes(session.role)) { const err = new Error('Insufficient permissions'); err.status = 403; throw err; }
}
async function readJson(req) {
  const chunks = []; let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) { const err = new Error('Request body exceeds configured limit'); err.status = 413; throw err; }
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { const err = new Error('Invalid JSON body'); err.status = 400; throw err; }
}
function logEvent(orgId, actorId, action, resourceType, resourceId = null, metadata = {}) {
  db.prepare(`INSERT INTO audit_log(id,organisation_id,actor_user_id,action,resource_type,resource_id,metadata_json,created_at)
    VALUES(?,?,?,?,?,?,?,?)`).run(uuid(), orgId, actorId, action, resourceType, resourceId, JSON.stringify(metadata), nowIso());
}
function bootstrapAdmin() {
  const email = String(process.env.BOOTSTRAP_ADMIN_EMAIL || '').trim().toLowerCase();
  if (!email) return;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('BOOTSTRAP_ADMIN_EMAIL must be a valid email address');
  if (db.prepare('SELECT id FROM users WHERE email=? COLLATE NOCASE').get(email)) return;
  const password = String(process.env.BOOTSTRAP_ADMIN_PASSWORD || '');
  const orgName = String(process.env.BOOTSTRAP_ORG_NAME || 'Operant Labs').trim().slice(0,120);
  if (password) {
    if (password.length < 16) throw new Error('BOOTSTRAP_ADMIN_PASSWORD must contain at least 16 characters');
    const userId=uuid(), orgId=uuid(), createdAt=nowIso(), creds=hashPassword(password);
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('INSERT INTO organisations(id,name,created_at) VALUES(?,?,?)').run(orgId,orgName,createdAt);
      db.prepare('INSERT INTO users(id,email,password_hash,password_salt,status,is_platform_admin,created_at,last_login_at,email_verified_at) VALUES(?,?,?,?,?,1,?,?,?)').run(userId,email,creds.hash,creds.salt,'active',createdAt,createdAt,createdAt);
      db.prepare('INSERT INTO memberships(organisation_id,user_id,role,created_at) VALUES(?,?,?,?)').run(orgId,userId,'owner',createdAt);
      logEvent(orgId,userId,'bootstrap_owner_created','user',userId,{email,method:'environment'});
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    return;
  }
  const active = db.prepare('SELECT id FROM bootstrap_setups WHERE email=? COLLATE NOCASE AND used_at IS NULL AND expires_at>?').get(email,nowIso());
  if (active) return;
  const token=randomBytes(32).toString('base64url'), createdAt=nowIso(), expiresAt=new Date(Date.now()+24*3600_000).toISOString();
  db.prepare('INSERT INTO bootstrap_setups(id,email,organisation_name,token_hash,created_at,expires_at) VALUES(?,?,?,?,?,?)').run(uuid(),email,orgName,sha256(token),createdAt,expiresAt);
  // Single-use 24-hour bearer link; restrict access to deployment logs.
  console.warn(JSON.stringify({level:'notice',event:'platform_owner_setup_required',setupUrl:APP_URL+'/portal?setup='+encodeURIComponent(token),expiresAt}));
}
function purgeExpiredData() {
  const expired = db.prepare('SELECT id,organisation_id FROM audits WHERE expires_at<=?').all(nowIso());
  const remove = db.prepare('DELETE FROM audits WHERE id=?');
  for (const audit of expired) { remove.run(audit.id); logEvent(audit.organisation_id,null,'retention_expired','audit',audit.id); }
  db.prepare('DELETE FROM sessions WHERE expires_at<=?').run(nowIso());
  db.prepare('DELETE FROM invitations WHERE expires_at<=? OR revoked_at IS NOT NULL OR accepted_at IS NOT NULL').run(nowIso());
}
bootstrapAdmin();
purgeExpiredData();
runBillingJobs();
setInterval(() => { try { runBillingJobs(); purgeExpiredData(); } catch (error) { console.warn(JSON.stringify({level:'warn',event:'billing_job_failed'})); } }, 6 * 3600_000).unref();

const rateBuckets = new Map();
function rateLimit(req, key, limit, windowMs) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').split(',')[0].trim();
  const bucketKey = `${key}:${ip}`; const now = Date.now();
  let bucket = rateBuckets.get(bucketKey);
  if (!bucket || now - bucket.start > windowMs) bucket = { start: now, count: 0 };
  bucket.count++; rateBuckets.set(bucketKey, bucket);
  if (rateBuckets.size > 5000) for (const [k,v] of rateBuckets) if (now-v.start > windowMs*2) rateBuckets.delete(k);
  if (bucket.count > limit) { const err = new Error('Too many requests. Try again later.'); err.status = 429; throw err; }
}
function normalizeNumber(value, decimal = '.', thousands = ',') {
  if (typeof value === 'number') return value;
  let raw = String(value ?? '').trim().replace(/[€£$\s]/g, '').replace(/^[A-Za-z]{3}(?=[\d.,-])|(?<=[\d.,])[A-Za-z]{3}$/, '');
  if (!raw) throw new Error('Missing numeric value');
  if (decimal === ',') raw = raw.replaceAll(thousands, '').replace(',', '.');
  else raw = raw.replaceAll(thousands, '');
  const number = Number(raw); if (!Number.isFinite(number)) throw new Error('Invalid numeric field'); return number;
}
const NUMERIC_FIELDS = {
  invoice: /^(billed_weight|chargeable_weight|base_charge|net_amount|amount|fuel_surcharge|remote_surcharge|other_surcharge|total_charge|total_net)(_[a-z]{2,3})?$/,
  shipment: /^(actual_weight|manifest_weight)(_[a-z]{2,3})?$/,
  tariff: /^(included_weight|base_rate|extra_(?:kg|lb|weight)_rate|fuel_pct|fuel_percent|remote_fee|tolerance)(_[a-z]{2,3})?$/
};
function normalizeRows(rows, kind, decimal, thousands) {
  return rows.map((row, index) => {
    const item = { ...row };
    if (kind === 'invoice') {
      item.invoice_number ??= item.invoice_reference ?? item.invoice_id ?? '';
      item.shipment_id ??= item.consignment_reference ?? item.tracking_number ?? '';
      item.invoice_date ??= item.date ?? '';
      item.service ??= item.service_code ?? '';
    } else if (kind === 'shipment') {
      item.shipment_id ??= item.consignment_reference ?? item.tracking_number ?? '';
      item.shipped_date ??= item.ship_date ?? item.date ?? '';
      item.service ??= item.service_code ?? '';
      item.remote_area ??= item.remote ?? 'false';
      item.cancelled ??= 'false';
    } else {
      item.service ??= item.service_code ?? '';
    }
    for (const field of Object.keys(item)) {
      if (!NUMERIC_FIELDS[kind].test(field) || item[field] === '') continue;
      try { item[field] = normalizeNumber(item[field], decimal, thousands); }
      catch { const err = new Error(`Row ${index + 2} of the ${kind} file has an invalid number in "${field}": ${String(item[field]).slice(0, 40)}`); err.status = 422; throw err; }
    }
    item._source_row = index + 2;
    return item;
  });
}
function csvRows(input) {
  const rows = parseCsv(String(input).replace(/^\uFEFF/,''));
  if (!rows.length) throw new Error('CSV needs a header row and at least one data row');
  if (rows.length > 250000) throw new Error('CSV exceeds the 250,000-row limit');
  return rows;
}
function toCents(value) { return Math.round((Number(value) || 0) * 100); }
function auditSummary(result) {
  return {
    invoiceLines: result.summary.invoiceLines,
    flaggedLines: result.summary.flaggedLines,
    cleanLines: result.summary.cleanLines,
    totalBilled: result.summary.totalBilled,
    potentialVariance: result.summary.potentialVariance,
    unmatchedShipments: result.summary.unmatchedShipments
  };
}
function requireSession(req) {
  const session = getSession(req);
  if (!session) { const err = new Error('Sign in to access this organisation workspace'); err.status = 401; throw err; }
  return session;
}

function invoiceFromRow(r) {
  return { id: r.id, number: r.number, customerName: r.customer_name, customerEmail: r.customer_email, customerAddress: r.customer_address, customerTaxId: r.customer_tax_id,
    currency: r.currency, issueDate: r.issue_date, dueDate: r.due_date, taxLabel: r.tax_label, taxRateBp: r.tax_rate_bp, lines: JSON.parse(r.lines_json),
    subtotalMinor: r.subtotal_minor, taxMinor: r.tax_minor, totalMinor: r.total_minor, notes: r.notes, status: r.status, paidAt: r.paid_at, paymentReference: r.payment_reference, createdAt: r.created_at };
}
/** Insert an invoice and allocate its number. The caller owns the transaction. */
function insertInvoice(built, createdBy) {
  const id = uuid(), createdAt = nowIso(), year = Number(built.issueDate.slice(0,4));
  db.prepare('INSERT INTO invoice_counters(year,last_number) VALUES(?,0) ON CONFLICT(year) DO NOTHING').run(year);
  db.prepare('UPDATE invoice_counters SET last_number=last_number+1 WHERE year=?').run(year);
  const number = invoiceNumber(year, db.prepare('SELECT last_number FROM invoice_counters WHERE year=?').get(year).last_number);
  db.prepare(`INSERT INTO invoices(id,number,customer_name,customer_email,customer_address,customer_tax_id,currency,issue_date,due_date,tax_label,tax_rate_bp,lines_json,subtotal_minor,tax_minor,total_minor,notes,status,created_by,created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'issued', ?,?)`).run(id,number,built.customerName,built.customerEmail,built.customerAddress,built.customerTaxId,built.currency,built.issueDate,built.dueDate,built.taxLabel,built.taxRateBp,JSON.stringify(built.lines),built.subtotalMinor,built.taxMinor,built.totalMinor,built.notes,createdBy,createdAt);
  return { id, number };
}
/** Raise the invoice for the next billing period of a subscription. Caller owns the transaction. */
function createSubscriptionInvoice(sub, { periodStart, kind, createdBy = null }) {
  const periodEnd = addInterval(periodStart, sub.interval);
  const org = db.prepare('SELECT name FROM organisations WHERE id=?').get(sub.organisation_id);
  const owner = db.prepare("SELECT u.email FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.organisation_id=? AND m.role='owner' ORDER BY m.created_at LIMIT 1").get(sub.organisation_id);
  const built = buildInvoice({
    customerName: org.name, customerEmail: owner.email, currency: sub.currency, dueInDays: INVOICE_DUE_DAYS,
    lines: [{ description: `${sub.plan_name} subscription, ${periodStart} to ${addDays(periodEnd,-1)}`, quantity: 1, unitPrice: (sub.amount_minor / 100).toFixed(2) }],
    notes: 'Please pay by bank transfer and quote the invoice number as the payment reference.'
  });
  const { id, number } = insertInvoice(built, createdBy);
  db.prepare('INSERT INTO subscription_invoices(invoice_id,subscription_id,period_start,period_end,kind) VALUES(?,?,?,?,?)').run(id,sub.id,periodStart,periodEnd,kind);
  return { id, number, periodStart, periodEnd };
}
const invoiceLink = id => `${APP_URL}/invoice/${id}?t=${invoiceToken(id, ENCRYPTION_KEY)}`;
function subscriptionView(r) {
  return { id: r.id, planName: r.plan_name, amountMinor: r.amount_minor, currency: r.currency, interval: r.interval, status: r.status, startDate: r.start_date, currentPeriodStart: r.current_period_start, currentPeriodEnd: r.current_period_end, renewalDate: r.renewal_date, cancelRequested: Boolean(r.cancel_requested_at), cancelRequestedAt: r.cancel_requested_at, cancelledAt: r.cancelled_at };
}
function subscriptionInvoices(subId) {
  return db.prepare(`SELECT i.id,i.number,i.total_minor,i.currency,i.issue_date,i.due_date,i.status,i.paid_at,l.period_start,l.period_end,l.kind FROM subscription_invoices l JOIN invoices i ON i.id=l.invoice_id WHERE l.subscription_id=? ORDER BY l.period_start DESC`).all(subId)
    .map(r => ({ id: r.id, number: r.number, totalMinor: r.total_minor, currency: r.currency, issueDate: r.issue_date, dueDate: r.due_date, status: r.status, paidAt: r.paid_at, periodStart: r.period_start, periodEnd: r.period_end, kind: r.kind, viewUrl: invoiceLink(r.id) }));
}
/** A subscription invoice was confirmed as paid by the platform owner: open or extend the period. */
async function applyPaidSubscriptionInvoice(invoiceId, actor) {
  const link = db.prepare('SELECT * FROM subscription_invoices WHERE invoice_id=?').get(invoiceId); if (!link) return;
  const sub = db.prepare('SELECT * FROM subscriptions WHERE id=?').get(link.subscription_id); if (!sub || sub.status === 'cancelled') return;
  const extends_ = !sub.current_period_end || link.period_end > sub.current_period_end || sub.status === 'incomplete';
  if (extends_) {
    db.prepare("UPDATE subscriptions SET status='active',start_date=COALESCE(start_date,?),current_period_start=?,current_period_end=?,renewal_date=? WHERE id=?").run(link.period_start,link.period_start,link.period_end,link.period_end,sub.id);
  }
  logEvent(sub.organisation_id,actor,'subscription_payment_confirmed','subscription',sub.id,{invoiceId,periodStart:link.period_start,periodEnd:link.period_end});
  if (mailConfigured()) {
    const inv = db.prepare('SELECT number,customer_email,customer_name,total_minor,currency FROM invoices WHERE id=?').get(invoiceId);
    await deliverEmail(inv.customer_email,'payment_confirmed',paymentConfirmedEmail({ name: inv.customer_name, number: inv.number, amount: formatMoney(inv.total_minor, inv.currency), planName: sub.plan_name, periodEnd: link.period_end, url: `${APP_URL}/portal` }));
  }
}
/** Daily subscription upkeep: raise renewal invoices, mark overdue, end cancelled subscriptions. */
function runBillingJobs(today = isoDate()) {
  const subs = db.prepare("SELECT * FROM subscriptions WHERE status IN ('active','trialing','past_due')").all();
  for (const sub of subs) {
    const view = { status: sub.status, cancelRequestedAt: sub.cancel_requested_at, currentPeriodEnd: sub.current_period_end };
    if (sub.cancel_requested_at && sub.current_period_end && sub.current_period_end <= today) {
      db.prepare("UPDATE subscriptions SET status='cancelled',cancelled_at=? WHERE id=?").run(nowIso(),sub.id);
      logEvent(sub.organisation_id,null,'subscription_cancelled','subscription',sub.id,{}); continue;
    }
    if (renewalInvoiceDue(view, today)) {
      const exists = db.prepare("SELECT 1 FROM subscription_invoices l JOIN invoices i ON i.id=l.invoice_id WHERE l.subscription_id=? AND l.period_start=? AND i.status<>'void'").get(sub.id, sub.current_period_end);
      if (!exists) {
        db.exec('BEGIN');
        try { const inv = createSubscriptionInvoice(sub, { periodStart: sub.current_period_end, kind: 'renewal' }); db.exec('COMMIT'); logEvent(sub.organisation_id,null,'renewal_invoice_created','invoice',inv.id,{number:inv.number}); }
        catch (error) { db.exec('ROLLBACK'); console.warn(JSON.stringify({level:'warn',event:'renewal_invoice_failed'})); }
      }
    }
    if (['active','trialing'].includes(sub.status) && sub.current_period_end && sub.current_period_end < today) {
      db.prepare("UPDATE subscriptions SET status='past_due' WHERE id=?").run(sub.id);
      logEvent(sub.organisation_id,null,'subscription_past_due','subscription',sub.id,{});
    }
  }
}
const invoiceSummary = inv => ({ id: inv.id, number: inv.number, customerName: inv.customerName, customerEmail: inv.customerEmail, currency: inv.currency, totalMinor: inv.totalMinor, issueDate: inv.issueDate, dueDate: inv.dueDate, status: inv.status, paidAt: inv.paidAt, paymentReference: inv.paymentReference, hasBankDetails: Boolean(bankDetailsFor(inv.currency)), viewUrl: `${APP_URL}/invoice/${inv.id}?t=${invoiceToken(inv.id, ENCRYPTION_KEY)}` });
const STAGING_HOST = (() => { try { const h = new URL(APP_URL).hostname; return h.endsWith('.railway.app') || h === 'localhost' || h.startsWith('127.'); } catch { return true; } })();
const PUBLIC_PAGES = { '/': 'sales.html', '/sales': 'sales.html', '/privacy': 'privacy.html', '/terms': 'terms.html' };
const PAGE_CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'";
const ASSET_TYPES = { 'hero-courier.svg': 'image/svg+xml; charset=utf-8', 'hero-audit.svg': 'image/svg+xml; charset=utf-8', 'hero-client.svg': 'image/svg+xml; charset=utf-8', 'logo.png': 'image/png', 'bricolage.woff2': 'font/woff2', 'inter.woff2': 'font/woff2', 'photo-1.webp': 'image/webp', 'photo-2.webp': 'image/webp', 'photo-3.webp': 'image/webp', 'photo-4.webp': 'image/webp', 'photo-5.webp': 'image/webp' };

async function handle(req, res) {
  const url = new URL(req.url, APP_URL);
  const headable = new Set([...Object.keys(PUBLIC_PAGES), '/robots.txt', '/sitemap.xml', '/healthz', '/readyz']);
  const method = (req.method === 'HEAD' && headable.has(url.pathname)) ? 'GET' : (req.method || 'GET');
  if (method === 'OPTIONS') return json(res,204,{}, {'access-control-allow-methods':'GET,POST,DELETE,OPTIONS','access-control-allow-headers':'content-type,x-csrf-token'});
  if (method === 'GET' && url.pathname === '/healthz') return json(res,200,{ok:true,service:'carrier-audit',status:'live',database:'connected',timestamp:nowIso()});
  if (method === 'GET' && url.pathname === '/api/version') {
    // Which build is running and how its origin policy was read. Contains no secrets or customer data.
    const sha = String(process.env.RAILWAY_GIT_COMMIT_SHA || process.env.GIT_COMMIT || '').slice(0, 40);
    return json(res,200,{service:'carrier-audit',commit:sha || 'unknown',commitShort:sha.slice(0,7) || 'unknown',startedAt:STARTED_AT,originPolicy:{appUrlValid:Boolean(normalizeOrigin(APP_URL_RAW)),appOrigin:APP_URL,allowedOrigins:[...ALLOWED_ORIGINS],requestOrigin:String(req.headers.origin||'').slice(0,200)||null},features:['origin-normalisation','enquiry-dedupe']}, {'cache-control':'no-store'});
  }
  if (method === 'GET' && url.pathname === '/readyz') {
    try { db.prepare('SELECT 1 AS ok').get(); return json(res,200,{ready:true,database:'ready',encryption:'configured'}); }
    catch { return json(res,503,{ready:false}); }
  }
  if (method === 'GET' && Object.hasOwn(PUBLIC_PAGES, url.pathname)) {
    const raw = await readFile(join(ROOT,'mvp',PUBLIC_PAGES[url.pathname]),'utf8');
    const body = raw.replaceAll('{{APP_URL}}', APP_URL).replaceAll('{{ROBOTS}}', STAGING_HOST ? 'noindex, nofollow' : 'index, follow');
    res.writeHead(200,{
      'content-type':'text/html; charset=utf-8',
      'cache-control':'no-store',
      'x-content-type-options':'nosniff',
      'referrer-policy':'same-origin',
      'x-frame-options':'DENY',
      'content-security-policy':PAGE_CSP,
      ...(STAGING_HOST ? {'x-robots-tag':'noindex, nofollow'} : {})
    });
    return res.end(body);
  }
  const invoicePage = method === 'GET' && url.pathname.match(/^\/invoice\/([a-f0-9]{32})$/);
  if (invoicePage) {
    const row = db.prepare('SELECT * FROM invoices WHERE id=?').get(invoicePage[1]);
    if (!row || !tokenMatches(row.id, url.searchParams.get('t'), ENCRYPTION_KEY)) return json(res,404,{error:'Invoice not found'});
    const inv = invoiceFromRow(row);
    const html = renderInvoiceHtml(inv, { ...COMPANY, bankDetails: bankDetailsFor(inv.currency) });
    res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer','x-frame-options':'DENY','x-robots-tag':'noindex, nofollow','content-security-policy':PAGE_CSP});
    return res.end(html);
  }
  if (method === 'GET' && url.pathname === '/robots.txt') {
    const body = STAGING_HOST
      ? 'User-agent: *\nDisallow: /\n'
      : `User-agent: *\nAllow: /\nDisallow: /portal\nDisallow: /api/\nDisallow: /invoice/\n\nSitemap: ${APP_URL}/sitemap.xml\n`;
    res.writeHead(200,{'content-type':'text/plain; charset=utf-8','cache-control':'public, max-age=3600','x-content-type-options':'nosniff'});
    return res.end(body);
  }
  if (method === 'GET' && url.pathname === '/sitemap.xml') {
    if (STAGING_HOST) return json(res,404,{error:'Not found'});
    const urls = Object.keys(PUBLIC_PAGES).map(path => `  <url><loc>${APP_URL}${path}</loc></url>`).join('\n');
    res.writeHead(200,{'content-type':'application/xml; charset=utf-8','cache-control':'public, max-age=3600','x-content-type-options':'nosniff'});
    return res.end(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`);
  }
  if (method === 'GET' && url.pathname.startsWith('/assets/')) {
    const assetName = url.pathname.slice('/assets/'.length);
    if (!Object.hasOwn(ASSET_TYPES, assetName)) return json(res,404,{error:'Asset not found'});
    const body = await readFile(join(ROOT,'mvp','assets',assetName));
    res.writeHead(200,{'content-type':ASSET_TYPES[assetName],'cache-control':'public, max-age=86400','x-content-type-options':'nosniff'});
    return res.end(body);
  }
  if (method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html' || url.pathname === '/portal' || url.pathname === '/portal.html' || url.pathname === '/audit-engine.mjs')) {
    const path = url.pathname === '/portal' ? 'portal.html' : url.pathname === '/portal.html' ? 'portal.html' : url.pathname === '/audit-engine.mjs' ? 'audit-engine.mjs' : 'index.html';
    const body = await readFile(join(ROOT,'mvp',path));
    const types = {'.html':'text/html; charset=utf-8','.mjs':'text/javascript; charset=utf-8'};
    res.writeHead(200,{
      'content-type':types[extname(path)] || 'application/octet-stream',
      'cache-control':path.endsWith('.html')?'no-store':'public, max-age=300',
      'x-content-type-options':'nosniff','referrer-policy':'same-origin','x-frame-options':'DENY',
      'content-security-policy':"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'"
    });
    return res.end(body);
  }
  if (method === 'GET' && url.pathname === '/verify-email') {
    const body = await readFile(join(ROOT,'mvp','verify.html'));
    res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer','x-frame-options':'DENY','x-robots-tag':'noindex, nofollow','content-security-policy':"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'"});
    return res.end(body);
  }
  if (method === 'GET' && url.pathname === '/api/config') return json(res,200,{service:'CarrierAudit',workspaceMode:'invite-only',calculationCurrency:'EUR',supportedCurrencies:Object.keys(CURRENCIES),supportedWeightUnits:WEIGHT_UNITS,supportedImports:['CSV'],maxUploadBytes:MAX_BODY_BYTES,auditRetentionDays:RETENTION_DAYS,features:['organisation-workspaces','role-based-access','persistent-audits','encrypted-audit-payloads','audit-log','single-use-team-invites','csv-export'],notices:['Potential discrepancies require human review','No native carrier APIs are connected','XLSX and PDF imports are not yet enabled']});
  if (method === 'GET' && url.pathname === '/api/demo') {
    const invoices = csvRows(`invoice_number,invoice_date,shipment_id,service,billed_weight_kg,base_charge_eur,fuel_surcharge_eur,remote_surcharge_eur,other_surcharge_eur,total_charge_eur\nDEMO-1,2026-11-01,SHP-1,STANDARD,1.20,6.00,1.20,0,0,7.20\nDEMO-1,2026-11-01,SHP-2,STANDARD,4.20,8.50,1.70,0,0,10.20\nDEMO-1,2026-11-01,SHP-3,EXPRESS,3.00,12.30,2.21,4.50,0,19.01`);
    const shipments = csvRows(`shipment_id,service,actual_weight_kg,remote_area,cancelled\nSHP-1,STANDARD,1.20,false,false\nSHP-2,STANDARD,3.40,false,false\nSHP-3,EXPRESS,2.10,true,false`);
    const tariffs = csvRows(`service,included_weight_kg,base_rate_eur,extra_kg_rate_eur,fuel_pct,remote_fee_eur,tolerance_eur\nSTANDARD,2.00,6.00,1.10,20,3,0.20\nEXPRESS,1.00,9.00,1.50,18,4.50,0.20`);
    const result = runAudit({invoices:normalizeRows(invoices,'invoice','.',','),shipments:normalizeRows(shipments,'shipment','.',','),tariffs:normalizeRows(tariffs,'tariff','.',',')});
    return json(res,200,{demo:true,summary:auditSummary(result),rows:result.rows});
  }

  if (method === 'GET' && url.pathname === '/api/bootstrap/inspect') {
    const token=String(url.searchParams.get('token')||'');
    if(token.length<30||token.length>256)return json(res,400,{error:'Invalid setup link'});
    const setup=db.prepare('SELECT email,organisation_name,expires_at FROM bootstrap_setups WHERE token_hash=? AND used_at IS NULL AND expires_at>?').get(sha256(token),nowIso());
    if(!setup)return json(res,404,{error:'This setup link is invalid, expired or already used'});
    return json(res,200,{email:setup.email,organisationName:setup.organisation_name,expiresAt:setup.expires_at});
  }
  if (method === 'POST' && url.pathname === '/api/bootstrap/complete') {
    rateLimit(req,'bootstrap-complete',5,60*60_000);
    if (rejectBadOrigin(req,res,{requireOrigin:true})) return;
    const body=await readJson(req), token=String(body.token||''), password=String(body.password||'');
    if(token.length<30||token.length>256||password.length<16||password.length>256)return json(res,400,{error:'Use the valid setup link and a password of at least 16 characters'});
    const setup=db.prepare('SELECT * FROM bootstrap_setups WHERE token_hash=? AND used_at IS NULL AND expires_at>?').get(sha256(token),nowIso());
    if(!setup)return json(res,404,{error:'This setup link is invalid, expired or already used'});
    if(db.prepare('SELECT id FROM users WHERE email=? COLLATE NOCASE').get(setup.email))return json(res,409,{error:'The platform owner account has already been created'});
    const userId=uuid(),orgId=uuid(),createdAt=nowIso(),creds=hashPassword(password);
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('INSERT INTO organisations(id,name,created_at) VALUES(?,?,?)').run(orgId,setup.organisation_name,createdAt);
      db.prepare('INSERT INTO users(id,email,password_hash,password_salt,status,is_platform_admin,created_at,last_login_at,email_verified_at) VALUES(?,?,?,?,?,1,?,?,?)').run(userId,setup.email,creds.hash,creds.salt,'active',createdAt,createdAt,createdAt);
      db.prepare('INSERT INTO memberships(organisation_id,user_id,role,created_at) VALUES(?,?,?,?)').run(orgId,userId,'owner',createdAt);
      db.prepare('UPDATE bootstrap_setups SET used_at=? WHERE id=? AND used_at IS NULL').run(createdAt,setup.id);
      logEvent(orgId,userId,'bootstrap_owner_created','user',userId,{email:setup.email,method:'one_time_setup_link'});
      db.exec('COMMIT');
    } catch(error) { db.exec('ROLLBACK'); throw error; }
    const session=createSession(userId); setSessionCookie(res,session.token,session.csrf,SESSION_TTL_HOURS*3600);
    return json(res,201,{user:{id:userId,email:setup.email,role:'owner',platformAdmin:true},organisation:{id:orgId,name:setup.organisation_name},csrfToken:session.csrf,expiresAt:session.expiresAt});
  }
  if (method === 'POST' && url.pathname === '/api/auth/login') {
    rateLimit(req,'login',10,15*60_000);
    if (rejectBadOrigin(req,res)) return;
    const body = await readJson(req); const email = String(body.email || '').trim().toLowerCase(); const password = String(body.password || '');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 1 || password.length > 256) return json(res,400,{error:'Enter a valid email and password'});
    const user = db.prepare('SELECT id,email,password_hash,password_salt,status,is_platform_admin FROM users WHERE email=? COLLATE NOCASE').get(email);
    if (!user) {
      const reg = db.prepare("SELECT password_hash,password_salt,status,email_verified_at FROM registrations WHERE email=? COLLATE NOCASE").get(email);
      if (reg && reg.status === 'pending' && passwordMatches(password,reg.password_salt,reg.password_hash)) return json(res,403,{error: mailConfigured() && !reg.email_verified_at ? 'Confirm your email address first. Open the link we emailed you, or register again to receive a new one.' : 'Your registration is waiting for approval. We will contact you at this email address once your workspace is ready.'});
    }
    if (!user || user.status !== 'active' || !passwordMatches(password,user.password_salt,user.password_hash)) return json(res,401,{error:'Email or password is incorrect'});
    const memberships = db.prepare(`SELECT m.organisation_id,m.role,o.name FROM memberships m JOIN organisations o ON o.id=m.organisation_id WHERE m.user_id=? ORDER BY o.created_at LIMIT 1`).get(user.id);
    if (!memberships) return json(res,403,{error:'No active organisation membership. Contact your organisation administrator.'});
    const session = createSession(user.id); db.prepare('UPDATE users SET last_login_at=? WHERE id=?').run(nowIso(),user.id);
    logEvent(memberships.organisation_id,user.id,'user_signed_in','session',null);
    setSessionCookie(res,session.token,session.csrf,SESSION_TTL_HOURS*3600);
    return json(res,200,{user:{id:user.id,email:user.email,role:memberships.role,platformAdmin:Boolean(user.is_platform_admin)},organisation:{id:memberships.organisation_id,name:memberships.name},csrfToken:session.csrf,expiresAt:session.expiresAt});
  }
  if (method === 'POST' && url.pathname === '/api/auth/logout') {
    const session = requireSession(req); requireCsrf(req,session);
    db.prepare('DELETE FROM sessions WHERE token_hash=?').run(session.tokenHash); clearSessionCookie(res);
    logEvent(session.orgId,session.userId,'user_signed_out','session',null); return json(res,200,{ok:true});
  }
  if (method === 'GET' && url.pathname === '/api/auth/me') {
    const session = getSession(req); if (!session) return json(res,401,{authenticated:false});
    const csrfToken = cookieValue(req,CSRF_COOKIE_NAME);
    return json(res,200,{authenticated:true,user:{id:session.userId,email:session.email,role:session.role,platformAdmin:session.platformAdmin,emailVerified:session.emailVerified},organisation:{id:session.orgId,name:session.orgName},csrfToken});
  }
  if (method === 'GET' && url.pathname === '/api/invites/inspect') {
    const token = String(url.searchParams.get('token') || ''); if (token.length < 30 || token.length > 256) return json(res,400,{error:'Invalid invitation link'});
    const invite = db.prepare(`SELECT i.email,i.role,i.expires_at,o.name AS organisation_name FROM invitations i JOIN organisations o ON o.id=i.organisation_id WHERE i.token_hash=? AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at>?`).get(sha256(token),nowIso());
    if (!invite) return json(res,404,{error:'This invitation is invalid, expired or already used'});
    return json(res,200,{email:invite.email,role:invite.role,organisationName:invite.organisation_name,expiresAt:invite.expires_at});
  }
  if (method === 'POST' && url.pathname === '/api/invites/accept') {
    rateLimit(req,'invite-accept',8,15*60_000);
    if (rejectBadOrigin(req,res)) return;
    const body = await readJson(req); const token = String(body.token || ''); const password = String(body.password || '');
    if (token.length < 30 || token.length > 256 || password.length < 12 || password.length > 256) return json(res,400,{error:'Invitation token or password is invalid. Use at least 12 characters for the password.'});
    const invite = db.prepare(`SELECT * FROM invitations WHERE token_hash=? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at>?`).get(sha256(token),nowIso());
    if (!invite) return json(res,404,{error:'This invitation is invalid, expired or already used'});
    if (db.prepare('SELECT id FROM users WHERE email=? COLLATE NOCASE').get(invite.email)) return json(res,409,{error:'An account already exists for this email. Ask the organisation owner to invite a different address.'});
    const userId=uuid(), createdAt=nowIso(), creds=hashPassword(password);
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(`INSERT INTO users(id,email,password_hash,password_salt,status,created_at,email_verified_at) VALUES(?,?,?,?, 'active',?,?)`).run(userId,invite.email,creds.hash,creds.salt,createdAt,createdAt);
      db.prepare('INSERT INTO memberships(organisation_id,user_id,role,created_at) VALUES(?,?,?,?)').run(invite.organisation_id,userId,invite.role,createdAt);
      db.prepare('UPDATE invitations SET accepted_at=? WHERE id=?').run(createdAt,invite.id);
      logEvent(invite.organisation_id,userId,'invitation_accepted','invitation',invite.id,{email:invite.email,role:invite.role});
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    const session=createSession(userId); setSessionCookie(res,session.token,session.csrf,SESSION_TTL_HOURS*3600);
    return json(res,201,{user:{id:userId,email:invite.email,role:invite.role},organisation:{id:invite.organisation_id},csrfToken:session.csrf,expiresAt:session.expiresAt});
  }

  // All organisation routes below require a live session. Mutating routes additionally require a CSRF token.
  if (method === 'POST' && url.pathname === '/api/auth/verify-email') {
    rateLimit(req,'verify-email',20,15*60_000);
    if (rejectBadOrigin(req,res)) return;
    const body = await readJson(req); const token = String(body.token || '');
    const bad = () => json(res,400,{error:'This confirmation link is invalid, expired or already used. Request a new one from the registration form.'});
    if (token.length < 30 || token.length > 256) return bad();
    const row = db.prepare('SELECT id,registration_id FROM email_verifications WHERE token_hash=? AND used_at IS NULL AND revoked_at IS NULL AND expires_at>?').get(sha256(token),nowIso());
    if (!row) return bad();
    const now = nowIso();
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('UPDATE email_verifications SET used_at=? WHERE id=? AND used_at IS NULL').run(now,row.id);
      db.prepare('UPDATE registrations SET email_verified_at=COALESCE(email_verified_at,?) WHERE id=?').run(now,row.registration_id);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    return json(res,200,{message:'Your email address is confirmed. We will review your registration and email you when your workspace is ready.'});
  }
  if (method === 'POST' && url.pathname === '/api/auth/resend-verification') {
    rateLimit(req,'verify-resend',5,60*60_000);
    if (rejectBadOrigin(req,res)) return;
    const body = await readJson(req); const email = String(body.email || '').trim().toLowerCase();
    const reply = () => json(res,202,{message:'If this address has a registration waiting for confirmation, we have sent a new link.'});
    if (!mailConfigured() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return reply();
    const reg = db.prepare("SELECT id,email,full_name FROM registrations WHERE email=? COLLATE NOCASE AND status='pending' AND email_verified_at IS NULL").get(email);
    if (reg) {
      const last = db.prepare('SELECT created_at FROM email_verifications WHERE registration_id=? ORDER BY created_at DESC LIMIT 1').get(reg.id);
      if (!last || Date.now() - Date.parse(last.created_at) >= VERIFY_RESEND_COOLDOWN_MS) await issueVerification(reg);
    }
    return reply();
  }
  if (method === 'POST' && url.pathname === '/api/auth/register') {
    rateLimit(req,'register',5,60*60_000);
    if (rejectBadOrigin(req,res)) return;
    const body = await readJson(req);
    const email = String(body.email || '').trim().toLowerCase();
    const fullName = String(body.fullName || '').trim().replace(/\s+/g,' ').slice(0,80);
    const company = String(body.company || '').trim().replace(/\s+/g,' ').slice(0,120);
    const password = String(body.password || '');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return json(res,400,{error:'Enter a valid business email address'});
    if (fullName.length < 2) return json(res,400,{error:'Enter your full name'});
    if (company.length < 2) return json(res,400,{error:'Enter your company name'});
    if (password.length < 12 || password.length > 256) return json(res,400,{error:'Use a password of at least 12 characters'});
    const taken = db.prepare('SELECT id FROM users WHERE email=? COLLATE NOCASE').get(email) || db.prepare('SELECT id FROM registrations WHERE email=? COLLATE NOCASE').get(email);
    if (!taken) {
      const creds = hashPassword(password); const regId = uuid();
      db.prepare('INSERT INTO registrations(id,email,full_name,company,password_hash,password_salt,status,created_at) VALUES(?,?,?,?,?,?,?,?)').run(regId,email,fullName,company,creds.hash,creds.salt,'pending',nowIso());
      if (mailConfigured()) await issueVerification({ id: regId, email, full_name: fullName });
    }
    return json(res,202,{message: mailConfigured()
      ? 'Thank you. We have emailed a confirmation link to your address. Confirm it, then we review your registration and email you when your workspace is ready. Until then you cannot sign in.'
      : 'Thank you. Your registration has been received. We review every new workspace and will contact you at this email address once it is ready. Until then you cannot sign in.'});
  }
  if (method === 'POST' && url.pathname === '/api/enquiries') {
    rateLimit(req,'sales-enquiry',12,60*60_000);
    if (rejectBadOrigin(req,res)) return;
    const body = await readJson(req);
    try {
      const saved = await storeEnquiry(body);
      return json(res,saved.duplicate ? 200 : 201,{id:saved.id,createdAt:saved.createdAt,duplicate:Boolean(saved.duplicate),message:'Enquiry received. Follow-up from info@operantlabs.io.'});
    } catch (error) {
      return json(res,error.status || 500,{error:error.message || 'Could not save enquiry.',errors:error.errors || {}});
    }
  }

  if (url.pathname.startsWith('/api/')) {
    const session = requireSession(req);
    if (['POST','DELETE','PUT','PATCH'].includes(method)) {
      if (rejectBadOrigin(req,res)) return;
      requireCsrf(req,session);
    }
    if (method === 'POST' && url.pathname === '/api/auth/change-password') {
      rateLimit(req,'password-change',8,60*60_000);
      const body=await readJson(req);
      const currentPassword=String(body.currentPassword||''), newPassword=String(body.newPassword||'');
      const user=db.prepare('SELECT password_hash,password_salt FROM users WHERE id=?').get(session.userId);
      if (!user || !passwordMatches(currentPassword,user.password_salt,user.password_hash)) return json(res,403,{error:'Current password is incorrect'});
      if (newPassword.length < 12 || newPassword.length > 256) return json(res,400,{error:'New password must be between 12 and 256 characters'});
      const creds=hashPassword(newPassword);
      db.prepare('UPDATE users SET password_hash=?,password_salt=? WHERE id=?').run(creds.hash,creds.salt,session.userId);
      db.prepare('DELETE FROM sessions WHERE user_id=?').run(session.userId);
      const renewed=createSession(session.userId); setSessionCookie(res,renewed.token,renewed.csrf,SESSION_TTL_HOURS*3600);
      logEvent(session.orgId,session.userId,'password_changed','user',session.userId);
      return json(res,200,{ok:true,csrfToken:renewed.csrf,expiresAt:renewed.expiresAt,notice:'Password updated. Other sessions have been signed out.'});
    }
    if (method === 'GET' && url.pathname === '/api/audits') {
      const rows=db.prepare(`SELECT id,invoice_reference,currency,period_label,line_count,flagged_count,billed_total_cents,candidate_variance_cents,created_at,expires_at FROM audits WHERE organisation_id=? ORDER BY created_at DESC LIMIT 100`).all(session.orgId);
      return json(res,200,{audits:rows.map(x=>({...x,billed_total:x.billed_total_cents/100,candidate_variance:x.candidate_variance_cents/100,billed_total_eur:x.billed_total_cents/100,candidate_variance_eur:x.candidate_variance_cents/100}))});
    }
    if (method === 'POST' && url.pathname === '/api/audits') {
      requireRole(session,['owner','admin','member']);
      rateLimit(req,'audit-upload',30,60*60_000);
      const body=await readJson(req);
      for (const key of ['invoiceCsv','shipmentCsv','tariffCsv']) if (typeof body[key] !== 'string' || body[key].length < 5) return json(res,400,{error:`${key} must contain CSV text`});
      const decimal=body.decimalSeparator===','?',':'.';
      const thousands=body.thousandsSeparator || (decimal===','?'.':',');
      const currency=String(body.currency || 'EUR').toUpperCase();
      if (!Object.hasOwn(CURRENCIES,currency)) return json(res,422,{error:`Unsupported currency. Supported currencies: ${Object.keys(CURRENCIES).join(', ')}. Amounts are never converted between currencies.`});
      const weightUnit=String(body.weightUnit || 'kg').toLowerCase();
      if (!WEIGHT_UNITS.includes(weightUnit)) return json(res,422,{error:'Weight unit must be kg or lb.'});
      const invoices=normalizeRows(csvRows(body.invoiceCsv),'invoice',decimal,thousands);
      const shipments=normalizeRows(csvRows(body.shipmentCsv),'shipment',decimal,thousands);
      const tariffs=normalizeRows(csvRows(body.tariffCsv),'tariff',decimal,thousands);
      const columnIssues=checkColumns({invoices,shipments,tariffs},currency,weightUnit);
      const columnErrors=columnIssues.filter(i=>i.level==='error');
      if (columnErrors.length) return json(res,422,{error:columnErrors.map(i=>i.message).join(' ')});
      const result=runAudit({invoices,shipments,tariffs,currency,weightUnit});
      if (!result.rows.length) return json(res,422,{error:'No invoice records were produced from the uploaded file'});
      const id=uuid(), createdAt=nowIso(), expiresAt=new Date(Date.now()+RETENTION_DAYS*86400_000).toISOString();
      const invoiceReference=String(body.invoiceReference || invoices[0]?.invoice_number || `Audit ${createdAt.slice(0,10)}`).slice(0,120);
      const period=String(body.periodLabel || invoices[0]?.invoice_date || '').slice(0,50);
      const payload=encryptJson({rows:result.rows,sourceFiles:{invoiceCsv:body.invoiceCsv,shipmentCsv:body.shipmentCsv,tariffCsv:body.tariffCsv},summary:result.summary});
      db.prepare(`INSERT INTO audits(id,organisation_id,created_by,invoice_reference,currency,weight_unit,period_label,line_count,flagged_count,billed_total_cents,candidate_variance_cents,payload_ciphertext,payload_nonce,payload_tag,created_at,expires_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id,session.orgId,session.userId,invoiceReference,currency,weightUnit,period,result.summary.invoiceLines,result.summary.flaggedLines,toCents(result.summary.totalBilled),toCents(result.summary.potentialVariance),payload.ciphertext,payload.nonce,payload.tag,createdAt,expiresAt);
      logEvent(session.orgId,session.userId,'audit_created','audit',id,{lineCount:result.summary.invoiceLines,flaggedCount:result.summary.flaggedLines});
      return json(res,201,{id,invoiceReference,currency,weightUnit,warnings:columnIssues.filter(i=>i.level==='warning').map(i=>i.message),summary:auditSummary(result),createdAt,expiresAt,notice:'Potential discrepancies require human review. Uploaded source files and result data are encrypted in persistent storage.'});
    }
    const auditMatch=url.pathname.match(/^\/api\/audits\/([a-f0-9]+)$/);
    const exportMatch=url.pathname.match(/^\/api\/audits\/([a-f0-9]+)\/export\.csv$/);
    if ((method === 'GET' || method === 'DELETE') && auditMatch) {
      if (method === 'DELETE') requireRole(session,['owner','admin']);
      const audit=db.prepare('SELECT * FROM audits WHERE id=? AND organisation_id=?').get(auditMatch[1],session.orgId);
      if (!audit) return json(res,404,{error:'Audit not found'});
      if (method==='DELETE') { db.prepare('DELETE FROM audits WHERE id=? AND organisation_id=?').run(audit.id,session.orgId); logEvent(session.orgId,session.userId,'audit_deleted','audit',audit.id); return json(res,200,{ok:true}); }
      const payload=decryptJson(audit);
      return json(res,200,{id:audit.id,invoiceReference:audit.invoice_reference,currency:audit.currency,weightUnit:audit.weight_unit||'kg',periodLabel:audit.period_label,summary:payload.summary,rows:payload.rows,createdAt:audit.created_at,expiresAt:audit.expires_at});
    }
    if (method==='GET' && exportMatch) {
      const audit=db.prepare('SELECT * FROM audits WHERE id=? AND organisation_id=?').get(exportMatch[1],session.orgId);
      if (!audit) return json(res,404,{error:'Audit not found'});
      const payload=decryptJson(audit); const csv=downloadCsv(payload.rows,{currency:audit.currency,weightUnit:audit.weight_unit||'kg'});
      res.writeHead(200,{'content-type':'text/csv; charset=utf-8','content-disposition':`attachment; filename="carrier-audit-${audit.id}.csv"`,'cache-control':'no-store','x-content-type-options':'nosniff'});
      return res.end(csv);
    }
    if (method==='POST' && url.pathname==='/api/customer-invitations') {
      requireRole(session,['owner']);
      if (!session.platformAdmin) return json(res,403,{error:'Only the CarrierAudit platform owner can create new customer organisations'});
      rateLimit(req,'customer-invite-create',20,60*60_000);
      const body=await readJson(req);
      const email=String(body.email||'').trim().toLowerCase();
      const organisationName=String(body.organisationName||'').trim().replace(/\s+/g,' ').slice(0,120);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(res,400,{error:'Enter a valid business email address'});
      if (organisationName.length < 2) return json(res,400,{error:'Enter the customer organisation name'});
      if (db.prepare('SELECT id FROM users WHERE email=? COLLATE NOCASE').get(email)) return json(res,409,{error:'This email already has an account'});
      const organisationId=uuid(), invitationId=uuid(), token=randomBytes(32).toString('base64url'), createdAt=nowIso();
      const expiresAt=new Date(Date.now()+INVITE_TTL_HOURS*3600_000).toISOString();
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('INSERT INTO organisations(id,name,created_at) VALUES(?,?,?)').run(organisationId,organisationName,createdAt);
        db.prepare(`INSERT INTO invitations(id,organisation_id,email,role,token_hash,created_by,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?)`)
          .run(invitationId,organisationId,email,'owner',sha256(token),session.userId,createdAt,expiresAt);
        logEvent(session.orgId,session.userId,'customer_organisation_invited','organisation',organisationId,{organisationName,email,invitationId});
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      return json(res,201,{organisationId,organisationName,email,role:'owner',expiresAt,inviteUrl:`${APP_URL}/portal?invite=${encodeURIComponent(token)}`,notice:'A separate customer organisation has been created. Send this single-use owner invitation link to the customer.'});
    }
    if (method==='POST' && url.pathname==='/api/invitations') {
      requireRole(session);
      rateLimit(req,'invite-create',20,60*60_000);
      const body=await readJson(req); const email=String(body.email||'').trim().toLowerCase(); const role=String(body.role||'member');
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(res,400,{error:'Enter a valid email address'});
      if (!['admin','member','viewer'].includes(role)) return json(res,400,{error:'Invalid role'});
      if (role === 'admin' && session.role !== 'owner') return json(res,403,{error:'Only the organisation owner can grant administrator access'});
      if (db.prepare('SELECT id FROM users WHERE email=? COLLATE NOCASE').get(email)) return json(res,409,{error:'This email already has an account'});
      const outstanding=db.prepare(`SELECT id FROM invitations WHERE organisation_id=? AND email=? COLLATE NOCASE AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at>?`).get(session.orgId,email,nowIso());
      if (outstanding) return json(res,409,{error:'An active invitation already exists for this email'});
      const id=uuid(), token=randomBytes(32).toString('base64url'), createdAt=nowIso(), expiresAt=new Date(Date.now()+INVITE_TTL_HOURS*3600_000).toISOString();
      db.prepare(`INSERT INTO invitations(id,organisation_id,email,role,token_hash,created_by,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?)`).run(id,session.orgId,email,role,sha256(token),session.userId,createdAt,expiresAt);
      logEvent(session.orgId,session.userId,'invitation_created','invitation',id,{email,role});
      return json(res,201,{id,email,role,expiresAt,inviteUrl:`${APP_URL}/portal?invite=${encodeURIComponent(token)}`,notice:'Copy this one-time invitation URL and send it to the invited person through your normal business email.'});
    }
    if (method==='GET' && url.pathname==='/api/invitations') {
      requireRole(session);
      const invites=db.prepare(`SELECT id,email,role,created_at,expires_at,accepted_at,revoked_at FROM invitations WHERE organisation_id=? ORDER BY created_at DESC LIMIT 100`).all(session.orgId);
      return json(res,200,{invitations:invites});
    }
    const revokeInvite=url.pathname.match(/^\/api\/invitations\/([a-f0-9]+)$/);
    if (method==='DELETE' && revokeInvite) {
      requireRole(session);
      const invite=db.prepare('SELECT id FROM invitations WHERE id=? AND organisation_id=?').get(revokeInvite[1],session.orgId);
      if (!invite) return json(res,404,{error:'Invitation not found'});
      db.prepare('UPDATE invitations SET revoked_at=? WHERE id=?').run(nowIso(),invite.id);
      logEvent(session.orgId,session.userId,'invitation_revoked','invitation',invite.id);
      return json(res,200,{ok:true});
    }
    if (url.pathname === '/api/invoices' || url.pathname.startsWith('/api/invoices/')) {
      if (!session.platformAdmin) return json(res,403,{error:'Only the CarrierAudit platform owner can manage invoices'});
      if (method==='GET' && url.pathname==='/api/invoices') {
        const rows=db.prepare('SELECT * FROM invoices ORDER BY created_at DESC LIMIT 200').all();
        return json(res,200,{invoices:rows.map(r=>invoiceSummary(invoiceFromRow(r))),company:{name:COMPANY.name,email:COMPANY.email},bankDetailsConfigured:Object.fromEntries(['GBP','USD','EUR'].map(c=>[c,Boolean(bankDetailsFor(c))]))});
      }
      if (method==='POST' && url.pathname==='/api/invoices') {
        rateLimit(req,'invoice-create',60,60*60_000);
        let built;
        try { built=buildInvoice(await readJson(req)); }
        catch (error) { return json(res,error.status||400,{error:error.message,field:error.field||null}); }
        let id, number;
        db.exec('BEGIN');
        try { ({ id, number } = insertInvoice(built, session.userId)); db.exec('COMMIT'); }
        catch (error) { db.exec('ROLLBACK'); throw error; }
        logEvent(session.orgId,session.userId,'invoice_created','invoice',id,{number,currency:built.currency,totalMinor:built.totalMinor});
        return json(res,201,{invoice:invoiceSummary(invoiceFromRow(db.prepare('SELECT * FROM invoices WHERE id=?').get(id)))});
      }
      const invoiceStatus=url.pathname.match(/^\/api\/invoices\/([a-f0-9]{32})\/status$/);
      if (method==='POST' && invoiceStatus) {
        const row=db.prepare('SELECT * FROM invoices WHERE id=?').get(invoiceStatus[1]);
        if (!row) return json(res,404,{error:'Invoice not found'});
        const body=await readJson(req); const next=String(body.status||'');
        const allowed={issued:['paid','void'],paid:['issued'],void:[]};
        if (!allowed[row.status]?.includes(next)) return json(res,409,{error:`An invoice that is ${row.status} cannot be changed to ${next}.`});
        const subLink=db.prepare('SELECT l.subscription_id,l.kind FROM subscription_invoices l WHERE l.invoice_id=?').get(row.id);
        if (subLink && next==='issued') return json(res,409,{error:'A paid subscription invoice cannot be reopened. Void it and raise a new one if it was marked paid by mistake.'});
        const reference=next==='paid'?String(body.paymentReference||'').trim().slice(0,120):null;
        db.prepare('UPDATE invoices SET status=?,paid_at=?,payment_reference=? WHERE id=?').run(next,next==='paid'?nowIso():null,reference,row.id);
        logEvent(session.orgId,session.userId,'invoice_status_changed','invoice',row.id,{number:row.number,from:row.status,to:next});
        if (subLink && next==='paid') await applyPaidSubscriptionInvoice(row.id,session.userId);
        if (subLink && next==='void' && subLink.kind==='initial') db.prepare("UPDATE subscriptions SET status='cancelled',cancelled_at=? WHERE id=? AND status='incomplete'").run(nowIso(),subLink.subscription_id);
        return json(res,200,{invoice:invoiceSummary(invoiceFromRow(db.prepare('SELECT * FROM invoices WHERE id=?').get(row.id)))});
      }
      return json(res,404,{error:'Not found'});
    }
    if (url.pathname === '/api/plans' || url.pathname.startsWith('/api/plans/')) {
      if (!session.platformAdmin) return json(res,403,{error:'Only the CarrierAudit platform owner can manage plans'});
      const planView = p => ({id:p.id,code:p.code,name:p.name,description:p.description,amountMinor:p.amount_minor,currency:p.currency,interval:p.interval,trialDays:p.trial_days,active:Boolean(p.active),createdAt:p.created_at,updatedAt:p.updated_at});
      if (method==='GET' && url.pathname==='/api/plans') return json(res,200,{plans:db.prepare('SELECT * FROM plans ORDER BY created_at').all().map(planView)});
      if (method==='POST' && url.pathname==='/api/plans') {
        let v; try { v=validatePlan(await readJson(req)); } catch (error) { return json(res,error.status||400,{error:error.message,field:error.field||null}); }
        if (db.prepare('SELECT 1 FROM plans WHERE code=?').get(v.code)) return json(res,409,{error:'A plan with this code already exists.',field:'code'});
        const id=uuid(), now=nowIso();
        db.prepare('INSERT INTO plans(id,code,name,description,amount_minor,currency,interval,trial_days,active,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,1,?,?)').run(id,v.code,v.name,v.description,v.amountMinor,v.currency,v.interval,v.trialDays,now,now);
        logEvent(session.orgId,session.userId,'plan_created','plan',id,{code:v.code});
        return json(res,201,{plan:planView(db.prepare('SELECT * FROM plans WHERE id=?').get(id))});
      }
      const planRoute=url.pathname.match(/^\/api\/plans\/([0-9a-f]{32})(\/active)?$/);
      if (method==='POST' && planRoute) {
        const plan=db.prepare('SELECT * FROM plans WHERE id=?').get(planRoute[1]); if (!plan) return json(res,404,{error:'Plan not found'});
        const body=await readJson(req);
        if (planRoute[2]) {
          db.prepare('UPDATE plans SET active=?,updated_at=? WHERE id=?').run(body.active?1:0,nowIso(),plan.id);
          logEvent(session.orgId,session.userId,body.active?'plan_activated':'plan_retired','plan',plan.id,{});
        } else {
          let v; try { v=validatePlan({code:plan.code,...body}); } catch (error) { return json(res,error.status||400,{error:error.message,field:error.field||null}); }
          db.prepare('UPDATE plans SET name=?,description=?,amount_minor=?,currency=?,interval=?,trial_days=?,updated_at=? WHERE id=?').run(v.name,v.description,v.amountMinor,v.currency,v.interval,v.trialDays,nowIso(),plan.id);
          logEvent(session.orgId,session.userId,'plan_updated','plan',plan.id,{});
        }
        return json(res,200,{plan:planView(db.prepare('SELECT * FROM plans WHERE id=?').get(plan.id))});
      }
      return json(res,404,{error:'Not found'});
    }
    if (url.pathname.startsWith('/api/billing/')) {
      if (!session.emailVerified) return json(res,403,{error:'Confirm your email address to use billing features.',code:'email_not_verified'});
      const billingOn = process.env.BILLING_ENABLED === 'true';
      if (method==='GET' && url.pathname==='/api/billing/status') return json(res,200,{billingEnabled:billingOn,emailVerified:true});
      if (!billingOn) return json(res,403,{error:'Subscriptions are not open yet.',code:'billing_disabled'});
      if (method==='GET' && url.pathname==='/api/billing/plans') {
        return json(res,200,{plans:db.prepare('SELECT id,name,description,amount_minor,currency,interval,trial_days FROM plans WHERE active=1 ORDER BY amount_minor').all().map(p=>({id:p.id,name:p.name,description:p.description,amountMinor:p.amount_minor,currency:p.currency,interval:p.interval,trialDays:p.trial_days}))});
      }
      if (method==='GET' && url.pathname==='/api/billing/subscription') {
        const sub=db.prepare("SELECT * FROM subscriptions WHERE organisation_id=? AND status<>'cancelled' ORDER BY created_at DESC LIMIT 1").get(session.orgId)
          || db.prepare('SELECT * FROM subscriptions WHERE organisation_id=? ORDER BY created_at DESC LIMIT 1').get(session.orgId);
        return json(res,200,sub?{subscription:subscriptionView(sub),invoices:subscriptionInvoices(sub.id)}:{subscription:null,invoices:[]});
      }
      if (method==='POST' && url.pathname==='/api/billing/subscribe') {
        requireRole(session,['owner','admin']);
        rateLimit(req,'subscribe',10,60*60_000);
        const body=await readJson(req);
        const plan=db.prepare('SELECT * FROM plans WHERE id=? AND active=1').get(String(body.planId||''));
        if (!plan) return json(res,404,{error:'This plan is not available.'});
        if (db.prepare("SELECT 1 FROM subscriptions WHERE organisation_id=? AND status<>'cancelled'").get(session.orgId)) return json(res,409,{error:'Your organisation already has a subscription.'});
        const id=uuid(), createdAt=nowIso(), today=isoDate(); let invoice=null;
        db.exec('BEGIN IMMEDIATE');
        try {
          const trial=plan.trial_days>0;
          db.prepare('INSERT INTO subscriptions(id,organisation_id,plan_id,plan_name,amount_minor,currency,interval,status,start_date,current_period_start,current_period_end,renewal_date,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
            .run(id,session.orgId,plan.id,plan.name,plan.amount_minor,plan.currency,plan.interval,trial?'trialing':'incomplete',trial?today:null,trial?today:null,trial?addDays(today,plan.trial_days):null,trial?addDays(today,plan.trial_days):null,createdAt);
          if (!trial) invoice=createSubscriptionInvoice(db.prepare('SELECT * FROM subscriptions WHERE id=?').get(id),{periodStart:today,kind:'initial',createdBy:session.userId});
          logEvent(session.orgId,session.userId,'subscription_created','subscription',id,{planId:plan.id,trial});
          db.exec('COMMIT');
        } catch (error) { db.exec('ROLLBACK'); throw error; }
        return json(res,201,{subscription:subscriptionView(db.prepare('SELECT * FROM subscriptions WHERE id=?').get(id)),invoice:invoice?{id:invoice.id,number:invoice.number,viewUrl:invoiceLink(invoice.id)}:null});
      }
      if (method==='POST' && url.pathname==='/api/billing/subscription/cancel') {
        requireRole(session,['owner','admin']);
        const sub=db.prepare("SELECT * FROM subscriptions WHERE organisation_id=? AND status<>'cancelled' ORDER BY created_at DESC LIMIT 1").get(session.orgId);
        if (!sub) return json(res,404,{error:'There is no subscription to cancel.'});
        if (sub.cancel_requested_at) return json(res,200,{subscription:subscriptionView(sub)});
        if (sub.status==='incomplete') { db.prepare("UPDATE subscriptions SET status='cancelled',cancelled_at=? WHERE id=?").run(nowIso(),sub.id); }
        else db.prepare('UPDATE subscriptions SET cancel_requested_at=? WHERE id=?').run(nowIso(),sub.id);
        logEvent(session.orgId,session.userId,'subscription_cancel_requested','subscription',sub.id,{});
        return json(res,200,{subscription:subscriptionView(db.prepare('SELECT * FROM subscriptions WHERE id=?').get(sub.id))});
      }
      return json(res,404,{error:'Not found'});
    }
    if (method==='GET' && url.pathname==='/api/registrations') {
      if (!session.platformAdmin) return json(res,403,{error:'Only the CarrierAudit platform owner can view registrations'});
      return json(res,200,{registrations:db.prepare("SELECT id,email,full_name AS fullName,company,status,created_at AS createdAt,email_verified_at IS NOT NULL AS emailConfirmed FROM registrations WHERE status='pending' ORDER BY created_at DESC LIMIT 200").all().map(r => ({...r,emailConfirmed:Boolean(r.emailConfirmed)})),emailConfirmationRequired:mailConfigured()});
    }
    const regAction = method==='POST' ? url.pathname.match(/^\/api\/registrations\/([0-9a-f-]{16,64})\/(approve|reject)$/) : null;
    if (regAction) {
      requireRole(session,['owner']);
      if (!session.platformAdmin) return json(res,403,{error:'Only the CarrierAudit platform owner can decide registrations'});
      const reg = db.prepare("SELECT * FROM registrations WHERE id=? AND status='pending'").get(regAction[1]);
      if (!reg) return json(res,404,{error:'Registration not found or already decided'});
      const decidedAt = nowIso();
      if (regAction[2]==='reject') {
        db.prepare("UPDATE registrations SET status='rejected',decided_at=? WHERE id=?").run(decidedAt,reg.id);
        logEvent(session.orgId,session.userId,'registration_rejected','registration',reg.id,{email:reg.email});
        return json(res,200,{status:'rejected'});
      }
      if (mailConfigured() && !reg.email_verified_at) return json(res,409,{error:'This person has not confirmed their email address yet.'});
      if (db.prepare('SELECT id FROM users WHERE email=? COLLATE NOCASE').get(reg.email)) return json(res,409,{error:'This email already has an account'});
      const orgId=uuid(), userId=uuid();
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('INSERT INTO organisations(id,name,created_at) VALUES(?,?,?)').run(orgId,reg.company,decidedAt);
        db.prepare('INSERT INTO users(id,email,password_hash,password_salt,status,is_platform_admin,created_at,email_verified_at) VALUES(?,?,?,?,?,0,?,?)').run(userId,reg.email,reg.password_hash,reg.password_salt,'active',decidedAt,decidedAt);
        db.prepare('INSERT INTO memberships(organisation_id,user_id,role,created_at) VALUES(?,?,?,?)').run(orgId,userId,'owner',decidedAt);
        db.prepare("UPDATE registrations SET status='approved',decided_at=? WHERE id=?").run(decidedAt,reg.id);
        logEvent(session.orgId,session.userId,'registration_approved','organisation',orgId,{email:reg.email,company:reg.company});
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      if (mailConfigured()) await deliverEmail(reg.email,'activation',activationEmail({ name: reg.full_name, company: reg.company, url: `${APP_URL}/portal` }));
      return json(res,200,{status:'approved',organisationId:orgId,email:reg.email});
    }
    if (method==='GET' && url.pathname==='/api/enquiries') {
      if (!session.platformAdmin) return json(res,403,{error:'Only the CarrierAudit platform owner can view sales enquiries'});
      return json(res,200,{enquiries:await listEnquiries({dataDir:process.env.DATA_DIR,limit:Number(url.searchParams.get('limit')||200)})});
    }
    if (method==='GET' && url.pathname==='/api/team') {
      const members=db.prepare(`SELECT u.id,u.email,m.role,m.created_at FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.organisation_id=? ORDER BY m.created_at`).all(session.orgId);
      return json(res,200,{members});
    }
    if (method==='GET' && url.pathname==='/api/audit-log') {
      requireRole(session);
      const events=db.prepare(`SELECT l.id,l.actor_user_id,u.email AS actor_email,l.action,l.resource_type,l.resource_id,l.metadata_json,l.created_at FROM audit_log l LEFT JOIN users u ON u.id=l.actor_user_id WHERE l.organisation_id=? ORDER BY l.created_at DESC LIMIT 200`).all(session.orgId);
      return json(res,200,{events:events.map(e=>({...e,metadata:JSON.parse(e.metadata_json)}))});
    }
    return json(res,404,{error:'API route not found'});
  }
  return json(res,404,{error:'Not found'});
}

const server=http.createServer(async(req,res)=>{
  try { await handle(req,res); }
  catch(error) {
    const status=Number(error.status)||500;
    if (status>=500) console.error(JSON.stringify({level:'error',message:error.message,route:req.url,method:req.method}));
    if (!res.headersSent) json(res,status,{error:status>=500?'The request could not be completed':error.message});
    else res.destroy();
  }
});
server.requestTimeout=60_000;
server.headersTimeout=65_000;
server.keepAliveTimeout=5_000;
server.listen(PORT,'0.0.0.0',()=>console.log(`CarrierAudit customer workspace listening on port ${PORT}; database=${DB_PATH}`));
for (const signal of ['SIGTERM','SIGINT']) process.on(signal,()=>{ server.close(()=>{ db.close(); process.exit(0); }); setTimeout(()=>process.exit(1),10_000).unref(); });
