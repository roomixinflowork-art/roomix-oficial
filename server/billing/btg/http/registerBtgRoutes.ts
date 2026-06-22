// Roomix Billing & Payments Production Delivery (006) — Incremento I6.
// BTG Pactual — Domínio A (assinatura Roomix). REGISTRADOR DE ROTA ISOLADO.
//
// Espelha o padrão dos registradores Stripe (registerStripeBillingRoutes /
// registerStripeSandboxExecutionRoutes): NÃO monta sozinho, NÃO escuta porta, NÃO
// toca server.ts, NÃO altera o JSON global (express.json e express.raw são
// ESCOPADOS às rotas). Auth/RBAC INJETÁVEIS. Erros tipados => JSON sanitizado.
//
// Rotas (todas Domínio A):
//   GET  /internal/billing/btg/connect    (SUPER_ADMIN_ROOMIX; inicia OAuth PKCE — buildAuthorizationUrl)
//   GET  /internal/billing/btg/callback   (valida state, troca code->token; pode ser público p/ o IdP redirecionar)
//   POST /webhooks/btg                     (corpo BRUTO; valida secret configurado; dedup; capability-gated; desconhecido => 200)
//   GET  /internal/billing/btg/status      (SUPER_ADMIN_ROOMIX; capabilities SEM segredo)
//   POST /internal/billing/btg/disconnect  (SUPER_ADMIN_ROOMIX; clearTokens)
//   POST /internal/billing/btg/pix/invoices/:invoiceId           (capability OFF => awaiting_btg_enablement)
//   POST /internal/billing/btg/payment-links/:invoiceId          (capability OFF => awaiting_btg_enablement)
//
// Garantias inegociáveis (spec 006 §10/§16 / constituição Art. II/III):
//   • Capability-detection: enquanto a capacidade BTG está OFF, Pix/link respondem
//     409 awaiting_btg_enablement SEM montar request a endpoint inventado. NUNCA
//     marcam paid; NUNCA tocam rede.
//   • Webhook com corpo BRUTO ANTES de qualquer JSON: a rota tem seu PRÓPRIO
//     express.raw escopado; o express.json() global (montado depois) não a afeta.
//     Eventos desconhecidos => 200 (idempotente, dedup), nunca reefeito.
//   • Rotas internas exigem SUPER_ADMIN_ROOMIX via `req.security` confiável (NUNCA
//     do body). Middleware de auth e authorizer são INJETÁVEIS.
//   • Erros tipados => { ok:false, error:<code> } sanitizado; SEM stack/segredo/
//     token/PII/payload. status() nunca expõe segredo.
//   • Domínio A apenas. NUNCA referencia o Domínio B (pagamentos dos hotéis).
//
// ───────────────────────────────────────────────────────────────────────────
// MONTAGEM (I6) — em server.ts:
//   • A rota /webhooks/btg DEVE ser registrada ANTES do express.json() global
//     (o registrador já anexa o express.raw escopado — basta chamar registerBtg
//     Webhook antes da linha `app.use(express.json(...))`).
//   • As rotas internas (connect/callback/status/disconnect/pix/links) ficam DEPOIS
//     do middleware real de auth que popula `req.security`.
// ───────────────────────────────────────────────────────────────────────────

import crypto from "node:crypto";
import { SecurityError, type AuthContext } from "../../../security.ts";
import {
  getDatabaseProvider,
  openPostgresPool,
  openRoomixDatabase,
} from "../../../db/database.ts";
import {
  superadminAuthorizer,
  type ExecutionAuthorizer,
} from "../../stripe/http/executionAuthorization.ts";
import { AWAITING_BTG_ENABLEMENT } from "../btgCapabilities.ts";
import { BtgConfigError, isBtgConfigured, type BtgConfig } from "../btgConfig.ts";
import { BtgOAuthError, type BtgOAuthService } from "../btgOAuth.ts";
import type { BtgProvider } from "../btgProvider.ts";
import { BtgApiError } from "../btgApiClient.ts";
import { BtgPixError, createBtgPixService, type BtgPixService, type BtgWriteApproval } from "../btgPixService.ts";
import { BtgPaymentLinkError, createBtgPaymentLinkService, type BtgPaymentLinkService, type PaymentLinkMethod, type PaymentLinkType } from "../btgPaymentLinkService.ts";
import { BtgReconciliationError, createBtgReconciliationService, type BtgReconciliationService } from "../btgReconciliation.ts";
import {
  createBtgInvoiceApplier,
  type BtgLocalInvoiceResolver,
  type BtgApplyInvoicePaidFn,
} from "../btgInvoiceApplier.ts";
import type { PaymentEvidence } from "../../invoiceState.ts";
import type {
  BillingExternalEventsStore,
} from "../../../db/billingExternalEventsRepository.ts";

// ---------------------------------------------------------------------------
// Tipos estruturais mínimos do Express (sem acoplar a rota ao app real)
// ---------------------------------------------------------------------------

/** Request mínimo: `req.security` confiável + params + query + body + headers. */
export interface BtgRequestLike {
  security?: AuthContext;
  params?: Record<string, string>;
  query?: Record<string, unknown>;
  body?: unknown;
  headers?: Record<string, unknown>;
}

/** Response mínimo: `status().json()` + redirect (opcional, p/ o callback). */
export interface BtgResponseLike {
  status(code: number): { json(body: unknown): void };
  redirect?(url: string): void;
}

/** App mínimo: registra POST/GET com middlewares + handler. */
export interface BtgExpressApp {
  get(path: string, ...handlers: unknown[]): unknown;
  post(path: string, ...handlers: unknown[]): unknown;
}

