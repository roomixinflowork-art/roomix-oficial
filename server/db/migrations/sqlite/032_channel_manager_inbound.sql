-- See postgres/031_channel_manager_inbound.sql for design notes.
-- SQLite mirror: TEXT for timestamps, INTEGER (0/1) for booleans.

CREATE TABLE IF NOT EXISTS channel_manager_inbound_room_mappings (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  property_id TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN (
    'booking', 'airbnb', 'expedia', 'channel_manager', 'direct', 'other'
  )),
  external_listing_id TEXT NOT NULL,
  external_listing_name TEXT,
  internal_room_id TEXT NOT NULL REFERENCES rooms(id),
  active INTEGER NOT NULL DEFAULT 1,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_by_user_id TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  deactivated_at TEXT,
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_cm_inbound_mappings_active_unique
  ON channel_manager_inbound_room_mappings(tenant_id, property_id, channel, external_listing_id)
  WHERE active = 1;

CREATE INDEX IF NOT EXISTS idx_cm_inbound_mappings_property_scope
  ON channel_manager_inbound_room_mappings(tenant_id, property_id, channel, active);

CREATE TABLE IF NOT EXISTS channel_manager_inbound_events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  property_id TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN (
    'booking', 'airbnb', 'expedia', 'channel_manager', 'direct', 'other'
  )),
  external_reservation_id TEXT NOT NULL,
  external_listing_id TEXT,
  idempotency_key TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN (
    'reservation_created',
    'reservation_replayed',
    'incident_opened',
    'incident_replayed',
    'mapping_missing',
    'invalid_payload',
    'rejected'
  )),
  reservation_id TEXT REFERENCES reservations(id),
  incident_id TEXT,
  payload_hash TEXT,
  status TEXT NOT NULL DEFAULT 'processed' CHECK (status IN ('processed', 'failed', 'ignored')),
  error_code TEXT,
  notes TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  received_at TEXT NOT NULL DEFAULT (datetime('now')),
  processed_at TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at TEXT,
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_cm_inbound_events_idempotency_unique
  ON channel_manager_inbound_events(idempotency_key);

CREATE INDEX IF NOT EXISTS idx_cm_inbound_events_property_scope
  ON channel_manager_inbound_events(tenant_id, organization_id, property_id, received_at);

CREATE INDEX IF NOT EXISTS idx_cm_inbound_events_pending_mapping
  ON channel_manager_inbound_events(tenant_id, property_id, outcome, received_at)
  WHERE outcome = 'mapping_missing' AND resolved_at IS NULL;
