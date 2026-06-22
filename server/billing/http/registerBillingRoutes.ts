// Roomix Billing & Payments Production Delivery (006) — Incremento I5. Domínio A.
//
// REGISTRADOR DE ROTA ISOLADO das rotas billing GERAIS (SaaS + Console). Espelha o
// padrão dos registradores Stripe (registerStripeBillingRoutes / registerStripe
// SandboxExecutionRoutes): NÃO monta sozinho, NÃO escuta porta, NÃO toca server.ts,
// NÃO altera o JSON global (express.json é ESCOPADO às rotas). Auth + RBAC são
// INJETÁVEIS. Erros tipados => JSON sanitizado { ok:false, error:<code> }.
//
// Rotas SaaS (tenant-scoped — req.security do tenant; NUNCA vê outro tenant):
//   GET  /billing/summary
//   GET  /billing/invoices
//   GET  /billing/invoices/:invoiceId
//   GET  /billing/subscription
//   POST /billing/invoices/:invoiceId/payments/checkout   (delega Stripe checkout; gated+approval)
//   POST /billing/invoices/:invoiceId/payments/pix        (capability BTG -> awaiting_btg_enablement)
//   POST /billing/invoices/:invoiceId/payments/link       (capability BTG -> awaiting_btg_enablement)
//
// Rotas Console (SUPER_ADMIN_ROOMIX):
//   GET  /internal/billing/operations
//   GET  /internal/billing/divergences
//   POST /internal/billing/reconcile
//
// Garantias inegociáveis (spec 006 §13/§14/§15/§16 / constituição Art. II/III):
//   • Tenant isolation RÍGIDA: o read-model filtra TODA query por context.tenantId.
//     O cliente NUNCA acessa fatura/assinatura de outro tenant nem rotas Console.
//   • Cliente NUNCA marca paid: nenhuma rota muta estado; checkout só CRIA sessão
//     hosted gated; Pix/link são capability-detection (awaiting_btg_enablement).
//   • actor/approval/secret NUNCA vêm do body: actor de req.security; aprovação
//     resolvida no servidor; segredo só backend.
//   • Erros sanitizados (só código), sem stack/PII/segredo/payload.
//   • Domínio A apenas. NUNCA referencia o Domínio B.
//
// ───────────────────────────────────────────────────────────────────────────
// MONTAGEM FUTURA (I6) — documentada, NÃO executada nesta fase:
//   Em server.ts, DEPOIS do middleware real de auth que popula `req.security` e do
//   `app.use(express.json())` global (estas rotas usam JSON escopado próprio; o
//   webhook bruto fica no registrador Stripe, ANTES do JSON global), chamar:
//
//     registerBillingRoutes(app, {
//       jsonBodyMiddleware: () => express.json({ limit: '8kb' }),
//       saasAuthMiddleware: <middleware real que popula req.security do tenant>,
//       consoleAuthMiddleware: <middleware real que popula req.security>,
//       readModels: createConfiguredBillingReadModelsStore(),
//       checkoutContext: { resolveCheckoutTarget, checkoutService, resolveApproval },
//       reconcile: { reconciliationService, resolveTargets },
//     });
//
//   A revalidação de RBAC/tenant na entrada NUNCA é removida. As rotas SaaS e
//   Console recebem middlewares de auth distintos (escopo do tenant vs superadmin).
// ───────────────────────────────────────────────────────────────────────────

import type { AuthContext } from "../../security.ts";
import { SecurityError } from "../../security.ts";
import {
  superadminAuthorizer,
  type ExecutionAuthorizer,
} from "../stripe/http/executionAuthorization.ts";
import type { BillingReadModelsStore, ListInvoicesFilter } from "../billingReadModels.ts";
import type {
  CreateCheckoutSessionInput,
  CheckoutSessionResult,
} from "../stripe/stripeCheckoutService.ts";
import { AWAITING_BTG_ENABLEMENT } from "../btg/btgCapabilities.ts";