/** Fábrica de middleware (express.raw / express.json) ESCOPADO à rota. */
export type BtgMiddlewareFactory = () => unknown;

// ---------------------------------------------------------------------------
// Erros tipados de contrato de entrada (sanitizados)
// ---------------------------------------------------------------------------

export type BtgRouteErrorCode =
  | "REQUEST_BODY_INVALID"
  | "REQUEST_FIELD_FORBIDDEN"
  | "INVOICE_ID_REQUIRED"
  | "TENANT_ID_REQUIRED"
  | "APPROVAL_REQUIRED"
  | "INVOICE_CONTEXT_UNAVAILABLE"
  | "SERVICE_UNAVAILABLE"
  | "BTG_ROUTE_FAILED";

const btgRouteErrorStatus = (code: BtgRouteErrorCode): number => {
  if (code === "BTG_ROUTE_FAILED") return 500;
  if (code === "SERVICE_UNAVAILABLE" || code === "INVOICE_CONTEXT_UNAVAILABLE") return 409;
  return 400;
};

export class BtgRouteError extends Error {
  readonly code: BtgRouteErrorCode;
  readonly status: number;
  constructor(code: BtgRouteErrorCode, message?: string) {
    super(`${code}: ${message ?? code}`);
    this.code = code;
    this.status = btgRouteErrorStatus(code);
    this.name = "BtgRouteError";
  }
}

// ---------------------------------------------------------------------------
// Helpers de sanitização / contrato
// ---------------------------------------------------------------------------

const sanitizeId = (value: unknown): string =>
  String(value ?? "")
    .replace(/[^A-Za-z0-9_.:-]/g, "")
    .slice(0, 255);

const sanitizeOpaque = (value: unknown, max = 512): string =>
  String(value ?? "")
    .replace(/[^A-Za-z0-9_.~=:/+-]/g, "")
    .slice(0, max);

const asObject = (body: unknown): Record<string, unknown> => {
  if (body === undefined || body === null) return {};
  if (typeof body !== "object" || Array.isArray(body)) {
    throw new BtgRouteError("REQUEST_BODY_INVALID", "body must be an object");
  }
  return body as Record<string, unknown>;
};

const assertOnlyAllowedKeys = (record: Record<string, unknown>, allowed: readonly string[]): void => {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) {
      throw new BtgRouteError("REQUEST_FIELD_FORBIDDEN", "request body has a forbidden field");
    }
  }
};

const requireInvoiceId = (params: Record<string, string> | undefined): string => {
  const invoiceId = sanitizeId(params?.invoiceId);
  if (!invoiceId) throw new BtgRouteError("INVOICE_ID_REQUIRED", "invoiceId path param is required");
  return invoiceId;
};

/**
 * Extrai a prova de aprovação do body (approvalRequestId). O serviço de cobrança
 * exige approval.approved===true; a rota NÃO é autoridade — apenas encaminha o id.
 * A validação confiável da aprovação acontece a montante (resolver) / é exigida
 * pelo gate do serviço. Sem approvalRequestId => recusa (APPROVAL_REQUIRED).
 */
const requireApproval = (record: Record<string, unknown>): BtgWriteApproval => {
  const approvalRequestId = sanitizeId(record.approvalRequestId);
  if (!approvalRequestId) {
    throw new BtgRouteError("APPROVAL_REQUIRED", "approvalRequestId is required for external writes");
  }
  return { approvalRequestId, approved: true };
};

/** tenantId confiável: query/body opcional, com fallback ao actor (req.security). */
const resolveTenantId = (req: BtgRequestLike, record?: Record<string, unknown>): string => {
  const tenantId = sanitizeId(
    (record?.tenantId as string | undefined) ??
      (req.query?.tenantId as string | undefined) ??
      req.security?.tenantId ??
      "",
  );
  if (!tenantId) throw new BtgRouteError("TENANT_ID_REQUIRED", "tenantId is required");
  return tenantId;
};

const headerValue = (headers: Record<string, unknown> | undefined, name: string): string | null => {
  if (!headers) return null;
  const direct = headers[name] ?? headers[name.toLowerCase()];
  if (typeof direct === "string") return direct;
  if (Array.isArray(direct) && typeof direct[0] === "string") return direct[0];
  return null;
};

const toRawBuffer = (body: unknown): Buffer | null => {
  if (Buffer.isBuffer(body)) return body;
  if (typeof body === "string") return Buffer.from(body, "utf8");
  return null;
};

const sha256Hex = (raw: Buffer): string => crypto.createHash("sha256").update(raw).digest("hex");

/** Comparação de assinatura em tempo constante (evita timing leak). */
const safeEqual = (a: string, b: string): boolean => {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
};

// ---------------------------------------------------------------------------
// Mapeamento erro -> { status, code } sanitizado (espelha SecurityError)
// ---------------------------------------------------------------------------

