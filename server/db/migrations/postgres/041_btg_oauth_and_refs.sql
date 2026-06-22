-- Roomix Billing & Payments Production Delivery (006) — Incremento I3.
-- BTG Pactual — Domínio A (assinatura Roomix). GREENFIELD.
--
-- §10 (CAPABILITY-DETECTION): a integração BTG entra com OAuth STANDARDS-BASED
-- (RFC 6749 Authorization Code + RFC 7636 PKCE) real e config-driven; as
-- capacidades de cobrança (Pix dinâmico / link / webhook / conciliação / Pix
-- Automático) seguem em capability-detection ('awaiting_btg_enablement') até a
-- doc/sandbox/endpoint oficial do BTG. Esta migração persiste SOMENTE o que o
-- OAuth precisa hoje: conexões (tokens cifrados em repouso) e states OAuth (PKCE
-- verifier cifrado, TTL, single-use). As COBRANÇAS BTG reutilizam as tabelas já
-- existentes billing_external_refs / billing_external_events com provider 'btg'
-- (não há tabela nova de cobrança aqui).
--
-- 100% ADITIVO e IF NOT EXISTS. Sem DROP/RENAME/backfill; sem FK destrutiva ao
-- core (reversível). NUNCA referencia o Domínio B (payment_gateway_connections /
-- payment_records / payment_webhook_events / Mercado Pago / Infinite Pay /
-- Roomix Direct). Tokens/segredos NUNCA em claro: colunas guardam apenas
-- ciphertext + iv + tag (AES-256-GCM, chave derivada de BTG_TOKEN_ENCRYPTION_KEY).

-- (1) btg_oauth_connections — tokens OAuth cifrados em repouso, por (tenant, environment).
CREATE TABLE IF NOT EXISTS btg_oauth_connections (
  id                      TEXT PRIMARY KEY,
  tenant_id               TEXT NOT NULL,
  environment             TEXT NOT NULL DEFAULT 'sandbox' CHECK (environment IN ('sandbox', 'production')),
  encrypted_access_token  TEXT,                          -- ciphertext base64url; NUNCA em claro
  encrypted_refresh_token TEXT,                          -- ciphertext base64url; NUNCA em claro
  token_iv                TEXT,                          -- IV (GCM) do access token
  token_tag               TEXT,                          -- auth tag (GCM) do access token
  refresh_iv              TEXT,                          -- IV (GCM) do refresh token
  refresh_tag             TEXT,                          -- auth tag (GCM) do refresh token
  expires_at              TIMESTAMPTZ,                   -- expiração do access token (não-segredo)
  scopes                  TEXT,                          -- escopos concedidos (sanitizado)
  status                  TEXT NOT NULL DEFAULT 'connected'
    CHECK (status IN ('connected', 'disconnected', 'error')),
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Uma conexão por tenant + ambiente (upsert idempotente).
CREATE UNIQUE INDEX IF NOT EXISTS ux_btg_oauth_connections_tenant_env
  ON btg_oauth_connections (tenant_id, environment);

-- (2) btg_oauth_states — state CSPRNG + PKCE code_verifier cifrado, TTL, single-use.
CREATE TABLE IF NOT EXISTS btg_oauth_states (
  state              TEXT PRIMARY KEY,                   -- opaco/imprevisível (CSPRNG)
  code_verifier_enc  TEXT NOT NULL,                      -- PKCE verifier cifrado (NUNCA em claro)
  code_verifier_iv   TEXT NOT NULL,                      -- IV (GCM) do verifier
  code_verifier_tag  TEXT NOT NULL,                      -- auth tag (GCM) do verifier
  tenant_id          TEXT NOT NULL,
  environment        TEXT NOT NULL DEFAULT 'sandbox' CHECK (environment IN ('sandbox', 'production')),
  expires_at         TIMESTAMPTZ NOT NULL,               -- TTL curto; rejeita callback expirado
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Varredura/limpeza de states expirados.
CREATE INDEX IF NOT EXISTS idx_btg_oauth_states_expires
  ON btg_oauth_states (expires_at);
