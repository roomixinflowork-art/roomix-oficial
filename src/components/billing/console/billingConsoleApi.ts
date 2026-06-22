// Roomix Billing & Payments Production Delivery (006) — Incremento I7. Domínio A.
//
// Helper de fetch TIPADO do CONSOLE de billing (painel interno SUPER_ADMIN_ROOMIX).
// Reusa o padrão de fetch/credenciais do projeto (credentials: "include", erro
// sanitizado só com código, 401 -> evento "roomix:auth-required").
//
// Garantias inegociáveis (sem segredo no front):
//   • Consome SOMENTE as rotas reais que o I5/I6 montaram. NUNCA renderiza nem
//     transporta sk_/whsec_/client_secret/token: as rotas /status devolvem apenas
//     booleans/flags não-segredo; as refs externas já chegam MASCARADAS do servidor.
//   • Erros NUNCA logam corpo/segredo: só um código estável e sanitizado.
//   • Domínio A apenas. ZERO Domínio B (nada de reservas/caixa/estoque/Mercado Pago/
//     Infinite Pay/Roomix Direct). Nenhuma rota deste cliente toca o Domínio B.
//
// As rotas Console exigem RBAC SUPER_ADMIN_ROOMIX no servidor; o front NÃO
// reimplementa RBAC — apenas chama a rota e trata 401/403 de forma sanitizada.

// ---------------------------------------------------------------------------
// Erro sanitizado
// ---------------------------------------------------------------------------

/** Erro de API do Console: carrega apenas status + código sanitizado (sem PII/segredo). */
export class BillingConsoleApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string) {
    super(code);
    this.name = "BillingConsoleApiError";
    this.status = status;
    this.code = code;
  }

  /** Acesso negado pelo RBAC do servidor (não autenticado / sem SUPER_ADMIN_ROOMIX). */
  get isForbidden(): boolean {
    return this.status === 401 || this.status === 403;
  }

  /** Rota/contexto ainda não habilitado no servidor (provider aguardando configuração). */
  get isUnavailable(): boolean {
    return this.status === 404 || this.status === 501 || this.status === 503;
  }
}

const notifyUnauthenticated = () => {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent("roomix:auth-required", { detail: { source: "billing-console" } }),
  );
};

const readErrorCode = async (response: Response): Promise<string> => {
  const contentType = response.headers.get("content-type") || "";
  if (contentType.toLowerCase().includes("application/json")) {
    try {
      const payload = (await response.json()) as { error?: string; code?: string };
      const code = payload.code || payload.error;
      if (typeof code === "string" && code.trim()) return code.trim().slice(0, 64);
    } catch {
      // corpo ilegível: cai no fallback abaixo (nunca loga o corpo).
    }
  }
  return `HTTP_${response.status}`;
};

/**
 * Fetch tipado às rotas do Console. NUNCA loga segredo/corpo; só propaga um código
 * sanitizado. Em 401 dispara o evento global de re-autenticação do projeto.
 */
const requestJson = async <T>(url: string, init: RequestInit = {}): Promise<T> => {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      credentials: "include",
      headers: {
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers || {}),
      },
    });
  } catch {
    // Falha de rede: código genérico, nunca a mensagem crua do browser.
    throw new BillingConsoleApiError(0, "NETWORK_ERROR");
  }

  if (!response.ok) {
    const code = await readErrorCode(response);
    if (response.status === 401) notifyUnauthenticated();
    throw new BillingConsoleApiError(response.status, code);
  }

  return (await response.json()) as T;
};

// ---------------------------------------------------------------------------
// Tipos de resposta — espelham EXATAMENTE as projeções sanitizadas do I5/I6.
// (billingReadModels.ts: Faturado/Recebido/Em aberto/Vencidos + MRR + counts;
//  invoices list/detail com refs MASCARADAS; operations/divergences; status.)
// ---------------------------------------------------------------------------

export type BillingInvoiceStatus =
  | "draft"
  | "open"
  | "paid"
  | "overdue"
  | "cancelled"
  | "void";

export interface BillingSummaryMetrics {
  readonly faturado: number;
  readonly recebido: number;
  readonly emAberto: number;
  readonly vencidos: number;
  readonly currency: string;
}

export interface BillingSummaryView {
  readonly tenantId: string;
  readonly currency: string;
  readonly metrics: BillingSummaryMetrics;
  readonly mrr: number;
  readonly invoiceCounts: {
    readonly total: number;
    readonly paid: number;
    readonly open: number;
    readonly overdue: number;
    readonly cancelled: number;
  };
}

