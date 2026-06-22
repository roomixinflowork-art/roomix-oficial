// Roomix Billing & Payments Production Delivery (006) — Incremento I8. Domínio A.
//
// AÇÕES DE PAGAMENTO por fatura (área do CLIENTE / SaaS). Tenant-scoped.
//
//   • "Pagar com cartão" -> POST /api/billing/invoices/:id/payments/checkout ->
//     recebe { url } e REDIRECIONA (window.location.assign) para o Checkout HOSTED
//     do Stripe. O Roomix NUNCA coleta/manipula cartão; NUNCA marca paid.
//   • "Portal Stripe" -> mostrado só quando a fatura tem ref externa Stripe
//     (capacidade existente); se a rota não estiver disponível, degrada com aviso.
//   • Pix BTG -> POST .../payments/pix. Hoje retorna awaiting_btg_enablement
//     (capability-detection): a UI mostra "Pix em habilitação" claro. Quando a API
//     retornar o QR/copia-e-cola, o componente PixCharge exibe QR + copiar.
//   • Link BTG -> POST .../payments/link. Idem Pix.
//
// Estados por ação: indisponível / aguardando habilitação / erro / sucesso / loading.
// NUNCA segredo no front. NUNCA dados de Pix inventados.

import { useCallback, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  ExternalLink,
  Link2,
  Loader2,
  QrCode,
} from "lucide-react";
import {
  billingSaasApi,
  BillingSaasApiError,
  type SaasInvoiceDetail,
  type SaasInvoiceListItem,
  type SaasPixCharge,
} from "./billingSaasApi";
import { billingErrorMessage } from "./billingSaasFormat";

// ---------------------------------------------------------------------------
// PixCharge — exibe o copia-e-cola + QR (quando a API retorna), com placeholder
// claro enquanto o Pix BTG não está habilitado. NUNCA inventa payload.
// ---------------------------------------------------------------------------

interface PixChargeProps {
  readonly charge: SaasPixCharge;
}

