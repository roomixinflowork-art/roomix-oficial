// Stripe Sandbox Controlled Provisioning (Fase B.2) — Domínio A (assinatura Roomix).
//
// Serviço de ORQUESTRAÇÃO do provisionamento controlado. NÃO reimplementa escrita:
// usa as primitivas gated já existentes do stripeProvider
// (prepareCreateCustomer/prepareCreateSubscription + executeGatedWrite +
// buildIdempotencyKey). Adiciona apenas: (1) verificação de pré-condições, (2)
// idempotência sobre billing_external_refs (não recria objeto já mapeado) e (3)
// auditoria SANITIZADA. (ADR-005 D1/D3.)
//
// Garantias inegociáveis (ADR-005 / constituição Art. II):
//   • TODAS as pré-condições antes de qualquer escrita: Stripe on + sandbox +
//     sk_test + STRIPE_SANDBOX_WRITE_ENABLED + aprovação humana válida +
//     billingAccount informado + (para subscription) Customer mapeado + Price
//     mapeado E validado (validation_status='valid') + plano ativo.
//   • Idempotente: ref externa EXISTENTE de customer/subscription => retorna a
//     existente, NÃO cria de novo (a idempotency key determinística reforça no
//     provider). Grava a ref SOMENTE após a Stripe confirmar o objeto. NOTA:
//     billing_external_refs NÃO tem coluna active/soft-delete — toda ref é
//     permanente; a unicidade externa (UNIQUE provider+environment+
//     external_object_type+external_object_id) é o que garante "existe uma só".
//   • NUNCA marca Invoice paid, NUNCA altera MRR/acesso/plano. NUNCA finge
//     sucesso. NUNCA cria em boot/migration/seed/teste offline (o caminho de
//     escrita só é alcançado sob todos os gates + fetch real injetado).
//   • Erros tipados e SANITIZADOS (ProvisioningPreconditionError); audit sem
//     segredo/PII/payload.
//   • Domínio A apenas. NUNCA referencia o Domínio B.

import crypto from "node:crypto";
import {
  isStripeExternalWriteAllowed,
  loadStripeConfig,
  type StripeConfig,
} from "./stripeConfig.ts";
import {
  buildIdempotencyKey,
  type HumanApprovalProof,
  type StripeProvider,
} from "./stripeProvider.ts";
import type {
  BillingExternalEnvironment,
  BillingExternalProvider,
  BillingExternalRefRecord,
  BillingExternalRefsStore,
} from "../../db/billingExternalRefsRepository.ts";
import type { BillingPlanPriceMapStore } from "../../db/billingPlanPriceMapRepository.ts";

const PROVIDER: BillingExternalProvider = "stripe";
const ENVIRONMENT: BillingExternalEnvironment = "sandbox";

// ---------------------------------------------------------------------------
// Erros tipados / sanitizados
// ---------------------------------------------------------------------------

export type ProvisioningErrorCode =
  | "STRIPE_DISABLED"
  | "WRITE_NOT_ALLOWED"
  | "APPROVAL_REQUIRED"
  | "BILLING_ACCOUNT_REQUIRED"
  | "SUBSCRIPTION_ID_REQUIRED"
  | "PLAN_CODE_REQUIRED"
  | "CUSTOMER_NOT_PROVISIONED"
  | "PRICE_NOT_MAPPED"
  | "PRICE_NOT_VALIDATED";

/**
 * Pré-condição de provisionamento não satisfeita. NÃO é falha de rede — é gate.
 * Mensagem estável e SANITIZADA (sem segredo/PII/payload).
 */
export class ProvisioningPreconditionError extends Error {
  readonly code: ProvisioningErrorCode;
  constructor(code: ProvisioningErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.code = code;
    this.name = "ProvisioningPreconditionError";
  }
}

// ---------------------------------------------------------------------------
// Auditoria injetável (sanitizada). O serviço NÃO importa server/security.ts;
// o caller injeta um sink que delega ao helper de audit persistente do projeto
// (recordPersistentAuditLog). Metadata é mínima e nunca contém segredo/PII.
// ---------------------------------------------------------------------------

export interface ProvisioningAuditEvent {
  readonly action: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly outcome: "created" | "reused" | "blocked" | "failed";
  readonly metadata: Readonly<Record<string, string>>;
}

export type ProvisioningAuditSink = (event: ProvisioningAuditEvent) => void | Promise<void>;

