# Roomix System State

## Current Layer

Roomix SaaS now has the foundation for reservation communication automations and the initial Compliance / FNRH Digital module.

Operational hardening now also covers route refresh persistence, client-safe operational language, safe Integrated Payments activation handling, and persistent commercial requests.

Plano/Faturas now has a property-scoped billing visibility layer with plan summary, add-ons, next invoice preview and invoice history.

Property branding now persists the active property's sidebar logo, display name and fallback accent color without changing the Roomix design system or themes.

The system is still staging-safe:

- no real OTA activation was added
- Channel Manager code was not expanded for this work
- no real gateway activation was added
- no mobile app was created
- no real WhatsApp integration was added
- no SMTP send is required
- no real FNRH API call was added
- no guest data is sent to Ministerio do Turismo
- no real payment gateway connection is started without explicit provider flags
- no real billing charge is created from Plano/Faturas

## Staging Publication

The communication automation foundation is published through the Railway staging branch release.

Staging keeps real delivery disabled:

- e-mail remains outbox/preview unless a provider and explicit real-send flags are configured
- WhatsApp remains `future_disabled`
- push remains `future_disabled`
- the safe communication scheduler is published with the staging release, but the automatic worker remains disabled by default
- Mensagens S.O. has a discrete scheduler status strip for the active property

Recommended next step: validate the official FNRH homologation contract, then add a sandbox provider behind explicit flags. Communication e-mail provider remains a separate future step.

## Operational Hardening

Implemented:

- current module/view is persisted in URL query params plus localStorage
- active property is restored only after auth/session/property access is resolved
- stale or unauthorized saved properties fall back to the first permitted property with a safe notice
- stale internal modules fall back to an allowed module for non-platform users
- client-facing prototype words were removed from login, message preview, owner invite and channel status labels
- Integrated Payments no longer surfaces internal errors when provider production connection is not configured
- production gateway connection returns activation-required unless `PAYMENT_GATEWAY_REAL_CONNECT_ENABLED=true`
- customer payment actions create commercial requests or show clear blocked/preparation states

Commercial request foundation:

- property-scoped `commercial_requests`
- owner/admin/manager/finance can create/read for their own property
- viewer is read-only
- superadmin can list/update in Platform Ops > Solicitações
- frontend-provided tenant/organization ids are ignored
- a platform internal notification is created for each request

Routes:

- `GET /api/properties/:propertyId/commercial-requests`
- `POST /api/properties/:propertyId/commercial-requests`
- `GET /api/platform/commercial-requests`
- `PATCH /api/platform/commercial-requests/:requestId`

Validation: `npm run operational:hardening:test` is included in `npm run security:test`.

Documentation: see [COMMERCIAL_REQUESTS.md](COMMERCIAL_REQUESTS.md).

## Billing / Plans

Implemented:

- property-scoped `billing_invoices`
- backend billing repository for current plan, subscription state, add-ons, next invoice preview and invoice history
- protected billing APIs under `/api/properties/:propertyId/billing/*`
- Plano/Faturas UI that no longer depends on the old decorative Roomix OS block or mock usage stats
- Integrated Payments add-on status inside Plano/Faturas
- Integrated Payments requests routed through `commercial_requests`
- missing invoice PDF/URL actions disabled without throwing errors
- QA seed invoices for billing smoke coverage

Routes:

- `GET /api/properties/:propertyId/billing/summary`
- `GET /api/properties/:propertyId/billing/invoices`
- `GET /api/properties/:propertyId/billing/invoices/:invoiceId`
- `GET /api/properties/:propertyId/billing/add-ons`
- `POST /api/properties/:propertyId/billing/add-ons/:addonId/request`

Safety:

- all billing routes require authenticated property access
- read routes use `settings:read`
- add-on request uses `commercial:write`
- frontend-provided tenant/organization values are ignored
- no gateway real, OTA real, FNRH production, WhatsApp real or e-mail real was enabled

Validation: `npm run billing:test`.

Documentation: see [BILLING_AND_PLANS.md](BILLING_AND_PLANS.md).

## Branding / Property Sidebar

Implemented:

- property-scoped branding fields on `properties`: `brand_logo_url` and `brand_color`
- protected property identity update through `PATCH /api/properties/:propertyId`
- sidebar brand rendering from the active property instead of fixed Roomix text
- image-safe fallback to a property monogram when no logo exists or the image fails to load
- save flow in Configuracao da Propriedade updates the active property state immediately and remains durable after refresh

Safety:

