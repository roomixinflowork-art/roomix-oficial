// Roomix Billing & Payments Production Delivery (006) — Incremento I8. Domínio A.
//
// Helpers PUROS de formatação/apresentação para a área SaaS do cliente. SEM I/O,
// SEM segredo. Valores monetários estão em UNIDADES MAIORES da moeda (reais), não
// em centavos (billingMetrics arredonda a 2 casas) — formata direto via Intl.

import type { SaasInvoiceStatus } from "./billingSaasApi";

/** Locale BCP-47 pt-BR por padrão (área do cliente Roomix BR). */
const DEFAULT_LOCALE = "pt-BR";

export const formatCurrencyBRL = (
  amount: number,
  currency = "BRL",
  locale: string = DEFAULT_LOCALE,
): string => {
  const value = Number.isFinite(amount) ? amount : 0;
  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency }).format(value);
  } catch {
    // Moeda inválida vinda da API: degrada para número simples (nunca quebra a UI).
    return value.toFixed(2);
  }
};

export const formatDate = (
  value: string | null | undefined,
  locale: string = DEFAULT_LOCALE,
): string => {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(date);
};

/** Rótulo PT-BR do status da fatura (UI). */
export const invoiceStatusLabel = (status: SaasInvoiceStatus): string => {
  switch (status) {
    case "paid":
      return "Paga";
    case "open":
      return "Em aberto";
    case "overdue":
      return "Vencida";
    case "cancelled":
      return "Cancelada";
    case "void":
      return "Anulada";
    case "draft":
    default:
      return "Rascunho";
  }
};

/** Tom visual do status (classes Tailwind 4 utilitárias — neutras/sem segredo). */
export const invoiceStatusTone = (
  status: SaasInvoiceStatus,
): { badge: string; dot: string } => {
  switch (status) {
    case "paid":
      return { badge: "bg-emerald-50 text-emerald-700 ring-emerald-600/20", dot: "bg-emerald-500" };
    case "overdue":
      return { badge: "bg-rose-50 text-rose-700 ring-rose-600/20", dot: "bg-rose-500" };
    case "open":
      return { badge: "bg-amber-50 text-amber-700 ring-amber-600/20", dot: "bg-amber-500" };
    case "cancelled":
    case "void":
      return { badge: "bg-slate-100 text-slate-500 ring-slate-500/20", dot: "bg-slate-400" };
    case "draft":
    default:
      return { badge: "bg-slate-50 text-slate-600 ring-slate-500/20", dot: "bg-slate-400" };
  }
};

/** Rótulo amigável do status da assinatura (sem expor enum cru). */
export const subscriptionStatusLabel = (status: string): string => {
  const normalized = String(status || "").trim().toLowerCase();
  switch (normalized) {
    case "active":
      return "Ativa";
    case "past_due":
      return "Pagamento pendente";
    case "trialing":
      return "Em teste";
    case "paused":
      return "Pausada";
    case "canceled":
    case "cancelled":
      return "Cancelada";
    case "incomplete":
    case "incomplete_expired":
      return "Incompleta";
    case "unpaid":
      return "Em aberto";
    default:
      return normalized ? normalized.replace(/_/g, " ") : "—";
  }
};

export const subscriptionStatusTone = (status: string): { badge: string; dot: string } => {
  const normalized = String(status || "").trim().toLowerCase();
  if (normalized === "active" || normalized === "trialing") {
    return { badge: "bg-emerald-50 text-emerald-700 ring-emerald-600/20", dot: "bg-emerald-500" };
  }
  if (normalized === "past_due" || normalized === "unpaid") {
    return { badge: "bg-amber-50 text-amber-700 ring-amber-600/20", dot: "bg-amber-500" };
  }
  if (normalized === "canceled" || normalized === "cancelled") {
    return { badge: "bg-rose-50 text-rose-700 ring-rose-600/20", dot: "bg-rose-500" };
  }
  return { badge: "bg-slate-100 text-slate-600 ring-slate-500/20", dot: "bg-slate-400" };
};

export const billingCycleLabel = (cycle: "monthly" | "annual"): string =>
  cycle === "annual" ? "Anual" : "Mensal";

/**
 * Mapeia um erro de API SANITIZADO (código estável) para mensagem PT-BR clara.
 * NUNCA expõe stack/payload/segredo — só traduz códigos conhecidos. Mensagem
 * genérica para o resto.
 */
export const billingErrorMessage = (code: string | undefined): string => {
  switch (code) {
    case "BILLING_AUTH_REQUIRED":
      return "Sessão expirada. Entre novamente para ver seu plano.";
    case "BILLING_INVOICE_NOT_FOUND":
      return "Fatura não encontrada.";
    case "CHECKOUT_UNAVAILABLE":
      return "O pagamento com cartão está temporariamente indisponível. Tente mais tarde.";
    case "awaiting_btg_enablement":
      return "Pix e link de pagamento estão em fase de habilitação. Use o cartão por enquanto.";
    case "TENANT_REQUIRED":
      return "Não foi possível identificar sua conta. Entre novamente.";
    default:
      return "Não foi possível concluir a operação. Tente novamente em instantes.";
  }
};
