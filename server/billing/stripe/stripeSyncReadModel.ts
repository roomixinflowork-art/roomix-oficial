// Stripe Sandbox Controlled Provisioning (Fase B.2) — Domínio A (assinatura Roomix).
//
// READ MODEL seguro do estado de sincronização Stripe (sandbox). Projeta apenas
// dados INTERNOS do Domínio A: existência de refs (customer/subscription/invoice)
// e o estado de validação do mapeamento plano->Price. NUNCA expõe segredo,
// metadata de provedor, payload de webhook nem PII. Não chama rede. Não muda nada.
//
// É seguro serializar/logar a saída deste módulo: contém só ids internos, ids
// externos (cus_/sub_/in_/price_, que NÃO são segredos) e flags/contadores.
//
// Domínio A apenas. NUNCA referencia o Domínio B.

import { isStripeExternalWriteAllowed, isStripeSandboxReady, loadStripeConfig, type StripeConfig } from "./stripeConfig.ts";
import type {
  BillingExternalEnvironment,
  BillingExternalProvider,
  BillingExternalRefsStore,
} from "../../db/billingExternalRefsRepository.ts";
import type {
  BillingPlanPriceMapStore,
  PlanPriceValidationStatus,
} from "../../db/billingPlanPriceMapRepository.ts";

const PROVIDER: BillingExternalProvider = "stripe";
const ENVIRONMENT: BillingExternalEnvironment = "sandbox";

export interface StripeSyncConfigStatus {
  readonly enabled: boolean;
  readonly sandboxReady: boolean;
  readonly externalWriteAllowed: boolean;
  /** Versão da API (não-segredo). */
  readonly apiVersion: string;
}

/** Projeção segura do estado de provisionamento de uma conta de billing. */
export interface BillingAccountSyncView {
  readonly billingAccountId: string;
  /** id externo do customer (cus_...), se mapeado. null caso contrário. */
  readonly customerExternalId: string | null;
  readonly hasCustomer: boolean;
}

/** Projeção segura do estado de provisionamento de uma assinatura. */
export interface SubscriptionSyncView {
  readonly subscriptionId: string;
  readonly subscriptionExternalId: string | null;
  readonly hasSubscription: boolean;
}

/** Projeção segura do estado de validação de um mapeamento plano->Price. */
export interface PlanPriceSyncView {
  readonly planCode: string;
  /** Stripe Price ID (price_...) — identificador público, não-segredo. */
  readonly externalPriceId: string | null;
  readonly active: boolean;
  readonly validationStatus: PlanPriceValidationStatus;
  readonly lastValidatedAt: string | null;
  /** true só quando o Price está pronto para provisionar (ativo + validado). */
  readonly readyForProvisioning: boolean;
}

export interface StripeSyncReadModelDeps {
  readonly refsStore: BillingExternalRefsStore;
  readonly planPriceMapStore: BillingPlanPriceMapStore;
  readonly config?: StripeConfig;
}

export interface StripeSyncReadModel {
  configStatus(): StripeSyncConfigStatus;
  billingAccountView(billingAccountId: string): Promise<BillingAccountSyncView>;
  subscriptionView(subscriptionId: string): Promise<SubscriptionSyncView>;
  planPriceViews(): Promise<readonly PlanPriceSyncView[]>;
}

const sanitizeId = (value: unknown): string =>
  String(value ?? "")
    .replace(/[^A-Za-z0-9_-]/g, "")
    .slice(0, 255);

export const createStripeSyncReadModel = (deps: StripeSyncReadModelDeps): StripeSyncReadModel => {
  const config = deps.config ?? loadStripeConfig();

  const findExternalId = async (
    internalType: "billing_account" | "subscription",
    internalId: string,
    externalObjectType: "customer" | "subscription",
  ): Promise<string | null> => {
    const refs = await deps.refsStore.findByInternal({
      provider: PROVIDER,
      environment: ENVIRONMENT,
      internalType,
      internalId,
    });
    const ref = refs.find((r) => r.externalObjectType === externalObjectType);
    return ref ? ref.externalObjectId : null;
  };

  return {
    configStatus() {
      return {
        enabled: config.enabled,
        sandboxReady: isStripeSandboxReady(config),
        externalWriteAllowed: isStripeExternalWriteAllowed(config),
        apiVersion: config.apiVersion,
      };
    },

    async billingAccountView(billingAccountId) {
      const id = sanitizeId(billingAccountId);
      const customerExternalId = id ? await findExternalId("billing_account", id, "customer") : null;
      return {
        billingAccountId: id,
        customerExternalId,
        hasCustomer: customerExternalId !== null,
      };
    },

    async subscriptionView(subscriptionId) {
      const id = sanitizeId(subscriptionId);
      const subscriptionExternalId = id ? await findExternalId("subscription", id, "subscription") : null;
      return {
        subscriptionId: id,
        subscriptionExternalId,
        hasSubscription: subscriptionExternalId !== null,
      };
    },

    async planPriceViews() {
      const mappings = await deps.planPriceMapStore.listMappings({
        provider: PROVIDER,
        environment: ENVIRONMENT,
        includeInactive: true,
      });
      return mappings.map((m) => ({
        planCode: m.planCode,
        externalPriceId: m.externalPriceId || null,
        active: m.active,
        validationStatus: m.validationStatus,
        lastValidatedAt: m.lastValidatedAt,
        readyForProvisioning: m.active && m.validationStatus === "valid",
      }));
    },
  };
};
