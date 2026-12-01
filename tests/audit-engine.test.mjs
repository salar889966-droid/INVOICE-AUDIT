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
