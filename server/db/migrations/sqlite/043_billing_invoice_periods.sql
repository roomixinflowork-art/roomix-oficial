-- Billing Monthly Invoice Scheduler (Incremento I4) — Domínio A (assinatura Roomix).
--
-- Espelho SQLite da migration Postgres 042_billing_invoice_periods.sql.
-- Idempotência POR PERÍODO do scheduler de fatura mensal: garante NO MÁXIMO uma
-- fatura interna por (subscription, competência), mesmo sob retry de cron ou
-- execução em múltiplas instâncias.
--
-- 100% ADITIVO (IF NOT EXISTS). Sem DROP/RENAME/backfill. Sem FK destrutiva ao
-- core (referência lógica). NUNCA referencia o Domínio B.

CREATE TABLE IF NOT EXISTS billing_invoice_periods (
  id              TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL,                 -- id lógico da assinatura (Domínio A)
  period_key      TEXT NOT NULL,                 -- competência canônica (ex.: '2026-06')
  invoice_id      TEXT NOT NULL,                 -- referência lógica -> billing_invoices(id)
  tenant_id       TEXT,
  organization_id TEXT,
  property_id     TEXT,
  amount          REAL NOT NULL DEFAULT 0,       -- snapshot do valor faturado
  currency        TEXT NOT NULL DEFAULT 'BRL',   -- snapshot da moeda
  provider        TEXT NOT NULL DEFAULT 'manual',-- método/intenção de cobrança selecionado
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Barreira de idempotência: uma fatura por (assinatura, competência).
CREATE UNIQUE INDEX IF NOT EXISTS ux_billing_invoice_periods_subscription_period
  ON billing_invoice_periods (subscription_id, period_key);

-- Lookup reverso (auditoria/observabilidade) por fatura emitida.
CREATE INDEX IF NOT EXISTS idx_billing_invoice_periods_invoice
  ON billing_invoice_periods (invoice_id);
