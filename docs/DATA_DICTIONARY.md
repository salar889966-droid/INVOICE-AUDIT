# Data Dictionary

All IDs are opaque UUIDs. All timestamps are UTC instants; business dates retain the merchant's configured timezone. Money is stored as integer minor units plus ISO currency code (or a documented decimal representation with fixed precision). Currency is never inferred from country.

## Organisation and access
- organisations: id, legal_name, display_name, country_code, default_currency, locale, timezone, created_at.
- users: id, email, password_hash_or_identity_provider_id, status, created_at.
- memberships: id, organisation_id, user_id, role (owner/admin/analyst/viewer), created_at.

## Carrier configuration
- carriers: id, organisation_id, carrier_code, display_name, country_scope, enabled.
- carrier_adapters: id, adapter_key, version, supported_formats, configuration_schema.
- tariff_versions: id, organisation_id, carrier_id, currency, effective_from, effective_to, version, status.
- tariff_rules: id, tariff_version_id, service_code, zone_code, weight_min, weight_max, base_charge_minor, incremental_charge_minor, surcharge_code, surcharge_amount_minor, tax_treatment, rule_priority.

## Audit
- audits: id, organisation_id, carrier_id, currency, invoice_period_start, invoice_period_end, status, tariff_version_id, file references, created_by, created_at, completed_at.
- shipments: id, organisation_id, audit_id, consignment_reference, ship_date, destination_country, service_code, manifest_weight, weight_unit, dimensions, source_row_number.
- invoice_lines: id, organisation_id, audit_id, invoice_reference, consignment_reference, invoice_date, service_code, billed_weight, billed_net_minor, tax_minor, billed_gross_minor, currency, surcharge_code, source_row_number, raw_source_hash.
- audit_exceptions: id, organisation_id, audit_id, shipment_id, invoice_line_id, rule_code, severity, status, expected_minor, billed_minor, variance_minor, currency, evidence_json, created_at, reviewed_by, reviewed_at, review_note.
- audit_events: id, organisation_id, audit_id, actor_user_id, event_type, event_payload, created_at.

## Files and processing
- imports: id, organisation_id, audit_id, file_kind (invoice/manifest/tariff), object_key, original_filename, mime_type, size_bytes, sha256, status, parsed_rows, rejected_rows, uploaded_by, uploaded_at, deletion_at.
- import_mappings: id, organisation_id, import_id, field_map_json, locale, date_format, decimal_separator, thousands_separator.
- processing_jobs: id, organisation_id, audit_id, job_type, status, attempt, started_at, finished_at, error_code.

## Required integrity
- All foreign keys include or validate organisation ownership.
- Currency codes use ISO 4217.
- Country codes use ISO 3166-1 alpha-2.
- Store source row numbers and original file hashes for traceability.
- Do not persist unnecessary personal recipient data. Prefer consignment reference and aggregated destination zone.
