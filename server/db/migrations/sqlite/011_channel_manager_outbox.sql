CREATE TABLE IF NOT EXISTS channel_manager_outbox_events (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL UNIQUE,
  event_type TEXT NOT NULL CHECK (event_type IN ('reservation.created', 'reservation.cancelled', 'availability.blocked', 'availability.released')),
  tenant_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  property_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  external_property_id TEXT NOT NULL,
  room_id TEXT,
  room_type_id TEXT,
  reservation_id TEXT,
  source TEXT NOT NULL DEFAULT 'roomix_direct',
  check_in TEXT NOT NULL,
  check_out TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivering', 'delivered', 'failed', 'retrying', 'ignored')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_attempt_at TEXT,
  next_retry_at TEXT,
  delivered_at TEXT,
  last_error_code TEXT,
  last_error_message TEXT,
  payload_json TEXT NOT NULL DEFAULT '{}',
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (organization_id) REFERENCES organizations(id),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id)
);

CREATE INDEX IF NOT EXISTS idx_channel_manager_outbox_property_status
  ON channel_manager_outbox_events(property_id, tenant_id, status, created_at);

CREATE INDEX IF NOT EXISTS idx_channel_manager_outbox_retry
  ON channel_manager_outbox_events(status, next_retry_at, created_at);

CREATE INDEX IF NOT EXISTS idx_channel_manager_outbox_reservation
  ON channel_manager_outbox_events(property_id, reservation_id, event_type);
