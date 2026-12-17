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

## Origin validation (APP_URL and ALLOWED_ORIGINS)

State-changing browser requests (sign in, register, enquiry form, everything behind a session) are accepted only when the browser's `Origin` header matches an allowed origin.

- `APP_URL` is the public address, for example `https://audit.operantlabs.io`. It is reduced to scheme, host and port before comparing, so a trailing slash, a path, capital letters, surrounding spaces or quotes no longer matter. The value must start with `https://` (or `http://` for local development).
- `ALLOWED_ORIGINS` is optional: a comma-separated list of extra origins, for example `https://www.audit.operantlabs.io`. Plain `http://` entries are ignored except for localhost. Never add `*`; it is not understood and is ignored.
- If a request is rejected the server logs one JSON line with `event: "origin_rejected"`, the `receivedOrigin` and the `allowedOrigins`. At start-up it logs `event: "origin_policy"` with the values it is using. Check these lines in the Railway deploy logs when the form says "Origin validation failed".
- A request with no `Origin` header is accepted on public routes that carry no session (the enquiry form, sign in, register), which are rate limited. Session routes still need a CSRF token, and `/api/bootstrap/complete` requires an `Origin` header.

## Checking which build is live

Open `https://audit.operantlabs.io/api/version` in a browser. It returns the running commit (from Railway's `RAILWAY_GIT_COMMIT_SHA`), the start time, and how `APP_URL` and `ALLOWED_ORIGINS` were read (`appUrlValid`, `appOrigin`, `allowedOrigins`). A 404 means the running build is older than this endpoint. Compare `commitShort` with the latest commit on `main`.
