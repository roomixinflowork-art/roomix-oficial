import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  CreditCard,
  Download,
  Eye,
  FileText,
  Loader2,
  Lock,
  Receipt,
  RefreshCw,
  Shield,
  Sparkles,
} from "lucide-react";
import {
  billingService,
  type BillingAddon,
  type BillingInvoice,
  type BillingSummary,
} from "../services/billingService";

type Props = {
  propertyId: string;
  showToast: (message: string, type?: "success" | "error" | "info") => void;
  isReadOnly?: boolean;
};

const PAYMENT_DISCLAIMER =
  "A Roomix não recebe, retém ou intermedia valores. Os pagamentos são processados pela conta conectada da própria propriedade.";

const STATUS_LABELS: Record<string, string> = {
  ativo: "Ativo",
  pendente: "Pendente",
  vencido: "Vencido",
  cancelado: "Cancelado",
  teste: "Teste",
  draft: "Rascunho",
  open: "Aberta",
  paid: "Paga",
  overdue: "Vencida",
  cancelled: "Cancelada",
  void: "Sem efeito",
  not_contracted: "Não contratado",
  requested: "Solicitado",
  in_review: "Em análise",
  active: "Ativo",
  blocked_by_plan: "Bloqueado pelo plano",
  preparing: "Em preparação",
};

const STATUS_STYLES: Record<string, string> = {
  ativo: "border-emerald-200 bg-emerald-50 text-emerald-700",
  active: "border-emerald-200 bg-emerald-50 text-emerald-700",
  paid: "border-emerald-200 bg-emerald-50 text-emerald-700",
  teste: "border-blue-200 bg-blue-50 text-blue-700",
  requested: "border-blue-200 bg-blue-50 text-blue-700",
  in_review: "border-amber-200 bg-amber-50 text-amber-700",
  preparing: "border-amber-200 bg-amber-50 text-amber-700",
  pendente: "border-amber-200 bg-amber-50 text-amber-700",
  open: "border-amber-200 bg-amber-50 text-amber-700",
  overdue: "border-red-200 bg-red-50 text-red-700",
  vencido: "border-red-200 bg-red-50 text-red-700",
  cancelado: "border-zinc-200 bg-zinc-100 text-zinc-600",
  cancelled: "border-zinc-200 bg-zinc-100 text-zinc-600",
  void: "border-zinc-200 bg-zinc-100 text-zinc-600",
  not_contracted: "border-border-subtle bg-surface-muted text-text-muted",
  blocked_by_plan: "border-border-subtle bg-surface-muted text-text-muted",
};

const formatMoney = (amount: number, currency = "BRL") =>
  new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency,
    maximumFractionDigits: 2,
  }).format(Number(amount || 0));

const formatDate = (value?: string | null) => {
  if (!value) return "Não gerada";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Não gerada";
  return new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "short", year: "numeric" }).format(date);
};

const statusLabel = (status: string) => STATUS_LABELS[status] || status;

const statusClass = (status: string) =>
  STATUS_STYLES[status] || "border-border-subtle bg-surface-muted text-text-muted";

const StatusPill = ({ status }: { status: string }) => (
  <span className={`inline-flex items-center rounded-lg border px-2.5 py-1 text-xs font-bold ${statusClass(status)}`}>
    {statusLabel(status)}
  </span>
);

const EmptyInvoices = () => (
  <div className="rounded-xl border border-dashed border-border-subtle bg-surface-muted/40 p-8 text-center">
    <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-xl border border-border-subtle bg-white text-text-muted">
      <Receipt size={18} />
    </div>
    <h4 className="text-sm font-black text-text-main">Nenhuma fatura emitida ainda</h4>
    <p className="mt-2 text-sm text-text-muted">
      A próxima cobrança aparece como previsão enquanto a fatura real ainda não foi gerada.
    </p>
  </div>
);

type AddonRowProps = {
  addon: BillingAddon;
  onRequest: (addonId: string) => void;
  requesting: boolean;
  isReadOnly?: boolean;
};

