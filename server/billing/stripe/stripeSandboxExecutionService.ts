// Stripe Sandbox Controlled Execution Wiring (Fase B.4 / FASE 6) — Domínio A.
//
// SERVICE de carga + validação da operação persistida (ADR-008 D1/D3/D5). A
// operação persistida é a ÚNICA fonte de verdade: carrega por :operationId via
// `operationsStore.getById` e valida no banco. A autoridade da aprovação é da B.3 —
// a PROVA é o estado persistido `ready_for_external_execution` (NÃO re-resolve
// aprovação, NÃO usa approval/idempotency-key do request).
//
// Validações (todas com erro tipado/sanitizado):
//   • inexistente                              => OPERATION_NOT_FOUND
//   • provider != 'stripe'                     => PROVIDER_NOT_SUPPORTED
//   • environment != 'sandbox'                 => ENVIRONMENT_NOT_SANDBOX
//   • state != 'ready_for_external_execution'  => OPERATION_NOT_READY
//       (cobre cancelled / terminal / recovery / qualquer não-pronta)
//   • inconsistências do registro              => OPERATION_INCONSISTENT
//       (sem idempotencyKey/approvalRequestId/billingAccountId; subscription sem
//        subscriptionId/planCode)
//
// AUDITORIA DE INTENÇÃO fail-closed (ADR-008 D5): persistAudit é OBRIGATÓRIO ANTES
// do dry-run. Se persistAudit LANÇA => ExecutionAuditError('AUDIT_PERSISTENCE_FAILED')
// e a ação NÃO avança. Metadata sanitizada (actor, operationId, operationType,
// provider, environment, mode, correlationId, timestamp, outcome). NUNCA grava
// segredo/PII/payload. NUNCA referencia o Domínio B.

import type {
  BillingProvisioningOperationRecord,
  BillingProvisioningOperationsStore,
} from "../../db/billingProvisioningOperationsRepository.ts";
import type { AuthorizedExecutionActor } from "./http/executionAuthorization.ts";

// ---------------------------------------------------------------------------
// Erros tipados / sanitizados
// ---------------------------------------------------------------------------

export type ExecutionValidationErrorCode =
  | "OPERATION_NOT_FOUND"
  | "PROVIDER_NOT_SUPPORTED"
  | "ENVIRONMENT_NOT_SANDBOX"
  | "OPERATION_NOT_READY"
  | "OPERATION_INCONSISTENT";

/** Status HTTP coerente por código de validação. */
export const executionValidationErrorStatus = (
  code: ExecutionValidationErrorCode,
): number => {
  switch (code) {
    case "OPERATION_NOT_FOUND":
      return 404;
    case "PROVIDER_NOT_SUPPORTED":
    case "ENVIRONMENT_NOT_SANDBOX":
    case "OPERATION_INCONSISTENT":
      return 422;
    case "OPERATION_NOT_READY":
      return 409;
  }
};

/** Falha de validação da operação persistida. Mensagem SANITIZADA (só o código lógico). */
export class ExecutionValidationError extends Error {
  readonly code: ExecutionValidationErrorCode;
  readonly status: number;
  constructor(code: ExecutionValidationErrorCode, message?: string) {
    super(`${code}: ${message ?? code}`);
    this.code = code;
    this.status = executionValidationErrorStatus(code);
    this.name = "ExecutionValidationError";
  }
}

export type ExecutionAuditErrorCode = "AUDIT_PERSISTENCE_FAILED";

/**
 * A auditoria de INTENÇÃO obrigatória falhou. FAIL-CLOSED: a ação NÃO avança para
 * o dry-run. SANITIZADO (sem detalhe cru).
 */
export class ExecutionAuditError extends Error {
  readonly code: ExecutionAuditErrorCode = "AUDIT_PERSISTENCE_FAILED";
  readonly status = 500;
  constructor(message = "mandatory intent audit failed") {
    super(`AUDIT_PERSISTENCE_FAILED: ${message}`);
    this.name = "ExecutionAuditError";
  }
}

// ---------------------------------------------------------------------------
// Auditoria de intenção (injetável). Metadata mínima e sanitizada.
// ---------------------------------------------------------------------------

export interface ExecutionIntentAuditEvent {
  readonly action: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly outcome: "allowed" | "blocked" | "failed";
  readonly metadata: Readonly<Record<string, string>>;
}

