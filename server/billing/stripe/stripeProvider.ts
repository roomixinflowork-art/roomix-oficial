// Stripe Sandbox Subscription Sync (Fase B.1) — Domínio A (assinatura Roomix).
//
// Adapter Stripe que implementa as PORTAS da Fase A (providers/ports.ts), id
// 'stripe'. Sandbox-only, desabilitado por padrão, e NUNCA finge uma chamada.
//
// Garantias inegociáveis (spec 002 / plan B1.3 / constituição Art. II):
//   • status() reflete a config (loadStripeConfig); nunca expõe segredo.
//   • Leitura (getCustomer/getSubscription/getInvoice) exige sandbox pronto
//     (assertSandboxReady); sem config válida => StripeConfigError tipado.
//   • Escrita está DESABILITADA por padrão: prepareCreateCustomer/Subscription
//     LANÇAM StripeWriteDisabledError quando a flag de escrita não está ligada —
//     jamais retornam dado falso nem simulam efeito.
//   • Toda escrita tem idempotency key DETERMINÍSTICA (mesma intenção => mesma
//     key) — pré-requisito de idempotência externa.
//   • A escrita real exige SIMULTANEAMENTE: Stripe on + sandbox + sk_test +
//     flag de escrita (assertExternalWriteAllowed) + APROVAÇÃO HUMANA válida
//     (ações billing.* deferred do approvalDispatcher) + Price ID sandbox
//     mapeado + idempotency key. O ponto de escrita real (fetch à API Stripe
//     sandbox com sk_test) só é alcançado quando tudo acima é verdadeiro; NUNCA
//     é chamado em teste/seed/boot.
//   • Erros tipados e SANITIZADOS (sem corpo de resposta cru, sem segredo).
//   • NUNCA toca o Domínio B (pagamentos dos hotéis).

import type {
  BillingProviderId,
  InvoiceProvider,
  ProviderConnectionStatus,
  SubscriptionProvider,
} from "../providers/ports.ts";
import {
  isStripeExternalWriteAllowed,
  isStripeSandboxReady,
  loadStripeConfig,
  StripeConfigError,
  type StripeConfig,
} from "./stripeConfig.ts";

export const STRIPE_PROVIDER_ID: Extract<BillingProviderId, "stripe"> = "stripe";

/** Versão fixa da API enviada em toda chamada (defesa: nunca usa default mutável). */
const STRIPE_API_BASE = "https://api.stripe.com/v1";

// ---------------------------------------------------------------------------
// Erros tipados/sanitizados
// ---------------------------------------------------------------------------

export type StripeProviderErrorCode =
  | "STRIPE_WRITE_DISABLED"
  | "STRIPE_APPROVAL_REQUIRED"
  | "STRIPE_PRICE_NOT_MAPPED"
  | "STRIPE_READ_FAILED"
  | "STRIPE_WRITE_FAILED"
  | "STRIPE_RESPONSE_INVALID";

/** Escrita externa bloqueada (flag desligada). NÃO é falha de rede — é gate. */
export class StripeWriteDisabledError extends Error {
  readonly code: StripeProviderErrorCode = "STRIPE_WRITE_DISABLED";
  constructor(message = "external write is disabled (STRIPE_SANDBOX_WRITE_ENABLED!=true)") {
    super(`STRIPE_WRITE_DISABLED: ${message}`);
    this.name = "StripeWriteDisabledError";
  }
}

/** Falta aprovação humana válida para a escrita sandbox. */
export class StripeApprovalRequiredError extends Error {
  readonly code: StripeProviderErrorCode = "STRIPE_APPROVAL_REQUIRED";
  constructor(message = "human approval is required for sandbox external write") {
    super(`STRIPE_APPROVAL_REQUIRED: ${message}`);
    this.name = "StripeApprovalRequiredError";
  }
}

/** Plano sem Price ID sandbox mapeado (DP-B6) — escrita não pode prosseguir. */
export class StripePriceNotMappedError extends Error {
  readonly code: StripeProviderErrorCode = "STRIPE_PRICE_NOT_MAPPED";
  constructor(planCode: string) {
    super(`STRIPE_PRICE_NOT_MAPPED: no sandbox price for plan '${planCode}'`);
    this.name = "StripePriceNotMappedError";
  }
}

