CREATE TABLE IF NOT EXISTS billing_invoices (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  property_id TEXT NOT NULL,
  invoice_number TEXT NOT NULL,
  plan_name TEXT NOT NULL,
  billing_cycle TEXT NOT NULL DEFAULT 'monthly'
    CHECK (billing_cycle IN ('monthly', 'annual')),
  amount REAL NOT NULL DEFAULT 0 CHECK (amount >= 0),
  currency TEXT NOT NULL DEFAULT 'BRL',
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'open', 'paid', 'overdue', 'cancelled', 'void')),
  issued_at TEXT,
  due_at TEXT,
  paid_at TEXT,
  external_reference TEXT,
  gateway_provider TEXT,
  external_invoice_url TEXT,
  pdf_url TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (organization_id) REFERENCES organizations(id),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id),
  UNIQUE (property_id, invoice_number)
);

CREATE INDEX IF NOT EXISTS idx_billing_invoices_property_scope
  ON billing_invoices(tenant_id, organization_id, property_id, due_at DESC);

CREATE INDEX IF NOT EXISTS idx_billing_invoices_status
  ON billing_invoices(tenant_id, organization_id, property_id, status, due_at DESC);
