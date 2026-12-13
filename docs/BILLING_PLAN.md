# Billing, email verification and QR invoice payments: Stage A plan

Status: Stage A (audit and plan). No billing code has been written. Nothing here has been sandbox tested.
Date: 12 December 2026. Scope source: the owner's implementation brief.

## 1. What exists today (from reading the code)

| Area | Current state |
|---|---|
| Runtime | Node 22, one file `server.mjs` plus `invoices.mjs`, `enquiries.mjs`, `backup.mjs`, `mvp/audit-engine.mjs`. **Zero npm dependencies.** `package.json` has no `dependencies`; the Dockerfile copies `package.json` and `package-lock.json` but never runs `npm install`. |
| Database | SQLite (`node:sqlite`) at `/data/carrieraudit.sqlite` on the Railway volume. Additive migrations run at start. WAL, foreign keys on. |
| Accounts | `users` (status `active` or `disabled`), `organisations`, `memberships` (owner, admin, member, viewer), `sessions` (hashed tokens, CSRF), scrypt password hashes, single-use `invitations`, `bootstrap_setups` for the platform owner. `is_platform_admin` marks the Operant Labs owner. |
| Registration | Public `POST /api/auth/register` stores a row in `registrations` as `pending`. The platform owner approves in the portal, which creates the organisation and an active owner user. **There is no email verification and no email sending anywhere.** |
| Invoices | `invoices` table, bank-transfer only. Statuses `issued`, `paid`, `void` (a CHECK constraint, so a new status needs a table rebuild). Public tokenised page `/invoice/<id>?t=<hmac>`. Company and bank details come from environment variables. Money is integer minor units. |
| Audit log | `audit_log` table and `logEvent()`. Used for sign-ins, invites, invoices, registrations. |
| Rate limiting | In-memory `rateLimit()` per IP and key. Resets on restart. Fine for one instance. |
| Encryption | AES-256-GCM for audit payloads, key from `DATA_ENCRYPTION_KEY` (or a key file beside the database). Reusable for provider credentials. |
| Roles | `requireRole(session, [...])` and `session.platformAdmin`. |
| Tests | 49 tests, all green. Integration tests start the real server on a free port with a temporary database. |
| Deploy | Railway auto-deploys `main`. CI runs `npm test && npm run check`. |

### Gaps against the brief

1. No email sending, no verification tokens, no resend flow.
2. No plans, subscriptions, renewals or cancellation.
3. Invoices are manual and bank transfer only. No PDF, no QR, no payment link.
4. No payment provider code, no webhook endpoint, no transaction records, no idempotency.
5. No billing admin dashboard. No client-side invoice list for customers (invoices are platform-owner only today).
6. Provider credentials storage does not exist.

## 2. Design

### 2.1 Principles
- Additive only. Existing audits, enquiries, invoices, portal and registration keep working. Bank-transfer invoices stay.
- Everything billing sits behind `BILLING_ENABLED` (default `false`). Production behaviour does not change until it is switched on deliberately.
- A subscription becomes active only from a verified provider webhook (section 2.7). Never from a QR scan, redirect or success page.
- No card data touches our server. Provider-hosted checkout only.

### 2.2 Database migrations (all additive)

Existing tables get one new column: `users.email_verified_at TEXT` (NULL means unverified). Users created before this change are backfilled as verified, because the platform owner approved them.

New tables:
- `email_verifications(id, user_id or registration_id, token_hash, purpose, created_at, expires_at, used_at)`. Tokens are 32 random bytes, stored hashed (SHA-256), single use, 24 hour expiry. Resend is rate limited and invalidates earlier tokens.
- `email_log(id, to_email, template, status, error, created_at)`. Every send attempt is recorded. A mail failure never breaks a request, and the user can ask for a new link. Tokens are never stored in plain text, so messages are sent inline rather than queued.
- `plans(id, code UNIQUE, name, description, amount_minor, currency, interval ('month','year'), trial_days, active, created_at, updated_at)`. No prices in code.
- `subscriptions(id, organisation_id, plan_id, status ('incomplete','trialing','active','past_due','cancel_requested','cancelled'), start_date, current_period_start, current_period_end, renewal_date, cancel_requested_at, cancelled_at, provider_config_id, provider_subscription_ref, created_at)`.
- `billing_invoices(id, invoice_id REFERENCES invoices, subscription_id, period_start, period_end, payment_status ('unpaid','pending','paid','failed','refunded','disputed'), pay_token_hash, created_at)`. This extends `invoices` without rebuilding it, so the existing `issued/paid/void` constraint is untouched. The existing `invoices.status` is set to `paid` only when a confirmed payment is recorded.
- `provider_configs(id, organisation_scope, provider, label, merchant_account_ref, website_ref, credentials_enc, webhook_secret_enc, currencies_json, payment_methods_json, mode ('sandbox','live'), active, created_at)`. Credentials encrypted with AES-GCM using a key separate from the audit data key (`BILLING_ENCRYPTION_KEY`). One config per approved website or entity.
- `payments(id, billing_invoice_id, provider_config_id, provider, provider_payment_ref, amount_minor, currency, status ('pending','succeeded','failed','refunded','disputed'), raw_event_id, created_at, updated_at)`.
- `webhook_events(id, provider_config_id, provider_event_id, type, received_at, signature_ok, processed_at, outcome, payload_hash)` with `UNIQUE(provider_config_id, provider_event_id)` for idempotency.