// ---------------------------------------------------------------------------
// Tipos estruturais mínimos do Express (sem acoplar ao app real)
// ---------------------------------------------------------------------------

/** Request mínimo: `req.security` confiável + `req.params` + `req.query` + `req.body`. */
export interface BillingHttpRequestLike {
  security?: AuthContext;
  params?: Record<string, string>;
  query?: Record<string, unknown>;
  body?: unknown;
}

/** Response mínimo: `status().json()`. */
export interface BillingHttpResponseLike {
  status(code: number): { json(body: unknown): void };
}

/** App mínimo: registra POST/GET com middlewares + handler. */
export interface BillingHttpApp {
  get(path: string, ...handlers: unknown[]): unknown;
  post(path: string, ...handlers: unknown[]): unknown;
}

/** Fábrica do `express.json()` ESCOPADO às rotas (passada pelo caller). */
export type JsonBodyMiddlewareFactory = () => unknown;

// ---------------------------------------------------------------------------
// Erros tipados de contrato de entrada (sanitizados)
// ---------------------------------------------------------------------------

export type BillingHttpErrorCode =
  | "REQUEST_BODY_INVALID"
  | "REQUEST_FIELD_FORBIDDEN"
  | "INVOICE_ID_REQUIRED"
  | "BILLING_HTTP_FAILED";

const billingHttpErrorStatus = (code: BillingHttpErrorCode): number =>
  code === "BILLING_HTTP_FAILED" ? 500 : 400;

/** Falha de contrato/handler de rota. Mensagem SANITIZADA (só código). */
export class BillingHttpError extends Error {
  readonly code: BillingHttpErrorCode;
  readonly status: number;
  constructor(code: BillingHttpErrorCode, message?: string) {
    super(`${code}: ${message ?? code}`);
    this.code = code;
    this.status = billingHttpErrorStatus(code);
    this.name = "BillingHttpError";
  }
}

// ---------------------------------------------------------------------------
// SaaS authorizer (tenant-scoped): exige req.security com tenant. INJETÁVEL.
// ---------------------------------------------------------------------------

/** Actor SaaS autenticado (tenant). Sem PII além de ids lógicos. */
export interface TenantActor {
  readonly actorUserId: string;
  readonly tenantId: string;
  readonly security: AuthContext;
}

export type TenantAuthorizer = (security: AuthContext | undefined) => TenantActor;

/**
 * Authorizer SaaS padrão: exige `req.security` confiável com tenantId. NÃO exige
 * superadmin (é o próprio tenant). O isolamento por tenant é garantido pelo
 * read-model (toda query filtra por context.tenantId). SUPER_ADMIN_ROOMIX, por
 * desenho, NÃO usa as rotas SaaS (usa o Console).
 */
export const defaultTenantAuthorizer: TenantAuthorizer = (security) => {
  if (!security || !String(security.tenantId ?? "").trim()) {
    throw new SecurityError(401, "BILLING_AUTH_REQUIRED", "authenticated tenant context required");
  }
  return {
    actorUserId: security.actorUserId,
    tenantId: security.tenantId,
    security,
  };
};

// ---------------------------------------------------------------------------
// Contratos de entrada / parsing estrito
// ---------------------------------------------------------------------------

const sanitizeId = (value: unknown): string =>
  String(value ?? "")
    .replace(/[^A-Za-z0-9_-]/g, "")
    .slice(0, 255);

const asObject = (body: unknown): Record<string, unknown> => {
  if (body === undefined || body === null) return {};
  if (typeof body !== "object" || Array.isArray(body)) {
    throw new BillingHttpError("REQUEST_BODY_INVALID", "body must be an object");
  }
  return body as Record<string, unknown>;
};

const assertOnlyAllowedKeys = (record: Record<string, unknown>, allowed: readonly string[]): void => {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) {
      throw new BillingHttpError("REQUEST_FIELD_FORBIDDEN", "request body has a forbidden field");
    }
  }
};

