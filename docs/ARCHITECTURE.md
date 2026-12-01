# Architecture

## Design principles
- Multi-tenant from the start.
- Country/currency and carrier behaviours are configuration, not business-logic constants.
- Deterministic billing calculations; AI is not used to decide money amounts.
- Every exception is explainable with a rule ID and source evidence.
- No implicit FX conversions.
- Carrier adapters isolate provider-specific parsing.

## Logical components
1. Web client: dashboard, import wizard, mapping UI, audit runs, exception review, settings.
2. API: authentication, tenant authorization, file upload orchestration, audit lifecycle, reports.
3. Import services: CSV/XLSX parser, locale-aware number/date parser, column mapping and validation.
4. Carrier adapter layer: generic CSV/XLSX adapter first; provider-specific adapters only after sample validation.
5. Reconciliation engine: deterministic rule execution against invoice, manifest and tariff snapshots.
6. Persistence: PostgreSQL relational records with organisation ownership and audit history.
7. Object storage: private file storage with short-lived access and retention policies.
8. Worker: process larger imports/audits asynchronously.
9. Observability: structured logs, metrics, health checks, error tracking.

## Suggested stack
- TypeScript.
- React frontend.
- Node.js API (Fastify or NestJS).
- PostgreSQL.
- Prisma or Drizzle migrations.
- Zod or equivalent validation.
- Private S3-compatible object storage.
- Railway staging deployment.

Actual implementation may choose a simpler monolith for MVP, provided boundaries remain clear.

## Multi-tenancy
Every business record must carry organisation_id. All queries must be scoped using authenticated membership, not caller-supplied organisation IDs alone. PostgreSQL row-level security is recommended as a defence-in-depth control. Background jobs must carry an explicit tenant context.

## Data flow
Upload -> virus/type/size checks -> private object store -> parser -> validated staging rows -> user mapping confirmation -> normalised records -> audit job -> rule evaluations -> exceptions -> human review -> export.

## Reconciliation calculation
For each shipment, calculate expected charge using the selected tariff version. Compare with billed net amount in the same currency. Keep VAT/tax separate. Never convert currencies implicitly. Preserve source values and calculation trace.

## Reliability
- Idempotent audit job submission.
- Retryable worker processing.
- Import row-level errors.
- Immutable snapshots of tariffs used for each audit.
- Versioned rule definitions.
- Health/readiness endpoints.

## Staging vs production
A staging deployment with demo mode is not production-ready. Production requires verified authentication, tenant-isolation tests, secret management, backups, monitoring, retention deletion, privacy notices, processor agreements, penetration/security review, and customer-data processing approval.
