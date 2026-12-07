import http from 'node:http';
import {readFile,stat} from 'node:fs/promises';
import {extname,join,normalize,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseCsv,runAudit,downloadCsv} from './mvp/audit-engine.mjs';
import {storeEnquiry} from './enquiries.mjs';

const root=fileURLToPath(new URL('.',import.meta.url));
const port=Number(process.env.PORT||3000);
const maxBytes=Math.max(1,Number(process.env.MAX_UPLOAD_MB||20))*1024*1024;
const demoMode=process.env.DEMO_MODE!=='false';
const token=process.env.DEMO_ACCESS_TOKEN||'';
const auditStore=new Map();
const countries=['AT','BE','BG','HR','CY','CZ','DK','EE','FI','FR','DE','GR','HU','IS','IE','IT','LV','LI','LT','LU','MT','NL','NO','PL','PT','RO','SK','SI','ES','SE','CH','GB'];
const currencies=['EUR','GBP','CHF','PLN','SEK','DKK','NOK','CZK','HUF','RON','BGN'];
const send=(res,status,payload,headers={})=>{res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff',...headers});res.end(JSON.stringify(payload));};
const parseRows=text=>parseCsv(String(text).replace(/^\uFEFF/,''));
function number(value,decimal='.',thousands=','){
 if(typeof value==='number')return value;
 let s=String(value??'').trim().replace(/[^\d,.+\-]/g,'');
 if(!s)throw new Error('Missing numeric value');
 s=decimal===','?s.replaceAll(thousands,'').replace(',','.'):s.replaceAll(thousands,'');
 const n=Number(s);if(!Number.isFinite(n))throw new Error('Invalid numeric value');return n;
}
function mapRows(rows,kind,decimal,thousands){
 return rows.map((row,index)=>{
  const x={...row};
  if(kind==='invoice'){
   x.invoice_number??=x.invoice_reference??x.invoice_id??'';
   x.shipment_id??=x.consignment_reference??x.tracking_number??'';
   x.invoice_date??=x.date??'';
   x.service??=x.service_code??'';
   x.billed_weight_kg??=x.billed_weight??x.chargeable_weight??'';
   x.base_charge_eur??=x.base_charge??x.net_amount??x.amount??'';
   x.fuel_surcharge_eur??=x.fuel_surcharge??'0';
   x.remote_surcharge_eur??=x.remote_surcharge??'0';
   x.other_surcharge_eur??=x.other_surcharge??'0';
   x.total_charge_eur??=x.total_charge??x.total_net??x.amount??'';
   for(const f of ['billed_weight_kg','base_charge_eur','fuel_surcharge_eur','remote_surcharge_eur','other_surcharge_eur','total_charge_eur'])if(x[f]!=='')x[f]=number(x[f],decimal,thousands);
  }else if(kind==='shipment'){
   x.shipment_id??=x.consignment_reference??x.tracking_number??'';
   x.shipped_date??=x.ship_date??x.date??'';
   x.actual_weight_kg??=x.manifest_weight??x.actual_weight??'';
   x.service??=x.service_code??'';
   x.remote_area??=x.remote??'false';
   x.cancelled??='false';
   if(x.actual_weight_kg!=='')x.actual_weight_kg=number(x.actual_weight_kg,decimal,thousands);
  }else{
   x.service??=x.service_code??'';
   x.included_weight_kg??=x.included_weight??'0';
   x.base_rate_eur??=x.base_rate??'0';
   x.extra_kg_rate_eur??=x.extra_kg_rate??'0';
   x.fuel_pct??=x.fuel_percent??'0';
   x.remote_fee_eur??=x.remote_fee??'0';
   x.tolerance_eur??=x.tolerance??'0.20';
   for(const f of ['included_weight_kg','base_rate_eur','extra_kg_rate_eur','fuel_pct','remote_fee_eur','tolerance_eur'])x[f]=number(x[f],decimal,thousands);
  }
  x._source_row=index+2;return x;
 });
}
async function readBody(req){
 return new Promise((resolve,reject)=>{
  const chunks=[];let size=0;
  req.on('data',chunk=>{size+=chunk.length;if(size>maxBytes){reject(Object.assign(new Error('Request exceeds upload limit'),{status:413}));req.destroy();}else chunks.push(chunk);});
  req.on('end',()=>resolve(Buffer.concat(chunks)));
  req.on('error',reject);
 });
}
function csvSafe(value){let s=String(value??'');if(/^[\s\u0000-\u001f]*[=+\-@]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';}
const demo={
 invoiceCsv:'invoice_number,invoice_date,shipment_id,service,billed_weight_kg,base_charge_eur,fuel_surcharge_eur,remote_surcharge_eur,other_surcharge_eur,total_charge_eur\nINV-1001,2026-11-01,PKG-001,STANDARD,3.50,8.00,1.60,0,0,9.60\nINV-1001,2026-11-01,PKG-002,STANDARD,1.00,6.00,1.20,0,0,7.20\nINV-1001,2026-11-01,PKG-002,STANDARD,1.00,6.00,1.20,0,0,7.20',
 shipmentCsv:'shipment_id,shipped_date,service,actual_weight_kg,remote_area,cancelled\nPKG-001,2026-10-28,STANDARD,2.00,false,false\nPKG-002,2026-10-29,STANDARD,1.00,false,false',
 tariffCsv:'service,included_weight_kg,base_rate_eur,extra_kg_rate_eur,fuel_pct,remote_fee_eur,tolerance_eur\nSTANDARD,2.00,6.00,1.10,20,0,0.20'
};
async function handler(req,res){
 const u=new URL(req.url,'http://localhost');
 if(req.method==='GET'&&u.pathname==='/healthz')return send(res,200,{ok:true,service:'carrier-audit',scope:'EU-EEA-UK'});
 if(req.method==='GET'&&u.pathname==='/api/config')return send(res,200,{demoMode,countries,currencies,maxUploadBytes:maxBytes,features:['csv-import','deterministic-reconciliation','potential-discrepancy-review','csv-export'],limitations:['CSV only in this MVP','No native carrier APIs','No production authentication or tenant persistence']});
 if(req.method==='GET'&&u.pathname==='/api/demo'){
  const audit=runAudit({invoices:mapRows(parseRows(demo.invoiceCsv),'invoice','.',','),shipments:mapRows(parseRows(demo.shipmentCsv),'shipment','.',','),tariffs:mapRows(parseRows(demo.tariffCsv),'tariff','.',',')});
  auditStore.set('demo-audit',audit);return send(res,200,{id:'demo-audit',demo:true,currency:'EUR',summary:audit.summary,rows:audit.rows});
 }
 if(req.method==='POST'&&u.pathname==='/api/audits'){
  if(!demoMode||!token||req.headers.authorization!==`Bearer ${token}`)return send(res,401,{error:'Server-side uploads are disabled until DEMO_ACCESS_TOKEN is configured'});
  const raw=await readBody(req);
  if(!String(req.headers['content-type']||'').includes('application/json'))return send(res,415,{error:'Submit JSON containing invoiceCsv, shipmentCsv and tariffCsv'});
  let data;try{data=JSON.parse(raw.toString('utf8'));}catch{return send(res,400,{error:'Invalid JSON'});}
  for(const f of ['invoiceCsv','shipmentCsv','tariffCsv'])if(typeof data[f]!=='string')return send(res,400,{error:`${f} is required`});
  const currency=String(data.currency||'EUR').toUpperCase();if(!currencies.includes(currency))return send(res,400,{error:'Unsupported currency'});
  try{
   const decimal=data.decimalSeparator===','?',':'.';const thousands=data.thousandsSeparator||(decimal===','?'.':',');
   const audit=runAudit({invoices:mapRows(parseRows(data.invoiceCsv),'invoice',decimal,thousands),shipments:mapRows(parseRows(data.shipmentCsv),'shipment',decimal,thousands),tariffs:mapRows(parseRows(data.tariffCsv),'tariff',decimal,thousands)});
   const id=`audit-${Date.now()}`;auditStore.set(id,{...audit,currency});return send(res,201,{id,demo:true,currency,summary:audit.summary,rows:audit.rows,notice:'All exceptions are potential discrepancies and require merchant review.'});
  }catch(e){return send(res,422,{error:'Could not process audit',detail:e.message});}
 }
 if(req.method==='GET'&&u.pathname==='/sales'){
  res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});return res.end(await readFile(join(root,'mvp','sales.html'),'utf8'));
 }
 if(req.method==='POST'&&u.pathname==='/api/enquiries'){
  let data;try{data=JSON.parse((await readBody(req)).toString('utf8'));}catch{return send(res,400,{error:'Invalid JSON'});}
  try{const saved=await storeEnquiry(data);return send(res,201,{id:saved.id,createdAt:saved.createdAt,message:'Enquiry received. Follow-up from info@operantlabs.io.'});}catch(e){return send(res,e.status||500,{error:e.message||'Could not save enquiry.',errors:e.errors});}
 }
 const exportMatch=u.pathname.match(/^\/api\/audits\/([a-z0-9-]+)\/export\.csv$/);
 if(req.method==='GET'&&exportMatch){
  const audit=auditStore.get(exportMatch[1]);if(!audit)return send(res,404,{error:'Audit not found'});
  const csv=downloadCsv(audit.rows).split(/\r?\n/).map(line=>line.replace(/(^|,)([^,]*)(?=,|$)/g,(cell)=>/^[\s]*[=+@-]/.test(cell)?`'${cell}`:cell)).join('\n');
  res.writeHead(200,{'content-type':'text/csv; charset=utf-8','content-disposition':'attachment; filename="carrier-audit.csv"','cache-control':'no-store'});return res.end(csv);
 }
 if(req.method==='GET'){
  const relative=normalize(decodeURIComponent(u.pathname)).replace(/^([/\\]|\.\.(?:[/\\]|$))+/, '');
  const base=join(root,'mvp');const file=join(base,relative||'index.html');
  if(!file.startsWith(base+sep))return send(res,403,{error:'Forbidden'});
  try{if(!(await stat(file)).isFile())throw new Error('not a file');const ext=extname(file);const types={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.mjs':'text/javascript; charset=utf-8'};res.writeHead(200,{'content-type':types[ext]||'application/octet-stream','cache-control':'no-store','x-content-type-options':'nosniff'});return res.end(await readFile(file));}catch{return send(res,404,{error:'Not found'});}
 }
 return send(res,405,{error:'Method not allowed'});
}
http.createServer((req,res)=>handler(req,res).catch(e=>send(res,e.status||500,{error:e.status?e.message:'Internal server error'}))).listen(port,'0.0.0.0',()=>console.log(`CarrierAudit listening on ${port}`));
