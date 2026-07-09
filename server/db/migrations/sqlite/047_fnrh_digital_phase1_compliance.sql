CREATE TABLE IF NOT EXISTS fnrh_property_settings_phase1 (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  property_id TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  environment TEXT NOT NULL DEFAULT 'disabled' CHECK (environment IN ('disabled', 'manual_assisted', 'homologation', 'production')),
  cadastur_status TEXT NOT NULL DEFAULT 'unknown' CHECK (cadastur_status IN ('unknown', 'pending', 'regular', 'irregular', 'expired')),
  cadastur_number TEXT,
  cadastur_expires_at TEXT,
  fnrh_responsible_name TEXT,
  fnrh_responsible_email TEXT,
  fnrh_responsible_phone TEXT,
  fnrh_responsible_cpf_encrypted TEXT,
  gov_responsible_link_status TEXT NOT NULL DEFAULT 'unknown' CHECK (gov_responsible_link_status IN ('unknown', 'linked', 'not_linked')),
  api_key_encrypted TEXT,
  api_user_identifier TEXT,
  api_version TEXT NOT NULL DEFAULT 'v2',
  api_doc_version TEXT NOT NULL DEFAULT '2.3',
  operation_mode TEXT NOT NULL DEFAULT 'checklist_only' CHECK (operation_mode IN ('checklist_only', 'precheckin_roomix', 'automatic_integration', 'manual_fallback')),
  credential_status TEXT NOT NULL DEFAULT 'missing' CHECK (credential_status IN ('unknown', 'missing', 'saved', 'invalid', 'valid')),
  automatic_submission_enabled INTEGER NOT NULL DEFAULT 0 CHECK (automatic_submission_enabled IN (0, 1)),
  last_connection_test_at TEXT,
  last_connection_status TEXT,
  last_connection_error TEXT,
  last_accepted_submission_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(property_id),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (organization_id) REFERENCES organizations(id),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id)
);

INSERT INTO fnrh_property_settings_phase1 (
  id,
  tenant_id,
  organization_id,
  property_id,
  enabled,
  environment,
  cadastur_status,
  cadastur_number,
  fnrh_responsible_name,
  fnrh_responsible_cpf_encrypted,
  api_key_encrypted,
  api_version,
  credential_status,
  last_connection_test_at,
  last_connection_status,
  last_connection_error,
  created_at,
  updated_at
)
SELECT
  id,
  tenant_id,
  organization_id,
  property_id,
  enabled,
  CASE environment WHEN 'sandbox' THEN 'homologation' ELSE environment END,
  cadastur_status,
  cadastur_number,
  fnrh_responsible_name,
  fnrh_responsible_cpf_encrypted,
  api_key_encrypted,
  CASE WHEN api_version IS NULL OR api_version = '' OR api_version = 'v1' THEN 'v2' ELSE api_version END,
  CASE WHEN api_key_encrypted IS NULL THEN 'missing' ELSE 'saved' END,
  last_connection_test_at,
  last_connection_status,
  last_connection_error,
  created_at,
  updated_at
FROM fnrh_property_settings;

DROP TABLE fnrh_property_settings;
ALTER TABLE fnrh_property_settings_phase1 RENAME TO fnrh_property_settings;

CREATE INDEX IF NOT EXISTS idx_fnrh_property_settings_scope
  ON fnrh_property_settings(tenant_id, organization_id, property_id);

CREATE TABLE IF NOT EXISTS fnrh_submission_logs_phase1 (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  property_id TEXT NOT NULL,
  reservation_id TEXT,
  guest_id TEXT,
  action TEXT NOT NULL CHECK (action IN ('validate', 'queue', 'submit', 'retry', 'skip', 'connection_test')),
  status TEXT NOT NULL CHECK (status IN ('success', 'failed', 'skipped')),
  environment TEXT NOT NULL CHECK (environment IN ('disabled', 'manual_assisted', 'homologation', 'production')),
  request_summary_json TEXT NOT NULL DEFAULT '{}',
  response_summary_json TEXT NOT NULL DEFAULT '{}',
  error_code TEXT,
  error_message TEXT,
  created_by_user_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (organization_id) REFERENCES organizations(id),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id)
);

INSERT INTO fnrh_submission_logs_phase1 (
  id,
  tenant_id,
  organization_id,
  property_id,
  reservation_id,
  guest_id,
  action,
  status,
  environment,
  request_summary_json,
  response_summary_json,
  error_code,
  error_message,
  created_by_user_id,
  created_at
)
SELECT
  id,
  tenant_id,
  organization_id,
  property_id,
  reservation_id,
  guest_id,
  action,
  status,
  CASE environment WHEN 'sandbox' THEN 'homologation' ELSE environment END,
  request_summary_json,
  response_summary_json,
  error_code,
  error_message,
  created_by_user_id,
  created_at
FROM fnrh_submission_logs;

DROP TABLE fnrh_submission_logs;
ALTER TABLE fnrh_submission_logs_phase1 RENAME TO fnrh_submission_logs;

CREATE INDEX IF NOT EXISTS idx_fnrh_submission_logs_scope
  ON fnrh_submission_logs(tenant_id, organization_id, property_id, created_at);
CREATE INDEX IF NOT EXISTS idx_fnrh_submission_logs_reservation
  ON fnrh_submission_logs(property_id, reservation_id, action, created_at);
