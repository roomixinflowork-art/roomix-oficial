// Billing Monthly Invoice Scheduler (Incremento I4) — Domínio A (assinatura Roomix).
//
// Gera as faturas MENSAIS internas da ASSINATURA Roomix de forma IDEMPOTENTE.
// Puro de I/O concreto: toda persistência entra por dependências injetáveis
// (stores de subscriptions/invoices/períodos, clock, sink de outbox e de audit).
// Isso mantém o módulo testável offline (sem rede, sem banco real) e seguro para
// execução repetida e em MÚLTIPLAS instâncias.
//
// Garantias (spec §11 / CA-4):
//   • NUNCA cria fatura sem assinatura válida.
//   • NUNCA cria fatura para assinatura CANCELADA/SUSPENSA (só ATIVAS — active,
//     past_due, trial; demais são puladas).
//   • NUNCA duplica fatura para a mesma (subscription, competência): a barreira é
//     a tabela auxiliar billing_invoice_periods com UNIQUE(subscription_id,
//     period_key). Checa existência ANTES de criar e o INSERT do período é a trava
//     atômica final (retry de cron / corrida entre instâncias resultam em "skipped").
//   • Snapshot de VALOR + MOEDA no momento da emissão (regra de fatura estável).
//   • Seleciona o PROVIDER pelo método de cobrança (stripe/btg/manual) SEM chamar
//     provider externo aqui — apenas registra o método/intenção na fatura/outbox.
//   • Registra OUTBOX + AUDITORIA via sinks injetáveis (entrega real é de outro
//     incremento; aqui só enfileira a intenção de notificação).
//   • Retorna um resumo SANITIZADO { created, skipped, errors } seguro para log.
//
// NUNCA toca o Domínio B (pagamentos dos hotéis): não lê/escreve
// payment_gateway_connections / payment_records / payment_webhook_events, nem
// referencia Mercado Pago / Infinite Pay. Não marca nenhuma fatura como "paid"
// (isso exige evidência — ver invoiceState.ts).
//
// ── Como rodar via cron do deploy (contrato; o endpoint é o Incremento I6) ──────
// O scheduler é uma FUNÇÃO pura de orquestração. O deploy detectado (Vercel /
// Supabase / endpoint protegido por segredo) deve invocá-lo periodicamente:
//
//   • Vercel Cron: configurar em `vercel.json` um cron (ex.: "0 3 * * *") apontando
//     para uma rota interna protegida (ex.: POST /internal/billing/scheduler/run)
//     que valida um segredo de header e chama generateMonthlyInvoices(deps, {}).
//   • Supabase Scheduled Functions / pg_cron: agendar uma Edge Function que faz o
//     mesmo POST autenticado por segredo de serviço.
//   • Endpoint protegido genérico: qualquer agendador externo (cron do host) que
//     faça POST com cabeçalho de segredo (comparado por timingSafeEqual no backend).
//
// O endpoint NÃO é montado aqui (não tocar server.ts neste incremento). Contrato
// mínimo do chamador:
//   - Autenticar por SEGREDO (header), nunca por body; comparar com timingSafeEqual.
//   - Idempotência garantida pelo próprio scheduler (seguro chamar com sobreposição).
//   - O resumo retornado é seguro para log/observabilidade (sem segredo/PII).

import type { BillingProviderId } from "../providers/ports.ts";

/** Status de assinatura que CONTAM como ATIVAS para faturamento mensal. Em linha
 *  com a regra de MRR (active/past_due contam) + trial (cobrança prevista). */
const BILLABLE_SUBSCRIPTION_STATUSES: ReadonlySet<string> = new Set([
  "active",
  "past_due",
  "trial",
]);

/** Status terminais/bloqueantes — NUNCA geram fatura. */
const NON_BILLABLE_SUBSCRIPTION_STATUSES: ReadonlySet<string> = new Set([
  "cancelled",
  "canceled",
  "suspended",
  "incomplete_expired",
  "ended",
  "deleted",
]);

/** Forma mínima de uma assinatura ATIVA candidata a faturamento. Já normalizada
 *  pelo store (sem PII, sem segredo). */
export interface SchedulableSubscription {
  subscriptionId: string;
  tenantId: string | null;
  organizationId: string | null;
  propertyId: string | null;
  status: string;
  /** Valor MENSAL a faturar (já normalizado para mensal pelo store). */
  monthlyAmount: number;
  currency: string;
  planName: string;
  /** Método/intenção de cobrança: usado para selecionar o provider. */
  billingMethod?: string | null;
}

