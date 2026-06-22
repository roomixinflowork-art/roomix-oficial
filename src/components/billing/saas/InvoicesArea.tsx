// Roomix Billing & Payments Production Delivery (006) — Incremento I8. Domínio A.
//
// HISTÓRICO DE FATURAS do CLIENTE (SaaS), tenant-scoped:
//   • GET /api/billing/invoices  -> lista (estado, vencimento, valor, evidência)
//   • GET /api/billing/invoices/:id -> detalhe (linhas + refs externas mascaradas)
//   • Faturas VENCIDAS destacadas no topo.
//   • Botões de pagamento por fatura via <PaymentActions> (checkout/pix/link).
//
// GARANTIAS (spec 006 §14/§16):
//   • ISOLAMENTO DE TENANT: nenhum tenantId enviado; o servidor filtra pela sessão.
//     Uma fatura de outro tenant retorna 404 (tratado como "não encontrada").
//   • CLIENTE NUNCA marca paid: a UI só LÊ + dispara ações de pagamento (que criam
//     sessão hosted / capability-detection); a evidência de liquidação vem do
//     servidor (hasSettlementEvidence) — nunca inferida de redirect/checkout.
//   • SEM segredo no front; refs externas já chegam MASCARADAS.
//
// Estados: loading (skeleton) / erro (retry) / vazio (sem faturas) / pronto.

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  FileText,
  Loader2,
  Receipt,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import {
  billingSaasApi,
  BillingSaasApiError,
  type SaasInvoiceDetail,
  type SaasInvoiceListItem,
} from "./billingSaasApi";
import {
  billingErrorMessage,
  formatCurrencyBRL,
  formatDate,
  invoiceStatusLabel,
  invoiceStatusTone,
} from "./billingSaasFormat";
import { PaymentActions } from "./PaymentActions";

export interface InvoicesAreaProps {
  readonly locale?: string;
  /** Quantidade máxima por página (default 50; o servidor re-sanitiza). */
  readonly pageSize?: number;
}

interface ListState {
  readonly loading: boolean;
  readonly errorCode?: string;
  readonly items: ReadonlyArray<SaasInvoiceListItem>;
  readonly total: number;
}

const INITIAL: ListState = { loading: true, items: [], total: 0 };

const isOverdue = (invoice: SaasInvoiceListItem): boolean => invoice.status === "overdue";

