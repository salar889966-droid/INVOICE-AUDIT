# CarrierAudit by Operant Labs

Europe-wide standalone courier invoice auditing for e-commerce merchants.

> **Status: product specification / staging MVP preparation.** This repository does not yet represent a production-ready financial auditing service. No live carrier integrations, money-recovery guarantees, or compliance certifications are claimed.

## Product scope

Merchants upload:
1. A courier invoice (CSV or XLSX).
2. A shipment manifest (CSV or XLSX).
3. Optionally, a carrier contract/tariff table.

CarrierAudit reconciles the files using deterministic rules, flags **potential discrepancies**, allows human review, and exports an audit evidence report.

## Europe-wide design

The data model is country- and carrier-neutral. Initial country/currency configuration must support EU/EEA and UK operations. Currency is stored per organisation/audit/invoice and is never implicitly converted. Taxes/VAT remain separate from the net carrier charge. Localised decimal and date parsing is required.

Target currencies: EUR, GBP, CHF, PLN, SEK, DKK, NOK, CZK, HUF, RON.

## Initial audit rules

- Duplicate consignment or invoice references.
- Invoice consignments absent from the shipment manifest.
- Manifest shipments not present on the invoice.
- Billed weight above manifest weight by a configurable tolerance.
- Billed charge differs from a tariff-calculated expected charge by a configurable tolerance.
- Unknown surcharge code.
- Duplicate invoice line.

An exception is a **potential discrepancy**, not an automatically confirmed overcharge. A merchant must review the evidence.

## Carrier support

The first release supports generic CSV/XLSX imports and configurable carrier profiles/tariff tables. Native carrier APIs are not claimed until implemented and contractually/technically verified.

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

## Development status

The repository is being prepared for a safe staging deployment. Do not upload real customer invoices or personal data until authentication, tenant isolation, retention, access controls, and processor terms have been reviewed and tested.

## Branding

CarrierAudit is a working product name. Trademark, company-name and domain clearance have not been completed.
