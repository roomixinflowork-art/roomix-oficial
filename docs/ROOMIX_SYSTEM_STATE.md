# Roomix System State

## Current Layer

Roomix SaaS now has the foundation for reservation communication automations.

The system is still staging-safe:

- no real OTA activation was added
- Channel Manager code was not expanded for this work
- no real gateway activation was added
- no mobile app was created
- no real WhatsApp integration was added
- no SMTP send is required

## Staging Publication

The communication automation foundation is published through the Railway staging branch release.

Staging keeps real delivery disabled:

- e-mail remains outbox/preview unless a provider and explicit real-send flags are configured
- WhatsApp remains `future_disabled`
- push remains `future_disabled`
- the safe communication scheduler is published with the staging release, but the automatic worker remains disabled by default

Recommended next step: add a discrete scheduler status in Mensagens S.O. or add a real e-mail provider behind explicit staging/production flags while keeping the outbox-first safety model.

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

## Validation

Added `npm run communication:test`, standardized alias `npm run communication:automations:test`, and included the smoke in `npm run db:test`.

The smoke validates variable resolution, template preview warnings, `reservation.created` notification/outbox behavior, temporal scheduler drain/idempotency, property isolation, admin/viewer permissions, superadmin-only drain access, and future-disabled WhatsApp/push contracts.
