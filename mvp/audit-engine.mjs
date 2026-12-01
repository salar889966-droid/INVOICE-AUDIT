export function parseCsv(text) {
  const source = String(text ?? "");
  const head = source.split(/\r?\n/, 1)[0] || "";
  const delimiter = (head.match(/;/g) || []).length > (head.match(/,/g) || []).length ? ";" : ",";
  const matrix = []; let row = [], cell = "", quoted = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === '"') { if (quoted && source[i + 1] === '"') { cell += '"'; i++; } else quoted = !quoted; }
    else if (c === delimiter && !quoted) { row.push(cell.trim()); cell = ""; }
    else if ((c === "\n" || c === "\r") && !quoted) { if (c === "\r" && source[i + 1] === "\n") i++; row.push(cell.trim()); if (row.some(v => v !== "")) matrix.push(row); row = []; cell = ""; }
    else cell += c;
  }
  row.push(cell.trim()); if (row.some(v => v !== "")) matrix.push(row);
  if (matrix.length < 2) return [];
  const headers = matrix[0].map(v => v.replace(/^\uFEFF/, "").trim());
  return matrix.slice(1).map(values => Object.fromEntries(headers.map((h, i) => [h, values[i] ?? ""])));
}
export function parseNumber(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  let s = String(value ?? "").trim().replace(/[€£$\s]/g, ""); if (!s) return 0;
  if (s.includes(",") && s.includes(".")) s = s.lastIndexOf(",") > s.lastIndexOf(".") ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  else if (s.includes(",")) s = s.replace(",", ".");
  const n = Number(s); return Number.isFinite(n) ? n : 0;
}
const round = n => Math.round((n + Number.EPSILON) * 100) / 100;
const truth = v => ["1","true","yes","y","si","sì"].includes(String(v ?? "").trim().toLowerCase());
export function runAudit({ invoices = [], shipments = [], tariffs = [] }) {
  const shipmentMap = new Map(shipments.filter(s => String(s.shipment_id ?? "").trim()).map(s => [String(s.shipment_id).trim(), s]));
  const tariffMap = new Map(tariffs.filter(t => String(t.service ?? "").trim()).map(t => [String(t.service).trim().toUpperCase(), t]));
  const counts = new Map();
  for (const x of invoices) { const key = String(x.invoice_number ?? "") + "::" + String(x.shipment_id ?? ""); counts.set(key, (counts.get(key) || 0) + 1); }
  const rows = invoices.map((x, i) => {
    const invoiceNumber = String(x.invoice_number ?? "").trim() || "—", shipmentId = String(x.shipment_id ?? "").trim(), service = String(x.service ?? "").trim().toUpperCase();
    const billedWeight = parseNumber(x.billed_weight_kg), billedTotal = parseNumber(x.total_charge_eur);
    const base = parseNumber(x.base_charge_eur), fuel = parseNumber(x.fuel_surcharge_eur), remote = parseNumber(x.remote_surcharge_eur), other = parseNumber(x.other_surcharge_eur);
    const flags = [], flag = (code, severity, message, amount = 0) => flags.push({ code, severity, message, amount: round(amount) });
    if (Math.abs(round(base + fuel + remote + other) - billedTotal) > .02) flag("invoice_math", "high", "Invoice components do not equal the stated line total.");
    if (shipmentId && counts.get(invoiceNumber + "::" + shipmentId) > 1) flag("duplicate_line", "high", "Shipment reference appears more than once on this invoice.");
    if (!shipmentId) flag("missing_reference", "high", "Invoice line has no shipment reference.");
    const shipment = shipmentMap.get(shipmentId);
    if (!shipment && shipmentId) flag("unmatched_shipment", "high", "Shipment reference was not found in the uploaded manifest.");
    let expectedTotal = null, variance = null, candidateVariance = 0, actualWeight = null;
    if (shipment) {
      actualWeight = parseNumber(shipment.actual_weight_kg);
      if (truth(shipment.cancelled)) flag("cancelled_shipment", "high", "The manifest marks this shipment as cancelled, but it has been billed.");
      if (billedWeight > 0 && billedWeight - actualWeight > Math.max(.25, actualWeight * .10)) flag("weight_mismatch", "medium", "Billed weight materially exceeds manifest weight.");
      const tariff = tariffMap.get(String(shipment.service ?? service).trim().toUpperCase()) || tariffMap.get(service);
      if (!tariff) flag("missing_tariff", "medium", "No tariff rule was uploaded for this service.");
      else {
        const included = parseNumber(tariff.included_weight_kg), baseRate = parseNumber(tariff.base_rate_eur), extraRate = parseNumber(tariff.extra_kg_rate_eur);
        const fuelPct = parseNumber(tariff.fuel_pct), remoteFee = truth(shipment.remote_area) ? parseNumber(tariff.remote_fee_eur) : 0;
        const weightBase = baseRate + Math.max(0, actualWeight - included) * extraRate;
        expectedTotal = round(weightBase + weightBase * fuelPct / 100 + remoteFee);
        variance = round(billedTotal - expectedTotal);
        const tolerance = Math.max(.02, parseNumber(tariff.tolerance_eur) || .20);
        if (variance > tolerance) flag("rate_variance", "high", "Billed amount exceeds the simplified tariff estimate; validate contract scope and surcharges.", variance);
        else if (variance < -tolerance) flag("below_expected", "low", "Billed amount is below the simplified tariff estimate; check for credits or discounts.");
      }
    }
    if (other > 0) flag("other_surcharge", "medium", "An additional surcharge is not modelled in the simplified tariff.", other);
    const unsafe = flags.some(f => ["duplicate_line","cancelled_shipment","unmatched_shipment","missing_reference","invoice_math"].includes(f.code));
    if (!unsafe && variance > 0) candidateVariance = variance;
    return { id: invoiceNumber + "-" + (shipmentId || i) + "-" + i, invoiceNumber, invoiceDate: String(x.invoice_date ?? ""), shipmentId, service, billedWeight, actualWeight, billedTotal: round(billedTotal), expectedTotal, variance, candidateVariance: round(candidateVariance), flags, status: flags.length ? "review" : "matched" };
  });
  const flagged = rows.filter(r => r.flags.length);
  return { rows, summary: { invoiceLines: rows.length, flaggedLines: flagged.length, cleanLines: rows.length - flagged.length, highSeverityLines: flagged.filter(r => r.flags.some(f => f.severity === "high")).length, totalBilled: round(rows.reduce((s,r) => s + r.billedTotal, 0)), potentialVariance: round(rows.reduce((s,r) => s + r.candidateVariance, 0)), unmatchedShipments: rows.filter(r => r.flags.some(f => f.code === "unmatched_shipment")).length } };
}
export function downloadCsv(rows) {
  const headers = ["invoice_number","invoice_date","shipment_id","service","billed_weight_kg","billed_total_eur","expected_total_eur","variance_eur","candidate_variance_eur","flag_codes","flag_messages"];
  const q = v => { let s = String(v ?? ""); if (/^[\\s\\u0000-\\u001f]*[=+\\-@]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
  return [headers.map(q).join(","), ...rows.map(r => [r.invoiceNumber,r.invoiceDate,r.shipmentId,r.service,r.billedWeight,r.billedTotal.toFixed(2),r.expectedTotal == null ? "" : r.expectedTotal.toFixed(2),r.variance == null ? "" : r.variance.toFixed(2),r.candidateVariance.toFixed(2),r.flags.map(f => f.code).join("|"),r.flags.map(f => f.message).join(" | ")].map(q).join(","))].join("\r\n");
}
