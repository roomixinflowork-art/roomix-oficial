// Stripe Sandbox Controlled Execution Wiring (Fase B.4 / FASE 6) — Domínio A.
//
// EXECUTOR DRY-RUN (ADR-008 D4). Produz um PLANO SANITIZADO do que SERIA feito, a
// partir EXCLUSIVAMENTE do registro local (operationType + contexto persistido).
//   • NÃO usa SDK/fetch/API — nenhuma chamada a rede.
//   • NÃO cria Customer/Subscription/Invoice/Product/Price/PaymentIntent.
//   • NÃO altera refs externas / fatura / MRR / acesso / plano / invoice paid.
//   • NÃO transiciona a operação para `external_*` — fica `ready_for_external_execution`.
//   • Marca `executed:false` — um dry-run NUNCA parece execução real.
//   • Idempotente por correlationId quando aplicável (o plano é puro/determinístico).
//
// NUNCA grava/retorna segredo/PII/payload. NUNCA referencia o Domínio B.

import type { BillingProvisioningOperationRecord } from "../../db/billingProvisioningOperationsRepository.ts";
import type { ExecutionDryRunPlan } from "./http/executionRequestContract.ts";

// ---------------------------------------------------------------------------
// Erros tipados / sanitizados
// ---------------------------------------------------------------------------

export type DryRunErrorCode = "DRY_RUN_GATE_VIOLATION";

/**
 * Violação de gate de segurança ANTES de produzir o plano (defesa em profundidade:
 * a operação chega aqui já validada pelo service, mas o executor revalida os
 * invariantes que NUNCA podem ser quebrados). SANITIZADO.
 */
export class DryRunGateError extends Error {
  readonly code: DryRunErrorCode = "DRY_RUN_GATE_VIOLATION";
  constructor(message = "dry-run gate violation") {
    super(`DRY_RUN_GATE_VIOLATION: ${message}`);
    this.name = "DryRunGateError";
  }
}

// ---------------------------------------------------------------------------
// Resultado do dry-run (puro; nunca uma execução)
// ---------------------------------------------------------------------------

export interface DryRunResult {
  /** SEMPRE false: nada foi executado. */
  readonly executed: false;
  /** SEMPRE 'dry_run'. */
  readonly mode: "dry_run";
  /** Estado após o dry-run — INVARIANTE: permanece 'ready_for_external_execution'. */
  readonly state: "ready_for_external_execution";
  /** Plano sanitizado do que SERIA feito. */
  readonly plan: ExecutionDryRunPlan;
}

// ---------------------------------------------------------------------------
// Plano por tipo de operação (texto sanitizado, sem PII/segredo/payload)
// ---------------------------------------------------------------------------

const planFor = (
  operation: BillingProvisioningOperationRecord,
): ExecutionDryRunPlan => {
  if (operation.operationType === "create_customer") {
    return {
      operationType: "create_customer",
      provider: "stripe",
      environment: "sandbox",
      wouldCreateObjectType: "customer",
      summary: "would create a Stripe sandbox customer for the linked billing account",
      steps: [
        "validate persisted approval state is ready_for_external_execution",
        "use the persisted idempotency key (never a request-provided key)",
        "would call Stripe sandbox to create a customer (NOT executed in dry-run)",
        "would record the external result via recordExternalResult (NOT executed)",
      ],
    };
  }
  // create_subscription
  return {
    operationType: "create_subscription",
    provider: "stripe",
    environment: "sandbox",
    wouldCreateObjectType: "subscription",
    summary: "would create a Stripe sandbox subscription for the linked billing account",
    steps: [
      "validate persisted approval state is ready_for_external_execution",
      "use the persisted idempotency key (never a request-provided key)",
      "would call Stripe sandbox to create a subscription on the mapped plan (NOT executed in dry-run)",
      "would record the external result via recordExternalResult (NOT executed)",
    ],
  };
};

/**
 * Produz o plano dry-run a partir do registro local. NÃO chama Stripe; NÃO muta
 * nada. Revalida os gates duros (provider/environment/state) como defesa em
 * profundidade — qualquer violação => DryRunGateError (o service já deveria ter
 * barrado antes).
 */
export const dryRun = (operation: BillingProvisioningOperationRecord): DryRunResult => {
  if (operation.provider !== "stripe") {
    throw new DryRunGateError("provider must be stripe");
  }
  if (operation.environment !== "sandbox") {
    throw new DryRunGateError("environment must be sandbox");
  }
  if (operation.state !== "ready_for_external_execution") {
    throw new DryRunGateError("operation must be ready_for_external_execution");
  }
  return {
    executed: false,
    mode: "dry_run",
    state: "ready_for_external_execution",
    plan: planFor(operation),
  };
};
