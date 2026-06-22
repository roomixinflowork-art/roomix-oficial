// Roomix Billing & Payments Production Delivery (006) — Domínio A (assinatura Roomix).
//
// REGISTRADOR DE ROTA ISOLADO de PRODUÇÃO (Stripe). Registra, num app Express
// passado pelo caller:
//
//   POST /webhooks/stripe
//     express.raw({ type: 'application/json' }) ESCOPADO À ROTA (corpo BRUTO),
//     valida via constructEvent (injetável; default SDK) e delega ao handler
//     B.1.1 (handleStripeWebhook). NUNCA é afetada pelo express.json() global.
//
//   POST /internal/billing/stripe/checkout-session   (SUPER_ADMIN_ROOMIX)
//   POST /internal/billing/stripe/customer-portal     (SUPER_ADMIN_ROOMIX)
//   POST /internal/billing/stripe/reconcile           (SUPER_ADMIN_ROOMIX)
//   GET  /internal/billing/stripe/status              (SUPER_ADMIN_ROOMIX)
//     auth (req.security) -> RBAC (authorizer injetável) -> contrato estrito do
//     body -> serviço gated -> resposta SANITIZADA. express.json() ESCOPADO às
//     rotas internas (NÃO global).
//
// Garantias inegociáveis (spec 006 §Rotas/Segurança / constituição Art. II):
//   • NÃO monta sozinho; NÃO escuta porta; NÃO toca server.ts; NÃO altera o JSON
//     global; NÃO chama Stripe no registro (serviços/SDK são lazy + gated).
//   • Webhook com corpo BRUTO ANTES de qualquer JSON: a rota tem seu PRÓPRIO
//     express.raw, então o express.json() global (montado depois, em server.ts)
//     não a afeta. A assinatura é verificada sobre os bytes EXATOS recebidos.
//   • Rotas internas exigem SUPER_ADMIN_ROOMIX via `req.security` confiável
//     (NUNCA do body). Middleware de auth e authorizer são INJETÁVEIS.
//   • Body estrito e sanitizado: só os campos esperados; actor/approval/secret
//     NUNCA vêm do body. Nada sensível do body é ecoado.
//   • Erros tipados => JSON sanitizado { ok:false, error:<code> }, espelhando o
//     SecurityError do projeto; SEM stack/detalhe/segredo/PII/payload.
//   • Providers desabilitados por padrão: sem flags, os serviços lançam erro
//     sanitizado e ZERO chamada à Stripe ocorre.
//   • Domínio A apenas. NUNCA referencia o Domínio B.
//
// ───────────────────────────────────────────────────────────────────────────
// MONTAGEM FUTURA (I6) — documentada, NÃO executada nesta fase:
//   Em server.ts, ACIMA do `app.use(express.json())` GLOBAL (para o corpo bruto
//   do webhook chegar intacto) e DEPOIS do middleware real de auth que popula
//   `req.security`, chamar:
//
//     registerStripeBillingRoutes(app, {
//       rawBodyMiddleware: () => express.raw({ type: 'application/json' }),
//       jsonBodyMiddleware: () => express.json({ limit: '8kb' }),
//       authMiddleware: <middleware real que popula req.security>,
//       webhook: { eventsStore, resolveLocalInvoice, applyInvoicePaid, recordAudit },
//       checkoutService, customerPortalService, reconciliationService,
//     });
//
//   A rota /webhooks/stripe DEVE ser registrada ANTES do express.json() global
//   (o registrador já anexa o express.raw escopado, então a ordem correta é só
//   chamar este registrador antes da linha `app.use(express.json(...))`). A
//   revalidação de RBAC na entrada NUNCA é removida.
// ───────────────────────────────────────────────────────────────────────────

import type { AuthContext } from "../../../security.ts";
import { SecurityError } from "../../../security.ts";
import { createSdkConstructEvent } from "../stripeClient.ts";
import {
  isStripeCheckoutAllowed,
  isStripePortalAllowed,
  isStripeSandboxReady,
  isStripeExternalWriteAllowed,
  loadStripeConfig,
  type StripeConfig,
} from "../stripeConfig.ts";
import {
  handleStripeWebhook,
  type StripeWebhookDeps,
  type StripeWebhookRequestLike,
  type StripeWebhookHttpResult,
  type StripeConstructEventFn,
} from "../stripeWebhook.ts";
import type { StripeCheckoutService } from "../stripeCheckoutService.ts";
import type { StripeCustomerPortalService } from "../stripeCustomerPortalService.ts";
import type { StripeReconciliationService } from "../stripeReconciliationService.ts";
import {
  superadminAuthorizer,
  type ExecutionAuthorizer,
} from "./executionAuthorization.ts";

