# FNRH Digital

## Scope

This layer creates the initial Roomix foundation for FNRH Digital compliance by property.

It does not call the real FNRH API, does not send guest data to Ministerio do Turismo, and does not enable production submission. The current behavior is configuration, readiness evaluation, dry-run queueing, and sanitized logs.

## What FNRH Digital Needs

FNRH Digital is the digital Ficha Nacional de Registro de Hospedes. PMS integration requires the property to be regular in Cadastur and to configure the CPF of the person responsible for FNRH management.

In Roomix, each property has its own settings:

- Cadastur number and status
- FNRH responsible name
- FNRH responsible CPF, stored encrypted and returned only masked
- API key, stored encrypted and never returned to the frontend
- API version and API documentation version
- operation mode: `checklist_only`, `precheckin_roomix`, `automatic_integration`, or `manual_fallback`
- environment: `disabled`, `manual_assisted`, `homologation`, or `production`
- Cadastur validity, responsible email/phone, gov.br/Cadastur link status, API user identifier, credential status, and automatic submission flag

Production is blocked in this foundation. Homologation is allowed for QA dry-run. Manual / Assisted is available when the property still operates through the official portal/manual flow.

## Database

Created tables:

- `fnrh_property_settings`
- `fnrh_reservation_status`
- `fnrh_submission_logs`

All tables carry `tenant_id`, `organization_id`, and `property_id`, and all repository reads/writes resolve scope from the authenticated backend context. Frontend-supplied tenant and organization identifiers are ignored.

## Settings API

Protected routes:

- `GET /api/properties/:propertyId/fnrh/settings`
- `PATCH /api/properties/:propertyId/fnrh/settings`
- `POST /api/properties/:propertyId/fnrh/test-connection`
- `GET /api/properties/:propertyId/fnrh/reservations`
- `GET /api/properties/:propertyId/fnrh/monitor`
- `GET /api/properties/:propertyId/fnrh/logs`
- `GET /api/properties/:propertyId/fnrh/logs/:logId`
- `POST /api/properties/:propertyId/reservations/:reservationId/fnrh/queue`
- `POST /api/properties/:propertyId/reservations/:reservationId/fnrh/retry`

Read access accepts `settings:read` or `compliance:read`. Write/queue operations require `settings:write`, `reservations:write`, or `compliance:write` depending on the route. `compliance:diagnose` exists for platform diagnostics.

## Reservation Status

Per reservation and guest, Roomix stores:

- `not_ready`
- `pending_guest_data`
- `ready`
- `queued`
- `sent`
- `accepted`
- `rejected`
- `failed`
- `skipped`

In this stage, check-in can evaluate readiness and show a warning, but it does not block check-in and does not submit to FNRH.

Required data checked by the first readiness evaluator:

- guest full name
- document type
- document number
- country/nationality
- reservation check-in date
- reservation check-out date
- enabled homologation configuration
- Cadastur regular status and number
- Cadastur validity
- responsible name, email, CPF, and gov.br/Cadastur link status
- API key registered
- operation mode set to automatic integration and automatic submission explicitly enabled

## Logs

`fnrh_submission_logs` records:

- `validate`
- `queue`
- `submit`
- `retry`
- `skip`
- `connection_test`

Request and response summaries are sanitized before persistence. API keys, CPF, full document numbers, secrets, tokens, cookies, and credentials are never stored in FNRH logs.

## Operational Monitor

The property settings area includes a `Monitor FNRH Digital` view for operators to diagnose and follow submissions without calling the real government API.

The monitor is property-scoped and supports:

- period filters (`dateFrom`, `dateTo`)
- status filters (`to_send`, `queued`, `sent`, `accepted`, `failed`, `rejected`, `pending_guest_data`, `rescheduled`, `skipped`)
- reservation context
- latest attempt time
- FNRH external/protocol identifiers when present
- operational message for missing data or errors
- retry/reagendar in homologation/dry-run
- sanitized request/response detail modal

The log detail endpoint returns only sanitized summaries. It never returns API keys, CPF, full document numbers, credentials, tokens, cookies, or raw official payloads.

## Dry-Run Behavior

`testFNRHConnection` validates local homologation configuration only. It records a `connection_test` log with `externalCall=false`.

`queueFNRHSubmission` and `retryFNRHSubmission` evaluate readiness and move ready reservations to `queued`, but they do not call any external provider. If guest data is missing, status stays `pending_guest_data`; if configuration is missing, status stays `not_ready`.

## UI

Property Settings now include a compact `Compliance / FNRH Digital` section:

- overall status
- Cadastur number, status, and validity
- responsible name and masked CPF
- responsible email/phone and gov.br/Cadastur link status
- environment with production disabled
- operation mode
- API version and API documentation version
- API user identifier
- API key registered yes/no
- credential status
- automatic submission status
- last connection test
- last accepted submission, when available
- visual checklist with explicit owner/action per pending item
- save/test buttons
- monitor filters by period and status
- operational table for reservation status and latest attempt
- retry/reagendar action in dry-run
- request/response modal with sanitized payloads
- sanitized technical logs

Reservation details show a small FNRH Digital status block and friendly missing-field labels. It is informational only.

## Security and LGPD

- API key is encrypted at rest with `ROOMIX_FIELD_ENCRYPTION_KEY`.
- CPF is encrypted at rest and returned only as a mask.
- API key never returns to the frontend.
- Logs are sanitized and property-scoped.
- Production is blocked by the service.
- Viewer can read safe status but cannot alter settings or queue/retry.
- No real FNRH data is sent in staging.

## Tests

`npm run fnrh:test` validates:

- viewer reads but cannot alter settings
- admin and owner alter settings
- API key does not return on GET/PATCH
- CPF returns masked
- property A cannot read property B
- homologation connection test creates a dry-run log
- production remains blocked
- automatic submission cannot be enabled without minimum FNRH configuration
- missing reservation data becomes `pending_guest_data`
- queue dry-run never calls a real API
- logs are sanitized
- monitor is property-scoped
- monitor filters by period/status
- request/response detail is sanitized
- viewer reads the monitor but cannot retry
- retry creates dry-run log/reagendamento without external submission

## Staging QA Validation

Use a dedicated QA user for authenticated FNRH checks in Railway staging:

- email: `fnrh.qa@roomix.test`
- role: `PROPERTY_ADMIN`
- property: `prop-qa-alpha`
- purpose: FNRH staging validation only

Create or rotate this user with the Railway Postgres public URL, without printing the password:

```bash
FNRH_QA_GENERATE_PASSWORD=true FNRH_QA_COPY_PASSWORD_TO_CLIPBOARD=true FNRH_QA_VALIDATE_ONLINE=true railway run --service Postgres --no-local npm run fnrh:staging:qa-user
```

PowerShell:

```powershell
$env:FNRH_QA_GENERATE_PASSWORD="true"
$env:FNRH_QA_COPY_PASSWORD_TO_CLIPBOARD="true"
$env:FNRH_QA_VALIDATE_ONLINE="true"
railway run --service Postgres --no-local npm run fnrh:staging:qa-user
Remove-Item Env:FNRH_QA_GENERATE_PASSWORD,Env:FNRH_QA_COPY_PASSWORD_TO_CLIPBOARD,Env:FNRH_QA_VALIDATE_ONLINE -ErrorAction SilentlyContinue
```

The script:

- generates a strong temporary password locally, unless `FNRH_QA_PASSWORD` is provided;
- can copy the generated password to the local clipboard for secure handoff;
- stores only a scrypt hash in `users.password_hash`;
- creates property access only for the QA property;
- logs a safe JSON summary without the password, hash, API key, CPF, or database URL;
- validates online login, `/api/auth/me`, FNRH settings, homologation save, dry-run connection test, sanitized logs, API key hiding, CPF masking, automatic-submission blocking, and production blocking.

For a password supplied by a secure password manager instead of generation:

```bash
FNRH_QA_PASSWORD="<temporary-secret>" FNRH_QA_VALIDATE_ONLINE=true railway run --service Postgres --no-local npm run fnrh:staging:qa-user
```

Do not commit the raw password, `.env`, Railway variables output, API keys, CPF values, or logs. The FNRH production environment remains blocked and the script does not call the real FNRH API.

## Next Steps

- Confirm the official FNRH API homologation contract and payload schema.
- Add field-level guest data completeness UI if operations needs it.
- Add link/QR Code Roomix and official Gov fallback fields in Phase 2.
- Add an explicit homologation submission provider behind feature flags.
- Keep production submission blocked until legal, Cadastur, and operational approvals are complete.

## Spec Kit

The Phase 1 execution track is documented in:

- `specs/001-fnrh-digital-conformidade-gov-fase-1/spec.md`
- `specs/001-fnrh-digital-conformidade-gov-fase-1/plan.md`
- `specs/001-fnrh-digital-conformidade-gov-fase-1/tasks.md`
- `specs/001-fnrh-digital-conformidade-gov-fase-1/checklists/security-and-compliance.md`
