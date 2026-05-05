CREATE TABLE IF NOT EXISTS rate_templates (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  property_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  base_amount NUMERIC(12, 2) NOT NULL CHECK (base_amount >= 0),
  currency TEXT NOT NULL DEFAULT 'BRL',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'draft', 'archived')),
  last_used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ,
  UNIQUE (id, property_id, tenant_id, organization_id),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_rate_templates_property_name_active
  ON rate_templates(property_id, lower(name))
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_rate_templates_scope
  ON rate_templates(tenant_id, organization_id, property_id, status, deleted_at);

CREATE TABLE IF NOT EXISTS rate_applications (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  property_id TEXT NOT NULL,
  rate_template_id TEXT,
  source_type TEXT NOT NULL CHECK (source_type IN ('manual', 'template', 'season', 'copied_period', 'exception')),
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  scope_type TEXT NOT NULL CHECK (scope_type IN ('property', 'room_type', 'room')),
  default_price NUMERIC(12, 2) CHECK (default_price IS NULL OR default_price >= 0),
  preserve_exceptions BOOLEAN NOT NULL DEFAULT true,
  replace_existing BOOLEAN NOT NULL DEFAULT false,
  apply_only_empty_dates BOOLEAN NOT NULL DEFAULT false,
  include_min_nights BOOLEAN NOT NULL DEFAULT false,
  include_restrictions BOOLEAN NOT NULL DEFAULT false,
  created_by_user_id TEXT REFERENCES users(id),
  preview_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ,
  CHECK (end_date >= start_date),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id),
  FOREIGN KEY (rate_template_id, property_id, tenant_id, organization_id)
    REFERENCES rate_templates(id, property_id, tenant_id, organization_id)
);

CREATE INDEX IF NOT EXISTS idx_rate_applications_scope
  ON rate_applications(tenant_id, organization_id, property_id, start_date, end_date, deleted_at);
CREATE INDEX IF NOT EXISTS idx_rate_applications_template
  ON rate_applications(rate_template_id, property_id, deleted_at);

CREATE TABLE IF NOT EXISTS rate_application_room_types (
  rate_application_id TEXT NOT NULL REFERENCES rate_applications(id) ON DELETE CASCADE,
  room_type_id TEXT NOT NULL REFERENCES room_types(id),
  PRIMARY KEY (rate_application_id, room_type_id)
);

CREATE INDEX IF NOT EXISTS idx_rate_application_room_types_room_type
  ON rate_application_room_types(room_type_id);

CREATE TABLE IF NOT EXISTS rate_application_rooms (
  rate_application_id TEXT NOT NULL REFERENCES rate_applications(id) ON DELETE CASCADE,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  PRIMARY KEY (rate_application_id, room_id)
);

CREATE INDEX IF NOT EXISTS idx_rate_application_rooms_room
  ON rate_application_rooms(room_id);

CREATE TABLE IF NOT EXISTS rate_weekday_prices (
  id TEXT PRIMARY KEY,
  rate_application_id TEXT NOT NULL REFERENCES rate_applications(id) ON DELETE CASCADE,
  weekday INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  amount NUMERIC(12, 2) NOT NULL CHECK (amount >= 0),
  enabled BOOLEAN NOT NULL DEFAULT true,
  UNIQUE (rate_application_id, weekday)
);

CREATE INDEX IF NOT EXISTS idx_rate_weekday_prices_application
  ON rate_weekday_prices(rate_application_id, weekday, enabled);

CREATE TABLE IF NOT EXISTS seasons (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  property_id TEXT NOT NULL,
  name TEXT NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  rate_template_id TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#2563eb',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'draft', 'inactive')),
  scope_type TEXT NOT NULL CHECK (scope_type IN ('property', 'room_type', 'room')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ,
  UNIQUE (id, property_id, tenant_id, organization_id),
  CHECK (end_date >= start_date),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id),
  FOREIGN KEY (rate_template_id, property_id, tenant_id, organization_id)
    REFERENCES rate_templates(id, property_id, tenant_id, organization_id)
);

CREATE INDEX IF NOT EXISTS idx_seasons_scope
  ON seasons(tenant_id, organization_id, property_id, start_date, end_date, status, deleted_at);
CREATE INDEX IF NOT EXISTS idx_seasons_template
  ON seasons(rate_template_id, property_id, deleted_at);

CREATE TABLE IF NOT EXISTS season_room_types (
  season_id TEXT NOT NULL REFERENCES seasons(id) ON DELETE CASCADE,
  room_type_id TEXT NOT NULL REFERENCES room_types(id),
  PRIMARY KEY (season_id, room_type_id)
);

CREATE INDEX IF NOT EXISTS idx_season_room_types_room_type
  ON season_room_types(room_type_id);

