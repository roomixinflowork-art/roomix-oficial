// Roomix Billing & Payments Production Delivery (006) — Incremento I7. Domínio A.
//
// CONSOLE — Faturas (painel interno SUPER_ADMIN_ROOMIX). Lista + detalhe REAL:
//   • /billing/invoices            -> lista com filtro de status + paginação
//   • /billing/invoices/:invoiceId -> detalhe: estado, vencimento, linhas, provider,
//                                     referência externa MASCARADA, evidência, tentativas
//
// Reprocessamento: dispara a ação protegida por approval NO SERVIDOR (POST
// /internal/billing/reconcile). O front SÓ chama a rota — NÃO implementa RBAC nem
// resolve approval (isso é do servidor). Cliente nunca marca paid.
//
// SEM segredo no front: a referência externa já chega MASCARADA do read-model; o
// componente nunca renderiza sk_/whsec/client_secret/token. Domínio A only.
// loading/empty/error/provider-indisponível tratados explicitamente.

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  FileText,
  Filter,
  Loader2,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  X,
} from "lucide-react";
import {
  billingConsoleApi,
  type BillingInvoiceStatus,
  type InvoiceDetailView,
  type InvoiceListItemView,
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
  statusTone,
} from "./billingConsoleShared";

const PAGE_SIZE = 20;

const STATUS_OPTIONS: ReadonlyArray<{ value: "all" | BillingInvoiceStatus; label: string }> = [
  { value: "all", label: "Todos status" },
  { value: "open", label: "Abertas" },
  { value: "paid", label: "Pagas" },
  { value: "overdue", label: "Vencidas" },
  { value: "draft", label: "Rascunho" },
  { value: "cancelled", label: "Canceladas" },
  { value: "void", label: "Sem efeito" },
];

export interface BillingInvoicesProps {
  showToast?: (message: string, type?: "success" | "error" | "info" | "warning") => void;
}

