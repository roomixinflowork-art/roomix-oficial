// Stripe Sandbox Approval/Audit Boundary (Fase B.3 / FASE 6) — Domínio A.
//
// A FRONTEIRA confiável que TRANSFORMA um comando de provisionamento em uma
// operação PRONTA-PARA-EXECUÇÃO-EXTERNA, com aprovação resolvida na fonte e
// auditoria persistente OBRIGATÓRIA (fail-closed). NÃO chama Stripe nesta fase:
// a fronteira PARA em 'ready_for_external_execution'.
//
// Garantias (ADR-006 / ADR-007 / constituição Art. II e IV):
//   (a) valida sandbox config (isStripeSandboxReady; NÃO exige write-enabled; NÃO escreve);
//   (b) upsert idempotente da operação por idempotency key (state 'requested');
//
//   MÁQUINA DE ESTADOS (ramifica por operation.state; o state retornado é SEMPRE
//   === operation.state — NUNCA hardcode):
//     • 'ready_for_external_execution' | 'external_succeeded' => REENTRADA
//       idempotente: re-resolve a aprovação (read-only, sem Stripe) só p/ devolver
//       o ValidatedApproval; NÃO re-audita (audits já persistiram);
//     • 'cancelled' | 'external_failed_final' | 'external_failed_retryable' |
//       'persistence_recovery_required' => LANÇA OperationNotReadyError (não são
//       retomáveis pela fronteira na B.3; recovery/retry pós-externo é da B.4);
//     • 'requested' | 'approval_validated' | 'audit_recorded' => fluxo pré-ready:
//   (c) AUDITA INTENÇÃO via persistAudit (OBRIGATÓRIO; só em 'requested'). FAIL-CLOSED:
//       se LANÇAR, a row PERMANECE 'requested' (NÃO marca recovery) e lança
//       AuditPersistenceError — o retry reentra neste checkpoint;
//   (d) resolve a aprovação (approvalResolver) ANTES de transicionar — se inválida,
//       audita o bloqueio (best-effort) e propaga o ApprovalValidationError;
//   (e) state 'requested' -> 'approval_validated' (só após aprovação válida);
//   (f) AUDITA approval.validated (OBRIGATÓRIO; só em 'approval_validated'). FAIL-CLOSED:
//       se LANÇAR, a row PERMANECE 'approval_validated' (NÃO marca recovery) e lança
//       AuditPersistenceError — o retry pula o intent-audit e re-tenta só este;
//       sucesso -> 'audit_recorded';
//   (g) state 'audit_recorded' -> 'ready_for_external_execution' e RETORNA
//       {operation, state: operation.state, validatedApproval}.
//
//   markRecoveryRequired/'persistence_recovery_required' é EXCLUSIVO de perda de
//   persistência PÓS-sucesso externo (ADR-007 D3) — NUNCA de falha de audit pré-ready.
//
//   NUNCA chama Stripe/prepareCreate*/executeGatedWrite/fetch; NUNCA habilita
//   flags; NUNCA cria Customer/Subscription. Erros tipados/sanitizados; audit
//   sem segredo/PII/payload.
//
// CONTRATO DE WIRING B.4 (handoff): a B.4 recebe a operação em
// 'ready_for_external_execution' + o ValidatedApproval confiável e SOMENTE ENTÃO
// conecta provider + endpoint (prepareCreate* + executeGatedWrite do
// stripeProvider, sob os gates de escrita). A B.4 NÃO re-resolve aprovação nem
// re-audita a intenção/validação — apenas registra o RESULTADO externo via
// operationsStore.recordExternalResult / markRecoveryRequired. A idempotência é
// durável pela idempotency key; o retry reconcilia pela chave (regra 11).

import type { AuthContext } from "../../security.ts";
import type { ApprovalRequestStore } from "../../db/approvalRequestsRepository.ts";
import type {
  BillingProvisioningOperationRecord,
  BillingProvisioningOperationsStore,
} from "../../db/billingProvisioningOperationsRepository.ts";
import { isStripeSandboxReady, loadStripeConfig, type StripeConfig } from "./stripeConfig.ts";
import {
  resolveApprovalForCommand,
  type ResolveApprovalDeps,
  type ValidatedApproval,
} from "./approvalResolver.ts";
import type { StripeSandboxProvisioningCommand } from "./stripeProvisioningCommand.ts";

