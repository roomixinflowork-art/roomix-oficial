// Roomix Billing & Payments Production Delivery (006) — Incremento I8. Domínio A.
//
// ÁREA DE PLANO do CLIENTE (SaaS). Mostra plano atual, valor, ciclo, próxima
// cobrança, status da assinatura e método de pagamento — tudo do PRÓPRIO tenant
// (rotas tenant-scoped GET /api/billing/subscription + /api/billing/summary).
//
//   • ISOLAMENTO DE TENANT: nenhum tenantId é enviado; a sessão decide no servidor.
//   • CLIENTE NUNCA muda plano aqui: alterar plano é fluxo COMERCIAL (CTA "Falar com
//     o time"), nunca uma mutação direta. NUNCA marca paid.
//   • Mensagens CLARAS de cobrança pendente/confirmação.
//   • SEM segredo no front.
//
// Estados: loading (skeleton) / erro (com retry, sem vazar PII) / vazio (sem
// assinatura) / pronto.

import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  AlertCircle,
  BadgeCheck,
  CalendarClock,
  CreditCard,
  Loader2,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import {
  billingSaasApi,
  BillingSaasApiError,
  type SaasBillingSummary,
  type SaasSubscriptionView,
} from "./billingSaasApi";
import {
  billingCycleLabel,
  billingErrorMessage,
  formatCurrencyBRL,
  formatDate,
  subscriptionStatusLabel,
  subscriptionStatusTone,
} from "./billingSaasFormat";

export interface PlanAreaProps {
  /** Callback opcional para iniciar o fluxo comercial de mudança de plano. */
  readonly onRequestPlanChange?: () => void;
  /** Locale opcional (default pt-BR). */
  readonly locale?: string;
}

interface LoadState {
  readonly loading: boolean;
  readonly errorCode?: string;
  readonly subscription: SaasSubscriptionView | null;
  readonly summary: SaasBillingSummary | null;
}

const INITIAL: LoadState = {
  loading: true,
  subscription: null,
  summary: null,
};