export interface InvoiceListItemView {
  readonly id: string;
  readonly invoiceNumber: string;
  readonly planName: string;
  readonly billingCycle: "monthly" | "annual";
  readonly amount: number;
  readonly currency: string;
  readonly status: BillingInvoiceStatus;
  readonly issuedAt: string | null;
  readonly dueAt: string | null;
  readonly paidAt: string | null;
  readonly provider: string | null;
  /** evidência de liquidação real (paid + paidAt). NUNCA inferida de redirect. */
  readonly hasSettlementEvidence: boolean;
}

export interface InvoiceLineView {
  readonly id: string;
  readonly kind: string;
  readonly description: string;
  readonly quantity: number;
  readonly unitAmount: number;
  readonly amount: number;
  readonly currency: string;
}

/** Referência externa SANITIZADA: id já chega MASCARADO do servidor (ex.: 'cus_…AB12'). */
export interface ExternalRefView {
  readonly provider: string;
  readonly environment: string;
  readonly externalObjectType: string;
  readonly externalObjectId: string;
}

export interface InvoiceDetailView extends InvoiceListItemView {
  readonly tenantId: string;
  readonly organizationId: string;
  readonly propertyId: string;
  readonly subscriptionId: string | null;
  readonly lines: ReadonlyArray<InvoiceLineView>;
  readonly externalRefs: ReadonlyArray<ExternalRefView>;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface OperationView {
  readonly id: string;
  readonly provider: string;
  readonly environment: string;
  readonly operationType: string;
  readonly state: string;
  readonly attempt: number;
  readonly correlationId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface DivergenceView {
  readonly operationId: string;
  readonly provider: string;
  readonly environment: string;
  readonly operationType: string;
  readonly state: string;
  readonly attempt: number;
  readonly sanitizedError: string | null;
  readonly updatedAt: string;
}

export interface ReconcileReport {
  readonly provider: string;
  readonly environment: string;
  readonly comparedInternal: number;
  readonly comparedExternal: number;
  readonly inSync: boolean;
  readonly divergences: ReadonlyArray<unknown>;
  readonly generatedAt: string;
}

/** Status Stripe SANITIZADO (só flags; a config nunca expõe a chave). */
export interface StripeStatusView {
  readonly provider: "stripe";
  readonly connected: boolean;
  readonly mode: string;
  readonly checkoutEnabled: boolean;
  readonly portalEnabled: boolean;
  readonly writes: boolean;
}

/** Capability BTG SANITIZADA (capability-detection; sem segredo/token). */
export interface BtgCapabilityView {
  readonly key?: string;
  readonly enabled?: boolean;
  readonly status?: string;
  readonly detail?: string;
}

/** Status BTG SANITIZADO (capabilities sem segredo). */
export interface BtgStatusView {
  readonly provider: "btg";
  readonly connected: boolean;
  readonly mode: string;
  readonly detail?: string;
  readonly capabilities: ReadonlyArray<BtgCapabilityView> | Record<string, unknown>;
}

export interface ListInvoicesParams {
  readonly status?: BillingInvoiceStatus;
  readonly limit?: number;
  readonly offset?: number;
}

export interface ListInvoicesResult {
  readonly items: ReadonlyArray<InvoiceListItemView>;
  readonly limit: number;
  readonly offset: number;
  readonly total: number;
}

// ---------------------------------------------------------------------------
// Paths reais (I5/I6). Centralizados para evitar typo e facilitar a montagem.
// ---------------------------------------------------------------------------

const PATHS = Object.freeze({
  summary: "/billing/summary",
  invoices: "/billing/invoices",
  invoice: (id: string) => `/billing/invoices/${encodeURIComponent(id)}`,
  subscription: "/billing/subscription",
  operations: "/internal/billing/operations",
  divergences: "/internal/billing/divergences",
  reconcile: "/internal/billing/reconcile",
  stripeStatus: "/internal/billing/stripe/status",
  btgStatus: "/internal/billing/btg/status",
  btgConnect: "/internal/billing/btg/connect",
});

const buildInvoicesQuery = (params?: ListInvoicesParams): string => {
  if (!params) return "";
  const search = new URLSearchParams();
  if (params.status) search.set("status", params.status);
  if (typeof params.limit === "number" && Number.isFinite(params.limit)) {
    search.set("limit", String(Math.max(1, Math.min(200, Math.round(params.limit)))));
  }
  if (typeof params.offset === "number" && Number.isFinite(params.offset)) {
    search.set("offset", String(Math.max(0, Math.round(params.offset))));
  }
  const qs = search.toString();
  return qs ? `?${qs}` : "";
};

// ---------------------------------------------------------------------------
// Cliente do Console (somente leitura + ações protegidas por approval no servidor)
// ---------------------------------------------------------------------------

export const billingConsoleApi = {
  // --- Dashboard / resumo financeiro (tenant-scoped no servidor) -----------
  async getSummary(): Promise<BillingSummaryView> {
    const data = await requestJson<{ ok: boolean; summary: BillingSummaryView }>(PATHS.summary);
    return data.summary;
  },

  // --- Faturas ------------------------------------------------------------
  async listInvoices(params?: ListInvoicesParams): Promise<ListInvoicesResult> {
    const data = await requestJson<{
      ok: boolean;
      invoices: ReadonlyArray<InvoiceListItemView>;
      limit: number;
      offset: number;
      total: number;
    }>(`${PATHS.invoices}${buildInvoicesQuery(params)}`);
    return { items: data.invoices, limit: data.limit, offset: data.offset, total: data.total };
  },

  async getInvoice(invoiceId: string): Promise<InvoiceDetailView> {
    const data = await requestJson<{ ok: boolean; invoice: InvoiceDetailView }>(
      PATHS.invoice(invoiceId),
    );
    return data.invoice;
  },

  // --- Operações / divergências (Console; tenant-agnóstico atrás do RBAC) ---
  async listOperations(limit?: number): Promise<ReadonlyArray<OperationView>> {
    const qs =
      typeof limit === "number" && Number.isFinite(limit) ? `?limit=${Math.round(limit)}` : "";
    const data = await requestJson<{ ok: boolean; operations: ReadonlyArray<OperationView> }>(
      `${PATHS.operations}${qs}`,
    );
    return data.operations;
  },

  async listDivergences(limit?: number): Promise<ReadonlyArray<DivergenceView>> {
    const qs =
      typeof limit === "number" && Number.isFinite(limit) ? `?limit=${Math.round(limit)}` : "";
    const data = await requestJson<{ ok: boolean; divergences: ReadonlyArray<DivergenceView> }>(
      `${PATHS.divergences}${qs}`,
    );
    return data.divergences;
  },

  /**
   * Dispara a reconciliação Console (read-only / detect-only no servidor). Sem rede
   * por padrão (allowRemoteFetch=false). A ação é protegida por RBAC + approval NO
   * SERVIDOR — o front apenas chama a rota.
   */
  async reconcile(input?: { allowRemoteFetch?: boolean }): Promise<ReconcileReport> {
    const data = await requestJson<{ ok: boolean } & ReconcileReport>(PATHS.reconcile, {
      method: "POST",
      body: JSON.stringify({ targets: [], allowRemoteFetch: input?.allowRemoteFetch === true }),
    });
    return {
      provider: data.provider,
      environment: data.environment,
      comparedInternal: data.comparedInternal,
      comparedExternal: data.comparedExternal,
      inSync: data.inSync,
      divergences: data.divergences,
      generatedAt: data.generatedAt,
    };
  },

  // --- Providers (status SANITIZADO; nunca segredo) -----------------------
  async getStripeStatus(): Promise<StripeStatusView> {
    const data = await requestJson<{ ok: boolean } & StripeStatusView>(PATHS.stripeStatus);
    return {
      provider: "stripe",
      connected: Boolean(data.connected),
      mode: data.mode,
      checkoutEnabled: Boolean(data.checkoutEnabled),
      portalEnabled: Boolean(data.portalEnabled),
      writes: Boolean(data.writes),
    };
  },

  async getBtgStatus(): Promise<BtgStatusView> {
    const data = await requestJson<{ ok: boolean } & BtgStatusView>(PATHS.btgStatus);
    return {
      provider: "btg",
      connected: Boolean(data.connected),
      mode: data.mode,
      detail: data.detail,
      capabilities: data.capabilities ?? [],
    };
  },

  /**
   * Inicia o OAuth BTG (PKCE) no servidor e retorna a authorizationUrl SANITIZADA
   * (sem segredo: só client_id público + PKCE challenge). O front apenas redireciona.
   */
  async startBtgOAuth(): Promise<{ authorizationUrl: string; state: string }> {
    const data = await requestJson<{ ok: boolean; authorizationUrl: string; state: string }>(
      PATHS.btgConnect,
    );
    return { authorizationUrl: data.authorizationUrl, state: data.state };
  },
};

export type BillingConsoleApi = typeof billingConsoleApi;