// ---------------------------------------------------------------------------
// Erros tipados / sanitizados
// ---------------------------------------------------------------------------

export type ExecutionBoundaryErrorCode =
  | "SANDBOX_NOT_READY"
  | "AUDIT_PERSISTENCE_FAILED"
  | "OPERATION_NOT_READY";

/** Sandbox config não está pronta (sem escrever, sem chamar Stripe). */
export class SandboxNotReadyError extends Error {
  readonly code: ExecutionBoundaryErrorCode = "SANDBOX_NOT_READY";
  constructor(message = "stripe sandbox config is not ready") {
    super(`SANDBOX_NOT_READY: ${message}`);
    this.name = "SandboxNotReadyError";
  }
}

/**
 * Auditoria persistente obrigatória falhou. FAIL-CLOSED: a operação NÃO avança
 * para 'ready_for_external_execution'. SANITIZADO (sem detalhe cru).
 */
export class AuditPersistenceError extends Error {
  readonly code: ExecutionBoundaryErrorCode = "AUDIT_PERSISTENCE_FAILED";
  constructor(message = "mandatory audit persistence failed") {
    super(`AUDIT_PERSISTENCE_FAILED: ${message}`);
    this.name = "AuditPersistenceError";
  }
}

/**
 * A operação re-submetida está num estado TERMINAL/não-retomável pela fronteira
 * B.3 ('cancelled' | 'external_failed_final' | 'external_failed_retryable' |
 * 'persistence_recovery_required'). O recovery/retry pós-execução-externa é da
 * B.4 (reconciliação pela idempotency key), não da fronteira. SANITIZADO.
 */
export class OperationNotReadyError extends Error {
  readonly code: ExecutionBoundaryErrorCode = "OPERATION_NOT_READY";
  /** Estado atual da operação (rótulo lógico, sem PII). */
  readonly state: BillingProvisioningOperationRecord["state"];
  constructor(state: BillingProvisioningOperationRecord["state"]) {
    super(`OPERATION_NOT_READY: operation is in non-resumable state '${state}'`);
    this.state = state;
    this.name = "OperationNotReadyError";
  }
}

// ---------------------------------------------------------------------------
// Auditoria persistente OBRIGATÓRIA (injetável). Metadata mínima e sanitizada.
// ---------------------------------------------------------------------------

export interface BoundaryAuditEvent {
  readonly action: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly outcome: "intent" | "validated" | "blocked";
  readonly metadata: Readonly<Record<string, string>>;
}

/** Sink de auditoria PERSISTENTE. Obrigatório (não no-op). Pode ser async. */
export type PersistAudit = (event: BoundaryAuditEvent) => void | Promise<void>;

// ---------------------------------------------------------------------------
// Dependências / saída
// ---------------------------------------------------------------------------

export interface ExecutionBoundaryDeps {
  readonly config?: StripeConfig;
  readonly approvalStore: ApprovalRequestStore;
  readonly operationsStore: BillingProvisioningOperationsStore;
  /** Auditoria persistente OBRIGATÓRIA (fail-closed). */
  readonly persistAudit: PersistAudit;
  /** Resolver injetável (default: resolveApprovalForCommand). */
  readonly resolver?: (
    deps: ResolveApprovalDeps,
    context: AuthContext,
    command: StripeSandboxProvisioningCommand,
  ) => Promise<ValidatedApproval>;
}

export interface ExecutionBoundaryResult {
  readonly operation: BillingProvisioningOperationRecord;
  /**
   * Estado de retorno. INVARIANTE: sempre === operation.state (nunca hardcode).
   * A fronteira só retorna estados de "sucesso de fronteira":
   * 'ready_for_external_execution' (fluxo/retry normal) ou 'external_succeeded'
   * (reentrada idempotente de uma op já concluída pela B.4).
   */
  readonly state: BillingProvisioningOperationRecord["state"];
  readonly validatedApproval: ValidatedApproval | null;
}