- update route requires authenticated property access and `settings:write`
- owner/admin users can only update properties granted by backend access checks
- viewer users remain read-only for writes
- frontend-provided tenant/organization values are ignored
- logo persistence accepts HTTPS image URLs or small image data URLs only; unsafe schemes are rejected
- the official Roomix fallback remains available when no property brand is present

Validation: `npm run branding:test`.

Documentation: see [BRANDING_AND_PROPERTY_SIDEBAR.md](BRANDING_AND_PROPERTY_SIDEBAR.md).

## Compliance / FNRH Digital

Implemented:

- property-scoped `fnrh_property_settings`
- property/reservation/guest-scoped `fnrh_reservation_status`
- sanitized `fnrh_submission_logs`
- backend repository/service in `server/fnrh/`
- protected FNRH settings, status, monitor, logs, queue, retry and connection-test APIs
- `compliance:diagnose` permission for platform diagnostics
- encrypted CPF/API key storage using field encryption
- API key never returned to the frontend
- CPF returned only masked
- production environment blocked by the service
- sandbox connection test as local dry-run only
- dry-run FNRH queue/retry with no external submission
- check-in readiness evaluation that warns but does not block
- compact property settings UI section for Compliance / FNRH Digital
- operational Monitor FNRH Digital with period/status filters, retry dry-run, and sanitized request/response modal
- reservation detail status block with friendly missing-field labels

Routes:

- `GET /api/properties/:propertyId/fnrh/settings`
- `PATCH /api/properties/:propertyId/fnrh/settings`
- `POST /api/properties/:propertyId/fnrh/test-connection`
- `GET /api/properties/:propertyId/fnrh/reservations`
- `GET /api/properties/:propertyId/fnrh/monitor`
- `GET /api/properties/:propertyId/fnrh/logs`
- `GET /api/properties/:propertyId/fnrh/logs/:logId`
- `POST /api/properties/:propertyId/reservations/:reservationId/fnrh/queue`
- `POST /api/properties/:propertyId/reservations/:reservationId/fnrh/retry`

Validation: `npm run fnrh:test` covers viewer/admin/owner permissions, API key hiding, CPF masking, property isolation, sandbox connection dry-run logs, production blocking, pending guest data, dry-run queue, monitor filters, sanitized log detail, and retry dry-run without external submission.

Documentation: see [FNRH_DIGITAL.md](FNRH_DIGITAL.md).

## LGPD Compliance

Implemented foundation:

- property-scoped `lgpd_requests`
- immutable `lgpd_request_events`
- protected internal APIs for creating, listing, reading and changing request status
- platform superadmin APIs for cross-property LGPD queue review
- read-only export preview APIs for `access_export` and `portability`
- read-only anonymization dry-run APIs for `anonymization` and `deletion`
- read-only retention report APIs in `report_only` mode
- internal consent ledger and consent event history by purpose
- audit logs for created, status changed, rejected, completed, export preview, anonymization dry-run, retention report and consent events
- subject e-mail/document stored as hashes when no direct internal ID is available
- deletion/anonymization request types support dry-run impact analysis only; no delete, anonymization or retention automation runs in this phase
- export preview returns JSON only, does not create public links/files, and omits or masks password/session/token/API key/full document/rendered communication body/provider payload fields
- anonymization dry-run returns JSON only with proposed field actions, retained/blocked areas, counts and warnings; it does not persist the full dry-run payload or expose full documents, rendered communication bodies, raw gateway/FNRH payloads, tokens or secrets
- retention report returns counts/categories only and does not schedule cleanup, delete, redact or anonymize records
- consent ledger stores subject e-mail/document as hashes and does not send external messages or create public consent links

Routes:

- `POST /api/properties/:propertyId/lgpd/requests`
- `GET /api/properties/:propertyId/lgpd/requests`
- `GET /api/properties/:propertyId/lgpd/requests/:requestId`
- `PATCH /api/properties/:propertyId/lgpd/requests/:requestId/status`
- `POST /api/properties/:propertyId/lgpd/requests/:requestId/export-preview`
- `GET /api/properties/:propertyId/lgpd/requests/:requestId/export-preview`
- `POST /api/properties/:propertyId/lgpd/requests/:requestId/anonymization-dry-run`
- `GET /api/properties/:propertyId/lgpd/requests/:requestId/anonymization-dry-run`
- `GET /api/properties/:propertyId/lgpd/retention-report`
- `POST /api/properties/:propertyId/lgpd/consents`
- `GET /api/properties/:propertyId/lgpd/consents`
- `GET /api/properties/:propertyId/lgpd/consents/:consentId`
- `PATCH /api/properties/:propertyId/lgpd/consents/:consentId/revoke`
- `GET /api/platform/lgpd/requests`
- `GET /api/platform/lgpd/requests/:requestId`
- `PATCH /api/platform/lgpd/requests/:requestId/status`
- `POST /api/platform/lgpd/requests/:requestId/export-preview`
- `GET /api/platform/lgpd/requests/:requestId/export-preview`
- `POST /api/platform/lgpd/requests/:requestId/anonymization-dry-run`
- `GET /api/platform/lgpd/requests/:requestId/anonymization-dry-run`
- `GET /api/platform/lgpd/retention-report`
- `GET /api/platform/lgpd/consents`

