// Stripe Sandbox Subscription Sync (Fase B.1 / B.1.1) — Domínio A (assinatura Roomix).
//
// Handler ISOLADO do webhook Stripe + registrador de rota. Módulo independente:
// NÃO edita server.ts (protegido). O wiring é DOCUMENTADO aqui e o registrador
// é exportado para o servidor montar quando desejar. O wiring de PRODUÇÃO em
// server.ts permanece PENDENTE (server.ts é WIP protegido nesta etapa); a ordem
// de middleware é provada por scripts/stripe-webhook-integration-smoke.ts.
//
// ===========================================================================
// WIRING OBRIGATÓRIO (corpo BRUTO antes do JSON middleware)
// ===========================================================================
// O `server.ts` aplica `express.json()` GLOBALMENTE (app.use). Esse middleware
// consome o stream do corpo e o re-serializa — o que QUEBRA a verificação de
// assinatura do Stripe (que exige os bytes EXATOS recebidos). Por isso, a rota
// do webhook DEVE ser registrada com `express.raw({ type: 'application/json' })`
// ANTES de qualquer `express.json()` global. Exemplo de wiring (a adicionar em
// server.ts, ACIMA da linha `app.use(express.json(...))`):
//
//     import { registerStripeWebhook } from "./server/billing/stripe/stripeWebhook.ts";
//     // ... logo após app.use(csrfProtection(...)) e ANTES de app.use(express.json(...)):
//     registerStripeWebhook(app, {
//       eventsStore: createConfiguredBillingExternalEventsStore(),
//       refsStore: createConfiguredBillingExternalRefsStore(),
//       resolveLocalInvoice,      // consulta refs + valor interno (Domínio A)
//       applyInvoicePaid,         // aplica transitionToPaid + persiste (Domínio A)
//       recordAudit,              // auditoria sanitizada
//     });
//
// `express.raw` entrega `req.body` como Buffer; usamos esse Buffer para validar
// a assinatura e descartamos imediatamente após o parse. O corpo bruto NUNCA é
// persistido nem logado (ADR-002 / CA-B2). Como a rota tem seu próprio parser
// raw, o `express.json()` global não a afeta.
// ===========================================================================
//
// Fluxo (plan B1.4 / B1.1):
//   1. lê corpo BRUTO (Buffer) + header Stripe-Signature
//   2. constructEvent (SDK oficial) verifica assinatura E parseia num passo ->
//      assinatura inválida/JSON inválido => 400 (sem persistir)
//   3. rejeita livemode === true (CA-B1) => 400
//   4. rejeita se config não-sandbox => 400
//   5. monta ENVELOPE SANITIZADO (payload_hash sha256; sem corpo/headers/PII)
//   6. dedup via billing_external_events (duplicado => 200 sem reefeito)
//   7. classifyEvent -> aplica transição permitida (só invoice.paid via
//      invoiceState) -> grava processing_state (processed/ignored/unresolved/
//      failed) + audit sanitizado
//   8. responde rápido (sem chamada externa longa). Desconhecido => 200 ignored.
//
// Verificação de assinatura (B1.1): trocamos o HMAC manual (stripeSignature.ts)
// pelo `stripe.webhooks.constructEvent(rawBody, signature, secret)` do SDK
// OFICIAL, que verifica a assinatura E parseia o JSON num único passo (e lança em
// assinatura inválida). É injetável via `constructEvent` em StripeWebhookDeps
// para testabilidade offline; o default usa o SDK via getStripeClient (lazy).
//
// NUNCA: persistir/logar corpo bruto ou headers completos; tocar Domínio B;
// liberar/revogar acesso; marcar paid sem evidência (invoiceState revalida).

