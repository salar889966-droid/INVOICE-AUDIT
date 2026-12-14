import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeOrigin, buildAllowedOrigins, checkOrigin } from '../origin.mjs';

test('normalizeOrigin reduces typed URLs to a canonical origin', () => {
  const want = 'https://audit.operantlabs.io';
  for (const v of ['https://audit.operantlabs.io', 'https://audit.operantlabs.io/', ' https://audit.operantlabs.io/ ', '"https://audit.operantlabs.io"', "'https://audit.operantlabs.io/'", 'https://Audit.OperantLabs.io', 'https://audit.operantlabs.io:443', 'https://audit.operantlabs.io/sales?x=1#y']) {
    assert.equal(normalizeOrigin(v), want, v);
  }
  assert.equal(normalizeOrigin('http://localhost:3000/'), 'http://localhost:3000');
});

test('normalizeOrigin rejects values that are not http(s) origins', () => {
  for (const v of ['', ' ', 'null', 'NULL', 'audit.operantlabs.io', 'javascript:alert(1)', 'ftp://audit.operantlabs.io', 'https://user:pw@audit.operantlabs.io', undefined, null, '[object Object]']) {
    assert.equal(normalizeOrigin(v), null, String(v));
  }
});

test('allowed origins: APP_URL plus an explicit list, plain http only for localhost', () => {
  const set = buildAllowedOrigins(' "https://audit.operantlabs.io/" ', 'https://www.audit.operantlabs.io, http://evil.example, http://localhost:3000, nonsense,');
  assert.deepEqual([...set].sort(), ['http://localhost:3000', 'https://audit.operantlabs.io', 'https://www.audit.operantlabs.io']);
  assert.equal(buildAllowedOrigins('not a url').size, 0);
});

test('checkOrigin matches exactly after normalisation', () => {
  const allowed = buildAllowedOrigins('https://audit.operantlabs.io/');
  assert.equal(checkOrigin('https://audit.operantlabs.io', allowed).ok, true);
  assert.equal(checkOrigin('HTTPS://AUDIT.OPERANTLABS.IO', allowed).ok, true);
  for (const bad of ['https://evil.example', 'http://audit.operantlabs.io', 'https://audit.operantlabs.io.evil.example', 'https://evil.example/https://audit.operantlabs.io', 'https://audit.operantlabs.io:8443', 'null', 'garbage']) {
    assert.equal(checkOrigin(bad, allowed).ok, false, bad);
  }
});

test('missing Origin: allowed by default, refused when the route requires it', () => {
  const allowed = buildAllowedOrigins('https://audit.operantlabs.io');
  assert.deepEqual(checkOrigin(undefined, allowed), { ok: true, reason: 'absent' });
  assert.deepEqual(checkOrigin('', allowed), { ok: true, reason: 'absent' });
  assert.deepEqual(checkOrigin(undefined, allowed, { requireOrigin: true }), { ok: false, reason: 'missing' });
});

test('an unusable APP_URL allows no browser origin at all (fails closed)', () => {
  const allowed = buildAllowedOrigins('');
  assert.equal(checkOrigin('https://audit.operantlabs.io', allowed).ok, false);
});