// ---------------------------------------------------------------------------
// Tipos estruturais mínimos do Express (sem acoplar a rota ao app real)
// ---------------------------------------------------------------------------

/** Request mínimo: `req.security` confiável + `req.body`. */
export interface BillingRequestLike {
  security?: AuthContext;
  body?: unknown;
}

/** Response mínimo: `status().json()`. */
export interface BillingResponseLike {
  status(code: number): { json(body: unknown): void };
}

/** App mínimo: registra POST/GET com middlewares + handler. */
export interface BillingExpressApp {
  post(path: string, ...handlers: unknown[]): unknown;
  get(path: string, ...handlers: unknown[]): unknown;
}

/** Fábrica de middleware (express.raw / express.json) ESCOPADO à rota. */
export type MiddlewareFactory = () => unknown;

// ---------------------------------------------------------------------------
// Erros tipados de contrato de entrada (sanitizados)
// ---------------------------------------------------------------------------

export type BillingRouteErrorCode =
  | "REQUEST_BODY_INVALID"
  | "REQUEST_FIELD_FORBIDDEN"
  | "BILLING_ROUTE_FAILED";

const billingRouteErrorStatus = (code: BillingRouteErrorCode): number =>
  code === "BILLING_ROUTE_FAILED" ? 500 : 400;

/** Falha de contrato/handler de rota interna. Mensagem SANITIZADA (só código). */
export class BillingRouteError extends Error {
  readonly code: BillingRouteErrorCode;
  readonly status: number;
  constructor(code: BillingRouteErrorCode, message?: string) {
    super(`${code}: ${message ?? code}`);
    this.code = code;
    this.status = billingRouteErrorStatus(code);
    this.name = "BillingRouteError";
  }
}

// ---------------------------------------------------------------------------
// Contratos ESTRITOS dos bodies (só os campos esperados; nada sensível ecoado)
// ---------------------------------------------------------------------------

const sanitizeId = (value: unknown): string =>
  String(value ?? "")
    .replace(/[^A-Za-z0-9_-]/g, "")
    .slice(0, 255);

const sanitizePlanCode = (value: unknown): string =>
  String(value ?? "")
    .trim()
    .slice(0, 120);

/** Garante objeto simples (não array/escalar). LANÇA REQUEST_BODY_INVALID. */
const asObject = (body: unknown): Record<string, unknown> => {
  if (body === undefined || body === null) return {};
  if (typeof body !== "object" || Array.isArray(body)) {
    throw new BillingRouteError("REQUEST_BODY_INVALID", "body must be an object");
  }
  return body as Record<string, unknown>;
};

/** Rejeita QUALQUER chave fora da allowlist. NÃO ecoa o nome cru do cliente. */
const assertOnlyAllowedKeys = (record: Record<string, unknown>, allowed: readonly string[]): void => {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) {
      throw new BillingRouteError(
        "REQUEST_FIELD_FORBIDDEN",
        "request body has a forbidden field",
      );
    }
  }
};

export interface ParsedCheckoutBody {
  readonly billingAccountId: string;
  readonly externalCustomerId: string;
  readonly planCode: string;
}

const CHECKOUT_ALLOWED_KEYS = Object.freeze([
  "billingAccountId",
  "externalCustomerId",
  "planCode",
]);

/**
 * Parser estrito do checkout. Só { billingAccountId, externalCustomerId,
 * planCode }. NUNCA aceita approval/actor/secret/url/idempotency do body (o
 * actor vem de req.security; a aprovação é resolvida no servidor; as URLs vêm do
 * config). Valida presença; sanitiza ids.
 */
export const parseCheckoutBody = (body: unknown): ParsedCheckoutBody => {
  const record = asObject(body);
  assertOnlyAllowedKeys(record, CHECKOUT_ALLOWED_KEYS);
  const billingAccountId = sanitizeId(record.billingAccountId);
  const externalCustomerId = sanitizeId(record.externalCustomerId);
  const planCode = sanitizePlanCode(record.planCode);
  if (!billingAccountId || !externalCustomerId || !planCode) {
    throw new BillingRouteError(
      "REQUEST_BODY_INVALID",
      "billingAccountId, externalCustomerId and planCode are required",
    );
  }
  return { billingAccountId, externalCustomerId, planCode };
};

export interface ParsedPortalBody {
  readonly externalCustomerId: string;
  readonly tenantId: string;
}