export const BillingInvoices = ({ showToast }: BillingInvoicesProps) => {
  const [statusFilter, setStatusFilter] = useState<"all" | BillingInvoiceStatus>("all");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);

  const [items, setItems] = useState<ReadonlyArray<InvoiceListItemView>>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [listError, setListError] = useState<unknown | null>(null);

  const [selectedId, setSelectedId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setListError(null);
    try {
      const result = await billingConsoleApi.listInvoices({
        status: statusFilter === "all" ? undefined : statusFilter,
        limit: PAGE_SIZE,
        offset: page * PAGE_SIZE,
      });
      setItems(result.items);
      setTotal(result.total);
    } catch (error) {
      setListError(error);
      setItems([]);
      setTotal(0);
    }
  }, [statusFilter, page]);

  useEffect(() => {
    setLoading(true);
    load().finally(() => setLoading(false));
  }, [load]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await load();
    } finally {
      setRefreshing(false);
    }
  }, [load]);

  // Busca client-side (a rota só filtra por status; a busca textual é local à página).
  const visibleItems = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    if (!normalized) return items;
    return items.filter(
      (inv) =>
        inv.invoiceNumber.toLowerCase().includes(normalized) ||
        inv.planName.toLowerCase().includes(normalized) ||
        String(inv.provider || "").toLowerCase().includes(normalized),
    );
  }, [items, query]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const onChangeStatus = (value: "all" | BillingInvoiceStatus) => {
    setStatusFilter(value);
    setPage(0);
  };

  return (
    <div className="p-6 space-y-6">
      <header className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <p className="text-[9px] font-black uppercase tracking-[0.22em] text-text-muted">
            Roomix interno · Domínio A
          </p>
          <h1 className="text-xl font-black tracking-tight text-text-main">Faturas</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="relative">
            <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Buscar nesta página"
              className="pl-8 pr-3 py-2 w-52 rounded-xl border border-border-subtle bg-surface-muted/30 text-xs font-bold outline-none focus:border-text-vibrant"
            />
          </label>
          <label className="inline-flex items-center gap-2 px-3 py-2 rounded-xl border border-border-subtle bg-white text-[10px] font-black uppercase tracking-widest text-text-muted">
            <Filter size={12} />
            <select
              value={statusFilter}
              onChange={(e) => onChangeStatus(e.target.value as "all" | BillingInvoiceStatus)}
              className="bg-transparent outline-none text-text-main"
            >
              {STATUS_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            onClick={refresh}
            disabled={refreshing}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-text-main text-white text-[10px] font-black uppercase tracking-widest hover:bg-text-main/90 disabled:opacity-50"
          >
            <RefreshCw size={14} className={refreshing ? "animate-spin" : ""} />
            Atualizar
          </button>
        </div>
      </header>

      <section className="bg-white border border-border-subtle rounded-2xl shadow-sm overflow-hidden">
        {loading ? (
          <LoadingState label="Carregando faturas…" />
        ) : listError ? (
          <div className="p-5">
            <ErrorState error={listError} onRetry={refresh} />
          </div>
        ) : visibleItems.length === 0 ? (
          <EmptyState
            label={
              query.trim()
                ? "Nenhuma fatura corresponde à busca nesta página."
                : "Nenhuma fatura encontrada para o filtro atual."
            }
          />
        ) : (
          <div className="overflow-auto">
            <table className="w-full min-w-[860px] text-left">
              <thead className="bg-surface-muted/50 text-[9px] font-black uppercase tracking-widest text-text-muted">
                <tr>
                  <th className="px-5 py-3">Fatura</th>
                  <th className="px-5 py-3">Plano</th>
                  <th className="px-5 py-3">Valor</th>
                  <th className="px-5 py-3">Status</th>
                  <th className="px-5 py-3">Vencimento</th>
                  <th className="px-5 py-3">Provider</th>
                  <th className="px-5 py-3">Evidência</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle">
                {visibleItems.map((inv) => (
                  <tr
                    key={inv.id}
                    onClick={() => setSelectedId(inv.id)}
                    className="hover:bg-surface-muted/30 cursor-pointer"
                  >
                    <td className="px-5 py-4">
                      <p className="text-xs font-black text-text-main">{inv.invoiceNumber}</p>
                      <p className="text-[10px] font-bold text-text-muted">
                        Emitida {formatDateShort(inv.issuedAt)}
                      </p>
                    </td>
                    <td className="px-5 py-4 text-xs font-bold text-text-muted max-w-[200px] truncate">
                      {inv.planName}
                    </td>
                    <td className="px-5 py-4 text-xs font-black text-text-main">
                      {formatMoney(inv.amount, inv.currency)}
                    </td>
                    <td className="px-5 py-4">
                      <Badge status={inv.status} label={INVOICE_STATUS_LABEL[inv.status] ?? inv.status} />
                    </td>
                    <td className="px-5 py-4 text-[10px] font-bold text-text-muted">
                      {formatDateShort(inv.dueAt)}
                    </td>
                    <td className="px-5 py-4 text-[10px] font-bold text-text-muted">
                      {inv.provider || "—"}
                    </td>
                    <td className="px-5 py-4">
                      {inv.hasSettlementEvidence ? (
                        <span className="inline-flex items-center gap-1 text-[10px] font-black uppercase tracking-widest text-emerald-700">
                          <ShieldCheck size={12} /> Liquidada
                        </span>
                      ) : (
                        <span className="text-[10px] font-bold text-text-muted">Sem evidência</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {!loading && !listError && (
          <div className="px-5 py-3 border-t border-border-subtle flex items-center justify-between gap-3">
            <p className="text-[10px] font-bold text-text-muted">
              {total} fatura(s) · página {page + 1} de {totalPages}
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setPage((p) => Math.max(0, p - 1))}
                disabled={page === 0}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-border-subtle text-[10px] font-black uppercase tracking-widest text-text-muted hover:text-text-main disabled:opacity-40"
              >
                <ChevronLeft size={12} /> Anterior
              </button>
              <button
                type="button"
                onClick={() => setPage((p) => (p + 1 < totalPages ? p + 1 : p))}
                disabled={page + 1 >= totalPages}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-border-subtle text-[10px] font-black uppercase tracking-widest text-text-muted hover:text-text-main disabled:opacity-40"
              >
                Próxima <ChevronRight size={12} />
              </button>
            </div>
          </div>
        )}
      </section>

      {selectedId && (
        <InvoiceDetailDrawer
          invoiceId={selectedId}
          onClose={() => setSelectedId(null)}
          showToast={showToast}
        />
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Drawer de detalhe
// ---------------------------------------------------------------------------

const InvoiceDetailDrawer = ({
  invoiceId,
  onClose,
  showToast,
}: {
  invoiceId: string;
  onClose: () => void;
  showToast?: (message: string, type?: "success" | "error" | "info" | "warning") => void;
}) => {
  const [detail, setDetail] = useState<InvoiceDetailView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown | null>(null);
  const [reprocessing, setReprocessing] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setDetail(await billingConsoleApi.getInvoice(invoiceId));
    } catch (e) {
      setError(e);
      setDetail(null);
    } finally {
      setLoading(false);
    }
  }, [invoiceId]);

  useEffect(() => {
    void load();
  }, [load]);

  // Reprocessamento: chama a rota protegida por approval no servidor. O front NÃO
  // resolve RBAC nem approval — apenas dispara e reflete o resultado sanitizado.
  const reprocess = useCallback(async () => {
    if (!window.confirm("Disparar reprocessamento/reconciliação desta fatura? A ação exige aprovação no servidor.")) {
      return;
    }
    setReprocessing(true);
    try {
      const report = await billingConsoleApi.reconcile({ allowRemoteFetch: false });
      showToast?.(
        report.inSync
          ? "Reprocessamento concluído: sem divergências."
          : `Reprocessamento concluído: ${report.divergences.length} divergência(s).`,
        report.inSync ? "success" : "warning",
      );
      await load();
    } catch (e) {
      const code = (e as { code?: string })?.code || "RECONCILE_FAILED";
      showToast?.(`Reprocessamento não autorizado/indisponível (${code}).`, "error");
    } finally {
      setReprocessing(false);
    }
  }, [load, showToast]);

  return (
    <div
      className="fixed inset-0 z-[180] bg-black/30 flex justify-end"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <div
        className="h-full w-full max-w-xl bg-white shadow-2xl overflow-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sticky top-0 bg-white border-b border-border-subtle px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-surface-muted flex items-center justify-center text-text-vibrant">
              <FileText size={18} />
            </div>
            <div>
              <p className="text-[9px] font-black uppercase tracking-widest text-text-muted">Fatura</p>
              <h2 className="text-sm font-black text-text-main">
                {detail?.invoiceNumber || invoiceId}
              </h2>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-9 h-9 rounded-xl border border-border-subtle flex items-center justify-center text-text-muted hover:text-text-main"
          >
            <X size={16} />
          </button>
        </div>

        <div className="p-6 space-y-6">
          {loading ? (
            <LoadingState label="Carregando detalhe…" />
          ) : error ? (
            <ErrorState error={error} onRetry={load} />
          ) : detail ? (
            <>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Status">
                  <Badge status={detail.status} label={INVOICE_STATUS_LABEL[detail.status] ?? detail.status} />
                </Field>
                <Field label="Valor">
                  <span className="text-sm font-black text-text-main">
                    {formatMoney(detail.amount, detail.currency)}
                  </span>
                </Field>
                <Field label="Emitida">{formatDate(detail.issuedAt)}</Field>
                <Field label="Vencimento">{formatDate(detail.dueAt)}</Field>
                <Field label="Liquidada em">{formatDate(detail.paidAt)}</Field>
                <Field label="Provider">{detail.provider || "—"}</Field>
                <Field label="Ciclo">{detail.billingCycle === "annual" ? "Anual" : "Mensal"}</Field>
                <Field label="Assinatura">{detail.subscriptionId || "—"}</Field>
              </div>

              <div className="rounded-2xl border border-border-subtle p-4">
                <p className="text-[9px] font-black uppercase tracking-widest text-text-muted mb-2">
                  Evidência de liquidação
                </p>
                {detail.hasSettlementEvidence ? (
                  <p className="inline-flex items-center gap-2 text-xs font-black text-emerald-700">
                    <ShieldCheck size={14} /> Paga com evidência ({formatDateShort(detail.paidAt)})
                  </p>
                ) : (
                  <p className="text-xs font-bold text-text-muted">
                    Sem evidência de liquidação. (Nunca inferida de redirect/checkout.)
                  </p>
                )}
              </div>

              {/* Linhas da fatura */}
              <div>
                <p className="text-[9px] font-black uppercase tracking-widest text-text-muted mb-2">
                  Linhas
                </p>
                {detail.lines.length === 0 ? (
                  <EmptyState label="Sem linhas registradas." />
                ) : (
                  <div className="rounded-2xl border border-border-subtle overflow-hidden divide-y divide-border-subtle">
                    {detail.lines.map((line) => (
                      <div key={line.id} className="p-3 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-text-main truncate">{line.description}</p>
                          <p className="text-[10px] font-bold text-text-muted">
                            {line.kind} · {line.quantity} × {formatMoney(line.unitAmount, line.currency)}
                          </p>
                        </div>
                        <span className="text-xs font-black text-text-main shrink-0">
                          {formatMoney(line.amount, line.currency)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Referências externas — id MASCARADO pelo servidor. */}
              <div>
                <p className="text-[9px] font-black uppercase tracking-widest text-text-muted mb-2">
                  Referências externas (mascaradas)
                </p>
                {detail.externalRefs.length === 0 ? (
                  <EmptyState label="Nenhuma referência externa vinculada." />
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {detail.externalRefs.map((ref, i) => (
                      <span
                        key={`${ref.provider}-${ref.externalObjectId}-${i}`}
                        className={`inline-flex flex-col border px-3 py-1.5 rounded-xl text-[10px] font-bold ${statusTone(
                          ref.environment,
                        )}`}
                      >
                        <span className="uppercase tracking-widest">
                          {ref.provider} · {ref.environment}
                        </span>
                        <span className="font-mono text-text-main">
                          {ref.externalObjectType}: {ref.externalObjectId || "—"}
                        </span>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* Ação protegida por approval no servidor. */}
              <div className="rounded-2xl border border-border-subtle p-4 space-y-3">
                <div>
                  <p className="text-[9px] font-black uppercase tracking-widest text-text-muted">
                    Reprocessamento
                  </p>
                  <p className="text-[10px] font-bold text-text-muted mt-1 leading-relaxed">
                    Dispara a reconciliação corretiva no servidor. A operação exige aprovação
                    persistida e RBAC interno — esta tela apenas solicita; nunca marca paid nem
                    move dinheiro.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={reprocess}
                  disabled={reprocessing}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-border-subtle bg-white text-[10px] font-black uppercase tracking-widest text-text-main hover:bg-surface-muted disabled:opacity-50"
                >
                  {reprocessing ? <Loader2 size={14} className="animate-spin" /> : <RotateCcw size={14} />}
                  {reprocessing ? "Processando…" : "Reprocessar / reconciliar"}
                </button>
              </div>
            </>
          ) : (
            <EmptyState label="Fatura não encontrada." />
          )}
        </div>
      </div>
    </div>
  );
};

const Field = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div>
    <p className="text-[9px] font-black uppercase tracking-widest text-text-muted">{label}</p>
    <div className="mt-1 text-xs font-bold text-text-main">{children}</div>
  </div>
);

export default BillingInvoices;
