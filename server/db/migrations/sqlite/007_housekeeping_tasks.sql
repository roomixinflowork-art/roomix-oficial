CREATE UNIQUE INDEX IF NOT EXISTS idx_reservations_scope_identity
  ON reservations(id, property_id, tenant_id, organization_id);

CREATE TABLE IF NOT EXISTS housekeeping_tasks (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  property_id TEXT NOT NULL,
  room_id TEXT NOT NULL,
  reservation_id TEXT,
  type TEXT NOT NULL DEFAULT 'housekeeping_cleaning' CHECK (type IN ('housekeeping_cleaning')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'completed', 'cancelled')),
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  title TEXT NOT NULL,
  description TEXT,
  guest_name TEXT,
  created_from TEXT NOT NULL DEFAULT 'manual',
  assigned_to_user_id TEXT,
  due_at TEXT,
  completed_at TEXT,
  completed_by_user_id TEXT,
  metadata TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (organization_id) REFERENCES organizations(id),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id),
  FOREIGN KEY (room_id, property_id, tenant_id, organization_id)
    REFERENCES rooms(id, property_id, tenant_id, organization_id),
  FOREIGN KEY (reservation_id, property_id, tenant_id, organization_id)
    REFERENCES reservations(id, property_id, tenant_id, organization_id)
);

CREATE INDEX IF NOT EXISTS idx_housekeeping_tasks_scope
  ON housekeeping_tasks(tenant_id, organization_id, property_id, status, deleted_at);
CREATE INDEX IF NOT EXISTS idx_housekeeping_tasks_room
  ON housekeeping_tasks(property_id, room_id, status, deleted_at);
CREATE INDEX IF NOT EXISTS idx_housekeeping_tasks_reservation
  ON housekeeping_tasks(property_id, reservation_id, type, status, deleted_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_housekeeping_tasks_active_checkout_cleaning
  ON housekeeping_tasks(property_id, room_id, reservation_id, type)
  WHERE status IN ('pending', 'in_progress') AND deleted_at IS NULL;
