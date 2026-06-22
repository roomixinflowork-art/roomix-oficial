// Stripe Sandbox Subscription Sync (Fase B.1) — Domínio A (assinatura Roomix).
//
// Núcleo PURO de classificação de eventos Stripe. Sem I/O, sem rede, sem SDK,
// sem banco. Recebe um envelope já parseado e sanitizado (NUNCA o corpo bruto) e
// decide, de forma determinística, o que o processador pode fazer.
//
// Garantias inegociáveis (spec 002 §Regras / plan B1.4 / constituição Art. III):
//   • Lista FECHADA de eventos suportados. Fora da lista => 'ignored' (sem 5xx).
//   • `invoice.paid` SÓ produz evidência ('payment_event') quando há vínculo
//     local inequívoco + valor compatível. Sem vínculo => 'unresolved'.
//   • `invoice.payment_failed` e `payment_intent.succeeded` NUNCA produzem paid.
//   • `checkout.session.completed` NUNCA marca invoice paid — checkout concluído
//     ≠ pago. Só correlaciona a sessão de checkout ao customer/subscription
//     externos (estado externo read-only); a baixa continua exclusiva do
//     `invoice.paid` com vínculo + valor + evidência válida (Production Delivery 006).
//   • A evidência produzida é validada por `assertPaidEvidence` (Fase A) e a
//     transição final passa por `transitionToPaid` (Fase A) — NUNCA marcamos
//     paid sem evidência.
//   • NUNCA toca o Domínio B (pagamentos dos hotéis).
//
// Este módulo NÃO marca nada como pago por si só: ele apenas CLASSIFICA e, no
// caso de invoice.paid resolvível, devolve uma intenção de transição que o
// processador aplica via invoiceState (que revalida tudo).

import {
  assertPaidEvidence,
  type InvoiceStatus,
  type PaymentEvidence,
} from "../invoiceState.ts";

// ---------------------------------------------------------------------------
// Envelope sanitizado de evento (entrada da classificação)
// ---------------------------------------------------------------------------

/**
 * Subconjunto MÍNIMO e SANITIZADO de um objeto Stripe `invoice`/`subscription`
 * que a classificação precisa. NUNCA inclui PII (email, nome, endereço, cartão),
 * tokens nem metadata bruto. Campos monetários em centavos (inteiro), como o
 * Stripe entrega. Tudo opcional: a classificação trata ausência com segurança.
 */
export interface SanitizedStripeObject {
  /** id do objeto externo (ex.: in_..., sub_..., cus_...). */
  readonly id?: string;
  /** status textual do objeto no provedor (ex.: 'paid', 'open', 'active'). */
  readonly status?: string;
  /** subscription externo correlato, quando o objeto é uma invoice. */
  readonly subscription?: string | null;
  /** customer externo correlato. */
  readonly customer?: string | null;
  /** valor devido (centavos). */
  readonly amount_due?: number | null;
  /** valor pago (centavos) — usado na checagem de compatibilidade do paid. */
  readonly amount_paid?: number | null;
  /** total (centavos), fallback de amount_due/paid. */
  readonly total?: number | null;
  /** moeda ISO minúscula (ex.: 'brl'). */
  readonly currency?: string | null;
  /**
   * modo da Checkout Session (ex.: 'subscription', 'payment', 'setup'). Só é
   * lido para `checkout.session.completed`; usado apenas para correlação
   * read-only (NUNCA decide pagamento). Production Delivery (006).
   */
  readonly mode?: string | null;
}

/**
 * Envelope sanitizado do evento. É o ÚNICO formato que a classificação aceita.
 * O corpo bruto do webhook já foi descartado antes de chegar aqui (ADR-002).
 */
export interface SanitizedStripeEvent {
  /** id do evento no provedor (evt_...). Usado para dedup/idempotência. */
  readonly id: string;
  /** tipo do evento (ex.: 'invoice.paid'). */
  readonly type: string;
  /** sandbox-only: livemode true é rejeitado ANTES de classificar (no webhook). */
  readonly livemode: boolean;
  /** segundos unix de criação no provedor (opcional). */
  readonly created?: number;
  /** objeto principal já sanitizado (data.object), quando aplicável. */
  readonly object: SanitizedStripeObject | null;
}

