// Stripe Sandbox Approval/Audit Boundary (Fase B.3) — Domínio A (assinatura Roomix).
//
// Resolução CONFIÁVEL de aprovação (fetch-and-validate, ADR-006). O caller NUNCA
// é autoridade: no máximo fornece o approvalRequestId. A "prova" confiável
// (ValidatedApproval) SÓ nasce da validação bem-sucedida contra a fonte
// persistida (approvalStore.getById, tenant-scoped + role-checked).
//
// Garantias (ADR-006 / constituição Art. IV):
//   • Busca na fonte persistida; nunca confia em proof do caller.
//   • Vínculo multifator aprovação × comando: status='approved'; expiresAt no
//     futuro (revalidado mesmo se approved); actionType==expected(operationType);
//     targetEntityType/Id casam com billingAccountId/subscriptionId;
//     payload.provider='stripe'; payload.environment='sandbox';
//     payload.idempotencyKey==command.deterministicIdempotencyKey.
//   • Integridade REAL do payload (ADR-006 D2): recomputa o payload_hash canônico
//     (computePayloadHash) e o compara com o gravado — PAYLOAD_TAMPERED se divergir.
//   • Binding do ator: se command.requestedBy presente, deve casar com
//     proposedByActor — ACTOR_MISMATCH caso contrário.
//   • Cada falha tem código TIPADO e SANITIZADO; APPROVAL_NOT_FOUND captura o
//     404/SecurityError do getById.
//   • NUNCA loga/retorna segredo/PII/payload bruto.
//   • Domínio A apenas. NUNCA referencia o Domínio B.

import type { AuthContext } from "../../security.ts";
import {
  computePayloadHash,
  type ApprovalRequestRecord,
  type ApprovalRequestStore,
} from "../../db/approvalRequestsRepository.ts";
import {
  expectedActionType,
  type StripeSandboxProvisioningCommand,
} from "./stripeProvisioningCommand.ts";

// ---------------------------------------------------------------------------
// Erros tipados / sanitizados
// ---------------------------------------------------------------------------

export type ApprovalValidationErrorCode =
  | "APPROVAL_NOT_FOUND"
  | "NOT_APPROVED"
  | "EXPIRED"
  | "REVOKED"
  | "ACTION_MISMATCH"
  | "ENTITY_MISMATCH"
  | "ENVIRONMENT_MISMATCH"
  | "PROVIDER_MISMATCH"
  | "IDEMPOTENCY_MISMATCH"
  | "REPLAY_INCOMPATIBLE"
  | "PAYLOAD_TAMPERED"
  | "ACTOR_MISMATCH";

/** Validação de aprovação falhou. SANITIZADO (sem PII/segredo/payload bruto). */
export class ApprovalValidationError extends Error {
  readonly code: ApprovalValidationErrorCode;
  constructor(code: ApprovalValidationErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.code = code;
    this.name = "ApprovalValidationError";
  }
}

// ---------------------------------------------------------------------------
// Resultado confiável
// ---------------------------------------------------------------------------

/**
 * Aprovação validada e VINCULADA ao comando. Objeto confiável (só nasce da
 * validação). Contém apenas ids lógicos rastreáveis — nunca payload bruto.
 */
export interface ValidatedApproval {
  readonly approvalRequestId: string;
  readonly operationType: StripeSandboxProvisioningCommand["operationType"];
  readonly actionType: string;
  readonly billingAccountId: string;
  readonly subscriptionId: string | null;
  readonly idempotencyKey: string;
  readonly decidedByActor: string | null;
  readonly proposedByActor: string;
  readonly expiresAt: string | null;
  /** hash canônico do payload da aprovação (detecta adulteração). */
  readonly payloadHash: string;
}

export interface ResolveApprovalDeps {
  readonly approvalStore: ApprovalRequestStore;
}

// ---------------------------------------------------------------------------
// Helpers (sanitização local; sem dependência do server/security.ts além do tipo)
// ---------------------------------------------------------------------------

const asString = (value: unknown): string =>
  value === null || value === undefined ? "" : String(value);

const payloadString = (
  payload: Record<string, unknown>,
  key: string,
): string => asString(payload[key]).trim();

/**
 * Detecta o SecurityError 404 do getById sem importar a classe (evita acoplar a
 * server/security.ts além do tipo AuthContext). status===404 ou code/name
 * 'APPROVAL_NOT_FOUND' => not found.
 */
const isNotFoundError = (error: unknown): boolean => {
  if (!error || typeof error !== "object") return false;
  const e = error as { status?: unknown; code?: unknown; name?: unknown };
  if (e.status === 404) return true;
  if (typeof e.code === "string" && e.code.includes("NOT_FOUND")) return true;
  return false;
};

// ---------------------------------------------------------------------------
// Resolver
// ---------------------------------------------------------------------------

/**
 * Busca a aprovação na fonte persistida e a VINCULA ao comando. Retorna um
 * ValidatedApproval confiável ou LANÇA ApprovalValidationError (código tipado).
 */