const AddonRow: React.FC<AddonRowProps> = ({
  addon,
  onRequest,
  requesting,
  isReadOnly,
}) => {
  const canRequest =
    addon.id === "integrated_payments" &&
    !isReadOnly &&
    !["active", "requested", "in_review", "preparing"].includes(addon.status);

  return (
    <div className="flex flex-col gap-3 border-b border-border-subtle py-4 last:border-0 md:flex-row md:items-center md:justify-between">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <h4 className="text-sm font-black text-text-main">{addon.label}</h4>
          <StatusPill status={addon.status} />
        </div>
        <p className="mt-1 text-sm leading-relaxed text-text-muted">{addon.description}</p>
        {addon.note && <p className="mt-1 text-xs font-bold text-text-muted">{addon.note}</p>}
      </div>
      {canRequest && (
        <button
          type="button"
          onClick={() => onRequest(addon.id)}
          disabled={requesting}
          className="inline-flex items-center justify-center gap-2 rounded-lg bg-text-main px-4 py-2 text-xs font-black text-white transition-colors hover:bg-black disabled:cursor-not-allowed disabled:opacity-60"
        >
          {requesting ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
          Solicitar
        </button>
      )}
    </div>
  );
};

const InvoiceActions = ({ invoice }: { invoice: BillingInvoice }) => (
  <div className="flex flex-wrap gap-2">
    <button
      type="button"
      disabled={!invoice.actions.viewAvailable}
      onClick={() => {
        if (invoice.externalInvoiceUrl) window.open(invoice.externalInvoiceUrl, "_blank", "noopener,noreferrer");
      }}
      className="inline-flex items-center gap-1.5 rounded-lg border border-border-subtle px-3 py-2 text-xs font-bold text-text-main transition-colors hover:border-text-vibrant hover:text-text-vibrant disabled:cursor-not-allowed disabled:opacity-45"
    >
      <Eye size={14} />
      {invoice.actions.viewAvailable ? "Visualizar" : "Indisponível"}
    </button>
    <button
      type="button"
      disabled={!invoice.actions.downloadAvailable}
      onClick={() => {
        if (invoice.pdfUrl) window.open(invoice.pdfUrl, "_blank", "noopener,noreferrer");
      }}
      className="inline-flex items-center gap-1.5 rounded-lg border border-border-subtle px-3 py-2 text-xs font-bold text-text-main transition-colors hover:border-text-vibrant hover:text-text-vibrant disabled:cursor-not-allowed disabled:opacity-45"
    >
      <Download size={14} />
      {invoice.actions.downloadAvailable ? "Baixar" : "Sem PDF"}
    </button>
  </div>
);

export const BillingPlanPanel: React.FC<Props> = ({ propertyId, showToast, isReadOnly }) => {
  const [summary, setSummary] = useState<BillingSummary | null>(null);
  const [invoices, setInvoices] = useState<BillingInvoice[]>([]);
  const [loading, setLoading] = useState(true);
  const [requestingAddon, setRequestingAddon] = useState<string | null>(null);

  const loadBilling = useCallback(async () => {
    try {
      setLoading(true);
      const [nextSummary, nextInvoices] = await Promise.all([
        billingService.getSummary(propertyId),
        billingService.listInvoices(propertyId),
      ]);
      setSummary(nextSummary);
      setInvoices(nextInvoices);
    } catch (error: any) {
      const code = error?.code || error?.message;
      if (error?.status === 403 || code === "FORBIDDEN") {
        showToast("Seu perfil não permite ver o plano desta propriedade.", "error");
      } else {
        showToast("Não foi possível carregar Plano/Faturas agora.", "error");
      }
    } finally {
      setLoading(false);
    }
  }, [propertyId, showToast]);

  useEffect(() => {
    void loadBilling();
  }, [loadBilling]);

  const addOns = useMemo(() => summary?.addOns || [], [summary]);

  const handleRequestAddon = async (addonId: string) => {
    if (isReadOnly) {
      showToast("Seu perfil não permite solicitar alterações nesta propriedade.", "info");
      return;
    }
    try {
      setRequestingAddon(addonId);
      const result = await billingService.requestAddon(propertyId, addonId);
      setSummary((current) =>
        current
          ? {
              ...current,
              addOns: current.addOns.map((addon) =>
                addon.id === result.addOn.id ? result.addOn : addon,
              ),
            }
          : current,
      );
      showToast(`Solicitação registrada. Status: ${statusLabel(result.request.status)}.`, "success");
      await loadBilling();
    } catch (error: any) {
      if (error?.status === 403) {
        showToast("Seu perfil não permite enviar esta solicitação.", "error");
      } else {
        showToast("Não foi possível registrar a solicitação agora.", "error");
      }
    } finally {
      setRequestingAddon(null);
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-[360px] items-center justify-center rounded-2xl border border-border-subtle bg-white">
        <Loader2 size={24} className="animate-spin text-text-muted" />
      </div>
    );
  }

  if (!summary) {
    return (
      <div className="rounded-2xl border border-red-100 bg-red-50 p-6 text-sm font-bold text-red-700">
        Não foi possível carregar o plano desta propriedade.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-border-subtle bg-white p-6 shadow-sm">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0">
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-border-subtle bg-surface-muted text-text-vibrant">
                <CreditCard size={18} />
              </span>
              <StatusPill status={summary.plan.status} />
              <span className="rounded-lg border border-border-subtle bg-surface-muted px-2.5 py-1 text-xs font-bold text-text-muted">
                {summary.plan.billingCycle === "annual" ? "Ciclo anual" : "Ciclo mensal"}
              </span>
            </div>
            <h2 className="text-3xl font-black tracking-tight text-text-main">{summary.plan.name}</h2>
            <p className="mt-2 max-w-2xl text-sm leading-relaxed text-text-muted">
              Plano ativo para {summary.propertyName}. Os dados de fatura abaixo são sempre isolados por propriedade.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadBilling()}
            className="inline-flex items-center justify-center gap-2 rounded-lg border border-border-subtle px-4 py-2 text-xs font-black text-text-main transition-colors hover:border-text-vibrant hover:text-text-vibrant"
          >
            <RefreshCw size={14} />
            Atualizar
          </button>
        </div>

        <div className="mt-6 grid grid-cols-1 gap-3 md:grid-cols-4">
          <div className="rounded-xl border border-border-subtle bg-surface-base p-4">
            <p className="text-xs font-bold text-text-muted">Valor do plano</p>
            <p className="mt-2 text-2xl font-black text-text-main">{formatMoney(summary.plan.amount, summary.plan.currency)}</p>
          </div>
          <div className="rounded-xl border border-border-subtle bg-surface-base p-4">
            <p className="text-xs font-bold text-text-muted">Unidades incluídas</p>
            <p className="mt-2 text-2xl font-black text-text-main">
              {summary.plan.includedUnits === null ? "Sob contrato" : summary.plan.includedUnits}
            </p>
          </div>
          <div className="rounded-xl border border-border-subtle bg-surface-base p-4">
            <p className="text-xs font-bold text-text-muted">Próxima cobrança</p>
            <p className="mt-2 text-lg font-black text-text-main">{formatDate(summary.nextInvoice.dueAt)}</p>
          </div>
          <div className="rounded-xl border border-border-subtle bg-surface-base p-4">
            <p className="text-xs font-bold text-text-muted">Faturas</p>
            <p className="mt-2 text-2xl font-black text-text-main">{summary.invoiceSummary.total}</p>
          </div>
        </div>
      </section>

      <section className="grid grid-cols-1 gap-6 xl:grid-cols-[1.1fr_0.9fr]">
        <div className="rounded-2xl border border-border-subtle bg-white p-6 shadow-sm">
          <div className="mb-5 flex items-center gap-2">
            <CheckCircle2 size={18} className="text-text-vibrant" />
            <h3 className="text-base font-black text-text-main">O que está incluso</h3>
          </div>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <p className="mb-3 text-xs font-black uppercase tracking-widest text-text-muted">Módulos essenciais</p>
              <div className="space-y-2">
                {summary.plan.modulesEssential.map((moduleName) => (
                  <div key={moduleName} className="flex items-center gap-2 text-sm font-bold text-text-main">
                    <CheckCircle2 size={15} className="text-emerald-600" />
                    {moduleName}
                  </div>
                ))}
              </div>
            </div>
            <div>
              <p className="mb-3 text-xs font-black uppercase tracking-widest text-text-muted">Opcionais e extensões</p>
              <div className="space-y-2">
                {summary.plan.modulesOptional.map((moduleName) => (
                  <div key={moduleName} className="flex items-center gap-2 text-sm font-bold text-text-main">
                    <Sparkles size={15} className="text-text-vibrant" />
                    {moduleName}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>

        <div className="rounded-2xl border border-border-subtle bg-white p-6 shadow-sm">
          <div className="mb-4 flex items-center gap-2">
            <FileText size={18} className="text-text-vibrant" />
            <h3 className="text-base font-black text-text-main">Próxima fatura</h3>
          </div>
          <div className="rounded-xl border border-border-subtle bg-surface-base p-4">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-sm font-black text-text-main">{formatMoney(summary.nextInvoice.amount, summary.nextInvoice.currency)}</p>
                <p className="mt-1 text-sm text-text-muted">Vencimento previsto em {formatDate(summary.nextInvoice.dueAt)}</p>
              </div>
              <StatusPill status={summary.nextInvoice.status === "planned" ? "open" : "draft"} />
            </div>
            <p className="mt-4 text-sm leading-relaxed text-text-muted">{summary.nextInvoice.note}</p>
          </div>
        </div>
      </section>

      <section className="rounded-2xl border border-border-subtle bg-white p-6 shadow-sm">
        <div className="mb-2 flex items-center gap-2">
          <Shield size={18} className="text-text-vibrant" />
          <h3 className="text-base font-black text-text-main">Add-ons e serviços contratados</h3>
        </div>
        <p className="mb-4 text-sm leading-relaxed text-text-muted">{PAYMENT_DISCLAIMER}</p>
        <div className="divide-y divide-border-subtle">
          {addOns.map((addon) => (
            <AddonRow
              key={addon.id}
              addon={addon}
              onRequest={handleRequestAddon}
              requesting={requestingAddon === addon.id}
              isReadOnly={isReadOnly}
            />
          ))}
        </div>
      </section>

      <section className="rounded-2xl border border-border-subtle bg-white p-6 shadow-sm">
        <div className="mb-5 flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
          <div>
            <h3 className="text-base font-black text-text-main">Histórico de faturas</h3>
            <p className="text-sm text-text-muted">Emissão, vencimento, status e referências disponíveis para esta propriedade.</p>
          </div>
          <div className="flex flex-wrap gap-2 text-xs font-bold text-text-muted">
            <span className="rounded-lg bg-surface-muted px-2.5 py-1">{summary.invoiceSummary.paid} pagas</span>
            <span className="rounded-lg bg-surface-muted px-2.5 py-1">{summary.invoiceSummary.open} abertas</span>
            <span className="rounded-lg bg-surface-muted px-2.5 py-1">{summary.invoiceSummary.overdue} vencidas</span>
          </div>
        </div>

        {invoices.length === 0 ? (
          <EmptyInvoices />
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-border-subtle text-left">
              <thead>
                <tr className="text-xs font-black uppercase tracking-widest text-text-muted">
                  <th className="py-3 pr-4">Fatura</th>
                  <th className="py-3 pr-4">Vencimento</th>
                  <th className="py-3 pr-4">Valor</th>
                  <th className="py-3 pr-4">Método</th>
                  <th className="py-3 pr-4">Status</th>
                  <th className="py-3 pr-0">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle">
                {invoices.map((invoice) => (
                  <tr key={invoice.id} className="align-top text-sm">
                    <td className="py-4 pr-4">
                      <div className="font-black text-text-main">{invoice.invoiceNumber}</div>
                      <div className="mt-1 text-xs font-bold text-text-muted">{invoice.externalReference || "Sem referência externa"}</div>
                    </td>
                    <td className="py-4 pr-4 text-text-main">{formatDate(invoice.dueAt)}</td>
                    <td className="py-4 pr-4 font-black text-text-main">{formatMoney(invoice.amount, invoice.currency)}</td>
                    <td className="py-4 pr-4 text-text-muted">{invoice.paymentMethod || invoice.gatewayProvider || "Não informado"}</td>
                    <td className="py-4 pr-4">
                      <StatusPill status={invoice.status} />
                    </td>
                    <td className="py-4 pr-0">
                      <InvoiceActions invoice={invoice} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="mt-5 flex items-start gap-3 rounded-xl border border-border-subtle bg-surface-muted/40 p-4">
          <AlertCircle size={17} className="mt-0.5 text-text-vibrant" />
          <p className="text-sm leading-relaxed text-text-muted">
            Esta área não executa cobranças reais. Quando um PDF ou URL externa não existir, a ação fica indisponível sem disparar erro.
          </p>
        </div>
      </section>

      {isReadOnly && (
        <div className="flex items-center gap-2 rounded-xl border border-border-subtle bg-surface-muted p-4 text-sm font-bold text-text-muted">
          <Lock size={16} />
          Seu perfil está em modo somente leitura para solicitações comerciais.
        </div>
      )}
    </div>
  );
};
