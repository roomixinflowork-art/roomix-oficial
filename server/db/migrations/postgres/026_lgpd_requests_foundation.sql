CREATE TABLE IF NOT EXISTS lgpd_requests (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  property_id TEXT,
  request_type TEXT NOT NULL CHECK (
    request_type IN (
      'access_export',
      'correction',
      'anonymization',
      'deletion',
      'consent_revocation',
      'portability'
    )
  ),
  status TEXT NOT NULL DEFAULT 'received' CHECK (
    status IN ('received', 'reviewing', 'approved', 'rejected', 'completed', 'canceled')
  ),
  requester_type TEXT NOT NULL CHECK (
    requester_type IN ('guest', 'saas_user', 'property_owner', 'internal')
  ),
  requester_name TEXT,
  requester_email TEXT,
  requester_phone TEXT,
  subject_type TEXT NOT NULL CHECK (
    subject_type IN ('guest', 'saas_user', 'property', 'reservation')
  ),
  subject_guest_id TEXT REFERENCES guests(id),
  subject_user_id TEXT REFERENCES users(id),
  subject_reservation_id TEXT REFERENCES reservations(id),
  subject_email_hash TEXT,
  subject_document_hash TEXT,
  description TEXT,
  legal_basis_notes TEXT,
  rejection_reason TEXT,
  due_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_by_user_id TEXT REFERENCES users(id),
  assigned_to_user_id TEXT REFERENCES users(id),
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ,
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id)
);

CREATE INDEX IF NOT EXISTS idx_lgpd_requests_property_scope
  ON lgpd_requests(tenant_id, organization_id, property_id, status, created_at)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_lgpd_requests_platform
  ON lgpd_requests(status, created_at)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_lgpd_requests_subject_guest
  ON lgpd_requests(tenant_id, subject_guest_id, created_at)
  WHERE deleted_at IS NULL AND subject_guest_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_lgpd_requests_subject_user
  ON lgpd_requests(tenant_id, subject_user_id, created_at)
  WHERE deleted_at IS NULL AND subject_user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_lgpd_requests_due_at
  ON lgpd_requests(status, due_at)
  WHERE deleted_at IS NULL AND due_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS lgpd_request_events (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES lgpd_requests(id),
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  property_id TEXT,
  event_type TEXT NOT NULL CHECK (
    event_type IN ('created', 'status_changed', 'event_added', 'rejected', 'completed', 'canceled')
  ),
  from_status TEXT,
  to_status TEXT,
  actor_user_id TEXT REFERENCES users(id),
  actor_role TEXT,
  note TEXT,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id)
);

CREATE INDEX IF NOT EXISTS idx_lgpd_request_events_request
  ON lgpd_request_events(request_id, created_at);

CREATE INDEX IF NOT EXISTS idx_lgpd_request_events_property_scope
  ON lgpd_request_events(tenant_id, organization_id, property_id, created_at);
