// Roomix Billing & Payments Production Delivery (006) — Incremento I8. Domínio A.
//
// CLIENTE HTTP TIPADO da área de plano/faturas do CLIENTE (SaaS), tenant-scoped.
// Consome EXCLUSIVAMENTE as rotas SaaS do registrador I5/I6
// (server/billing/http/registerBillingRoutes.ts):
//
//   GET  /billing/summary
//   GET  /billing/invoices
//   GET  /billing/invoices/:invoiceId
//   GET  /billing/subscription
//   POST /billing/invoices/:invoiceId/payments/checkout
//   POST /billing/invoices/:invoiceId/payments/pix
//   POST /billing/invoices/:invoiceId/payments/link
//
// RECONCILIAÇÃO DE CAMINHO (006 — integração): o registrador billing geral
// (registerBillingRoutes) é montado em server.ts FORA do prefixo /api — em
// `/billing/*` e `/internal/billing/*`. Isso é deliberado e asseverado pelos
// smokes (billing-routes-smoke): as rotas billing são registradas ANTES do
// `express.json()` global e do gate `app.use("/api", authenticatePersistentRequired,
// ...)` para preservar o corpo BRUTO dos webhooks e os middlewares de auth/json
// ESCOPADOS por rota. O Console (I7, billingConsoleApi) já consome `/billing/*` e
// `/internal/billing/*` diretamente; este cliente SaaS (I8) é alinhado ao MESMO
// caminho real do servidor — BASE vazia (path direto), não `/api`. A auth continua
// via cookie de sessão (`credentials: include`) tratada pelo authMiddleware
// injetado no registrador (authenticatePersistentRequired).
//
// GARANTIAS (spec 006 §14/§16 / constituição Art. II/III):
//   • ISOLAMENTO DE TENANT: o cliente NUNCA passa tenantId/outro identificador de
//     tenant. A sessão (cookie httpOnly, `credentials: include`) define req.security
//     no servidor; toda query é tenant-scoped LÁ. Este cliente NUNCA tenta acessar
//     outro tenant nem rotas /internal (Console).
//   • SEM SEGREDO/CHAVE no front: nenhuma chave Stripe/BTG aqui; checkout é redirect
//     para a URL hosted retornada pela API.
//   • CLIENTE NUNCA MARCA PAID: nenhum método muta estado de fatura; checkout só
//     CRIA uma sessão hosted; pix/link são capability-detection.
//   • Erros SANITIZADOS: só { status, code } estável; nunca loga segredo/token/PII.
//   • Domínio A apenas. NUNCA referencia o Domínio B.

// Path direto (sem prefixo /api): o registrador billing é montado em `/billing/*`
// FORA do gate /api — ver nota de reconciliação no cabeçalho deste arquivo.
const BASE = "";

// ---------------------------------------------------------------------------
// Tipos das projeções (espelham server/billing/billingReadModels.ts — SANITIZADAS)
// ---------------------------------------------------------------------------

export type SaasInvoiceStatus =
  | "draft"
  | "open"
  | "paid"
  | "overdue"
  | "cancelled"
  | "void";

export type SaasBillingCycle = "monthly" | "annual";

/** Referência externa SANITIZADA (id já mascarado pelo servidor). */
export interface SaasExternalRefView {
  readonly provider: string;
  readonly environment: string;
  readonly externalObjectType: string;
  readonly externalObjectId: string;
}

export interface SaasInvoiceLineView {
  readonly id: string;
  readonly kind: string;
  readonly description: string;
  readonly quantity: number;
  readonly unitAmount: number;
  readonly amount: number;
  readonly currency: string;
}

export interface SaasInvoiceListItem {
  readonly id: string;
  readonly invoiceNumber: string;
  readonly planName: string;
  readonly billingCycle: SaasBillingCycle;
  readonly amount: number;
  readonly currency: string;
  readonly status: SaasInvoiceStatus;
  readonly issuedAt: string | null;
  readonly dueAt: string | null;
  readonly paidAt: string | null;
  readonly provider: string | null;
  /** evidência de liquidação real (paid + paidAt). NUNCA inferida de redirect. */
  readonly hasSettlementEvidence: boolean;
}

