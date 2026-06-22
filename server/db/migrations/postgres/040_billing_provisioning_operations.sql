-- Stripe Sandbox Approval/Audit Boundary (Fase B.3) — Domínio A (assinatura Roomix).
--
-- ADR-007 (billing_provisioning_operations + auditoria persistente obrigatória).
-- Persistência ADITIVA e durável para idempotência por COMANDO (não por aprovação)
-- e máquina de estados da futura execução externa (B.4) + recuperação.
--
-- 100% IF NOT EXISTS; sem DROP/RENAME/backfill; sem FK destrutiva ao core.
-- Chave natural: a idempotency key determinística (provider+environment+key).
-- NUNCA referencia o Domínio B (payment_gateway_connections / payment_records /
-- payment_webhook_events / Mercado Pago / Infinite Pay). NUNCA grava segredo/PII/
-- payload; apenas ids lógicos e erro sanitizado.

CREATE TABLE IF NOT EXISTS billing_provisioning_operations (
  id                   TEXT PRIMARY KEY,
  idempotency_key      TEXT NOT NULL,             -- determinística (buildIdempotencyKey)
  provider             TEXT NOT NULL,             -- 'stripe' (Domínio A)
  environment          TEXT NOT NULL DEFAULT 'sandbox' CHECK (environment IN ('sandbox', 'production')),
  operation_type       TEXT NOT NULL CHECK (operation_type IN ('create_customer', 'create_subscription')),
  approval_request_id  TEXT NOT NULL,             -- approval_requests.id (sem FK destrutiva)
  billing_account_id   TEXT NOT NULL,             -- id lógico do Domínio A
  subscription_id      TEXT,                      -- id lógico (apenas create_subscription)
  plan_code            TEXT,
  state                TEXT NOT NULL DEFAULT 'requested'
    CHECK (state IN (
      'requested',
      'approval_validated',
      'audit_recorded',
      'ready_for_external_execution',
      'external_succeeded',
      'external_failed_retryable',
      'external_failed_final',
      'persistence_recovery_required',
      'cancelled'
    )),
  attempt              INTEGER NOT NULL DEFAULT 0,
  external_object_type TEXT,                      -- 'customer' | 'subscription' (preenchido na B.4)
  external_object_id   TEXT,                      -- id no provedor (cus_.../sub_...) — preenchido na B.4
  sanitized_error      TEXT,                      -- erro sanitizado (sem PII/segredo)
  correlation_id       TEXT,
  requested_by         TEXT,                      -- ator lógico (sem PII)
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Uma operação por comando lógico => retry idempotente sem duplicar no Stripe.
CREATE UNIQUE INDEX IF NOT EXISTS ux_billing_provisioning_operations_idem
  ON billing_provisioning_operations (provider, environment, idempotency_key);

-- Lookups por aprovação (auditoria/anti-replay).
CREATE INDEX IF NOT EXISTS idx_billing_provisioning_operations_approval
  ON billing_provisioning_operations (approval_request_id);

-- Varredura por estado (recuperação/observabilidade).
CREATE INDEX IF NOT EXISTS idx_billing_provisioning_operations_state
  ON billing_provisioning_operations (provider, environment, state);
