-- Roomix — real "last login" tracking on the users table (sqlite mirror).
-- Same semantics as the postgres migration; SQLite has no IF NOT EXISTS for
-- ADD COLUMN, but each migration file runs exactly once (tracked in
-- schema_migrations) so a plain ADD COLUMN is safe here.
--
--   * last_login_at      — timestamp of the CURRENT (just-completed) login.
--   * previous_login_at  — timestamp of the login BEFORE the current one.
-- The auth payload exposes `lastLoginAt` = previous_login_at.

ALTER TABLE users ADD COLUMN last_login_at TEXT;
ALTER TABLE users ADD COLUMN previous_login_at TEXT;
