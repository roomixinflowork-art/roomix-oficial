// Stripe Sandbox Controlled Execution Wiring (Fase B.4 / FASE 6) — Domínio A.
//
// PORTA de autorização administrativa (ADR-008 D2). REUSA a convenção de RBAC
// existente do projeto — NÃO cria um RBAC paralelo. O actor vem EXCLUSIVAMENTE de
// `req.security: AuthContext` (anexado pelo middleware confiável `buildAuthContext`),
// NUNCA do body. A autorização exige `securityRole === 'SUPER_ADMIN_ROOMIX'`; sem
// isso => SecurityError(403, 'EXECUTION_FORBIDDEN').
//
// A porta é INJETÁVEL (ExecutionAuthorizer) para que o teste possa exercer variantes
// (superadmin / sem permissão) sem montar o middleware real. A montagem futura (B.5)
// NÃO elimina esta revalidação na entrada (DP-B4-7).

import { SecurityError, type AuthContext } from "../../../security.ts";

/** Actor autenticado e autorizado, derivado de `req.security`. */
export interface AuthorizedExecutionActor {
  /** Id lógico do ator backend (sem PII). */
  readonly actorUserId: string;
  /** Papel de segurança confiável (sempre SUPER_ADMIN_ROOMIX quando autorizado). */
  readonly securityRole: AuthContext["securityRole"];
}

/**
 * Porta de autorização INJETÁVEL. Recebe o AuthContext confiável (ou ausência dele)
 * e ou retorna o actor autorizado, ou LANÇA SecurityError(403). NUNCA lê role/actor
 * de um body.
 */
export type ExecutionAuthorizer = (
  security: AuthContext | undefined,
) => AuthorizedExecutionActor;

/**
 * Authorizer padrão: reusa o RBAC existente (superadmin Roomix). Sem `req.security`
 * confiável OU sem o papel exigido => SecurityError(403, 'EXECUTION_FORBIDDEN').
 * Mensagem sanitizada (sem eco de quem tentou).
 */
export const superadminAuthorizer: ExecutionAuthorizer = (security) => {
  if (!security || security.securityRole !== "SUPER_ADMIN_ROOMIX") {
    throw new SecurityError(403, "EXECUTION_FORBIDDEN", "execution requires platform superadmin");
  }
  return {
    actorUserId: security.actorUserId,
    securityRole: security.securityRole,
  };
};