/** Intenção de criação de fatura mensal (snapshot estável). Sem status "paid". */
export interface MonthlyInvoiceDraft {
  subscriptionId: string;
  tenantId: string | null;
  organizationId: string | null;
  propertyId: string | null;
  periodKey: string;
  planName: string;
  amount: number;
  currency: string;
  /** ISO — início da competência (UTC). */
  periodStart: string;
  /** ISO — fim da competência (UTC, exclusivo). */
  periodEnd: string;
  /** ISO — vencimento calculado. */
  dueAt: string;
  /** ISO — emissão. */
  issuedAt: string;
  /** Provider selecionado pelo método (manual/stripe/btg). Não chama nada. */
  provider: BillingProviderId;
}

/** Resultado da reserva idempotente de uma fatura para o período. */
export interface PeriodReservation {
  /** id interno da fatura criada (ou existente). */
  invoiceId: string;
  /** true se a fatura foi CRIADA agora; false se já existia (idempotência). */
  created: boolean;
}

/** Evento de outbox enfileirado para notificação posterior (entrega não é aqui). */
export interface SchedulerOutboxEvent {
  kind: "billing.invoice.generated";
  subscriptionId: string;
  invoiceId: string;
  periodKey: string;
  provider: BillingProviderId;
  amount: number;
  currency: string;
  tenantId: string | null;
  organizationId: string | null;
  propertyId: string | null;
  occurredAt: string;
}

/** Evento de auditoria (sanitizado — sem segredo/PII). */
export interface SchedulerAuditEvent {
  action:
    | "billing.scheduler.invoice_created"
    | "billing.scheduler.invoice_skipped"
    | "billing.scheduler.invoice_error";
  subscriptionId: string;
  periodKey: string;
  provider?: BillingProviderId;
  invoiceId?: string;
  reason?: string;
  occurredAt: string;
}

/** Dependências injetáveis — nada concreto de banco/rede no módulo. */
export interface BillingInvoiceSchedulerDeps {
  /** Lista assinaturas candidatas (o store decide o universo; aqui filtramos por status). */
  listActiveSubscriptions(): Promise<SchedulableSubscription[]>;
  /**
   * Reserva IDEMPOTENTE da fatura do período. DEVE ser atômica: se já existe uma
   * linha (subscription_id, period_key), retorna { created: false } com o
   * invoiceId existente; senão cria a fatura + o vínculo de período e retorna
   * { created: true }. A implementação real usa o UNIQUE de billing_invoice_periods
   * (ON CONFLICT / catch de violação) como trava final contra corrida/retry.
   */
  reserveInvoiceForPeriod(draft: MonthlyInvoiceDraft): Promise<PeriodReservation>;
  /** Sink de outbox (enfileira intenção de notificação). Idempotente a cargo do sink. */
  enqueueOutbox(event: SchedulerOutboxEvent): Promise<void> | void;
  /** Sink de auditoria (fail-aware: erro no audit não derruba o lote, mas é contado). */
  recordAudit(event: SchedulerAuditEvent): Promise<void> | void;
}

export interface GenerateMonthlyInvoicesOptions {
  /** Relógio injetável (ms epoch). Default: Date.now(). */
  nowMs?: number;
  /** Dias até o vencimento a partir da emissão. Default: 10. */
  dueInDays?: number;
}

/** Resumo SANITIZADO do lote — seguro para log/observabilidade. */
export interface MonthlyInvoiceRunSummary {
  startedAt: string;
  finishedAt: string;
  scanned: number;
  created: number;
  skipped: number;
  errors: number;
  /** Detalhe por assinatura processada (sem PII/segredo). */
  results: Array<{
    subscriptionId: string;
    periodKey: string;
    status: "created" | "skipped" | "error";
    provider?: BillingProviderId;
    reason?: string;
  }>;
}

const PROVIDER_IDS: ReadonlySet<BillingProviderId> = new Set<BillingProviderId>([
  "manual",
  "stripe",
  "btg",
]);

const pad2 = (value: number): string => String(value).padStart(2, "0");

/** Competência canônica 'YYYY-MM' (UTC) a partir de um instante. Estável e
 *  determinística — base da idempotência por período. */