const PORTAL_ALLOWED_KEYS = Object.freeze(["externalCustomerId", "tenantId"]);

/** Parser estrito do portal. Só { externalCustomerId, tenantId }. */
export const parsePortalBody = (body: unknown): ParsedPortalBody => {
  const record = asObject(body);
  assertOnlyAllowedKeys(record, PORTAL_ALLOWED_KEYS);
  const externalCustomerId = sanitizeId(record.externalCustomerId);
  const tenantId = sanitizeId(record.tenantId);
  if (!externalCustomerId || !tenantId) {
    throw new BillingRouteError(
      "REQUEST_BODY_INVALID",
      "externalCustomerId and tenantId are required",
    );
  }
  return { externalCustomerId, tenantId };
};

const RECONCILE_ALLOWED_KEYS = Object.freeze(["targets", "allowRemoteFetch"]);

/**
 * Parser estrito do reconcile. Só { targets?: unknown[], allowRemoteFetch?:
 * boolean }. NÃO valida a forma interna de `targets` aqui (o serviço sanitiza/
 * compara); apenas garante o envelope e que nenhuma chave extra passe.
 */
export interface ParsedReconcileBody {
  readonly targets: ReadonlyArray<unknown>;
  readonly allowRemoteFetch: boolean;
}

export const parseReconcileBody = (body: unknown): ParsedReconcileBody => {
  const record = asObject(body);
  assertOnlyAllowedKeys(record, RECONCILE_ALLOWED_KEYS);
  const rawTargets = record.targets;
  if (rawTargets !== undefined && !Array.isArray(rawTargets)) {
    throw new BillingRouteError("REQUEST_BODY_INVALID", "targets must be an array");
  }
  const allowRemoteFetch = record.allowRemoteFetch === true;
  return { targets: Array.isArray(rawTargets) ? rawTargets : [], allowRemoteFetch };
};

// ---------------------------------------------------------------------------
// Mapeamento erro -> { status, code } sanitizado (espelha SecurityError)
// ---------------------------------------------------------------------------

/**
 * Extrai um par { status, code } SANITIZADO de qualquer erro. Espelha o
 * SecurityError do projeto; demais erros tipados expõem só seu `code` (que já é
 * estável e sem PII). Erro inesperado => 500 BILLING_ROUTE_FAILED. NUNCA stack.
 */
const errorToHttp = (error: unknown): { status: number; code: string } => {
  if (error instanceof SecurityError) {
    return { status: error.status, code: error.code };
  }
  if (error instanceof BillingRouteError) {
    return { status: error.status, code: error.code };
  }
  // Erros de serviço gated (CheckoutError/PortalError/ReconciliationServiceError/
  // StripeConfigError/Stripe*Error): expõem `code` estável e sanitizado. Status
  // 400 (pré-condição/gate não satisfeito) por padrão; nunca vaza a mensagem.
  const code = (error as { code?: unknown })?.code;
  if (typeof code === "string" && code.length > 0 && code.length <= 64) {
    return { status: 400, code };
  }
  return { status: 500, code: "BILLING_ROUTE_FAILED" };
};

// ---------------------------------------------------------------------------
// Dependências do registrador
// ---------------------------------------------------------------------------

export interface StripeBillingWebhookDeps
  extends Omit<StripeWebhookDeps, "constructEvent" | "config"> {
  /** constructEvent injetável (teste). Default: SDK via createSdkConstructEvent. */
  readonly constructEvent?: StripeConstructEventFn;
}

export interface RegisterStripeBillingRoutesDeps {
  /**
   * `express.raw({ type: 'application/json' })` ESCOPADO à rota do webhook. DEVE
   * ser passado pelo caller. Garante o corpo BRUTO mesmo com express.json global.
   */
  readonly rawBodyMiddleware: MiddlewareFactory;
  /**
   * `express.json()` ESCOPADO às rotas internas (NÃO global). DEVE ser passado
   * pelo caller. Recomendado: `() => express.json({ limit: '8kb' })`.
   */
  readonly jsonBodyMiddleware: MiddlewareFactory;
  /**
   * Middleware de auth INJETADO que popula `req.security`. No real, o middleware
   * confiável do projeto; no teste, um sintético. Aplicado SÓ às rotas internas.
   */
  readonly authMiddleware: unknown;
  /** Porta de autorização (default: superadminAuthorizer). Injetável p/ teste. */
  readonly authorizer?: ExecutionAuthorizer;
  /** Config injetável (teste). Default: loadStripeConfig(). */
  readonly config?: StripeConfig;
  /** Deps do handler de webhook (B.1.1). */
  readonly webhook: StripeBillingWebhookDeps;
  /** Serviço de checkout (gated; lazy; nunca chama Stripe sem flags). */
  readonly checkoutService: StripeCheckoutService;
  /** Serviço de portal (gated). */
  readonly customerPortalService: StripeCustomerPortalService;
  /** Serviço de reconciliação (read-only; sem rede por padrão). */
  readonly reconciliationService: StripeReconciliationService;
  /** Aprovação humana resolvida no SERVIDOR (nunca do body). Opcional. */
  readonly resolveApproval?: (
    actor: { readonly actorUserId: string },
    action: string,
  ) => { readonly approvalId: string; readonly actionType: string } | undefined;
  /** Paths (defaults abaixo). */
  readonly webhookPath?: string;
  readonly checkoutPath?: string;
  readonly portalPath?: string;
  readonly reconcilePath?: string;
  readonly statusPath?: string;
}

