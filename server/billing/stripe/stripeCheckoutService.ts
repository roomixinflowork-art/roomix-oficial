// Roomix Billing & Payments Production Delivery (006) — Domínio A (assinatura Roomix).
//
// Serviço de CHECKOUT SESSION hosted da Stripe. Cria uma sessão de checkout
// (modo 'subscription') HOSTED — o Roomix NUNCA coleta cartão, NUNCA armazena
// cartão, NUNCA usa Payment Element. O cliente é redirecionado para a página
// hospedada pela Stripe; o sucesso/cancelamento volta para as URLs do config.
//
// Garantias inegociáveis (spec 006 §Stripe.3 / constituição Art. II):
//   • Desabilitado por padrão: createCheckoutSession LANÇA se os gates não
//     estiverem TODOS satisfeitos (isStripeCheckoutAllowed + aprovação humana
//     válida + Price mapeado E validado + Customer ref existente).
//   • TODA escrita externa é GATED: enabled + sandbox pronto + sk_test +
//     STRIPE_TEST_WRITES_ENABLED + STRIPE_CHECKOUT_ENABLED + aprovação humana.
//   • Idempotency key DETERMINÍSTICA (mesma intenção => mesma key); sem random/
//     timestamp na key.
//   • success_url / cancel_url vêm do CONFIG (nunca hardcoded); overrides
//     opcionais são validados como http(s).
//   • A chamada real a checkout.sessions.create (fetch à API Stripe) só é
//     alcançada sob TODOS os gates; fetch é INJETÁVEL e NUNCA chamado em
//     teste/seed/boot/migration.
//   • Retorno SANITIZADO ({ url, sessionId }); erros tipados/sanitizados (sem
//     corpo cru, sem segredo, sem PII).
//   • Persiste a ref do checkout (billing_external_refs) SOMENTE após a resposta
//     válida da Stripe (nunca finge sucesso).
//   • Domínio A apenas. NUNCA referencia o Domínio B.

import {
  isStripeCheckoutAllowed,
  loadStripeConfig,
  type StripeConfig,
} from "./stripeConfig.ts";
import type { HumanApprovalProof } from "./stripeProvider.ts";
import type {
  BillingExternalEnvironment,
  BillingExternalProvider,
  BillingExternalRefsStore,
} from "../../db/billingExternalRefsRepository.ts";
import type { BillingPlanPriceMapStore } from "../../db/billingPlanPriceMapRepository.ts";

const PROVIDER: BillingExternalProvider = "stripe";
const ENVIRONMENT: BillingExternalEnvironment = "sandbox";
const STRIPE_API_BASE = "https://api.stripe.com/v1";

// ---------------------------------------------------------------------------
// Erros tipados / sanitizados
// ---------------------------------------------------------------------------

export type CheckoutErrorCode =
  | "CHECKOUT_DISABLED"
  | "APPROVAL_REQUIRED"
  | "BILLING_ACCOUNT_REQUIRED"
  | "PLAN_CODE_REQUIRED"
  | "CUSTOMER_NOT_PROVISIONED"
  | "PRICE_NOT_MAPPED"
  | "PRICE_NOT_VALIDATED"
  | "RETURN_URL_MISSING"
  | "RETURN_URL_INVALID"
  | "CHECKOUT_WRITE_FAILED"
  | "CHECKOUT_RESPONSE_INVALID";

/**
 * Pré-condição / falha de checkout. NÃO é falha de rede genérica — é gate ou
 * resposta inválida. Mensagem estável e SANITIZADA (sem segredo/PII/payload).
 */
export class CheckoutError extends Error {
  readonly code: CheckoutErrorCode;
  /** Status HTTP do provedor, quando aplicável (sem corpo). */
  readonly httpStatus?: number;
  constructor(code: CheckoutErrorCode, message: string, httpStatus?: number) {
    super(`${code}: ${message}`);
    this.code = code;
    this.httpStatus = httpStatus;
    this.name = "CheckoutError";
  }
}

// ---------------------------------------------------------------------------
// Entradas / saídas
// ---------------------------------------------------------------------------

export interface CreateCheckoutSessionInput {
  /** id interno (Domínio A) da billing_account. */
  readonly billingAccountId: string;
  /** Customer externo já provisionado (cus_...). Vínculo obrigatório. */
  readonly externalCustomerId: string;
  /** plano Roomix cujo Price mapeado/validado será usado. */
  readonly planCode: string;
  /** aprovação humana válida (obrigatória). */
  readonly approval: HumanApprovalProof;
  /** override opcional de success_url (validado http(s)); default do config. */
  readonly successUrl?: string;
  /** override opcional de cancel_url (validado http(s)); default do config. */
  readonly cancelUrl?: string;
}

