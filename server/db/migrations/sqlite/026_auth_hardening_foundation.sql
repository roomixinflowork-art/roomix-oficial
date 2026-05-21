ALTER TABLE users ADD COLUMN mfa_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN mfa_method TEXT;

CREATE TABLE IF NOT EXISTS auth_login_throttles (
  id TEXT PRIMARY KEY,
  key_scope TEXT NOT NULL CHECK (key_scope IN ('ip', 'email')),
  key_hash TEXT NOT NULL,
  failure_count INTEGER NOT NULL DEFAULT 0,
  first_failed_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_failed_at TEXT,
  locked_until TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (key_scope, key_hash)
);

CREATE INDEX IF NOT EXISTS idx_auth_login_throttles_locked
  ON auth_login_throttles(key_scope, locked_until);

CREATE TABLE IF NOT EXISTS auth_mfa_challenges (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  method TEXT NOT NULL,
  challenge_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'failed', 'expired', 'cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_auth_mfa_challenges_user_status
  ON auth_mfa_challenges(tenant_id, user_id, status, expires_at);
