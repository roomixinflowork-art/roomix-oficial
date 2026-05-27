-- Roomix Platform Console — password reset tokens (sqlite mirror).
-- Same semantics as the postgres migration; SQLite syntax variants.

CREATE TABLE IF NOT EXISTS platform_password_reset_tokens (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash        TEXT NOT NULL UNIQUE,
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at        TEXT NOT NULL,
  used_at           TEXT,
  requested_ip_hash TEXT,
  user_agent_hash   TEXT
);

CREATE INDEX IF NOT EXISTS idx_pw_reset_tokens_user_id     ON platform_password_reset_tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_pw_reset_tokens_expires_at  ON platform_password_reset_tokens(expires_at);