export const PlanArea = ({ onRequestPlanChange, locale }: PlanAreaProps) => {
  const [state, setState] = useState<LoadState>(INITIAL);

  const load = useCallback(async (signal?: AbortSignal) => {
    setState((prev) => ({ ...prev, loading: true, errorCode: undefined }));
    try {
      const [subscription, summary] = await Promise.all([
        billingSaasApi.getSubscription(signal),
        billingSaasApi.getSummary(signal),
      ]);
      if (signal?.aborted) return;
      setState({ loading: false, subscription, summary });
    } catch (error) {
      if (signal?.aborted) return;
      const code = error instanceof BillingSaasApiError ? error.code : undefined;
      setState({ loading: false, errorCode: code, subscription: null, summary: null });
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  if (state.loading) return <PlanAreaSkeleton />;

  if (state.errorCode) {
    return (
      <ErrorPanel
        message={billingErrorMessage(state.errorCode)}
        onRetry={() => void load()}
      />
    );
  }

  const { subscription, summary } = state;
  const currency = subscription?.currency || summary?.currency || "BRL";
  const pastDue = subscription?.status?.toLowerCase() === "past_due";
  const tone = subscription ? subscriptionStatusTone(subscription.status) : null;

  return (
    <section className="space-y-4" aria-label="Plano e assinatura">
      <header className="flex items-center justify-between">
        <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
          <Sparkles className="h-4 w-4 text-slate-500" aria-hidden />
          Seu plano
        </h2>
        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 transition hover:bg-slate-50"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden />
          Atualizar
        </button>
      </header>

      {!subscription ? (
        <EmptyPlan onRequestPlanChange={onRequestPlanChange} />
      ) : (
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-sm text-slate-500">Plano atual</p>
              <p className="mt-0.5 text-lg font-semibold text-slate-900">
                {subscription.planName || subscription.planCode || "Assinatura Roomix"}
              </p>
            </div>
            {tone ? (
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ring-1 ring-inset ${tone.badge}`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${tone.dot}`} aria-hidden />
                {subscriptionStatusLabel(subscription.status)}
              </span>
            ) : null}
          </div>

          {pastDue ? (
            <div className="mt-4 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              <span>
                Há uma cobrança pendente na sua assinatura. Regularize o pagamento na aba
                Faturas para manter o acesso sem interrupção.
              </span>
            </div>
          ) : null}

          <dl className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Field
              icon={<CreditCard className="h-4 w-4" aria-hidden />}
              label="Valor mensal"
              value={formatCurrencyBRL(subscription.monthlyAmount, currency, locale)}
            />
            <Field
              icon={<CalendarClock className="h-4 w-4" aria-hidden />}
              label="Ciclo"
              value={billingCycleLabel("monthly")}
            />
            <Field
              icon={<CalendarClock className="h-4 w-4" aria-hidden />}
              label="Próxima cobrança"
              value={formatDate(subscription.currentPeriodEnd, locale)}
            />
            <Field
              icon={<BadgeCheck className="h-4 w-4" aria-hidden />}
              label="Conta para MRR"
              value={subscription.countsForMrr ? "Sim" : "Não"}
            />
          </dl>

          {summary ? (
            <div className="mt-5 grid grid-cols-2 gap-3 border-t border-slate-100 pt-4 sm:grid-cols-4">
              <MetricChip
                label="Recebido"
                value={formatCurrencyBRL(summary.metrics.recebido, currency, locale)}
                tone="emerald"
              />
              <MetricChip
                label="Em aberto"
                value={formatCurrencyBRL(summary.metrics.emAberto, currency, locale)}
                tone="amber"
              />
              <MetricChip
                label="Vencidos"
                value={formatCurrencyBRL(summary.metrics.vencidos, currency, locale)}
                tone="rose"
              />
              <MetricChip
                label="Faturado"
                value={formatCurrencyBRL(summary.metrics.faturado, currency, locale)}
                tone="slate"
              />
            </div>
          ) : null}

          {/* Mudança de plano é fluxo comercial — nunca mutação direta no cliente. */}
          <div className="mt-5 flex items-center justify-between rounded-xl bg-slate-50 px-4 py-3">
            <p className="text-sm text-slate-600">
              Precisa mudar de plano ou de método de pagamento?
            </p>
            <button
              type="button"
              onClick={onRequestPlanChange}
              disabled={!onRequestPlanChange}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-white disabled:opacity-50"
            >
              Falar com o time
            </button>
          </div>
        </div>
      )}
    </section>
  );
};

// ---------------------------------------------------------------------------

interface FieldProps {
  readonly icon: ReactNode;
  readonly label: string;
  readonly value: string;
}

const Field = ({ icon, label, value }: FieldProps) => (
  <div>
    <dt className="flex items-center gap-1.5 text-xs font-medium text-slate-500">
      <span className="text-slate-400">{icon}</span>
      {label}
    </dt>
    <dd className="mt-1 text-sm font-semibold text-slate-900">{value}</dd>
  </div>
);

const METRIC_TONES: Record<string, string> = {
  emerald: "text-emerald-700",
  amber: "text-amber-700",
  rose: "text-rose-700",
  slate: "text-slate-700",
};

interface MetricChipProps {
  readonly label: string;
  readonly value: string;
  readonly tone: keyof typeof METRIC_TONES | string;
}

const MetricChip = ({ label, value, tone }: MetricChipProps) => (
  <div className="rounded-lg bg-white px-3 py-2 ring-1 ring-inset ring-slate-100">
    <p className="text-[11px] font-medium uppercase tracking-wide text-slate-400">{label}</p>
    <p className={`mt-0.5 text-sm font-semibold ${METRIC_TONES[tone] ?? "text-slate-700"}`}>
      {value}
    </p>
  </div>
);

const EmptyPlan = ({
  onRequestPlanChange,
}: {
  onRequestPlanChange?: () => void;
}) => (
  <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center">
    <Sparkles className="mx-auto h-6 w-6 text-slate-400" aria-hidden />
    <p className="mt-2 text-sm font-medium text-slate-700">
      Nenhuma assinatura ativa encontrada
    </p>
    <p className="mt-1 text-xs text-slate-500">
      Fale com o time comercial para ativar ou reativar o seu plano Roomix.
    </p>
    {onRequestPlanChange ? (
      <button
        type="button"
        onClick={onRequestPlanChange}
        className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-slate-800"
      >
        Falar com o time
      </button>
    ) : null}
  </div>
);

const PlanAreaSkeleton = () => (
  <div className="space-y-4" aria-busy="true" aria-label="Carregando plano">
    <div className="h-5 w-32 animate-pulse rounded bg-slate-200" />
    <div className="rounded-2xl border border-slate-200 bg-white p-5">
      <div className="h-6 w-48 animate-pulse rounded bg-slate-200" />
      <div className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="space-y-2">
            <div className="h-3 w-20 animate-pulse rounded bg-slate-100" />
            <div className="h-4 w-24 animate-pulse rounded bg-slate-200" />
          </div>
        ))}
      </div>
    </div>
  </div>
);

const ErrorPanel = ({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) => (
  <div className="flex items-start gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4">
    <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-rose-600" aria-hidden />
    <div className="flex-1">
      <p className="text-sm font-medium text-rose-800">{message}</p>
      <button
        type="button"
        onClick={onRetry}
        className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-medium text-rose-700 transition hover:bg-rose-50"
      >
        <Loader2 className="h-3.5 w-3.5" aria-hidden />
        Tentar novamente
      </button>
    </div>
  </div>
);

export default PlanArea;
