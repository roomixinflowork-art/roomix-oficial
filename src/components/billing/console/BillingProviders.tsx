// Roomix Billing & Payments Production Delivery (006) — Incremento I7. Domínio A.
//
// CONSOLE — Providers (painel administrativo SUPER_ADMIN_ROOMIX). Status REAL dos
// gateways de assinatura Roomix:
//   • /internal/billing/stripe/status -> ambiente, readiness, checkout/portal/writes
//   • /internal/billing/btg/status    -> capabilities (capability-detection), health
// Ações:
//   • "Iniciar OAuth BTG"  -> GET /internal/billing/btg/connect (redireciona p/ a URL)
//   • "Verificar Stripe"   -> re-consulta /internal/billing/stripe/status
//   • "Sincronizar" / "Reconciliação" -> POST /internal/billing/reconcile (server gated)
//
// SEM segredo no front: as rotas /status devolvem SOMENTE booleans/flags; este
// componente NUNCA exibe nem permite inserir sk_/whsec/client_secret/token. Quando o
// provider está indisponível, mostra mensagem clara ("aguardando configuração/
// habilitação"). Domínio A only. loading/empty/error tratados explicitamente.

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  CircleDashed,
  ExternalLink,
  KeyRound,
  Loader2,
  Lock,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import {
  billingConsoleApi,
  type BtgCapabilityView,
  type BtgStatusView,
  type StripeStatusView,
} from "./billingConsoleApi";
import { Badge, ErrorState, formatDate, LoadingState } from "./billingConsoleShared";

type Loadable<T> = { data: T | null; error: unknown | null; loading: boolean };

const initial = <T,>(): Loadable<T> => ({ data: null, error: null, loading: true });

export interface BillingProvidersProps {
  showToast?: (message: string, type?: "success" | "error" | "info" | "warning") => void;
}

