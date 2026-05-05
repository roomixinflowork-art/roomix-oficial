CREATE TABLE IF NOT EXISTS payment_gateway_connections (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  property_id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('mercado_pago', 'infinitepay')),
  status TEXT NOT NULL DEFAULT 'disconnected' CHECK (status IN ('disconnected', 'connected', 'error', 'expired')),
  mode TEXT NOT NULL DEFAULT 'sandbox' CHECK (mode IN ('sandbox', 'production')),
  display_name TEXT,
  external_account_id TEXT,
  access_token_encrypted TEXT,
  refresh_token_encrypted TEXT,
  public_key_encrypted TEXT,
  provider_metadata_json TEXT NOT NULL DEFAULT '{}',
  last_connected_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(property_id, provider)
);

CREATE INDEX IF NOT EXISTS idx_pgc_property_provider
  ON payment_gateway_connections(property_id, provider);

CREATE INDEX IF NOT EXISTS idx_pgc_tenant
  ON payment_gateway_connections(tenant_id, organization_id);

CREATE TABLE IF NOT EXISTS payment_records (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  property_id TEXT NOT NULL,
  reservation_id TEXT,
  service_id TEXT,
  gateway_provider TEXT NOT NULL,
  gateway_connection_id TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'reservation' CHECK (type IN ('reservation', 'service', 'manual', 'deposit', 'balance')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled', 'refunded', 'expired', 'failed')),
  amount REAL NOT NULL,
  currency TEXT NOT NULL DEFAULT 'BRL',
  description TEXT,
  internal_reference TEXT,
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

CREATE INDEX IF NOT EXISTS idx_pr_property_status
  ON payment_records(property_id, status);

CREATE INDEX IF NOT EXISTS idx_pr_reservation
  ON payment_records(reservation_id);

CREATE INDEX IF NOT EXISTS idx_pr_external_payment
  ON payment_records(external_payment_id);

CREATE INDEX IF NOT EXISTS idx_pr_tenant
  ON payment_records(tenant_id, organization_id);

CREATE TABLE IF NOT EXISTS payment_webhook_events (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  property_id TEXT,
  payment_record_id TEXT,
  external_event_id TEXT,
  event_type TEXT,
  signature_valid INTEGER NOT NULL DEFAULT 1,
  payload_json TEXT NOT NULL DEFAULT '{}',
  processed_at TEXT,
  processing_status TEXT NOT NULL DEFAULT 'received' CHECK (processing_status IN ('received', 'processed', 'ignored', 'failed')),
  error_message TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (payment_record_id) REFERENCES payment_records(id)
);

CREATE INDEX IF NOT EXISTS idx_pwe_provider_event
  ON payment_webhook_events(provider, external_event_id);

CREATE INDEX IF NOT EXISTS idx_pwe_payment_record
  ON payment_webhook_events(payment_record_id);
