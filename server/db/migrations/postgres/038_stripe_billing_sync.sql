-- Stripe Sandbox Subscription Sync (Fase B.1) — Domínio A (assinatura Roomix).
--
-- Persistência MÍNIMA, genérica e ADITIVA para sincronizar provedores externos
-- de assinatura (Stripe sandbox agora; BTG no futuro) SEM reabrir o schema do
-- Domínio A (ADR-002, Decisão 1). 100% IF NOT EXISTS; sem DROP/RENAME/backfill;
-- sem FK ao core para manter reversibilidade. NUNCA referencia o Domínio B
-- (payment_gateway_connections / payment_records / payment_webhook_events /
-- Mercado Pago / Infinite Pay).
--
-- (1) billing_external_refs  — mapeamento genérico interno <-> objeto externo.
-- (2) billing_external_events — envelope SANITIZADO de evento de webhook.
--     NUNCA grava corpo bruto: só payload_hash + erro sanitizado (ADR-002, Decisão 2).
-- (3) billing_plan_price_map — plano Roomix -> Stripe Price ID, restrito a sandbox
--     (DP-B6), explícito e auditável; nunca hardcoded em código.

CREATE TABLE IF NOT EXISTS billing_external_refs (
  id                   TEXT PRIMARY KEY,
  provider             TEXT NOT NULL,             -- 'stripe' (Domínio A); futuro 'btg'
  environment          TEXT NOT NULL DEFAULT 'sandbox' CHECK (environment IN ('sandbox', 'production')),
  internal_type        TEXT NOT NULL CHECK (internal_type IN ('billing_account', 'subscription', 'billing_invoice')),
  internal_id          TEXT NOT NULL,             -- id lógico no Domínio A (sem FK destrutiva)
  external_object_type TEXT NOT NULL,             -- 'customer' | 'subscription' | 'invoice'
  external_object_id   TEXT NOT NULL,             -- id no provedor (ex.: cus_..., sub_..., in_...)
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Um objeto externo mapeia para no máximo um vínculo por provedor+ambiente.
CREATE UNIQUE INDEX IF NOT EXISTS ux_billing_external_refs_external
  ON billing_external_refs (provider, environment, external_object_type, external_object_id);

-- Lookups por entidade interna (billing_account/subscription/invoice).
CREATE INDEX IF NOT EXISTS idx_billing_external_refs_internal
  ON billing_external_refs (provider, environment, internal_type, internal_id);

CREATE TABLE IF NOT EXISTS billing_external_events (
  id                TEXT PRIMARY KEY,
  provider          TEXT NOT NULL,
  environment       TEXT NOT NULL DEFAULT 'sandbox' CHECK (environment IN ('sandbox', 'production')),
  external_event_id TEXT NOT NULL,                -- id do evento no provedor (ex.: evt_...)
  type              TEXT NOT NULL,                -- tipo do evento (ex.: invoice.paid)
  received_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  processing_state  TEXT NOT NULL DEFAULT 'received'
    CHECK (processing_state IN ('received', 'processed', 'ignored', 'unresolved', 'failed')),
  external_ref_min  TEXT,                          -- referência externa mínima (ex.: in_... ou sub_...)
  payload_hash      TEXT NOT NULL,                 -- sha256 do corpo bruto; NUNCA o corpo
  sanitized_error   TEXT,                          -- erro sanitizado (sem PII/segredo), quando houver
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Dedup inbound: um evento externo é registrado uma única vez por provedor+ambiente.
CREATE UNIQUE INDEX IF NOT EXISTS ux_billing_external_events_event
  ON billing_external_events (provider, environment, external_event_id);

-- Varredura de pendências (unresolved/failed) para reprocesso/auditoria.
CREATE INDEX IF NOT EXISTS idx_billing_external_events_state
  ON billing_external_events (provider, environment, processing_state, received_at);

CREATE TABLE IF NOT EXISTS billing_plan_price_map (
  id                TEXT PRIMARY KEY,
  plan_code         TEXT NOT NULL,                 -- código de plano Roomix (ex.: 'starter')
  provider          TEXT NOT NULL,
  environment       TEXT NOT NULL DEFAULT 'sandbox' CHECK (environment IN ('sandbox', 'production')),
  external_price_id TEXT NOT NULL,                 -- Stripe Price ID (sandbox)
  active            BOOLEAN NOT NULL DEFAULT TRUE,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Um plano mapeia para no máximo um price por provedor+ambiente.
CREATE UNIQUE INDEX IF NOT EXISTS ux_billing_plan_price_map_plan
  ON billing_plan_price_map (plan_code, provider, environment);