export const DEFAULT_WEBHOOK_PATH = "/webhooks/stripe";
export const DEFAULT_CHECKOUT_PATH = "/internal/billing/stripe/checkout-session";
export const DEFAULT_PORTAL_PATH = "/internal/billing/stripe/customer-portal";
export const DEFAULT_RECONCILE_PATH = "/internal/billing/stripe/reconcile";
export const DEFAULT_STATUS_PATH = "/internal/billing/stripe/status";

// ---------------------------------------------------------------------------
// Registrador
// ---------------------------------------------------------------------------

export const registerStripeBillingRoutes = (
  app: BillingExpressApp,
  deps: RegisterStripeBillingRoutesDeps,
): void => {
  const config = deps.config ?? loadStripeConfig();
  const authorizer = deps.authorizer ?? superadminAuthorizer;

  // -------------------------------------------------------------------------
  // 1) Webhook — corpo BRUTO (express.raw escopado) ANTES de qualquer JSON.
  // -------------------------------------------------------------------------
  const webhookPath = deps.webhookPath ?? DEFAULT_WEBHOOK_PATH;
  const rawMiddleware = deps.rawBodyMiddleware();
  // constructEvent LAZY: o SDK só é instanciado no primeiro evento real, nunca
  // no registro da rota. Um caller pode injetar o seu (teste).
  const constructEvent: StripeConstructEventFn =
    deps.webhook.constructEvent ?? createSdkConstructEvent(config);
  const webhookDeps: StripeWebhookDeps = { ...deps.webhook, config, constructEvent };

  const webhookHandler = async (req: unknown, res: unknown): Promise<void> => {
    const request = req as StripeWebhookRequestLike;
    const response = res as BillingResponseLike;
    let out: StripeWebhookHttpResult;
    try {
      out = await handleStripeWebhook(request, webhookDeps);
    } catch {
      // Defesa final: nunca vaza stack/corpo; 200 para não retempestar o Stripe.
      out = { status: 200, body: { ok: true, result: "unhandled" } };
    }
    response.status(out.status).json(out.body);
  };

  app.post(webhookPath, rawMiddleware, webhookHandler);

  // -------------------------------------------------------------------------
  // Helpers comuns das rotas internas (auth -> RBAC -> handler -> sanitizado).
  // -------------------------------------------------------------------------

  /**
   * Normaliza erros do express.json()/body-parser (JSON malformado / payload >
   * limite) para o MESMO contrato sanitizado { ok:false, error }, sem stack, em
   * QUALQUER NODE_ENV. O Express roteia erro de middleware para o próximo handler
   * de 4 args, pulando o handler normal.
   */
  const bodyParserErrorHandler = (
    err: unknown,
    _req: unknown,
    res: unknown,
    next: (e?: unknown) => void,
  ): void => {
    if (!err) {
      next();
      return;
    }
    const status = (err as { type?: unknown }).type === "entity.too.large" ? 413 : 400;
    (res as BillingResponseLike).status(status).json({ ok: false, error: "REQUEST_BODY_INVALID" });
  };

  const jsonMiddleware = deps.jsonBodyMiddleware();

  /** Constrói um handler de rota interna que primeiro autoriza (RBAC). */
  const internalHandler = (
    run: (
      actor: { readonly actorUserId: string },
      req: BillingRequestLike,
      res: BillingResponseLike,
    ) => Promise<void>,
  ) => {
    return async (req: unknown, res: unknown): Promise<void> => {
      const request = req as BillingRequestLike;
      const response = res as BillingResponseLike;
      try {
        // RBAC com o actor confiável de req.security (NUNCA do body).
        const actor = authorizer(request.security);
        await run({ actorUserId: actor.actorUserId }, request, response);
      } catch (error) {
        const { status, code } = errorToHttp(error);
        response.status(status).json({ ok: false, error: code });
      }
    };
  };

  // -------------------------------------------------------------------------
  // 2) Checkout Session (SUPER_ADMIN_ROOMIX). Gated no serviço.
  // -------------------------------------------------------------------------
  const checkoutPath = deps.checkoutPath ?? DEFAULT_CHECKOUT_PATH;
  app.post(
    checkoutPath,
    deps.authMiddleware,
    jsonMiddleware,
    bodyParserErrorHandler,
    internalHandler(async (actor, req, res) => {
      const parsed = parseCheckoutBody(req.body);
      // Aprovação resolvida NO SERVIDOR (nunca do body). Sem resolver => undefined,
      // e o serviço lança APPROVAL_REQUIRED (sanitizado) sem chamar a Stripe.
      const approval = deps.resolveApproval?.(actor, "billing.stripe.checkout");
      const result = await deps.checkoutService.createCheckoutSession({
        billingAccountId: parsed.billingAccountId,
        externalCustomerId: parsed.externalCustomerId,
        planCode: parsed.planCode,
        approval: approval ?? { approvalId: "", actionType: "" },
      });
      // Resposta SANITIZADA: só url+sessionId+planCode (nada do body cru/segredo).
      res.status(200).json({
        ok: true,
        url: result.url,
        sessionId: result.sessionId,
        planCode: result.planCode,
      });
    }),
  );

  // -------------------------------------------------------------------------
  // 3) Customer Portal (SUPER_ADMIN_ROOMIX). Gated no serviço.
  // -------------------------------------------------------------------------
  const portalPath = deps.portalPath ?? DEFAULT_PORTAL_PATH;
  app.post(
    portalPath,
    deps.authMiddleware,
    jsonMiddleware,
    bodyParserErrorHandler,
    internalHandler(async (_actor, req, res) => {
      const parsed = parsePortalBody(req.body);
      const result = await deps.customerPortalService.createPortalSession({
        externalCustomerId: parsed.externalCustomerId,
        tenantId: parsed.tenantId,
      });
      res.status(200).json({ ok: true, url: result.url });
    }),
  );

  // -------------------------------------------------------------------------
  // 4) Reconcile (SUPER_ADMIN_ROOMIX). Read-only; sem rede por padrão.
  // -------------------------------------------------------------------------
  const reconcilePath = deps.reconcilePath ?? DEFAULT_RECONCILE_PATH;
  app.post(
    reconcilePath,
    deps.authMiddleware,
    jsonMiddleware,
    bodyParserErrorHandler,
    internalHandler(async (_actor, req, res) => {
      const parsed = parseReconcileBody(req.body);
      // O serviço sanitiza/valida a forma interna de cada target; aqui repassamos
      // o envelope estrito. allowRemoteFetch=false por padrão (sem rede).
      const report = await deps.reconciliationService.reconcileSubscriptions({
        targets: parsed.targets as never,
        allowRemoteFetch: parsed.allowRemoteFetch,
      });
      // Resposta SANITIZADA: só o relatório de divergências (sem PII/segredo).
      res.status(200).json({
        ok: true,
        provider: report.provider,
        environment: report.environment,
        comparedInternal: report.comparedInternal,
        comparedExternal: report.comparedExternal,
        inSync: report.inSync,
        divergences: report.divergences,
        generatedAt: report.generatedAt,
      });
    }),
  );

  // -------------------------------------------------------------------------
  // 5) Status (SUPER_ADMIN_ROOMIX). Status SANITIZADO do provider/config.
  // -------------------------------------------------------------------------
  const statusPath = deps.statusPath ?? DEFAULT_STATUS_PATH;
  app.get(
    statusPath,
    deps.authMiddleware,
    internalHandler(async (_actor, _req, res) => {
      // SOMENTE booleans/flags não-segredo (a config nunca expõe a chave). NUNCA
      // chama a Stripe — só lê o estado da config local.
      const ready = isStripeSandboxReady(config);
      res.status(200).json({
        ok: true,
        provider: "stripe",
        connected: ready,
        mode: config.mode,
        checkoutEnabled: isStripeCheckoutAllowed(config),
        portalEnabled: isStripePortalAllowed(config),
        writes: isStripeExternalWriteAllowed(config),
      });
    }),
  );
};