// ---------------------------------------------------------------------------
// Dependências injetáveis
// ---------------------------------------------------------------------------

export interface ProvisioningRunIdGenerator {
  (): string;
}

export interface StripeProvisioningServiceDeps {
  readonly config?: StripeConfig;
  readonly provider: StripeProvider;
  readonly refsStore: BillingExternalRefsStore;
  readonly planPriceMapStore: BillingPlanPriceMapStore;
  /** Audit sanitizado (sem segredo/PII). Opcional; default no-op. */
  readonly audit?: ProvisioningAuditSink;
  /** Gerador de run id determinístico/injetável (testes passam um estável). */
  readonly generateRunId?: ProvisioningRunIdGenerator;
}

// ---------------------------------------------------------------------------
// Entradas / saídas
// ---------------------------------------------------------------------------

export interface ProvisionCustomerInput {
  readonly billingAccountId: string;
  readonly approval: HumanApprovalProof;
  /** Run id explícito; se ausente, o serviço gera um. */
  readonly provisioningRunId?: string;
}

export interface ProvisionSubscriptionInput {
  readonly subscriptionId: string;
  readonly billingAccountId: string;
  readonly planCode: string;
  readonly approval: HumanApprovalProof;
  readonly provisioningRunId?: string;
}

export interface ProvisionResult {
  /** id externo (cus_.../sub_...) SANITIZADO. */
  readonly externalId: string;
  /** ref local resultante. */
  readonly ref: BillingExternalRefRecord;
  /** true se já existia (idempotência) e nada novo foi criado na Stripe. */
  readonly reused: boolean;
  /** run id usado (rastreabilidade). */
  readonly provisioningRunId: string;
}