export interface CheckoutSessionResult {
  /** URL hospedada da Stripe (cs_...). SANITIZADA. */
  readonly url: string;
  /** id da Checkout Session (cs_...). SANITIZADO. */
  readonly sessionId: string;
  /** true se um Price validado foi usado (sempre true em sucesso). */
  readonly planCode: string;
}

export interface StripeCheckoutServiceDeps {
  readonly config?: StripeConfig;
  readonly refsStore: BillingExternalRefsStore;
  readonly planPriceMapStore: BillingPlanPriceMapStore;
  /** fetch injetável; NUNCA chamado em teste (caminho gated). */
  readonly fetchImpl?: typeof fetch;
}

export interface StripeCheckoutService {
  createCheckoutSession(input: CreateCheckoutSessionInput): Promise<CheckoutSessionResult>;
}

// ---------------------------------------------------------------------------
// Helpers (puros, sem rede)
// ---------------------------------------------------------------------------

const sanitizeId = (value: unknown): string =>
  String(value ?? "")
    .replace(/[^A-Za-z0-9_-]/g, "")
    .slice(0, 255);

/** Aceita só http(s) válido; rejeita javascript:, data:, etc. NUNCA loga a URL. */
const isSafeUrl = (value: string): boolean => {
  try {
    const u = new URL(value);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
};

const isApprovalValid = (approval: HumanApprovalProof | undefined): boolean =>
  Boolean(approval?.approvalId && approval?.actionType);

/**
 * Idempotency key determinística do checkout: mesma intenção lógica (mesma
 * billing_account + plano + customer) => mesma key. Sem timestamp/random/segredo.
 */
export const buildCheckoutIdempotencyKey = (
  billingAccountId: string,
  planCode: string,
  externalCustomerId: string,
): string =>
  `roomix:stripe:sandbox:checkout:${sanitizeId(billingAccountId)}:${String(planCode).trim()}:${sanitizeId(
    externalCustomerId,
  )}`;

// ---------------------------------------------------------------------------
// Implementação
// ---------------------------------------------------------------------------

export const createStripeCheckoutService = (
  deps: StripeCheckoutServiceDeps,
): StripeCheckoutService => {
  const config = deps.config ?? loadStripeConfig();

  // fetch resolvido preguiçosamente; nunca no boot.
  const getFetch = (): typeof fetch => {
    const impl = deps.fetchImpl ?? (globalThis.fetch as typeof fetch | undefined);
    if (!impl) {
      throw new CheckoutError("CHECKOUT_WRITE_FAILED", "no fetch implementation available");
    }
    return impl;
  };

  return {
    async createCheckoutSession(input) {
      // GATE 1: checkout precisa estar habilitado (enabled + sandbox + escrita +
      // STRIPE_CHECKOUT_ENABLED). Reaproveita a única fonte de regras.
      if (!isStripeCheckoutAllowed(config)) {
        throw new CheckoutError(
          "CHECKOUT_DISABLED",
          "checkout is disabled (needs enabled + sandbox ready + test writes + STRIPE_CHECKOUT_ENABLED)",
        );
      }
      // GATE 2: aprovação humana obrigatória.
      if (!isApprovalValid(input.approval)) {
        throw new CheckoutError("APPROVAL_REQUIRED", "valid human approval is required");
      }

      const billingAccountId = sanitizeId(input.billingAccountId);
      if (!billingAccountId) {
        throw new CheckoutError("BILLING_ACCOUNT_REQUIRED", "billingAccountId is required");
      }
      const planCode = String(input.planCode ?? "").trim();
      if (!planCode) {
        throw new CheckoutError("PLAN_CODE_REQUIRED", "planCode is required");
      }
      const externalCustomerId = sanitizeId(input.externalCustomerId);
      if (!externalCustomerId) {
        throw new CheckoutError(
          "CUSTOMER_NOT_PROVISIONED",
          "externalCustomerId (cus_...) is required",
        );
      }

      // GATE 3: a ref de customer DEVE existir e bater com o id informado (nunca
      // criamos checkout p/ um customer não vinculado a este billing account).
      const customerRefs = await deps.refsStore.findByInternal({
        provider: PROVIDER,
        environment: ENVIRONMENT,
        internalType: "billing_account",
        internalId: billingAccountId,
      });
      const customerRef = customerRefs.find(
        (ref) => ref.externalObjectType === "customer" && ref.externalObjectId === externalCustomerId,
      );
      if (!customerRef) {
        throw new CheckoutError(
          "CUSTOMER_NOT_PROVISIONED",
          "customer must be provisioned and linked to this billing account before checkout",
        );
      }

      // GATE 4: Price mapeado E validado ('valid'). Rejeita missing/divergent/
      // livemode/pending — exatamente como o provisioning service.
      const mapping = await deps.planPriceMapStore.getMapping({
        planCode,
        provider: PROVIDER,
        environment: ENVIRONMENT,
      });
      if (!mapping || !mapping.active || !mapping.externalPriceId) {
        throw new CheckoutError(
          "PRICE_NOT_MAPPED",
          `no active sandbox price mapped for plan '${planCode}'`,
        );
      }
      if (mapping.validationStatus !== "valid") {
        throw new CheckoutError(
          "PRICE_NOT_VALIDATED",
          `price for plan '${planCode}' is not validated (status=${mapping.validationStatus})`,
        );
      }
      const externalPriceId = sanitizeId(mapping.externalPriceId);
      if (!externalPriceId) {
        throw new CheckoutError("PRICE_NOT_MAPPED", `mapped price id is invalid for plan '${planCode}'`);
      }

      // GATE 5: URLs de retorno. Override > config. NUNCA hardcoded. Validadas.
      const successUrl = String(input.successUrl ?? config.successUrl ?? "").trim();
      const cancelUrl = String(input.cancelUrl ?? config.cancelUrl ?? "").trim();
      if (!successUrl || !cancelUrl) {
        throw new CheckoutError(
          "RETURN_URL_MISSING",
          "success_url and cancel_url are required (config STRIPE_SUCCESS_URL / STRIPE_CANCEL_URL or override)",
        );
      }
      if (!isSafeUrl(successUrl) || !isSafeUrl(cancelUrl)) {
        throw new CheckoutError("RETURN_URL_INVALID", "success_url and cancel_url must be valid http(s) URLs");
      }

      const secretKey = config.getSecretKey();
      if (!secretKey) {
        // Inalcançável após isStripeCheckoutAllowed (sandbox pronto) — defensivo.
        throw new CheckoutError("CHECKOUT_DISABLED", "secret unavailable post-gate");
      }

      const idempotencyKey = buildCheckoutIdempotencyKey(
        billingAccountId,
        planCode,
        externalCustomerId,
      );

      // Corpo HOSTED (modo subscription). NUNCA coleta cartão aqui — a página
      // hospedada da Stripe é quem coleta. Metadata mínima (sem PII).
      const body = new URLSearchParams();
      body.append("mode", "subscription");
      body.append("customer", externalCustomerId);
      body.append("line_items[0][price]", externalPriceId);
      body.append("line_items[0][quantity]", "1");
      body.append("success_url", successUrl);
      body.append("cancel_url", cancelUrl);
      body.append("metadata[roomix_billing_account_id]", billingAccountId);
      body.append("metadata[roomix_plan_code]", planCode);
      body.append("metadata[roomix_environment]", ENVIRONMENT);

      const fetchImpl = getFetch();
      let response: Response;
      try {
        response = await fetchImpl(`${STRIPE_API_BASE}/checkout/sessions`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${secretKey}`,
            "Stripe-Version": config.apiVersion,
            "Idempotency-Key": idempotencyKey,
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: body.toString(),
        });
      } catch {
        throw new CheckoutError("CHECKOUT_WRITE_FAILED", "checkout session create failed (network)");
      }
      if (!response.ok) {
        throw new CheckoutError(
          "CHECKOUT_WRITE_FAILED",
          "checkout session create failed",
          response.status,
        );
      }
      let parsed: unknown;
      try {
        parsed = await response.json();
      } catch {
        throw new CheckoutError("CHECKOUT_RESPONSE_INVALID", "invalid checkout session response");
      }
      if (!parsed || typeof parsed !== "object") {
        throw new CheckoutError("CHECKOUT_RESPONSE_INVALID", "non-object checkout session response");
      }
      const obj = parsed as Record<string, unknown>;
      const sessionId = sanitizeId(obj.id);
      const url = typeof obj.url === "string" ? obj.url.trim() : "";
      if (!sessionId || !url || !isSafeUrl(url)) {
        throw new CheckoutError(
          "CHECKOUT_RESPONSE_INVALID",
          "missing/invalid id or url in checkout session response",
        );
      }

      // Persiste a ref do checkout SOMENTE após a resposta válida. Mapeia a
      // billing_account interna -> a Checkout Session externa (rastreabilidade).
      // Usa o tipo externo 'subscription' (objeto de assinatura controlado por
      // este checkout); o id (cs_...) é o vínculo persistido. NUNCA marca paid.
      await deps.refsStore.upsertRef({
        provider: PROVIDER,
        environment: ENVIRONMENT,
        internalType: "billing_account",
        internalId: billingAccountId,
        externalObjectType: "subscription",
        externalObjectId: sessionId,
      });

      return { url, sessionId, planCode };
    },
  };
};
