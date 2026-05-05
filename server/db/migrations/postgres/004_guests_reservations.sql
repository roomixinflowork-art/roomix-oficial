CREATE UNIQUE INDEX IF NOT EXISTS idx_rooms_scope_identity
  ON rooms(id, property_id, tenant_id, organization_id);

CREATE TABLE IF NOT EXISTS guests (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  property_id TEXT NOT NULL,
  full_name TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  document_type TEXT,
  document_number TEXT,
  country TEXT,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ,
  UNIQUE (id, property_id, tenant_id, organization_id),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id)
);

CREATE INDEX IF NOT EXISTS idx_guests_scope
  ON guests(tenant_id, organization_id, property_id, status, deleted_at);
CREATE INDEX IF NOT EXISTS idx_guests_property_name
  ON guests(property_id, lower(full_name), deleted_at);

CREATE TABLE IF NOT EXISTS reservations (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  property_id TEXT NOT NULL,
  guest_id TEXT NOT NULL,
  room_id TEXT NOT NULL,
  room_type_id TEXT NOT NULL,
  reservation_code TEXT NOT NULL,
  check_in_date DATE NOT NULL,
  check_out_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (
    status IN (
      'pending',
      'confirmed',
      'pre_checkin',
      'checked_in',
      'in_stay',
      'checked_out',
      'cancelled',
      'no_show',
      'blocked'
    )
  ),
  source TEXT NOT NULL DEFAULT 'direct',
  adults INTEGER NOT NULL DEFAULT 1 CHECK (adults >= 0),
  children INTEGER NOT NULL DEFAULT 0 CHECK (children >= 0),
  total_amount NUMERIC(12, 2),
  paid_amount NUMERIC(12, 2),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ,
  UNIQUE (property_id, reservation_code),
  CHECK (check_out_date > check_in_date),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id),
  FOREIGN KEY (guest_id, property_id, tenant_id, organization_id)
    REFERENCES guests(id, property_id, tenant_id, organization_id),
  FOREIGN KEY (room_type_id, property_id, tenant_id, organization_id)
    REFERENCES room_types(id, property_id, tenant_id, organization_id),
  FOREIGN KEY (room_id, property_id, tenant_id, organization_id)
    REFERENCES rooms(id, property_id, tenant_id, organization_id)
);

CREATE INDEX IF NOT EXISTS idx_reservations_scope
  ON reservations(tenant_id, organization_id, property_id, status, deleted_at);
CREATE INDEX IF NOT EXISTS idx_reservations_guest
  ON reservations(guest_id, property_id, deleted_at);
CREATE INDEX IF NOT EXISTS idx_reservations_room
  ON reservations(room_id, property_id, check_in_date, check_out_date, deleted_at);
CREATE INDEX IF NOT EXISTS idx_reservations_room_type
  ON reservations(room_type_id, property_id, deleted_at);
CREATE INDEX IF NOT EXISTS idx_reservations_period
  ON reservations(property_id, check_in_date, check_out_date, status, deleted_at);
