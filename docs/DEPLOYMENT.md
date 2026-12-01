# Deployment and Rollback

## Railway
- Use separate staging and production environments.
- Provision PostgreSQL only when the application schema and migration strategy are ready.
- Configure secrets through Railway variables, never commit .env files.
- Configure health endpoint (e.g. /healthz) and readiness endpoint.
- Set persistent private object storage for uploaded files; local filesystem is not durable across deploys.
- Use a worker process for long-running audits.
- Set file size and request timeouts.
- Configure logs without invoice contents or personal data.
- Verify backups and restore procedure before production.

## Required environment variables
See .env.example. Never commit actual secrets.

## Deployment verification
- Build succeeds.
- Database migration succeeds.
- Health and readiness endpoints return healthy.
- Demo workspace loads.
- Upload template imports correctly.
- Audit rules execute.
- CSV export downloads safely.
- Tenant boundary tests pass.
- No real customer data present.

## Rollback
1. Stop new audit submissions if a data migration is involved.
2. Redeploy previous successful build.
3. Restore database snapshot only if migration corrupted data and after impact review.
4. Verify health and audit history.
5. Document incident and reconcile any partially processed jobs.

A successful staging deployment is not production approval.