const requireInvoiceId = (params: Record<string, string> | undefined): string => {
  const invoiceId = sanitizeId(params?.invoiceId);
  if (!invoiceId) throw new BillingHttpError("INVOICE_ID_REQUIRED", "invoiceId path param is required");
  return invoiceId;
};

/** Parse de filtros da listagem de faturas (de req.query). Sanitizado. */
const parseInvoicesFilter = (query: Record<string, unknown> | undefined): ListInvoicesFilter => {
  const status = query?.status;
  const limit = query?.limit;
  const offset = query?.offset;
  const filter: ListInvoicesFilter = {};
  const out: { status?: string; limit?: number; offset?: number } = {};
  if (typeof status === "string" && status.trim()) out.status = status.trim().toLowerCase();
  if (limit !== undefined) {
    const n = Number(limit);
    if (Number.isFinite(n)) out.limit = n;
  }
  if (offset !== undefined) {
    const n = Number(offset);
    if (Number.isFinite(n)) out.offset = n;
  }
  // O read-model re-sanitiza tudo (status fora do enum é descartado lá).
  return { ...filter, ...(out as ListInvoicesFilter) };
};

// ---------------------------------------------------------------------------
// Mapeamento erro -> { status, code } sanitizado (espelha SecurityError)
// ---------------------------------------------------------------------------

const errorToHttp = (error: unknown): { status: number; code: string } => {
  if (error instanceof SecurityError) {
    return { status: error.status, code: error.code };
  }
  if (error instanceof BillingHttpError) {
    return { status: error.status, code: error.code };
  }
  // Erros de serviço gated (CheckoutError/BtgCapabilityUnavailableError/etc.):
  // expõem `code` ou `reason` estável e sanitizado. 400 por padrão (pré-condição
  // / gate / capacidade indisponível); nunca vaza a mensagem crua.
  const reason = (error as { reason?: unknown })?.reason;
  if (typeof reason === "string" && reason === AWAITING_BTG_ENABLEMENT) {
    return { status: 409, code: AWAITING_BTG_ENABLEMENT };
  }
  const code = (error as { code?: unknown })?.code;
  if (typeof code === "string" && code.length > 0 && code.length <= 64) {
    return { status: 400, code };
  }
  return { status: 500, code: "BILLING_HTTP_FAILED" };
};

// ---------------------------------------------------------------------------
// Dependências do registrador
// ---------------------------------------------------------------------------

/**
 * Contexto para resolver o destino do checkout a partir do tenant + invoice. O
 * registrador NUNCA aceita billingAccountId/customerId/approval do body — eles
 * são resolvidos no SERVIDOR a partir da fatura tenant-scoped + aprovação humana.
 */
export interface CheckoutResolution {
  readonly billingAccountId: string;
  readonly externalCustomerId: string;
  readonly planCode: string;
}

export interface BillingCheckoutContext {
  /**
   * Resolve, no servidor, o destino do checkout para (tenant, invoice). Deve
   * validar que a fatura é do tenant. Retorna undefined => o handler responde
   * BILLING_INVOICE_NOT_FOUND (nunca chama a Stripe).
   */
  readonly resolveCheckoutTarget: (
    actor: TenantActor,
    invoiceId: string,
  ) => Promise<CheckoutResolution | undefined> | CheckoutResolution | undefined;
  /** Serviço de checkout (gated; lazy; nunca chama Stripe sem flags). */
  readonly createCheckoutSession: (
    input: CreateCheckoutSessionInput,
  ) => Promise<CheckoutSessionResult>;
  /** Aprovação humana resolvida NO SERVIDOR (nunca do body). */
  readonly resolveApproval?: (
    actor: TenantActor,
    action: string,
  ) => { readonly approvalId: string; readonly actionType: string } | undefined;
}

/** Resultado sanitizado da reconciliação Console (sem PII/segredo). */
export interface ConsoleReconcileResult {
  readonly provider: string;
  readonly environment: string;
  readonly comparedInternal: number;
  readonly comparedExternal: number;
  readonly inSync: boolean;
  readonly divergences: ReadonlyArray<unknown>;
  readonly generatedAt: string;
}

