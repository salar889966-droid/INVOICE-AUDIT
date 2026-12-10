import test from "node:test";
import assert from "node:assert/strict";
import { parseCsv, parseNumber, runAudit, downloadCsv } from "../mvp/audit-engine.mjs";

const invoices = parseCsv("invoice_number,invoice_date,shipment_id,service,billed_weight_kg,base_charge_eur,fuel_surcharge_eur,remote_surcharge_eur,other_surcharge_eur,total_charge_eur\nINV-1,2026-11-01,S1,STANDARD,1.00,6.00,1.20,0,0,7.20\nINV-1,2026-11-01,S2,STANDARD,4.20,8.50,1.70,0,0,10.20\nINV-1,2026-11-01,S3,STANDARD,1.00,6.00,1.20,0,0,7.20\nINV-1,2026-11-01,S3,STANDARD,1.00,6.00,1.20,0,0,7.20");
const shipments = parseCsv("shipment_id,service,actual_weight_kg,remote_area,cancelled\nS1,STANDARD,1.00,false,false\nS2,STANDARD,3.00,false,false\nS3,STANDARD,1.00,false,false");
const tariffs = parseCsv("service,included_weight_kg,base_rate_eur,extra_kg_rate_eur,fuel_pct,remote_fee_eur,tolerance_eur\nSTANDARD,2.00,6.00,1.00,20,3.00,0.20");

test("CSV parser handles quoted commas and CRLF", () => {
  assert.equal(parseCsv('id,name,desc\r\n1,Test,"A, B"\r\n')[0].desc, "A, B");
});
test("CSV parser handles semicolon and decimal comma", () => {
  const row = parseCsv("id;amount\n1;7,25\n")[0];
  assert.equal(row.amount, "7,25");
  assert.equal(parseNumber(row.amount), 7.25);
});
test("audit identifies weight mismatch and duplicate references", () => {
  const result = runAudit({ invoices, shipments, tariffs });
  assert.equal(result.summary.invoiceLines, 4);
  assert.ok(result.rows[1].flags.some(f => f.code === "weight_mismatch"));
  assert.ok(result.rows[2].flags.some(f => f.code === "duplicate_line"));
  assert.ok(result.rows[3].flags.some(f => f.code === "duplicate_line"));
});
test("duplicate lines are excluded from candidate variance", () => {
  const result = runAudit({ invoices, shipments, tariffs });
  assert.equal(result.rows[2].candidateVariance, 0);
  assert.equal(result.rows[3].candidateVariance, 0);
});
test("CSV export includes flag codes", () => {
  const output = downloadCsv(runAudit({ invoices, shipments, tariffs }).rows);
  assert.match(output, /flag_codes/);
  assert.match(output, /weight_mismatch/);
});

test("CSV export prefixes spreadsheet formulas", () => {
  const rows = runAudit({ invoices: [{ invoice_number: "=CMD()", shipment_id: "X", service: "UNKNOWN", total_charge_eur: 0 }], shipments: [], tariffs: [] }).rows;
  assert.match(downloadCsv(rows), /"'=CMD\(\)"/);
});

// ---- Multi-currency and weight-unit support ----
import { checkColumns, fieldNames, CURRENCIES } from "../mvp/audit-engine.mjs";

const gbpInvoices = parseCsv("invoice_number,invoice_date,shipment_id,service,billed_weight_kg,base_charge_gbp,fuel_surcharge_gbp,remote_surcharge_gbp,other_surcharge_gbp,total_charge_gbp\nINV-G,2026-11-01,G1,STANDARD,1.00,6.00,1.20,0,0,7.20\nINV-G,2026-11-01,G2,STANDARD,1.00,9.00,1.80,0,0,10.80");
const gbpShipments = parseCsv("shipment_id,service,actual_weight_kg,remote_area,cancelled\nG1,STANDARD,1.00,false,false\nG2,STANDARD,1.00,false,false");
const gbpTariffs = parseCsv("service,included_weight_kg,base_rate_gbp,extra_kg_rate_gbp,fuel_pct,remote_fee_gbp,tolerance_gbp\nSTANDARD,2.00,6.00,1.00,20,3.00,0.20");

test("GBP audit reads *_gbp headers, flags overcharge and formats messages in pounds", () => {
  const { rows, currency } = runAudit({ invoices: gbpInvoices, shipments: gbpShipments, tariffs: gbpTariffs, currency: "GBP" });
  assert.equal(currency, "GBP");
  assert.equal(rows[0].flags.length, 0);
  assert.equal(rows[1].expectedTotal, 7.2);
  assert.equal(rows[1].candidateVariance, 3.6);
  assert.match(rows[1].flags.find(f => f.code === "rate_variance").message, /£10\.80.*£7\.20/);
});

