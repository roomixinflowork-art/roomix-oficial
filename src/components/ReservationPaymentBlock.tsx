import React, { useState, useEffect, useCallback } from "react";
import {
  CreditCard,
  ExternalLink,
  Copy,
  Check,
  Clock,
  AlertCircle,
  Loader2,
  Plus,
  Receipt,
  DollarSign,
  Lock,
} from "lucide-react";
import {
  paymentGatewayService,
  type GatewayConnectionPublic,
  type PaymentRecord,
  type PaymentProvider,
  type PaymentRecordType,
} from "../services/paymentGatewayService";

type Props = {
  propertyId: string;
  reservationId: string;
  totalAmount?: number | null;
  currency?: string;
  showToast: (message: string, type?: "success" | "error" | "info") => void;
  isReadOnly?: boolean;
  paymentGatewaysEnabled?: boolean;
};

const STATUS_COLORS: Record<string, string> = {
  pending: "bg-amber-100 text-amber-700 border-amber-200",
  approved: "bg-emerald-100 text-emerald-700 border-emerald-200",
  rejected: "bg-red-100 text-red-700 border-red-200",
  cancelled: "bg-zinc-100 text-zinc-600 border-zinc-200",
  refunded: "bg-blue-100 text-blue-700 border-blue-200",
  expired: "bg-zinc-100 text-zinc-500 border-zinc-200",
  failed: "bg-red-100 text-red-700 border-red-200",
  in_process: "bg-sky-100 text-sky-700 border-sky-200",
  in_mediation: "bg-violet-100 text-violet-700 border-violet-200",
};

const STATUS_LABELS: Record<string, string> = {
  pending: "Pendente",
  approved: "Aprovado",
  rejected: "Rejeitado",
  cancelled: "Cancelado",
  refunded: "Reembolsado",
  expired: "Expirado",
  failed: "Falhou",
  in_process: "Em processamento",
  in_mediation: "Em mediação",
};

const PROVIDER_LABELS: Record<string, string> = {
  mercado_pago: "Mercado Pago",
  infinitepay: "InfinitePay",
};

