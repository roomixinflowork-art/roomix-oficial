import React, { useState, useEffect, useCallback } from "react";
import {
  CreditCard,
  Link as LinkIcon,
  Unlink,
  Check,
  AlertCircle,
  Loader2,
  ExternalLink,
  Shield,
  Settings2,
  Lock,
} from "lucide-react";
import {
  paymentGatewayService,
  type GatewayConnectionPublic,
  type PaymentProvider,
  type GatewayMode,
} from "../services/paymentGatewayService";
import { commercialRequestService } from "../services/commercialRequestService";

type Props = {
  propertyId: string;
  showToast: (message: string, type?: "success" | "error" | "info") => void;
  isReadOnly?: boolean;
  paymentGatewaysEnabled?: boolean;
  canSeeDiagnostics?: boolean;
};

const STATUS_LABELS: Record<string, { label: string; color: string }> = {
  connected: { label: "Conectado", color: "bg-emerald-100 text-emerald-700 border-emerald-200" },
  disconnected: { label: "Desconectado", color: "bg-zinc-100 text-zinc-600 border-zinc-200" },
  error: { label: "Erro", color: "bg-red-100 text-red-700 border-red-200" },
  expired: { label: "Expirado", color: "bg-amber-100 text-amber-700 border-amber-200" },
};

const MODE_LABELS: Record<GatewayMode, string> = {
  sandbox: "Homologação",
  production: "Produção",
};

const PAYMENT_DISCLAIMER =
  "A Roomix nao recebe, retem ou intermedia valores. Os pagamentos sao processados diretamente pela conta conectada da propriedade. Gateways sao usados apenas para reservas diretas/Rooms Direct e cobrancas manuais - nunca para OTAs.";

const formatRequestStatus = (status: string) => {
  const labels: Record<string, string> = {
    requested: "Solicitação enviada",
    in_review: "Em análise",
    approved: "Aprovada",
    rejected: "Recusada",
    completed: "Concluída",
    cancelled: "Cancelada",
  };
  return labels[status] || status;
};

