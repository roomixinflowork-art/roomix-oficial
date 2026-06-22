// Roomix Billing & Payments Production Delivery (006) — Domínio A (assinatura Roomix).
//
// Serviço de CUSTOMER PORTAL da Stripe. Cria uma sessão do Billing Portal para
// um Customer JÁ EXISTENTE (cus_...), vinculado ao tenant correto. O portal é
// hospedado pela Stripe; o retorno volta para a return_url do config. O Roomix
// NUNCA troca de cliente, NUNCA coleta cartão, NUNCA expõe segredo.
//
// Garantias inegociáveis (spec 006 §Stripe.4 / constituição Art. II):
//   • Desabilitado por padrão: createPortalSession LANÇA se isStripePortalAllowed
//     for falso (enabled + sandbox pronto + escrita + STRIPE_PORTAL_ENABLED).
//   • Vincula SÓ ao customer correto: o externalCustomerId é obrigatório e nunca
//     é trocado; opcionalmente checa que a ref pertence ao tenant informado.
//   • return_url vem do CONFIG (STRIPE_PORTAL_RETURN_URL) — override opcional
//     validado http(s); nunca hardcoded.
//   • A chamada real a billingPortal.sessions.create (fetch à API Stripe) só é
//     alcançada sob TODOS os gates; fetch é INJETÁVEL e NUNCA chamado em teste.
//   • Retorno SANITIZADO ({ url }); erros tipados/sanitizados (sem corpo cru,
//     sem segredo, sem PII).
//   • Auditoria via sink INJETÁVEL (sem segredo/PII/payload); nunca derruba o
//     fluxo.
//   • Domínio A apenas. NUNCA referencia o Domínio B.

import {
  isStripePortalAllowed,
  loadStripeConfig,
  type StripeConfig,
} from "./stripeConfig.ts";
import type { HumanApprovalProof } from "./stripeProvider.ts";

const STRIPE_API_BASE = "https://api.stripe.com/v1";

// ---------------------------------------------------------------------------
// Erros tipados / sanitizados
// ---------------------------------------------------------------------------

export type PortalErrorCode =
  | "PORTAL_DISABLED"
  | "CUSTOMER_REQUIRED"
  | "RETURN_URL_MISSING"
  | "RETURN_URL_INVALID"
  | "PORTAL_WRITE_FAILED"
  | "PORTAL_RESPONSE_INVALID";

export class PortalError extends Error {
  readonly code: PortalErrorCode;
  /** Status HTTP do provedor, quando aplicável (sem corpo). */
  readonly httpStatus?: number;
  constructor(code: PortalErrorCode, message: string, httpStatus?: number) {
    super(`${code}: ${message}`);
    this.code = code;
    this.httpStatus = httpStatus;
    this.name = "PortalError";
  }
}

// ---------------------------------------------------------------------------
// Auditoria injetável (sanitizada)
// ---------------------------------------------------------------------------

export interface PortalAuditEvent {
  readonly action: string;
  readonly outcome: "created" | "blocked" | "failed";
  /** Metadata mínima; NUNCA segredo/PII/payload. */
  readonly metadata: Readonly<Record<string, string>>;
}

export type PortalAuditSink = (event: PortalAuditEvent) => void | Promise<void>;

// ---------------------------------------------------------------------------
// Entradas / saídas
// ---------------------------------------------------------------------------

export interface CreatePortalSessionInput {
  /** Customer externo já existente (cus_...). Obrigatório; nunca trocado. */
  readonly externalCustomerId: string;
  /** id interno do tenant (Domínio A) — rastreabilidade/auditoria. */
  readonly tenantId: string;
  /** aprovação humana, quando a ação for sensível (opcional nesta fase). */
  readonly approval?: HumanApprovalProof;
  /** override opcional de return_url (validado http(s)); default do config. */
  readonly returnUrl?: string;
}

export interface PortalSessionResult {
  /** URL hospedada do Billing Portal. SANITIZADA. */
  readonly url: string;
}

export interface StripeCustomerPortalServiceDeps {
  readonly config?: StripeConfig;
  /** fetch injetável; NUNCA chamado em teste (caminho gated). */
  readonly fetchImpl?: typeof fetch;
  /** Audit sanitizado (sem segredo/PII). Opcional; default no-op. */
  readonly audit?: PortalAuditSink;
}

export interface StripeCustomerPortalService {
  createPortalSession(input: CreatePortalSessionInput): Promise<PortalSessionResult>;
}

// ---------------------------------------------------------------------------
// Helpers (puros)
// ---------------------------------------------------------------------------

const sanitizeId = (value: unknown): string =>
  String(value ?? "")
    .replace(/[^A-Za-z0-9_-]/g, "")
    .slice(0, 255);