export const ReservationPaymentBlock: React.FC<Props> = ({
  propertyId,
  reservationId,
  totalAmount,
  currency = "BRL",
  showToast,
  isReadOnly,
  paymentGatewaysEnabled = true,
}) => {
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [connections, setConnections] = useState<GatewayConnectionPublic[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [formProvider, setFormProvider] = useState<PaymentProvider>("mercado_pago");
  const [formAmount, setFormAmount] = useState("");
  const [formDescription, setFormDescription] = useState("");

  const loadData = useCallback(async () => {
    if (!paymentGatewaysEnabled) {
      setPayments([]);
      setConnections([]);
      setLoading(false);
      return;
    }
    try {
      setLoading(true);
      const [paymentsData, connsData] = await Promise.all([
        paymentGatewayService.listReservationPayments(propertyId, reservationId),
        paymentGatewayService.listConnections(propertyId),
      ]);
      setPayments(paymentsData);
      setConnections(connsData.filter((c) => c.status === "connected"));
    } catch {
      showToast("Erro ao carregar pagamentos.", "error");
    } finally {
      setLoading(false);
    }
  }, [propertyId, reservationId, showToast, paymentGatewaysEnabled]);

  useEffect(() => { loadData(); }, [loadData]);

  const activeConnections = connections.filter((c) => c.status === "connected");

  const handleCreatePayment = async () => {
    const amount = Number(formAmount);
    if (!amount || amount <= 0) {
      showToast("Informe um valor válido.", "error");
      return;
    }
    setCreating(true);
    try {
      const payment = await paymentGatewayService.createReservationPayment(propertyId, reservationId, {
        provider: formProvider,
        amount,
        type: "reservation" as PaymentRecordType,
        currency,
        description: formDescription || undefined,
        returnUrl: window.location.origin,
      });
      setPayments((prev) => [payment, ...prev]);
      setShowForm(false);
      setFormAmount("");
      setFormDescription("");
      showToast("Cobrança criada com sucesso.", "success");
    } catch (err: any) {
      showToast(err?.message || "Erro ao criar cobrança.", "error");
    } finally {
      setCreating(false);
    }
  };

  const handleCopyLink = (payment: PaymentRecord) => {
    if (!payment.paymentUrl) return;
    navigator.clipboard.writeText(payment.paymentUrl).then(() => {
      setCopiedId(payment.id);
      showToast("Link copiado!", "success");
      setTimeout(() => setCopiedId(null), 2000);
    });
  };

  const formatCurrency = (value: number) =>
    new Intl.NumberFormat("pt-BR", { style: "currency", currency }).format(value);

  const totalPaid = payments
    .filter((p) => p.status === "approved")
    .reduce((sum, p) => sum + p.amount, 0);
  const totalRefunded = payments
    .filter((p) => p.status === "refunded")
    .reduce((sum, p) => sum + p.amount, 0);
  const totalPending = payments
    .filter((p) => ["pending", "in_process", "in_mediation"].includes(p.status))
    .reduce((sum, p) => sum + p.amount, 0);
  const totalCharged = payments
    .filter((p) => !["cancelled", "failed", "expired"].includes(p.status))
    .reduce((sum, p) => sum + p.amount, 0);

  if (!paymentGatewaysEnabled) {
    return (
      <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
        <Lock size={14} className="inline mr-1" />
        Gateways de pagamento exigem plano Evolution ou Enterprise. Cobranças manuais continuam no fluxo operacional da reserva.
      </div>
    );
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-6">
        <Loader2 size={18} className="animate-spin text-text-muted" />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Receipt size={16} className="text-text-vibrant" />
          <h4 className="text-xs font-black uppercase tracking-widest text-text-main">Pagamentos</h4>
        </div>
        {totalAmount != null && totalAmount > 0 && (
          <div className="text-xs text-text-muted">
            <span className="font-bold text-emerald-600">{formatCurrency(totalPaid)}</span>
            <span className="mx-1">/</span>
            <span>{formatCurrency(totalAmount)}</span>
          </div>
        )}
      </div>

      {payments.length > 0 && (
        <div className="grid grid-cols-3 gap-2 text-[10px]">
          <div className="rounded-lg border border-border-subtle bg-surface-base p-2">
            <span className="block text-text-muted">Cobrado</span>
            <strong className="text-text-main">{formatCurrency(totalCharged)}</strong>
          </div>
          <div className="rounded-lg border border-border-subtle bg-surface-base p-2">
            <span className="block text-text-muted">Pendente</span>
            <strong className="text-amber-700">{formatCurrency(totalPending)}</strong>
          </div>
          <div className="rounded-lg border border-border-subtle bg-surface-base p-2">
            <span className="block text-text-muted">Reembolsado</span>
            <strong className="text-blue-700">{formatCurrency(totalRefunded)}</strong>
          </div>
        </div>
      )}

      {activeConnections.length === 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-700">
          <AlertCircle size={14} className="inline mr-1" />
          Nenhum gateway de pagamento conectado. Configure em Propriedade &gt; Pagamentos.
        </div>
      )}

      {payments.length > 0 && (
        <div className="space-y-2">
          {payments.map((payment) => (
            <div
              key={payment.id}
              className="rounded-lg border border-border-subtle p-3 bg-white flex items-center justify-between gap-3"
            >
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 mb-1">
                  <span className={`px-2 py-0.5 rounded text-[9px] font-bold uppercase border ${STATUS_COLORS[payment.status] || STATUS_COLORS.pending}`}>
                    {STATUS_LABELS[payment.status] || payment.status}
                  </span>
                  <span className="text-[9px] text-text-muted uppercase">
                    {PROVIDER_LABELS[payment.gatewayProvider] || payment.gatewayProvider}
                  </span>
                </div>
                <div className="flex items-center gap-3 text-xs">
                  <span className="font-bold text-text-main">{formatCurrency(payment.amount)}</span>
                  {payment.description && (
                    <span className="text-text-muted truncate max-w-[180px]">{payment.description}</span>
                  )}
                </div>
                <div className="flex items-center gap-2 mt-1 text-[10px] text-text-muted">
                  <span>{payment.internalReference}</span>
                  <span>{new Date(payment.createdAt).toLocaleDateString("pt-BR")}</span>
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {payment.paymentUrl && (
                  <>
                    <button
                      onClick={() => handleCopyLink(payment)}
                      className="p-1.5 rounded-md hover:bg-surface-muted transition-colors"
                      title="Copiar link"
                    >
                      {copiedId === payment.id ? <Check size={14} className="text-emerald-600" /> : <Copy size={14} className="text-text-muted" />}
                    </button>
                    <a
                      href={payment.paymentUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="p-1.5 rounded-md hover:bg-surface-muted transition-colors"
                      title="Abrir link"
                    >
                      <ExternalLink size={14} className="text-text-muted" />
                    </a>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {!isReadOnly && activeConnections.length > 0 && !showForm && (
        <button
          onClick={() => {
            setFormAmount(totalAmount && totalPaid < totalAmount ? String(totalAmount - totalPaid) : "");
            setShowForm(true);
          }}
          className="w-full py-2 rounded-lg border border-dashed border-border-subtle text-text-muted text-[10px] font-bold uppercase tracking-widest hover:bg-surface-muted hover:border-text-vibrant/30 hover:text-text-vibrant transition-all flex items-center justify-center gap-2"
        >
          <Plus size={12} /> Criar cobrança
        </button>
      )}

      {showForm && (
        <div className="rounded-lg border border-border-subtle p-4 bg-surface-base space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[9px] font-bold uppercase tracking-widest text-text-muted mb-1">
                Gateway
              </label>
              <select
                value={formProvider}
                onChange={(e) => setFormProvider(e.target.value as PaymentProvider)}
                className="w-full px-3 py-2 rounded-lg border border-border-subtle text-xs focus:outline-none focus:ring-2 focus:ring-text-vibrant/30"
              >
                {activeConnections.map((c) => (
                  <option key={c.provider} value={c.provider}>
                    {PROVIDER_LABELS[c.provider] || c.provider}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[9px] font-bold uppercase tracking-widest text-text-muted mb-1">
                Valor ({currency})
              </label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                value={formAmount}
                onChange={(e) => setFormAmount(e.target.value)}
                placeholder="0.00"
                className="w-full px-3 py-2 rounded-lg border border-border-subtle text-xs focus:outline-none focus:ring-2 focus:ring-text-vibrant/30"
              />
            </div>
          </div>
          <div>
            <label className="block text-[9px] font-bold uppercase tracking-widest text-text-muted mb-1">
              Descrição (opcional)
            </label>
            <input
              type="text"
              value={formDescription}
              onChange={(e) => setFormDescription(e.target.value)}
              placeholder="Ex: Reserva #ABC123 - Hospedagem"
              className="w-full px-3 py-2 rounded-lg border border-border-subtle text-xs focus:outline-none focus:ring-2 focus:ring-text-vibrant/30"
            />
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={handleCreatePayment}
              disabled={creating}
              className="px-4 py-2 rounded-lg bg-text-vibrant text-white text-[10px] font-bold uppercase tracking-widest hover:opacity-90 transition-all flex items-center gap-2 disabled:opacity-50"
            >
              {creating ? <Loader2 size={12} className="animate-spin" /> : <DollarSign size={12} />}
              Gerar link
            </button>
            <button
              onClick={() => setShowForm(false)}
              className="px-4 py-2 rounded-lg border border-border-subtle text-text-muted text-[10px] font-bold uppercase tracking-widest hover:bg-surface-muted transition-colors"
            >
              Cancelar
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default ReservationPaymentBlock;