import crypto from "node:crypto";
import Stripe from "stripe";
import { createSdkConstructEvent } from "./stripeClient.ts";
import { loadStripeConfig, isStripeSandboxReady, type StripeConfig } from "./stripeConfig.ts";
import {
  classifyEvent,
  type ClassificationDecision,
  type LocalInvoiceResolver,
  type SanitizedStripeEvent,
  type SanitizedStripeObject,
} from "./stripeEvents.ts";
import type { InvoiceStatus, PaymentEvidence } from "../invoiceState.ts";
import type {
  BillingExternalEventsStore,
  BillingEventProcessingState,
} from "../../db/billingExternalEventsRepository.ts";
import type { BillingExternalRefsStore } from "../../db/billingExternalRefsRepository.ts";

const PROVIDER = "stripe" as const;
const ENVIRONMENT = "sandbox" as const;

// ---------------------------------------------------------------------------
// Tipos de fronteira mínimos (evitam acoplar a express nas assinaturas)
// ---------------------------------------------------------------------------

/** Forma mínima da requisição que o handler consome (raw body + header). */
export interface StripeWebhookRequestLike {
  /** corpo BRUTO exato (Buffer via express.raw, ou string). */
  readonly body: Buffer | string | unknown;
  readonly headers: Record<string, unknown>;
}

export interface StripeWebhookHttpResult {
  readonly status: number;
  /** corpo de resposta JSON-serializável e SEM PII. */
  readonly body: { ok: boolean; result: string; code?: string };
}

/** Auditoria sanitizada injetável (sem PII, sem corpo bruto, sem segredo). */
export type StripeWebhookAuditFn = (
  action: string,
  metadata: Record<string, unknown>,
) => Promise<void> | void;

/**
 * Verifica a assinatura E parseia o evento num único passo (contrato do SDK
 * oficial `stripe.webhooks.constructEvent`). Recebe o corpo BRUTO exato, o valor
 * do header `Stripe-Signature` e o webhook secret. DEVE lançar quando a
 * assinatura é inválida (o handler traduz em 400). Injetável p/ teste offline; o
 * default (em registerStripeWebhook) usa o SDK via createSdkConstructEvent.
 * NUNCA loga corpo/assinatura/segredo.
 */
export type StripeConstructEventFn = (
  rawBody: Buffer | string,
  signature: string,
  secret: string,
) => Stripe.Event;

/**
 * Aplica a marcação de fatura como paga no Domínio A. O caller (Fase A repo)
 * implementa de forma idempotente: relê o status atual, valida a transição e
 * persiste paidAt. NÃO deve marcar paid se já estiver paga (idempotente).
 * Retorna o resultado para auditoria.
 */
export type ApplyInvoicePaidFn = (input: {
  readonly internalInvoiceId: string;
  readonly evidence: PaymentEvidence;
  readonly amountCents: number;
  readonly currency: string | null;
  readonly externalEventId: string;
}) => Promise<{ applied: boolean; status: InvoiceStatus }>;

export interface StripeWebhookDeps {
  readonly eventsStore: BillingExternalEventsStore;
  readonly refsStore?: BillingExternalRefsStore;
  /** Resolve o vínculo local de uma invoice externa (in_...) -> Domínio A. */
  readonly resolveLocalInvoice: LocalInvoiceResolver;
  /** Aplica a transição paid no Domínio A (via invoiceState). Opcional p/ read-only. */
  readonly applyInvoicePaid?: ApplyInvoicePaidFn;
  readonly recordAudit?: StripeWebhookAuditFn;
  /** Config injetável (teste). Default: loadStripeConfig(). */
  readonly config?: StripeConfig;
  /**
   * Verificador+parser de evento (SDK oficial). Injetável p/ teste offline. Em
   * `registerStripeWebhook` o default é `createSdkConstructEvent(config)`, que
   * usa `stripe.webhooks.constructEvent`. Se ausente em `handleStripeWebhook`,
   * o handler cria o default a partir da config (lazy). NUNCA loga segredo.
   */
  readonly constructEvent?: StripeConstructEventFn;
  /**
   * "agora" em segundos (teste determinístico). Mantido por compat com a B.1; a
   * verificação de assinatura agora é do SDK e usa sua própria tolerância.
   */
  readonly nowSec?: number;
}

// ---------------------------------------------------------------------------
// Helpers de sanitização (nunca confiar no payload externo cru)
// ---------------------------------------------------------------------------

