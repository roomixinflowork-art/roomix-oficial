# Communication Automations

## Scope

This layer prepares reservation communication automations without sending real customer messages by default.

It is property-scoped end to end. Frontend-supplied `tenantId`, `organizationId` and `propertyId` are ignored for writes; the backend resolves scope from the authenticated session and the route property.

## Events

Supported communication events:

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

Events are persisted in `communication_events` and processed against active rules for the same property.

## Official Variables

The backend resolves only the official variable library:

- `{{guest_name}}`
- `{{booking_id}}`
- `{{reservation_id}}`
- `{{property_name}}`
- `{{room_name}}`
- `{{room_type_name}}`
- `{{check_in_date}}`
- `{{check_out_date}}`
- `{{nights}}`
- `{{adults}}`
- `{{children}}`
- `{{total_amount}}`
- `{{paid_amount}}`
- `{{balance_due}}`
- `{{payment_due_at}}`
- `{{payment_link}}`
- `{{pix_key}}`
- `{{property_whatsapp}}`
- `{{property_email}}`
- `{{cancellation_policy}}`
- `{{checkin_instructions}}`
- `{{checkout_instructions}}`

Unknown safe variables are left unresolved and returned as preview warnings. Unsafe variable syntax is rejected for saved templates and never executed.

## Default Templates

Each property receives default editable templates lazily when the communications catalog/templates/rules are first read or when a communication event is emitted:

- Confirmacao de reserva
- Reserva aguardando pagamento
- Pagamento confirmado
- Reserva cancelada por falta de pagamento
- Lembrete de check-in
- Lembrete de check-out
- Pos-estadia

The UI displays the variable warning: "Evite apagar variáveis como {{guest_name}} ou {{booking_id}}, pois elas personalizam a mensagem."

## Automation Rules

Rules contain:

- event type
- channel: `in_app`, `email`, `whatsapp_future`, `push_future`
- template id
- active/inactive flag
- optional delay in minutes
- recipient: `guest`, `property_staff`, `owner`, `manager`
- conditions: currently `source`, `payment_status`, and `status`

Default active rules create an internal notification for `reservation.created`, `reservation.payment_timeout`, `reservation.checkin_due` and `reservation.checkout_due`, plus e-mail outbox records for created/confirmed/payment-pending and temporal reminder events. WhatsApp and push defaults are present but inactive/future.

## Scheduler And Manual Drain

The safe communication scheduler generates time-based communication events only. It does not send real messages and does not cancel reservations.

Supported temporal events:

- `reservation.checkin_due`
- `reservation.checkout_due`
- `reservation.payment_timeout`

Worker environment controls:

- `COMMUNICATION_AUTOMATION_WORKER_ENABLED=false`
- `COMMUNICATION_AUTOMATION_WORKER_INTERVAL_MS=60000`
- `COMMUNICATION_AUTOMATION_WORKER_BATCH_SIZE=50`
- `COMMUNICATION_AUTOMATION_LOOKAHEAD_HOURS=48`

The worker is disabled by default and does not run automatically in dev/test/staging unless the env explicitly enables it. For QA and staging validation, use one manual drain:

```bash
npm run communication:automations:drain
```

The drain runs migrations first, scans eligible reservations, emits matching communication events, creates in-app notifications/outbox entries through the existing automation rules, prints a count summary and exits without sending real e-mail, WhatsApp or push.

Idempotency is enforced through `communication_events.idempotency_key` plus scheduler metadata. Scheduler keys include the property, reservation, event type and event window, so a second drain records duplicates in the summary instead of creating duplicate events/outbox rows.

## Scheduler Status

Mensagens S.O. now shows a small "Status das automacoes" strip for the active property. It reads from:

- `GET /api/properties/:propertyId/communications/automation-status`

The response is property-scoped and safe for operational users:

- worker enabled flag and configured interval/batch/lookahead values
- latest property drain timestamp, when a scheduler event exists
- recent communication event count
- outbox counts by status
- e-mail configured/send-enabled booleans only
- WhatsApp/push as `future_disabled`

Superadmins also see a summarized last drain result when available. Owner/admin/viewer users do not receive technical drain result details and cannot execute the drain endpoint.

