-- Stripe Sandbox Controlled Provisioning (Fase B.2) — Domínio A (assinatura Roomix).
--
-- ADR-004: estende billing_plan_price_map com os VALORES ESPERADOS declarados
-- pelo operador (moeda/valor/intervalo) + estado de validação contra o Stripe
-- Price sandbox. O Roomix continua a fonte de verdade comercial: o "esperado" é
-- decisão humana aprovada, e o Stripe é conferido contra ela — nunca o contrário.
--
-- 100% ADITIVO e REVERSÍVEL: apenas ADD COLUMN (nullable / com DEFAULT). Sem
-- DROP/RENAME/backfill; sem FK destrutiva. Rollback = dropar estas colunas (não
-- há dado comercial — só metadados de mapeamento/validação).
--
-- Domínio A apenas. NUNCA referencia o Domínio B (payment_gateway_connections /
-- payment_records / payment_webhook_events / Mercado Pago / Infinite Pay).
-- Sandbox-only; esta migration NÃO faz nenhuma chamada de rede à Stripe.

ALTER TABLE billing_plan_price_map
  ADD COLUMN IF NOT EXISTS expected_currency TEXT;

ALTER TABLE billing_plan_price_map
  ADD COLUMN IF NOT EXISTS expected_unit_amount_cents BIGINT;

ALTER TABLE billing_plan_price_map
  ADD COLUMN IF NOT EXISTS expected_interval TEXT
  CHECK (expected_interval IS NULL OR expected_interval IN ('month', 'year'));

ALTER TABLE billing_plan_price_map
  ADD COLUMN IF NOT EXISTS last_validated_at TIMESTAMPTZ;

ALTER TABLE billing_plan_price_map
  ADD COLUMN IF NOT EXISTS validation_status TEXT NOT NULL DEFAULT 'pending'
  CHECK (validation_status IN ('pending', 'valid', 'divergent', 'missing', 'livemode_rejected'));

ALTER TABLE billing_plan_price_map
  ADD COLUMN IF NOT EXISTS validation_note TEXT;