test("EUR column names are not silently read as GBP", () => {
  const issues = checkColumns({ invoices, shipments, tariffs }, "GBP", "kg");
  assert.ok(issues.some(i => i.level === "error" && /Invoice total/.test(i.message)));
  assert.ok(issues.some(i => i.level === "error" && /Tariff base rate/.test(i.message)));
});

test("currency-neutral headers work for any currency, and complete EUR files give no issues", () => {
  const neutral = parseCsv("invoice_number,shipment_id,service,billed_weight,base_charge,total_charge\nN1,S1,STANDARD,1.00,6.00,6.00");
  const neutralTariff = parseCsv("service,included_weight,base_rate,extra_weight_rate,fuel_pct,remote_fee,tolerance\nSTANDARD,2,6,1,0,0,0.2");
  assert.deepEqual(checkColumns({ invoices: neutral, shipments, tariffs: neutralTariff }, "USD", "kg").filter(i => i.level === "error"), []);
  assert.deepEqual(checkColumns({ invoices, shipments, tariffs }, "EUR", "kg"), []);
});

test("USD with pounds weight uses lb headers, lb tolerance and lb in messages", () => {
  const inv = parseCsv("invoice_number,shipment_id,service,billed_weight_lb,base_charge_usd,total_charge_usd\nU1,S1,GROUND,10.00,12.00,12.00");
  const shp = parseCsv("shipment_id,service,actual_weight_lb,remote_area,cancelled\nS1,GROUND,8.00,false,false");
  const trf = parseCsv("service,included_weight_lb,base_rate_usd,extra_lb_rate_usd,fuel_pct,remote_fee_usd,tolerance_usd\nGROUND,5,8,0.5,0,0,0.2");
  const { rows } = runAudit({ invoices: inv, shipments: shp, tariffs: trf, currency: "USD", weightUnit: "lb" });
  assert.equal(rows[0].expectedTotal, 9.5);
  assert.equal(rows[0].variance, 2.5);
  assert.ok(rows[0].flags.some(f => f.code === "weight_mismatch" && /10\.00 lb exceeds manifest weight 8\.00 lb/.test(f.message)));
  assert.ok(rows[0].flags.some(f => f.code === "rate_variance" && /\$12\.00/.test(f.message)));
});

test("a line in a different currency is flagged, not converted, and never counted as recoverable", () => {
  const inv = parseCsv("invoice_number,shipment_id,service,currency,total_charge,base_charge\nM1,S1,STANDARD,USD,50.00,50.00");
  const shp = parseCsv("shipment_id,service,actual_weight_kg,remote_area,cancelled\nS1,STANDARD,1.00,false,false");
  const trf = parseCsv("service,included_weight_kg,base_rate,fuel_pct\nSTANDARD,2,6,0");
  const { rows, summary } = runAudit({ invoices: inv, shipments: shp, tariffs: trf, currency: "GBP" });
  const f = rows[0].flags.find(x => x.code === "currency_mismatch");
  assert.ok(f && f.severity === "high" && /USD.*GBP/.test(f.message));
  assert.equal(rows[0].expectedTotal, null);
  assert.equal(rows[0].candidateVariance, 0);
  assert.equal(summary.potentialVariance, 0);
});

test("unsupported currency or weight unit throws; CSV export headers follow currency and unit", () => {
  assert.throws(() => runAudit({ invoices: [], currency: "JPY" }), /Unsupported currency/);
  assert.throws(() => runAudit({ invoices: [], weightUnit: "stone" }), /Unsupported weight unit/);
  const { rows } = runAudit({ invoices: gbpInvoices, shipments: gbpShipments, tariffs: gbpTariffs, currency: "GBP" });
  const head = downloadCsv(rows, { currency: "GBP", weightUnit: "lb" }).split("\r\n")[0];
  assert.match(head, /billed_weight_lb/); assert.match(head, /billed_total_gbp/); assert.match(head, /candidate_variance_gbp/);
  assert.match(downloadCsv(rows).split("\r\n")[0], /billed_total_eur/);
  assert.ok(Object.keys(CURRENCIES).includes("GBP") && Object.keys(CURRENCIES).includes("USD"));
  assert.ok(fieldNames("GBP", "kg").invoice.total.includes("total_charge_gbp"));
});
