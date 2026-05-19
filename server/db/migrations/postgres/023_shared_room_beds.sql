ALTER TABLE room_types ADD COLUMN IF NOT EXISTS is_shared BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE room_types ADD COLUMN IF NOT EXISTS default_sales_base TEXT NOT NULL DEFAULT 'per-room';
ALTER TABLE room_types ADD COLUMN IF NOT EXISTS bed_count INTEGER NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'room_types_default_sales_base_check'
  ) THEN
    ALTER TABLE room_types
      ADD CONSTRAINT room_types_default_sales_base_check
      CHECK (default_sales_base IN ('per-room', 'per-bed'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'room_types_bed_count_check'
  ) THEN
    ALTER TABLE room_types
      ADD CONSTRAINT room_types_bed_count_check
      CHECK (bed_count >= 0);
  END IF;
END $$;

ALTER TABLE reservations ADD COLUMN IF NOT EXISTS bed_id TEXT;

CREATE TABLE IF NOT EXISTS room_beds (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  property_id TEXT NOT NULL,
  room_id TEXT NOT NULL,
  room_type_id TEXT NOT NULL,
  label TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'maintenance', 'blocked')),
  occupancy TEXT NOT NULL DEFAULT 'vacant' CHECK (occupancy IN ('vacant', 'occupied')),
  is_active BOOLEAN NOT NULL DEFAULT true,
  sort_order INTEGER NOT NULL DEFAULT 1 CHECK (sort_order > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ,
  UNIQUE (id, room_id, property_id, tenant_id, organization_id),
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

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_reservations_room_bed'
  ) THEN
    ALTER TABLE reservations
      ADD CONSTRAINT fk_reservations_room_bed
      FOREIGN KEY (bed_id, room_id, property_id, tenant_id, organization_id)
      REFERENCES room_beds(id, room_id, property_id, tenant_id, organization_id)
      DEFERRABLE INITIALLY IMMEDIATE;
  END IF;
END $$;
