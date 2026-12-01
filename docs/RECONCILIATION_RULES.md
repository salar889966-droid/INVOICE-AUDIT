# Reconciliation Rules

Every rule produces a potential discrepancy, not a final legal or accounting determination.

## R001 Duplicate consignment/invoice line
Detect repeated invoice-line identifiers or duplicate consignment references within the same invoice where the carrier's line semantics indicate duplication. Avoid flagging legitimate multi-piece or multi-service consignments without configuration.

## R002 Invoice consignment absent from manifest
Invoice references with no matching consignment in the selected manifest. May indicate missing manifest data or an invoice for another period; require review.

## R003 Manifest shipment absent from invoice
Manifest consignments with no corresponding invoice line. May indicate later billing, prepaid shipments or invoice period mismatch; require review.

## R004 Billed weight exceeds manifest weight
Compare normalised units (kg/g) using configurable tolerance and carrier-specific rounding rules. Flag only when billed weight exceeds manifest weight plus tolerance. Never assume manifest weight is authoritative without confirmation.

## R005 Charge differs from tariff calculation
Calculate expected charge from versioned tariff rules, service, zone, chargeable weight and configured surcharges. Compare billed net charge in same currency. If tariff inputs are incomplete, mark as not evaluated, not zero.

## R006 Unknown surcharge
Surcharge code on invoice has no mapping in the selected tariff version. Flag as unrecognised; do not assume invalid.

## R007 Duplicate invoice line
Detect duplicate line fingerprints using invoice reference, consignment, service, amount and date. Distinguish possible duplicates from legitimate split charges.

## Charge calculation
- Store base carrier charge and surcharge components separately.
- VAT/tax is separate from net freight charge.
- Apply carrier-specific rounding only when documented in tariff configuration.
- Currency codes must match. If mismatch, stop comparison and report currency mismatch.
- Do not use AI to calculate expected charges.
- Every calculation must retain input values, tariff version, rule version and formula trace.

## Exception lifecycle
open -> accepted / rejected / resolved. Review action, reviewer and timestamp must be recorded.
