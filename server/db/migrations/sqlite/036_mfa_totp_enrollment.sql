-- MFA TOTP enrollment storage (SQLite mirror of postgres/035_mfa_totp_enrollment.sql).
--
-- Builds on 026_auth_hardening_foundation.sql which already added
-- users.mfa_enabled / users.mfa_method and the auth_mfa_challenges table.
--   * mfa_secret          — TOTP shared secret ENCRYPTED at rest with the
--                           existing ROOMIX_FIELD_ENCRYPTION_KEY (AES-256-GCM,
--                           encryptField/decryptField in server/security.ts).
--                           NEVER stored or logged in plaintext.
--   * mfa_recovery_codes  — JSON array of sha256 HASHES of single-use recovery
--                           codes. Plaintext codes are returned to the operator
--                           exactly once at enrollment and never persisted.
--
-- The migration runner applies each file exactly once (schema_migrations),
-- so the plain ADD COLUMN is safe and matches the existing migration style.
ALTER TABLE users ADD COLUMN mfa_secret TEXT;
ALTER TABLE users ADD COLUMN mfa_recovery_codes TEXT;
