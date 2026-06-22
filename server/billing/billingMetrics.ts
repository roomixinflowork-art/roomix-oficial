// Billing & Payments Core Foundation (Fase A) — Domínio A (assinatura Roomix).
//
// Fonte ÚNICA e PURA de cálculo das métricas financeiras da ASSINATURA Roomix.
// Sem I/O, sem dependência de banco, sem rede — recebe dados já normalizados e
// devolve números. Usada tanto pelo SaaS (per-property) quanto pelo Console
// (tenant) para garantir consistência (Risco R2 / CA-3).
//
// Definições (spec.md §Regras / constituição Art. III):
//   • Faturado   = faturas EMITIDAS no período (status open|paid|overdue).
//   • Recebido   = SÓ com EVIDÊNCIA de liquidação (status 'paid' E paidAt presente).
//                  Tentativa/redirecionamento/checkout NUNCA contam.
//   • Em aberto  = emitidas, não pagas, ainda NÃO vencidas.
//   • Vencidos   = emitidas, não pagas e VENCIDAS (por data), inclui status 'overdue'.
//   • MRR        = receita recorrente ATIVA; inadimplência (past_due) NÃO sai do MRR;
//                  suspended/cancelled saem (regra explícita e auditável).
//
// NUNCA mistura com o Domínio B (pagamentos dos hotéis): este módulo só conhece
// faturas/assinaturas da cobrança Roomix; não lê nem soma transações de hóspedes.

export type InvoiceStatus = "draft" | "open" | "paid" | "overdue" | "cancelled" | "void";

/** Forma mínima e normalizada de uma fatura para cálculo de métricas. */
export interface InvoiceMetricInput {
  status: InvoiceStatus;
  amount: number;
  /** ISO; null = sem vencimento definido. */
  dueAt: string | null;
  /** ISO; evidência de liquidação. Sem isto, nunca é "recebido". */
  paidAt: string | null;
}

/** Forma mínima de assinatura para MRR (valor já normalizado para mensal). */
export interface SubscriptionMrrInput {
  status: string;
  /** Valor recorrente MENSAL normalizado (anual parcelado deve ser /12 pelo chamador). */
  monthlyAmount: number;
}

export interface InvoiceMetrics {
  faturado: number;
  recebido: number;
  emAberto: number;
  vencidos: number;
  currency: string;
}

const EMITTED: ReadonlySet<InvoiceStatus> = new Set<InvoiceStatus>(["open", "paid", "overdue"]);

/** Assinaturas que CONTAM para MRR. past_due fica (inadimplência não zera MRR). */
const MRR_ACTIVE_STATUSES: ReadonlySet<string> = new Set(["active", "past_due"]);

const toTime = (iso: string | null): number | null => {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t;
};

const round2 = (value: number): number => Math.round((value + Number.EPSILON) * 100) / 100;

/** Uma fatura tem EVIDÊNCIA de recebimento? (status paid + paidAt). */
export const hasSettlementEvidence = (invoice: InvoiceMetricInput): boolean =>
  invoice.status === "paid" && Boolean(invoice.paidAt);

/** Está vencida (por data) e não paga? paid/cancelled/void/draft nunca vencem. */
export const isOverdueByDate = (invoice: InvoiceMetricInput, nowMs: number): boolean => {
  if (invoice.status === "overdue") return true;
  if (invoice.status !== "open") return false;
  const due = toTime(invoice.dueAt);
  return due !== null && due < nowMs;
};

/**
 * Calcula Faturado/Recebido/Em aberto/Vencidos sobre uma LISTA já filtrada pelo
 * período desejado. Categorias unpaid (em aberto × vencidos) são mutuamente
 * exclusivas; recebido é o subconjunto pago COM evidência; faturado é o total
 * emitido. Não há dependência de gateway (regra de fatura).
 */
export const computeInvoiceMetrics = (
  invoices: ReadonlyArray<InvoiceMetricInput>,
  nowMs: number = Date.now(),
  currency = "BRL",
): InvoiceMetrics => {
  let faturado = 0;
  let recebido = 0;
  let emAberto = 0;
  let vencidos = 0;

  for (const inv of invoices) {
    const amount = Number.isFinite(inv.amount) ? inv.amount : 0;
    if (EMITTED.has(inv.status)) faturado += amount;

    if (hasSettlementEvidence(inv)) {
      recebido += amount;
      continue;
    }
    // Não-pagas e emitidas: em aberto vs vencidos (por data).
    if (inv.status === "open" || inv.status === "overdue") {
      if (isOverdueByDate(inv, nowMs)) vencidos += amount;
      else emAberto += amount;
    }
  }

  return {
    faturado: round2(faturado),
    recebido: round2(recebido),
    emAberto: round2(emAberto),
    vencidos: round2(vencidos),
    currency,
  };
};

/**
 * MRR = soma do valor mensal das assinaturas ATIVAS (inclui past_due). É um
 * número de NÍVEL TENANT/GLOBAL — não confundir com faturas por propriedade.
 */
export const computeMrr = (subscriptions: ReadonlyArray<SubscriptionMrrInput>): number => {
  let mrr = 0;
  for (const sub of subscriptions) {
    if (MRR_ACTIVE_STATUSES.has(sub.status)) {
      mrr += Number.isFinite(sub.monthlyAmount) ? sub.monthlyAmount : 0;
    }
  }
  return round2(mrr);
};