/** Erro de operação Stripe já SANITIZADO (sem corpo cru, sem segredo). */
export class StripeProviderError extends Error {
  constructor(
    readonly code: StripeProviderErrorCode,
    message: string,
    /** Status HTTP do provedor, quando aplicável (sem corpo). */
    readonly httpStatus?: number,
  ) {
    super(`${code}: ${message}`);
    this.name = "StripeProviderError";
  }
}

// ---------------------------------------------------------------------------
// Contratos de leitura/escrita (read-only por padrão)
// ---------------------------------------------------------------------------

export interface ExternalCustomerState {
  readonly externalId: string;
  readonly status: string;
}

export interface ExternalSubscriptionState {
  readonly externalId: string;
  readonly status: string;
}

export interface ExternalInvoiceState {
  readonly externalReference: string;
  readonly status: string;
}

/**
 * Aprovação humana já concedida (ação billing.* deferred do approvalDispatcher).
 * O adapter NÃO concede aprovação; apenas a EXIGE como prova. O caller (rota de
 * aprovação da Fase A) constrói isto a partir de um approval_request 'approved'.
 */
export interface HumanApprovalProof {
  /** id do approval_request aprovado (rastreável e auditável). */
  readonly approvalId: string;
  /** actionType billing.* que autoriza a escrita (ex.: billing.invoice.issue). */
  readonly actionType: string;
}

export interface PrepareCreateCustomerInput {
  /** id interno (Domínio A) da billing_account — base da idempotency key. */
  readonly internalBillingAccountId: string;
  /** aprovação humana válida (obrigatória). */
  readonly approval: HumanApprovalProof;
  /**
   * id do run de provisionamento controlado (Fase B.2) — rastreabilidade do
   * orquestrador. Quando presente, vira metadata[roomix_provisioning_run_id].
   * NUNCA é PII. Opcional para manter compatibilidade com a Fase B.1.
   */
  readonly provisioningRunId?: string;
  /**
   * id interno (Domínio A) da subscription que motivou este customer, quando
   * aplicável. Quando presente, vira metadata[roomix_subscription_id]. NUNCA é PII.
   */
  readonly subscriptionId?: string;
}

export interface PrepareCreateSubscriptionInput {
  readonly internalSubscriptionId: string;
  /** customer externo já existente (cus_...). */
  readonly externalCustomerId: string;
  /** Stripe Price ID sandbox já resolvido (price_...) — NUNCA hardcoded. */
  readonly externalPriceId: string;
  readonly approval: HumanApprovalProof;
}

/**
 * Plano de escrita preparado e GATED. Contém a idempotency key determinística e
 * os dados sanitizados; NÃO executa nada. A execução real só ocorre via
 * `executeGatedWrite`, que revalida todos os gates.
 */
export interface PreparedExternalWrite {
  readonly operation: "create_customer" | "create_subscription";
  readonly idempotencyKey: string;
  readonly approval: HumanApprovalProof;
  /** parâmetros sanitizados para o corpo da chamada (form-encoded no execute). */
  readonly params: Readonly<Record<string, string>>;
}

// ---------------------------------------------------------------------------
// Idempotency key determinística
// ---------------------------------------------------------------------------

/**
 * Key determinística: mesma intenção lógica => mesma key. Usa só ids internos
 * estáveis e o tipo de operação. NUNCA inclui timestamp, random ou segredo.
 */
export const buildIdempotencyKey = (
  operation: PreparedExternalWrite["operation"],
  internalId: string,
): string => `roomix:stripe:sandbox:${operation}:${internalId}`;

// ---------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------

export interface StripeProvider extends SubscriptionProvider, InvoiceProvider {
  readonly id: Extract<BillingProviderId, "stripe">;
  status(): Promise<ProviderConnectionStatus>;
  getCustomer(externalId: string): Promise<ExternalCustomerState | null>;
  getSubscription(externalId: string): Promise<ExternalSubscriptionState | null>;
  getInvoice(externalReference: string): Promise<ExternalInvoiceState | null>;
  /** Prepara (gated) a criação de customer sandbox. LANÇA se escrita desabilitada. */
  prepareCreateCustomer(input: PrepareCreateCustomerInput): PreparedExternalWrite;
  /** Prepara (gated) a criação de subscription sandbox. LANÇA se escrita desabilitada. */
  prepareCreateSubscription(input: PrepareCreateSubscriptionInput): PreparedExternalWrite;
  /**
   * Executa a escrita real preparada. Revalida TODOS os gates. Só chama a API
   * Stripe sandbox quando tudo é verdadeiro. NUNCA é chamado em teste padrão.
   */
  executeGatedWrite(prepared: PreparedExternalWrite): Promise<{ externalId: string }>;
}

