-- Channel Manager INBOUND persistence.
--
-- Two paired tables that promote the in-memory mapping + ledger from the
-- previous sprint to first-class persistence. The goal is restart-safe
-- idempotency and an auditable record of every inbound event, without
-- changing the public webhook contract.
--
-- 1) channel_manager_inbound_room_mappings — admin-managed mapping from
--    (channel, external_listing_id) to internal room_id. STRICT scope:
--    UNIQUE (tenant_id, property_id, channel, external_listing_id) WHERE
--    active. Reactivation is allowed (UPDATE active=true).
--
-- 2) channel_manager_inbound_events — append-only log of every webhook
--    delivery. UNIQUE on (tenant_id, property_id, channel,
--    external_reservation_id) so replays return the stored outcome
--    without creating a duplicate reservation or incident. payload_hash
--    is the SHA-256 of the raw body — no PII columns; sanitized metadata
--    only.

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
  active BOOLEAN NOT NULL DEFAULT true,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by_user_id TEXT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deactivated_at TIMESTAMPTZ,
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_cm_inbound_mappings_active_unique
  ON channel_manager_inbound_room_mappings(tenant_id, property_id, channel, external_listing_id)
  WHERE active = true;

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
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ,
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id)
);

-- Idempotency: replay of the same external reservation in the same
-- (tenant, property, channel) returns the stored outcome.
CREATE UNIQUE INDEX IF NOT EXISTS idx_cm_inbound_events_idempotency_unique
  ON channel_manager_inbound_events(idempotency_key);

CREATE INDEX IF NOT EXISTS idx_cm_inbound_events_property_scope
  ON channel_manager_inbound_events(tenant_id, organization_id, property_id, received_at DESC);

-- Pending mapping-missing events surface in the operator UI as
-- "Reserva externa não processada".
CREATE INDEX IF NOT EXISTS idx_cm_inbound_events_pending_mapping
  ON channel_manager_inbound_events(tenant_id, property_id, outcome, received_at DESC)
  WHERE outcome = 'mapping_missing' AND resolved_at IS NULL;
