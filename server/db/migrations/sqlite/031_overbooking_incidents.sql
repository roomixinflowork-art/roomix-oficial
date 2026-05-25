-- See postgres/030_overbooking_incidents.sql for the design notes.
-- SQLite mirror: TEXT for dates/timestamps; CHECK constraints kept.

CREATE TABLE IF NOT EXISTS overbooking_incidents (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  property_id TEXT NOT NULL,
  room_id TEXT NOT NULL,
  bed_id TEXT,
  existing_reservation_id TEXT REFERENCES reservations(id),
  existing_block_id TEXT REFERENCES reservations(id),
  incoming_reservation_id TEXT REFERENCES reservations(id),
  source_channel TEXT NOT NULL CHECK (source_channel IN (
    'booking', 'airbnb', 'expedia', 'channel_manager',
    'roomix_direct', 'direct', 'manual', 'other'
  )),
  external_reservation_id TEXT,
  check_in_date TEXT NOT NULL,
  check_out_date TEXT NOT NULL,
  nights INTEGER NOT NULL CHECK (nights > 0),
  severity TEXT NOT NULL DEFAULT 'warning' CHECK (severity IN ('warning', 'critical')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'ignored')),
  resolution_type TEXT CHECK (
    resolution_type IS NULL OR resolution_type IN (
      'relocated', 'cancelled_external', 'cancelled_internal',
      'accepted_risk', 'ignored', 'other'
    )
  ),
  notes TEXT,
  created_by_user_id TEXT REFERENCES users(id),
  resolved_by_user_id TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at TEXT,
  CHECK (check_out_date > check_in_date),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_overbooking_incidents_external_unique
  ON overbooking_incidents(tenant_id, property_id, source_channel, external_reservation_id)
  WHERE external_reservation_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_overbooking_incidents_property_scope
  ON overbooking_incidents(tenant_id, organization_id, property_id, status, created_at);

CREATE INDEX IF NOT EXISTS idx_overbooking_incidents_room_window
  ON overbooking_incidents(tenant_id, property_id, room_id, check_in_date, check_out_date);
