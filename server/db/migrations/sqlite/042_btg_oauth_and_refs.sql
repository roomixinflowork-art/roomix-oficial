-- Roomix Billing & Payments Production Delivery (006) — Incremento I3.
-- BTG Pactual — Domínio A (assinatura Roomix). GREENFIELD.
-- Espelho SQLite do postgres/041_btg_oauth_and_refs.sql.
--
-- §10 (CAPABILITY-DETECTION): OAuth STANDARDS-BASED (RFC 6749 + RFC 7636 PKCE)
-- real e config-driven; capacidades de cobrança (Pix dinâmico / link / webhook /
-- conciliação / Pix Automático) seguem em 'awaiting_btg_enablement' até a doc/
-- endpoint oficial. As COBRANÇAS BTG reutilizam billing_external_refs /
-- billing_external_events com provider 'btg' — sem tabela nova de cobrança.
--
-- 100% ADITIVO e IF NOT EXISTS. Sem DROP/RENAME/backfill. NUNCA referencia o
-- Domínio B. Tokens/segredos NUNCA em claro: só ciphertext + iv + tag
-- (AES-256-GCM, chave derivada de BTG_TOKEN_ENCRYPTION_KEY via scrypt).

CREATE TABLE IF NOT EXISTS btg_oauth_connections (
  id                      TEXT PRIMARY KEY,
  tenant_id               TEXT NOT NULL,
  environment             TEXT NOT NULL DEFAULT 'sandbox' CHECK (environment IN ('sandbox', 'production')),
  encrypted_access_token  TEXT,
  encrypted_refresh_token TEXT,
  token_iv                TEXT,
  token_tag               TEXT,
  refresh_iv              TEXT,
  refresh_tag             TEXT,
  expires_at              TEXT,
  scopes                  TEXT,
  status                  TEXT NOT NULL DEFAULT 'connected'
    CHECK (status IN ('connected', 'disconnected', 'error')),
  created_at              TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at              TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_btg_oauth_connections_tenant_env
  ON btg_oauth_connections (tenant_id, environment);

CREATE TABLE IF NOT EXISTS btg_oauth_states (
  state              TEXT PRIMARY KEY,
  code_verifier_enc  TEXT NOT NULL,
  code_verifier_iv   TEXT NOT NULL,
  code_verifier_tag  TEXT NOT NULL,
  tenant_id          TEXT NOT NULL,
  environment        TEXT NOT NULL DEFAULT 'sandbox' CHECK (environment IN ('sandbox', 'production')),
  expires_at         TEXT NOT NULL,
  created_at         TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_btg_oauth_states_expires
  ON btg_oauth_states (expires_at);
