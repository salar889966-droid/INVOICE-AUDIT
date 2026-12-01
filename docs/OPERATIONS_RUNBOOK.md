# Operations runbook

## Service architecture

- One Node.js 22 service, one replica, Amsterdam region.
- Node.js built-in `node:sqlite` database stored at `/data/carrieraudit.sqlite` on a Railway persistent volume.
- WAL mode and `synchronous=FULL`; foreign keys enforced.
- Application-level AES-256-GCM encryption for source CSV and detailed audit payloads.
- Health endpoint `/healthz`; readiness endpoint `/readyz` verifies SQLite and encryption configuration.

## Runtime variables

| Variable | Requirement |
|---|---|
| `NODE_ENV` | `production` |
| `PORT` | `3000` |
| `APP_URL` | Exact HTTPS origin, no trailing slash |
| `DB_PATH` | `/data/carrieraudit.sqlite` |
| `DATA_ENCRYPTION_KEY` | Optional pilot override; otherwise a 32-byte key is created once on the persistent volume at `/data/.carrier-audit-encryption-key` |
| `BOOTSTRAP_ADMIN_EMAIL` | Initial owner email; if no password is configured, one-time setup URL is written to runtime logs |
| `BOOTSTRAP_ADMIN_PASSWORD` | Optional direct provisioning password of at least 16 characters |
| `BOOTSTRAP_ORG_NAME` | Initial platform organisation |
| `MAX_UPLOAD_MB` | Default 20 MB request limit |
| `AUDIT_RETENTION_DAYS` | Default 90; allowed 7–365 |
| `SESSION_TTL_HOURS` | Default 12; allowed 1–24 |
| `INVITE_TTL_HOURS` | Default 72; allowed 1–168 |

## First owner setup

1. Verify `APP_URL`, `BOOTSTRAP_ADMIN_EMAIL` and `BOOTSTRAP_ORG_NAME`.
2. Deploy. On a fresh database, open Railway's service deployment/runtime logs and find the `platform_owner_setup_required` event.
3. Open its `setupUrl` within 24 hours and create a password (minimum 16 characters). The token is single-use.
4. The portal creates the platform owner and signs the owner in automatically. The account is `ceo@elite-filing.com` by default in this project.
5. Protect access to Railway logs: the URL is a temporary bearer credential. Never paste it in public tickets or source control.

If the link expires before use, restart/redeploy the service. With no owner account, the app issues a fresh 24-hour setup link. Once the owner has been created, further restarts do not create another setup link.

## Deployment checks

1. Verify the Dockerfile builder and `/data` volume attachment.
2. Confirm one replica only. SQLite on one volume must not be run from multiple replicas.
3. Confirm required non-secret variables exist; never print encryption key material.
4. Deploy and wait for terminal `SUCCESS`.
5. Confirm `/readyz` returns `ready: true` and Railway reports one running replica.
6. Perform an owner login, create a test tenant invite, accept it, create a synthetic audit, export CSV, verify tenant isolation, and delete the test audit/tenant.
7. Remove the temporary test tenant and revoke pending invitations.

## Backup and restore

The database and encryption key form a coupled recovery set. In the pilot fallback, the generated key file is stored beside the SQLite database on the same persistent volume. Back up both files consistently; a database backup without the matching key cannot decrypt audit payloads. Since both currently share one volume trust boundary, this is not equivalent to independent secret storage.

Before live customer data is accepted:
- Move the encryption key to an external secrets manager and retain a separately protected recovery copy.
- Configure scheduled persistent-volume backups or a tested consistent SQLite backup job.
- Retain backups according to the published data-retention terms.
- Test restore into an isolated environment, including WAL recovery and encrypted payload decryption.
- Record RPO/RTO targets and the responsible operator.

Do not copy a live SQLite main database file alone while WAL writes are in progress. Use SQLite's online backup API or a coordinated snapshot/stop procedure.

## Key rotation

No in-place key-rotation command is shipped. Do not replace `DATA_ENCRYPTION_KEY` or the persistent key file on a live dataset: existing encrypted payloads would become unreadable. Rotation requires a maintenance window, verified backup, a migration that decrypts/re-encrypts all payloads with a new key, and a restore test.

## Incident response

- If cross-tenant exposure is suspected, disable public access/deploy or rotate sessions immediately, preserve logs, identify affected organisation IDs, and notify the responsible privacy/security lead.
- Never include invoice contents, full recipient addresses or access tokens in logs or tickets.
- If the encryption key is exposed, treat all stored encrypted payloads as compromised; preserve evidence and follow the incident plan.
- If the service fails readiness, inspect deployment diagnosis, confirm the volume is attached and writable, and confirm the key file or configured key exists. Do not bypass health checks.

## Current limitations

SQLite pilot architecture is single-region/single-replica. There is no job queue, no automated email delivery, no MFA, no SSO, no subscription billing, no full self-service privacy-request workflow and no independent penetration-test report. Escalate before accepting a customer/workload that requires any of these capabilities.
