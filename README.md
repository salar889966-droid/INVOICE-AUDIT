# CarrierAudit by Operant Labs — staging MVP

**Status: early staging prototype.** This is a working demonstration of the invoice-reconciliation workflow, not a production financial-audit service.

## Staging preview

https://carrieraudit-staging-production.up.railway.app

The Railway service is configured for the EU/EEA/UK product scope. The current calculation and presentation model is **EUR only**; country and currency configuration lists are not a substitute for complete multi-currency accounting support.

## Current prototype capabilities

- Import three CSV files: carrier invoice, shipment manifest, and simplified tariff table.
- Parse comma- or semicolon-delimited CSV and common decimal-comma values.
- Match invoice shipment references to manifest rows.
- Flag duplicate references, unmatched shipments, cancelled shipments, weight differences, missing tariff rules, arithmetic differences, and simplified tariff variances.
- Review line-level flag explanations.
- Export audit results as CSV, with spreadsheet-formula injection protection.
- Health endpoint at `/healthz`; synthetic demo endpoint at `/api/demo`.

The browser interface processes selected CSV files locally in the browser. It does not submit those file selections to the server. The server-side JSON upload endpoint is disabled unless `DEMO_ACCESS_TOKEN` is explicitly configured.

## Run locally

Requires Node.js 20 or newer.

```bash
npm test
npm run check
npm start
```

Open http://localhost:3000.

## Input CSV formats

**Carrier invoice** — required fields: `invoice_number`, `shipment_id`, `service`, `billed_weight_kg`, `base_charge_eur`, `fuel_surcharge_eur`, `remote_surcharge_eur`, `other_surcharge_eur`, `total_charge_eur`. Optional: `invoice_date`.

**Shipment manifest** — required fields: `shipment_id`, `service`, `actual_weight_kg`; optional: `remote_area`, `cancelled`, `shipped_date`.

**Contract tariff** — required fields: `service`, `included_weight_kg`, `base_rate_eur`, `extra_kg_rate_eur`, `fuel_pct`, `remote_fee_eur`, `tolerance_eur`.

See the detailed import specification in [docs/IMPORT_SPECIFICATION.md](docs/IMPORT_SPECIFICATION.md).

## Important limitations

- CSV only; PDF, XLSX, EDI and carrier-native formats are not implemented in this prototype.
- EUR-only calculation model; other currency codes are not yet implemented in the audit engine.
- Simplified tariff formula only. No zone matrices, dimensional weight, minimum charges, contract amendments, fuel-index history, VAT rules, service-level credits or carrier-specific surcharge taxonomy.
- No customer login, organisation tenancy, persistent database, durable file storage or production access-control layer.
- The demo audit store is in-memory and resets on restart.
- No live carrier API integration or automatic dispute submission.
- A flagged result is a **potential discrepancy**, not proof of an overcharge or a guarantee of recovery.

Do not upload confidential customer invoices or personal data. Production launch requires authentication, tenant isolation, storage controls, retention/deletion workflows, GDPR processor documentation, security testing and legal review.

## Documentation

- [Product requirements](docs/PRD.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Data dictionary](docs/DATA_DICTIONARY.md)
- [Import specification](docs/IMPORT_SPECIFICATION.md)
- [Reconciliation rules](docs/RECONCILIATION_RULES.md)
- [Security and privacy](docs/SECURITY_PRIVACY.md)
- [EU/UK legal readiness](docs/EU_UK_READINESS.md)
- [QA and release plan](docs/QA_RELEASE.md)
- [Deployment and rollback](docs/DEPLOYMENT.md)
- [Market and sources](docs/SOURCES.md)

## Working name

CarrierAudit is a working product name. Trademark, company-name and domain clearance have not been completed.