export const resolveApprovalForCommand = async (
  deps: ResolveApprovalDeps,
  context: AuthContext,
  command: StripeSandboxProvisioningCommand,
): Promise<ValidatedApproval> => {
  // (1) Busca na fonte persistida (tenant-scoped, role-checked). O caller NUNCA
  // é autoridade — só forneceu o approvalRequestId no comando.
  let record: ApprovalRequestRecord;
  try {
    record = await deps.approvalStore.getById(context, command.approvalRequestId);
  } catch (error) {
    if (isNotFoundError(error)) {
      throw new ApprovalValidationError("APPROVAL_NOT_FOUND", "approval request was not found");
    }
    // Erros de autorização/role do store são repassados como NOT_FOUND seguro
    // (não vaza existência cross-tenant). Outros erros inesperados propagam.
    if (error && typeof error === "object" && (error as { status?: unknown }).status === 403) {
      throw new ApprovalValidationError("APPROVAL_NOT_FOUND", "approval request is not accessible");
    }
    throw error;
  }

  // (2) status === 'approved' (rejeita inexistente/pendente/negada/expirada).
  if (record.status === "expired") {
    throw new ApprovalValidationError("EXPIRED", "approval request is expired");
  }
  if (record.status === "rejected") {
    throw new ApprovalValidationError("REVOKED", "approval request was rejected/revoked");
  }
  if (record.status !== "approved") {
    throw new ApprovalValidationError("NOT_APPROVED", "approval request is not approved");
  }

  // (3) expiresAt no futuro — revalidado mesmo para 'approved' (defesa: a
  // expiração pode ter cruzado a fronteira entre approve e resolve).
  if (record.expiresAt) {
    const expiresMs = Date.parse(record.expiresAt);
    if (Number.isFinite(expiresMs) && expiresMs <= Date.parse(command.timestamp || new Date().toISOString())) {
      throw new ApprovalValidationError("EXPIRED", "approval request has expired");
    }
  }

  // (4) actionType === expected(operationType).
  const expected = expectedActionType(command.operationType);
  if (record.actionType !== expected) {
    throw new ApprovalValidationError(
      "ACTION_MISMATCH",
      "approval action does not match the requested operation",
    );
  }

  // (5) targetEntityType/Id casam com a entidade do comando.
  const expectedEntityType = command.operationType === "create_customer" ? "billing_account" : "subscription";
  const expectedEntityId =
    command.operationType === "create_customer"
      ? command.billingAccountId
      : asString(command.subscriptionId);
  if (
    asString(record.targetEntityType) !== expectedEntityType ||
    asString(record.targetEntityId) !== expectedEntityId
  ) {
    throw new ApprovalValidationError(
      "ENTITY_MISMATCH",
      "approval target entity does not match the command",
    );
  }

  // (6) payload.provider / environment / idempotencyKey.
  const payload = record.payload ?? {};
  if (payloadString(payload, "provider") !== command.provider) {
    throw new ApprovalValidationError("PROVIDER_MISMATCH", "approval provider mismatch");
  }
  if (payloadString(payload, "environment") !== command.environment) {
    throw new ApprovalValidationError("ENVIRONMENT_MISMATCH", "approval environment mismatch");
  }
  if (payloadString(payload, "idempotencyKey") !== command.deterministicIdempotencyKey) {
    throw new ApprovalValidationError(
      "IDEMPOTENCY_MISMATCH",
      "approval idempotency key does not match the derived command key",
    );
  }

  // (7) O payload pode (opcionalmente) declarar a operationType; se presente e
  // divergente, é incompatível (anti-replay de uma aprovação reaproveitada num
  // tipo de operação diferente).
  const payloadOperation = payloadString(payload, "operationType");
  if (payloadOperation && payloadOperation !== command.operationType) {
    throw new ApprovalValidationError(
      "REPLAY_INCOMPATIBLE",
      "approval operation type is incompatible with the command",
    );
  }

  // (8) Integridade do payload (ADR-006 D2): recomputa o hash canônico a partir
  // de actionType/tenantId/propertyId/payload persistidos e compara com o
  // payload_hash gravado. Divergência => payload adulterado (a coluna não casa
  // com o conteúdo). Garantia REAL — não apenas declarada.
  const recomputedHash = computePayloadHash(
    record.actionType,
    record.tenantId,
    record.propertyId,
    payload,
  );
  if (recomputedHash !== record.payloadHash) {
    throw new ApprovalValidationError(
      "PAYLOAD_TAMPERED",
      "approval payload hash does not match the stored payload",
    );
  }

  // (9) Binding do ator solicitante: se o comando declara requestedBy, ele DEVE
  // casar com quem propôs a aprovação (proposedByActor). Impede que um ator
  // submeta um comando amarrado a uma aprovação proposta por outro principal.
  if (command.requestedBy && command.requestedBy !== record.proposedByActor) {
    throw new ApprovalValidationError(
      "ACTOR_MISMATCH",
      "command requester does not match the approval proposer",
    );
  }

  // Sucesso: nasce o objeto confiável.
  return Object.freeze({
    approvalRequestId: record.id,
    operationType: command.operationType,
    actionType: record.actionType,
    billingAccountId: command.billingAccountId,
    subscriptionId: command.subscriptionId ?? null,
    idempotencyKey: command.deterministicIdempotencyKey,
    decidedByActor: record.decidedByActor,
    proposedByActor: record.proposedByActor,
    expiresAt: record.expiresAt,
    payloadHash: record.payloadHash,
  });
};