CREATE TABLE IF NOT EXISTS season_rooms (
  season_id TEXT NOT NULL REFERENCES seasons(id) ON DELETE CASCADE,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  PRIMARY KEY (season_id, room_id)
);

CREATE INDEX IF NOT EXISTS idx_season_rooms_room
  ON season_rooms(room_id);

CREATE TABLE IF NOT EXISTS rate_restrictions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  property_id TEXT NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  min_nights INTEGER NOT NULL DEFAULT 1 CHECK (min_nights >= 1),
  closed_to_arrival BOOLEAN NOT NULL DEFAULT false,
  closed_to_departure BOOLEAN NOT NULL DEFAULT false,
  stop_sell BOOLEAN NOT NULL DEFAULT false,
  package_name TEXT,
  holiday_name TEXT,
  scope_type TEXT NOT NULL CHECK (scope_type IN ('property', 'room_type', 'room')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ,
  UNIQUE (id, property_id, tenant_id, organization_id),
  CHECK (end_date >= start_date),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id)
);

CREATE INDEX IF NOT EXISTS idx_rate_restrictions_scope
  ON rate_restrictions(tenant_id, organization_id, property_id, start_date, end_date, deleted_at);

CREATE TABLE IF NOT EXISTS rate_restriction_room_types (
  rate_restriction_id TEXT NOT NULL REFERENCES rate_restrictions(id) ON DELETE CASCADE,
  room_type_id TEXT NOT NULL REFERENCES room_types(id),
  PRIMARY KEY (rate_restriction_id, room_type_id)
);

CREATE INDEX IF NOT EXISTS idx_rate_restriction_room_types_room_type
  ON rate_restriction_room_types(room_type_id);

CREATE TABLE IF NOT EXISTS rate_restriction_rooms (
  rate_restriction_id TEXT NOT NULL REFERENCES rate_restrictions(id) ON DELETE CASCADE,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  PRIMARY KEY (rate_restriction_id, room_id)
);

CREATE INDEX IF NOT EXISTS idx_rate_restriction_rooms_room
  ON rate_restriction_rooms(room_id);

CREATE TABLE IF NOT EXISTS rate_exceptions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  property_id TEXT NOT NULL,
  date DATE NOT NULL,
  scope_type TEXT NOT NULL CHECK (scope_type IN ('property', 'room_type', 'room')),
  room_type_id TEXT,
  room_id TEXT,
  amount NUMERIC(12, 2) NOT NULL CHECK (amount >= 0),
  reason TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'template', 'season', 'copied_period', 'exception')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ,
  CHECK (
    (scope_type = 'property' AND room_type_id IS NULL AND room_id IS NULL)
    OR (scope_type = 'room_type' AND room_type_id IS NOT NULL AND room_id IS NULL)
    OR (scope_type = 'room' AND room_id IS NOT NULL)
  ),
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
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  property_id TEXT NOT NULL,
  date DATE NOT NULL,
  scope_type TEXT NOT NULL CHECK (scope_type IN ('property', 'room_type', 'room')),
  room_type_id TEXT,
  room_id TEXT,
  final_amount NUMERIC(12, 2),
  source_type TEXT NOT NULL CHECK (source_type IN ('manual', 'template', 'season', 'copied_period', 'exception')),
  source_label TEXT NOT NULL,
  metadata_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ,
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id)
);

CREATE INDEX IF NOT EXISTS idx_rate_calendar_overrides_scope_date
  ON rate_calendar_overrides(tenant_id, organization_id, property_id, date, deleted_at);

CREATE TABLE IF NOT EXISTS rate_previews (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  property_id TEXT NOT NULL,
  action_type TEXT NOT NULL,
  payload_json JSONB NOT NULL,
  preview_json JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'generated' CHECK (status IN ('generated', 'confirmed', 'expired')),
  created_by_user_id TEXT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  confirmed_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id)
);

CREATE INDEX IF NOT EXISTS idx_rate_previews_scope
  ON rate_previews(tenant_id, organization_id, property_id, action_type, status, created_at);

CREATE TABLE IF NOT EXISTS rate_change_history (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  property_id TEXT NOT NULL,
  action_type TEXT NOT NULL,
  actor_user_id TEXT REFERENCES users(id),
  actor_name TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  period_start DATE,
  period_end DATE,
  scope_summary TEXT NOT NULL,
  summary TEXT NOT NULL,
  metadata_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id)
);

CREATE INDEX IF NOT EXISTS idx_rate_change_history_scope
  ON rate_change_history(tenant_id, organization_id, property_id, created_at);
CREATE INDEX IF NOT EXISTS idx_rate_change_history_action
  ON rate_change_history(property_id, action_type, created_at);
