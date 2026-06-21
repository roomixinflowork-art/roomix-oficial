-- Roomix — client-account invite tokens.
--
-- When a superadmin provisions a CLIENT (operator) account, the account row
-- is created in `users` with status='invited' and password_hash='pending',
-- and an invite token is issued here. The client follows the link, picks a
-- password via POST /api/auth/accept-invite, and is logged straight in.
--
-- Security model (mirrors platform_password_reset_tokens):
--   * Only the SHA-256 hash of the token is stored — the plaintext lives
--     transiently in the invite URL until consumed.
--   * Single-use (used_at) and short-lived (expires_at, enforced in code).
--   * Bound to a specific user_id AND the email it was issued for, so the
--     accept flow can echo the email back and stays tenant-scoped via the
--     user row.

CREATE TABLE IF NOT EXISTS client_invite_tokens (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tenant_id         TEXT NOT NULL,
  email             TEXT NOT NULL,
  token_hash        TEXT NOT NULL UNIQUE,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at        TIMESTAMPTZ NOT NULL,
  used_at           TIMESTAMPTZ,
  invited_by        TEXT,
  requested_ip_hash TEXT,
  user_agent_hash   TEXT
);

CREATE INDEX IF NOT EXISTS idx_client_invite_tokens_user_id    ON client_invite_tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_client_invite_tokens_expires_at ON client_invite_tokens(expires_at);
