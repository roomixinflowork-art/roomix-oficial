-- Stripe Sandbox Controlled Provisioning (Fase B.2) — Domínio A (assinatura Roomix).
-- Espelho SQLite do postgres/039_stripe_plan_price_validation.sql (ADR-004).
--
-- 100% ADITIVO e REVERSÍVEL: apenas ADD COLUMN (nullable / com DEFAULT constante).
-- O runner aplica cada migration uma única vez (schema_migrations), então não é
-- necessário "IF NOT EXISTS" no ADD COLUMN (o SQLite não suporta esse modificador).
-- Sem DROP/RENAME/backfill. Não toca o Domínio B. Sem chamada de rede à Stripe.
--
-- Estende billing_plan_price_map com os ESPERADOS declarados pelo operador
-- (moeda/valor/intervalo) + estado de validação contra o Stripe Price sandbox.

ALTER TABLE billing_plan_price_map ADD COLUMN expected_currency TEXT;
ALTER TABLE billing_plan_price_map ADD COLUMN expected_unit_amount_cents INTEGER;
ALTER TABLE billing_plan_price_map ADD COLUMN expected_interval TEXT
  CHECK (expected_interval IS NULL OR expected_interval IN ('month', 'year'));
ALTER TABLE billing_plan_price_map ADD COLUMN last_validated_at TEXT;
ALTER TABLE billing_plan_price_map ADD COLUMN validation_status TEXT NOT NULL DEFAULT 'pending'
  CHECK (validation_status IN ('pending', 'valid', 'divergent', 'missing', 'livemode_rejected'));
ALTER TABLE billing_plan_price_map ADD COLUMN validation_note TEXT;
