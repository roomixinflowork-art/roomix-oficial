-- Approval requests queue — the keystone of governed agent autonomy.
--
-- An autonomous agent (Jarvis) never mutates the backend directly for any
-- action classified as sensitive/"gated". Instead it creates a row here in
-- status 'pending'. A human superadmin reviews it in the Platform Console and
-- approves or rejects. Only on approval does the backend execute the target
-- operation via the existing guarded service. The server-side guards
-- (requireDbPermission / requirePlatformSuperadmin) remain the hard lock; this
-- queue is the auditable UX layer over that lock, not a replacement for it.
--
-- Scope: every row carries (tenant_id, organization_id) and an optional
-- property_id. The composite FK enforces that, when a property is named, it
-- belongs to the same tenant/organization. tenant_id and organization_id keep
-- their own FKs so isolation holds even for property-agnostic actions
-- (e.g. insight.publish, which carries a NULL property_id).
--
-- Dedup: a partial unique index prevents two identical pending proposals
-- (same tenant + agent + action + payload hash) from piling up while one is
-- already awaiting a human decision. Once decided (approved/rejected/expired)
-- the same proposal may be raised again.
--
-- NO DOMAIN RECORDS ARE TOUCHED HERE. This table only records the intent to
-- act and the decision/execution lifecycle around it.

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
  decided_at TIMESTAMPTZ,
  decision_note TEXT,
  execution_status TEXT NOT NULL DEFAULT 'none' CHECK (execution_status IN ('none', 'executing', 'executed', 'failed')),
  execution_result_json TEXT,
  execution_error TEXT,
  executed_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id)
);

-- Dedup: at most one pending proposal per (tenant, agent, action, payload).
CREATE UNIQUE INDEX IF NOT EXISTS ux_approval_requests_pending_dedup
  ON approval_requests(tenant_id, agent_id, action_type, payload_hash)
  WHERE status = 'pending';

-- Console queue: list proposals for a tenant by status, newest first.
CREATE INDEX IF NOT EXISTS idx_approval_requests_status_scope
  ON approval_requests(tenant_id, organization_id, status, created_at DESC);

-- Property-scoped lookups when a proposal targets a specific property.
CREATE INDEX IF NOT EXISTS idx_approval_requests_property
  ON approval_requests(tenant_id, property_id, status)
  WHERE property_id IS NOT NULL;

-- Lazy expiry sweep: find pending rows whose deadline has passed.
CREATE INDEX IF NOT EXISTS idx_approval_requests_expiry
  ON approval_requests(status, expires_at)
  WHERE status = 'pending' AND expires_at IS NOT NULL;
