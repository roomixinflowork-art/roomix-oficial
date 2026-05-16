# Billing and Plans

## Scope

Plano/Faturas is the customer-facing billing visibility layer for Roomix SaaS.

It shows:

- current plan
- subscription status and billing cycle
- included units
- contracted modules and add-ons
- next invoice preview
- invoice history
- Integrated Payments commercial request status

This layer does not charge real customers, does not connect a real gateway, and does not replace a future finance system.

## Plans

Supported plan labels:

- Plano Starter
- Plano Growth
- Plano Evolution
- Plano Enterprise

Supported customer-facing statuses:

- `ativo`
- `pendente`
- `vencido`
- `cancelado`
- `teste`

Supported cycles:

- `monthly`
- `annual`

Plan data is resolved server-side from:

- `subscriptions`
- `plans`
- organization `plan_code` fallback

The frontend must not use localStorage, tenant ids, organization ids or mock plan state as the source of truth for billing.

## Add-ons

Current add-ons shown in the billing area:

- Pagamentos Integrados
- Canais Manager
- Agentes Roomix
- Governanca
- Inventario & POS
- Nota Fiscal & Fiscal

Supported add-on statuses:

- `not_contracted`
- `requested`
- `in_review`
- `active`
- `blocked_by_plan`
- `preparing`

Add-on request clicks write `commercial_requests`; they do not activate providers.

## Integrated Payments

Mandatory customer-facing notice:

> A Roomix não recebe, retém ou intermedia valores. Os pagamentos são processados pela conta conectada da própria propriedade.

Integrated Payments may show as:

- not contracted
- requested
- in review
- active
- blocked by plan
- preparing

If a customer requests activation, the backend creates a property-scoped `commercial_request` for `integrated_payments`.

Gateway production activation remains blocked unless the explicit provider flags are enabled. This work does not enable Mercado Pago real, InfinitePay real, e-mail real, WhatsApp real, OTA real, Channel Manager production or FNRH production.

## Invoices

New table:

`billing_invoices`

Fields:

- `id`
- `tenant_id`
- `organization_id`
- `property_id`
- `invoice_number`
- `plan_name`
- `billing_cycle`
- `amount`
- `currency`
- `status`
- `issued_at`
- `due_at`
- `paid_at`
- `external_reference`
- `gateway_provider`
- `external_invoice_url`
- `pdf_url`
- `metadata_json`
- `created_at`
- `updated_at`
- `deleted_at`

Statuses:

- `draft`
- `open`
- `paid`
- `overdue`
- `cancelled`
- `void`

If there are no invoices, the UI shows a professional empty state. Missing PDF or external URL disables the action instead of raising an error.

## Next Invoice

The next invoice block is a preview, not a generated invoice.

It is calculated from the current plan/subscription and must be labelled as a forecast until an actual `billing_invoices` row exists.

## API

Property routes:

- `GET /api/properties/:propertyId/billing/summary`
- `GET /api/properties/:propertyId/billing/invoices`
- `GET /api/properties/:propertyId/billing/invoices/:invoiceId`
- `GET /api/properties/:propertyId/billing/add-ons`
- `POST /api/properties/:propertyId/billing/add-ons/:addonId/request`

Rules:

- all routes require authenticated session
- all routes require `requireDbPropertyAccess`
- read routes use `settings:read`
- request route uses `commercial:write`
- frontend tenant/organization values are ignored
- superadmin can diagnose through normal property access resolution
- viewer can read allowed property billing but cannot request add-ons

## Isolation

Billing is property-scoped.

The repository checks:

- authenticated tenant
- allowed property ids
- `tenant_id`
- `organization_id`
- `property_id`

Cross-property reads return `403` or `404`; there is no fallback to a default property and no global invoice list for customers.

## Validation

Run:

```bash
npm run billing:test
```

The smoke validates:

- summary by property
- seeded invoice only on the correct property
- viewer allowed read and write denial
- cross-property denial
- Integrated Payments request creates `commercial_requests`
- missing PDF/URL keeps actions unavailable
- real gateway remains blocked
- API responses do not expose secrets

## Remaining Work

- Real billing provider integration after legal/provider approval.
- Dedicated billing permissions if the product needs stricter finance-only visibility.
- Superadmin billing diagnostics screen.
- Real invoice PDF generation and storage.
- Reconciliation with payment provider webhooks after explicit gateway activation.
