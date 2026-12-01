# Import Specification

## Supported MVP formats
- CSV (UTF-8; handle UTF-8 BOM).
- XLSX (first selected worksheet initially; user must confirm sheet).
- No password-protected or macro-enabled workbooks.
- Initial max file size should be configured (suggested 20 MB staging default, subject to infrastructure limits).

## Invoice file logical fields
Required:
- consignment_reference
- invoice_reference or line_reference
- invoice_date
- billed_net_amount
- currency

Optional:
- service_code
- billed_weight
- weight_unit
- surcharge_code
- surcharge_amount
- tax_amount
- billed_gross_amount
- origin/destination country or zone
- tracking reference

## Shipment manifest logical fields
Required:
- consignment_reference
- ship_date

Optional:
- manifest_weight
- weight_unit
- service_code
- destination_country
- destination_zone
- parcel_count

## Tariff table logical fields
- service_code
- zone_code (optional)
- weight_min
- weight_max
- weight_unit
- base_charge
- incremental_charge (optional)
- surcharge_code (optional)
- surcharge_amount (optional)
- currency
- effective_from
- effective_to

## Column mapping
Parser must show headers, sample rows and user-approved mapping. Do not guess silently. Store mapping and locale settings per organisation/carrier template.

## Localisation
- Decimal separators may be comma or period.
- Thousands separators may be dot, comma, space or narrow no-break space.
- Date format must be selected or safely inferred with confirmation.
- Currency is required or explicitly selected at audit level.
- Do not treat a decimal comma as a field delimiter; users should upload semicolon CSV when appropriate.
- Preserve original raw value and source row number.

## Rejected rows
Show row number, field, error and correction guidance. Do not silently omit invalid rows. User may download a rejected-row report.

## Security
Validate extension, MIME and actual file signature. Reject formulas/macros and excessive row/column counts where feasible. Store files privately. Scan uploads before processing when production infrastructure supports malware scanning. Never log full invoice contents.