export interface BillingReconcileContext {
  /**
   * Executa a reconciliação Console (read-only/detect-only). O registrador repassa
   * o envelope estrito do body; este resolvedor sanitiza/valida os alvos e delega
   * ao stripeReconciliationService. Retorna um relatório sanitizado.
   */
  readonly runReconcile: (input: {
    readonly targets: ReadonlyArray<unknown>;
    readonly allowRemoteFetch: boolean;
  }) => Promise<ConsoleReconcileResult>;
}

export interface RegisterBillingRoutesDeps {
  /** `express.json()` ESCOPADO às rotas (NÃO global). DEVE ser passado pelo caller. */
  readonly jsonBodyMiddleware: JsonBodyMiddlewareFactory;
  /** Middleware de auth SaaS INJETADO (popula req.security do tenant). */
  readonly saasAuthMiddleware: unknown;
  /** Middleware de auth Console INJETADO (popula req.security). */
  readonly consoleAuthMiddleware: unknown;
  /** Read-models (read-only, tenant-scoped). */
  readonly readModels: BillingReadModelsStore;
  /** Authorizer SaaS (tenant). Default: defaultTenantAuthorizer. Injetável p/ teste. */
  readonly tenantAuthorizer?: TenantAuthorizer;
  /** Authorizer Console (superadmin). Default: superadminAuthorizer. Injetável p/ teste. */
  readonly consoleAuthorizer?: ExecutionAuthorizer;
  /** Contexto de checkout (gated). Opcional: sem ele a rota responde CHECKOUT_UNAVAILABLE. */
  readonly checkoutContext?: BillingCheckoutContext;
  /** Contexto de reconcile Console. Opcional: sem ele a rota responde RECONCILE_UNAVAILABLE. */
  readonly reconcile?: BillingReconcileContext;
  /** Paths (defaults abaixo). */
  readonly paths?: Partial<typeof DEFAULT_BILLING_PATHS>;
}

export const DEFAULT_BILLING_PATHS = Object.freeze({
  summary: "/billing/summary",
  invoices: "/billing/invoices",
  invoice: "/billing/invoices/:invoiceId",
  subscription: "/billing/subscription",
  paymentsCheckout: "/billing/invoices/:invoiceId/payments/checkout",
  paymentsPix: "/billing/invoices/:invoiceId/payments/pix",
  paymentsLink: "/billing/invoices/:invoiceId/payments/link",
  operations: "/internal/billing/operations",
  divergences: "/internal/billing/divergences",
  reconcile: "/internal/billing/reconcile",
});

// ---------------------------------------------------------------------------
// Registrador
// ---------------------------------------------------------------------------

