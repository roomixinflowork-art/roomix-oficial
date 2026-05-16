CREATE TABLE IF NOT EXISTS billing_invoices (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  property_id TEXT NOT NULL,
  invoice_number TEXT NOT NULL,
  plan_name TEXT NOT NULL,
  billing_cycle TEXT NOT NULL DEFAULT 'monthly'
    CHECK (billing_cycle IN ('monthly', 'annual')),
  amount NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (amount >= 0),
  currency TEXT NOT NULL DEFAULT 'BRL',
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'open', 'paid', 'overdue', 'cancelled', 'void')),
  issued_at TIMESTAMPTZ,
  due_at TIMESTAMPTZ,
  paid_at TIMESTAMPTZ,
  external_reference TEXT,
  gateway_provider TEXT,
  external_invoice_url TEXT,
  pdf_url TEXT,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ,
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id),
  UNIQUE (property_id, invoice_number)
);

CREATE INDEX IF NOT EXISTS idx_billing_invoices_property_scope
  ON billing_invoices(tenant_id, organization_id, property_id, due_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_billing_invoices_status
  ON billing_invoices(tenant_id, organization_id, property_id, status, due_at DESC)
  WHERE deleted_at IS NULL;