export const periodKeyForDate = (nowMs: number): string => {
  const date = new Date(nowMs);
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}`;
};

/** Início da competência (UTC, 1º dia 00:00:00). */
const periodStartIso = (nowMs: number): string => {
  const date = new Date(nowMs);
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1, 0, 0, 0, 0)).toISOString();
};

/** Fim da competência (UTC, exclusivo = início do mês seguinte). */
const periodEndIso = (nowMs: number): string => {
  const date = new Date(nowMs);
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1, 0, 0, 0, 0)).toISOString();
};

const addDaysIso = (fromMs: number, days: number): string =>
  new Date(fromMs + days * 86_400_000).toISOString();

/**
 * Seleciona o PROVIDER pelo método de cobrança da assinatura. NÃO chama nada
 * externo — só mapeia a intenção. Método desconhecido/ausente => 'manual'
 * (estado seguro: sem provedor externo, nada vira "paid" sozinho).
 */
export const selectProviderForMethod = (method?: string | null): BillingProviderId => {
  const normalized = String(method ?? "").trim().toLowerCase();
  if (normalized === "stripe" || normalized === "card" || normalized === "credit_card") return "stripe";
  if (normalized === "btg" || normalized === "pix" || normalized === "boleto") return "btg";
  if (PROVIDER_IDS.has(normalized as BillingProviderId)) return normalized as BillingProviderId;
  return "manual";
};

const round2 = (value: number): number => Math.round((value + Number.EPSILON) * 100) / 100;

const normalizeCurrency = (value: unknown): string => {
  const text = String(value ?? "").trim().toUpperCase();
  return /^[A-Z]{3}$/.test(text) ? text : "BRL";
};

/** Sanitiza uma mensagem de erro para o resumo/audit (sem stack, sem PII/segredo). */
const sanitizeError = (error: unknown): string => {
  const raw = error instanceof Error ? error.message : String(error);
  return raw
    .replace(/[ -]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200) || "UNKNOWN_ERROR";
};

/** É uma assinatura ATIVA (faturável) e não terminal? */
const isBillable = (subscription: SchedulableSubscription): boolean => {
  const status = String(subscription.status ?? "").trim().toLowerCase();
  if (NON_BILLABLE_SUBSCRIPTION_STATUSES.has(status)) return false;
  return BILLABLE_SUBSCRIPTION_STATUSES.has(status);
};

/**
 * Gera as faturas mensais idempotentes para todas as assinaturas ATIVAS.
 * Seguro para execução repetida e múltiplas instâncias: a barreira de
 * idempotência é o store (reserveInvoiceForPeriod) sobre o UNIQUE de período.
 */
export const generateMonthlyInvoices = async (
  deps: BillingInvoiceSchedulerDeps,
  options: GenerateMonthlyInvoicesOptions = {},
): Promise<MonthlyInvoiceRunSummary> => {
  const nowMs = Number.isFinite(options.nowMs) ? Number(options.nowMs) : Date.now();
  const dueInDays = Number.isFinite(options.dueInDays) && Number(options.dueInDays) >= 0
    ? Math.round(Number(options.dueInDays))
    : 10;
  const startedAt = new Date(nowMs).toISOString();
  const periodKey = periodKeyForDate(nowMs);
  const periodStart = periodStartIso(nowMs);
  const periodEnd = periodEndIso(nowMs);
  const issuedAt = new Date(nowMs).toISOString();
  const dueAt = addDaysIso(nowMs, dueInDays);

  const summary: MonthlyInvoiceRunSummary = {
    startedAt,
    finishedAt: startedAt,
    scanned: 0,
    created: 0,
    skipped: 0,
    errors: 0,
    results: [],
  };

  const subscriptions = await deps.listActiveSubscriptions();

  for (const subscription of subscriptions) {
    summary.scanned += 1;
    const subscriptionId = String(subscription.subscriptionId ?? "").trim();

    // (a) NUNCA cria cobrança sem assinatura válida.
    if (!subscriptionId) {
      summary.skipped += 1;
      summary.results.push({ subscriptionId: "", periodKey, status: "skipped", reason: "INVALID_SUBSCRIPTION" });
      await safeAudit(deps, {
        action: "billing.scheduler.invoice_skipped",
        subscriptionId: "",
        periodKey,
        reason: "INVALID_SUBSCRIPTION",
        occurredAt: issuedAt,
      });
      continue;
    }

    // (b) NUNCA cria em assinatura cancelada/suspensa/terminal.
    if (!isBillable(subscription)) {
      summary.skipped += 1;
      summary.results.push({ subscriptionId, periodKey, status: "skipped", reason: "SUBSCRIPTION_NOT_BILLABLE" });
      await safeAudit(deps, {
        action: "billing.scheduler.invoice_skipped",
        subscriptionId,
        periodKey,
        reason: "SUBSCRIPTION_NOT_BILLABLE",
        occurredAt: issuedAt,
      });
      continue;
    }

    const provider = selectProviderForMethod(subscription.billingMethod);
    const amount = round2(
      Number.isFinite(subscription.monthlyAmount) && subscription.monthlyAmount > 0
        ? subscription.monthlyAmount
        : 0,
    );
    const currency = normalizeCurrency(subscription.currency);

    const draft: MonthlyInvoiceDraft = {
      subscriptionId,
      tenantId: subscription.tenantId ?? null,
      organizationId: subscription.organizationId ?? null,
      propertyId: subscription.propertyId ?? null,
      periodKey,
      planName: String(subscription.planName ?? "").trim().slice(0, 160) || "Assinatura Roomix",
      amount,
      currency,
      periodStart,
      periodEnd,
      dueAt,
      issuedAt,
      provider,
    };

    try {
      // (c) Reserva IDEMPOTENTE: o store decide created/skipped via UNIQUE de período.
      const reservation = await deps.reserveInvoiceForPeriod(draft);

      if (!reservation.created) {
        // Já existia (retry de cron / corrida entre instâncias) — não duplica.
        summary.skipped += 1;
        summary.results.push({ subscriptionId, periodKey, status: "skipped", provider, reason: "ALREADY_EXISTS" });
        await safeAudit(deps, {
          action: "billing.scheduler.invoice_skipped",
          subscriptionId,
          periodKey,
          provider,
          invoiceId: reservation.invoiceId,
          reason: "ALREADY_EXISTS",
          occurredAt: issuedAt,
        });
        continue;
      }

      // (f) Outbox + auditoria SÓ quando a fatura foi de fato criada agora.
      await safeOutbox(deps, {
        kind: "billing.invoice.generated",
        subscriptionId,
        invoiceId: reservation.invoiceId,
        periodKey,
        provider,
        amount,
        currency,
        tenantId: draft.tenantId,
        organizationId: draft.organizationId,
        propertyId: draft.propertyId,
        occurredAt: issuedAt,
      });
      await safeAudit(deps, {
        action: "billing.scheduler.invoice_created",
        subscriptionId,
        periodKey,
        provider,
        invoiceId: reservation.invoiceId,
        occurredAt: issuedAt,
      });

      summary.created += 1;
      summary.results.push({ subscriptionId, periodKey, status: "created", provider });
    } catch (error) {
      summary.errors += 1;
      const reason = sanitizeError(error);
      summary.results.push({ subscriptionId, periodKey, status: "error", provider, reason });
      await safeAudit(deps, {
        action: "billing.scheduler.invoice_error",
        subscriptionId,
        periodKey,
        provider,
        reason,
        occurredAt: issuedAt,
      });
      // Não interrompe o lote: uma assinatura com erro não bloqueia as demais.
    }
  }

  summary.finishedAt = new Date(Date.now()).toISOString();
  return summary;
};

/** Outbox tolerante a falha: erro de enfileiramento não derruba o lote, mas é
 *  propagado como erro do item (o catch acima conta como error). */
const safeOutbox = async (
  deps: BillingInvoiceSchedulerDeps,
  event: SchedulerOutboxEvent,
): Promise<void> => {
  await deps.enqueueOutbox(event);
};

/** Auditoria tolerante a falha: nunca lança para fora (não pode derrubar o lote
 *  por causa de um sink de audit instável); falha é silenciosa por design aqui,
 *  pois o item já foi (ou não) persistido pelo store — a verdade é o banco. */
const safeAudit = async (
  deps: BillingInvoiceSchedulerDeps,
  event: SchedulerAuditEvent,
): Promise<void> => {
  try {
    await deps.recordAudit(event);
  } catch {
    // Audit best-effort: a fonte de verdade é a persistência do store. Não
    // relançar evita que um sink de audit instável duplique/aborte o lote.
  }
};
