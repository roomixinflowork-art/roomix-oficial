// Roomix Billing & Payments Production Delivery (006) — Incremento I7. Domínio A.
//
// Primitivas de UI + formatadores COMPARTILHADOS pelo Console de billing. Mantém o
// estilo do projeto (Tailwind 4 + lucide-react; tokens text-main/text-muted/
// border-subtle/surface-muted). SEM lógica de negócio e SEM qualquer segredo.

import React from "react";
import { AlertTriangle, Loader2, Lock } from "lucide-react";
import { BillingConsoleApiError } from "./billingConsoleApi";

// ---------------------------------------------------------------------------
// Formatadores
// ---------------------------------------------------------------------------

/**
 * Formata um valor monetário. Os read-models do Domínio A expõem `amount` em
 * unidades inteiras (centavos) — convertemos para a moeda exibida. Nunca lança.
 */
export const formatMoney = (amountCents: number, currency = "BRL"): string => {
  const value = Number.isFinite(amountCents) ? amountCents / 100 : 0;
  try {
    return new Intl.NumberFormat("pt-BR", {
      style: "currency",
      currency: (currency || "BRL").toUpperCase().slice(0, 3),
    }).format(value);
  } catch {
    return `${value.toFixed(2)} ${currency || "BRL"}`;
  }
};

export const formatDate = (value?: string | null): string => {
  if (!value) return "—";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "—";
  return new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" }).format(date);
};

export const formatDateShort = (value?: string | null): string => {
  if (!value) return "—";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "—";
  return new Intl.DateTimeFormat("pt-BR", { dateStyle: "short" }).format(date);
};

// ---------------------------------------------------------------------------
// Tons / rótulos de estado
// ---------------------------------------------------------------------------

export const statusTone = (status?: string): string => {
  const key = String(status || "").toLowerCase();
  if (
    key.includes("failed") ||
    key.includes("error") ||
    key.includes("overdue") ||
    key.includes("vencid") ||
    key.includes("recovery") ||
    key === "void"
  ) {
    return "bg-red-50 text-red-700 border-red-100";
  }
  if (
    key.includes("pending") ||
    key.includes("await") ||
    key.includes("requested") ||
    key.includes("retryable") ||
    key.includes("review") ||
    key.includes("open") ||
    key.includes("draft") ||
    key.includes("partial")
  ) {
    return "bg-amber-50 text-amber-700 border-amber-100";
  }
  if (
    key.includes("paid") ||
    key.includes("succeeded") ||
    key.includes("active") ||
    key.includes("ready") ||
    key.includes("validated") ||
    key.includes("recorded") ||
    key.includes("ok") ||
    key.includes("sync")
  ) {
    return "bg-emerald-50 text-emerald-700 border-emerald-100";
  }
  return "bg-surface-muted text-text-muted border-border-subtle";
};

export const INVOICE_STATUS_LABEL: Record<string, string> = {
  draft: "Rascunho",
  open: "Aberta",
  paid: "Paga",
  overdue: "Vencida",
  cancelled: "Cancelada",
  void: "Sem efeito",
};

// ---------------------------------------------------------------------------
// Átomos de UI
// ---------------------------------------------------------------------------

export const Badge = ({ status, label }: { status?: string; label?: string }) => (
  <span
    className={`inline-flex border px-2.5 py-1 rounded-full text-[9px] font-black uppercase tracking-widest ${statusTone(status)}`}
  >
    {label ?? status ?? "—"}
  </span>
);

export const StatCard = ({
  label,
  value,
  detail,
  icon: Icon,
  tone = "text-text-vibrant",
}: {
  label: string;
  value: string | number;
  detail?: string;
  icon: React.ComponentType<{ size?: number; className?: string }>;
  tone?: string;
}) => (
  <div className="bg-white border border-border-subtle rounded-2xl p-5 shadow-sm">
    <div className="flex items-start justify-between gap-4">
      <div>
        <p className="text-[9px] font-black uppercase tracking-widest text-text-muted">{label}</p>
        <p className="mt-2 text-2xl font-black tracking-tight text-text-main">{value}</p>
      </div>
      <div className={`w-10 h-10 rounded-xl bg-surface-muted flex items-center justify-center ${tone}`}>
        <Icon size={18} />
      </div>
    </div>
    {detail && <p className="mt-3 text-[10px] font-bold text-text-muted leading-relaxed">{detail}</p>}
  </div>
);

export const EmptyState = ({ label }: { label: string }) => (
  <div className="py-10 text-center text-xs font-bold text-text-muted">{label}</div>
);

export const LoadingState = ({ label = "Carregando…" }: { label?: string }) => (
  <div className="h-48 flex flex-col items-center justify-center gap-3 text-text-muted">
    <Loader2 size={22} className="animate-spin" />
    <p className="text-xs font-bold">{label}</p>
  </div>
);

/**
 * Painel de erro SANITIZADO. Distingue 3 situações operacionais sem nunca vazar
 * detalhe cru: acesso negado (RBAC), provider/rota indisponível (aguardando
 * configuração) e falha genérica. Recebe só um código estável.
 */
export const ErrorState = ({
  error,
  onRetry,
  unavailableLabel,
}: {
  error: unknown;
  onRetry?: () => void;
  unavailableLabel?: string;
}) => {
  const apiError = error instanceof BillingConsoleApiError ? error : null;
  const forbidden = apiError?.isForbidden ?? false;
  const unavailable = apiError?.isUnavailable ?? false;
  const code = apiError?.code ?? "BILLING_CONSOLE_ERROR";

  const title = forbidden
    ? "Acesso restrito"
    : unavailable
      ? "Aguardando configuração"
      : "Não foi possível carregar";
  const message = forbidden
    ? "Esta área exige permissão de Console (SUPER_ADMIN_ROOMIX). Faça login com uma conta interna."
    : unavailable
      ? unavailableLabel ||
        "O recurso ainda não está habilitado no servidor. Conclua a configuração/ativação e tente novamente."
      : "Ocorreu uma falha ao consultar o serviço de billing. Tente novamente em instantes.";

  const tone = forbidden
    ? "border-amber-100 bg-amber-50 text-amber-800"
    : unavailable
      ? "border-blue-100 bg-blue-50 text-blue-800"
      : "border-red-200 bg-red-50 text-red-700";

  const Icon = forbidden ? Lock : AlertTriangle;

  return (
    <div className={`rounded-2xl border p-5 ${tone}`}>
      <div className="flex items-start gap-3">
        <Icon size={18} className="mt-0.5 shrink-0" />
        <div className="min-w-0">
          <p className="text-xs font-black uppercase tracking-widest">{title}</p>
          <p className="mt-1 text-xs font-semibold leading-relaxed">{message}</p>
          <p className="mt-2 text-[10px] font-bold uppercase tracking-widest opacity-70">
            Código: {code}
          </p>
          {onRetry && !forbidden && (
            <button
              type="button"
              onClick={onRetry}
              className="mt-3 inline-flex items-center gap-2 rounded-xl border border-current/30 px-3 py-1.5 text-[10px] font-black uppercase tracking-widest hover:opacity-80"
            >
              Tentar novamente
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export const SectionCard = ({
  title,
  subtitle,
  actions,
  children,
}: {
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) => (
  <section className="bg-white border border-border-subtle rounded-2xl shadow-sm overflow-hidden">
    <div className="p-5 border-b border-border-subtle flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
      <div>
        <h2 className="text-sm font-black uppercase tracking-tight text-text-main">{title}</h2>
        {subtitle && <p className="text-[10px] font-bold text-text-muted mt-1">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
    {children}
  </section>
);
