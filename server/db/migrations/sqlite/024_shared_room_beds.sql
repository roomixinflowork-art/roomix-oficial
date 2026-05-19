ALTER TABLE room_types ADD COLUMN is_shared INTEGER NOT NULL DEFAULT 0 CHECK (is_shared IN (0, 1));
ALTER TABLE room_types ADD COLUMN default_sales_base TEXT NOT NULL DEFAULT 'per-room' CHECK (default_sales_base IN ('per-room', 'per-bed'));
ALTER TABLE room_types ADD COLUMN bed_count INTEGER NOT NULL DEFAULT 0 CHECK (bed_count >= 0);

ALTER TABLE reservations ADD COLUMN bed_id TEXT;

CREATE TABLE IF NOT EXISTS room_beds (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  property_id TEXT NOT NULL,
  room_id TEXT NOT NULL,
  room_type_id TEXT NOT NULL,
  label TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'maintenance', 'blocked')),
  occupancy TEXT NOT NULL DEFAULT 'vacant' CHECK (occupancy IN ('vacant', 'occupied')),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 1 CHECK (sort_order > 0),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT,
  UNIQUE (id, room_id, property_id, tenant_id, organization_id),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (organization_id) REFERENCES organizations(id),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id),
  FOREIGN KEY (room_id, property_id, tenant_id, organization_id)
    REFERENCES rooms(id, property_id, tenant_id, organization_id),
  FOREIGN KEY (room_type_id, property_id, tenant_id, organization_id)
    REFERENCES room_types(id, property_id, tenant_id, organization_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_room_beds_room_order_active
  ON room_beds(property_id, room_id, sort_order)
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_room_beds_scope
  ON room_beds(tenant_id, organization_id, property_id, room_id, deleted_at);
CREATE INDEX IF NOT EXISTS idx_room_beds_room_type
  ON room_beds(room_type_id, property_id, deleted_at);
CREATE INDEX IF NOT EXISTS idx_reservations_bed
  ON reservations(bed_id, property_id, check_in_date, check_out_date, deleted_at);
