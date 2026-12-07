import { readFile, writeFile } from 'node:fs/promises';

const path = 'server.mjs';
let source = await readFile(path, 'utf8');

function replaceOne(needle, replacement, label) {
  const first = source.indexOf(needle);
  if (first < 0 || source.indexOf(needle, first + needle.length) >= 0) {
    throw new Error(`${label}: expected exactly one source match`);
  }
  source = source.slice(0, first) + replacement + source.slice(first + needle.length);
}

replaceOne(
  "import { parseCsv, runAudit, downloadCsv } from './mvp/audit-engine.mjs';",
  "import { parseCsv, runAudit, downloadCsv } from './mvp/audit-engine.mjs';\nimport { storeEnquiry } from './enquiries.mjs';",
  'enquiry module import'
);

replaceOne(
  "  if (method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html' || url.pathname === '/portal' || url.pathname === '/portal.html' || url.pathname === '/audit-engine.mjs')) {",
  `  if (method === 'GET' && url.pathname === '/sales') {
    const body = await readFile(join(ROOT,'mvp','sales.html'));
    res.writeHead(200,{
      'content-type':'text/html; charset=utf-8',
      'cache-control':'no-store',
      'x-content-type-options':'nosniff',
      'referrer-policy':'same-origin',
      'x-frame-options':'DENY',
      'content-security-policy':"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'"
    });
    return res.end(body);
  }
  if (method === 'GET' && url.pathname.startsWith('/assets/')) {
    const assetName = url.pathname.slice('/assets/'.length);
    if (!/^hero-(courier|audit|client)\\.svg$/.test(assetName)) return json(res,404,{error:'Asset not found'});
    const body = await readFile(join(ROOT,'mvp','assets',assetName));
    res.writeHead(200,{'content-type':'image/svg+xml; charset=utf-8','cache-control':'public, max-age=86400','x-content-type-options':'nosniff'});
    return res.end(body);
  }
  if (method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html' || url.pathname === '/portal' || url.pathname === '/portal.html' || url.pathname === '/audit-engine.mjs')) {`,
  'sales and hero asset routes'
);

replaceOne(
  "  if (url.pathname.startsWith('/api/')) {",
  `  if (method === 'POST' && url.pathname === '/api/enquiries') {
    rateLimit(req,'sales-enquiry',12,60*60_000);
    const origin = String(req.headers.origin || '');
    if (origin && origin !== APP_URL) return json(res,403,{error:'Origin validation failed'});
    const body = await readJson(req);
    try {
      const saved = await storeEnquiry(body);
      return json(res,201,{id:saved.id,createdAt:saved.createdAt,message:'Enquiry received. Follow-up from info@operantlabs.io.'});
    } catch (error) {
      return json(res,error.status || 500,{error:error.message || 'Could not save enquiry.',errors:error.errors || {}});
    }
  }

  if (url.pathname.startsWith('/api/')) {`,
  'public enquiry endpoint before authenticated API guard'
);

await writeFile(path, source);
console.log('Applied Carrier Audit sales-page routes to the canonical platform server.');
