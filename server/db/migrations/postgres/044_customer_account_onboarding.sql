-- Customer account onboarding foundation.
-- Additive only. Migration 043 owns users.account_type.
--
-- Onboarding persists the initial subscription, billing account and invoice in
-- the same transaction. These are the only billing schema dependencies needed;
-- no Stripe, BTG or payment-provider tables are required.
CREATE TABLE IF NOT EXISTS billing_accounts (
  id              TEXT PRIMARY KEY,
  tenant_id       TEXT,
  organization_id TEXT,
  legal_name      TEXT,
  tax_id          TEXT,
  currency        TEXT NOT NULL DEFAULT 'BRL',
  status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  metadata_json   JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at      TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_billing_accounts_tenant
  ON billing_accounts (tenant_id);

ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS billing_account_id TEXT;
CREATE INDEX IF NOT EXISTS idx_subscriptions_billing_account
  ON subscriptions (billing_account_id);

ALTER TABLE billing_invoices ADD COLUMN IF NOT EXISTS subscription_id TEXT;
CREATE INDEX IF NOT EXISTS idx_billing_invoices_subscription
  ON billing_invoices (subscription_id);

CREATE TABLE IF NOT EXISTS invoice_lines (
  id              TEXT PRIMARY KEY,
  invoice_id      TEXT NOT NULL,
  tenant_id       TEXT NOT NULL,
  organization_id TEXT,
  property_id     TEXT,
  kind            TEXT NOT NULL DEFAULT 'plan'
    CHECK (kind IN ('plan', 'addon', 'adjustment', 'discount')),
  description     TEXT NOT NULL,
  quantity        NUMERIC(12, 2) NOT NULL DEFAULT 1,
  unit_amount     NUMERIC(12, 2) NOT NULL DEFAULT 0,
  amount          NUMERIC(12, 2) NOT NULL DEFAULT 0,
  currency        TEXT NOT NULL DEFAULT 'BRL',
  metadata_json   JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_invoice_lines_invoice
  ON invoice_lines (invoice_id);
CREATE INDEX IF NOT EXISTS idx_invoice_lines_tenant
  ON invoice_lines (tenant_id);

-- Login is email-based before tenant context exists. Ambiguous active emails
-- are therefore unsafe across tenants and are rejected at schema level.
CREATE UNIQUE INDEX IF NOT EXISTS ux_users_email_global_active
  ON users (lower(email))
  WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS customer_onboarding_operations (
  id                 TEXT PRIMARY KEY,
  idempotency_key    TEXT NOT NULL,
  payload_hash       TEXT NOT NULL,
  status             TEXT NOT NULL DEFAULT 'succeeded'
    CHECK (status IN ('succeeded', 'review_required')),
  tenant_id          TEXT REFERENCES tenants(id),
  organization_id    TEXT REFERENCES organizations(id),
  property_id        TEXT REFERENCES properties(id),
  admin_user_id      TEXT REFERENCES users(id),
  contract_id        TEXT,
  billing_account_id TEXT,
  subscription_id    TEXT,
  invoice_id         TEXT,
  invite_id          TEXT,
  result_json        JSONB NOT NULL,
  created_by_user_id TEXT REFERENCES users(id),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE customer_onboarding_operations
  ADD COLUMN IF NOT EXISTS result_json JSONB;

UPDATE customer_onboarding_operations
   SET result_json = '{}'::jsonb
 WHERE result_json IS NULL;

ALTER TABLE customer_onboarding_operations
  ALTER COLUMN result_json SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS ux_customer_onboarding_operations_idem
  ON customer_onboarding_operations (idempotency_key);

CREATE TABLE IF NOT EXISTS customer_contracts (
  id                         TEXT PRIMARY KEY,
  tenant_id                  TEXT NOT NULL REFERENCES tenants(id),
  organization_id            TEXT NOT NULL REFERENCES organizations(id),
  property_id                TEXT NOT NULL,
  document_normalized        TEXT,
  plan_code                  TEXT NOT NULL,
  plan_name                  TEXT NOT NULL,
  plan_price_monthly         NUMERIC(12, 2) NOT NULL CHECK (plan_price_monthly >= 0),
  billable_units             INTEGER NOT NULL CHECK (billable_units >= 0),
  unit_price_monthly         NUMERIC(12, 2) NOT NULL CHECK (unit_price_monthly >= 0),
  recurring_addons_total     NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (recurring_addons_total >= 0),
  one_time_items_total       NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (one_time_items_total >= 0),
  implementation_fee         NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (implementation_fee >= 0),
  recurring_subtotal         NUMERIC(12, 2) NOT NULL CHECK (recurring_subtotal >= 0),
  recurring_discount_total   NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (recurring_discount_total >= 0),
  one_time_discount_total    NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (one_time_discount_total >= 0),
  recurring_total            NUMERIC(12, 2) NOT NULL CHECK (recurring_total >= 0),
  first_invoice_total        NUMERIC(12, 2) NOT NULL CHECK (first_invoice_total >= 0),
  currency                   TEXT NOT NULL DEFAULT 'BRL',
  billing_cycle              TEXT NOT NULL DEFAULT 'monthly' CHECK (billing_cycle IN ('monthly', 'annual')),
  status                     TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('draft', 'active', 'review_required', 'cancelled')),
  financial_provider         TEXT NOT NULL DEFAULT 'none',
  external_subscription_ref  TEXT,
  starts_at                  TIMESTAMPTZ NOT NULL,
  commercial_snapshot_json   JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by_user_id         TEXT REFERENCES users(id),
  created_at                 TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                 TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at                 TIMESTAMPTZ,
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_customer_contracts_document_active
  ON customer_contracts (document_normalized)
  WHERE document_normalized IS NOT NULL AND deleted_at IS NULL AND status IN ('draft', 'active', 'review_required');

CREATE INDEX IF NOT EXISTS idx_customer_contracts_scope
  ON customer_contracts (tenant_id, organization_id, property_id, status);

CREATE TABLE IF NOT EXISTS customer_contract_items (
  id              TEXT PRIMARY KEY,
  contract_id     TEXT NOT NULL REFERENCES customer_contracts(id),
  tenant_id       TEXT NOT NULL REFERENCES tenants(id),
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  property_id     TEXT NOT NULL,
  kind            TEXT NOT NULL
    CHECK (kind IN ('plan', 'unit', 'recurring_addon', 'one_time', 'implementation', 'discount')),
  description     TEXT NOT NULL,
  quantity        NUMERIC(12, 2) NOT NULL DEFAULT 1,
  unit_amount     NUMERIC(12, 2) NOT NULL DEFAULT 0,
  amount          NUMERIC(12, 2) NOT NULL DEFAULT 0,
  currency        TEXT NOT NULL DEFAULT 'BRL',
  recurring       BOOLEAN NOT NULL DEFAULT TRUE,
  metadata_json   JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id)
);

CREATE INDEX IF NOT EXISTS idx_customer_contract_items_contract
  ON customer_contract_items (contract_id, kind);

CREATE TABLE IF NOT EXISTS customer_contract_discounts (
  id              TEXT PRIMARY KEY,
  contract_id     TEXT NOT NULL REFERENCES customer_contracts(id),
  tenant_id       TEXT NOT NULL REFERENCES tenants(id),
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  property_id     TEXT NOT NULL,
  discount_kind   TEXT NOT NULL CHECK (discount_kind IN ('percent', 'fixed')),
  scope           TEXT NOT NULL
    CHECK (scope IN ('plan', 'units', 'recurring_addon', 'recurring_subtotal', 'implementation', 'one_time')),
  amount          NUMERIC(12, 2),
  percent         NUMERIC(6, 3),
  starts_at       TIMESTAMPTZ NOT NULL,
  ends_at         TIMESTAMPTZ,
  reason          TEXT NOT NULL,
  approved_by     TEXT NOT NULL,
  internal_note   TEXT,
  status          TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'expired', 'revoked', 'scheduled')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at      TIMESTAMPTZ,
  metadata_json   JSONB NOT NULL DEFAULT '{}'::jsonb,
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id)
);

