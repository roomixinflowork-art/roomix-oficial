CREATE TABLE IF NOT EXISTS communication_events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  property_id TEXT NOT NULL,
  reservation_id TEXT,
  event_type TEXT NOT NULL CHECK (
    event_type IN (
      'reservation.created',
      'reservation.confirmed',
      'reservation.cancelled',
      'reservation.payment_pending',
      'reservation.payment_confirmed',
      'reservation.payment_timeout',
      'reservation.checkin_due',
      'reservation.checked_in',
      'reservation.checkout_due',
      'reservation.checked_out',
      'reservation.no_show',
      'room.cleaning_required',
      'room.cleaning_completed'
    )
  ),
  source TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (organization_id) REFERENCES organizations(id),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id)
);

CREATE INDEX IF NOT EXISTS idx_communication_events_scope
  ON communication_events(tenant_id, organization_id, property_id, event_type, created_at);

CREATE TABLE IF NOT EXISTS communication_templates (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  property_id TEXT NOT NULL,
  title TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'other',
  event_type TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'pt-BR',
  subject TEXT,
  body TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  variables_json TEXT NOT NULL DEFAULT '[]',
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  created_by_user_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (organization_id) REFERENCES organizations(id),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id)
);

CREATE INDEX IF NOT EXISTS idx_communication_templates_scope
  ON communication_templates(tenant_id, organization_id, property_id, active, deleted_at);
CREATE INDEX IF NOT EXISTS idx_communication_templates_event
  ON communication_templates(property_id, event_type, active, deleted_at);

CREATE TABLE IF NOT EXISTS communication_automation_rules (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  property_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('in_app', 'email', 'whatsapp_future', 'push_future')),
  template_id TEXT,
  recipient_type TEXT NOT NULL CHECK (recipient_type IN ('guest', 'property_staff', 'owner', 'manager')),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  delay_minutes INTEGER NOT NULL DEFAULT 0 CHECK (delay_minutes >= 0),
  conditions_json TEXT NOT NULL DEFAULT '{}',
  created_by_user_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (organization_id) REFERENCES organizations(id),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id)
);

CREATE INDEX IF NOT EXISTS idx_communication_rules_scope
  ON communication_automation_rules(tenant_id, organization_id, property_id, event_type, active, deleted_at);

CREATE TABLE IF NOT EXISTS communication_notifications (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  property_id TEXT NOT NULL,
  reservation_id TEXT,
  event_type TEXT NOT NULL,
  source TEXT,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  link_url TEXT,
  recipient_type TEXT NOT NULL DEFAULT 'property_staff',
  metadata_json TEXT NOT NULL DEFAULT '{}',
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (organization_id) REFERENCES organizations(id),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id)
);

CREATE INDEX IF NOT EXISTS idx_communication_notifications_scope
  ON communication_notifications(tenant_id, organization_id, property_id, created_at);
CREATE INDEX IF NOT EXISTS idx_communication_notifications_reservation
  ON communication_notifications(property_id, reservation_id, event_type);

CREATE TABLE IF NOT EXISTS communication_outbox (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  property_id TEXT NOT NULL,
  reservation_id TEXT,
  event_type TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('in_app', 'email', 'whatsapp_future', 'push_future')),
  recipient_type TEXT NOT NULL CHECK (recipient_type IN ('guest', 'property_staff', 'owner', 'manager')),
  recipient_email TEXT,
  recipient_phone TEXT,
  template_id TEXT,
  subject TEXT,
  body_rendered TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'ready', 'sent', 'failed', 'skipped', 'disabled', 'disabled_provider')),
  scheduled_at TEXT NOT NULL,
  sent_at TEXT,
  failed_reason TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (organization_id) REFERENCES organizations(id),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id)
);

CREATE INDEX IF NOT EXISTS idx_communication_outbox_scope
  ON communication_outbox(tenant_id, organization_id, property_id, status, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_communication_outbox_reservation
  ON communication_outbox(property_id, reservation_id, event_type, channel);

CREATE TABLE IF NOT EXISTS communication_notification_preferences (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  property_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  sound_enabled INTEGER NOT NULL DEFAULT 1 CHECK (sound_enabled IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(property_id, user_id),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (organization_id) REFERENCES organizations(id),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id)
);