export interface SaasInvoiceDetail extends SaasInvoiceListItem {
  readonly tenantId: string;
  readonly organizationId: string;
  readonly propertyId: string;
  readonly subscriptionId: string | null;
  readonly lines: ReadonlyArray<SaasInvoiceLineView>;
  readonly externalRefs: ReadonlyArray<SaasExternalRefView>;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SaasBillingSummary {
  readonly tenantId: string;
  readonly currency: string;
  readonly metrics: {
    readonly faturado: number;
    readonly recebido: number;
    readonly emAberto: number;
    readonly vencidos: number;
    readonly currency: string;
  };
  readonly mrr: number;
  readonly invoiceCounts: {
    readonly total: number;
    readonly paid: number;
    readonly open: number;
    readonly overdue: number;
    readonly cancelled: number;
  };
}

export interface SaasSubscriptionView {
  readonly id: string;
  readonly status: string;
  readonly planCode: string | null;
  readonly planName: string | null;
  readonly monthlyAmount: number;
  readonly currency: string;
  readonly currentPeriodStart: string | null;
  readonly currentPeriodEnd: string | null;
  readonly countsForMrr: boolean;
}

export interface SaasListInvoicesResult {
  readonly items: ReadonlyArray<SaasInvoiceListItem>;
  readonly limit: number;
  readonly offset: number;
  readonly total: number;
}

/** Resultado do checkout hosted: redireciona para `url`. NUNCA contém segredo. */
export interface SaasCheckoutResult {
  readonly url: string;
  readonly sessionId: string;
}

/** Capacidade BTG ainda aguardando habilitação oficial (Pix/link). */
export const AWAITING_BTG_ENABLEMENT = "awaiting_btg_enablement" as const;

// ---------------------------------------------------------------------------
// Erro tipado e sanitizado
// ---------------------------------------------------------------------------

/**
 * Erro de API SANITIZADO: só `status` + `code` estável + `capability` opcional.
 * NUNCA carrega payload/segredo/stack. `notFound` para 401/403/404 — o chamador
 * trata sem vazar existência de recurso de outro tenant.
 */
export class BillingSaasApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly capability?: string;

  constructor(status: number, code: string, capability?: string) {
    super(code);
    this.name = "BillingSaasApiError";
    this.status = status;
    this.code = code;
    this.capability = capability;
  }

  /** 401 não autenticado / 403 sem permissão. */
  get isUnauthorized(): boolean {
    return this.status === 401 || this.status === 403;
  }

  /** 404: recurso inexistente OU de outro tenant (servidor não distingue). */
  get isNotFound(): boolean {
    return this.status === 404;
  }

  /** Capacidade BTG (Pix/link) ainda aguardando habilitação oficial. */
  get isAwaitingBtgEnablement(): boolean {
    return this.code === AWAITING_BTG_ENABLEMENT;
  }
}

interface SanitizedErrorPayload {
  readonly error?: string;
  readonly code?: string;
  readonly message?: string;
  readonly capability?: string;
}

const readErrorPayload = async (response: Response): Promise<SanitizedErrorPayload> => {
  const contentType = response.headers.get("content-type") || "";
  if (contentType.toLowerCase().includes("application/json")) {
    return (await response.json().catch(() => ({}))) as SanitizedErrorPayload;
  }
  return {};
};

/** Dispara evento global de auth para o app reagir (login). Sem PII. */
const notifyUnauthenticated = (): void => {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent("roomix:auth-required", { detail: { source: "billing-saas" } }),
  );
};

const request = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
  const response = await fetch(`${BASE}${path}`, {
    ...init,
    // Sessão via cookie httpOnly => req.security/tenant é resolvido NO SERVIDOR.
    credentials: "include",
    headers: {
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(init.headers || {}),
    },
  });

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    const code = payload.code || payload.error || `HTTP_${response.status}`;
    if (response.status === 401) notifyUnauthenticated();
    // NUNCA loga payload/segredo. Só propaga o código estável.
    throw new BillingSaasApiError(response.status, code, payload.capability);
  }

  return (await response.json()) as T;
};

const enc = (value: string): string => encodeURIComponent(value);

// ---------------------------------------------------------------------------
// API tenant-scoped (NUNCA recebe tenantId — a sessão decide no servidor)
// ---------------------------------------------------------------------------

export interface ListInvoicesQuery {
  readonly status?: SaasInvoiceStatus;
  readonly limit?: number;
  readonly offset?: number;
}

const buildInvoicesQuery = (query?: ListInvoicesQuery): string => {
  if (!query) return "";
  const params = new URLSearchParams();
  if (query.status) params.set("status", query.status);
  if (typeof query.limit === "number" && Number.isFinite(query.limit)) {
    params.set("limit", String(Math.trunc(query.limit)));
  }
  if (typeof query.offset === "number" && Number.isFinite(query.offset)) {
    params.set("offset", String(Math.trunc(query.offset)));
  }
  const qs = params.toString();
  return qs ? `?${qs}` : "";
};