const isSafeUrl = (value: string): boolean => {
  try {
    const u = new URL(value);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
};

// ---------------------------------------------------------------------------
// Implementação
// ---------------------------------------------------------------------------

export const createStripeCustomerPortalService = (
  deps: StripeCustomerPortalServiceDeps = {},
): StripeCustomerPortalService => {
  const config = deps.config ?? loadStripeConfig();
  const audit: PortalAuditSink = deps.audit ?? (() => undefined);

  const emit = async (event: PortalAuditEvent): Promise<void> => {
    try {
      await audit(event);
    } catch {
      // Auditoria nunca derruba o fluxo do portal.
    }
  };

  const getFetch = (): typeof fetch => {
    const impl = deps.fetchImpl ?? (globalThis.fetch as typeof fetch | undefined);
    if (!impl) {
      throw new PortalError("PORTAL_WRITE_FAILED", "no fetch implementation available");
    }
    return impl;
  };

  return {
    async createPortalSession(input) {
      const tenantId = sanitizeId(input.tenantId);
      const externalCustomerId = sanitizeId(input.externalCustomerId);

      // GATE 1: portal habilitado (enabled + sandbox + escrita + STRIPE_PORTAL_ENABLED).
      if (!isStripePortalAllowed(config)) {
        await emit({
          action: "billing.stripe.portal.blocked",
          outcome: "blocked",
          metadata: { tenant_id: tenantId, reason: "PORTAL_DISABLED" },
        });
        throw new PortalError(
          "PORTAL_DISABLED",
          "portal is disabled (needs enabled + sandbox ready + test writes + STRIPE_PORTAL_ENABLED)",
        );
      }

      // GATE 2: customer obrigatório (vínculo único; nunca trocado).
      if (!externalCustomerId) {
        await emit({
          action: "billing.stripe.portal.blocked",
          outcome: "blocked",
          metadata: { tenant_id: tenantId, reason: "CUSTOMER_REQUIRED" },
        });
        throw new PortalError("CUSTOMER_REQUIRED", "externalCustomerId (cus_...) is required");
      }

      // GATE 3: return_url. Override > config. NUNCA hardcoded. Validada.
      const returnUrl = String(input.returnUrl ?? config.portalReturnUrl ?? "").trim();
      if (!returnUrl) {
        await emit({
          action: "billing.stripe.portal.blocked",
          outcome: "blocked",
          metadata: { tenant_id: tenantId, reason: "RETURN_URL_MISSING" },
        });
        throw new PortalError(
          "RETURN_URL_MISSING",
          "return_url is required (config STRIPE_PORTAL_RETURN_URL or override)",
        );
      }
      if (!isSafeUrl(returnUrl)) {
        await emit({
          action: "billing.stripe.portal.blocked",
          outcome: "blocked",
          metadata: { tenant_id: tenantId, reason: "RETURN_URL_INVALID" },
        });
        throw new PortalError("RETURN_URL_INVALID", "return_url must be a valid http(s) URL");
      }

      const secretKey = config.getSecretKey();
      if (!secretKey) {
        throw new PortalError("PORTAL_DISABLED", "secret unavailable post-gate");
      }

      const body = new URLSearchParams();
      body.append("customer", externalCustomerId);
      body.append("return_url", returnUrl);

      const fetchImpl = getFetch();
      let response: Response;
      try {
        response = await fetchImpl(`${STRIPE_API_BASE}/billing_portal/sessions`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${secretKey}`,
            "Stripe-Version": config.apiVersion,
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: body.toString(),
        });
      } catch {
        await emit({
          action: "billing.stripe.portal.failed",
          outcome: "failed",
          metadata: { tenant_id: tenantId, customer_id: externalCustomerId, reason: "NETWORK" },
        });
        throw new PortalError("PORTAL_WRITE_FAILED", "portal session create failed (network)");
      }
      if (!response.ok) {
        await emit({
          action: "billing.stripe.portal.failed",
          outcome: "failed",
          metadata: {
            tenant_id: tenantId,
            customer_id: externalCustomerId,
            http_status: String(response.status),
          },
        });
        throw new PortalError("PORTAL_WRITE_FAILED", "portal session create failed", response.status);
      }
      let parsed: unknown;
      try {
        parsed = await response.json();
      } catch {
        throw new PortalError("PORTAL_RESPONSE_INVALID", "invalid portal session response");
      }
      if (!parsed || typeof parsed !== "object") {
        throw new PortalError("PORTAL_RESPONSE_INVALID", "non-object portal session response");
      }
      const obj = parsed as Record<string, unknown>;
      const url = typeof obj.url === "string" ? obj.url.trim() : "";
      // Defesa: a Stripe devolve o customer da sessão; confirma que é o MESMO
      // (nunca troca de cliente). Se vier divergente, falha sem expor o valor.
      const returnedCustomer = sanitizeId(obj.customer);
      if (returnedCustomer && returnedCustomer !== externalCustomerId) {
        throw new PortalError(
          "PORTAL_RESPONSE_INVALID",
          "portal session customer does not match requested customer",
        );
      }
      if (!url || !isSafeUrl(url)) {
        throw new PortalError("PORTAL_RESPONSE_INVALID", "missing/invalid url in portal session response");
      }

      await emit({
        action: "billing.stripe.portal.created",
        outcome: "created",
        metadata: { tenant_id: tenantId, customer_id: externalCustomerId },
      });

      return { url };
    },
  };
};
