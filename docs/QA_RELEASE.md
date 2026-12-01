# QA and Release Plan

## Core test matrix
- CSV comma and semicolon delimiters.
- UTF-8 BOM and non-ASCII carrier/service labels.
- Decimal comma and decimal point.
- Thousands separator variants.
- Ambiguous dates requiring user confirmation.
- EUR/GBP/CHF/PLN/SEK/DKK/NOK/CZK/HUF/RON, with no implicit conversion.
- Weight conversion kg/g.
- Missing tariff data.
- Effective-dated tariffs.
- Duplicate invoice lines and legitimate split shipments.
- Unknown surcharge mapping.
- Negative credits/refunds.
- Zero-rated and tax-inclusive/exclusive amounts.
- Very large files and parser limits.
- Malformed and maliciously crafted XLSX.
- Spreadsheet formula injection in exports.
- Tenant isolation: cross-tenant read, write, export and object access must all fail.
- Role permissions: viewer cannot edit settings or review exceptions.
- Reprocessing/idempotency and concurrent audit submissions.

## Release gates
1. Unit tests pass for every rule and locale.
2. Integration tests pass on PostgreSQL.
3. Tenant isolation and object storage authorization tests pass.
4. Upload and export security tests pass.
5. Error monitoring and backup restore drill completed.
6. Manual review confirms calculation trace for each discrepancy.
7. No unresolved critical/high security finding.
8. Privacy and legal review completed.

## Staging
Only synthetic data. Clearly label demo results. Do not upload real customer invoices.

## Rollback
- Maintain versioned migrations and backward-compatible changes.
- Snapshot database before schema migrations.
- Deploy previous known-good image/build if health checks fail.
- Do not delete source uploads until configured retention expires.
- Keep audit calculation snapshots immutable.
