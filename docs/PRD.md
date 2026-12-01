# Product Requirements Document

## Product
CarrierAudit by Operant Labs — a standalone courier invoice audit SaaS for e-commerce merchants operating across the EU/EEA and UK.

## Problem
Merchants receive carrier invoices that may contain duplicate lines, unexpected surcharges, mismatched weights, incorrect contracted rates, or consignments that do not reconcile to shipment manifests. Reviewing large files manually is time-consuming and inconsistent.

## Target customer
Small and medium-sized online retailers and fulfilment operators with recurring courier invoices, multiple carrier relationships, and sufficient parcel volume for periodic invoice reconciliation. A target volume such as 300–2,500 shipments/month is a hypothesis to validate, not a market fact.

## Core value proposition
Upload invoice + shipment export + optional carrier tariff. Reconcile using transparent deterministic rules. Review potential discrepancies and export the evidence.

## MVP user journeys
1. Create an organisation and select its country, default currency, locale and timezone.
2. Create an audit and select carrier profile and invoice period.
3. Upload invoice and shipment files.
4. Map columns and preview parsed records.
5. Provide tariff rules or select a saved tariff version.
6. Run audit.
7. Review exceptions with supporting evidence and mark each as open, accepted, rejected or resolved.
8. Export audit summary and exception detail.

## In-scope
- CSV/XLSX ingestion with column mapping.
- Configurable carrier profiles and tariff tables.
- Currency-specific calculations without implicit FX conversion.
- Configurable tolerances.
- Deterministic discrepancy detection.
- Human review and audit trail.
- CSV/PDF report export (PDF can follow after CSV MVP).
- Synthetic demo data.
- Organisation-scoped data model.

## Out of scope
- Native live carrier API integrations until individually validated.
- Automatic payment or invoice dispute submission.
- Autonomous confirmation of overcharges.
- Freight procurement or shipping-label purchase.
- Accounting/ERP integrations in first release.
- Automatic FX conversion.
- Legal/tax advice or financial guarantees.
- Public self-service payments before commercial validation.

## Product success criteria
- A merchant can complete an audit using documented templates.
- Every exception shows the source rows and applicable rule.
- Core calculations are deterministic and covered by tests.
- No tenant can access another tenant's data.
- All exported files neutralise spreadsheet formula injection.
- Import failures are actionable and do not silently drop rows.

## Commercial hypotheses to test
- Merchants will pay €49–€99/month for recurring audits if verifiable discrepancies or time savings justify the fee.
- A standalone tool is attractive to merchants who do not want to replace their shipping platform.
- Generic file import can serve an initial set of carriers before native integrations.

These are hypotheses. Validate with paid pilots before scaling.
