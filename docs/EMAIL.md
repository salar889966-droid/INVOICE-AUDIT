# Email verification and outgoing mail

## Flow
1. A visitor registers (Client portal, Register). The registration is stored as `pending`. No account exists yet.
2. If email is configured, a single-use confirmation link is emailed. It is valid for 24 hours (`EMAIL_VERIFY_TTL_HOURS`). Only a SHA-256 hash of the token is stored.
3. Opening the link shows a page with a "Confirm my email" button (so mail scanners that pre-open links do not use up the token). The button confirms the address.
4. The platform owner sees the registration in the portal ("Waiting for approval") with the email marked confirmed. Approve stays disabled until the email is confirmed. Manual approval remains required.
5. Approval creates the organisation and an active owner user, with `email_verified_at` set, and emails an activation message.
6. "Send it again" on the register form issues a new link and revokes older ones (one request per minute per address, five per hour per IP).

If email is **not** configured, the previous behaviour applies: registrations wait for manual approval and no email is sent.

## Billing features guard
Routes under `/api/billing/` return 403 with `code: "email_not_verified"` for any user whose `email_verified_at` is empty. Existing accounts were backfilled as verified when the column was added.

## Railway variables
| Variable | Purpose |
|---|---|
| `SMTP_HOST` | Setting this turns email on. |
| `SMTP_PORT` | Default 587. |
| `SMTP_SECURE` | `true` for port 465, otherwise leave unset. |
| `SMTP_USER`, `SMTP_PASS` | Mailbox login. Enter these in Railway yourself. They are never logged or stored in the database. |
| `MAIL_FROM` | Defaults to `Operant Labs <billing@operantlabs.io>`. |
| `EMAIL_VERIFY_TTL_HOURS` | Default 24. |
| `VERIFY_RESEND_COOLDOWN_SECONDS` | Default 60. |

Make sure the SMTP account is allowed to send as the `MAIL_FROM` address, and that SPF and DKIM are set for `operantlabs.io` so messages are not filtered as spam.

## Records
`email_log` records the recipient, template, `sent` or `failed` and a short error code. It never holds message bodies or tokens.
