CREATE TABLE IF NOT EXISTS lgpd_requests (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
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
  subject_guest_id TEXT,
  subject_user_id TEXT,
  subject_reservation_id TEXT,
  subject_email_hash TEXT,
  subject_document_hash TEXT,
  description TEXT,
  legal_basis_notes TEXT,
  rejection_reason TEXT,
  due_at TEXT,
  completed_at TEXT,
  created_by_user_id TEXT,
  assigned_to_user_id TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (organization_id) REFERENCES organizations(id),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id),
  FOREIGN KEY (subject_guest_id) REFERENCES guests(id),
  FOREIGN KEY (subject_user_id) REFERENCES users(id),
  FOREIGN KEY (subject_reservation_id) REFERENCES reservations(id),
  FOREIGN KEY (created_by_user_id) REFERENCES users(id),
  FOREIGN KEY (assigned_to_user_id) REFERENCES users(id)
);

CREATE INDEX IF NOT EXISTS idx_lgpd_requests_property_scope
  ON lgpd_requests(tenant_id, organization_id, property_id, status, created_at);

CREATE INDEX IF NOT EXISTS idx_lgpd_requests_platform
  ON lgpd_requests(status, created_at);

CREATE INDEX IF NOT EXISTS idx_lgpd_requests_subject_guest
  ON lgpd_requests(tenant_id, subject_guest_id, created_at);

CREATE INDEX IF NOT EXISTS idx_lgpd_requests_subject_user
  ON lgpd_requests(tenant_id, subject_user_id, created_at);

CREATE INDEX IF NOT EXISTS idx_lgpd_requests_due_at
  ON lgpd_requests(status, due_at);

CREATE TABLE IF NOT EXISTS lgpd_request_events (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  property_id TEXT,
  event_type TEXT NOT NULL CHECK (
    event_type IN ('created', 'status_changed', 'event_added', 'rejected', 'completed', 'canceled')
  ),
  from_status TEXT,
  to_status TEXT,
  actor_user_id TEXT,
  actor_role TEXT,
  note TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (request_id) REFERENCES lgpd_requests(id),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (organization_id) REFERENCES organizations(id),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id),
  FOREIGN KEY (actor_user_id) REFERENCES users(id)
);

CREATE INDEX IF NOT EXISTS idx_lgpd_request_events_request
  ON lgpd_request_events(request_id, created_at);

CREATE INDEX IF NOT EXISTS idx_lgpd_request_events_property_scope
  ON lgpd_request_events(tenant_id, organization_id, property_id, created_at);
