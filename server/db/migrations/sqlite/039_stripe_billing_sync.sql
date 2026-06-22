-- Stripe Sandbox Subscription Sync (Fase B.1) — Domínio A (assinatura Roomix).
-- Espelho SQLite do postgres/038_stripe_billing_sync.sql.
-- 100% ADITIVO e REVERSÍVEL. Sem corpo bruto de webhook. Não toca o Domínio B.

CREATE TABLE IF NOT EXISTS billing_external_refs (
  id                   TEXT PRIMARY KEY,
  provider             TEXT NOT NULL,
  environment          TEXT NOT NULL DEFAULT 'sandbox' CHECK (environment IN ('sandbox', 'production')),
  internal_type        TEXT NOT NULL CHECK (internal_type IN ('billing_account', 'subscription', 'billing_invoice')),
  internal_id          TEXT NOT NULL,
  external_object_type TEXT NOT NULL,
  external_object_id   TEXT NOT NULL,
  created_at           TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_billing_external_refs_external
  ON billing_external_refs (provider, environment, external_object_type, external_object_id);

CREATE INDEX IF NOT EXISTS idx_billing_external_refs_internal
  ON billing_external_refs (provider, environment, internal_type, internal_id);

CREATE TABLE IF NOT EXISTS billing_external_events (
  id                TEXT PRIMARY KEY,
  provider          TEXT NOT NULL,
  environment       TEXT NOT NULL DEFAULT 'sandbox' CHECK (environment IN ('sandbox', 'production')),
  external_event_id TEXT NOT NULL,
  type              TEXT NOT NULL,
  received_at       TEXT NOT NULL DEFAULT (datetime('now')),
  processing_state  TEXT NOT NULL DEFAULT 'received'
    CHECK (processing_state IN ('received', 'processed', 'ignored', 'unresolved', 'failed')),
  external_ref_min  TEXT,
  payload_hash      TEXT NOT NULL,
  sanitized_error   TEXT,
  created_at        TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_billing_external_events_event
  ON billing_external_events (provider, environment, external_event_id);

CREATE INDEX IF NOT EXISTS idx_billing_external_events_state
  ON billing_external_events (provider, environment, processing_state, received_at);

CREATE TABLE IF NOT EXISTS billing_plan_price_map (
  id                TEXT PRIMARY KEY,
  plan_code         TEXT NOT NULL,
  provider          TEXT NOT NULL,
  environment       TEXT NOT NULL DEFAULT 'sandbox' CHECK (environment IN ('sandbox', 'production')),
  external_price_id TEXT NOT NULL,
  active            INTEGER NOT NULL DEFAULT 1,
  created_at        TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_billing_plan_price_map_plan
  ON billing_plan_price_map (plan_code, provider, environment);