export const PaymentGatewaySettings: React.FC<Props> = ({
  propertyId,
  showToast,
  isReadOnly,
  paymentGatewaysEnabled = true,
  canSeeDiagnostics = false,
}) => {
  const [connections, setConnections] = useState<GatewayConnectionPublic[]>([]);
  const [loading, setLoading] = useState(true);
  const [connectingProvider, setConnectingProvider] = useState<PaymentProvider | null>(null);
  const [infinitePayHandle, setInfinitePayHandle] = useState("");
  const [infinitePayToken, setInfinitePayToken] = useState("");
  const [showInfinitePayForm, setShowInfinitePayForm] = useState(false);

  const loadConnections = useCallback(async () => {
    if (!paymentGatewaysEnabled) {
      setConnections([]);
      setLoading(false);
      return;
    }
    try {
      setLoading(true);
      const conns = await paymentGatewayService.listConnections(propertyId);
      setConnections(conns);
      const ipConn = conns.find((c) => c.provider === "infinitepay");
      if (ipConn?.externalAccountId) setInfinitePayHandle(ipConn.externalAccountId);
    } catch {
      showToast("Erro ao carregar gateways de pagamento.", "error");
    } finally {
      setLoading(false);
    }
  }, [propertyId, showToast, paymentGatewaysEnabled]);

  useEffect(() => { loadConnections(); }, [loadConnections]);

  const getConnection = (provider: PaymentProvider) =>
    connections.find((c) => c.provider === provider);

  const requestCommercialActivation = async (
    requestedModule: string,
    requestedPlan: string | null,
    message: string,
    sourcePage = "property_settings_payments",
  ) => {
    if (isReadOnly) {
      showToast("Seu perfil nao permite solicitar alteracoes nesta propriedade.", "info");
      return null;
    }
    try {
      const request = await commercialRequestService.create(propertyId, {
        requestedModule,
        requestedPlan,
        message,
        sourcePage,
      });
      showToast(`Solicitacao enviada. Status: ${formatRequestStatus(request.status)}.`, "success");
      return request;
    } catch (err: any) {
      const code = err?.code || err?.message;
      if (err?.status === 403 || code === "FORBIDDEN") {
        showToast("Seu perfil nao permite enviar esta solicitacao.", "error");
        return null;
      }
      showToast("Nao foi possivel registrar a solicitacao agora.", "error");
      return null;
    }
  };

  const handleConnectMercadoPago = async (mode: GatewayMode = "sandbox") => {
    setConnectingProvider("mercado_pago");
    try {
      const result = await paymentGatewayService.startConnect(propertyId, "mercado_pago", { mode });
      if (result.status === "activation_required") {
        await requestCommercialActivation(
          "payment_gateway",
          mode === "production" ? "production" : "sandbox",
          `Ativacao Mercado Pago solicitada para ${MODE_LABELS[mode]}.`,
        );
        return;
      }
      if (result.redirectUrl) {
        window.location.href = result.redirectUrl;
        return;
      }
      showToast("Mercado Pago preparado para homologação.", "success");
      await loadConnections();
    } catch (err: any) {
      const code = err?.code || err?.message;
      if (code === "PAYMENT_PROVIDER_NOT_CONFIGURED" || code === "PAYMENT_PRODUCTION_CONNECT_BLOCKED") {
        await requestCommercialActivation(
          "payment_gateway",
          mode === "production" ? "production" : "sandbox",
          `Ativacao Mercado Pago solicitada para ${MODE_LABELS[mode]}.`,
        );
        return;
      }
      showToast("Nao foi possivel iniciar a configuração do Mercado Pago.", "error");
    } finally {
      setConnectingProvider(null);
    }
  };

  const handleConnectInfinitePay = async () => {
    if (!infinitePayHandle.trim()) {
      showToast("Informe o handle/tag da InfinitePay.", "error");
      return;
    }
    if (!infinitePayToken.trim()) {
      await requestCommercialActivation(
        "payment_gateway",
        "production",
        `Ativacao InfinitePay solicitada para o handle ${infinitePayHandle.trim()}.`,
      );
      return;
    }
    setConnectingProvider("infinitepay");
    try {
      await paymentGatewayService.connect(propertyId, "infinitepay", {
        handle: infinitePayHandle.trim(),
        accessToken: infinitePayToken.trim() || undefined,
      });
      showToast("InfinitePay conectada com sucesso.", "success");
      setShowInfinitePayForm(false);
      setInfinitePayToken("");
      await loadConnections();
    } catch (err: any) {
      showToast(err?.message || "Erro ao conectar InfinitePay.", "error");
    } finally {
      setConnectingProvider(null);
    }
  };

  const handleDisconnect = async (provider: PaymentProvider) => {
    try {
      await paymentGatewayService.disconnect(propertyId, provider);
      showToast(`${provider === "mercado_pago" ? "Mercado Pago" : "InfinitePay"} desconectado.`, "success");
      await loadConnections();
    } catch (err: any) {
      showToast(err?.message || "Erro ao desconectar gateway.", "error");
    }
  };

  const mpConn = getConnection("mercado_pago");
  const ipConn = getConnection("infinitepay");

  if (!paymentGatewaysEnabled) {
    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-5">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex h-9 w-9 items-center justify-center rounded-lg bg-amber-100 text-amber-700">
              <Lock size={17} />
            </div>
            <div className="space-y-2">
              <h3 className="text-sm font-black text-amber-950">Pagamentos integrados disponiveis mediante contratacao</h3>
              <p className="text-sm leading-relaxed text-amber-800">
                Ative Evolution ou Enterprise para conectar Mercado Pago, InfinitePay e gerar links por gateway.
              </p>
              <button
                type="button"
                onClick={() =>
                  void requestCommercialActivation(
                    "integrated_payments",
                    "Evolution",
                    "Solicitacao para ativar Pagamentos Integrados nesta propriedade.",
                    "property_settings_payments_plan_gate",
                  )
                }
                className="rounded-lg bg-amber-900 px-4 py-2 text-xs font-bold text-white transition-colors hover:bg-amber-950"
              >
                Solicitar upgrade
              </button>
            </div>
          </div>
        </div>
        <div className="rounded-xl border border-border-subtle bg-surface-base p-4">
          <div className="flex items-center gap-2 mb-3">
            <Shield size={16} className="text-text-vibrant" />
            <span className="text-[10px] font-black uppercase tracking-widest text-text-muted">
              Aviso importante
            </span>
          </div>
          <p className="text-xs text-text-muted leading-relaxed">{PAYMENT_DISCLAIMER}</p>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 size={24} className="animate-spin text-text-muted" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-border-subtle bg-surface-base p-4">
        <div className="flex items-center gap-2 mb-3">
          <Shield size={16} className="text-text-vibrant" />
          <span className="text-[10px] font-black uppercase tracking-widest text-text-muted">
            Aviso importante
          </span>
        </div>
        <p className="text-xs text-text-muted leading-relaxed">
          {PAYMENT_DISCLAIMER}
        </p>
      </div>

      {/* Mercado Pago */}
      <div className="rounded-xl border border-border-subtle bg-white overflow-hidden">
        <div className="px-5 py-4 border-b border-border-subtle flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-blue-50 flex items-center justify-center">
              <CreditCard size={20} className="text-blue-600" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-text-main">Mercado Pago</h3>
              <p className="text-[10px] text-text-muted">Checkout Pro - Pagamento via link</p>
            </div>
          </div>
          {mpConn && (
            <span className={`px-2.5 py-1 rounded-md text-[9px] font-black uppercase tracking-widest border ${STATUS_LABELS[mpConn.status]?.color || STATUS_LABELS.disconnected.color}`}>
              {STATUS_LABELS[mpConn.status]?.label || mpConn.status}
            </span>
          )}
          {!mpConn && (
            <span className={`px-2.5 py-1 rounded-md text-[9px] font-black uppercase tracking-widest border ${STATUS_LABELS.disconnected.color}`}>
              Desconectado
            </span>
          )}
        </div>
        <div className="px-5 py-4">
          {mpConn?.status === "connected" ? (
            <div className="space-y-3">
              <div className="flex items-center gap-2 text-xs text-text-muted">
                <Check size={14} className="text-emerald-600" />
                <span>Conta conectada: <strong>{mpConn.externalAccountId || "—"}</strong></span>
              </div>
              <div className="flex items-center gap-2 text-xs text-text-muted">
                <Shield size={14} />
                <span>Credenciais: <strong>{mpConn.hasAccessToken ? "configuradas no servidor" : "aguardando configuracao"}</strong></span>
              </div>
              <div className="flex items-center gap-2 text-xs text-text-muted">
                <Settings2 size={14} />
                <span>Modo: <strong>{MODE_LABELS[mpConn.mode]}</strong></span>
              </div>
              {mpConn.lastConnectedAt && (
                <div className="flex items-center gap-2 text-xs text-text-muted">
                  <LinkIcon size={14} />
                  <span>Conectado em: {new Date(mpConn.lastConnectedAt).toLocaleDateString("pt-BR")}</span>
                </div>
              )}
              {!isReadOnly && (
                <button
                  onClick={() => handleDisconnect("mercado_pago")}
                  className="mt-2 px-4 py-1.5 rounded-lg border border-red-200 bg-red-50 text-red-700 text-[10px] font-bold uppercase tracking-widest hover:bg-red-100 transition-colors flex items-center gap-2"
                >
                  <Unlink size={12} /> Desconectar
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              {mpConn?.lastError && (
                <div className="flex items-start gap-2 text-xs text-red-600 bg-red-50 p-2 rounded-lg">
                  <AlertCircle size={14} className="mt-0.5 shrink-0" />
                  <span>{mpConn.lastError}</span>
                </div>
              )}
              {!isReadOnly && (
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => handleConnectMercadoPago("sandbox")}
                    disabled={connectingProvider === "mercado_pago"}
                    className="px-4 py-2 rounded-lg bg-blue-600 text-white text-[10px] font-bold uppercase tracking-widest hover:bg-blue-700 transition-colors flex items-center gap-2 disabled:opacity-50"
                  >
                    {connectingProvider === "mercado_pago" ? <Loader2 size={12} className="animate-spin" /> : <LinkIcon size={12} />}
                    Solicitar homologação
                  </button>
                  <button
                    onClick={() => handleConnectMercadoPago("production")}
                    disabled={connectingProvider === "mercado_pago"}
                    className="px-4 py-2 rounded-lg bg-text-main text-white text-[10px] font-bold uppercase tracking-widest hover:bg-black transition-colors flex items-center gap-2 disabled:opacity-50"
                  >
                    {connectingProvider === "mercado_pago" ? <Loader2 size={12} className="animate-spin" /> : <ExternalLink size={12} />}
                    Solicitar produção
                  </button>
                </div>
              )}
              {canSeeDiagnostics && (
                <p className="text-[10px] font-bold text-text-muted">
                  Diagnostico: se OAuth/flag de produção nao estiverem configurados no servidor, a API retorna ativacao pendente e nao abre provider externo.
                </p>
              )}
            </div>
          )}
        </div>
      </div>

      {/* InfinitePay */}
      <div className="rounded-xl border border-border-subtle bg-white overflow-hidden">
        <div className="px-5 py-4 border-b border-border-subtle flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-violet-50 flex items-center justify-center">
              <span className="text-violet-600 font-black text-xs">IP</span>
            </div>
            <div>
              <h3 className="text-sm font-bold text-text-main">InfinitePay</h3>
              <p className="text-[10px] text-text-muted">Link de pagamento por handle</p>
            </div>
          </div>
          {ipConn && (
            <span className={`px-2.5 py-1 rounded-md text-[9px] font-black uppercase tracking-widest border ${STATUS_LABELS[ipConn.status]?.color || STATUS_LABELS.disconnected.color}`}>
              {STATUS_LABELS[ipConn.status]?.label || ipConn.status}
            </span>
          )}
          {!ipConn && (
            <span className={`px-2.5 py-1 rounded-md text-[9px] font-black uppercase tracking-widest border ${STATUS_LABELS.disconnected.color}`}>
              Desconectado
            </span>
          )}
        </div>
        <div className="px-5 py-4">
          {ipConn?.status === "connected" && !showInfinitePayForm ? (
            <div className="space-y-3">
              <div className="flex items-center gap-2 text-xs text-text-muted">
                <Check size={14} className="text-emerald-600" />
                <span>Handle: <strong>@{ipConn.externalAccountId || "—"}</strong></span>
              </div>
              <div className="flex items-center gap-2 text-xs text-text-muted">
                <Shield size={14} />
                <span>Credenciais: <strong>{ipConn.hasAccessToken ? "configuradas no servidor" : "aguardando configuracao"}</strong></span>
              </div>
              {ipConn.lastConnectedAt && (
                <div className="flex items-center gap-2 text-xs text-text-muted">
                  <LinkIcon size={14} />
                  <span>Configurado em: {new Date(ipConn.lastConnectedAt).toLocaleDateString("pt-BR")}</span>
                </div>
              )}
              {!isReadOnly && (
                <div className="flex items-center gap-2 mt-2">
                  <button
                    onClick={() => setShowInfinitePayForm(true)}
                    className="px-4 py-1.5 rounded-lg border border-border-subtle bg-surface-muted text-text-main text-[10px] font-bold uppercase tracking-widest hover:bg-zinc-100 transition-colors flex items-center gap-2"
                  >
                    <Settings2 size={12} /> Editar
                  </button>
                  <button
                    onClick={() => handleDisconnect("infinitepay")}
                    className="px-4 py-1.5 rounded-lg border border-red-200 bg-red-50 text-red-700 text-[10px] font-bold uppercase tracking-widest hover:bg-red-100 transition-colors flex items-center gap-2"
                  >
                    <Unlink size={12} /> Desconectar
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              {!isReadOnly && (
                <>
                  <div>
                    <label className="block text-[10px] font-bold uppercase tracking-widest text-text-muted mb-1">
                      Handle / Tag InfinitePay
                    </label>
                    <input
                      type="text"
                      value={infinitePayHandle}
                      onChange={(e) => setInfinitePayHandle(e.target.value)}
                      placeholder="meunegocio"
                      className="w-full px-3 py-2 rounded-lg border border-border-subtle text-sm focus:outline-none focus:ring-2 focus:ring-text-vibrant/30"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold uppercase tracking-widest text-text-muted mb-1">
                      Token de API
                    </label>
                    <input
                      type="password"
                      value={infinitePayToken}
                      onChange={(e) => setInfinitePayToken(e.target.value)}
                      placeholder="Fornecido pela equipe de ativacao"
                      className="w-full px-3 py-2 rounded-lg border border-border-subtle text-sm focus:outline-none focus:ring-2 focus:ring-text-vibrant/30"
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={handleConnectInfinitePay}
                      disabled={connectingProvider === "infinitepay"}
                      className="px-4 py-2 rounded-lg bg-violet-600 text-white text-[10px] font-bold uppercase tracking-widest hover:bg-violet-700 transition-colors flex items-center gap-2 disabled:opacity-50"
                    >
                      {connectingProvider === "infinitepay" ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}
                      {infinitePayToken.trim() ? "Salvar" : "Solicitar ativacao"}
                    </button>
                    {showInfinitePayForm && (
                      <button
                        onClick={() => setShowInfinitePayForm(false)}
                        className="px-4 py-2 rounded-lg border border-border-subtle text-text-muted text-[10px] font-bold uppercase tracking-widest hover:bg-surface-muted transition-colors"
                      >
                        Cancelar
                      </button>
                    )}
                  </div>
                </>
              )}
              {canSeeDiagnostics && !ipConn?.hasAccessToken && (
                <p className="text-[10px] font-bold text-text-muted">
                  Diagnostico: conexao sem token fica como solicitacao comercial; nenhum link real da InfinitePay e criado automaticamente.
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default PaymentGatewaySettings;
