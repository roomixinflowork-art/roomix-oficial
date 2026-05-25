-- Overbooking incidents table — persistent record of conflicts that the
-- backend `ensureNoReservationConflict` rejected (409) but which an operator
-- must still see and resolve. Typical source: OTA inbound (Booking/Airbnb)
-- delivering a reservation for a period already held by an existing
-- reservation or operational block.
--
-- Scope: every row carries (tenant_id, organization_id, property_id) and the
-- FK composite enforces that the property belongs to the same tenant. Indexes
-- support per-property listing (the operator dashboard) and idempotent OTA
-- intake (same externalReservationId on retry must not create duplicates).
--
-- NO RESERVATION RECORDS ARE TOUCHED HERE. The existing reservations table is
-- the source of truth for what holds the dates; this table only records the
-- side-effect (operator-visible incident) of an OTA conflict.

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
  check_in_date DATE NOT NULL,
  check_out_date DATE NOT NULL,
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
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ,
  CHECK (check_out_date > check_in_date),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id)
);

-- Idempotency: same OTA payload (channel + external id) on retry must reuse
-- the same incident row instead of creating duplicates.
CREATE UNIQUE INDEX IF NOT EXISTS idx_overbooking_incidents_external_unique
  ON overbooking_incidents(tenant_id, property_id, source_channel, external_reservation_id)
  WHERE external_reservation_id IS NOT NULL;

-- Operator dashboard: list incidents for the active property by status.
CREATE INDEX IF NOT EXISTS idx_overbooking_incidents_property_scope
  ON overbooking_incidents(tenant_id, organization_id, property_id, status, created_at DESC);

-- Map overlay lookup: "does this room/period have an open incident?".
CREATE INDEX IF NOT EXISTS idx_overbooking_incidents_room_window
  ON overbooking_incidents(tenant_id, property_id, room_id, check_in_date, check_out_date);
