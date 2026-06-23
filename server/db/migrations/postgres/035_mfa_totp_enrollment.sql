-- MFA TOTP enrollment storage.
--
-- Builds on 025_auth_hardening_foundation.sql which already added
-- users.mfa_enabled / users.mfa_method and the auth_mfa_challenges table.
-- Here we add the columns that hold the enrolled secret material:
--   * mfa_secret          — the TOTP shared secret, ENCRYPTED at rest with the
--                           existing ROOMIX_FIELD_ENCRYPTION_KEY (AES-256-GCM,
--                           encryptField/decryptField in server/security.ts).
--                           NEVER stored or logged in plaintext.
--   * mfa_recovery_codes  — JSON array of sha256 HASHES of single-use recovery
--                           codes. Plaintext codes are returned to the operator
--                           exactly once at enrollment and never persisted.
ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_secret TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_recovery_codes TEXT;