export const BillingProviders = ({ showToast }: BillingProvidersProps) => {
  const [stripe, setStripe] = useState<Loadable<StripeStatusView>>(initial);
  const [btg, setBtg] = useState<Loadable<BtgStatusView>>(initial);
  const [reconciling, setReconciling] = useState(false);
  const [lastReconcileAt, setLastReconcileAt] = useState<string | null>(null);
  const [startingOAuth, setStartingOAuth] = useState(false);

  const loadStripe = useCallback(async () => {
    setStripe((s) => ({ ...s, loading: true }));
    try {
      setStripe({ data: await billingConsoleApi.getStripeStatus(), error: null, loading: false });
    } catch (error) {
      setStripe({ data: null, error, loading: false });
    }
  }, []);

  const loadBtg = useCallback(async () => {
    setBtg((s) => ({ ...s, loading: true }));
    try {
      setBtg({ data: await billingConsoleApi.getBtgStatus(), error: null, loading: false });
    } catch (error) {
      setBtg({ data: null, error, loading: false });
    }
  }, []);

  useEffect(() => {
    void loadStripe();
    void loadBtg();
  }, [loadStripe, loadBtg]);

  const verifyStripe = useCallback(async () => {
    await loadStripe();
    showToast?.("Status do Stripe atualizado.", "success");
  }, [loadStripe, showToast]);

  const runReconcile = useCallback(async () => {
    setReconciling(true);
    try {
      const report = await billingConsoleApi.reconcile({ allowRemoteFetch: false });
      setLastReconcileAt(report.generatedAt);
      showToast?.(
        report.inSync
          ? "Reconciliação concluída: tudo sincronizado."
          : `Reconciliação concluída: ${report.divergences.length} divergência(s).`,
        report.inSync ? "success" : "warning",
      );
    } catch (e) {
      const code = (e as { code?: string })?.code || "RECONCILE_UNAVAILABLE";
      showToast?.(`Reconciliação não autorizada/indisponível (${code}).`, "error");
    } finally {
      setReconciling(false);
    }
  }, [showToast]);

  // OAuth BTG: o servidor devolve a authorizationUrl SANITIZADA; o front só navega.
  const startBtgOAuth = useCallback(async () => {
    setStartingOAuth(true);
    try {
      const { authorizationUrl } = await billingConsoleApi.startBtgOAuth();
      if (authorizationUrl && typeof window !== "undefined") {
        window.location.assign(authorizationUrl);
        return;
      }
      showToast?.("Não foi possível obter a URL de autorização do BTG.", "error");
    } catch (e) {
      const code = (e as { code?: string })?.code || "BTG_CONNECT_UNAVAILABLE";
      showToast?.(`OAuth BTG indisponível (${code}). Conclua a configuração no servidor.`, "error");
    } finally {
      setStartingOAuth(false);
    }
  }, [showToast]);

  return (
    <div className="p-6 space-y-6">
      <header className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <p className="text-[9px] font-black uppercase tracking-[0.22em] text-text-muted">
            Roomix interno · Domínio A
          </p>
          <h1 className="text-xl font-black tracking-tight text-text-main">Providers de billing</h1>
          <p className="mt-1 text-[10px] font-bold text-text-muted">
            Status sanitizado dos gateways de assinatura Roomix. Nenhum segredo é exibido ou inserido aqui.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={runReconcile}
            disabled={reconciling}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-border-subtle bg-white text-[10px] font-black uppercase tracking-widest text-text-main hover:bg-surface-muted disabled:opacity-50"
          >
            {reconciling ? <Loader2 size={14} className="animate-spin" /> : <RotateCcw size={14} />}
            Reconciliação
          </button>
          <button
            type="button"
            onClick={() => {
              void loadStripe();
              void loadBtg();
            }}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-text-main text-white text-[10px] font-black uppercase tracking-widest hover:bg-text-main/90"
          >
            <RefreshCw size={14} />
            Atualizar
          </button>
        </div>
      </header>

      {/* Banner de segurança: reforça que segredos nunca transitam pelo front. */}
      <div className="rounded-2xl border border-blue-100 bg-blue-50 p-4 flex items-start gap-3">
        <Lock size={16} className="mt-0.5 text-blue-700 shrink-0" />
        <p className="text-xs font-semibold leading-relaxed text-blue-800">
          Chaves e segredos (sk_, whsec_, client_secret, tokens) ficam exclusivamente no servidor.
          Esta tela mostra apenas o <strong>status</strong> sanitizado e dispara ações protegidas por
          RBAC e aprovação no backend.
        </p>
      </div>

      {lastReconcileAt && (
        <p className="text-[10px] font-bold text-text-muted">
          Última reconciliação disparada aqui: {formatDate(lastReconcileAt)}
        </p>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <StripeCard
          state={stripe}
          onVerify={verifyStripe}
          onReconcile={runReconcile}
          reconciling={reconciling}
        />
        <BtgCard
          state={btg}
          onConnect={startBtgOAuth}
          starting={startingOAuth}
          onRetry={loadBtg}
        />
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// Stripe
// ---------------------------------------------------------------------------

const StripeCard = ({
  state,
  onVerify,
  onReconcile,
  reconciling,
}: {
  state: Loadable<StripeStatusView>;
  onVerify: () => void;
  onReconcile: () => void;
  reconciling: boolean;
}) => {
  const data = state.data;
  const checklist = useMemo(
    () =>
      data
        ? [
            { label: "Provider conectado / pronto", ok: data.connected },
            { label: "Checkout habilitado", ok: data.checkoutEnabled },
            { label: "Customer Portal habilitado", ok: data.portalEnabled },
            { label: "Gravações externas liberadas", ok: data.writes },
          ]
        : [],
    [data],
  );

  return (
    <section className="bg-white border border-border-subtle rounded-2xl shadow-sm overflow-hidden">
      <CardHeader
        name="Stripe"
        connected={data?.connected}
        mode={data?.mode}
        loading={state.loading}
      />
      <div className="p-5 space-y-4">
        {state.loading ? (
          <LoadingState label="Consultando Stripe…" />
        ) : state.error ? (
          <ErrorState
            error={state.error}
            onRetry={onVerify}
            unavailableLabel="O Stripe ainda não está habilitado no servidor. Configure as flags/credenciais (no backend) e verifique novamente."
          />
        ) : data ? (
          <>
            <Checklist items={checklist} />
            <div className="flex flex-wrap gap-2 pt-1">
              <button
                type="button"
                onClick={onVerify}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-border-subtle bg-white text-[10px] font-black uppercase tracking-widest text-text-main hover:bg-surface-muted"
              >
                <ShieldCheck size={14} /> Verificar Stripe
              </button>
              <button
                type="button"
                onClick={onReconcile}
                disabled={reconciling}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-border-subtle bg-white text-[10px] font-black uppercase tracking-widest text-text-main hover:bg-surface-muted disabled:opacity-50"
              >
                {reconciling ? <Loader2 size={14} className="animate-spin" /> : <RotateCcw size={14} />}
                Sincronizar
              </button>
            </div>
          </>
        ) : null}
      </div>
    </section>
  );
};

// ---------------------------------------------------------------------------
// BTG
// ---------------------------------------------------------------------------

const normalizeBtgCapabilities = (
  capabilities: BtgStatusView["capabilities"] | undefined,
): ReadonlyArray<{ key: string; on: boolean; detail?: string }> => {
  if (!capabilities) return [];
  if (Array.isArray(capabilities)) {
    return capabilities.map((c: BtgCapabilityView, i) => ({
      key: c.key || `cap_${i}`,
      on: c.enabled === true || c.status === "enabled" || c.status === "ready",
      detail: c.detail || c.status,
    }));
  }
  return Object.entries(capabilities as Record<string, unknown>).map(([key, value]) => ({
    key,
    on: value === true || value === "enabled" || value === "ready",
    detail: typeof value === "string" ? value : value === true ? "enabled" : "disabled",
  }));
};

const BtgCard = ({
  state,
  onConnect,
  starting,
  onRetry,
}: {
  state: Loadable<BtgStatusView>;
  onConnect: () => void;
  starting: boolean;
  onRetry: () => void;
}) => {
  const data = state.data;
  const capabilities = useMemo(() => normalizeBtgCapabilities(data?.capabilities), [data]);
  const anyCapabilityOn = capabilities.some((c) => c.on);

  return (
    <section className="bg-white border border-border-subtle rounded-2xl shadow-sm overflow-hidden">
      <CardHeader
        name="BTG Pactual"
        connected={data?.connected}
        mode={data?.mode}
        loading={state.loading}
      />
      <div className="p-5 space-y-4">
        {state.loading ? (
          <LoadingState label="Consultando BTG…" />
        ) : state.error ? (
          <ErrorState
            error={state.error}
            onRetry={onRetry}
            unavailableLabel="O BTG ainda não está habilitado. Conclua o OAuth e a habilitação das capacidades (Pix/link) no servidor."
          />
        ) : data ? (
          <>
            {data.detail && (
              <p className="text-xs font-semibold text-text-muted leading-relaxed">{data.detail}</p>
            )}

            <div>
              <p className="text-[9px] font-black uppercase tracking-widest text-text-muted mb-2">
                Capacidades (capability-detection)
              </p>
              {capabilities.length === 0 ? (
                <div className="rounded-xl border border-amber-100 bg-amber-50 p-3">
                  <p className="text-xs font-semibold text-amber-800 leading-relaxed">
                    Nenhuma capacidade habilitada ainda. Pix dinâmico e link de pagamento permanecem
                    aguardando habilitação do BTG (awaiting_btg_enablement).
                  </p>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {capabilities.map((cap) => (
                    <span
                      key={cap.key}
                      className={`inline-flex items-center gap-1.5 border px-2.5 py-1 rounded-full text-[9px] font-black uppercase tracking-widest ${
                        cap.on
                          ? "border-emerald-100 bg-emerald-50 text-emerald-700"
                          : "border-border-subtle bg-surface-muted text-text-muted"
                      }`}
                    >
                      {cap.on ? <CheckCircle2 size={11} /> : <CircleDashed size={11} />}
                      {cap.key}
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* Checklist de ativação BTG */}
            <Checklist
              items={[
                { label: "OAuth conectado", ok: Boolean(data.connected) },
                { label: "Alguma capacidade habilitada", ok: anyCapabilityOn },
              ]}
            />

            <div className="flex flex-wrap gap-2 pt-1">
              <button
                type="button"
                onClick={onConnect}
                disabled={starting}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-text-main text-white text-[10px] font-black uppercase tracking-widest hover:bg-text-main/90 disabled:opacity-50"
              >
                {starting ? <Loader2 size={14} className="animate-spin" /> : <KeyRound size={14} />}
                {data.connected ? "Reconectar OAuth BTG" : "Iniciar OAuth BTG"}
                <ExternalLink size={12} />
              </button>
            </div>
          </>
        ) : null}
      </div>
    </section>
  );
};

// ---------------------------------------------------------------------------
// Partilhados
// ---------------------------------------------------------------------------

const CardHeader = ({
  name,
  connected,
  mode,
  loading,
}: {
  name: string;
  connected?: boolean;
  mode?: string;
  loading: boolean;
}) => (
  <div className="p-5 border-b border-border-subtle flex items-center justify-between gap-3">
    <div>
      <h2 className="text-sm font-black uppercase tracking-tight text-text-main">{name}</h2>
      <p className="text-[10px] font-bold text-text-muted mt-1">Ambiente: {mode || "—"}</p>
    </div>
    {loading ? (
      <Loader2 size={16} className="animate-spin text-text-muted" />
    ) : (
      <Badge
        status={connected ? "connected" : "pending"}
        label={connected ? "Conectado" : "Não conectado"}
      />
    )}
  </div>
);

const Checklist = ({ items }: { items: ReadonlyArray<{ label: string; ok: boolean }> }) => (
  <ul className="space-y-2">
    {items.map((item) => (
      <li key={item.label} className="flex items-center gap-2">
        {item.ok ? (
          <CheckCircle2 size={14} className="text-emerald-600 shrink-0" />
        ) : (
          <XCircle size={14} className="text-text-muted shrink-0" />
        )}
        <span className={`text-xs font-bold ${item.ok ? "text-text-main" : "text-text-muted"}`}>
          {item.label}
        </span>
      </li>
    ))}
  </ul>
);

export default BillingProviders;
