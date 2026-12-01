# Operations runbook

## Service architecture

- One Node.js 22 service, one replica, Amsterdam region.
- Node.js built-in `node:sqlite` database stored at `/data/carrieraudit.sqlite` on a Railway persistent volume.
- WAL mode and `synchronous=FULL`; foreign keys enforced.
- Application-level AES-256-GCM encryption for source CSV and detailed audit payloads.
- Health endpoint `/healthz`; readiness endpoint `/readyz` verifies SQLite and encryption configuration.

## Required variables

| Variable | Requirement |
|---|---|
| `NODE_ENV` | `production` |
| `PORT` | `3000` |
| `APP_URL` | Exact HTTPS origin, no trailing slash |
| `DB_PATH` | `/data/carrieraudit.sqlite` |
| `DATA_ENCRYPTION_KEY` | 32-byte key, 64 hex characters |
| `BOOTSTRAP_ADMIN_EMAIL` | Initial owner email; remove after account creation |
| `BOOTSTRAP_ADMIN_PASSWORD` | Unique 16+ character bootstrap password; remove after owner password change |
| `BOOTSTRAP_ORG_NAME` | Initial platform organisation |
| `MAX_UPLOAD_MB` | Default 20 MB request limit |
| `AUDIT_RETENTION_DAYS` | Default 90; allowed 7–365 |
| `SESSION_TTL_HOURS` | Default 12; allowed 1–24 |
| `INVITE_TTL_HOURS` | Default 72; allowed 1–168 |

## Deployment checks

1. Verify the Dockerfile builder and `/data` volume attachment.
2. Confirm one replica only. SQLite on one volume must not be run from multiple replicas.
3. Confirm all required variables exist; never print secret values.
4. Deploy and wait for terminal `SUCCESS`.
5. Confirm `/readyz` returns `ready: true` and Railway reports one running replica.
6. Perform an owner login, create a test tenant invite, accept it, create a synthetic audit, export CSV, verify tenant isolation, and delete the test audit/tenant.
7. Remove the temporary test tenant and revoke pending invitations.

## Backup and restore

The database and encryption key form a coupled recovery set. A SQLite snapshot without the matching `DATA_ENCRYPTION_KEY` cannot decrypt audit payloads. The key must be escrowed separately in an approved secrets manager.

Before live customer data is accepted:
- Configure scheduled persistent-volume backups or a tested consistent SQLite backup job.
- Retain backups according to the published data-retention terms.
- Test restore into an isolated environment, including WAL recovery and encrypted payload decryption.
- Record RPO/RTO targets and the responsible operator.

Do not copy a live SQLite main database file alone while WAL writes are in progress. Use SQLite's online backup API or a coordinated snapshot/stop procedure.

## Key rotation

No in-place key-rotation command is shipped. Do not replace `DATA_ENCRYPTION_KEY` on a live dataset: all existing encrypted payloads would become unreadable. Rotation requires a maintenance window, verified backup, a migration that decrypts/re-encrypts all payloads with a new key, and a restore test.

## Incident response

- If cross-tenant exposure is suspected, disable public access/deploy or rotate sessions immediately, preserve logs, identify affected organisation IDs, and notify the responsible privacy/security lead.
- Never include invoice contents, full recipient addresses or access tokens in logs or tickets.
- If the encryption key is exposed, treat all stored encrypted payloads as compromised; preserve evidence and follow the incident plan.
- If the service fails readiness, do not bypass the health check. Inspect deployment diagnosis and logs, confirm the volume is attached and writable, and confirm the encryption key is set.

## Current limitations

SQLite pilot architecture is single-region/single-replica. There is no job queue, no automated email delivery, no MFA, no SSO, no subscription billing, no full self-service privacy-request workflow and no independent penetration-test report. Escalate before accepting a customer/workload that requires any of these capabilities.
