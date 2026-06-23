-- Internal principal-type model (identity/RBAC domain).
--
-- SQLite mirror of postgres/043_account_type_internal_principals.sql.
-- Adds account_type to users, orthogonal to security_role:
--   CUSTOMER | DEMO | EMPLOYEE | SUPER_ADMIN | OWNER

ALTER TABLE users
  ADD COLUMN account_type TEXT NOT NULL DEFAULT 'CUSTOMER'
  CHECK (account_type IN ('CUSTOMER', 'DEMO', 'EMPLOYEE', 'SUPER_ADMIN', 'OWNER'));

UPDATE users
   SET account_type = 'SUPER_ADMIN'
 WHERE account_type = 'CUSTOMER'
   AND security_role IN ('SUPER_ADMIN_ROOMIX', 'SUPER_ADMIN', 'QA');

UPDATE users
   SET account_type = 'OWNER',
       security_role = 'SUPER_ADMIN_ROOMIX',
       status = CASE WHEN password_hash = 'pending' THEN status ELSE 'active' END,
       updated_at = datetime('now')
 WHERE lower(email) = 'infloworkdigital@gmail.com'
   AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_users_account_type ON users (account_type);