Every migration is `CREATE TABLE IF NOT EXISTS` or `ALTER TABLE ... ADD COLUMN`, so rolling back the code leaves the database valid.

### 2.3 Email and verification (Stage B)
- Registration sends a verification email. The existing "pending approval" step becomes configurable: `REGISTRATION_APPROVAL=required|off`. Default `required`, so behaviour is unchanged until the owner decides.
- Login is refused for unverified users with a clear message and a resend link. Subscription and billing routes check `email_verified_at`.
- Activation email sent once verification (and approval, if required) is complete.
- Transport: configurable SMTP (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`). No credentials in code or logs.

### 2.4 Plans and subscriptions (Stage C)
Admin screens to create, edit and retire plans. A purchase creates an `incomplete` subscription and an invoice for the first period. Renewal creates the next invoice shortly before `renewal_date`. Cancellation is a request (`cancel_requested`) that ends the subscription at period end.

### 2.5 PDF and QR (Stage D)
- Invoice number from the existing numbering, one per billing period.
- PDF contains company details, customer details, number, issue and due dates, plan, billing period, amount, currency, tax label and rate, and the payment status. The status line reads exactly the stored status, so an unpaid invoice can never print as paid.
- QR code encodes `APP_URL/pay/<invoiceId>?t=<token>`, an invoice-specific landing page that creates or reopens the provider session. It encodes no status. The token is an HMAC, as today for `/invoice/<id>`.
- Stored PDFs are generated on demand from the database, not saved, so they always reflect the current status.

### 2.6 Payment adapter (Stage E)
One interface per provider, no provider code outside adapters:

```
createCheckoutSession({ invoice, customer, returnUrl }) -> { url, providerRef }
verifyWebhook({ rawBody, headers, secret }) -> { ok, event }
normaliseEvent(event) -> { type: 'payment_succeeded'|'payment_failed'|'refund'|'dispute'|..., providerRef, amountMinor, currency, eventId }
fetchPayment(providerRef) -> { status, amountMinor, currency }   // confirm with the provider before activating
```

A `fake` adapter is built first so the whole flow is tested without a real provider. A real adapter is added only after sandbox access exists and its official docs have been read.

### 2.7 Activation rule (Stage F)
A subscription is activated only when all hold:
1. The raw body signature verifies against that config's webhook secret (constant-time compare, replay window where the provider supports it).
2. `webhook_events` insert succeeds (new event id for that config). A duplicate returns 200 and does nothing.
3. The event's provider reference maps to exactly one `payments` row, whose invoice and customer match.
4. The amount and currency equal the invoice total.
5. `fetchPayment` confirms the status as succeeded.

Then, in one database transaction: payment `succeeded`, invoice `paid`, subscription `active`, period dates set, audit log written, confirmation email queued. Failed, pending, refund and dispute events update status and notify but never activate. A refund or confirmed dispute moves the subscription to `past_due` or `cancelled` as configured.

### 2.8 Dashboards (Stage G)
- Admin: totals (invoices, paid, pending, failed), active and cancelled subscriptions, payment history per customer, provider, payment reference, renewal dates, PDF download, manual reconciliation (mark paid with reference, void) restricted to platform owner and always audit logged.
- Client: subscription, invoices and PDF download, payment link, payment status, renewal date, billing contact update, cancellation request, receipts.

### 2.9 Security checklist
No card or CVV data stored. Webhook signature verification on the raw body before parsing. Provider secrets encrypted and never logged (log redaction test). Secure invoice access by token and by organisation scope. Existing rate limiting extended to verify, resend, pay-link and webhook routes. CSRF on all session routes (webhooks are exempt and signature-protected). Role checks on every admin route. Audit log for every billing state change.

## 3. Provider eligibility (research notes, not yet confirmed from official documentation)

These notes come from web search results only. **Before Stage E the official documentation for the chosen provider must be read and the questions in the last column answered in writing.** Nothing below is a claim that any provider approves Operant Labs.

| Option | What search results say | Must confirm from official docs or support |
|---|---|---|
| Stripe (Billing, Payment Links, Checkout) | A UK limited company can have a non-UK-resident director, and verification looks at the company and the individuals, who may need to prove their real residential address (practitioner guides). Stripe does not support businesses registered in Pakistan (WorldFirst guide). Payment Links can be shown as a QR code by us. Stripe also offers a merchant-of-record product called Managed Payments for software subscriptions. | Is Operant Labs International Ltd eligible with a Pakistani-resident director? Is the company's business type (invoice audit software) allowed? Is a UK bank account in the company's name required? Managed Payments availability for the UK entity. Webhook signing and sandbox details. |
| Kelviq (merchant of record) | Merchant of record for SaaS and AI. Search results quote 3.5% plus 40 cents per transaction and say onboarding asks for business registration and KYC. Webhooks are described as optional alongside SDKs. | Can the existing ebook account cover a second product or website, or does each website need approval? Does it offer payment links or hosted checkout through an API we can call? Webhook signing scheme. Whether a QR landing page is acceptable. Eligibility with a Pakistani-resident director. This is the question the owner is emailing Kelviq about. |
| Bank transfer with a QR landing page (already live) | Works today with manual reconciliation. | Whose bank account details appear on invoices. This needs the accountant's input. |
| Others (Paddle, Lemon Squeezy, GoCardless, Wise) | Not researched in this stage. | Only if the first two decline. |

Two cautions:
- Some blog posts suggest using a VPN to get around a provider's country rules. We will not do that. It breaches provider terms and risks losing the account and held funds.
- "Do not use one merchant account for several websites" applies. The schema supports one provider config per website or entity.

## 4. Stages, branches and tests

| Stage | Branch | Delivers | Main new tests |
|---|---|---|---|
| A | `claude/billing-stage-a` | This document | none |
| B | `claude/billing-email` | Migration, verification tokens, resend, email log, SMTP sender, activation email, billing guard | token single use, expiry, resend invalidates old, unverified blocked, no secrets in logs |
| C | `claude/billing-plans` | Plans, subscriptions, renewal and cancel logic, admin plan screen | plan CRUD and roles, lifecycle transitions, no hardcoded prices |
| D | `claude/billing-pdf-qr` | PDF generation, per-invoice QR, download routes, invoice email | PDF contains required fields and the true status, QR decodes to the pay URL, token tamper rejected |
| E | `claude/billing-adapter` | Adapter interface, fake adapter, encrypted provider configs, pay landing page, first real adapter in sandbox only | adapter contract tests, credentials encrypted at rest, multi-config isolation |
| F | `claude/billing-webhooks` | Webhook endpoint, signature check, idempotency, transactions, activation, failures, refunds, disputes | bad signature rejected, duplicate event ignored, amount mismatch rejected, success page never activates |
| G | `claude/billing-dashboards` | Admin and client billing screens, reconciliation with audit log | role checks, tenant isolation |
| H | `claude/billing-hardening` | Security review, redaction test, runbook, load of the deploy checklist | full regression plus a rollback drill |

Each stage: separate branch, existing 49 tests must stay green, new tests added, pull request with the changed files and migrations listed. Production keeps `BILLING_ENABLED=false` until Stage H passes and a provider has been sandbox tested.

## 5. Decisions and blockers

1. **Email sending.** Which mailbox or service sends mail? Options: SMTP on an existing mailbox for `billing@operantlabs.io` (for example Google Workspace or Zoho, if one exists), or a transactional service such as Resend or Postmark. Credentials are entered by the owner in Railway variables, never given to Claude.
2. **New dependencies.** The brief needs SMTP, PDF and QR support. Free open-source packages (`nodemailer`, `pdfkit`, `qrcode`) are the quickest and safest, but this would be the first dependencies in the project and the Dockerfile would run `npm ci --omit=dev`. The alternative is hand-written PDF and QR code, which avoids dependencies but is more code to maintain and test. Recommendation: the three packages. **Needs approval.**
3. **Which provider first.** Depends on the Kelviq answer and on whether the company can open a Stripe account. Until then the work uses the fake adapter and the bank-transfer QR landing page.
4. **Tax.** Whether Operant Labs charges VAT, and the exact wording on invoices, needs the accountant. The system stores a tax label and rate per invoice and does not decide this.
5. **Registration approval.** Keep manual approval after email verification (safer while the product is a closed pilot) or turn it off.
6. **Bank details on invoices.** The legal entity receiving the money must be the one on the invoice. Confirm with the accountant before bank details are added to Railway variables.

## 6. Definition of done for "live payments"
All of: provider approved for this website and entity in writing; sandbox end-to-end test passed (pay, fail, refund, duplicate webhook, bad signature); production credentials entered by the owner in Railway; one real low-value payment reconciled; rollback tested. Until then the site says nothing about card payments.
