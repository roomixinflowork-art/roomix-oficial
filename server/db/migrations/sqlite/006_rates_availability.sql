CREATE TABLE IF NOT EXISTS rate_templates (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  property_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  base_amount REAL NOT NULL CHECK (base_amount >= 0),
  currency TEXT NOT NULL DEFAULT 'BRL',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'draft', 'archived')),
  last_used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT,
  UNIQUE (id, property_id, tenant_id, organization_id),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (organization_id) REFERENCES organizations(id),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_rate_templates_property_name_active
  ON rate_templates(property_id, lower(name))
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_rate_templates_scope
  ON rate_templates(tenant_id, organization_id, property_id, status, deleted_at);

CREATE TABLE IF NOT EXISTS rate_applications (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  property_id TEXT NOT NULL,
  rate_template_id TEXT,
  source_type TEXT NOT NULL CHECK (source_type IN ('manual', 'template', 'season', 'copied_period', 'exception')),
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  scope_type TEXT NOT NULL CHECK (scope_type IN ('property', 'room_type', 'room')),
  default_price REAL CHECK (default_price IS NULL OR default_price >= 0),
  preserve_exceptions INTEGER NOT NULL DEFAULT 1 CHECK (preserve_exceptions IN (0, 1)),
  replace_existing INTEGER NOT NULL DEFAULT 0 CHECK (replace_existing IN (0, 1)),
  apply_only_empty_dates INTEGER NOT NULL DEFAULT 0 CHECK (apply_only_empty_dates IN (0, 1)),
  include_min_nights INTEGER NOT NULL DEFAULT 0 CHECK (include_min_nights IN (0, 1)),
  include_restrictions INTEGER NOT NULL DEFAULT 0 CHECK (include_restrictions IN (0, 1)),
  created_by_user_id TEXT,
  preview_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT,
  CHECK (end_date >= start_date),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (organization_id) REFERENCES organizations(id),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id),
  FOREIGN KEY (rate_template_id, property_id, tenant_id, organization_id)
    REFERENCES rate_templates(id, property_id, tenant_id, organization_id),
  FOREIGN KEY (created_by_user_id) REFERENCES users(id)
);

CREATE INDEX IF NOT EXISTS idx_rate_applications_scope
  ON rate_applications(tenant_id, organization_id, property_id, start_date, end_date, deleted_at);
CREATE INDEX IF NOT EXISTS idx_rate_applications_template
  ON rate_applications(rate_template_id, property_id, deleted_at);

CREATE TABLE IF NOT EXISTS rate_application_room_types (
  rate_application_id TEXT NOT NULL,
  room_type_id TEXT NOT NULL,
  PRIMARY KEY (rate_application_id, room_type_id),
  FOREIGN KEY (rate_application_id) REFERENCES rate_applications(id) ON DELETE CASCADE,
  FOREIGN KEY (room_type_id) REFERENCES room_types(id)
);

CREATE INDEX IF NOT EXISTS idx_rate_application_room_types_room_type
  ON rate_application_room_types(room_type_id);

CREATE TABLE IF NOT EXISTS rate_application_rooms (
  rate_application_id TEXT NOT NULL,
  room_id TEXT NOT NULL,
  PRIMARY KEY (rate_application_id, room_id),
  FOREIGN KEY (rate_application_id) REFERENCES rate_applications(id) ON DELETE CASCADE,
  FOREIGN KEY (room_id) REFERENCES rooms(id)
);

CREATE INDEX IF NOT EXISTS idx_rate_application_rooms_room
  ON rate_application_rooms(room_id);

CREATE TABLE IF NOT EXISTS rate_weekday_prices (
  id TEXT PRIMARY KEY,
  rate_application_id TEXT NOT NULL,
  weekday INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  amount REAL NOT NULL CHECK (amount >= 0),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  FOREIGN KEY (rate_application_id) REFERENCES rate_applications(id) ON DELETE CASCADE,
  UNIQUE (rate_application_id, weekday)
);

