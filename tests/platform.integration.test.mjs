import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { randomBytes, scryptSync } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const ROOT = new URL('..', import.meta.url).pathname;
let directory, dbPath, baseUrl, child, owner, pilot, other, customer;
const ownerPassword = 'OwnerPassword!2026';
const pilotPassword = 'PilotPassword!2026';
const otherPassword = 'DifferentOrg!2026';
const invoiceCsv = 'invoice_number,invoice_date,shipment_id,service,billed_weight_kg,base_charge_eur,fuel_surcharge_eur,remote_surcharge_eur,other_surcharge_eur,total_charge_eur\nINV-TEST,2026-11-01,S1,STANDARD,1.20,6.00,1.20,0,0,7.20';
const shipmentCsv = 'shipment_id,service,actual_weight_kg,remote_area,cancelled\nS1,STANDARD,1.20,false,false';
const tariffCsv = 'service,included_weight_kg,base_rate_eur,extra_kg_rate_eur,fuel_pct,remote_fee_eur,tolerance_eur\nSTANDARD,2.00,6.00,1.10,20,3,0.20';

async function freePort() {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}
async function waitForServer() {
  for (let i=0;i<60;i++) {
    try { const response=await fetch(baseUrl+'/healthz'); if(response.ok)return; } catch {}
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  throw new Error('Test server did not start');
}
async function request(path, options={}, session=null) {
  const headers = new Headers(options.headers || {});
  if (options.body !== undefined && !headers.has('content-type')) headers.set('content-type','application/json');
  if (session) { headers.set('cookie',session.cookie); if (['POST','PUT','PATCH','DELETE'].includes((options.method||'GET').toUpperCase())) headers.set('x-csrf-token',session.csrf); }
  const response = await fetch(baseUrl+path,{...options,headers,redirect:'manual'});
  const contentType=response.headers.get('content-type')||'';
  const body=contentType.includes('application/json')?await response.json():await response.text();
  return {response,body};
}
async function login(email,password) {
  const {response,body}=await request('/api/auth/login',{method:'POST',body:JSON.stringify({email,password})});
  assert.equal(response.status,200,JSON.stringify(body));
  const cookies=response.headers.getSetCookie().map(x=>x.split(';')[0]);
  return {cookie:cookies.join('; '),csrf:body.csrfToken,user:body.user,organisation:body.organisation};
}

before(async () => {
  directory=await mkdtemp(join(tmpdir(),'carrier-audit-test-'));
  dbPath=join(directory,'test.sqlite');
  const port=await freePort(); baseUrl=`http://127.0.0.1:${port}`;
  child=spawn(process.execPath,['server.mjs'],{cwd:ROOT,env:{...process.env,PORT:String(port),APP_URL:baseUrl,NODE_ENV:'test',DB_PATH:dbPath,DATA_ENCRYPTION_KEY:randomBytes(32).toString('hex'),BOOTSTRAP_ADMIN_EMAIL:'owner@example.test',BOOTSTRAP_ADMIN_PASSWORD:ownerPassword,BOOTSTRAP_ORG_NAME:'Alpha Logistics',AUDIT_RETENTION_DAYS:'90'},stdio:['ignore','pipe','pipe']});
  let stderr=''; child.stderr.on('data',chunk=>stderr+=chunk.toString());
  child.on('exit',(code)=>{ if(code && code!==0) console.error('Test server exit',code,stderr); });
  await waitForServer();
  owner=await login('owner@example.test',ownerPassword);
  // Create an unrelated organisation directly in the isolated test database to verify tenant boundaries.
  const db=new DatabaseSync(dbPath); const salt=randomBytes(16).toString('hex'); const hash=scryptSync(otherPassword,salt,64).toString('hex');
  const orgId=randomBytes(16).toString('hex'), userId=randomBytes(16).toString('hex'), createdAt=new Date().toISOString();
  db.prepare('INSERT INTO organisations(id,name,created_at) VALUES(?,?,?)').run(orgId,'Beta Logistics',createdAt);
  db.prepare(`INSERT INTO users(id,email,password_hash,password_salt,status,created_at) VALUES(?,?,?,?, 'active',?)`).run(userId,'other@example.test',hash,salt,createdAt);
  db.prepare('INSERT INTO memberships(organisation_id,user_id,role,created_at) VALUES(?,?,?,?)').run(orgId,userId,'owner',createdAt);
  db.close();
  other=await login('other@example.test',otherPassword);
});

after(async () => {
  if(child && !child.killed){child.kill('SIGTERM');await new Promise(resolve=>child.once('exit',resolve));}
  if(directory) await rm(directory,{recursive:true,force:true});
});

test('readiness endpoint and portal are served', async () => {
  const ready=await request('/readyz'); assert.equal(ready.response.status,200); assert.equal(ready.body.ready,true);
  const portal=await request('/portal'); assert.equal(portal.response.status,200); assert.match(portal.body,/CUSTOMER WORKSPACE/);
});

test('login establishes a protected session and CSRF token', async () => {
  const me=await request('/api/auth/me',{},owner); assert.equal(me.response.status,200); assert.equal(me.body.authenticated,true); assert.equal(me.body.csrfToken,owner.csrf);
  const noCsrf=await request('/api/invitations',{method:'POST',body:JSON.stringify({email:'bad@example.test',role:'member'}),headers:{cookie:owner.cookie}});
  assert.equal(noCsrf.response.status,403);
});

let auditId='';
test('owner can create a one-time organisation invitation', async () => {
  const r=await request('/api/invitations',{method:'POST',body:JSON.stringify({email:'pilot@example.test',role:'member'})},owner);
  assert.equal(r.response.status,201,JSON.stringify(r.body)); assert.match(r.body.inviteUrl,/\/portal\?invite=/); assert.equal(r.body.role,'member');
  globalThis.__testInviteUrl=r.body.inviteUrl;
});

test('invited user can accept once and obtains their tenant session', async () => {
  const token=new URL(globalThis.__testInviteUrl).searchParams.get('invite');
  const inspect=await request('/api/invites/inspect?token='+encodeURIComponent(token)); assert.equal(inspect.response.status,200); assert.equal(inspect.body.email,'pilot@example.test');
  const accepted=await request('/api/invites/accept',{method:'POST',body:JSON.stringify({token,password:pilotPassword})});
  assert.equal(accepted.response.status,201,JSON.stringify(accepted.body)); assert.equal(accepted.body.user.email,'pilot@example.test');
  const cookies=accepted.response.headers.getSetCookie().map(x=>x.split(';')[0]);
  pilot={cookie:cookies.join('; '),csrf:accepted.body.csrfToken,user:accepted.body.user,organisation:accepted.body.organisation};
  const again=await request('/api/invites/accept',{method:'POST',body:JSON.stringify({token,password:pilotPassword})}); assert.equal(again.response.status,404);
});

test('member can create, list, read and export an encrypted audit', async () => {
  const created=await request('/api/audits',{method:'POST',body:JSON.stringify({invoiceCsv,shipmentCsv,tariffCsv,invoiceReference:'PILOT-INVOICE-1'})},pilot);
  assert.equal(created.response.status,201,JSON.stringify(created.body)); auditId=created.body.id; assert.equal(created.body.summary.invoiceLines,1);
  const list=await request('/api/audits',{},pilot); assert.equal(list.response.status,200); assert.equal(list.body.audits.length,1);
  const detail=await request('/api/audits/'+auditId,{},pilot); assert.equal(detail.response.status,200); assert.equal(detail.body.rows.length,1);
  const exportFile=await request('/api/audits/'+auditId+'/export.csv',{},pilot); assert.equal(exportFile.response.status,200); assert.match(exportFile.response.headers.get('content-type'),/text\/csv/); assert.match(exportFile.body,/flag_codes/);
  const db=new DatabaseSync(dbPath); const row=db.prepare('SELECT payload_ciphertext,payload_nonce,payload_tag FROM audits WHERE id=?').get(auditId); db.close();
  assert.ok(row.payload_ciphertext); assert.ok(!row.payload_ciphertext.includes('PILOT-INVOICE-1')); assert.ok(!row.payload_ciphertext.includes('shipment_id'));
});


test('platform owner can onboard a separate customer organisation with its own owner', async () => {
  const denied=await request('/api/customer-invitations',{method:'POST',body:JSON.stringify({email:'blocked@example.test',organisationName:'Blocked Ltd'})},pilot);
  assert.equal(denied.response.status,403);
  const created=await request('/api/customer-invitations',{method:'POST',body:JSON.stringify({email:'customer-owner@example.test',organisationName:'Northstar Retail GmbH'})},owner);
  assert.equal(created.response.status,201,JSON.stringify(created.body));
  assert.equal(created.body.role,'owner'); assert.equal(created.body.organisationName,'Northstar Retail GmbH');
  const token=new URL(created.body.inviteUrl).searchParams.get('invite');
  const inspected=await request('/api/invites/inspect?token='+encodeURIComponent(token));
  assert.equal(inspected.response.status,200); assert.equal(inspected.body.organisationName,'Northstar Retail GmbH');
  const accepted=await request('/api/invites/accept',{method:'POST',body:JSON.stringify({token,password:'CustomerOwner!2026'})});
  assert.equal(accepted.response.status,201,JSON.stringify(accepted.body)); assert.equal(accepted.body.user.role,'owner');
  const cookies=accepted.response.headers.getSetCookie().map(x=>x.split(';')[0]);
  customer={cookie:cookies.join('; '),csrf:accepted.body.csrfToken,user:accepted.body.user,organisation:accepted.body.organisation};
  const ownList=await request('/api/audits',{},customer); assert.equal(ownList.response.status,200); assert.equal(ownList.body.audits.length,0);
  const oldAudit=await request('/api/audits/'+auditId,{},customer); assert.equal(oldAudit.response.status,404);
  const createdByCustomer=await request('/api/audits',{method:'POST',body:JSON.stringify({invoiceCsv,shipmentCsv,tariffCsv,invoiceReference:'NORTHSTAR-001'})},customer);
  assert.equal(createdByCustomer.response.status,201,JSON.stringify(createdByCustomer.body));
  const leaked=await request('/api/audits/'+createdByCustomer.body.id,{},pilot); assert.equal(leaked.response.status,404);
});

test('another organisation cannot list, read or delete the first organisation audit', async () => {
  const list=await request('/api/audits',{},other); assert.equal(list.response.status,200); assert.equal(list.body.audits.length,0);
  const read=await request('/api/audits/'+auditId,{},other); assert.equal(read.response.status,404);
  const del=await request('/api/audits/'+auditId,{method:'DELETE'},other); assert.equal(del.response.status,404);
});

test('admin-only actions reject a member', async () => {
  const r=await request('/api/invitations',{method:'POST',body:JSON.stringify({email:'extra@example.test',role:'viewer'})},pilot); assert.equal(r.response.status,403);
});

test('members cannot delete audits, but the organisation owner can', async () => {
  const denied=await request('/api/audits/'+auditId,{method:'DELETE'},pilot); assert.equal(denied.response.status,403);
  const removed=await request('/api/audits/'+auditId,{method:'DELETE'},owner); assert.equal(removed.response.status,200);
  const gone=await request('/api/audits/'+auditId,{},owner); assert.equal(gone.response.status,404);
});

test('an ordinary organisation owner cannot provision other customer tenants', async () => {
  const r=await request('/api/customer-invitations',{method:'POST',body:JSON.stringify({email:'nested@example.test',organisationName:'Nested Tenant'})},other);
  assert.equal(r.response.status,403);
});

test('password changes rehash the password and revoke other sessions', async () => {
  const newPassword='ChangedPassword!2026';
  const changed=await request('/api/auth/change-password',{method:'POST',body:JSON.stringify({currentPassword:otherPassword,newPassword})},other);
  assert.equal(changed.response.status,200,JSON.stringify(changed.body));
  const oldSession=await request('/api/team',{},other); assert.equal(oldSession.response.status,401);
  other=await login('other@example.test',newPassword);
  const me=await request('/api/auth/me',{},other); assert.equal(me.response.status,200);
});

test('logout revokes the server-side session', async () => {
  const r=await request('/api/auth/logout',{method:'POST',body:'{}'},pilot); assert.equal(r.response.status,200);
  const afterLogout=await request('/api/audits',{},pilot); assert.equal(afterLogout.response.status,401);
});

// ---- Multi-currency API behaviour ----
test('GBP and USD/lb audits run through the API, are stored with their currency and export matching headers', async () => {
  const gbpInv = 'invoice_number,shipment_id,service,billed_weight_kg,base_charge_gbp,total_charge_gbp\nG-1,G1,STANDARD,1.00,9.00,9.00';
  const gbpShp = 'shipment_id,service,actual_weight_kg\nG1,STANDARD,1.00';
  const gbpTrf = 'service,included_weight_kg,base_rate_gbp,extra_kg_rate_gbp,fuel_pct\nSTANDARD,2,6,1,0';
  const g = await request('/api/audits', { method: 'POST', body: JSON.stringify({ currency: 'GBP', invoiceCsv: gbpInv, shipmentCsv: gbpShp, tariffCsv: gbpTrf, invoiceReference: 'GBP-1' }) }, owner);
  assert.equal(g.response.status, 201, JSON.stringify(g.body));
  assert.equal(g.body.currency, 'GBP'); assert.equal(g.body.summary.potentialVariance, 3);
  const detail = await request('/api/audits/' + g.body.id, {}, owner);
  assert.equal(detail.body.currency, 'GBP'); assert.equal(detail.body.weightUnit, 'kg');
  const csv = await request('/api/audits/' + g.body.id + '/export.csv', {}, owner);
  assert.match(csv.body, /billed_total_gbp/);
  const list = await request('/api/audits', {}, owner);
  const row = list.body.audits.find(a => a.id === g.body.id);
  assert.equal(row.currency, 'GBP'); assert.equal(row.billed_total, 9);

  const usdInv = 'invoice_number,shipment_id,service,billed_weight_lb,base_charge_usd,total_charge_usd\nU-1,U1,GROUND,10,12,$12.00';
  const usdShp = 'shipment_id,service,actual_weight_lb\nU1,GROUND,8';
  const usdTrf = 'service,included_weight_lb,base_rate_usd,extra_lb_rate_usd,fuel_pct\nGROUND,5,8,0.5,0';
  const u = await request('/api/audits', { method: 'POST', body: JSON.stringify({ currency: 'usd', weightUnit: 'lb', invoiceCsv: usdInv, shipmentCsv: usdShp, tariffCsv: usdTrf }) }, owner);
  assert.equal(u.response.status, 201, JSON.stringify(u.body));
  assert.equal(u.body.currency, 'USD'); assert.equal(u.body.weightUnit, 'lb'); assert.equal(u.body.summary.potentialVariance, 2.5);
  const ucsv = await request('/api/audits/' + u.body.id + '/export.csv', {}, owner);
  assert.match(ucsv.body, /billed_weight_lb/);
});

test('API rejects unsupported currency, wrong-currency headers and unreadable numbers with clear 422 errors', async () => {
  const gbpInv = 'invoice_number,shipment_id,service,total_charge_gbp\nG-1,G1,STANDARD,9.00';
  const trf = 'service,base_rate_gbp\nSTANDARD,6';
  const shp = 'shipment_id,service\nG1,STANDARD';
  const bad = await request('/api/audits', { method: 'POST', body: JSON.stringify({ currency: 'JPY', invoiceCsv: gbpInv, shipmentCsv: shp, tariffCsv: trf }) }, owner);
  assert.equal(bad.response.status, 422); assert.match(bad.body.error, /Unsupported currency/);
  const unit = await request('/api/audits', { method: 'POST', body: JSON.stringify({ currency: 'GBP', weightUnit: 'stone', invoiceCsv: gbpInv, shipmentCsv: shp, tariffCsv: trf }) }, owner);
  assert.equal(unit.response.status, 422);
  const wrong = await request('/api/audits', { method: 'POST', body: JSON.stringify({ currency: 'USD', invoiceCsv: gbpInv, shipmentCsv: shp, tariffCsv: trf }) }, owner);
  assert.equal(wrong.response.status, 422); assert.match(wrong.body.error, /Invoice total column not found/);
  const nan = await request('/api/audits', { method: 'POST', body: JSON.stringify({ currency: 'GBP', invoiceCsv: 'invoice_number,shipment_id,service,total_charge_gbp\nG-1,G1,STANDARD,abc', shipmentCsv: shp, tariffCsv: trf }) }, owner);
  assert.equal(nan.response.status, 422); assert.match(nan.body.error, /invalid number/);
  const cfg = await request('/api/config'); assert.ok(cfg.body.supportedCurrencies.includes('GBP'));
});

test('platform owner can create, share, pay and void invoices; others cannot', async () => {
  const payload = { customerName: 'Acme Logistics Ltd', customerEmail: 'ap@acme.example', currency: 'GBP', taxLabel: 'VAT', taxRatePercent: 20, dueInDays: 14, lines: [{ description: 'Carrier invoice audit', quantity: 1, unitPrice: 500 }] };
  assert.equal((await request('/api/invoices')).response.status, 401);
  assert.equal((await request('/api/invoices', {}, other)).response.status, 403);
  assert.equal((await request('/api/invoices', { method: 'POST', body: JSON.stringify(payload) }, other)).response.status, 403);
  const bad = await request('/api/invoices', { method: 'POST', body: JSON.stringify({ ...payload, lines: [] }) }, owner);
  assert.equal(bad.response.status, 422);
  const made = await request('/api/invoices', { method: 'POST', body: JSON.stringify(payload) }, owner);
  assert.equal(made.response.status, 201, JSON.stringify(made.body));
  const inv = made.body.invoice;
  assert.match(inv.number, /^OL-\d{4}-0001$/); assert.equal(inv.totalMinor, 60000); assert.equal(inv.status, 'issued');
  const second = await request('/api/invoices', { method: 'POST', body: JSON.stringify(payload) }, owner);
  assert.match(second.body.invoice.number, /-0002$/);
  const path = new URL(inv.viewUrl).pathname + new URL(inv.viewUrl).search;
  const page = await request(path); assert.equal(page.response.status, 200); assert.match(page.body, /Acme Logistics Ltd/); assert.match(page.response.headers.get('x-robots-tag') || '', /noindex/);
  assert.equal((await request(new URL(inv.viewUrl).pathname)).response.status, 404);
  assert.equal((await request(new URL(inv.viewUrl).pathname + '?t=' + 'f'.repeat(32))).response.status, 404);
  const paid = await request(`/api/invoices/${inv.id}/status`, { method: 'POST', body: JSON.stringify({ status: 'paid', paymentReference: 'FPS 123' }) }, owner);
  assert.equal(paid.body.invoice.status, 'paid'); assert.equal(paid.body.invoice.paymentReference, 'FPS 123');
  assert.equal((await request(`/api/invoices/${inv.id}/status`, { method: 'POST', body: JSON.stringify({ status: 'void' }) }, owner)).response.status, 409);
  const v = await request(`/api/invoices/${second.body.invoice.id}/status`, { method: 'POST', body: JSON.stringify({ status: 'void' }) }, owner);
  assert.equal(v.body.invoice.status, 'void');
  assert.equal((await request(`/api/invoices/${second.body.invoice.id}/status`, { method: 'POST', body: JSON.stringify({ status: 'issued' }) }, owner)).response.status, 409);
  const list = await request('/api/invoices', {}, owner); assert.equal(list.body.invoices.length, 2);
});

test('self-registration stays pending until the platform owner approves it, then the user can sign in', async () => {
  const reg = { fullName: 'Jane Buyer', company: 'Buyer Parcels Ltd', email: 'jane@buyer.example', password: 'A-long-password-2026' };
  const bad = await request('/api/auth/register', { method: 'POST', body: JSON.stringify({ ...reg, password: 'short' }) });
  assert.equal(bad.response.status, 400);
  const ok = await request('/api/auth/register', { method: 'POST', body: JSON.stringify(reg) });
  assert.equal(ok.response.status, 202);
  // same email again and an email that already has an account give the same answer
  assert.equal((await request('/api/auth/register', { method: 'POST', body: JSON.stringify(reg) })).response.status, 202);
  assert.equal((await request('/api/auth/register', { method: 'POST', body: JSON.stringify({ ...reg, email: 'owner@example.test' }) })).response.status, 202);
  // cannot sign in yet, and the message is specific only with the right password
  const early = await request('/api/auth/login', { method: 'POST', body: JSON.stringify({ email: reg.email, password: reg.password }) });
  assert.equal(early.response.status, 403); assert.match(early.body.error, /waiting for approval/);
  const wrong = await request('/api/auth/login', { method: 'POST', body: JSON.stringify({ email: reg.email, password: 'not-the-password-1' }) });
  assert.equal(wrong.response.status, 401);
  // only the platform owner can list or decide
  assert.equal((await request('/api/registrations', {}, other)).response.status, 403);
  const list = await request('/api/registrations', {}, owner);
  assert.equal(list.response.status, 200); assert.equal(list.body.registrations.length, 1);
  const id = list.body.registrations[0].id;
  assert.equal((await request(`/api/registrations/${id}/approve`, { method: 'POST', body: '{}' }, other)).response.status, 403);
  const approved = await request(`/api/registrations/${id}/approve`, { method: 'POST', body: '{}' }, owner);
  assert.equal(approved.response.status, 200); assert.equal(approved.body.status, 'approved');
  assert.equal((await request(`/api/registrations/${id}/approve`, { method: 'POST', body: '{}' }, owner)).response.status, 404);
  const session = await login(reg.email, reg.password);
  assert.equal(session.organisation.name, 'Buyer Parcels Ltd'); assert.equal(session.user.role, 'owner'); assert.equal(session.user.platformAdmin, false);
  assert.equal((await request('/api/registrations', {}, session)).response.status, 403);
});

test('sales page links to client login and registration, and portal offers both forms', async () => {
  const sales = await request('/sales'); assert.match(sales.body, /href="\/portal"[^>]*>Client portal/); assert.match(sales.body, /id="portalDlg"/); assert.match(sales.body, /Have no account\? <a href="#register"/); assert.doesNotMatch(sales.body, /No account\? <a href="\/portal/);
  assert.equal((sales.body.match(/<img class="cimg" src="\/assets\/check-\d\.webp"/g) || []).length, 8);
  for (let i = 1; i <= 8; i++) { const a = await fetch(baseUrl + `/assets/check-${i}.webp`); assert.equal(a.status, 200); assert.equal(a.headers.get('content-type'), 'image/webp'); }
  const portal = await request('/portal'); assert.match(portal.body, /id="registerForm"/); assert.match(portal.body, /Don't have an account\?/);
});