// ---------------------------------------------------------------------------
// Conjunto FECHADO de eventos suportados
// ---------------------------------------------------------------------------

/** Eventos de assinatura suportados (apenas correlação de estado externo). */
export type SupportedSubscriptionEventType =
  | "customer.subscription.created"
  | "customer.subscription.updated"
  | "customer.subscription.deleted";

/** Eventos de fatura suportados. */
export type SupportedInvoiceEventType =
  | "invoice.finalized"
  | "invoice.paid"
  | "invoice.payment_failed"
  | "invoice.payment_action_required"
  | "invoice.finalization_failed"
  | "invoice.voided"
  | "invoice.marked_uncollectible";

/**
 * Eventos de checkout suportados (Production Delivery 006). Apenas
 * correlação read-only da sessão de checkout ao customer/subscription externos.
 * NUNCA marca invoice paid — checkout concluído ≠ pago.
 */
export type SupportedCheckoutEventType = "checkout.session.completed";

export type SupportedStripeEventType =
  | SupportedSubscriptionEventType
  | SupportedInvoiceEventType
  | SupportedCheckoutEventType;

export const SUPPORTED_SUBSCRIPTION_EVENTS: ReadonlySet<SupportedSubscriptionEventType> = new Set([
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
]);

export const SUPPORTED_INVOICE_EVENTS: ReadonlySet<SupportedInvoiceEventType> = new Set([
  "invoice.finalized",
  "invoice.paid",
  "invoice.payment_failed",
  "invoice.payment_action_required",
  "invoice.finalization_failed",
  "invoice.voided",
  "invoice.marked_uncollectible",
]);

export const SUPPORTED_CHECKOUT_EVENTS: ReadonlySet<SupportedCheckoutEventType> = new Set([
  "checkout.session.completed",
]);

export const SUPPORTED_STRIPE_EVENTS: ReadonlySet<string> = new Set<string>([
  ...SUPPORTED_SUBSCRIPTION_EVENTS,
  ...SUPPORTED_INVOICE_EVENTS,
  ...SUPPORTED_CHECKOUT_EVENTS,
]);

export const isSupportedStripeEvent = (type: string): type is SupportedStripeEventType =>
  SUPPORTED_STRIPE_EVENTS.has(type);

// ---------------------------------------------------------------------------
// Estado externo mapeado (correlação read-only)
// ---------------------------------------------------------------------------

/** Dimensão do objeto externo a que o evento se refere. */
export type ExternalObjectDimension = "subscription" | "invoice" | "checkout";

/**
 * Estado externo NORMALIZADO derivado do evento. É só correlação read-only:
 * NUNCA decide, sozinho, transição interna (regra spec §3). O processador usa
 * isto para registrar o estado externo e, no caso de invoice.paid resolvível,
 * a `paidDecision` para aplicar a transição via invoiceState.
 */
export interface MappedExternalState {
  readonly dimension: ExternalObjectDimension;
  /** id do objeto externo (sub_..., in_... ou cs_... p/ checkout). */
  readonly externalObjectId: string | null;
  /** subscription externo correlato (quando dimension='invoice' ou 'checkout'). */
  readonly externalSubscriptionId: string | null;
  /**
   * customer externo correlato (cus_...). Preenchido para 'checkout' (e quando
   * disponível em invoice) — usado SÓ para correlação read-only. Production
   * Delivery (006). Opcional para preservar 100% a Fase B.1.
   */
  readonly externalCustomerId?: string | null;
  /** status textual normalizado do objeto no provedor. */
  readonly externalStatus: string | null;
  /** valor de liquidação em centavos (quando aplicável a invoice). */
  readonly amountCents: number | null;
  readonly currency: string | null;
}

// ---------------------------------------------------------------------------
// Decisão de classificação
// ---------------------------------------------------------------------------

