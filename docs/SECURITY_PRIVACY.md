# Security and Privacy Notes

## Data classification
Carrier invoices and manifests may contain customer names, addresses, telephone numbers, tracking references, commercial rates and other personal or confidential business data.

## Data minimisation
- Do not require recipient names, email addresses or full delivery addresses for core reconciliation.
- Prefer consignment reference, country/zone, weight and service fields.
- Mask unnecessary columns during import.
- Avoid raw invoice data in logs and analytics.

## Access control
- Authenticated user identity.
- Organisation membership and role checks on every API call.
- Tenant-scoped object-storage paths.
- Short-lived signed download links.
- MFA recommended for organisation administrators.
- Rate limiting on login and uploads.

## File security
- Extension, MIME and magic-byte validation.
- Upload limits and parser resource limits.
- Treat file content as untrusted.
- No macro execution.
- CSV export formula-injection prevention by escaping/quoting cells beginning with =, +, -, or @ as appropriate.
- Private encrypted storage and TLS.

## GDPR work required before production
- Identify controller/processor roles for each deployment model.
- Document lawful basis and purposes.
- Execute Article 28 data processing agreements where acting as processor.
- Maintain records of processing and subprocessor list.
- Establish data-subject request handling and incident response.
- Set explicit retention and deletion periods, including backups.
- Assess DPIA requirement.
- Review international transfers, UK/EU representative needs, and security measures.
- Provide privacy notice, cookie controls where applicable, and breach procedures.

This document is not a GDPR compliance certification or legal opinion.
