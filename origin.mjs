// Origin validation for state-changing requests. Pure functions, no I/O.
//
// A browser sends an Origin header on every POST. The value is "scheme://host[:port]" with no path, in lower
// case, and without the default port. The configured APP_URL is whatever a person typed into a hosting
// dashboard, so it may carry a trailing slash, a path, upper-case letters, stray spaces or quotes. Comparing the
// raw strings made a harmless typo reject every legitimate request, so both sides are reduced to the same
// canonical form before they are compared.

/** Canonical "scheme://host[:port]" for an http(s) URL or Origin value, or null if it is not one. */
export function normalizeOrigin(value) {
  let text = String(value ?? '').trim();
  text = text.replace(/^(['"])(.*)\1$/, '$2').trim();
  if (!text || text.toLowerCase() === 'null') return null;
  let url;
  try { url = new URL(text); } catch { return null; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username || url.password) return null;
  return url.origin;
}

/** The set of origins allowed to make browser requests: APP_URL plus an explicit ALLOWED_ORIGINS list. */
export function buildAllowedOrigins(appUrl, extra = '') {
  const set = new Set();
  const main = normalizeOrigin(appUrl);
  if (main) set.add(main);
  for (const item of String(extra || '').split(',')) {
    const origin = normalizeOrigin(item);
    if (!origin) continue;
    const host = new URL(origin).hostname;
    const local = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
    if (origin.startsWith('http://') && !local) continue; // plain http is only accepted for local development
    set.add(origin);
  }
  return set;
}

/**
 * Decide whether a request may proceed.
 * - header absent: allowed unless requireOrigin is set (non-browser clients send none; session routes still
 *   need a CSRF token, and public routes are rate limited).
 * - header present: must match an allowed origin exactly after normalisation. "null" never matches.
 */
export function checkOrigin(header, allowed, { requireOrigin = false } = {}) {
  const raw = header === undefined || header === null ? '' : String(header).trim();
  if (raw === '') return requireOrigin ? { ok: false, reason: 'missing' } : { ok: true, reason: 'absent' };
  const origin = normalizeOrigin(raw);
  if (!origin) return { ok: false, reason: 'malformed' };
  return allowed.has(origin) ? { ok: true, reason: 'match' } : { ok: false, reason: 'mismatch' };
}
