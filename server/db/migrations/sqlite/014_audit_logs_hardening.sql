ALTER TABLE audit_logs ADD COLUMN actor_role TEXT;
ALTER TABLE audit_logs ADD COLUMN event_type TEXT;
ALTER TABLE audit_logs ADD COLUMN severity TEXT NOT NULL DEFAULT 'info';

UPDATE audit_logs
SET event_type = action
WHERE event_type IS NULL;

CREATE INDEX IF NOT EXISTS idx_audit_logs_property_created
  ON audit_logs(property_id, created_at);

CREATE INDEX IF NOT EXISTS idx_audit_logs_event_severity
  ON audit_logs(event_type, severity, created_at);
