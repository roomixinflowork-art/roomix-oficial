ALTER TABLE properties ADD COLUMN IF NOT EXISTS locale TEXT NOT NULL DEFAULT 'pt-BR';
ALTER TABLE properties ADD COLUMN IF NOT EXISTS check_in_time TEXT NOT NULL DEFAULT '14:00';
ALTER TABLE properties ADD COLUMN IF NOT EXISTS check_out_time TEXT NOT NULL DEFAULT '11:00';

CREATE UNIQUE INDEX IF NOT EXISTS idx_properties_scope_identity
  ON properties(id, tenant_id, organization_id);

CREATE TABLE IF NOT EXISTS room_types (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  property_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  capacity_adults INTEGER NOT NULL DEFAULT 2 CHECK (capacity_adults >= 0),
  capacity_children INTEGER NOT NULL DEFAULT 0 CHECK (capacity_children >= 0),
  max_occupancy INTEGER NOT NULL DEFAULT 2 CHECK (max_occupancy > 0),
  base_occupancy INTEGER NOT NULL DEFAULT 2 CHECK (base_occupancy > 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ,
  UNIQUE (id, property_id, tenant_id, organization_id),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id),
  CHECK (max_occupancy >= base_occupancy)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_room_types_property_name_active
  ON room_types(property_id, lower(name))
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_room_types_scope
  ON room_types(tenant_id, organization_id, property_id, status, deleted_at);

CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  property_id TEXT NOT NULL,
  room_type_id TEXT NOT NULL,
  number TEXT NOT NULL,
  name TEXT,
  floor TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'maintenance', 'blocked')),
  housekeeping_status TEXT NOT NULL DEFAULT 'clean' CHECK (housekeeping_status IN ('clean', 'dirty', 'cleaning', 'inspected')),
  maintenance_status TEXT NOT NULL DEFAULT 'ok' CHECK (maintenance_status IN ('ok', 'needs_attention', 'out_of_order')),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ,
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id),
  FOREIGN KEY (room_type_id, property_id, tenant_id, organization_id)
    REFERENCES room_types(id, property_id, tenant_id, organization_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_rooms_property_number_active
  ON rooms(property_id, lower(number))
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_rooms_scope
  ON rooms(tenant_id, organization_id, property_id, status, deleted_at);
CREATE INDEX IF NOT EXISTS idx_rooms_room_type
  ON rooms(room_type_id, property_id, deleted_at);
