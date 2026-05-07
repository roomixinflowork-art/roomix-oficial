CREATE TABLE IF NOT EXISTS fnrh_property_settings (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  property_id TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT false,
  environment TEXT NOT NULL DEFAULT 'disabled' CHECK (environment IN ('disabled', 'sandbox', 'production')),
  cadastur_status TEXT NOT NULL DEFAULT 'unknown' CHECK (cadastur_status IN ('unknown', 'pending', 'regular', 'irregular')),
  cadastur_number TEXT,
  fnrh_responsible_name TEXT,
  fnrh_responsible_cpf_encrypted TEXT,
  api_key_encrypted TEXT,
  api_version TEXT NOT NULL DEFAULT 'v1',
  last_connection_test_at TIMESTAMPTZ,
  last_connection_status TEXT,
  last_connection_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(property_id),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id)
);

CREATE INDEX IF NOT EXISTS idx_fnrh_property_settings_scope
  ON fnrh_property_settings(tenant_id, organization_id, property_id);

CREATE TABLE IF NOT EXISTS fnrh_reservation_status (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  property_id TEXT NOT NULL,
  reservation_id TEXT NOT NULL,
  guest_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('not_ready', 'pending_guest_data', 'ready', 'queued', 'sent', 'accepted', 'rejected', 'failed', 'skipped')),
  fnrh_external_id TEXT,
  protocol_number TEXT,
  last_payload_hash TEXT,
  last_error_code TEXT,
  last_error_message TEXT,
  last_attempt_at TIMESTAMPTZ,
  accepted_at TIMESTAMPTZ,
  missing_fields_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(property_id, reservation_id, guest_id),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (organization_id) REFERENCES organizations(id),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id)
);

CREATE INDEX IF NOT EXISTS idx_fnrh_reservation_status_scope
  ON fnrh_reservation_status(tenant_id, organization_id, property_id, status, updated_at);
CREATE INDEX IF NOT EXISTS idx_fnrh_reservation_status_reservation
  ON fnrh_reservation_status(property_id, reservation_id);

CREATE TABLE IF NOT EXISTS fnrh_submission_logs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  property_id TEXT NOT NULL,
  reservation_id TEXT,
  guest_id TEXT,
  action TEXT NOT NULL CHECK (action IN ('validate', 'queue', 'submit', 'retry', 'skip', 'connection_test')),
  status TEXT NOT NULL CHECK (status IN ('success', 'failed', 'skipped')),
  environment TEXT NOT NULL CHECK (environment IN ('disabled', 'sandbox', 'production')),
  request_summary_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  response_summary_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_code TEXT,
  error_message TEXT,
  created_by_user_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (organization_id) REFERENCES organizations(id),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id)
);

CREATE INDEX IF NOT EXISTS idx_fnrh_submission_logs_scope
  ON fnrh_submission_logs(tenant_id, organization_id, property_id, created_at);
CREATE INDEX IF NOT EXISTS idx_fnrh_submission_logs_reservation
  ON fnrh_submission_logs(property_id, reservation_id, action, created_at);