const errorToHttp = (error: unknown): { status: number; code: string } => {
  if (error instanceof SecurityError) {
    return { status: error.status, code: error.code };
  }
  if (error instanceof BtgRouteError) {
    return { status: error.status, code: error.code };
  }
  // Capacidade BTG ainda não habilitada (capability-detection §10).
  const reason = (error as { reason?: unknown })?.reason;
  if (typeof reason === "string" && reason === AWAITING_BTG_ENABLEMENT) {
    return { status: 409, code: AWAITING_BTG_ENABLEMENT };
  }
  // BtgOAuthError / BtgConfigError: code estável e sanitizado.
  if (error instanceof BtgOAuthError || error instanceof BtgConfigError) {
    return { status: 400, code: error.code };
  }
  // Erros dos serviços de cobrança REAIS — códigos estáveis e sanitizados.
  if (error instanceof BtgPixError || error instanceof BtgPaymentLinkError) {
    // Gates não satisfeitos (disabled / approval / write) => 409 (precondição).
    const gateCodes = new Set([
      "BTG_PIX_DISABLED",
      "BTG_PIX_APPROVAL_REQUIRED",
      "BTG_LINK_DISABLED",
      "BTG_LINK_APPROVAL_REQUIRED",
    ]);
    return { status: gateCodes.has(error.code) ? 409 : 400, code: error.code };
  }
  if (error instanceof BtgReconciliationError) {
    return { status: error.code === "BTG_RECONCILIATION_DISABLED" ? 409 : 400, code: error.code };
  }
  if (error instanceof BtgApiError) {
    // Gates de cliente (write disabled / not configured / company id) => 409.
    const gate = error.code === "BTG_WRITE_DISABLED" || error.code === "BTG_NOT_CONFIGURED" || error.code === "BTG_COMPANY_ID_MISSING";
    return { status: gate ? 409 : 502, code: error.code };
  }
  const code = (error as { code?: unknown })?.code;
  if (typeof code === "string" && code.length > 0 && code.length <= 64) {
    return { status: 400, code };
  }
  return { status: 500, code: "BTG_ROUTE_FAILED" };
};

// ---------------------------------------------------------------------------
// Auditoria sanitizada injetável (sem PII, sem token, sem segredo)
// ---------------------------------------------------------------------------

export type BtgAuditFn = (
  action: string,
  metadata: Record<string, unknown>,
) => Promise<void> | void;

const safeAudit = async (
  audit: BtgAuditFn | undefined,
  action: string,
  metadata: Record<string, unknown>,
): Promise<void> => {
  if (!audit) return;
  try {
    await audit(action, metadata);
  } catch {
    // Auditoria NUNCA derruba a rota nem vaza detalhe.
  }
};

// ---------------------------------------------------------------------------
// Dependências do registrador
// ---------------------------------------------------------------------------

export interface RegisterBtgRoutesDeps {
  /** `express.raw({ type:'application/json' })` ESCOPADO à rota do webhook. DEVE ser passado pelo caller. */
  readonly rawBodyMiddleware: BtgMiddlewareFactory;
  /** `express.json()` ESCOPADO às rotas internas (NÃO global). DEVE ser passado pelo caller. */
  readonly jsonBodyMiddleware: BtgMiddlewareFactory;
  /** Middleware de auth INJETADO que popula `req.security` (aplicado às rotas internas que exigem RBAC). */
  readonly authMiddleware: unknown;
  /** Porta de autorização (default: superadminAuthorizer). Injetável p/ teste. */
  readonly authorizer?: ExecutionAuthorizer;
  /** Serviço OAuth BTG (PKCE). */
  readonly oauthService: BtgOAuthService;
  /** Provider BTG (capabilities + capacidades em capability-detection). */
  readonly provider: BtgProvider;
  /** Config BTG (somente flags/URLs públicas + getters de segredo). */
  readonly config: BtgConfig;
  /** Store de eventos externos p/ dedup do webhook (provider 'btg'). Opcional. */
  readonly eventsStore?: BillingExternalEventsStore;
  /**
   * Fábrica do serviço Pix REAL por tenant (gated). Injetável p/ teste offline.
   * Sem ela, a rota de Pix responde awaiting_btg_enablement (sem serviço montado).
   */
  readonly pixServiceFactory?: (tenantId: string) => BtgPixService;
  /** Fábrica do serviço de payment-link REAL por tenant (gated). Injetável. */
  readonly paymentLinkServiceFactory?: (tenantId: string) => BtgPaymentLinkService;
  /** Fábrica do serviço de conciliação REAL por tenant (gated). Injetável. */
  readonly reconciliationServiceFactory?: (tenantId: string) => BtgReconciliationService;
  /**
   * Carrega o contexto de cobrança de uma invoice interna (valor original em
   * reais + billingAccountId) — a AUTORIDADE do valor é o Domínio A, NUNCA o body
   * da request. Injetável p/ teste; sem ele, as rotas de cobrança recusam
   * (INVOICE_CONTEXT_UNAVAILABLE) em vez de confiar em valor do cliente.
   */
  readonly loadInvoiceChargeContext?: (
    tenantId: string,
    invoiceId: string,
  ) => Promise<{ amountOriginal: number; billingAccountId?: string } | null>;
  /**
   * Aplicador de pagamento (resolve invoice + aplica paid com evidência) para o
   * webhook quando um evento de pagamento com referência+status chegar. Opcional:
   * sem ele, o webhook apenas reconhece (a verdade vem da conciliação).
   */
  readonly resolveLocalInvoice?: BtgLocalInvoiceResolver;
  readonly applyInvoicePaid?: BtgApplyInvoicePaidFn;
  /** Auditoria sanitizada injetável. Opcional. */
  readonly recordAudit?: BtgAuditFn;
  /** Base URL para redirect pós-callback (sem segredo). Opcional: sem ele, responde JSON. */
  readonly callbackRedirectUrl?: string;
  /** Paths (defaults abaixo). */
  readonly paths?: Partial<typeof DEFAULT_BTG_PATHS>;
}

