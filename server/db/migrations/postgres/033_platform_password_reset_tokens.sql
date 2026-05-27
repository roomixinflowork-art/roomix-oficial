-- Roomix Platform Console — password reset tokens.
--
-- Stores ONLY the SHA-256 hash of the random token sent to the user
-- via email or surfaced by the break-glass CLI. The plaintext token
-- never lives in the database — it exists transiently in the user's
-- email/URL until consumed. Each token is single-use (used_at) and
-- expires after a short window (default 30 min, enforced in code).
--
-- Cross-tenant by design: the same operator email can request a reset
-- from any device, and the token resolves to the user.id. We never
-- store the IP or user-agent in cleartext — only a salted hash, when
-- the caller chooses to provide one.

CREATE TABLE IF NOT EXISTS platform_password_reset_tokens (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash        TEXT NOT NULL UNIQUE,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at        TIMESTAMPTZ NOT NULL,
  used_at           TIMESTAMPTZ,
  requested_ip_hash TEXT,
  user_agent_hash   TEXT
);

CREATE INDEX IF NOT EXISTS idx_pw_reset_tokens_user_id     ON platform_password_reset_tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_pw_reset_tokens_expires_at  ON platform_password_reset_tokens(expires_at);