/** Sink de auditoria PERSISTENTE da intenção. Obrigatório (fail-closed). */
export type PersistExecutionAudit = (
  event: ExecutionIntentAuditEvent,
) => void | Promise<void>;

// ---------------------------------------------------------------------------
// Dependências / saída
// ---------------------------------------------------------------------------

export interface ExecutionServiceDeps {
  readonly operationsStore: BillingProvisioningOperationsStore;
  /** Auditoria de intenção OBRIGATÓRIA (fail-closed). */
  readonly persistAudit: PersistExecutionAudit;
}

export interface LoadValidateInput {
  /** Derivado EXCLUSIVAMENTE do path (sanitizado). Nunca do body. */
  readonly operationId: string;
}

// ---------------------------------------------------------------------------
// Carga + validação
// ---------------------------------------------------------------------------

/**
 * Carrega a operação por id e valida no banco. NÃO re-resolve aprovação (a B.3 é a
 * autoridade; a prova é o estado `ready_for_external_execution`). NÃO usa
 * approval/idempotency-key do request — só o que está persistido.
 */
export const loadAndValidateOperation = async (
  deps: ExecutionServiceDeps,
  input: LoadValidateInput,
): Promise<BillingProvisioningOperationRecord> => {
  const operation = await deps.operationsStore.getById(input.operationId);
  if (!operation) {
    throw new ExecutionValidationError("OPERATION_NOT_FOUND", "operation not found");
  }
  if (operation.provider !== "stripe") {
    throw new ExecutionValidationError("PROVIDER_NOT_SUPPORTED", "provider not supported");
  }
  if (operation.environment !== "sandbox") {
    throw new ExecutionValidationError("ENVIRONMENT_NOT_SANDBOX", "environment is not sandbox");
  }
  if (operation.state !== "ready_for_external_execution") {
    // Cobre cancelled / external_* / persistence_recovery_required / qualquer
    // estado pré-ready. A B.4 NUNCA executa nada que não esteja pronto.
    throw new ExecutionValidationError("OPERATION_NOT_READY", "operation is not ready for execution");
  }

  // Consistência do registro persistido (defesa em profundidade). A idempotency
  // key persistida é a ÚNICA fonte; ausência => inconsistente.
  if (
    !operation.idempotencyKey ||
    !operation.approvalRequestId ||
    !operation.billingAccountId
  ) {
    throw new ExecutionValidationError("OPERATION_INCONSISTENT", "operation record is inconsistent");
  }
  if (
    operation.operationType === "create_subscription" &&
    (!operation.subscriptionId || !operation.planCode)
  ) {
    throw new ExecutionValidationError("OPERATION_INCONSISTENT", "subscription operation is inconsistent");
  }

  return operation;
};

// ---------------------------------------------------------------------------
// Auditoria de intenção fail-closed (ANTES do dry-run)
// ---------------------------------------------------------------------------

const INTENT_ACTION = "billing.stripe.sandbox.execution.intent";

/**
 * Persiste a auditoria de INTENÇÃO de execução ANTES de qualquer dry-run. FAIL-CLOSED:
 * se persistAudit LANÇA, propaga ExecutionAuditError e o caller NÃO avança. Metadata
 * sanitizada (só ids lógicos + flags). NUNCA grava segredo/PII/payload.
 */
export const recordExecutionIntent = async (
  deps: ExecutionServiceDeps,
  params: {
    readonly operation: BillingProvisioningOperationRecord;
    readonly actor: AuthorizedExecutionActor;
    readonly mode: "dry_run";
  },
): Promise<void> => {
  const { operation, actor, mode } = params;
  const metadata: Record<string, string> = {
    actor_user_id: actor.actorUserId,
    actor_role: actor.securityRole,
    operation_id: operation.id,
    operation_type: operation.operationType,
    provider: operation.provider,
    environment: operation.environment,
    mode,
    timestamp: new Date().toISOString(),
  };
  if (operation.correlationId) metadata.correlation_id = operation.correlationId;

  try {
    await deps.persistAudit({
      action: INTENT_ACTION,
      entityType: "billing_provisioning_operation",
      entityId: operation.id,
      outcome: "allowed",
      metadata,
    });
  } catch {
    throw new ExecutionAuditError("intent audit failed; execution blocked");
  }
};