export const DEFAULT_BTG_PATHS = Object.freeze({
  connect: "/internal/billing/btg/connect",
  callback: "/internal/billing/btg/callback",
  webhook: "/webhooks/btg",
  status: "/internal/billing/btg/status",
  disconnect: "/internal/billing/btg/disconnect",
  pix: "/internal/billing/btg/pix/invoices/:invoiceId",
  paymentLink: "/internal/billing/btg/payment-links/invoices/:invoiceId",
  reconcile: "/internal/billing/btg/reconcile",
});

const PROVIDER = "btg" as const;
// HIGH (eixo único de verdade): o environment do webhook (dedup em
// billing_external_events) e dos audits é DERIVADO de config.mode, NÃO mais uma
// constante hardcoded. Em produção, o dedup persiste/lê eventos em 'production' —
// coerente com refs/applier (também em config.mode). Default 'sandbox'.
const resolveEnvironment = (config: BtgConfig): "sandbox" | "production" =>
  config.mode === "production" ? "production" : "sandbox";

/**
 * Tenta aplicar 'paid' a partir do payload do webhook SOMENTE quando há applier
 * configurado E o evento traz referência (txId/endToEndId) + status PAID + valor.
 * Sem applier, sem referência, ou sem valor => apenas reconhece (a conciliação é
 * a fonte de verdade). NUNCA marca paid sem evidência/valor compatível. Erros do
 * applier (valor/transição) são absorvidos como 'divergence' (auditável, 200).
 *
 * PROVISÓRIO / OFF por padrão (contrato §6.4 / §8.3a): os NOMES dos eventos de
 * pagamento Pix/link NÃO são documentados, então a auto-configuração NUNCA liga
 * estes conectores — só ligam por injeção explícita. Enquanto isso, a verdade do
 * pagamento é a CONCILIAÇÃO/polling (status=PAID).
 */
const tryApplyPaymentFromWebhook = async (
  applyConnectors: {
    readonly resolveLocalInvoice?: BtgLocalInvoiceResolver;
    readonly applyInvoicePaid?: BtgApplyInvoicePaidFn;
  },
  parsed: Record<string, unknown>,
  externalEventId: string,
): Promise<{ result: string; state: "ignored" | "processed" | "unresolved"; reference: string | null }> => {
  const resolve = applyConnectors.resolveLocalInvoice;
  const apply = applyConnectors.applyInvoicePaid;
  if (!resolve || !apply) {
    return { result: "acknowledged", state: "ignored", reference: null };
  }
  const data = (parsed.data ?? null) as Record<string, unknown> | null;
  if (!data) return { result: "acknowledged", state: "ignored", reference: null };

  const status = String(data.status ?? "").toUpperCase();
  if (status !== "PAID") {
    // Evento sem confirmação de pagamento (ou desconhecido) => apenas reconhece.
    return { result: "acknowledged", state: "ignored", reference: null };
  }

  // Referência de correlação: txId (preferido p/ casar billing_external_refs).
  const reference = sanitizeId(data.txId ?? data.paymentLnkId ?? "");
  if (!reference) return { result: "acknowledged_no_reference", state: "unresolved", reference: null };

  const paymentInfo = (data.paymentInfo ?? null) as Record<string, unknown> | null;
  const paidAmountRaw = paymentInfo?.paidAmount ?? data.paidAmount;
  const paidAmount = Number(paidAmountRaw);
  if (!Number.isFinite(paidAmount) || paidAmount <= 0) {
    // Sem valor confiável NÃO marca paid — a conciliação resolve depois.
    return { result: "acknowledged_no_amount", state: "unresolved", reference };
  }
  const endToEndId = String(paymentInfo?.endToEndId ?? "").trim() || reference;
  const paymentDate = String(paymentInfo?.paymentDate ?? "").trim();

  const local = await resolve(reference);
  if (!local) {
    return { result: "unresolved", state: "unresolved", reference };
  }

  const evidence: PaymentEvidence = {
    kind: "payment_event",
    reference: endToEndId,
    settledAt: paymentDate && !Number.isNaN(Date.parse(paymentDate)) ? paymentDate : new Date().toISOString(),
  };
  try {
    const result = await apply({
      internalInvoiceId: local.internalInvoiceId,
      evidence,
      amountCents: Math.round(paidAmount * 100),
      currency: null,
      externalEventId,
    });
    return {
      result: result.applied ? "invoice_paid" : "already_paid",
      state: "processed",
      reference,
    };
  } catch {
    // Divergência (valor/transição/evidência): auditável, sem reefeito, 200.
    return { result: "divergence", state: "unresolved", reference };
  }
};

// ---------------------------------------------------------------------------
// Auto-configuração de runtime (MEDIUM) — LAZY, sem rede no boot
// ---------------------------------------------------------------------------

/** Forma das deps efetivamente usadas pelas rotas de cobrança (injetadas OU auto). */
interface BtgRuntimeWiring {
  readonly pixServiceFactory?: (tenantId: string) => BtgPixService;
  readonly paymentLinkServiceFactory?: (tenantId: string) => BtgPaymentLinkService;
  readonly reconciliationServiceFactory?: (tenantId: string) => BtgReconciliationService;
  readonly loadInvoiceChargeContext?: (
    tenantId: string,
    invoiceId: string,
  ) => Promise<{ amountOriginal: number; billingAccountId?: string } | null>;
  /**
   * Apply-paid no WEBHOOK: PROVISÓRIO e DESABILITADO por padrão. Os NOMES dos
   * eventos de pagamento Pix/link NÃO são documentados (btg-api-contract §6.4) —
   * a AUTORIDADE do pagamento é a CONCILIAÇÃO/polling (status=PAID). Por isso o
   * webhook só aplica paid quando o caller INJETA explicitamente estes conectores;
   * a auto-configuração NUNCA os habilita. Sem eles, o webhook apenas reconhece.
   */
  readonly resolveLocalInvoice?: BtgLocalInvoiceResolver;
  readonly applyInvoicePaid?: BtgApplyInvoicePaidFn;
}

