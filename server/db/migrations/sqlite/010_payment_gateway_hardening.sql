ALTER TABLE payment_gateway_connections
  ADD COLUMN secrets_encrypted TEXT;

ALTER TABLE payment_records
  ADD COLUMN external_reference TEXT;

UPDATE payment_records
SET external_reference = internal_reference
WHERE external_reference IS NULL;

PRAGMA foreign_keys = OFF;

CREATE TABLE payment_records_new (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  property_id TEXT NOT NULL,
  reservation_id TEXT,
  service_id TEXT,
  gateway_provider TEXT NOT NULL,
  gateway_connection_id TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'reservation' CHECK (type IN ('reservation', 'direct_booking', 'service', 'manual', 'deposit', 'balance')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled', 'refunded', 'expired', 'failed', 'in_process', 'in_mediation')),
  amount REAL NOT NULL,
  currency TEXT NOT NULL DEFAULT 'BRL',
  description TEXT,
  internal_reference TEXT,
  external_reference TEXT,
  external_payment_id TEXT,
  external_order_id TEXT,
  payment_url TEXT,
  receipt_url TEXT,
  payment_method TEXT,
  installments INTEGER DEFAULT 1,
  raw_provider_status TEXT,
  provider_payload_json TEXT NOT NULL DEFAULT '{}',
  paid_at TEXT,
  expires_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (gateway_connection_id) REFERENCES payment_gateway_connections(id)
);

INSERT INTO payment_records_new (
  id, tenant_id, organization_id, property_id, reservation_id, service_id,
  gateway_provider, gateway_connection_id, type, status, amount, currency,
  description, internal_reference, external_reference, external_payment_id,
  external_order_id, payment_url, receipt_url, payment_method, installments,
  raw_provider_status, provider_payload_json, paid_at, expires_at, created_at, updated_at
)
SELECT
  id, tenant_id, organization_id, property_id, reservation_id, service_id,
  gateway_provider, gateway_connection_id, type, status, amount, currency,
  description, internal_reference, external_reference, external_payment_id,
  external_order_id, payment_url, receipt_url, payment_method, installments,
  raw_provider_status, provider_payload_json, paid_at, expires_at, created_at, updated_at
FROM payment_records;

DROP TABLE payment_records;
ALTER TABLE payment_records_new RENAME TO payment_records;

CREATE TABLE payment_webhook_events_new (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  property_id TEXT,
  payment_record_id TEXT,
  external_event_id TEXT,
  event_type TEXT,
  signature_valid INTEGER NOT NULL DEFAULT 1,
  payload_json TEXT NOT NULL DEFAULT '{}',
  processed_at TEXT,
  processing_status TEXT NOT NULL DEFAULT 'received' CHECK (processing_status IN ('received', 'processed', 'ignored', 'failed', 'duplicate')),
  error_message TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (payment_record_id) REFERENCES payment_records(id)
);

INSERT INTO payment_webhook_events_new (
  id, provider, property_id, payment_record_id, external_event_id, event_type,
  signature_valid, payload_json, processed_at, processing_status, error_message, created_at
)
SELECT
  id, provider, property_id, payment_record_id, external_event_id, event_type,
  signature_valid, payload_json, processed_at, processing_status, error_message, created_at
FROM payment_webhook_events;

DROP TABLE payment_webhook_events;
ALTER TABLE payment_webhook_events_new RENAME TO payment_webhook_events;

PRAGMA foreign_keys = ON;

CREATE INDEX IF NOT EXISTS idx_pr_property_status
  ON payment_records(property_id, status);

CREATE INDEX IF NOT EXISTS idx_pr_reservation
  ON payment_records(reservation_id);

CREATE INDEX IF NOT EXISTS idx_pr_external_payment
  ON payment_records(external_payment_id);

CREATE INDEX IF NOT EXISTS idx_pr_tenant
  ON payment_records(tenant_id, organization_id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_pr_provider_external_payment_unique
  ON payment_records(gateway_provider, external_payment_id)
  WHERE external_payment_id IS NOT NULL AND external_payment_id != '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_pr_provider_external_reference_unique
  ON payment_records(gateway_provider, external_reference)
  WHERE external_reference IS NOT NULL AND external_reference != '';

CREATE INDEX IF NOT EXISTS idx_pwe_payment_record
  ON payment_webhook_events(payment_record_id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_pwe_provider_event_unique
  ON payment_webhook_events(provider, external_event_id)
  WHERE external_event_id IS NOT NULL AND external_event_id != '';
