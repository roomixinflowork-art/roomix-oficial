-- Roomix — client-account invite tokens (sqlite mirror).
-- Same semantics as the postgres migration; SQLite syntax variants.
-- Stores ONLY the SHA-256 hash of the token; single-use + short-lived.

CREATE TABLE IF NOT EXISTS client_invite_tokens (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tenant_id         TEXT NOT NULL,
  email             TEXT NOT NULL,
  token_hash        TEXT NOT NULL UNIQUE,
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at        TEXT NOT NULL,
  used_at           TEXT,
  invited_by        TEXT,
  requested_ip_hash TEXT,
  user_agent_hash   TEXT
);

CREATE INDEX IF NOT EXISTS idx_client_invite_tokens_user_id    ON client_invite_tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_client_invite_tokens_expires_at ON client_invite_tokens(expires_at);
