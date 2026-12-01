# Customer onboarding — controlled pilot

## Roles

| Role | Permissions |
|---|---|
| Owner | Full organisation access, invite admins/members/viewers, create/delete audits, view organisation audit log and manage the customer team |
| Admin | Manage invitations and audits; cannot grant another admin |
| Member | Upload, run, review, list and export audits; cannot delete audits or manage invitations |
| Viewer | Read and export organisation audits; cannot upload, change data or manage invitations |

The platform owner is the initial `ceo@elite-filing.com` bootstrap account in the Operant Labs organisation. Customers are provisioned separately and receive their own owner account.

## First platform-owner access

1. On first deploy with an empty database, the service creates its encryption key on the persistent `/data` volume if no explicit key is supplied.
2. Open the Railway service deployment/runtime logs and find the `platform_owner_setup_required` event.
3. Open the `setupUrl` in that event within 24 hours.
4. Set and confirm a password of at least 16 characters. The portal creates the platform owner and signs you in.
5. The setup link is single-use. Keep it private; anyone who holds it before use can create the initial platform-owner account.
6. If the link expires, restart/redeploy while no platform owner exists to issue a fresh link.

For unrestricted production, use an external secrets manager for the encryption key and a separately protected backup. The pilot's auto-generated key file is stored on the same volume as the database and is a convenience for initial deployment, not the final key-management architecture.

## Create a customer tenant

1. In the platform owner's workspace, open **Onboard a customer**.
2. Enter the customer's organisation name and first owner's business email.
3. Create the isolated workspace. The application returns a single-use invitation URL with a 72-hour expiry.
4. Copy the URL and send it to the named customer contact through normal business email. Do not post it in public channels or shared tickets.
5. The customer opens the link, confirms the organisation/email and sets a password of at least 12 characters.
6. Confirm the customer can sign in and sees an empty organisation workspace before requesting any source files.
7. The customer owner can invite colleagues and assign member/viewer roles. Grant admin access sparingly.

Invitations are manual in this pilot. No email API or automated email delivery is configured. A link is displayed once; save it securely before leaving the page. If lost, revoke the pending invitation and generate a new one.

## First audit

1. Provide the customer with the documented CSV templates and field definitions.
2. Ask them to remove recipient names, street addresses, phone numbers and other fields not needed for reconciliation.
3. Start with a small, non-sensitive sample invoice, manifest and tariff.
4. Verify service codes, EUR currency and decimal/thousands separators before running.
5. Review every flagged line against the signed carrier agreement, invoice date, surcharge schedules and shipment evidence.
6. Export the CSV evidence report. Keep acceptance/dispute workflow outside the application until it is implemented.

## Supported source columns

**Invoice:** `invoice_number`, `invoice_date`, `shipment_id`, `service`, `billed_weight_kg`, `base_charge_eur`, `fuel_surcharge_eur`, `remote_surcharge_eur`, `other_surcharge_eur`, `total_charge_eur`.

**Manifest:** `shipment_id`, `service`, `actual_weight_kg`, `remote_area`, `cancelled`.

**Tariff:** `service`, `included_weight_kg`, `base_rate_eur`, `extra_kg_rate_eur`, `fuel_pct`, `remote_fee_eur`, `tolerance_eur`.

## Retention and deletion

The default retention is 90 days. Source CSV strings and detailed reconciliation results are encrypted before being stored. Organisation owners/admins can delete audits individually. Expired audits are removed during application startup. This pilot does not yet provide whole-organisation self-service export/deletion or verified deletion from backups.

## Do not onboard until

- The persistent Railway volume is mounted and a restore test has passed.
- The generated/configured encryption key is retained safely and included in a verified backup recovery plan.
- The customer-facing privacy notice, contract and processor terms have received legal review.
- The customer accepts CSV-only, EUR-only calculation limits.
