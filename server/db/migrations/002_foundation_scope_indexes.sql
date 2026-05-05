CREATE INDEX IF NOT EXISTS idx_access_scope ON user_property_access(tenant_id, organization_id, property_id, user_id, status, deleted_at);
CREATE INDEX IF NOT EXISTS idx_audit_actor ON audit_logs(actor_user_id, created_at);