CREATE INDEX IF NOT EXISTS idx_rate_weekday_prices_application
  ON rate_weekday_prices(rate_application_id, weekday, enabled);

CREATE TABLE IF NOT EXISTS seasons (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  property_id TEXT NOT NULL,
  name TEXT NOT NULL,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  rate_template_id TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#2563eb',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'draft', 'inactive')),
  scope_type TEXT NOT NULL CHECK (scope_type IN ('property', 'room_type', 'room')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT,
  UNIQUE (id, property_id, tenant_id, organization_id),
  CHECK (end_date >= start_date),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (organization_id) REFERENCES organizations(id),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id),
  FOREIGN KEY (rate_template_id, property_id, tenant_id, organization_id)
    REFERENCES rate_templates(id, property_id, tenant_id, organization_id)
);

CREATE INDEX IF NOT EXISTS idx_seasons_scope
  ON seasons(tenant_id, organization_id, property_id, start_date, end_date, status, deleted_at);
CREATE INDEX IF NOT EXISTS idx_seasons_template
  ON seasons(rate_template_id, property_id, deleted_at);

CREATE TABLE IF NOT EXISTS season_room_types (
  season_id TEXT NOT NULL,
  room_type_id TEXT NOT NULL,
  PRIMARY KEY (season_id, room_type_id),
  FOREIGN KEY (season_id) REFERENCES seasons(id) ON DELETE CASCADE,
  FOREIGN KEY (room_type_id) REFERENCES room_types(id)
);

CREATE INDEX IF NOT EXISTS idx_season_room_types_room_type
  ON season_room_types(room_type_id);

CREATE TABLE IF NOT EXISTS season_rooms (
  season_id TEXT NOT NULL,
  room_id TEXT NOT NULL,
  PRIMARY KEY (season_id, room_id),
  FOREIGN KEY (season_id) REFERENCES seasons(id) ON DELETE CASCADE,
  FOREIGN KEY (room_id) REFERENCES rooms(id)
);

CREATE INDEX IF NOT EXISTS idx_season_rooms_room
  ON season_rooms(room_id);

CREATE TABLE IF NOT EXISTS rate_restrictions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  property_id TEXT NOT NULL,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  min_nights INTEGER NOT NULL DEFAULT 1 CHECK (min_nights >= 1),
  closed_to_arrival INTEGER NOT NULL DEFAULT 0 CHECK (closed_to_arrival IN (0, 1)),
  closed_to_departure INTEGER NOT NULL DEFAULT 0 CHECK (closed_to_departure IN (0, 1)),
  stop_sell INTEGER NOT NULL DEFAULT 0 CHECK (stop_sell IN (0, 1)),
  package_name TEXT,
  holiday_name TEXT,
  scope_type TEXT NOT NULL CHECK (scope_type IN ('property', 'room_type', 'room')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT,
  UNIQUE (id, property_id, tenant_id, organization_id),
  CHECK (end_date >= start_date),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (organization_id) REFERENCES organizations(id),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id)
);

CREATE INDEX IF NOT EXISTS idx_rate_restrictions_scope
  ON rate_restrictions(tenant_id, organization_id, property_id, start_date, end_date, deleted_at);

CREATE TABLE IF NOT EXISTS rate_restriction_room_types (
  rate_restriction_id TEXT NOT NULL,
  room_type_id TEXT NOT NULL,
  PRIMARY KEY (rate_restriction_id, room_type_id),
  FOREIGN KEY (rate_restriction_id) REFERENCES rate_restrictions(id) ON DELETE CASCADE,
  FOREIGN KEY (room_type_id) REFERENCES room_types(id)
);

CREATE INDEX IF NOT EXISTS idx_rate_restriction_room_types_room_type
  ON rate_restriction_room_types(room_type_id);

CREATE TABLE IF NOT EXISTS rate_restriction_rooms (
  rate_restriction_id TEXT NOT NULL,
  room_id TEXT NOT NULL,
  PRIMARY KEY (rate_restriction_id, room_id),
  FOREIGN KEY (rate_restriction_id) REFERENCES rate_restrictions(id) ON DELETE CASCADE,
  FOREIGN KEY (room_id) REFERENCES rooms(id)
);

