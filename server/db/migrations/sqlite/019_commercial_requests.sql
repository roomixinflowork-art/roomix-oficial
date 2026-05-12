CREATE TABLE IF NOT EXISTS commercial_requests (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  property_id TEXT NOT NULL,
  requested_by_user_id TEXT NOT NULL,
  requested_module TEXT NOT NULL,
  requested_plan TEXT,
  status TEXT NOT NULL DEFAULT 'requested'
    CHECK (status IN ('requested', 'in_review', 'approved', 'rejected', 'completed', 'cancelled')),
  message TEXT,
  source_page TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (organization_id) REFERENCES organizations(id),
  FOREIGN KEY (requested_by_user_id) REFERENCES users(id),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id)
);

CREATE INDEX IF NOT EXISTS idx_commercial_requests_property_scope
  ON commercial_requests(tenant_id, organization_id, property_id, status, created_at);

CREATE INDEX IF NOT EXISTS idx_commercial_requests_platform
  ON commercial_requests(status, created_at);

CREATE INDEX IF NOT EXISTS idx_commercial_requests_requester
  ON commercial_requests(requested_by_user_id, created_at);
