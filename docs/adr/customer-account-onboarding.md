# ADR - Customer Account Onboarding

- Status: adopted
- Date: 2026-06-24
- Scope: Roomix SaaS and Platform Console

## Context

The previous Platform Console flow called `POST /api/properties`. That route
created a property inside the authenticated operator tenant and stored most
commercial data only in audit metadata. It did not create a customer tenant,
customer administrator, contract, billing account, invoice or secure
first-access invitation.

This made customer onboarding incomplete and could mix new properties into the
internal Roomix tenant.

## Decision

The Platform Console now calls:

```text
POST /api/platform/customer-onboarding
```

The endpoint is restricted to `SUPER_ADMIN_ROOMIX` and requires an
`Idempotency-Key` header.

One database transaction creates:

- tenant;
- organization;
- property;
- initial `CUSTOMER` administrator with `PROPERTY_ADMIN`;
- property access;
- plan subscription and item snapshots;
- customer contract, commercial items and approved discounts;
- billing account;
- draft first invoice and invoice lines;
- initial room type and billable inventory;
- single-use activation invitation;
- persistent audit event;
- idempotency operation result.

Any database failure rolls the transaction back. Email delivery happens after
commit and never changes a successful account creation into a false failure.

## Commercial Contract

The canonical monthly plan prices remain:

- Starter: BRL 199;
- Growth: BRL 299;
- Evolution: BRL 499;
- Enterprise: BRL 899.

Every billable unit costs BRL 9 per month. The onboarding flow does not inherit
the legacy included-unit or tiered-unit rules.

The contract stores price snapshots. Discounts require type, scope, validity,
reason and approver. Calculations use integer cents before values are persisted.

## Financial Providers

Account creation does not call Stripe or BTG and never charges automatically.
The local subscription, billing account and invoice are created with external
financial status `pending_external_provider`; the invoice remains `draft`.

The onboarding migration carries only the additive billing schema used by this
transaction: `billing_accounts`, `subscriptions.billing_account_id`,
`billing_invoices.subscription_id` and `invoice_lines`. It does not include
provider routes, credentials, webhooks, reconciliation workers or billing UI.

Existing Stripe webhook verification, idempotency and reconciliation remain
the integration path when external billing is explicitly enabled. BTG
capabilities remain gated by their existing feature and credential checks.

## Activation Security

The database stores only a SHA-256 hash of the activation token. The plaintext
token is derived with HMAC from the invite id and
`ROOMIX_CUSTOMER_ACTIVATION_SECRET`, so an idempotent replay can return the same
link without storing it.

Activation links:

- expire after the configured period;
- are single-use;
- can be revoked;
- are replaced on resend, which revokes the previous pending invite;
- set the customer password but do not create a browser session automatically.

## Tenant Isolation And RLS

The new customer ids are generated only by the backend. Tenant, organization
and property ids from the browser are not accepted as authority.

PostgreSQL RLS is not enabled by this change. The repository's existing
`docs/POSTGRES_RLS_PLAN.md` records that the runtime and migration roles are
not yet safely separated and that enabling RLS now could break login, workers,
webhooks and superadmin operations. Application-layer scoping and negative
cross-tenant tests remain mandatory until that staged RLS plan is completed.

## Migration Preflight

Before applying migration `043_customer_account_onboarding.sql` to a remote
PostgreSQL database, run read-only checks:

```sql
SELECT lower(email), count(*)
  FROM users
 WHERE deleted_at IS NULL
 GROUP BY lower(email)
HAVING count(*) > 1;

SELECT document_normalized, count(*)
  FROM customer_contracts
 WHERE deleted_at IS NULL
   AND status IN ('draft', 'active', 'review_required')
 GROUP BY document_normalized
HAVING count(*) > 1;
```

The first query must return zero rows before the global active-email unique
index is applied. The second query is relevant only if the onboarding tables
already exist from a prior partial rollout.

Apply migrations with a migration/admin database role, not the web runtime
role. Do not enable RLS in the same deployment.

## Required Environment

- `ROOMIX_AUTH_SECRET`;
- `ROOMIX_CUSTOMER_ACTIVATION_SECRET`;
- `ROOMIX_SAAS_URL` or `APP_URL`;
- `DATABASE_URL`;
- `ROOMIX_DATABASE_PROVIDER`;
- optional `EMAIL_PROVIDER` credentials for automatic email delivery.

The Platform Console production build also requires
`VITE_ROOMIX_API_BASE`.

## Verification

The acceptance smoke proves:

- transaction success and rollback boundaries;
- idempotent replay and conflicting-key rejection;
- duplicate document rejection;
- cross-tenant denial;
- fixed and percentage discounts with validity;
- hashed single-use tokens;
- resend and revoke behavior;
- customer login after activation;
- initial inventory count;
- no external financial charge during onboarding.