/** Injeção opcional de fetch (testes podem passar um stub que NUNCA será chamado). */
export interface StripeProviderDeps {
  readonly config?: StripeConfig;
  readonly fetchImpl?: typeof fetch;
}

const sanitizeStatus = (value: unknown): string => {
  const text = String(value ?? "")
    .replace(/[ -]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
  return text || "unknown";
};

const sanitizeExternalId = (value: unknown): string =>
  String(value ?? "")
    .replace(/[^A-Za-z0-9_]/g, "")
    .slice(0, 255);

/** Garante leitura sandbox-pronta antes de qualquer chamada externa de leitura. */
const ensureReadable = (config: StripeConfig): string => {
  config.assertSandboxReady(); // lança StripeConfigError se não-pronto
  const key = config.getSecretKey();
  if (!key) {
    // Estado teoricamente inalcançável após assertSandboxReady — defensivo.
    throw new StripeConfigError("STRIPE_SECRET_KEY_MISSING", "secret unavailable post-assert");
  }
  return key;
};

export const createStripeProvider = (deps: StripeProviderDeps = {}): StripeProvider => {
  const config = deps.config ?? loadStripeConfig();
  // fetch é resolvido preguiçosamente no execute; nunca no boot.
  const getFetch = (): typeof fetch => {
    const impl = deps.fetchImpl ?? (globalThis.fetch as typeof fetch | undefined);
    if (!impl) {
      throw new StripeProviderError("STRIPE_WRITE_FAILED", "no fetch implementation available");
    }
    return impl;
  };

  // -- GET genérico sanitizado (read-only) -----------------------------------
  const getObject = async (
    path: string,
    id: string,
  ): Promise<Record<string, unknown> | null> => {
    const secretKey = ensureReadable(config);
    const externalId = sanitizeExternalId(id);
    if (!externalId) return null;
    const fetchImpl = getFetch();
    let response: Response;
    try {
      response = await fetchImpl(`${STRIPE_API_BASE}/${path}/${encodeURIComponent(externalId)}`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${secretKey}`,
          "Stripe-Version": config.apiVersion,
        },
      });
    } catch {
      // NUNCA propaga detalhe de rede cru (pode conter URL/host/segredo em proxies).
      throw new StripeProviderError("STRIPE_READ_FAILED", `read ${path} failed (network)`);
    }
    if (response.status === 404) return null;
    if (!response.ok) {
      throw new StripeProviderError("STRIPE_READ_FAILED", `read ${path} failed`, response.status);
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new StripeProviderError("STRIPE_RESPONSE_INVALID", `invalid ${path} response`);
    }
    if (!body || typeof body !== "object") {
      throw new StripeProviderError("STRIPE_RESPONSE_INVALID", `non-object ${path} response`);
    }
    return body as Record<string, unknown>;
  };

  const provider: StripeProvider = {
    id: STRIPE_PROVIDER_ID,

    async status(): Promise<ProviderConnectionStatus> {
      const ready = isStripeSandboxReady(config);
      return {
        provider: STRIPE_PROVIDER_ID,
        connected: ready,
        mode: "sandbox",
        detail: ready
          ? isStripeExternalWriteAllowed(config)
            ? "sandbox ready; external write enabled (still requires human approval)"
            : "sandbox ready; external write disabled (read-only)"
          : "stripe disabled or sandbox config incomplete",
      };
    },

    async getCustomer(externalId) {
      const obj = await getObject("customers", externalId);
      if (!obj) return null;
      return {
        externalId: sanitizeExternalId(obj.id) || sanitizeExternalId(externalId),
        // customer não tem status financeiro; refletimos 'deleted' quando aplicável.
        status: obj.deleted === true ? "deleted" : "active",
      };
    },

    async getSubscription(externalId) {
      const obj = await getObject("subscriptions", externalId);
      if (!obj) return null;
      return {
        externalId: sanitizeExternalId(obj.id) || sanitizeExternalId(externalId),
        status: sanitizeStatus(obj.status),
      };
    },

    async getInvoice(externalReference) {
      const obj = await getObject("invoices", externalReference);
      if (!obj) return null;
      return {
        externalReference: sanitizeExternalId(obj.id) || sanitizeExternalId(externalReference),
        status: sanitizeStatus(obj.status),
      };
    },

    prepareCreateCustomer(input) {
      // GATE 1: escrita externa precisa estar habilitada (sandbox + sk_test + flag).
      if (!isStripeExternalWriteAllowed(config)) throw new StripeWriteDisabledError();
      // GATE 2: aprovação humana obrigatória.
      if (!input.approval?.approvalId || !input.approval?.actionType) {
        throw new StripeApprovalRequiredError();
      }
      const idempotencyKey = buildIdempotencyKey("create_customer", input.internalBillingAccountId);
      // Apenas metadata interno; NUNCA email/nome/PII do cliente nesta fase.
      // Base preserva billing_account_id + environment=sandbox (Fase B.1);
      // run_id/subscription_id são acréscimos OPCIONais de rastreabilidade (B.2).
      const params: Record<string, string> = {
        "metadata[roomix_billing_account_id]": sanitizeExternalId(input.internalBillingAccountId),
        "metadata[roomix_environment]": "sandbox",
      };
      const provisioningRunId = sanitizeExternalId(input.provisioningRunId);
      if (provisioningRunId) {
        params["metadata[roomix_provisioning_run_id]"] = provisioningRunId;
      }
      const subscriptionId = sanitizeExternalId(input.subscriptionId);
      if (subscriptionId) {
        params["metadata[roomix_subscription_id]"] = subscriptionId;
      }
      return {
        operation: "create_customer",
        idempotencyKey,
        approval: input.approval,
        params: Object.freeze(params),
      };
    },

    prepareCreateSubscription(input) {
      if (!isStripeExternalWriteAllowed(config)) throw new StripeWriteDisabledError();
      if (!input.approval?.approvalId || !input.approval?.actionType) {
        throw new StripeApprovalRequiredError();
      }
      const price = sanitizeExternalId(input.externalPriceId);
      if (!price) throw new StripePriceNotMappedError("(empty price id)");
      const customer = sanitizeExternalId(input.externalCustomerId);
      const idempotencyKey = buildIdempotencyKey("create_subscription", input.internalSubscriptionId);
      return {
        operation: "create_subscription",
        idempotencyKey,
        approval: input.approval,
        params: Object.freeze({
          customer,
          "items[0][price]": price,
          "metadata[roomix_subscription_id]": sanitizeExternalId(input.internalSubscriptionId),
          "metadata[roomix_environment]": "sandbox",
        }),
      };
    },

    async executeGatedWrite(prepared) {
      // Revalida TODOS os gates no momento da execução (defesa em profundidade).
      config.assertExternalWriteAllowed(); // lança StripeConfigError se desligado
      if (!isStripeExternalWriteAllowed(config)) throw new StripeWriteDisabledError();
      if (!prepared.approval?.approvalId || !prepared.approval?.actionType) {
        throw new StripeApprovalRequiredError();
      }
      if (!prepared.idempotencyKey) {
        throw new StripeProviderError("STRIPE_WRITE_FAILED", "missing idempotency key");
      }
      const secretKey = ensureReadable(config);
      const path = prepared.operation === "create_customer" ? "customers" : "subscriptions";
      const fetchImpl = getFetch();

      const body = new URLSearchParams();
      for (const [k, v] of Object.entries(prepared.params)) body.append(k, v);

      let response: Response;
      try {
        response = await fetchImpl(`${STRIPE_API_BASE}/${path}`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${secretKey}`,
            "Stripe-Version": config.apiVersion,
            "Idempotency-Key": prepared.idempotencyKey,
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: body.toString(),
        });
      } catch {
        throw new StripeProviderError("STRIPE_WRITE_FAILED", `write ${path} failed (network)`);
      }
      if (!response.ok) {
        throw new StripeProviderError("STRIPE_WRITE_FAILED", `write ${path} failed`, response.status);
      }
      let parsed: unknown;
      try {
        parsed = await response.json();
      } catch {
        throw new StripeProviderError("STRIPE_RESPONSE_INVALID", `invalid ${path} response`);
      }
      const externalId =
        parsed && typeof parsed === "object"
          ? sanitizeExternalId((parsed as Record<string, unknown>).id)
          : "";
      if (!externalId) {
        throw new StripeProviderError("STRIPE_RESPONSE_INVALID", `missing id in ${path} response`);
      }
      return { externalId };
    },
  };

  return provider;
};