export type ClassificationKind = "process" | "ignored" | "unresolved";

/** Motivo estável (sem PII) da decisão — auditável e testável. */
export type ClassificationReason =
  | "EVENT_NOT_SUPPORTED"
  | "EVENT_OBJECT_MISSING"
  | "SUBSCRIPTION_STATE_MAPPED"
  | "INVOICE_STATE_MAPPED"
  | "INVOICE_PAID_RESOLVABLE"
  | "INVOICE_PAID_NO_LOCAL_LINK"
  | "INVOICE_PAID_AMOUNT_MISMATCH"
  | "INVOICE_PAID_INVALID_AMOUNT"
  | "PAYMENT_FAILED_NEVER_PAID"
  | "CHECKOUT_SESSION_CORRELATED"
  | "EXTERNAL_ID_MISSING";

/**
 * Intenção de transição para "paid". Produzida SOMENTE para invoice.paid quando
 * há vínculo local inequívoco e valor compatível. A evidência aqui é do tipo
 * 'payment_event' (único tipo válido para webhook). O processador DEVE aplicar
 * via `transitionToPaid(fromStatus, evidence)` (Fase A), que revalida tudo.
 */
export interface PaidTransitionIntent {
  readonly evidence: PaymentEvidence;
  /** id interno (Domínio A) da BillingInvoice a marcar como paga. */
  readonly internalInvoiceId: string;
  /** valor externo liquidado (centavos) — para registro/auditoria. */
  readonly amountCents: number;
  readonly currency: string | null;
}

export type ClassificationDecision =
  | {
      readonly kind: "ignored";
      readonly reason: ClassificationReason;
    }
  | {
      readonly kind: "unresolved";
      readonly reason: ClassificationReason;
      readonly mapped: MappedExternalState | null;
    }
  | {
      readonly kind: "process";
      readonly reason: ClassificationReason;
      readonly mapped: MappedExternalState;
      /** Presente SOMENTE para invoice.paid resolvível. */
      readonly paidIntent: PaidTransitionIntent | null;
    };

// ---------------------------------------------------------------------------
// Resolução de vínculo local (injetável; sem I/O neste módulo)
// ---------------------------------------------------------------------------

/**
 * Vínculo local resolvido para uma invoice externa. O caller (processador)
 * consulta billing_external_refs e devolve este formato. `expectedAmountCents`
 * é o valor da fatura interna (em centavos) para a checagem de compatibilidade.
 */
export interface ResolvedLocalInvoice {
  readonly internalInvoiceId: string;
  /** status atual da fatura interna — usado para validar transição. */
  readonly internalStatus: InvoiceStatus;
  /** valor esperado em centavos (Domínio A). null = não comparável. */
  readonly expectedAmountCents: number | null;
}

/**
 * Resolver injetável: dado o id externo da invoice (in_...), devolve o vínculo
 * local OU null se não houver. PURO no contrato (o processador o implementa
 * sobre o repositório). Retorna Promise para permitir lookup assíncrono.
 */
export type LocalInvoiceResolver = (
  externalInvoiceId: string,
) => Promise<ResolvedLocalInvoice | null>;

// ---------------------------------------------------------------------------
// Helpers puros
// ---------------------------------------------------------------------------

