# Security boundaries and pilot threat model

## Implemented controls

- Organisation IDs are applied to audit list, detail, export and delete queries on the server.
- New customer organisations are created separately and receive their own owner invitation.
- Passwords are stored as per-user salted scrypt hashes; plaintext passwords are not stored.
- Opaque 256-bit session tokens are hashed before database storage. Cookies are HttpOnly, SameSite=Strict and Secure in production; sessions expire and are revocable.
- State-changing authenticated routes require a CSRF header matching a same-site CSRF cookie and the server-side session hash. Origin is checked against `APP_URL` when supplied.
- Role checks are enforced in the API, not just the interface.
- Invitation tokens are random, stored as hashes, single-use and time-limited.
- Audit source files and result detail are encrypted using AES-256-GCM before database storage.
- CSV export neutralises spreadsheet formula prefixes.
- Upload size/row limits and basic per-IP rate limits are applied.
- Security headers, same-origin policy and restrictive content security policy are sent.
- Errors returned to clients do not expose stack traces or SQLite errors.

## Data classification

Source invoice and manifest exports may contain personal data such as names, addresses, phone numbers, email addresses and shipment references, plus commercially sensitive carrier rates. The product should avoid collecting recipient identity data: customers should remove columns not necessary for reconciliation before upload.

Database-level metadata such as organisation name, member email, invoice label, dates, counts and totals is not currently field-encrypted. Detailed source CSV and audit result payloads are application-encrypted. Storage-volume encryption is an additional platform-layer control and should be verified separately.

## Trust boundaries

- Browser: untrusted client; all permission checks happen server-side.
- HTTP input: untrusted CSV and JSON; parsing is deterministic and does not execute formulas/macros.
- Session cookie: opaque identifier only; the raw session token is never stored in SQLite.
- Invitation URL: bearer credential; anyone holding the unexpired link can accept it. Send only to the intended email recipient and revoke if exposed.
- Railway runtime logs: the initial-owner setup URL is a temporary bearer credential; restrict log access and never place the URL in GitHub, tickets or chat.
- Pilot encryption-key fallback: the 32-byte key is created in a 0600 file on the same persistent volume as SQLite. This prevents accidental loss across restarts but does not separate the key from the database's volume trust boundary.
- Persistent volume: stores SQLite DB, WAL and pilot key file; restricted to the application service/runtime identity.

## Not yet implemented / not yet evidenced

- MFA/passkeys, SSO, device/session management UI and automated password recovery.
- Independent penetration test, vulnerability scan, dependency SBOM/signing or external security certification.
- Malware scanning for uploaded binary documents (only CSV text imports are enabled).
- Dedicated managed relational database, multi-replica coordination, background job queue and disaster-recovery failover.
- Automated email verification or email delivery. Pilot invitations are copied and sent manually.
- Full account export and verified hard deletion from backups.
- Centralised WAF/bot protection configuration, alerting and operational on-call process.
- External key-management service and separately held encryption-key recovery.

## Required before unrestricted production

Move the data-encryption key to an external secrets manager with independent recovery custody, complete a threat model review, independent penetration test, backup/restore exercise, subprocessor review, incident response tabletop, access-control review, key-management review, security logging/monitoring and legal review of processor terms. This document is not a security audit or compliance certification.