const PixCharge = ({ charge }: PixChargeProps) => {
  const [copied, setCopied] = useState(false);
  const hasPayload = charge.copyPaste.trim().length > 0;
  const hasQrImage = charge.qrImageDataUrl.trim().length > 0;

  const handleCopy = useCallback(async () => {
    if (!hasPayload) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(charge.copyPaste);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 2500);
      }
    } catch {
      // Falha de clipboard não vaza nada; o usuário pode copiar manualmente.
      setCopied(false);
    }
  }, [charge.copyPaste, hasPayload]);

  return (
    <div className="mt-3 rounded-xl border border-slate-200 bg-white p-4">
      <div className="flex items-center gap-2 text-sm font-medium text-slate-700">
        <QrCode className="h-4 w-4 text-slate-500" aria-hidden />
        Pagar com Pix
      </div>

      <div className="mt-3 flex flex-col items-center gap-3 sm:flex-row sm:items-start">
        <div className="flex h-40 w-40 shrink-0 items-center justify-center rounded-lg border border-dashed border-slate-300 bg-slate-50">
          {hasQrImage ? (
            <img
              src={charge.qrImageDataUrl}
              alt="QR Code Pix"
              className="h-36 w-36 object-contain"
            />
          ) : (
            <div className="px-3 text-center text-xs text-slate-500">
              <QrCode className="mx-auto mb-1 h-6 w-6 text-slate-400" aria-hidden />
              QR disponível quando o Pix BTG for habilitado
            </div>
          )}
        </div>

        <div className="min-w-0 flex-1">
          <p className="text-xs font-medium text-slate-500">Pix copia e cola</p>
          {hasPayload ? (
            <>
              <p className="mt-1 break-all rounded-md bg-slate-50 p-2 font-mono text-[11px] leading-snug text-slate-700">
                {charge.copyPaste}
              </p>
              <button
                type="button"
                onClick={handleCopy}
                className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
              >
                {copied ? (
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" aria-hidden />
                ) : (
                  <Copy className="h-3.5 w-3.5" aria-hidden />
                )}
                {copied ? "Copiado" : "Copiar código"}
              </button>
            </>
          ) : (
            <p className="mt-1 text-xs text-slate-500">
              O código copia-e-cola aparecerá aqui assim que o Pix BTG for habilitado.
            </p>
          )}
          {charge.expiresAt ? (
            <p className="mt-2 text-[11px] text-slate-400">Expira em {charge.expiresAt}</p>
          ) : null}
        </div>
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// PaymentActions
// ---------------------------------------------------------------------------

type ActionKind = "checkout" | "pix" | "link";
type Phase = "idle" | "loading" | "awaiting_btg" | "error" | "success";

interface ActionState {
  readonly phase: Phase;
  readonly message?: string;
}

const IDLE: ActionState = { phase: "idle" };

export interface PaymentActionsProps {
  /** Fatura (item da lista ou detalhe). Só precisa de id/status/refs. */
  readonly invoice: SaasInvoiceListItem | SaasInvoiceDetail;
  /** Layout compacto (linha de tabela) vs. completo (card de detalhe). */
  readonly compact?: boolean;
}

const isDetail = (
  invoice: SaasInvoiceListItem | SaasInvoiceDetail,
): invoice is SaasInvoiceDetail =>
  Array.isArray((invoice as SaasInvoiceDetail).externalRefs);

/** Há ref externa Stripe? (habilita o botão "Portal Stripe" só quando faz sentido) */
const hasStripeRef = (invoice: SaasInvoiceListItem | SaasInvoiceDetail): boolean => {
  if (isDetail(invoice)) {
    return invoice.externalRefs.some((ref) => ref.provider.toLowerCase() === "stripe");
  }
  return String(invoice.provider ?? "").toLowerCase() === "stripe";
};

export const PaymentActions = ({ invoice, compact = false }: PaymentActionsProps) => {
  const [checkout, setCheckout] = useState<ActionState>(IDLE);
  const [pix, setPix] = useState<ActionState>(IDLE);
  const [link, setLink] = useState<ActionState>(IDLE);
  const [pixCharge, setPixCharge] = useState<SaasPixCharge | null>(null);

  // Faturas liquidadas/anuladas não oferecem pagamento.
  const isPayable =
    invoice.status === "open" || invoice.status === "overdue" || invoice.status === "draft";

  const handleCheckout = useCallback(async () => {
    setCheckout({ phase: "loading" });
    try {
      const result = await billingSaasApi.startCheckout(invoice.id);
      // SUCESSO: redireciona ao Checkout HOSTED do Stripe (nada de cartão no Roomix).
      setCheckout({ phase: "success" });
      if (result.url && typeof window !== "undefined") {
        window.location.assign(result.url);
      }
    } catch (error) {
      const code = error instanceof BillingSaasApiError ? error.code : undefined;
      setCheckout({ phase: "error", message: billingErrorMessage(code) });
    }
  }, [invoice.id]);

  const handlePix = useCallback(async () => {
    setPix({ phase: "loading" });
    setPixCharge(null);
    try {
      const charge = await billingSaasApi.createPixCharge(invoice.id);
      setPixCharge(charge);
      setPix({ phase: "success" });
    } catch (error) {
      if (error instanceof BillingSaasApiError && error.isAwaitingBtgEnablement) {
        setPix({
          phase: "awaiting_btg",
          message: "Pix em habilitação. Em breve você poderá pagar via Pix BTG.",
        });
        return;
      }
      const code = error instanceof BillingSaasApiError ? error.code : undefined;
      setPix({ phase: "error", message: billingErrorMessage(code) });
    }
  }, [invoice.id]);

  const handleLink = useCallback(async () => {
    setLink({ phase: "loading" });
    try {
      const result = await billingSaasApi.createPaymentLink(invoice.id);
      if (result.url && typeof window !== "undefined") {
        setLink({ phase: "success" });
        window.open(result.url, "_blank", "noopener,noreferrer");
        return;
      }
      // Sem URL: trata como aguardando habilitação (a API ainda não fornece o link).
      setLink({
        phase: "awaiting_btg",
        message: "Link de pagamento em habilitação.",
      });
    } catch (error) {
      if (error instanceof BillingSaasApiError && error.isAwaitingBtgEnablement) {
        setLink({
          phase: "awaiting_btg",
          message: "Link de pagamento em habilitação. Em breve disponível via BTG.",
        });
        return;
      }
      const code = error instanceof BillingSaasApiError ? error.code : undefined;
      setLink({ phase: "error", message: billingErrorMessage(code) });
    }
  }, [invoice.id]);

  if (!isPayable) {
    return (
      <p className="text-xs text-slate-400">
        {invoice.status === "paid" ? "Fatura quitada" : "Sem ações de pagamento"}
      </p>
    );
  }

  const showPortal = hasStripeRef(invoice);

  return (
    <div className={compact ? "flex flex-wrap items-center gap-2" : "space-y-3"}>
      <div className="flex flex-wrap items-center gap-2">
        {/* Pagar com cartão (Stripe Checkout hosted) */}
        <button
          type="button"
          onClick={handleCheckout}
          disabled={checkout.phase === "loading"}
          className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-slate-800 disabled:opacity-60"
        >
          {checkout.phase === "loading" ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
          ) : (
            <CreditCard className="h-3.5 w-3.5" aria-hidden />
          )}
          Pagar com cartão
        </button>

        {/* Portal Stripe (só quando há vínculo Stripe) */}
        {showPortal ? (
          <a
            href="/api/billing/portal"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
          >
            <ExternalLink className="h-3.5 w-3.5" aria-hidden />
            Portal Stripe
          </a>
        ) : null}

        {/* Pix BTG (capability-detection) */}
        <button
          type="button"
          onClick={handlePix}
          disabled={pix.phase === "loading"}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-60"
        >
          {pix.phase === "loading" ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
          ) : (
            <QrCode className="h-3.5 w-3.5" aria-hidden />
          )}
          Pix
        </button>

        {/* Link de pagamento BTG (capability-detection) */}
        <button
          type="button"
          onClick={handleLink}
          disabled={link.phase === "loading"}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-60"
        >
          {link.phase === "loading" ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
          ) : (
            <Link2 className="h-3.5 w-3.5" aria-hidden />
          )}
          Link de pagamento
        </button>
      </div>

      {/* Mensagens de estado (erro / aguardando habilitação) */}
      {checkout.phase === "error" && checkout.message ? (
        <StatusLine tone="error" text={checkout.message} />
      ) : null}

      {pix.phase === "awaiting_btg" && pix.message ? (
        <StatusLine tone="pending" text={pix.message} />
      ) : null}
      {pix.phase === "error" && pix.message ? (
        <StatusLine tone="error" text={pix.message} />
      ) : null}
      {pixCharge ? <PixCharge charge={pixCharge} /> : null}

      {link.phase === "awaiting_btg" && link.message ? (
        <StatusLine tone="pending" text={link.message} />
      ) : null}
      {link.phase === "error" && link.message ? (
        <StatusLine tone="error" text={link.message} />
      ) : null}
    </div>
  );
};

// ---------------------------------------------------------------------------

interface StatusLineProps {
  readonly tone: "error" | "pending";
  readonly text: string;
}

const StatusLine = ({ tone, text }: StatusLineProps) => {
  const isError = tone === "error";
  return (
    <p
      className={
        isError
          ? "flex items-start gap-1.5 text-xs text-rose-600"
          : "flex items-start gap-1.5 text-xs text-amber-600"
      }
    >
      {isError ? (
        <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
      ) : (
        <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
      )}
      <span>{text}</span>
    </p>
  );
};

export default PaymentActions;
