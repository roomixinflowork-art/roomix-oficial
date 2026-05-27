// Re-export shim. The reset token logic lives in the dual-provider
// repository at server/db/passwordResetRepository.ts; this file is kept
// only so the service-style import path (used by the break-glass CLI
// and the platform endpoints) reads as "auth service" instead of
// reaching into the db layer.

export {
  getPasswordResetStore,
  makeScryptHash,
  validatePasswordPolicy,
  RESET_TOKEN_TTL_MS,
  type IssueTokenInput,
  type IssuedToken,
  type ValidTokenRow,
  type PasswordResetStore,
} from "../db/passwordResetRepository.ts";