const cleanShort = (value: unknown, max = 120): string | null => {
  const text = String(value ?? "")
    .replace(/[ -]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
  return text.length > 0 ? text : null;
};

const toIntCents = (value: number | null | undefined): number | null => {
  if (value === null || value === undefined) return null;
  if (!Number.isFinite(value)) return null;
  return Math.round(value);
};

/** Settlement timestamp em ISO a partir do `created` do evento (ou agora). */
const settledAtFromEvent = (evt: SanitizedStripeEvent): string => {
  if (typeof evt.created === "number" && Number.isFinite(evt.created) && evt.created > 0) {
    return new Date(evt.created * 1000).toISOString();
  }
  return new Date().toISOString();
};

/** Tolerância de centavos para considerar valores "compatíveis" (0 = exato). */
const AMOUNT_TOLERANCE_CENTS = 0;

const amountsCompatible = (external: number, expected: number | null): boolean => {
  if (expected === null) return false; // sem valor interno comparável => não compatível
  return Math.abs(external - expected) <= AMOUNT_TOLERANCE_CENTS;
};

// ---------------------------------------------------------------------------
// mapToExternalState — correlação read-only (puro)
// ---------------------------------------------------------------------------

/**
 * Normaliza o estado externo do objeto do evento. NÃO decide transição interna;
 * é apenas a leitura sanitizada do provedor. Devolve null se o evento não for
 * suportado ou não tiver objeto utilizável.
 */
export const mapToExternalState = (evt: SanitizedStripeEvent): MappedExternalState | null => {
  if (!isSupportedStripeEvent(evt.type)) return null;
  const object = evt.object;
  if (!object) return null;

  if (SUPPORTED_SUBSCRIPTION_EVENTS.has(evt.type as SupportedSubscriptionEventType)) {
    return {
      dimension: "subscription",
      externalObjectId: cleanShort(object.id),
      externalSubscriptionId: cleanShort(object.id),
      externalCustomerId: cleanShort(object.customer ?? null),
      externalStatus: cleanShort(object.status),
      amountCents: null,
      currency: cleanShort(object.currency, 12),
    };
  }

  // checkout.session.completed (006): correlação read-only da sessão (cs_...) ao
  // customer/subscription externos. NUNCA produz valor de pagamento — o status
  // do objeto (mode) é só informativo; a baixa fica exclusiva do invoice.paid.
  if (SUPPORTED_CHECKOUT_EVENTS.has(evt.type as SupportedCheckoutEventType)) {
    return {
      dimension: "checkout",
      externalObjectId: cleanShort(object.id),
      externalSubscriptionId: cleanShort(object.subscription ?? null),
      externalCustomerId: cleanShort(object.customer ?? null),
      // status reflete o modo da sessão (subscription/payment), só p/ correlação.
      externalStatus: cleanShort(object.mode ?? object.status),
      amountCents: null,
      currency: cleanShort(object.currency, 12),
    };
  }

  // invoice.*
  const amountCents =
    toIntCents(object.amount_paid) ?? toIntCents(object.amount_due) ?? toIntCents(object.total);
  return {
    dimension: "invoice",
    externalObjectId: cleanShort(object.id),
    externalSubscriptionId: cleanShort(object.subscription ?? null),
    externalCustomerId: cleanShort(object.customer ?? null),
    externalStatus: cleanShort(object.status),
    amountCents,
    currency: cleanShort(object.currency, 12),
  };
};

// ---------------------------------------------------------------------------
// classifyEvent — decisão determinística (async por causa do resolver)
// ---------------------------------------------------------------------------

/**
 * Classifica um evento sanitizado numa decisão { kind, ... }.
 *
 * Regras:
 *   • Evento fora da lista suportada  => { ignored, EVENT_NOT_SUPPORTED }.
 *   • Sem objeto utilizável           => { ignored, EVENT_OBJECT_MISSING }.
 *   • subscription.*                  => { process, SUBSCRIPTION_STATE_MAPPED } (só correlação).
 *   • checkout.session.completed      => { process, CHECKOUT_SESSION_CORRELATED } (só correlação;
 *     checkout concluído ≠ pago — NUNCA paidIntent).
 *   • invoice.payment_failed / _action_required / finalization_failed         => process,
 *     mas NUNCA paid (PAYMENT_FAILED_NEVER_PAID para payment_failed).
 *   • invoice.finalized / voided / marked_uncollectible => process (só correlação).
 *   • invoice.paid:
 *       - sem id externo               => { unresolved, EXTERNAL_ID_MISSING }.
 *       - sem vínculo local            => { unresolved, INVOICE_PAID_NO_LOCAL_LINK }.
 *       - valor incompatível/ausente   => { unresolved, INVOICE_PAID_AMOUNT_MISMATCH/INVALID }.
 *       - vínculo + valor compatível   => { process, INVOICE_PAID_RESOLVABLE, paidIntent }.
 *
 * O resolver é injetado para manter este módulo sem I/O. Para invoice.paid a
 * evidência é construída e validada por `assertPaidEvidence` (Fase A); se a
 * evidência for inválida por qualquer motivo, retorna unresolved (defensivo) em
 * vez de produzir paid.
 */
export const classifyEvent = async (
  evt: SanitizedStripeEvent,
  resolveLocalInvoice: LocalInvoiceResolver,
): Promise<ClassificationDecision> => {
  if (!isSupportedStripeEvent(evt.type)) {
    return { kind: "ignored", reason: "EVENT_NOT_SUPPORTED" };
  }

  const mapped = mapToExternalState(evt);
  if (!mapped) {
    return { kind: "ignored", reason: "EVENT_OBJECT_MISSING" };
  }

  // Eventos de assinatura: apenas correlação de estado externo.
  if (mapped.dimension === "subscription") {
    return { kind: "process", reason: "SUBSCRIPTION_STATE_MAPPED", mapped, paidIntent: null };
  }

  // checkout.session.completed (006): correlação read-only da sessão ao
  // customer/subscription externos. Checkout concluído ≠ pago: NUNCA produz
  // paidIntent. A baixa (paid) continua exclusiva do invoice.paid resolvível.
  if (mapped.dimension === "checkout") {
    return { kind: "process", reason: "CHECKOUT_SESSION_CORRELATED", mapped, paidIntent: null };
  }

  // A partir daqui é invoice.*
  const invoiceType = evt.type as SupportedInvoiceEventType;

  // invoice.paid é o ÚNICO que pode produzir evidência de pagamento.
  if (invoiceType === "invoice.paid") {
    if (!mapped.externalObjectId) {
      return { kind: "unresolved", reason: "EXTERNAL_ID_MISSING", mapped };
    }

    const local = await resolveLocalInvoice(mapped.externalObjectId);
    if (!local) {
      // Sem vínculo local inequívoco: NÃO cria fatura; fica unresolved.
      return { kind: "unresolved", reason: "INVOICE_PAID_NO_LOCAL_LINK", mapped };
    }

    const externalAmount = mapped.amountCents;
    if (externalAmount === null) {
      return { kind: "unresolved", reason: "INVOICE_PAID_INVALID_AMOUNT", mapped };
    }
    if (!amountsCompatible(externalAmount, local.expectedAmountCents)) {
      // Divergência de valor registrada como unresolved (não marca paid).
      return { kind: "unresolved", reason: "INVOICE_PAID_AMOUNT_MISMATCH", mapped };
    }

    const evidence: PaymentEvidence = {
      kind: "payment_event",
      reference: evt.id,
      settledAt: settledAtFromEvent(evt),
    };
    try {
      // Revalida a forma da evidência ANTES de prometer process (Fase A).
      assertPaidEvidence(evidence);
    } catch {
      return { kind: "unresolved", reason: "INVOICE_PAID_INVALID_AMOUNT", mapped };
    }

    return {
      kind: "process",
      reason: "INVOICE_PAID_RESOLVABLE",
      mapped,
      paidIntent: {
        evidence,
        internalInvoiceId: local.internalInvoiceId,
        amountCents: externalAmount,
        currency: mapped.currency,
      },
    };
  }

  // invoice.payment_failed: processa (correlação) mas NUNCA marca paid.
  if (invoiceType === "invoice.payment_failed") {
    return { kind: "process", reason: "PAYMENT_FAILED_NEVER_PAID", mapped, paidIntent: null };
  }

  // Demais eventos de invoice suportados: só correlação de estado externo.
  // (finalized, payment_action_required, finalization_failed, voided,
  //  marked_uncollectible) — nenhum produz paid.
  return { kind: "process", reason: "INVOICE_STATE_MAPPED", mapped, paidIntent: null };
};
