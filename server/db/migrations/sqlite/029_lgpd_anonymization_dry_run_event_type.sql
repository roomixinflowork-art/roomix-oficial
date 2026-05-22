PRAGMA foreign_keys = OFF;

CREATE TABLE lgpd_request_events_new (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  property_id TEXT,
  event_type TEXT NOT NULL CHECK (
    event_type IN (
      'created',
      'status_changed',
      'event_added',
      'rejected',
      'completed',
      'canceled',
      'export_preview_generated',
      'anonymization_dry_run_generated'
    )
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

INSERT INTO lgpd_request_events_new (
  id, request_id, tenant_id, organization_id, property_id, event_type, from_status,
  to_status, actor_user_id, actor_role, note, metadata_json, created_at
)
SELECT
  id, request_id, tenant_id, organization_id, property_id, event_type, from_status,
  to_status, actor_user_id, actor_role, note, metadata_json, created_at
FROM lgpd_request_events;

DROP TABLE lgpd_request_events;
ALTER TABLE lgpd_request_events_new RENAME TO lgpd_request_events;

PRAGMA foreign_keys = ON;

CREATE INDEX IF NOT EXISTS idx_lgpd_request_events_request
  ON lgpd_request_events(request_id, created_at);

CREATE INDEX IF NOT EXISTS idx_lgpd_request_events_property_scope
  ON lgpd_request_events(tenant_id, organization_id, property_id, created_at);