CREATE INDEX IF NOT EXISTS idx_rate_restriction_rooms_room
  ON rate_restriction_rooms(room_id);

CREATE TABLE IF NOT EXISTS rate_exceptions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  property_id TEXT NOT NULL,
  date TEXT NOT NULL,
  scope_type TEXT NOT NULL CHECK (scope_type IN ('property', 'room_type', 'room')),
  room_type_id TEXT,
  room_id TEXT,
  amount REAL NOT NULL CHECK (amount >= 0),
  reason TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'template', 'season', 'copied_period', 'exception')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT,
  CHECK (
    (scope_type = 'property' AND room_type_id IS NULL AND room_id IS NULL)
    OR (scope_type = 'room_type' AND room_type_id IS NOT NULL AND room_id IS NULL)
    OR (scope_type = 'room' AND room_id IS NOT NULL)
  ),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (organization_id) REFERENCES organizations(id),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id),
  FOREIGN KEY (room_type_id, property_id, tenant_id, organization_id)
    REFERENCES room_types(id, property_id, tenant_id, organization_id),
  FOREIGN KEY (room_id, property_id, tenant_id, organization_id)
    REFERENCES rooms(id, property_id, tenant_id, organization_id)
);

CREATE INDEX IF NOT EXISTS idx_rate_exceptions_scope_date
  ON rate_exceptions(tenant_id, organization_id, property_id, date, scope_type, deleted_at);
CREATE INDEX IF NOT EXISTS idx_rate_exceptions_room_type
  ON rate_exceptions(room_type_id, property_id, date, deleted_at);
CREATE INDEX IF NOT EXISTS idx_rate_exceptions_room
  ON rate_exceptions(room_id, property_id, date, deleted_at);

CREATE TABLE IF NOT EXISTS rate_calendar_overrides (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  property_id TEXT NOT NULL,
  date TEXT NOT NULL,
  scope_type TEXT NOT NULL CHECK (scope_type IN ('property', 'room_type', 'room')),
  room_type_id TEXT,
  room_id TEXT,
  final_amount REAL,
  source_type TEXT NOT NULL CHECK (source_type IN ('manual', 'template', 'season', 'copied_period', 'exception')),
  source_label TEXT NOT NULL,
  metadata_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (organization_id) REFERENCES organizations(id),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id)
);

CREATE INDEX IF NOT EXISTS idx_rate_calendar_overrides_scope_date
  ON rate_calendar_overrides(tenant_id, organization_id, property_id, date, deleted_at);

CREATE TABLE IF NOT EXISTS rate_previews (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  property_id TEXT NOT NULL,
  action_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  preview_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'generated' CHECK (status IN ('generated', 'confirmed', 'expired')),
  created_by_user_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  confirmed_at TEXT,
  expires_at TEXT,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (organization_id) REFERENCES organizations(id),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id),
  FOREIGN KEY (created_by_user_id) REFERENCES users(id)
);

CREATE INDEX IF NOT EXISTS idx_rate_previews_scope
  ON rate_previews(tenant_id, organization_id, property_id, action_type, status, created_at);

CREATE TABLE IF NOT EXISTS rate_change_history (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  property_id TEXT NOT NULL,
  action_type TEXT NOT NULL,
  actor_user_id TEXT,
  actor_name TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  period_start TEXT,
  period_end TEXT,
  scope_summary TEXT NOT NULL,
  summary TEXT NOT NULL,
  metadata_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (organization_id) REFERENCES organizations(id),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id),
  FOREIGN KEY (actor_user_id) REFERENCES users(id)
);

CREATE INDEX IF NOT EXISTS idx_rate_change_history_scope
  ON rate_change_history(tenant_id, organization_id, property_id, created_at);
CREATE INDEX IF NOT EXISTS idx_rate_change_history_action
  ON rate_change_history(property_id, action_type, created_at);