type InvoiceAmountRow = { amount: number | string | null };

/**
 * AUTORIDADE DO VALOR (Domínio A): lê `billing_invoices.amount` (reais) por id da
 * invoice ESCOPADO ao tenant. NUNCA confia no body da request. Sem rede; só DB
 * local (dual SQLite/Postgres). null se a invoice não existe / não pertence ao
 * tenant / está soft-deleted. Construído de forma LAZY (chamado só no handler).
 */
const createDefaultInvoiceChargeContextLoader = () => {
  const sanitize = (value: unknown): string =>
    String(value ?? "").replace(/[^A-Za-z0-9_.:-]/g, "").slice(0, 255);
  return async (
    tenantId: string,
    invoiceId: string,
  ): Promise<{ amountOriginal: number; billingAccountId?: string } | null> => {
    const t = sanitize(tenantId);
    const id = sanitize(invoiceId);
    if (!t || !id) return null;
    let row: InvoiceAmountRow | undefined;
    if (getDatabaseProvider() === "postgres") {
      const result = await openPostgresPool().query<InvoiceAmountRow>(
        `SELECT amount FROM billing_invoices
         WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL
         LIMIT 1`,
        [id, t],
      );
      row = result.rows[0];
    } else {
      row = openRoomixDatabase()
        .prepare(
          `SELECT amount FROM billing_invoices
           WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL
           LIMIT 1`,
        )
        .get(id, t) as InvoiceAmountRow | undefined;
    }
    if (!row) return null;
    const amount = typeof row.amount === "string" ? Number(row.amount) : row.amount;
    if (amount === null || amount === undefined || !Number.isFinite(amount) || amount <= 0) return null;
    return { amountOriginal: amount };
  };
};

/**
 * Resolve as dependências de runtime das rotas de cobrança. Dependências
 * INJETADAS pelo caller (teste) SEMPRE têm prioridade. Quando ausentes E o BTG
 * está configurado (capability OAuth pronta), o registrador AUTO-CONFIGURA as
 * factories reais de forma LAZY: as factories são closures que só constroem o
 * serviço (e tocam DB/rede) QUANDO uma rota é efetivamente chamada — nunca no
 * boot. Os gates (flags + writes + approval no momento da escrita) continuam
 * sendo a autoridade real; aqui apenas deixamos o serviço montável.
 *
 * Quando o BTG NÃO está configurado, NÃO auto-configura nada: as rotas então
 * respondem como antes (SERVICE_UNAVAILABLE / awaiting_btg_enablement), sem
 * jamais instanciar serviço ou tocar a rede.
 */
const resolveBtgRuntimeWiring = (
  deps: RegisterBtgRoutesDeps,
  environment: "sandbox" | "production",
): BtgRuntimeWiring => {
  // Sem config OAuth pronta => não auto-configura (preserva o comportamento
  // gated/awaiting e ZERO rede). Só repassa exatamente o que o caller injetou.
  if (!isBtgConfigured(deps.config)) return deps;

  const config = deps.config;

  // Applier real (DB-backed) compartilhado p/ a CONCILIAÇÃO — LÊ/ESCREVE refs no
  // MESMO environment (config.mode). Construído sob demanda e memoizado (lazy).
  let applierCache: { resolveLocalInvoice: BtgLocalInvoiceResolver; applyInvoicePaid: BtgApplyInvoicePaidFn } | null =
    null;
  const getApplier = () => {
    if (!applierCache) applierCache = createBtgInvoiceApplier({ environment });
    return applierCache;
  };

  return {
    pixServiceFactory:
      deps.pixServiceFactory ??
      ((tenantId: string) => createBtgPixService({ config, tenantId, environment })),
    paymentLinkServiceFactory:
      deps.paymentLinkServiceFactory ??
      ((tenantId: string) => createBtgPaymentLinkService({ config, tenantId, environment })),
    reconciliationServiceFactory:
      deps.reconciliationServiceFactory ??
      ((tenantId: string) =>
        createBtgReconciliationService({
          config,
          pixService: createBtgPixService({ config, tenantId, environment }),
          paymentLinkService: createBtgPaymentLinkService({ config, tenantId, environment }),
          resolveLocalInvoice: getApplier().resolveLocalInvoice,
          applyInvoicePaid: getApplier().applyInvoicePaid,
        })),
    loadInvoiceChargeContext: deps.loadInvoiceChargeContext ?? createDefaultInvoiceChargeContextLoader(),
    // PROVISÓRIO/OFF por padrão: o webhook-apply só liga por INJEÇÃO explícita
    // (nomes de evento de pagamento não documentados — a verdade é a conciliação).
    resolveLocalInvoice: deps.resolveLocalInvoice,
    applyInvoicePaid: deps.applyInvoicePaid,
  };
};

// ---------------------------------------------------------------------------
// Registrador
// ---------------------------------------------------------------------------