export interface StripeProvisioningService {
  provisionCustomer(input: ProvisionCustomerInput): Promise<ProvisionResult>;
  provisionSubscription(input: ProvisionSubscriptionInput): Promise<ProvisionResult>;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const sanitizeId = (value: unknown): string =>
  String(value ?? "")
    .replace(/[^A-Za-z0-9_-]/g, "")
    .slice(0, 255);

const isApprovalValid = (approval: HumanApprovalProof | undefined): boolean =>
  Boolean(approval?.approvalId && approval?.actionType);

// ---------------------------------------------------------------------------
// Implementação
// ---------------------------------------------------------------------------

export const createStripeProvisioningService = (
  deps: StripeProvisioningServiceDeps,
): StripeProvisioningService => {
  const config = deps.config ?? loadStripeConfig();
  const audit: ProvisioningAuditSink = deps.audit ?? (() => undefined);
  const generateRunId: ProvisioningRunIdGenerator =
    deps.generateRunId ?? (() => `prov-${crypto.randomUUID()}`);

  const emit = async (event: ProvisioningAuditEvent): Promise<void> => {
    try {
      await audit(event);
    } catch {
      // Auditoria nunca derruba o fluxo de provisionamento.
    }
  };

  /** Gate base comum: Stripe pronto p/ escrita + aprovação humana. */
  const assertWriteGates = (approval: HumanApprovalProof | undefined): void => {
    if (!config.enabled) {
      throw new ProvisioningPreconditionError("STRIPE_DISABLED", "stripe integration is disabled");
    }
    if (!isStripeExternalWriteAllowed(config)) {
      throw new ProvisioningPreconditionError(
        "WRITE_NOT_ALLOWED",
        "sandbox external write is not allowed (sandbox not ready / sk_test missing / flag off)",
      );
    }
    if (!isApprovalValid(approval)) {
      throw new ProvisioningPreconditionError("APPROVAL_REQUIRED", "valid human approval is required");
    }
  };

  // Idempotência: procura uma ref EXISTENTE (sem soft-delete; UNIQUE externo
  // garante unicidade). billing_external_refs não tem coluna active — qualquer
  // ref encontrada é a verdade permanente do vínculo.
  const findExistingRef = async (
    internalType: BillingExternalRefRecord["internalType"],
    internalId: string,
    externalObjectType: BillingExternalRefRecord["externalObjectType"],
  ): Promise<BillingExternalRefRecord | null> => {
    const refs = await deps.refsStore.findByInternal({
      provider: PROVIDER,
      environment: ENVIRONMENT,
      internalType,
      internalId,
    });
    return refs.find((ref) => ref.externalObjectType === externalObjectType) ?? null;
  };

  return {
    async provisionCustomer(input) {
      const billingAccountId = sanitizeId(input.billingAccountId);
      if (!billingAccountId) {
        throw new ProvisioningPreconditionError(
          "BILLING_ACCOUNT_REQUIRED",
          "billingAccountId is required",
        );
      }
      assertWriteGates(input.approval);

      const provisioningRunId = sanitizeId(input.provisioningRunId) || generateRunId();

      // Idempotência: ref de customer já existente => retorna existente, NÃO cria
      // (sem soft-delete; UNIQUE externo garante unicidade).
      const existing = await findExistingRef("billing_account", billingAccountId, "customer");
      if (existing) {
        await emit({
          action: "billing.stripe.provisioning.customer.reused",
          entityType: "billing_external_ref",
          entityId: existing.id,
          outcome: "reused",
          metadata: { billing_account_id: billingAccountId, provisioning_run_id: provisioningRunId },
        });
        return {
          externalId: existing.externalObjectId,
          ref: existing,
          reused: true,
          provisioningRunId,
        };
      }

      // prepara (gates revalidados no provider) -> executa escrita real gated.
      const prepared = deps.provider.prepareCreateCustomer({
        internalBillingAccountId: billingAccountId,
        approval: input.approval,
        provisioningRunId,
      });
      let externalId: string;
      try {
        const written = await deps.provider.executeGatedWrite(prepared);
        externalId = sanitizeId(written.externalId);
      } catch (error) {
        await emit({
          action: "billing.stripe.provisioning.customer.failed",
          entityType: "billing_account",
          entityId: billingAccountId,
          outcome: "failed",
          metadata: {
            billing_account_id: billingAccountId,
            provisioning_run_id: provisioningRunId,
            error_code: error instanceof Error ? error.name : "unknown",
          },
        });
        throw error;
      }
      if (!externalId) {
        // Defesa: nunca grava ref sem id externo válido (nunca finge sucesso).
        await emit({
          action: "billing.stripe.provisioning.customer.failed",
          entityType: "billing_account",
          entityId: billingAccountId,
          outcome: "failed",
          metadata: { billing_account_id: billingAccountId, provisioning_run_id: provisioningRunId },
        });
        throw new ProvisioningPreconditionError(
          "WRITE_NOT_ALLOWED",
          "stripe did not return a valid customer id",
        );
      }

      // Grava a ref SOMENTE após a resposta válida (ADR-005 D3).
      const ref = await deps.refsStore.upsertRef({
        provider: PROVIDER,
        environment: ENVIRONMENT,
        internalType: "billing_account",
        internalId: billingAccountId,
        externalObjectType: "customer",
        externalObjectId: externalId,
      });
      await emit({
        action: "billing.stripe.provisioning.customer.created",
        entityType: "billing_external_ref",
        entityId: ref.id,
        outcome: "created",
        metadata: {
          billing_account_id: billingAccountId,
          provisioning_run_id: provisioningRunId,
          idempotency_key: prepared.idempotencyKey,
        },
      });
      return { externalId, ref, reused: false, provisioningRunId };
    },

    async provisionSubscription(input) {
      const subscriptionId = sanitizeId(input.subscriptionId);
      const billingAccountId = sanitizeId(input.billingAccountId);
      const planCode = String(input.planCode ?? "").trim();
      if (!subscriptionId) {
        throw new ProvisioningPreconditionError(
          "SUBSCRIPTION_ID_REQUIRED",
          "subscriptionId is required",
        );
      }
      if (!billingAccountId) {
        throw new ProvisioningPreconditionError(
          "BILLING_ACCOUNT_REQUIRED",
          "billingAccountId is required",
        );
      }
      if (!planCode) {
        throw new ProvisioningPreconditionError("PLAN_CODE_REQUIRED", "planCode is required");
      }
      assertWriteGates(input.approval);

      const provisioningRunId = sanitizeId(input.provisioningRunId) || generateRunId();

      // Idempotência: subscription já mapeada (ref existente) => retorna existente,
      // NÃO cria (sem soft-delete; UNIQUE externo garante unicidade).
      const existingSub = await findExistingRef("subscription", subscriptionId, "subscription");
      if (existingSub) {
        await emit({
          action: "billing.stripe.provisioning.subscription.reused",
          entityType: "billing_external_ref",
          entityId: existingSub.id,
          outcome: "reused",
          metadata: {
            subscription_id: subscriptionId,
            billing_account_id: billingAccountId,
            plan_code: planCode,
            provisioning_run_id: provisioningRunId,
          },
        });
        return {
          externalId: existingSub.externalObjectId,
          ref: existingSub,
          reused: true,
          provisioningRunId,
        };
      }

      // Customer já provisionado (ref existente) é OBRIGATÓRIO.
      const customerRef = await findExistingRef("billing_account", billingAccountId, "customer");
      if (!customerRef) {
        await emit({
          action: "billing.stripe.provisioning.subscription.blocked",
          entityType: "subscription",
          entityId: subscriptionId,
          outcome: "blocked",
          metadata: {
            subscription_id: subscriptionId,
            billing_account_id: billingAccountId,
            reason: "CUSTOMER_NOT_PROVISIONED",
          },
        });
        throw new ProvisioningPreconditionError(
          "CUSTOMER_NOT_PROVISIONED",
          "customer must be provisioned (existing external ref) before subscription",
        );
      }

      // Price mapeado E validado ('valid'). Rejeita missing/divergent/livemode/pending.
      const mapping = await deps.planPriceMapStore.getMapping({
        planCode,
        provider: PROVIDER,
        environment: ENVIRONMENT,
      });
      if (!mapping || !mapping.active || !mapping.externalPriceId) {
        await emit({
          action: "billing.stripe.provisioning.subscription.blocked",
          entityType: "subscription",
          entityId: subscriptionId,
          outcome: "blocked",
          metadata: { subscription_id: subscriptionId, plan_code: planCode, reason: "PRICE_NOT_MAPPED" },
        });
        throw new ProvisioningPreconditionError(
          "PRICE_NOT_MAPPED",
          `no active sandbox price mapped for plan '${planCode}'`,
        );
      }
      if (mapping.validationStatus !== "valid") {
        await emit({
          action: "billing.stripe.provisioning.subscription.blocked",
          entityType: "subscription",
          entityId: subscriptionId,
          outcome: "blocked",
          metadata: {
            subscription_id: subscriptionId,
            plan_code: planCode,
            reason: "PRICE_NOT_VALIDATED",
            validation_status: mapping.validationStatus,
          },
        });
        throw new ProvisioningPreconditionError(
          "PRICE_NOT_VALIDATED",
          `price for plan '${planCode}' is not validated (status=${mapping.validationStatus})`,
        );
      }

      const prepared = deps.provider.prepareCreateSubscription({
        internalSubscriptionId: subscriptionId,
        externalCustomerId: customerRef.externalObjectId,
        externalPriceId: mapping.externalPriceId,
        approval: input.approval,
      });
      let externalId: string;
      try {
        const written = await deps.provider.executeGatedWrite(prepared);
        externalId = sanitizeId(written.externalId);
      } catch (error) {
        await emit({
          action: "billing.stripe.provisioning.subscription.failed",
          entityType: "subscription",
          entityId: subscriptionId,
          outcome: "failed",
          metadata: {
            subscription_id: subscriptionId,
            billing_account_id: billingAccountId,
            plan_code: planCode,
            provisioning_run_id: provisioningRunId,
            error_code: error instanceof Error ? error.name : "unknown",
          },
        });
        throw error;
      }
      if (!externalId) {
        await emit({
          action: "billing.stripe.provisioning.subscription.failed",
          entityType: "subscription",
          entityId: subscriptionId,
          outcome: "failed",
          metadata: { subscription_id: subscriptionId, provisioning_run_id: provisioningRunId },
        });
        throw new ProvisioningPreconditionError(
          "WRITE_NOT_ALLOWED",
          "stripe did not return a valid subscription id",
        );
      }

      const ref = await deps.refsStore.upsertRef({
        provider: PROVIDER,
        environment: ENVIRONMENT,
        internalType: "subscription",
        internalId: subscriptionId,
        externalObjectType: "subscription",
        externalObjectId: externalId,
      });
      await emit({
        action: "billing.stripe.provisioning.subscription.created",
        entityType: "billing_external_ref",
        entityId: ref.id,
        outcome: "created",
        metadata: {
          subscription_id: subscriptionId,
          billing_account_id: billingAccountId,
          plan_code: planCode,
          provisioning_run_id: provisioningRunId,
          idempotency_key: prepared.idempotencyKey,
        },
      });
      return { externalId, ref, reused: false, provisioningRunId };
    },
  };
};

// Re-export utilitário (idempotency key) para callers/inspeção sem reimportar o provider.
export { buildIdempotencyKey };
