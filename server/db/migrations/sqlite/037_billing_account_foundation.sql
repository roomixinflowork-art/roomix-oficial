-- Billing & Payments Core Foundation (Fase A) — Domínio A (assinatura Roomix).
-- Espelho SQLite do postgres/036_billing_account_foundation.sql (dev/QA).
-- 100% ADITIVO e REVERSÍVEL. Não toca o Domínio B (pagamentos dos hotéis).
-- Nota de compatibilidade: SQLite não tem ALTER ... ADD COLUMN IF NOT EXISTS; o
-- runner aplica cada migration uma única vez (tabela schema_migrations), então a
-- coluna é adicionada exatamente uma vez.

CREATE TABLE IF NOT EXISTS billing_accounts (
  id              TEXT PRIMARY KEY,
  tenant_id       TEXT,
  organization_id TEXT,
  legal_name      TEXT,
  tax_id          TEXT,                         -- CNPJ recebedor (DP-4) — nullable até decisão
  currency        TEXT NOT NULL DEFAULT 'BRL',
  status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  metadata_json   TEXT NOT NULL DEFAULT '{}',
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at      TEXT
);

CREATE INDEX IF NOT EXISTS idx_billing_accounts_tenant ON billing_accounts (tenant_id);

ALTER TABLE subscriptions ADD COLUMN billing_account_id TEXT;
CREATE INDEX IF NOT EXISTS idx_subscriptions_billing_account ON subscriptions (billing_account_id);