export const InvoicesArea = ({ locale, pageSize = 50 }: InvoicesAreaProps) => {
  const [state, setState] = useState<ListState>(INITIAL);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setState((prev) => ({ ...prev, loading: true, errorCode: undefined }));
      try {
        const result = await billingSaasApi.listInvoices({ limit: pageSize }, signal);
        if (signal?.aborted) return;
        setState({ loading: false, items: result.items, total: result.total });
      } catch (error) {
        if (signal?.aborted) return;
        const code = error instanceof BillingSaasApiError ? error.code : undefined;
        setState({ loading: false, errorCode: code, items: [], total: 0 });
      }
    },
    [pageSize],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const { overdue, others } = useMemo(() => {
    const overdueList: SaasInvoiceListItem[] = [];
    const otherList: SaasInvoiceListItem[] = [];
    for (const invoice of state.items) {
      (isOverdue(invoice) ? overdueList : otherList).push(invoice);
    }
    return { overdue: overdueList, others: otherList };
  }, [state.items]);

  if (state.loading) return <InvoicesSkeleton />;

  if (state.errorCode) {
    return <ErrorPanel message={billingErrorMessage(state.errorCode)} onRetry={() => void load()} />;
  }

  return (
    <section className="space-y-4" aria-label="Faturas">
      <header className="flex items-center justify-between">
        <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
          <Receipt className="h-4 w-4 text-slate-500" aria-hidden />
          Faturas
          <span className="text-xs font-normal text-slate-400">({state.total})</span>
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

      {state.items.length === 0 ? (
        <EmptyInvoices />
      ) : (
        <div className="space-y-4">
          {overdue.length > 0 ? (
            <div className="space-y-2">
              <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-rose-600">
                <AlertCircle className="h-3.5 w-3.5" aria-hidden />
                Vencidas — regularize para manter o acesso
              </p>
              <ul className="space-y-2">
                {overdue.map((invoice) => (
                  <li
                    key={invoice.id}
                    className="overflow-hidden rounded-xl border border-slate-200 bg-white"
                  >
                    <InvoiceRow
                      invoice={invoice}
                      locale={locale}
                      expanded={expandedId === invoice.id}
                      onToggle={() =>
                        setExpandedId((id) => (id === invoice.id ? null : invoice.id))
                      }
                    />
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <ul className="space-y-2">
            {others.map((invoice) => (
              <li
                key={invoice.id}
                className="overflow-hidden rounded-xl border border-slate-200 bg-white"
              >
                <InvoiceRow
                  invoice={invoice}
                  locale={locale}
                  expanded={expandedId === invoice.id}
                  onToggle={() =>
                    setExpandedId((id) => (id === invoice.id ? null : invoice.id))
                  }
                />
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
};

// ---------------------------------------------------------------------------
// Linha de fatura (com expansão para detalhe + ações)
// ---------------------------------------------------------------------------

interface InvoiceRowProps {
  readonly invoice: SaasInvoiceListItem;
  readonly locale?: string;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}

const InvoiceRow = ({ invoice, locale, expanded, onToggle }: InvoiceRowProps) => {
  const tone = invoiceStatusTone(invoice.status);
  return (
    <>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        className="flex w-full items-center gap-3 px-4 py-3 text-left transition hover:bg-slate-50"
      >
        <span className="text-slate-400">
          {expanded ? (
            <ChevronDown className="h-4 w-4" aria-hidden />
          ) : (
            <ChevronRight className="h-4 w-4" aria-hidden />
          )}
        </span>
        <FileText className="h-4 w-4 shrink-0 text-slate-400" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-slate-900">
            {invoice.invoiceNumber || invoice.id}
          </span>
          <span className="block truncate text-xs text-slate-500">{invoice.planName}</span>
        </span>
        <span className="hidden text-right sm:block">
          <span className="block text-xs text-slate-400">Vencimento</span>
          <span className="block text-xs font-medium text-slate-600">
            {formatDate(invoice.dueAt, locale)}
          </span>
        </span>
        <span className="text-right">
          <span className="block text-sm font-semibold text-slate-900">
            {formatCurrencyBRL(invoice.amount, invoice.currency, locale)}
          </span>
        </span>
        <span
          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ring-1 ring-inset ${tone.badge}`}
        >
          <span className={`h-1.5 w-1.5 rounded-full ${tone.dot}`} aria-hidden />
          {invoiceStatusLabel(invoice.status)}
        </span>
      </button>

      {expanded ? <InvoiceDetailPanel invoiceId={invoice.id} fallback={invoice} locale={locale} /> : null}
    </>
  );
};

// ---------------------------------------------------------------------------
// Detalhe da fatura (lazy: busca /invoices/:id ao expandir)
// ---------------------------------------------------------------------------

interface InvoiceDetailPanelProps {
  readonly invoiceId: string;
  readonly fallback: SaasInvoiceListItem;
  readonly locale?: string;
}

interface DetailState {
  readonly loading: boolean;
  readonly errorCode?: string;
  readonly detail: SaasInvoiceDetail | null;
}

const InvoiceDetailPanel = ({ invoiceId, fallback, locale }: InvoiceDetailPanelProps) => {
  const [state, setState] = useState<DetailState>({ loading: true, detail: null });

  useEffect(() => {
    const controller = new AbortController();
    setState({ loading: true, detail: null });
    billingSaasApi
      .getInvoice(invoiceId, controller.signal)
      .then((detail) => {
        if (controller.signal.aborted) return;
        setState({ loading: false, detail });
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        const code = error instanceof BillingSaasApiError ? error.code : undefined;
        setState({ loading: false, errorCode: code, detail: null });
      });
    return () => controller.abort();
  }, [invoiceId]);

  return (
    <div className="border-t border-slate-100 bg-slate-50/60 px-4 py-4">
      {state.loading ? (
        <p className="flex items-center gap-2 text-xs text-slate-500">
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
          Carregando detalhes…
        </p>
      ) : state.errorCode ? (
        <p className="flex items-center gap-1.5 text-xs text-rose-600">
          <AlertCircle className="h-3.5 w-3.5" aria-hidden />
          {billingErrorMessage(state.errorCode)}
        </p>
      ) : (
        <div className="space-y-4">
          {state.detail && state.detail.lines.length > 0 ? (
            <div>
              <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-400">
                Itens
              </p>
              <ul className="divide-y divide-slate-100 rounded-lg border border-slate-100 bg-white">
                {state.detail.lines.map((line) => (
                  <li key={line.id} className="flex items-center justify-between px-3 py-2 text-sm">
                    <span className="min-w-0 truncate text-slate-700">{line.description}</span>
                    <span className="ml-3 shrink-0 font-medium text-slate-900">
                      {formatCurrencyBRL(line.amount, line.currency, locale)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {/* Evidência de liquidação — vem do servidor, nunca inferida no front. */}
          {(state.detail ?? fallback).hasSettlementEvidence ? (
            <p className="flex items-center gap-1.5 text-xs text-emerald-700">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden />
              Pagamento confirmado em {formatDate((state.detail ?? fallback).paidAt, locale)}
            </p>
          ) : null}

          {/* Refs externas (já mascaradas pelo servidor). */}
          {state.detail && state.detail.externalRefs.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {state.detail.externalRefs.map((ref, i) => (
                <span
                  key={`${ref.provider}-${ref.externalObjectId}-${i}`}
                  className="inline-flex items-center gap-1 rounded-md bg-white px-2 py-0.5 text-[11px] text-slate-500 ring-1 ring-inset ring-slate-100"
                >
                  {ref.provider}/{ref.environment}: {ref.externalObjectId}
                </span>
              ))}
            </div>
          ) : null}

          {/* Ações de pagamento por fatura. */}
          <PaymentActions invoice={state.detail ?? fallback} />
        </div>
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------

const EmptyInvoices = () => (
  <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center">
    <Receipt className="mx-auto h-6 w-6 text-slate-400" aria-hidden />
    <p className="mt-2 text-sm font-medium text-slate-700">Nenhuma fatura por aqui</p>
    <p className="mt-1 text-xs text-slate-500">
      Suas faturas aparecerão aqui assim que forem emitidas.
    </p>
  </div>
);

const InvoicesSkeleton = () => (
  <div className="space-y-3" aria-busy="true" aria-label="Carregando faturas">
    <div className="h-5 w-28 animate-pulse rounded bg-slate-200" />
    {Array.from({ length: 3 }).map((_, i) => (
      <div key={i} className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3">
        <div className="h-4 w-4 animate-pulse rounded bg-slate-100" />
        <div className="flex-1 space-y-1.5">
          <div className="h-3.5 w-40 animate-pulse rounded bg-slate-200" />
          <div className="h-3 w-24 animate-pulse rounded bg-slate-100" />
        </div>
        <div className="h-4 w-16 animate-pulse rounded bg-slate-200" />
        <div className="h-5 w-20 animate-pulse rounded-full bg-slate-100" />
      </div>
    ))}
  </div>
);

const ErrorPanel = ({ message, onRetry }: { message: string; onRetry: () => void }) => (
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

export default InvoicesArea;
