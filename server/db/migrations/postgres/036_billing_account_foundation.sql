-- Billing & Payments Core Foundation (Fase A) — Domínio A (assinatura Roomix).
--
-- `billing_accounts`: entidade RECEBÍVEL canônica da assinatura (a Inflowork
-- recebe). Consolida "quem recebe" a cobrança do SaaS. NUNCA referencia o
-- domínio de pagamentos dos hotéis (payment_gateway_connections / payment_records
-- — Domínio B).
--
-- 100% ADITIVO e REVERSÍVEL: nova tabela + UMA coluna nullable em subscriptions.
-- Nenhuma coluna/tabela existente é removida, renomeada ou sofre backfill.
-- Decisões pendentes DP-4 (CNPJ recebedor) e DP-5 (1..N entidades jurídicas):
-- colunas nullable, sem valor forçado.

CREATE TABLE IF NOT EXISTS billing_accounts (
  id              TEXT PRIMARY KEY,
  tenant_id       TEXT,
  organization_id TEXT,
  legal_name      TEXT,
  tax_id          TEXT,                         -- CNPJ recebedor (DP-4) — nullable até decisão
  currency        TEXT NOT NULL DEFAULT 'BRL',
  status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  metadata_json   JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at      TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_billing_accounts_tenant ON billing_accounts (tenant_id);

-- Ligação reversível subscription -> billing_account (referência lógica nullable;
-- sem constraint dura para máxima reversibilidade e compatibilidade PG/SQLite).
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS billing_account_id TEXT;
CREATE INDEX IF NOT EXISTS idx_subscriptions_billing_account ON subscriptions (billing_account_id);