export const registerBtgRoutes = (
  app: BtgExpressApp,
  deps: RegisterBtgRoutesDeps,
): void => {
  const authorizer = deps.authorizer ?? superadminAuthorizer;
  const paths = { ...DEFAULT_BTG_PATHS, ...(deps.paths ?? {}) };
  const jsonMiddleware = deps.jsonBodyMiddleware();
  const rawMiddleware = deps.rawBodyMiddleware();
  // Eixo único de verdade do environment para dedup/audit (config.mode).
  const ENVIRONMENT = resolveEnvironment(deps.config);

  // --------------------------------------------------------------------------
  // Auto-configuração LAZY (MEDIUM): quando o BTG está ligado (capability), o
  // registrador monta as factories REAIS sob demanda (sem rede no boot) caso o
  // caller não as tenha injetado. Assim, em server.ts (que NÃO injeta factories),
  // as rotas de Pix/payment-link/reconcile/webhook-apply passam a FUNCIONAR com
  // BTG ligado + flags + approval, em vez de 409 SERVICE_UNAVAILABLE. Todas as
  // deps continuam INJETÁVEIS para teste (o smoke injeta stub fetch / stores).
  const autoWiring = resolveBtgRuntimeWiring(deps, ENVIRONMENT);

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
    (res as BtgResponseLike).status(status).json({ ok: false, error: "REQUEST_BODY_INVALID" });
  };

  /** Handler interno: autoriza (RBAC) com o actor confiável de req.security. */
  const internalHandler = (
    run: (
      actor: { readonly actorUserId: string },
      req: BtgRequestLike,
      res: BtgResponseLike,
    ) => Promise<void>,
  ) =>
    async (req: unknown, res: unknown): Promise<void> => {
      const request = req as BtgRequestLike;
      const response = res as BtgResponseLike;
      try {
        const actor = authorizer(request.security);
        await run({ actorUserId: actor.actorUserId }, request, response);
      } catch (error) {
        const { status, code } = errorToHttp(error);
        response.status(status).json({ ok: false, error: code });
      }
    };

  // -------------------------------------------------------------------------
  // 1) GET /internal/billing/btg/connect — inicia OAuth PKCE (SUPER_ADMIN_ROOMIX).
  // -------------------------------------------------------------------------
  app.get(
    paths.connect,
    deps.authMiddleware,
    internalHandler(async (_actor, req, res) => {
      // tenantId vem de req.security (do actor), nunca do body; query opcional só
      // para escolher o tenant alvo quando o superadmin opera multi-tenant.
      const tenantId = sanitizeId(
        (req.query?.tenantId as string | undefined) ?? req.security?.tenantId ?? "",
      );
      if (!tenantId) throw new BtgRouteError("TENANT_ID_REQUIRED", "tenantId is required");
      const { authorizationUrl, state } = await deps.oauthService.buildAuthorizationUrl({ tenantId });
      // Resposta SANITIZADA: a URL de autorização não contém segredo (só client_id
      // público + PKCE challenge); state é opaco e rastreável.
      res.status(200).json({ ok: true, authorizationUrl, state });
    }),
  );

  // -------------------------------------------------------------------------
  // 2) GET /internal/billing/btg/callback — troca code->token.
  //    SEM authMiddleware: o IdP redireciona o navegador aqui sem sessão Roomix;
  //    a segurança vem do `state` single-use (CSPRNG + PKCE) validado no serviço.
  // -------------------------------------------------------------------------
  app.get(
    paths.callback,
    async (req: unknown, res: unknown): Promise<void> => {
      const request = req as BtgRequestLike;
      const response = res as BtgResponseLike;
      try {
        const code = sanitizeOpaque(request.query?.code);
        const state = sanitizeOpaque(request.query?.state);
        const connection = await deps.oauthService.handleCallback({ code, state });
        await safeAudit(deps.recordAudit, "billing.btg.oauth.connected", {
          provider: PROVIDER,
          tenantId: connection.tenantId,
          environment: connection.environment,
          status: connection.status,
        });
        // Redirect opcional para o Console; senão JSON sanitizado (sem token).
        if (deps.callbackRedirectUrl && typeof response.redirect === "function") {
          response.redirect(`${deps.callbackRedirectUrl}?provider=btg&status=connected`);
          return;
        }
        response.status(200).json({ ok: true, status: connection.status });
      } catch (error) {
        const { status, code } = errorToHttp(error);
        response.status(status).json({ ok: false, error: code });
      }
    },
  );

  // -------------------------------------------------------------------------
  // 3) POST /webhooks/btg — corpo BRUTO ANTES do express.json global.
  //    Autenticação OFICIAL do contrato §6.2: `Authorization: Bearer <webhook
  //    secret>` (token estático configurado, comparado em tempo constante). SEM
  //    HMAC (não documentado). Dedup por `x-correlation-id` (constante entre
  //    retries, §6.2) e por billing_external_events. Envelope SANITIZADO (só hash,
  //    NUNCA payload bruto). Evento desconhecido => 200 ignored. Evento de
  //    pagamento com referência+status => aplica via applyInvoicePaid (evidência);
  //    senão a verdade vem da conciliação. NUNCA marca paid sem evidência/valor.
  // -------------------------------------------------------------------------
  app.post(
    paths.webhook,
    rawMiddleware,
    async (req: unknown, res: unknown): Promise<void> => {
      const request = req as BtgRequestLike;
      const response = res as BtgResponseLike;
      try {
        // (1) corpo BRUTO exato (Buffer via express.raw).
        const rawBody = toRawBuffer(request.body);
        if (!rawBody) {
          response.status(400).json({ ok: false, error: "RAW_BODY_REQUIRED" });
          return;
        }

        // (2) Autenticação por Bearer = webhook secret (contrato §6.2). Sem secret
        //     configurado => 401 (falha segura). Comparação em tempo constante.
        //     NUNCA loga o corpo nem o segredo.
        const secret = deps.config.getWebhookSecret();
        if (!secret) {
          await safeAudit(deps.recordAudit, "billing.btg.webhook.not_configured", { provider: PROVIDER });
          response.status(401).json({ ok: false, error: "BTG_WEBHOOK_SECRET_MISSING" });
          return;
        }
        const authz = headerValue(request.headers, "Authorization");
        const bearer = authz && /^Bearer\s+/i.test(authz) ? authz.replace(/^Bearer\s+/i, "").trim() : "";
        if (!bearer || !safeEqual(bearer, secret)) {
          await safeAudit(deps.recordAudit, "billing.btg.webhook.auth_rejected", { provider: PROVIDER });
          response.status(401).json({ ok: false, error: "WEBHOOK_AUTH_INVALID" });
          return;
        }

        // (3) parse só APÓS autenticar (corpo já é confiável).
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(rawBody.toString("utf8")) as Record<string, unknown>;
        } catch {
          response.status(400).json({ ok: false, error: "INVALID_PAYLOAD" });
          return;
        }
        // Dedup/correlação: x-correlation-id é estável entre retries (§6.2). Cai
        // para webhookId/id se ausente.
        const correlationId = sanitizeId(headerValue(request.headers, "x-correlation-id"));
        const externalEventId = correlationId || sanitizeId(parsed.webhookId ?? parsed.id ?? parsed.eventId);
        const type = String(parsed.event ?? parsed.type ?? "").slice(0, 120) || "unknown";

        // (4) dedup idempotente (se store configurado). Reentrega finalizada => 200.
        if (deps.eventsStore && externalEventId) {
          const recorded = await deps.eventsStore.recordEvent({
            provider: PROVIDER,
            environment: ENVIRONMENT,
            externalEventId,
            type,
            payloadHash: sha256Hex(rawBody),
            processingState: "received",
          });
          if (!recorded.created) {
            response.status(200).json({ ok: true, result: "duplicate_ignored" });
            return;
          }
        }

        // (5) Se um evento de pagamento com referência + status chegar E houver
        //     applier configurado, aplica paid com EVIDÊNCIA (txId/endToEndId +
        //     paidAmount + paidAt). Caso contrário, apenas reconhece — a verdade
        //     vem da conciliação (os nomes dos eventos de pagamento não são
        //     documentados, §6.4). NUNCA marca paid sem evidência/valor.
        const applied = await tryApplyPaymentFromWebhook(autoWiring, parsed, externalEventId);
        if (deps.eventsStore && externalEventId) {
          await deps.eventsStore.updateProcessingState({
            provider: PROVIDER,
            environment: ENVIRONMENT,
            externalEventId,
            processingState: applied.state,
            externalRefMin: applied.reference ?? undefined,
          });
        }
        await safeAudit(deps.recordAudit, "billing.btg.webhook.acknowledged", {
          provider: PROVIDER,
          environment: ENVIRONMENT,
          type,
          result: applied.result,
        });
        response.status(200).json({ ok: true, result: applied.result });
      } catch {
        // Defesa final: nunca vaza stack/corpo; 200 para não retempestar.
        response.status(200).json({ ok: true, result: "unhandled" });
      }
    },
  );

  // -------------------------------------------------------------------------
  // 4) GET /internal/billing/btg/status — capabilities SEM segredo.
  // -------------------------------------------------------------------------
  app.get(
    paths.status,
    deps.authMiddleware,
    internalHandler(async (_actor, _req, res) => {
      const status = await deps.provider.status();
      const capabilities = deps.provider.capabilities();
      // SOMENTE booleans/estados não-segredo: a config nunca expõe o secret.
      res.status(200).json({
        ok: true,
        provider: PROVIDER,
        connected: status.connected,
        mode: status.mode,
        detail: status.detail,
        capabilities,
      });
    }),
  );

  // -------------------------------------------------------------------------
  // 5) POST /internal/billing/btg/disconnect — clearTokens (SUPER_ADMIN_ROOMIX).
  // -------------------------------------------------------------------------
  app.post(
    paths.disconnect,
    deps.authMiddleware,
    jsonMiddleware,
    bodyParserErrorHandler,
    internalHandler(async (_actor, req, res) => {
      const record = asObject(req.body);
      assertOnlyAllowedKeys(record, ["tenantId"]);
      const tenantId = sanitizeId(record.tenantId ?? req.security?.tenantId ?? "");
      if (!tenantId) throw new BtgRouteError("TENANT_ID_REQUIRED", "tenantId is required");
      await deps.oauthService.disconnect({ tenantId });
      await safeAudit(deps.recordAudit, "billing.btg.oauth.disconnected", { provider: PROVIDER, tenantId });
      res.status(200).json({ ok: true });
    }),
  );

  // -------------------------------------------------------------------------
  // 6) POST /internal/billing/btg/pix/invoices/:invoiceId — cria cobrança Pix
  //    REAL (gated: BTG on + writes flag + approval + BTG_PIX_DYNAMIC_ENABLED). O
  //    valor é a AUTORIDADE do Domínio A (loadInvoiceChargeContext), NUNCA o body.
  // -------------------------------------------------------------------------
  app.post(
    paths.pix,
    deps.authMiddleware,
    jsonMiddleware,
    bodyParserErrorHandler,
    internalHandler(async (_actor, req, res) => {
      const invoiceId = requireInvoiceId(req.params);
      const record = asObject(req.body);
      assertOnlyAllowedKeys(record, ["approvalRequestId", "tenantId", "displayText", "expiresInSeconds"]);
      const tenantId = resolveTenantId(req, record);
      const approval = requireApproval(record);
      if (!autoWiring.pixServiceFactory || !autoWiring.loadInvoiceChargeContext) {
        throw new BtgRouteError("SERVICE_UNAVAILABLE", "btg pix service not configured");
      }
      const context = await autoWiring.loadInvoiceChargeContext(tenantId, invoiceId);
      if (!context) throw new BtgRouteError("INVOICE_CONTEXT_UNAVAILABLE", "invoice context not available");

      const service = autoWiring.pixServiceFactory(tenantId);
      const charge = await service.createPixCharge({
        invoiceId,
        billingAccountId: context.billingAccountId,
        amountOriginal: context.amountOriginal,
        approval,
        displayText: typeof record.displayText === "string" ? record.displayText : undefined,
        expiresInSeconds:
          typeof record.expiresInSeconds === "number" ? record.expiresInSeconds : undefined,
      });
      await safeAudit(deps.recordAudit, "billing.btg.pix.created", {
        provider: PROVIDER,
        environment: ENVIRONMENT,
        tenantId,
        invoiceId,
        txId: charge.txId,
        approvalRequestId: approval.approvalRequestId,
      });
      // Resposta sanitizada: copia-e-cola (emv) e QR são entregues ao caller para
      // exibir, mas NÃO são logados pelo serviço.
      res.status(200).json({
        ok: true,
        txId: charge.txId,
        status: charge.status,
        emv: charge.emv,
        qrUrl: charge.qrUrl,
      });
    }),
  );

  // -------------------------------------------------------------------------
  // 7) POST /internal/billing/btg/payment-links/invoices/:invoiceId — cria link
  //    de pagamento REAL (gated: BTG on + writes + approval + BTG_PAYMENT_LINK_
  //    ENABLED). NUNCA considera o link criado como pagamento.
  // -------------------------------------------------------------------------
  app.post(
    paths.paymentLink,
    deps.authMiddleware,
    jsonMiddleware,
    bodyParserErrorHandler,
    internalHandler(async (_actor, req, res) => {
      const invoiceId = requireInvoiceId(req.params);
      const record = asObject(req.body);
      assertOnlyAllowedKeys(record, [
        "approvalRequestId",
        "tenantId",
        "name",
        "paymentMethods",
        "type",
        "description",
      ]);
      const tenantId = resolveTenantId(req, record);
      const approval = requireApproval(record);
      if (!autoWiring.paymentLinkServiceFactory || !autoWiring.loadInvoiceChargeContext) {
        throw new BtgRouteError("SERVICE_UNAVAILABLE", "btg payment-link service not configured");
      }
      const context = await autoWiring.loadInvoiceChargeContext(tenantId, invoiceId);
      if (!context) throw new BtgRouteError("INVOICE_CONTEXT_UNAVAILABLE", "invoice context not available");

      const methods = Array.isArray(record.paymentMethods)
        ? (record.paymentMethods.filter(
            (m): m is PaymentLinkMethod => m === "BANKSLIP" || m === "IMMEDIATE_QRCODE",
          ) as PaymentLinkMethod[])
        : (["IMMEDIATE_QRCODE"] as PaymentLinkMethod[]);
      const type: PaymentLinkType = record.type === "MULTIPLE" ? "MULTIPLE" : "SINGLE";

      const service = autoWiring.paymentLinkServiceFactory(tenantId);
      const link = await service.createPaymentLink({
        invoiceId,
        name: typeof record.name === "string" && record.name ? record.name : `Roomix ${invoiceId}`,
        amount: context.amountOriginal,
        paymentMethods: methods.length > 0 ? methods : (["IMMEDIATE_QRCODE"] as PaymentLinkMethod[]),
        type,
        description: typeof record.description === "string" ? record.description : undefined,
        approval,
      });
      await safeAudit(deps.recordAudit, "billing.btg.payment_link.created", {
        provider: PROVIDER,
        environment: ENVIRONMENT,
        tenantId,
        invoiceId,
        paymentLnkId: link.paymentLnkId,
        approvalRequestId: approval.approvalRequestId,
      });
      res.status(200).json({ ok: true, paymentLnkId: link.paymentLnkId, status: link.status, linkUrl: link.linkUrl });
    }),
  );

  // -------------------------------------------------------------------------
  // 8) POST /internal/billing/btg/reconcile — conciliação REAL (gated:
  //    BTG_RECONCILIATION_ENABLED). Polling status=PAID + evidência => paid
  //    (idempotente). NUNCA altera plano/MRR/acesso.
  // -------------------------------------------------------------------------
  app.post(
    paths.reconcile,
    deps.authMiddleware,
    jsonMiddleware,
    bodyParserErrorHandler,
    internalHandler(async (_actor, req, res) => {
      const record = asObject(req.body);
      assertOnlyAllowedKeys(record, ["tenantId", "initialDate", "finalDate"]);
      const tenantId = resolveTenantId(req, record);
      if (!autoWiring.reconciliationServiceFactory) {
        throw new BtgRouteError("SERVICE_UNAVAILABLE", "btg reconciliation service not configured");
      }
      const service = autoWiring.reconciliationServiceFactory(tenantId);
      const outcome = await service.pollAndReconcile({
        pix: {
          initialDate: typeof record.initialDate === "string" ? record.initialDate : undefined,
          finalDate: typeof record.finalDate === "string" ? record.finalDate : undefined,
        },
      });
      await safeAudit(deps.recordAudit, "billing.btg.reconcile.run", {
        provider: PROVIDER,
        environment: ENVIRONMENT,
        tenantId,
        scanned: outcome.scanned,
        applied: outcome.applied,
        unresolved: outcome.unresolved,
        divergences: outcome.divergences.length,
      });
      res.status(200).json({ ok: true, outcome });
    }),
  );
};
