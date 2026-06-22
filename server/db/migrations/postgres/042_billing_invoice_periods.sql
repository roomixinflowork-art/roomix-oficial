-- Billing Monthly Invoice Scheduler (Incremento I4) — Domínio A (assinatura Roomix).
--
-- Idempotência POR PERÍODO do scheduler de fatura mensal. Garante que, para uma
-- mesma (subscription, competência), exista NO MÁXIMO uma fatura interna — mesmo
-- sob retry de cron ou execução em múltiplas instâncias. A chave natural é a
-- competência canônica `period_key` (ex.: '2026-06') derivada de forma estável.
--
-- Por que tabela auxiliar (e não UNIQUE direto em billing_invoices):
--   • billing_invoices não tem hoje uma coluna de competência; adicionar UNIQUE
--     ali exigiria nova coluna + backfill (não-reversível e arriscado).
--   • A tabela auxiliar é 100% ADITIVA, sem DROP/RENAME/backfill, e o UNIQUE
--     (subscription_id, period_key) é a barreira de duplicidade atômica.
--   • Mantém a relação reversível invoice -> período sem tocar o schema existente.
--
-- 100% IF NOT EXISTS. Sem FK destrutiva ao core (referência lógica). NUNCA
-- referencia o Domínio B (payment_gateway_connections / payment_records /
-- payment_webhook_events / Mercado Pago / Infinite Pay).

CREATE TABLE IF NOT EXISTS billing_invoice_periods (
  id              TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL,                 -- id lógico da assinatura (Domínio A)
  period_key      TEXT NOT NULL,                 -- competência canônica (ex.: '2026-06')
  invoice_id      TEXT NOT NULL,                 -- referência lógica -> billing_invoices(id)
  tenant_id       TEXT,
  organization_id TEXT,
  property_id     TEXT,
  amount          NUMERIC(12, 2) NOT NULL DEFAULT 0,  -- snapshot do valor faturado
  currency        TEXT NOT NULL DEFAULT 'BRL',        -- snapshot da moeda
  provider        TEXT NOT NULL DEFAULT 'manual',     -- método/intenção de cobrança selecionado
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Barreira de idempotência: uma fatura por (assinatura, competência).
CREATE UNIQUE INDEX IF NOT EXISTS ux_billing_invoice_periods_subscription_period
  ON billing_invoice_periods (subscription_id, period_key);

-- Lookup reverso (auditoria/observabilidade) por fatura emitida.
CREATE INDEX IF NOT EXISTS idx_billing_invoice_periods_invoice
  ON billing_invoice_periods (invoice_id);
