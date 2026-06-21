-- Roomix — real "last login" tracking on the users table.
--
-- Two columns, set on every successful authentication:
--   * last_login_at      — the timestamp of the CURRENT (just-completed) login.
--   * previous_login_at  — the timestamp of the login BEFORE the current one.
--
-- The login flow first copies last_login_at -> previous_login_at, then stamps
-- last_login_at = now(). The auth payload exposes `lastLoginAt` = previous_login_at
-- so the UI can show "your previous access was at ..." instead of the session it
-- is currently establishing. Both are nullable: a brand-new account (or one that
-- has never logged in) reports null until its second login.

ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login_at     TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS previous_login_at TIMESTAMPTZ;