export const registerBillingRoutes = (
  app: BillingHttpApp,
  deps: RegisterBillingRoutesDeps,
): void => {
  const tenantAuthorizer = deps.tenantAuthorizer ?? defaultTenantAuthorizer;
  const consoleAuthorizer = deps.consoleAuthorizer ?? superadminAuthorizer;
  const paths = { ...DEFAULT_BILLING_PATHS, ...(deps.paths ?? {}) };
  const jsonMiddleware = deps.jsonBodyMiddleware();

  /**
   * Normaliza erros do express.json()/body-parser para o MESMO contrato sanitizado
   * { ok:false, error }, sem stack, em QUALQUER NODE_ENV.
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
    (res as BillingHttpResponseLike).status(status).json({ ok: false, error: "REQUEST_BODY_INVALID" });
  };

  // -------------------------------------------------------------------------
  // Handlers SaaS (tenant-scoped). RBAC tenant -> read-model tenant-scoped.
  // -------------------------------------------------------------------------

  /** Handler SaaS: autoriza o tenant (RBAC) e roda com o actor confiável. */
  const saasHandler = (
    run: (
      actor: TenantActor,
      req: BillingHttpRequestLike,
      res: BillingHttpResponseLike,
    ) => Promise<void>,
  ) =>
    async (req: unknown, res: unknown): Promise<void> => {
      const request = req as BillingHttpRequestLike;
      const response = res as BillingHttpResponseLike;
      try {
        const actor = tenantAuthorizer(request.security);
        await run(actor, request, response);
      } catch (error) {
        const { status, code } = errorToHttp(error);
        response.status(status).json({ ok: false, error: code });
      }
    };

  /** Handler Console: autoriza superadmin (RBAC). */
  const consoleHandler = (
    run: (req: BillingHttpRequestLike, res: BillingHttpResponseLike) => Promise<void>,
  ) =>
    async (req: unknown, res: unknown): Promise<void> => {
      const request = req as BillingHttpRequestLike;
      const response = res as BillingHttpResponseLike;
      try {
        consoleAuthorizer(request.security); // exige SUPER_ADMIN_ROOMIX; lança 403 senão.
        await run(request, response);
      } catch (error) {
        const { status, code } = errorToHttp(error);
        response.status(status).json({ ok: false, error: code });
      }
    };

  // GET /billing/summary --------------------------------------------------
  app.get(
    paths.summary,
    deps.saasAuthMiddleware,
    saasHandler(async (actor, _req, res) => {
      const summary = await deps.readModels.buildBillingSummary(actor.security);
      res.status(200).json({ ok: true, summary });
    }),
  );

  // GET /billing/invoices --------------------------------------------------
  app.get(
    paths.invoices,
    deps.saasAuthMiddleware,
    saasHandler(async (actor, req, res) => {
      const filter = parseInvoicesFilter(req.query);
      const result = await deps.readModels.listInvoices(actor.security, filter);
      res.status(200).json({
        ok: true,
        invoices: result.items,
        limit: result.limit,
        offset: result.offset,
        total: result.total,
      });
    }),
  );

  // GET /billing/invoices/:invoiceId --------------------------------------
  app.get(
    paths.invoice,
    deps.saasAuthMiddleware,
    saasHandler(async (actor, req, res) => {
      const invoiceId = requireInvoiceId(req.params);
      const invoice = await deps.readModels.getInvoice(actor.security, invoiceId);
      res.status(200).json({ ok: true, invoice });
    }),
  );

  // GET /billing/subscription ---------------------------------------------
  app.get(
    paths.subscription,
    deps.saasAuthMiddleware,
    saasHandler(async (actor, _req, res) => {
      const subscription = await deps.readModels.getSubscription(actor.security);
      res.status(200).json({ ok: true, subscription });
    }),
  );

  // POST /billing/invoices/:invoiceId/payments/checkout -------------------
  // Delega ao stripeCheckoutService (gated + approval). O cliente NUNCA marca
  // paid; só inicia uma Checkout Session hosted. billingAccountId/customer/plan
  // são resolvidos NO SERVIDOR a partir da fatura tenant-scoped (nunca do body).
  app.post(
    paths.paymentsCheckout,
    deps.saasAuthMiddleware,
    jsonMiddleware,
    bodyParserErrorHandler,
    saasHandler(async (actor, req, res) => {
      const invoiceId = requireInvoiceId(req.params);
      // body deve ser vazio/objeto sem campos sensíveis — nada do body é usado.
      assertOnlyAllowedKeys(asObject(req.body), []);
      const ctx = deps.checkoutContext;
      if (!ctx) {
        throw new SecurityError(503, "CHECKOUT_UNAVAILABLE", "checkout context not wired");
      }
      const target = await ctx.resolveCheckoutTarget(actor, invoiceId);
      if (!target) {
        // Fatura não é do tenant / não resolúvel: 404 sem vazar existência.
        throw new SecurityError(404, "BILLING_INVOICE_NOT_FOUND");
      }
      const approval = ctx.resolveApproval?.(actor, "billing.stripe.checkout");
      const result = await ctx.createCheckoutSession({
        billingAccountId: target.billingAccountId,
        externalCustomerId: target.externalCustomerId,
        planCode: target.planCode,
        approval: approval ?? { approvalId: "", actionType: "" },
      });
      // Resposta SANITIZADA: só url + sessionId (nada do body/segredo).
      res.status(200).json({ ok: true, url: result.url, sessionId: result.sessionId });
    }),
  );

  // POST /billing/invoices/:invoiceId/payments/pix ------------------------
  // Capability BTG -> awaiting_btg_enablement. NÃO monta request a endpoint
  // inventado: a fatura é validada tenant-scoped (404 se de outro tenant) e a
  // resposta declara a capacidade pendente. Cliente NUNCA marca paid.
  app.post(
    paths.paymentsPix,
    deps.saasAuthMiddleware,
    jsonMiddleware,
    bodyParserErrorHandler,
    saasHandler(async (actor, req, res) => {
      const invoiceId = requireInvoiceId(req.params);
      assertOnlyAllowedKeys(asObject(req.body), []);
      // Garante ownership: getInvoice lança BILLING_INVOICE_NOT_FOUND se não for
      // do tenant. NUNCA cria cobrança real (capability pendente).
      await deps.readModels.getInvoice(actor.security, invoiceId);
      res.status(409).json({
        ok: false,
        error: AWAITING_BTG_ENABLEMENT,
        capability: "pix_dynamic",
      });
    }),
  );

  // POST /billing/invoices/:invoiceId/payments/link -----------------------
  app.post(
    paths.paymentsLink,
    deps.saasAuthMiddleware,
    jsonMiddleware,
    bodyParserErrorHandler,
    saasHandler(async (actor, req, res) => {
      const invoiceId = requireInvoiceId(req.params);
      assertOnlyAllowedKeys(asObject(req.body), []);
      await deps.readModels.getInvoice(actor.security, invoiceId);
      res.status(409).json({
        ok: false,
        error: AWAITING_BTG_ENABLEMENT,
        capability: "payment_link",
      });
    }),
  );

  // -------------------------------------------------------------------------
  // Console (SUPER_ADMIN_ROOMIX).
  // -------------------------------------------------------------------------

  // GET /internal/billing/operations --------------------------------------
  app.get(
    paths.operations,
    deps.consoleAuthMiddleware,
    consoleHandler(async (req, res) => {
      const limit = Number((req.query as Record<string, unknown> | undefined)?.limit);
      const operations = await deps.readModels.listOperations(
        Number.isFinite(limit) ? limit : undefined,
      );
      res.status(200).json({ ok: true, operations });
    }),
  );

  // GET /internal/billing/divergences -------------------------------------
  app.get(
    paths.divergences,
    deps.consoleAuthMiddleware,
    consoleHandler(async (req, res) => {
      const limit = Number((req.query as Record<string, unknown> | undefined)?.limit);
      const divergences = await deps.readModels.listDivergences(
        Number.isFinite(limit) ? limit : undefined,
      );
      res.status(200).json({ ok: true, divergences });
    }),
  );

  // POST /internal/billing/reconcile --------------------------------------
  // Read-only/detect-only. Sem rede por padrão (allowRemoteFetch=false).
  app.post(
    paths.reconcile,
    deps.consoleAuthMiddleware,
    jsonMiddleware,
    bodyParserErrorHandler,
    consoleHandler(async (req, res) => {
      const record = asObject(req.body);
      assertOnlyAllowedKeys(record, ["targets", "allowRemoteFetch"]);
      const rawTargets = record.targets;
      if (rawTargets !== undefined && !Array.isArray(rawTargets)) {
        throw new BillingHttpError("REQUEST_BODY_INVALID", "targets must be an array");
      }
      const ctx = deps.reconcile;
      if (!ctx) {
        throw new SecurityError(503, "RECONCILE_UNAVAILABLE", "reconcile context not wired");
      }
      const report = await ctx.runReconcile({
        targets: Array.isArray(rawTargets) ? rawTargets : [],
        allowRemoteFetch: record.allowRemoteFetch === true,
      });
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
};