Validation: `npm run lgpd:test`.

Documentation: see [LGPD_COMPLIANCE.md](LGPD_COMPLIANCE.md).

## Communication Automations

Implemented:

- property-scoped communication events
- official backend-resolved template variables
- editable default templates per property
- automation rules with event/channel/template/recipient/delay/conditions
- persistent internal notifications
- persistent `communication_outbox`
- e-mail preview/outbox base with provider-disabled status
- safe scheduler/worker for due communication events
- manual scheduler drain for QA
- safe scheduler status in Mensagens S.O.
- future contracts for WhatsApp and push
- backend preview alerts for unknown variables
- viewer/admin write permission coverage

## Supported Events

- `reservation.created`
- `reservation.confirmed`
- `reservation.cancelled`
- `reservation.payment_pending`
- `reservation.payment_confirmed`
- `reservation.payment_timeout`
- `reservation.checkin_due`
- `reservation.checked_in`
- `reservation.checkout_due`
- `reservation.checked_out`
- `reservation.no_show`
- `room.cleaning_required`
- `room.cleaning_completed`

## Official Variables

The official variable set is documented in [COMMUNICATION_AUTOMATIONS.md](COMMUNICATION_AUTOMATIONS.md).

Key examples:

- `{{guest_name}}`
- `{{booking_id}}`
- `{{property_name}}`
- `{{check_in_date}}`
- `{{check_out_date}}`
- `{{total_amount}}`
- `{{balance_due}}`
- `{{payment_due_at}}`
- `{{payment_link}}`
- `{{property_email}}`
- `{{property_whatsapp}}`

## Default Templates

- Confirmacao de reserva
- Reserva aguardando pagamento
- Pagamento confirmado
- Reserva cancelada por falta de pagamento
- Lembrete de check-in
- Lembrete de check-out
- Pos-estadia

## Pending Real Integrations

- E-mail worker/provider send is not active by default. Outbox stays `disabled_provider` unless provider and explicit real-send flags are configured.
- WhatsApp automatic send remains future/disabled.
- Push mobile remains future/disabled.
- Messaging Automation Agent is documented as recommendation-only; it does not send or activate automations.

## Communication Scheduler

The scheduler supports:

- `reservation.checkin_due`
- `reservation.checkout_due`
- `reservation.payment_timeout`

Worker envs:

- `COMMUNICATION_AUTOMATION_WORKER_ENABLED=false`
- `COMMUNICATION_AUTOMATION_WORKER_INTERVAL_MS=60000`
- `COMMUNICATION_AUTOMATION_WORKER_BATCH_SIZE=50`
- `COMMUNICATION_AUTOMATION_LOOKAHEAD_HOURS=48`

The worker is disabled by default. QA can run one safe pass with `npm run communication:automations:drain`, or superadmins can call `POST /api/platform/communication-automations/drain`.

The drain is idempotent through `communication_events.idempotency_key` and scheduler metadata, and creates only events/outbox/notifications. It does not send real e-mail, WhatsApp or push, and it does not cancel reservations.

Mensagens S.O. reads `GET /api/properties/:propertyId/communications/automation-status` and shows scheduler enabled state, latest property drain timestamp, outbox counts, and future-disabled channel status. Only superadmins see the "Executar verificacao agora" action; owner/viewer users remain blocked by the superadmin-only drain endpoint.

## Validation

Added `npm run communication:test`, standardized alias `npm run communication:automations:test`, and included the smoke in `npm run db:test`.

The smoke validates variable resolution, template preview warnings, `reservation.created` notification/outbox behavior, temporal scheduler drain/idempotency, property isolation, safe scheduler status reads, admin/viewer permissions, superadmin-only drain access, and future-disabled WhatsApp/push contracts.
