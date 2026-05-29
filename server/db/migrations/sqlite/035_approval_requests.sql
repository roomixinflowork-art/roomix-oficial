-- See postgres/035_approval_requests.sql for the design notes.
-- SQLite mirror: TEXT for timestamps; CHECK constraints kept.

CREATE TABLE IF NOT EXISTS approval_requests (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  property_id TEXT,
  agent_id TEXT NOT NULL,
  proposed_by_actor TEXT NOT NULL,
  proposed_by_role TEXT,
  action_type TEXT NOT NULL,
  target_entity_type TEXT,
  target_entity_id TEXT,
  payload_json TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  reason TEXT,
  risk_level TEXT NOT NULL DEFAULT 'medium' CHECK (risk_level IN ('low', 'medium', 'high')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'expired')),
  decided_by_actor TEXT,
  decided_at TEXT,
  decision_note TEXT,
  execution_status TEXT NOT NULL DEFAULT 'none' CHECK (execution_status IN ('none', 'executing', 'executed', 'failed')),
  execution_result_json TEXT,
  execution_error TEXT,
  executed_at TEXT,
  expires_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_approval_requests_pending_dedup
  ON approval_requests(tenant_id, agent_id, action_type, payload_hash)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_approval_requests_status_scope
  ON approval_requests(tenant_id, organization_id, status, created_at);

CREATE INDEX IF NOT EXISTS idx_approval_requests_property
  ON approval_requests(tenant_id, property_id, status)
  WHERE property_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_approval_requests_expiry
  ON approval_requests(status, expires_at)
  WHERE status = 'pending' AND expires_at IS NOT NULL;
