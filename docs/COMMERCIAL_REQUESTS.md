# Commercial Requests

This layer turns upgrade/add-on clicks into persistent SaaS records instead of UI-only confirmations.

## Scope

Commercial requests are property-scoped and are intended for:

- plan upgrades
- Integrated Payments activation
- payment gateway activation
- FNRH production access requests
- Channel Manager activation requests
- future add-ons that require Roomix review

No real payment gateway, OTA, WhatsApp, push, or e-mail delivery is activated by this flow.

## Data Model

`commercial_requests`

- `id`
- `tenant_id`
- `organization_id`
- `property_id`
- `requested_by_user_id`
- `requested_module`
- `requested_plan`
- `status`
- `message`
- `source_page`
- `created_at`
- `updated_at`
- `deleted_at`

Statuses:

- `requested`
- `in_review`
- `approved`
- `rejected`
- `completed`
- `cancelled`

Open duplicate requests for the same property/module/plan return the existing request instead of creating noise.

## API

Property routes:

- `GET /api/properties/:propertyId/commercial-requests`
- `POST /api/properties/:propertyId/commercial-requests`

Platform routes:

- `GET /api/platform/commercial-requests`
- `PATCH /api/platform/commercial-requests/:requestId`

Permission rules:

- owner/admin/manager/finance can create and read requests for properties they can access
- viewer can read, but cannot create
- superadmin can list all and update status
- frontend-provided tenant/organization ids are ignored
- cross-property access returns `403`

## UI

Customer-facing module gates and Integrated Payments actions create a request and show a clear status.

The platform admin area has a "Solicitacoes" tab where superadmins can review and update status.

## Payments

Integrated Payments no longer attempts a real production connection when the provider/flag is not configured.

Production gateway activation requires `PAYMENT_GATEWAY_REAL_CONNECT_ENABLED=true`; otherwise the API returns `202 activation_required` with a safe message. The UI turns that into a commercial request.

No provider tokens or secrets are returned to the frontend.

## Notifications

Creating a commercial request writes a platform-scoped internal notification in `communication_notifications` with:

- event type `commercial.<module>.requested`
- recipient type `platform`
- property scope
- request metadata only

No WhatsApp/e-mail delivery is performed.

## Validation

`npm run operational:hardening:test` validates:

- route/view persistence source contracts
- customer-facing prototype text cleanup contracts
- owner request creation
- viewer write denial
- cross-property denial
- superadmin platform listing/update
- payment production connect returning activation-required instead of internal error
- platform notification creation
- no secret fields in responses

`npm run security:test` includes this smoke.

## Remaining Work

- Optional richer commercial pipeline for assignments, comments and SLA.
- Optional notification center filters for platform commercial requests.
- Real gateway onboarding only after explicit provider configuration, legal review and deployment approval.