The UI button "Executar verificacao agora" is shown only to Roomix superadmins and reuses `POST /api/platform/communication-automations/drain`. It creates events/outbox/notifications only; it does not send real e-mail, WhatsApp or push.

## In-App Notifications

`reservation.created` creates a persistent `communication_notifications` record such as:

`Nova reserva recebida`

`Roomix Direct · Suite Master · 12/07 a 15/07 · R$ 850,00`

The legacy Roomix Direct notifications endpoint now reads from the persistent communication notification store, with the previous memory list only as a fallback. The frontend continues to open the reservation/map from the toast action and filters by the active property before navigating.

Notification sound is represented by `communication_notification_preferences` per user/property. The current UI does not play sound automatically, so disabled users are not forced into audio.

## Outbox

`communication_outbox` stores all prepared messages:

- in-app notification records become `sent` because the internal notification was persisted
- e-mail records become `disabled_provider` unless an e-mail provider and explicit real-send flags are configured
- WhatsApp/push future records stay `disabled`

No real WhatsApp, push or SMTP send is performed by this layer.

## Email

The e-mail base is preview/outbox-first:

- no SMTP/provider configured: create outbox with `disabled_provider`
- provider configured plus `ROOMIX_EMAIL_REAL_SEND=true` and `ROOMIX_ALLOW_STAGING_REAL_EMAIL=true`: create outbox with `ready`
- no worker sends the message in this step
- reservation creation/update never fails because e-mail is unavailable

Logs and audit metadata avoid raw message bodies where possible.

## WhatsApp Future Contract

WhatsApp remains disabled:

- `whatsapp_enabled: false`
- `provider: null`
- `templateName: null`
- `language: pt_BR`
- `variables: []`
- `opt_in_required: true`
- `status: future_disabled`

There is no real WhatsApp API integration and no automated WhatsApp button click.

## Push Future Contract

Push remains disabled:

- `push_enabled: false`
- `device_tokens: []`
- supported future events: `reservation.created`, `reservation.payment_pending`, `reservation.checkin_due`
- `status: future_disabled`

No mobile app or push provider is created in this step.

## Security

- All list/read/write operations validate authenticated property access.
- Template/rule writes require `settings:write`; viewers cannot edit.
- Reads do not fall back to global mocks.
- Superadmin access is audited by persistent audit calls on key reads/writes.
- Template preview resolves variables inside the backend using property-scoped reservation joins.
- Unknown variables alert in preview but do not block a reservation flow.
- Unsafe variables are rejected or left unresolved; arbitrary expressions are not executed.

## API

- `GET /api/properties/:propertyId/communications/catalog`
- `GET /api/properties/:propertyId/communications/templates`
- `POST /api/properties/:propertyId/communications/templates`
- `PATCH /api/properties/:propertyId/communications/templates/:templateId`
- `DELETE /api/properties/:propertyId/communications/templates/:templateId`
- `POST /api/properties/:propertyId/communications/templates/preview`
- `GET /api/properties/:propertyId/communications/automations`
- `POST /api/properties/:propertyId/communications/automations`
- `PATCH /api/properties/:propertyId/communications/automations/:ruleId`
- `DELETE /api/properties/:propertyId/communications/automations/:ruleId`
- `GET /api/properties/:propertyId/communications/automation-status`
- `GET /api/properties/:propertyId/communications/outbox`
- `GET /api/properties/:propertyId/communications/notifications`
- `GET /api/properties/:propertyId/communications/notification-preferences`
- `PATCH /api/properties/:propertyId/communications/notification-preferences`
- `POST /api/platform/communication-automations/drain` superadmin-only manual drain

## Validation

`npm run communication:automations:test` is the standard alias for `npm run communication:test` and covers:

- official variable catalog
- backend template preview
- unknown-variable warning
- `reservation.created` internal notification
- e-mail outbox `ready`/`disabled_provider`
- property isolation for templates/notifications/outbox
- viewer write denial
- admin write allow
- temporal scheduler drain for check-in, check-out and payment-timeout events
- scheduler idempotency on repeated drains
- safe scheduler status reads and outbox status counts
- superadmin-only drain endpoint
- WhatsApp/push future-disabled contracts
- no real send in staging/test
