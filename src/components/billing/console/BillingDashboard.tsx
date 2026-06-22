// Roomix Billing & Payments Production Delivery (006) — Incremento I7. Domínio A.
//
// CONSOLE — Dashboard financeiro REAL (painel interno SUPER_ADMIN_ROOMIX). Lê dados
// reais do Domínio A via as rotas do I5/I6:
//   • /billing/summary           -> Faturado/Recebido/Em aberto/Vencidos/MRR + counts
//   • /billing/invoices          -> próximas cobranças (faturas em aberto por vencimento)
//   • /internal/billing/divergences -> divergências de provisionamento/reconciliação
//   • /internal/billing/operations  -> operações (pendentes/aprovações em curso + última reconciliação)
//   • /internal/billing/stripe|btg/status -> providers conectados + status de sync
//
// SEM segredo no front: consome só projeções sanitizadas; refs externas já chegam
// mascaradas; /status devolve apenas booleans. Domínio A only (zero Domínio B).
// loading/empty/error/provider-indisponível tratados explicitamente.

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  BadgeCheck,
  Banknote,
  CalendarClock,
  CheckCircle2,
  Clock,
  PlugZap,
  RefreshCw,
  TrendingUp,
  Wallet,
} from "lucide-react";
import {
  billingConsoleApi,
  type BillingSummaryView,
  type BtgStatusView,
  type DivergenceView,
  type InvoiceListItemView,
  type OperationView,
  type StripeStatusView,
} from "./billingConsoleApi";
import {
  Badge,
  EmptyState,
  ErrorState,
  formatDate,
  formatDateShort,
  formatMoney,
  INVOICE_STATUS_LABEL,
  LoadingState,
  SectionCard,
  StatCard,
} from "./billingConsoleShared";

type ProviderState<T> = { data: T | null; error: unknown | null };

const RECONCILE_OPERATION_TYPES = ["reconcile", "reconciliation"];
const PENDING_OPERATION_STATES = ["requested", "approval_validated", "ready_for_external_execution"];

export interface BillingDashboardProps {
  /** Toast opcional do app (mesmo contrato dos painéis Console existentes). */
  showToast?: (message: string, type?: "success" | "error" | "info" | "warning") => void;
}

