# CarrierAudit by Operant Labs — controlled customer pilot

**Release track: invite-only pilot.** The application includes an authenticated customer workspace, isolated organisations, persistent audits and encrypted source/result payloads. This is not an unrestricted production approval, security certification or GDPR certification.

## Live application

- Public synthetic demo: https://carrieraudit-staging-production.up.railway.app/
- Customer portal: https://carrieraudit-staging-production.up.railway.app/portal
- Health: `/healthz`
- Readiness: `/readyz`

## First platform-owner setup

On first boot, when the configured platform-owner email does not yet exist, the service writes a single-use setup URL to the Railway runtime logs. The URL expires after 24 hours. Open it, set a password of at least 16 characters, and the portal creates the initial platform-owner account. The setup token is stored only as a hash and cannot be reused. Restrict access to deployment logs because the URL is a temporary bearer credential.

For this closed pilot only, when `DATA_ENCRYPTION_KEY` is not configured, the application generates a 32-byte key once at `/data/.carrier-audit-encryption-key` on the persistent Railway volume and reuses it on restart. Do not remove or replace that file while encrypted records exist. The database and key file must be included in the same controlled backup set. This is a bootstrap fallback, not equivalent to an external secrets manager: before unrestricted production, move the key to a dedicated secret manager and retain a separately protected recovery copy.

## Customer onboarding

The platform owner signs in to `/portal`. Under **Onboard a customer**, enter the customer organisation name and first owner's business email. CarrierAudit creates a separate organisation and returns a single-use owner invitation link that expires after 72 hours. Send it to the intended customer contact through normal business email.

Customer owners can invite administrators, members and viewers. Invitations are manual in this pilot; no transactional-email service is connected. Do not post invitation URLs in public channels.

See [Customer onboarding](docs/CUSTOMER_ONBOARDING.md) and [Operations runbook](docs/OPERATIONS_RUNBOOK.md).

## Implemented controls and workflows

- Password hashing with Node.js scrypt.
- Opaque 256-bit session tokens stored as hashes; HttpOnly, SameSite=Strict cookies and expiry.
- CSRF token and same-origin checks for state-changing routes.
- Server-side organisation scoping on audit list, detail, export and delete operations.
- Roles: owner, admin, member and viewer; API permissions are enforced server-side.
- Single-use, time-limited invitations for customer owners and team members.
- Password change revokes other active sessions.
- SQLite persistence on a Railway volume, with one replica for this pilot.
- AES-256-GCM encryption of source CSVs and detailed audit results before database persistence.
- 90-day default audit retention, organisation audit events, formula-safe CSV exports.
- CSV-only deterministic invoice/manifest/tariff reconciliation.

## Calculation and import limits

- CSV only; PDF, XLSX, EDI and native carrier integrations are not implemented.
- EUR-only calculations; other currencies are not silently converted.
- Simplified tariff formula only. Zones, dimensional weight, minimum charges, contract amendments, fuel-index histories, VAT and carrier-specific surcharge rules need further work.
- A flag is a **potential discrepancy**, not proof of an overcharge or a guarantee of recovery.
- No automatic carrier dispute submission, billing/subscriptions, MFA, SSO, email verification or self-service password recovery.

## Local development

Requires Node.js 22.13 or newer. Materialise the packed source before running locally:

```bash
node -e "const fs=require('node:fs');const z=require('node:zlib');for(const [src,dst] of [['server.mjs.gz','server.mjs'],['mvp/portal.html.gz','mvp/portal.html'],['mvp/audit-engine.mjs.gz','mvp/audit-engine.mjs'],['tests/platform.integration.test.mjs.gz','tests/platform.integration.test.mjs']]){fs.writeFileSync(dst,z.gunzipSync(fs.readFileSync(src)))}"
npm install
node scripts/materialise-pilot-first-run.mjs
node scripts/apply-pilot-bootstrap.mjs
npm test
npm run check
npm start
```

## Railway requirements

- Dockerfile deployment, Node.js 22, port 3000.
- A persistent volume mounted at `/data` and a single application replica while SQLite is in use.
- `APP_URL`: exact HTTPS origin, without a trailing slash.
- `BOOTSTRAP_ADMIN_EMAIL` and `BOOTSTRAP_ORG_NAME`; no PowerShell-generated password is required for first owner setup.
- A controlled key/database backup and tested restore procedure before live customer data is accepted.

## Security and legal boundaries

See [Security boundaries](docs/SECURITY_BOUNDARIES.md), [EU/UK readiness](docs/EU_UK_READINESS.md), [Deployment](docs/DEPLOYMENT.md), and [QA/release](docs/QA_RELEASE.md). Before processing live recipient personal data, complete legal review and the applicable processor terms, publish a privacy notice and retention policy, verify backups/restores, conduct an independent security review, add MFA/email verification/password recovery, and move encryption-key custody to an external secret manager. Keep the service invite-only until those steps are complete.