CREATE INDEX IF NOT EXISTS idx_customer_contract_discounts_contract
  ON customer_contract_discounts (contract_id, status, starts_at);

CREATE TABLE IF NOT EXISTS subscription_items (
  id              TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id),
  tenant_id       TEXT NOT NULL REFERENCES tenants(id),
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  property_id     TEXT,
  item_type       TEXT NOT NULL
    CHECK (item_type IN ('plan', 'unit', 'recurring_addon', 'one_time', 'implementation', 'discount')),
  description     TEXT NOT NULL,
  quantity        NUMERIC(12, 2) NOT NULL DEFAULT 1,
  unit_amount     NUMERIC(12, 2) NOT NULL DEFAULT 0,
  amount          NUMERIC(12, 2) NOT NULL DEFAULT 0,
  currency        TEXT NOT NULL DEFAULT 'BRL',
  recurring       BOOLEAN NOT NULL DEFAULT TRUE,
  metadata_json   JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_subscription_items_subscription
  ON subscription_items (subscription_id, item_type);

CREATE TABLE IF NOT EXISTS customer_activation_invites (
  id                 TEXT PRIMARY KEY,
  tenant_id          TEXT NOT NULL REFERENCES tenants(id),
  organization_id    TEXT NOT NULL REFERENCES organizations(id),
  property_id        TEXT NOT NULL,
  user_id            TEXT NOT NULL REFERENCES users(id),
  token_hash         TEXT NOT NULL UNIQUE,
  status             TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'used', 'revoked', 'expired')),
  email_status       TEXT NOT NULL DEFAULT 'not_configured'
    CHECK (email_status IN ('not_configured', 'pending', 'sent', 'failed', 'suppressed')),
  whatsapp_status    TEXT NOT NULL DEFAULT 'prepared'
    CHECK (whatsapp_status IN ('prepared', 'copied', 'opened', 'not_available')),
  delivery_method    TEXT NOT NULL DEFAULT 'copy_link',
  expires_at         TIMESTAMPTZ NOT NULL,
  used_at            TIMESTAMPTZ,
  revoked_at         TIMESTAMPTZ,
  created_by_user_id TEXT REFERENCES users(id),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  metadata_json      JSONB NOT NULL DEFAULT '{}'::jsonb,
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_customer_activation_invites_pending_user
  ON customer_activation_invites (user_id)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_customer_activation_invites_scope
  ON customer_activation_invites (tenant_id, property_id, status, expires_at);