export const billingSaasApi = {
  /** GET /api/billing/summary — resumo financeiro do PRÓPRIO tenant. */
  async getSummary(signal?: AbortSignal): Promise<SaasBillingSummary> {
    const data = await request<{ ok: boolean; summary: SaasBillingSummary }>(
      "/billing/summary",
      { signal },
    );
    return data.summary;
  },

  /** GET /api/billing/subscription — assinatura do PRÓPRIO tenant (ou null). */
  async getSubscription(signal?: AbortSignal): Promise<SaasSubscriptionView | null> {
    const data = await request<{ ok: boolean; subscription: SaasSubscriptionView | null }>(
      "/billing/subscription",
      { signal },
    );
    return data.subscription ?? null;
  },

  /** GET /api/billing/invoices — histórico de faturas do PRÓPRIO tenant. */
  async listInvoices(
    query?: ListInvoicesQuery,
    signal?: AbortSignal,
  ): Promise<SaasListInvoicesResult> {
    const data = await request<{
      ok: boolean;
      invoices: ReadonlyArray<SaasInvoiceListItem>;
      limit: number;
      offset: number;
      total: number;
    }>(`/billing/invoices${buildInvoicesQuery(query)}`, { signal });
    return {
      items: data.invoices ?? [],
      limit: data.limit,
      offset: data.offset,
      total: data.total,
    };
  },

  /** GET /api/billing/invoices/:invoiceId — detalhe (404 se não for do tenant). */
  async getInvoice(invoiceId: string, signal?: AbortSignal): Promise<SaasInvoiceDetail> {
    const data = await request<{ ok: boolean; invoice: SaasInvoiceDetail }>(
      `/billing/invoices/${enc(invoiceId)}`,
      { signal },
    );
    return data.invoice;
  },

  /**
   * POST /api/billing/invoices/:invoiceId/payments/checkout — cria a Checkout
   * Session HOSTED (gated + approval no servidor) e retorna a URL para REDIRECT.
   * O cliente NUNCA manipula cartão nem marca paid. Body vazio (nada sensível).
   */
  async startCheckout(invoiceId: string, signal?: AbortSignal): Promise<SaasCheckoutResult> {
    const data = await request<{ ok: boolean; url: string; sessionId: string }>(
      `/billing/invoices/${enc(invoiceId)}/payments/checkout`,
      { method: "POST", body: JSON.stringify({}), signal },
    );
    return { url: data.url, sessionId: data.sessionId };
  },

  /**
   * POST /api/billing/invoices/:invoiceId/payments/pix — Pix dinâmico BTG.
   * Hoje retorna 409 awaiting_btg_enablement (capability-detection). Quando a
   * habilitação chegar, a API passará a retornar o QR/copia-e-cola e este método
   * devolverá os dados; até lá, lança BillingSaasApiError (isAwaitingBtgEnablement).
   */
  async createPixCharge(invoiceId: string, signal?: AbortSignal): Promise<SaasPixCharge> {
    const data = await request<SaasPixChargeResponse>(
      `/billing/invoices/${enc(invoiceId)}/payments/pix`,
      { method: "POST", body: JSON.stringify({}), signal },
    );
    return normalizePixCharge(data);
  },

  /**
   * POST /api/billing/invoices/:invoiceId/payments/link — link de pagamento BTG.
   * Idem Pix: hoje 409 awaiting_btg_enablement; quando habilitado, retorna a URL.
   */
  async createPaymentLink(invoiceId: string, signal?: AbortSignal): Promise<SaasPaymentLink> {
    const data = await request<SaasPaymentLinkResponse>(
      `/billing/invoices/${enc(invoiceId)}/payments/link`,
      { method: "POST", body: JSON.stringify({}), signal },
    );
    return { url: typeof data.url === "string" ? data.url : "" };
  },
};

// ---------------------------------------------------------------------------
// Pix / Link — formas FORWARD-COMPATIBLE (a API hoje não retorna dados Pix; quando
// o BTG for habilitado, estes campos serão preenchidos pela API — NUNCA inventados).
// ---------------------------------------------------------------------------

/** Cobrança Pix (dados reais retornados pela API quando o BTG estiver habilitado). */
export interface SaasPixCharge {
  /** Payload Pix copia-e-cola (BR Code EMV). Vazio até habilitação. */
  readonly copyPaste: string;
  /** Imagem do QR em data URL (se a API fornecer). Vazio até habilitação. */
  readonly qrImageDataUrl: string;
  /** Expiração ISO, se a API fornecer. */
  readonly expiresAt: string | null;
}

interface SaasPixChargeResponse {
  readonly copyPaste?: unknown;
  readonly emv?: unknown;
  readonly brcode?: unknown;
  readonly qrImageDataUrl?: unknown;
  readonly qrCode?: unknown;
  readonly expiresAt?: unknown;
}

const asString = (value: unknown): string => (typeof value === "string" ? value : "");

/** Normaliza a resposta Pix da API (tolera nomes alternativos sem inventar dado). */
const normalizePixCharge = (data: SaasPixChargeResponse): SaasPixCharge => ({
  copyPaste: asString(data.copyPaste) || asString(data.emv) || asString(data.brcode),
  qrImageDataUrl: asString(data.qrImageDataUrl) || asString(data.qrCode),
  expiresAt: asString(data.expiresAt) || null,
});

export interface SaasPaymentLink {
  readonly url: string;
}

interface SaasPaymentLinkResponse {
  readonly url?: unknown;
}