const toRawBuffer = (body: Buffer | string | unknown): Buffer | null => {
  if (Buffer.isBuffer(body)) return body;
  if (typeof body === "string") return Buffer.from(body, "utf8");
  return null;
};

const sha256Hex = (raw: Buffer): string => crypto.createHash("sha256").update(raw).digest("hex");

const headerValue = (headers: Record<string, unknown>, name: string): string | null => {
  const direct = headers[name] ?? headers[name.toLowerCase()];
  if (typeof direct === "string") return direct;
  if (Array.isArray(direct) && typeof direct[0] === "string") return direct[0];
  return null;
};

const cleanShort = (value: unknown, max = 120): string | null => {
  const text = String(value ?? "")
    .replace(/[ -]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
  return text.length > 0 ? text : null;
};

const sanitizeExternalId = (value: unknown): string | null => {
  const text = String(value ?? "").replace(/[^A-Za-z0-9_]/g, "").slice(0, 255);
  return text.length > 0 ? text : null;
};

const toNumberOrNull = (value: unknown): number | null => {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return value;
};

/**
 * Extrai SOMENTE os campos sanitizados necessários do objeto do evento. NUNCA
 * copia o objeto inteiro (evita arrastar PII/metadata/tokens). Tudo opcional.
 */
const sanitizeObject = (raw: unknown): SanitizedStripeObject | null => {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  return {
    id: sanitizeExternalId(o.id) ?? undefined,
    status: cleanShort(o.status, 40) ?? undefined,
    subscription: sanitizeExternalId(o.subscription),
    customer: sanitizeExternalId(o.customer),
    amount_due: toNumberOrNull(o.amount_due),
    amount_paid: toNumberOrNull(o.amount_paid),
    total: toNumberOrNull(o.total),
    currency: cleanShort(o.currency, 12) ?? undefined,
    // checkout.session.completed (006): modo da sessão (subscription/payment/...).
    // Só correlação read-only; NUNCA decide pagamento.
    mode: cleanShort(o.mode, 40) ?? undefined,
  };
};

/** Constrói o envelope sanitizado a partir do JSON já parseado. null se inválido. */
const sanitizeEvent = (parsed: unknown): SanitizedStripeEvent | null => {
  if (!parsed || typeof parsed !== "object") return null;
  const e = parsed as Record<string, unknown>;
  const id = sanitizeExternalId(e.id);
  const type = cleanShort(e.type, 120);
  if (!id || !type) return null;
  const dataObject =
    e.data && typeof e.data === "object"
      ? (e.data as Record<string, unknown>).object
      : null;
  return {
    id,
    type,
    livemode: e.livemode === true,
    created: typeof e.created === "number" && Number.isFinite(e.created) ? e.created : undefined,
    object: sanitizeObject(dataObject),
  };
};

/** Referência externa mínima para o envelope (in_... ou sub_...), sem PII. */
const externalRefMin = (evt: SanitizedStripeEvent): string | null =>
  evt.object?.id ?? evt.object?.subscription ?? null;

const result = (status: number, ok: boolean, label: string, code?: string): StripeWebhookHttpResult => ({
  status,
  body: code ? { ok, result: label, code } : { ok, result: label },
});

const safeAudit = async (
  audit: StripeWebhookAuditFn | undefined,
  action: string,
  metadata: Record<string, unknown>,
): Promise<void> => {
  if (!audit) return;
  try {
    await audit(action, metadata);
  } catch {
    // Auditoria NUNCA derruba o webhook nem vaza detalhe.
  }
};

// ---------------------------------------------------------------------------
// handleStripeWebhook — núcleo testável (sem express)
// ---------------------------------------------------------------------------

/**
 * Processa um webhook Stripe a partir do corpo BRUTO + headers. Retorna um
 * resultado HTTP {status, body} JSON-serializável e SEM PII. Responde rápido:
 * a única ação externa potencial é a leitura de vínculo local (DB), nunca uma
 * chamada à API Stripe.
 */
export const handleStripeWebhook = async (
  req: StripeWebhookRequestLike,
  deps: StripeWebhookDeps,
): Promise<StripeWebhookHttpResult> => {
  const config = deps.config ?? loadStripeConfig();

  // (5-pré) Config precisa estar em sandbox pronto para sequer validar.
  if (!isStripeSandboxReady(config)) {
    return result(400, false, "stripe_not_ready", "STRIPE_NOT_SANDBOX_READY");
  }

  // (1) corpo bruto
  const rawBody = toRawBuffer(req.body);
  if (!rawBody) {
    return result(400, false, "raw_body_required", "RAW_BODY_REQUIRED");
  }

  // (2) assinatura + parse num único passo, via SDK oficial (constructEvent).
  // Usa os bytes EXATOS recebidos; nunca persiste/loga o corpo nem a assinatura.
  // O SDK verifica a assinatura E parseia; lança em assinatura inválida (-> 400)
  // ou em JSON inválido. O parsed retornado é descartado após a sanitização.
  const signatureHeader = headerValue(req.headers, "Stripe-Signature");
  if (!signatureHeader || !signatureHeader.trim()) {
    await safeAudit(deps.recordAudit, "billing.stripe.webhook.signature_rejected", {
      provider: PROVIDER,
      environment: ENVIRONMENT,
      code: "SIGNATURE_HEADER_MISSING",
    });
    return result(400, false, "invalid_signature", "SIGNATURE_HEADER_MISSING");
  }
  const webhookSecret = config.getWebhookSecret();
  if (!webhookSecret) {
    // Inalcançável após isStripeSandboxReady, mas defensivo: sem secret não há
    // como o SDK verificar — falha segura, sem expor nada.
    return result(400, false, "stripe_not_ready", "STRIPE_WEBHOOK_SECRET_MISSING");
  }

  const constructEvent = deps.constructEvent ?? createSdkConstructEvent(config);
  let parsed: Stripe.Event;
  try {
    parsed = constructEvent(rawBody, signatureHeader, webhookSecret);
  } catch (error) {
    // Assinatura inválida (StripeSignatureVerificationError) ou JSON inválido =>
    // 400. NUNCA logamos o corpo, o header completo nem o segredo; só o código.
    const code =
      error instanceof Stripe.errors.StripeSignatureVerificationError
        ? "SIGNATURE_INVALID"
        : "INVALID_PAYLOAD";
    await safeAudit(deps.recordAudit, "billing.stripe.webhook.signature_rejected", {
      provider: PROVIDER,
      environment: ENVIRONMENT,
      code,
    });
    return result(400, false, "invalid_signature", code);
  }

  // Sanitiza o evento já verificado (descarta o objeto cru do SDK em seguida).
  const evt = sanitizeEvent(parsed);
  if (!evt) {
    return result(400, false, "invalid_event", "INVALID_EVENT");
  }

  // (4) sandbox-only: livemode true é REJEITADO (CA-B1)
  if (evt.livemode === true) {
    await safeAudit(deps.recordAudit, "billing.stripe.webhook.livemode_rejected", {
      provider: PROVIDER,
      environment: ENVIRONMENT,
      externalEventId: evt.id,
      type: evt.type,
    });
    return result(400, false, "livemode_rejected", "LIVEMODE_REJECTED");
  }

  // (6) envelope sanitizado (payload_hash; sem corpo bruto)
  const payloadHash = sha256Hex(rawBody);

  // (7) dedup — registra o evento (idempotente por external_event_id)
  const recorded = await deps.eventsStore.recordEvent({
    provider: PROVIDER,
    environment: ENVIRONMENT,
    externalEventId: evt.id,
    type: evt.type,
    payloadHash,
    externalRefMin: externalRefMin(evt),
    processingState: "received",
  });

  if (!recorded.created) {
    const priorState = recorded.record.processingState;
    // Reentrega de evento já FINALIZADO (decisão terminal) -> 200 sem reefeito (CA-B3).
    if (priorState === "processed" || priorState === "ignored" || priorState === "unresolved") {
      return result(200, true, "duplicate_ignored", priorState);
    }
    // Reentrega de evento INCOMPLETO ('received'/'failed') -> reprocessa idempotentemente
    // (spec: falha transitória deve permitir reprocessamento seguro). Cai no classify+apply.
  }

  // (8) classifica + aplica transição permitida
  let decision: ClassificationDecision;
  try {
    decision = await classifyEvent(evt, deps.resolveLocalInvoice);
  } catch {
    await deps.eventsStore.updateProcessingState({
      provider: PROVIDER,
      environment: ENVIRONMENT,
      externalEventId: evt.id,
      processingState: "failed",
      sanitizedError: "CLASSIFY_FAILED",
    });
    await safeAudit(deps.recordAudit, "billing.stripe.webhook.classify_failed", {
      provider: PROVIDER,
      environment: ENVIRONMENT,
      externalEventId: evt.id,
      type: evt.type,
    });
    // Falha inesperada/transitória: 5xx para o Stripe reenviar; fica 'failed' e a
    // reentrega reprocessa (o dedup acima permite reprocessar estado incompleto).
    return result(500, false, "classify_failed", "CLASSIFY_FAILED");
  }

  if (decision.kind === "ignored") {
    await finalize(deps, evt, "ignored", decision.reason, null);
    return result(200, true, "ignored", decision.reason);
  }

  if (decision.kind === "unresolved") {
    await finalize(
      deps,
      evt,
      "unresolved",
      decision.reason,
      decision.mapped?.externalSubscriptionId ?? decision.mapped?.externalObjectId ?? null,
    );
    // Sem vínculo => unresolved (não cria entidade). 200 (sem 5xx).
    return result(200, true, "unresolved", decision.reason);
  }

  // decision.kind === "process"
  const refMin = decision.mapped.externalObjectId ?? decision.mapped.externalSubscriptionId;

  // invoice.paid resolvível: aplica via invoiceState (que revalida evidência).
  if (decision.paidIntent && deps.applyInvoicePaid) {
    try {
      // Defesa em profundidade: a transição final é decidida pelo Domínio A; aqui
      // só passamos a evidência. transitionToPaid é a autoridade (Fase A).
      const applyResult = await deps.applyInvoicePaid({
        internalInvoiceId: decision.paidIntent.internalInvoiceId,
        evidence: decision.paidIntent.evidence,
        amountCents: decision.paidIntent.amountCents,
        currency: decision.paidIntent.currency,
        externalEventId: evt.id,
      });
      await finalize(deps, evt, "processed", decision.reason, refMin);
      await safeAudit(deps.recordAudit, "billing.stripe.webhook.invoice_paid", {
        provider: PROVIDER,
        environment: ENVIRONMENT,
        externalEventId: evt.id,
        internalInvoiceId: decision.paidIntent.internalInvoiceId,
        applied: applyResult.applied,
        status: applyResult.status,
        amountCents: decision.paidIntent.amountCents,
      });
      return result(200, true, "processed", decision.reason);
    } catch (error) {
      // Permanente (transição/evidência inválida do invoiceState — Fase A) => 200
      // auditável, sem retentativa. Transitória (ex. persistência) => 5xx para o
      // Stripe reenviar e a reentrega reprocessar.
      const permanent =
        error instanceof Error &&
        (error.name === "InvalidInvoiceTransitionError" || error.name === "MissingPaymentEvidenceError");
      const code = error instanceof Error ? cleanShort(error.message, 80) ?? "APPLY_FAILED" : "APPLY_FAILED";
      await deps.eventsStore.updateProcessingState({
        provider: PROVIDER,
        environment: ENVIRONMENT,
        externalEventId: evt.id,
        processingState: "failed",
        externalRefMin: refMin,
        sanitizedError: code,
      });
      await safeAudit(deps.recordAudit, "billing.stripe.webhook.invoice_paid_failed", {
        provider: PROVIDER,
        environment: ENVIRONMENT,
        externalEventId: evt.id,
        code,
        permanent,
      });
      return permanent
        ? result(200, true, "apply_failed", code)
        : result(500, false, "apply_failed", code);
    }
  }

  if (decision.paidIntent && !deps.applyInvoicePaid) {
    // Resolvível mas sem applier configurado (read-only): registra processed sem
    // mutar o Domínio A. NUNCA marca paid sem o applier explícito.
    await finalize(deps, evt, "processed", "INVOICE_PAID_RESOLVABLE", refMin);
    return result(200, true, "processed", "read_only_no_applier");
  }

  // Correlação de estado externo (subscription.* / invoice.* não-paid).
  await finalize(deps, evt, "processed", decision.reason, refMin);
  return result(200, true, "processed", decision.reason);
};

/** Atualiza o estado de processamento + audit, de forma resiliente. */
const finalize = async (
  deps: StripeWebhookDeps,
  evt: SanitizedStripeEvent,
  state: BillingEventProcessingState,
  reason: string,
  refMin: string | null,
): Promise<void> => {
  await deps.eventsStore.updateProcessingState({
    provider: PROVIDER,
    environment: ENVIRONMENT,
    externalEventId: evt.id,
    processingState: state,
    externalRefMin: refMin,
  });
  await safeAudit(deps.recordAudit, `billing.stripe.webhook.${state}`, {
    provider: PROVIDER,
    environment: ENVIRONMENT,
    externalEventId: evt.id,
    type: evt.type,
    reason,
  });
};

// ---------------------------------------------------------------------------
// registerStripeWebhook — registrador de rota (express), wiring documentado
// ---------------------------------------------------------------------------

/** Mínimo do app express necessário para registrar a rota (sem importar tipos). */
export interface ExpressLikeApp {
  post(path: string, ...handlers: unknown[]): unknown;
}

/** Fábrica de express.raw injetável (para o caller passar `express.raw`). */
export type RawBodyMiddlewareFactory = () => unknown;

export interface RegisterStripeWebhookOptions extends StripeWebhookDeps {
  /** path da rota; default '/api/billing/stripe/webhook'. */
  readonly path?: string;
  /**
   * Middleware de corpo BRUTO. DEVE ser `express.raw({ type: 'application/json' })`
   * passado pelo caller. Registrar a rota com este parser garante o corpo cru
   * MESMO com `express.json()` global. Sem ele, a verificação de assinatura
   * falha (o JSON global re-serializa o corpo).
   */
  readonly rawBodyMiddleware: RawBodyMiddlewareFactory;
}

/**
 * Registra a rota do webhook Stripe no app express. NÃO edita server.ts; o
 * servidor chama este registrador (idealmente ANTES do express.json global).
 * O handler responde sempre JSON sanitizado e nunca lança para fora.
 */
export const registerStripeWebhook = (
  app: ExpressLikeApp,
  options: RegisterStripeWebhookOptions,
): void => {
  const path = options.path ?? "/api/billing/stripe/webhook";
  const rawMiddleware = options.rawBodyMiddleware();

  // Default de produção: verificação+parse pelo SDK OFICIAL (constructEvent),
  // LAZY — o cliente Stripe só é instanciado no primeiro evento, nunca aqui no
  // registro da rota. Um caller (ex. teste) pode injetar seu próprio
  // `constructEvent` (também via SDK + secret de teste) em `options`.
  const config = options.config ?? loadStripeConfig();
  const constructEvent: StripeConstructEventFn =
    options.constructEvent ?? createSdkConstructEvent(config);
  const deps: StripeWebhookDeps = { ...options, config, constructEvent };

  const handler = async (req: unknown, res: unknown): Promise<void> => {
    const request = req as StripeWebhookRequestLike;
    const response = res as {
      status: (code: number) => { json: (body: unknown) => void };
    };
    let out: StripeWebhookHttpResult;
    try {
      out = await handleStripeWebhook(request, deps);
    } catch {
      // Defesa final: nunca vaza stack/corpo; responde 200 para não retempestar.
      out = result(200, true, "unhandled");
    }
    response.status(out.status).json(out.body);
  };

  app.post(path, rawMiddleware, handler);
};
