-- Stripe Sandbox Approval/Audit Boundary (Fase B.3) — Domínio A (assinatura Roomix).
-- ADR-007. Espelho SQLite do postgres/040_billing_provisioning_operations.sql.
-- 100% ADITIVO e REVERSÍVEL. Sem segredo/PII/payload. Não toca o Domínio B.

CREATE TABLE IF NOT EXISTS billing_provisioning_operations (
  id                   TEXT PRIMARY KEY,
  idempotency_key      TEXT NOT NULL,
  provider             TEXT NOT NULL,
  environment          TEXT NOT NULL DEFAULT 'sandbox' CHECK (environment IN ('sandbox', 'production')),
  operation_type       TEXT NOT NULL CHECK (operation_type IN ('create_customer', 'create_subscription')),
  approval_request_id  TEXT NOT NULL,
  billing_account_id   TEXT NOT NULL,
  subscription_id      TEXT,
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
  external_object_type TEXT,
  external_object_id   TEXT,
  sanitized_error      TEXT,
  correlation_id       TEXT,
  requested_by         TEXT,
  created_at           TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at           TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_billing_provisioning_operations_idem
  ON billing_provisioning_operations (provider, environment, idempotency_key);

CREATE INDEX IF NOT EXISTS idx_billing_provisioning_operations_approval
  ON billing_provisioning_operations (approval_request_id);

CREATE INDEX IF NOT EXISTS idx_billing_provisioning_operations_state
  ON billing_provisioning_operations (provider, environment, state);