export const BillingDashboard = ({ showToast }: BillingDashboardProps) => {
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // /billing/summary é o core: se falhar, o dashboard mostra erro principal.
  const [summary, setSummary] = useState<BillingSummaryView | null>(null);
  const [summaryError, setSummaryError] = useState<unknown | null>(null);

  // Os demais blocos degradam de forma independente (cada um com seu estado).
  const [upcoming, setUpcoming] = useState<ProviderState<ReadonlyArray<InvoiceListItemView>>>({ data: null, error: null });
  const [divergences, setDivergences] = useState<ProviderState<ReadonlyArray<DivergenceView>>>({ data: null, error: null });
  const [operations, setOperations] = useState<ProviderState<ReadonlyArray<OperationView>>>({ data: null, error: null });
  const [stripe, setStripe] = useState<ProviderState<StripeStatusView>>({ data: null, error: null });
  const [btg, setBtg] = useState<ProviderState<BtgStatusView>>({ data: null, error: null });

  const load = useCallback(async () => {
    const settle = async <T,>(p: Promise<T>): Promise<ProviderState<T>> => {
      try {
        return { data: await p, error: null };
      } catch (error) {
        return { data: null, error };
      }
    };

    const [summaryRes, upcomingRes, divRes, opsRes, stripeRes, btgRes] = await Promise.all([
      settle(billingConsoleApi.getSummary()),
      settle(billingConsoleApi.listInvoices({ status: "open", limit: 8 })),
      settle(billingConsoleApi.listDivergences(20)),
      settle(billingConsoleApi.listOperations(40)),
      settle(billingConsoleApi.getStripeStatus()),
      settle(billingConsoleApi.getBtgStatus()),
    ]);

    setSummary(summaryRes.data);
    setSummaryError(summaryRes.error);
    setUpcoming(upcomingRes);
    setDivergences(divRes);
    setOperations(opsRes);
    setStripe(stripeRes);
    setBtg(btgRes);
  }, []);

  useEffect(() => {
    setLoading(true);
    load().finally(() => setLoading(false));
  }, [load]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await load();
      showToast?.("Painel de billing atualizado.", "success");
    } finally {
      setRefreshing(false);
    }
  }, [load, showToast]);

  const currency = summary?.metrics.currency || summary?.currency || "BRL";

  const upcomingInvoices = useMemo(
    () =>
      [...(upcoming.data ?? [])]
        .filter((inv) => inv.status === "open" || inv.status === "overdue")
        .sort((a, b) => {
          const da = a.dueAt ? new Date(a.dueAt).getTime() : Number.MAX_SAFE_INTEGER;
          const db = b.dueAt ? new Date(b.dueAt).getTime() : Number.MAX_SAFE_INTEGER;
          return da - db;
        })
        .slice(0, 6),
    [upcoming.data],
  );

  const pendingOperations = useMemo(
    () => (operations.data ?? []).filter((op) => PENDING_OPERATION_STATES.includes(op.state)),
    [operations.data],
  );

  const lastReconcile = useMemo(() => {
    const reconciles = (operations.data ?? []).filter((op) =>
      RECONCILE_OPERATION_TYPES.some((t) => op.operationType.toLowerCase().includes(t)),
    );
    if (reconciles.length === 0) return null;
    return [...reconciles].sort(
      (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
    )[0];
  }, [operations.data]);

  const unresolvedDivergences = divergences.data ?? [];

  const connectedProviders = useMemo(() => {
    let connected = 0;
    let total = 0;
    if (stripe.data) {
      total += 1;
      if (stripe.data.connected) connected += 1;
    }
    if (btg.data) {
      total += 1;
      if (btg.data.connected) connected += 1;
    }
    return { connected, total };
  }, [stripe.data, btg.data]);

  if (loading) {
    return (
      <div className="p-6">
        <LoadingState label="Carregando painel financeiro…" />
      </div>
    );
  }

  // Falha no core (/billing/summary): erro principal, mas mantém o botão de refresh.
  if (summaryError) {
    return (
      <div className="p-6 space-y-4">
        <ErrorState error={summaryError} onRetry={refresh} />
      </div>
    );
  }

  return (
    <div className="space-y-6 p-6">
      <header className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <p className="text-[9px] font-black uppercase tracking-[0.22em] text-text-muted">
            Roomix interno · Domínio A
          </p>
          <h1 className="text-xl font-black tracking-tight text-text-main">Painel de Billing</h1>
        </div>
        <button
          type="button"
          onClick={refresh}
          disabled={refreshing}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-text-main text-white text-[10px] font-black uppercase tracking-widest hover:bg-text-main/90 disabled:opacity-50"
        >
          <RefreshCw size={14} className={refreshing ? "animate-spin" : ""} />
          Atualizar
        </button>
      </header>

      {/* Métricas reais do read-model (Faturado/Recebido/Em aberto/Vencidos/MRR). */}
      <section className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-4">
        <StatCard
          label="Faturado"
          value={formatMoney(summary?.metrics.faturado ?? 0, currency)}
          detail={`${summary?.invoiceCounts.total ?? 0} faturas emitidas`}
          icon={Banknote}
          tone="text-blue-600"
        />
        <StatCard
          label="Recebido"
          value={formatMoney(summary?.metrics.recebido ?? 0, currency)}
          detail={`${summary?.invoiceCounts.paid ?? 0} liquidadas com evidência`}
          icon={Wallet}
          tone="text-emerald-600"
        />
        <StatCard
          label="Em aberto"
          value={formatMoney(summary?.metrics.emAberto ?? 0, currency)}
          detail={`${summary?.invoiceCounts.open ?? 0} aguardando vencimento`}
          icon={Clock}
          tone="text-amber-600"
        />
        <StatCard
          label="Vencidos"
          value={formatMoney(summary?.metrics.vencidos ?? 0, currency)}
          detail={`${summary?.invoiceCounts.overdue ?? 0} faturas em atraso`}
          icon={AlertTriangle}
          tone="text-red-600"
        />
        <StatCard
          label="MRR"
          value={formatMoney(summary?.mrr ?? 0, currency)}
          detail="Assinaturas active + past_due"
          icon={TrendingUp}
          tone="text-text-vibrant"
        />
      </section>

      {/* Linha de status operacional: providers, aprovações, reconciliação, eventos. */}
      <section className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        <StatCard
          label="Providers conectados"
          value={`${connectedProviders.connected}/${connectedProviders.total || 0}`}
          detail={
            stripe.error || btg.error
              ? "Status parcial — ver aba Providers"
              : "Stripe + BTG (status sanitizado)"
          }
          icon={PlugZap}
          tone={connectedProviders.connected > 0 ? "text-emerald-600" : "text-text-muted"}
        />
        <StatCard
          label="Aprovações/operações pendentes"
          value={operations.error ? "—" : pendingOperations.length}
          detail={operations.error ? "Operações indisponíveis" : "Operações aguardando execução"}
          icon={BadgeCheck}
          tone={pendingOperations.length > 0 ? "text-amber-600" : "text-text-muted"}
        />
        <StatCard
          label="Divergências não resolvidas"
          value={divergences.error ? "—" : unresolvedDivergences.length}
          detail={divergences.error ? "Divergências indisponíveis" : "Provisionamento/reconciliação"}
          icon={Activity}
          tone={unresolvedDivergences.length > 0 ? "text-red-600" : "text-emerald-600"}
        />
        <StatCard
          label="Última reconciliação"
          value={lastReconcile ? formatDateShort(lastReconcile.updatedAt) : "—"}
          detail={
            operations.error
              ? "Operações indisponíveis"
              : lastReconcile
                ? `${lastReconcile.provider} · ${lastReconcile.state}`
                : "Nenhuma reconciliação registrada"
          }
          icon={CalendarClock}
          tone="text-blue-600"
        />
      </section>

      <section className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        {/* Próximas cobranças */}
        <SectionCard
          title="Próximas cobranças"
          subtitle="Faturas em aberto ordenadas por vencimento."
        >
          {upcoming.error ? (
            <div className="p-5">
              <ErrorState error={upcoming.error} onRetry={refresh} />
            </div>
          ) : upcomingInvoices.length === 0 ? (
            <EmptyState label="Nenhuma cobrança em aberto no momento." />
          ) : (
            <div className="divide-y divide-border-subtle">
              {upcomingInvoices.map((inv) => (
                <div key={inv.id} className="p-4 flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <p className="text-xs font-black text-text-main truncate">{inv.invoiceNumber}</p>
                    <p className="text-[10px] font-bold text-text-muted truncate">
                      {inv.planName} · vence {formatDateShort(inv.dueAt)}
                    </p>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <span className="text-xs font-black text-text-main">
                      {formatMoney(inv.amount, inv.currency)}
                    </span>
                    <Badge status={inv.status} label={INVOICE_STATUS_LABEL[inv.status] ?? inv.status} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </SectionCard>

        {/* Divergências */}
        <SectionCard
          title="Divergências"
          subtitle="Estados de falha/recovery do provisionamento (sanitizados)."
        >
          {divergences.error ? (
            <div className="p-5">
              <ErrorState error={divergences.error} onRetry={refresh} />
            </div>
          ) : unresolvedDivergences.length === 0 ? (
            <div className="p-5 flex items-center gap-3 text-emerald-700">
              <CheckCircle2 size={16} />
              <p className="text-xs font-bold">Sem divergências abertas. Tudo conciliado.</p>
            </div>
          ) : (
            <div className="divide-y divide-border-subtle">
              {unresolvedDivergences.slice(0, 6).map((div) => (
                <div key={div.operationId} className="p-4">
                  <div className="flex items-center justify-between gap-3">
                    <p className="text-xs font-black text-text-main truncate">
                      {div.provider} · {div.operationType}
                    </p>
                    <Badge status={div.state} />
                  </div>
                  <p className="mt-1 text-[10px] font-bold text-text-muted">
                    Tentativa {div.attempt} · {formatDate(div.updatedAt)}
                  </p>
                  {div.sanitizedError && (
                    <p className="mt-1 text-[10px] font-semibold text-red-600 leading-relaxed">
                      {div.sanitizedError}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
        </SectionCard>
      </section>

      {/* Providers + sync resumido (detalhe completo fica na aba Providers). */}
      <SectionCard
        title="Providers e sincronização"
        subtitle="Status sanitizado dos gateways de assinatura Roomix. Nenhum segredo é exibido."
      >
        <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-border-subtle">
          <ProviderRow
            name="Stripe"
            error={stripe.error}
            connected={stripe.data?.connected}
            mode={stripe.data?.mode}
            badges={
              stripe.data
                ? [
                    { label: "Checkout", on: stripe.data.checkoutEnabled },
                    { label: "Portal", on: stripe.data.portalEnabled },
                    { label: "Writes", on: stripe.data.writes },
                  ]
                : []
            }
            onRetry={refresh}
          />
          <ProviderRow
            name="BTG Pactual"
            error={btg.error}
            connected={btg.data?.connected}
            mode={btg.data?.mode}
            detail={btg.data?.detail}
            badges={[]}
            onRetry={refresh}
          />
        </div>
      </SectionCard>
    </div>
  );
};

const ProviderRow = ({
  name,
  error,
  connected,
  mode,
  detail,
  badges,
  onRetry,
}: {
  name: string;
  error: unknown | null;
  connected?: boolean;
  mode?: string;
  detail?: string;
  badges: ReadonlyArray<{ label: string; on: boolean }>;
  onRetry?: () => void;
}) => {
  if (error) {
    return (
      <div className="p-5">
        <p className="text-xs font-black uppercase tracking-widest text-text-muted mb-3">{name}</p>
        <ErrorState
          error={error}
          onRetry={onRetry}
          unavailableLabel={`${name} ainda não está habilitado. Conclua a configuração na aba Providers.`}
        />
      </div>
    );
  }
  return (
    <div className="p-5">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs font-black uppercase tracking-widest text-text-main">{name}</p>
        <Badge
          status={connected ? "connected" : "pending"}
          label={connected ? "Conectado" : "Não conectado"}
        />
      </div>
      <p className="mt-2 text-[10px] font-bold text-text-muted">
        Ambiente: {mode || "—"}
        {detail ? ` · ${detail}` : ""}
      </p>
      {badges.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2">
          {badges.map((b) => (
            <span
              key={b.label}
              className={`inline-flex items-center gap-1 border px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-widest ${
                b.on
                  ? "border-emerald-100 bg-emerald-50 text-emerald-700"
                  : "border-border-subtle bg-surface-muted text-text-muted"
              }`}
            >
              {b.label}: {b.on ? "on" : "off"}
            </span>
          ))}
        </div>
      )}
    </div>
  );
};

export default BillingDashboard;