// ---------------------------------------------------------------------------
// Implementação
// ---------------------------------------------------------------------------

const baseAuditMetadata = (
  command: StripeSandboxProvisioningCommand,
): Record<string, string> => {
  const md: Record<string, string> = {
    operation_type: command.operationType,
    provider: command.provider,
    environment: command.environment,
    billing_account_id: command.billingAccountId,
    approval_request_id: command.approvalRequestId,
    idempotency_key: command.deterministicIdempotencyKey,
    correlation_id: command.correlationId,
    run_id: command.runId,
    requested_by: command.requestedBy,
  };
  if (command.subscriptionId) md.subscription_id = command.subscriptionId;
  if (command.planCode) md.plan_code = command.planCode;
  return md;
};

/**
 * Executa a fronteira confiável B.3. Devolve a operação PRONTA p/ execução
 * externa (B.4) + o ValidatedApproval confiável. NUNCA chama Stripe.
 */
export const executeApprovedStripeSandboxOperation = async (
  deps: ExecutionBoundaryDeps,
  context: AuthContext,
  command: StripeSandboxProvisioningCommand,
): Promise<ExecutionBoundaryResult> => {
  const config = deps.config ?? loadStripeConfig();
  const resolver = deps.resolver ?? resolveApprovalForCommand;

  // (a) Sandbox pronto? (NÃO exige write-enabled; NÃO escreve nada externo.)
  if (!isStripeSandboxReady(config)) {
    throw new SandboxNotReadyError();
  }

  // (b) Upsert idempotente da operação (state 'requested'). Anti-replay no store.
  const operation = await deps.operationsStore.upsertByIdempotencyKey({
    idempotencyKey: command.deterministicIdempotencyKey,
    provider: command.provider,
    environment: command.environment,
    operationType: command.operationType,
    approvalRequestId: command.approvalRequestId,
    billingAccountId: command.billingAccountId,
    subscriptionId: command.subscriptionId ?? null,
    planCode: command.planCode ?? null,
    correlationId: command.correlationId,
    requestedBy: command.requestedBy,
  });

  // -------------------------------------------------------------------------
  // Máquina de estados (ramifica por operation.state). NUNCA hardcode o retorno.
  // -------------------------------------------------------------------------
  switch (operation.state) {
    // Reentrada IDEMPOTENTE de uma operação já pronta ou já concluída pela B.4:
    // os audits OBRIGATÓRIOS já persistiram numa passagem anterior. Re-resolve a
    // aprovação SÓ para devolver o ValidatedApproval confiável (read-only, sem
    // Stripe), SEM re-auditar. O state retornado é o próprio operation.state.
    case "ready_for_external_execution":
    case "external_succeeded": {
      const validatedApproval = await resolveIdempotent(deps, resolver, context, command);
      return { operation, state: operation.state, validatedApproval };
    }

    // Estados não retomáveis pela fronteira na B.3 (recovery/retry pós-externo é
    // da B.4 via reconciliação pela idempotency key). LANÇA tipado/sanitizado.
    case "cancelled":
    case "external_failed_final":
    case "external_failed_retryable":
    case "persistence_recovery_required":
      throw new OperationNotReadyError(operation.state);

    // Estados pré-ready: segue (ou retoma) o fluxo de validação/auditoria.
    case "requested":
    case "approval_validated":
    case "audit_recorded":
      break;
  }

  // -------------------------------------------------------------------------
  // Fluxo idempotente + fail-closed (pré-ready). 'current' acompanha o estado.
  // -------------------------------------------------------------------------
  let current = operation;

  // (c) AUDITA INTENÇÃO — mandatório/fail-closed. SÓ na primeira passagem
  // ('requested'). Em retry a partir de 'approval_validated'/'audit_recorded'
  // o intent-audit já persistiu — não repetir. FAIL-CLOSED: se a auditoria
  // lançar, a row PERMANECE em 'requested' (NÃO marca recovery — recovery é
  // EXCLUSIVO de perda de persistência pós-sucesso externo, ADR-007 D3) e
  // lançamos AuditPersistenceError, para que o RETRY reentre neste checkpoint.
  if (current.state === "requested") {
    try {
      await deps.persistAudit({
        action: "billing.stripe.provisioning.intent",
        entityType: "billing_provisioning_operation",
        entityId: current.id,
        outcome: "intent",
        metadata: baseAuditMetadata(command),
      });
    } catch {
      throw new AuditPersistenceError("intent audit failed; operation blocked");
    }
  }

  // (d) Resolve a aprovação na fonte persistida (confiável) ANTES de transicionar
  // para 'approval_validated' — não avança se a aprovação for inválida.
  let validatedApproval: ValidatedApproval;
  try {
    validatedApproval = await resolver({ approvalStore: deps.approvalStore }, context, command);
  } catch (error) {
    // Audita o bloqueio (best-effort — NÃO fail-closed: o erro já bloqueia).
    // Mantém o estado atual (não marca recovery).
    try {
      await deps.persistAudit({
        action: "billing.stripe.provisioning.approval.blocked",
        entityType: "billing_provisioning_operation",
        entityId: current.id,
        outcome: "blocked",
        metadata: {
          ...baseAuditMetadata(command),
          block_code: error instanceof Error ? error.name : "unknown",
        },
      });
    } catch {
      /* best-effort */
    }
    throw error;
  }

  // (e) state 'requested' -> 'approval_validated' (só após aprovação válida).
  if (current.state === "requested") {
    current = await deps.operationsStore.transitionState(current.id, "requested", "approval_validated");
  }

  // (f) AUDITA approval.validated — mandatório/fail-closed -> 'audit_recorded'.
  // FAIL-CLOSED: se a auditoria lançar, a row PERMANECE em 'approval_validated'
  // (NÃO marca recovery) e lançamos AuditPersistenceError; o RETRY reentra aqui
  // (pula o intent-audit, pois o state não é mais 'requested') e RE-TENTA só o
  // approval.validated-audit.
  if (current.state === "approval_validated") {
    try {
      await deps.persistAudit({
        action: "billing.stripe.provisioning.approval.validated",
        entityType: "billing_provisioning_operation",
        entityId: current.id,
        outcome: "validated",
        metadata: {
          ...baseAuditMetadata(command),
          decided_by: validatedApproval.decidedByActor ?? "",
        },
      });
    } catch {
      throw new AuditPersistenceError("approval.validated audit failed; operation blocked");
    }
    current = await deps.operationsStore.transitionState(
      current.id,
      "approval_validated",
      "audit_recorded",
    );
  }

  // (g) state 'audit_recorded' -> 'ready_for_external_execution'. PARA aqui
  // (sem chamar Stripe).
  if (current.state === "audit_recorded") {
    current = await deps.operationsStore.transitionState(
      current.id,
      "audit_recorded",
      "ready_for_external_execution",
    );
  }

  // FINAL: a fronteira só retorna quando a operação está coerentemente pronta.
  // NUNCA hardcode — o state retornado DEVE ser === operation.state.
  if (current.state !== "ready_for_external_execution") {
    throw new OperationNotReadyError(current.state);
  }
  return {
    operation: current,
    state: current.state,
    validatedApproval,
  };
};

/**
 * Re-resolve a aprovação numa REENTRADA idempotente (operação já pronta/concluída)
 * SÓ para devolver o ValidatedApproval confiável ao caller B.4. Read-only: NÃO
 * audita, NÃO transiciona, NÃO chama Stripe. Se a aprovação não validar mais
 * (ex.: expirou após ficar ready), propaga null — a operação já está persistida
 * e auditada; o caller B.4 decide o que fazer com a reconciliação.
 */
const resolveIdempotent = async (
  deps: ExecutionBoundaryDeps,
  resolver: NonNullable<ExecutionBoundaryDeps["resolver"]>,
  context: AuthContext,
  command: StripeSandboxProvisioningCommand,
): Promise<ValidatedApproval | null> => {
  try {
    return await resolver({ approvalStore: deps.approvalStore }, context, command);
  } catch {
    // Reentrada idempotente: a operação já passou pela validação+auditoria numa
    // execução anterior. Uma revalidação tardia que falhe NÃO desfaz o estado
    // persistido; devolve null sem re-auditar nem mascarar.
    return null;
  }
};
