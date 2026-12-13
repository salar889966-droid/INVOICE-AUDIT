// Outgoing email: configurable SMTP via nodemailer. No credentials in code.
// Environment: SMTP_HOST, SMTP_PORT (default 587), SMTP_USER, SMTP_PASS, SMTP_SECURE ("true" for port 465), MAIL_FROM.
// For automated tests only (NODE_ENV=test), MAIL_TRANSPORT=capture appends each message as a JSON line to MAIL_CAPTURE_FILE.
import nodemailer from 'nodemailer';
import { appendFile } from 'node:fs/promises';

const DEFAULT_FROM = 'Operant Labs <billing@operantlabs.io>';
export function mailFrom(env = process.env) { return String(env.MAIL_FROM || DEFAULT_FROM).trim(); }
export function captureMode(env = process.env) { return env.NODE_ENV === 'test' && env.MAIL_TRANSPORT === 'capture' && Boolean(env.MAIL_CAPTURE_FILE); }
export function mailConfigured(env = process.env) { return captureMode(env) || Boolean(String(env.SMTP_HOST || '').trim()); }

let cached = null;
function transport(env) {
  const key = [env.SMTP_HOST, env.SMTP_PORT, env.SMTP_USER, env.SMTP_SECURE].join('|');
  if (cached?.key === key) return cached.t;
  const port = Number(env.SMTP_PORT || 587);
  const t = nodemailer.createTransport({
    host: String(env.SMTP_HOST).trim(), port, secure: env.SMTP_SECURE ? env.SMTP_SECURE === 'true' : port === 465,
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS || '' } : undefined,
    connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000
  });
  cached = { key, t }; return t;
}

/** Send one message. Throws on failure. Returns nothing the caller should log beyond success. */
export async function sendMail({ to, subject, text, html }, env = process.env) {
  if (!mailConfigured(env)) throw new Error('Email is not configured');
  const message = { from: mailFrom(env), to, subject, text, html };
  if (captureMode(env)) { await appendFile(env.MAIL_CAPTURE_FILE, JSON.stringify({ to, subject, text, html }) + '\n'); return; }
  await transport(env).sendMail(message);
}

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function layout(title, bodyHtml) {
  return `<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;color:#12294A"><h2 style="color:#12396B">${esc(title)}</h2>${bodyHtml}<p style="color:#5A6C80;font-size:12px;margin-top:28px">Operant Labs Internationnal Limited · Carrier Invoice Audit</p></div>`;
}
const button = (url, label) => `<p><a href="${esc(url)}" style="background:#12396B;color:#fff;padding:12px 22px;border-radius:999px;text-decoration:none;font-weight:bold;display:inline-block">${esc(label)}</a></p><p style="font-size:13px;color:#5A6C80">If the button does not work, copy this link into your browser:<br>${esc(url)}</p>`;

export function verificationEmail({ name, url, hours }) {
  const subject = 'Confirm your email address';
  return {
    subject,
    text: `Hello ${name},\n\nConfirm your email address for Carrier Invoice Audit by opening this link (valid for ${hours} hours, single use):\n${url}\n\nAfter that we review your registration and email you when your workspace is ready.\n\nIf you did not register, ignore this message.`,
    html: layout(subject, `<p>Hello ${esc(name)},</p><p>Confirm your email address for Carrier Invoice Audit. The link is valid for ${esc(hours)} hours and works once.</p>${button(url, 'Confirm my email')}<p>After that we review your registration and email you when your workspace is ready.</p><p style="font-size:13px;color:#5A6C80">If you did not register, ignore this message.</p>`)
  };
}
export function activationEmail({ name, company, url }) {
  const subject = 'Your Carrier Invoice Audit workspace is ready';
  return {
    subject,
    text: `Hello ${name},\n\nYour workspace for ${company} is active. Sign in here:\n${url}\n\nUse the email address and password you registered with.`,
    html: layout(subject, `<p>Hello ${esc(name)},</p><p>Your workspace for <b>${esc(company)}</b> is active.</p>${button(url, 'Sign in')}<p>Use the email address and password you registered with.</p>`)
  };
}

export function paymentConfirmedEmail({ name, number, amount, planName, periodEnd, url }) {
  const subject = `Payment received for invoice ${number}`;
  return {
    subject,
    text: `Hello ${name},\n\nWe have received your payment of ${amount} for invoice ${number} (${planName}). Your subscription is paid up to ${periodEnd}.\n\nSign in to see your invoices: ${url}`,
    html: layout(subject, `<p>Hello ${esc(name)},</p><p>We have received your payment of <b>${esc(amount)}</b> for invoice ${esc(number)} (${esc(planName)}).</p><p>Your subscription is paid up to <b>${esc(periodEnd)}</b>.</p>${button(url, 'View my invoices')}`)
  };
}
