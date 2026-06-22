-- Billing & Payments Core Foundation (Fase A) — Domínio A (assinatura Roomix).
--
-- (1) Rastreabilidade reversível invoice -> subscription: coluna nullable
--     `subscriptions_id` em billing_invoices (DP-7 / Risco R1). Hoje não há
--     relação formal; esta é a abordagem MAIS REVERSÍVEL (nullable, sem backfill).
-- (2) `invoice_lines`: quebra do valor da fatura (plano + add-ons + ajustes),
--     com snapshot de descrição/valor por linha (regra de fatura: snapshot estável).
--
-- 100% ADITIVO. Nenhuma remoção/rename. Não toca o Domínio B.

ALTER TABLE billing_invoices ADD COLUMN IF NOT EXISTS subscription_id TEXT;
CREATE INDEX IF NOT EXISTS idx_billing_invoices_subscription ON billing_invoices (subscription_id);

CREATE TABLE IF NOT EXISTS invoice_lines (
  id              TEXT PRIMARY KEY,
  invoice_id      TEXT NOT NULL,                 -- referência lógica -> billing_invoices(id)
  tenant_id       TEXT NOT NULL,
  organization_id TEXT,
  property_id     TEXT,
  kind            TEXT NOT NULL DEFAULT 'plan' CHECK (kind IN ('plan', 'addon', 'adjustment', 'discount')),
  description     TEXT NOT NULL,                 -- snapshot legível
  quantity        NUMERIC(12, 2) NOT NULL DEFAULT 1,
  unit_amount     NUMERIC(12, 2) NOT NULL DEFAULT 0,
  amount          NUMERIC(12, 2) NOT NULL DEFAULT 0,
  currency        TEXT NOT NULL DEFAULT 'BRL',
  metadata_json   JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_invoice_lines_invoice ON invoice_lines (invoice_id);
CREATE INDEX IF NOT EXISTS idx_invoice_lines_tenant ON invoice_lines (tenant_id);
