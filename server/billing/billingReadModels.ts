// Roomix Billing & Payments Production Delivery (006) — Incremento I5. Domínio A.
//
// READ-MODELS de billing (assinatura Roomix), READ-ONLY e SANITIZADOS. Lê a fonte
// de verdade interna (Domínio A) — billing_invoices, subscriptions, billing_accounts,
// invoice_lines, billing_external_refs, billing_provisioning_operations — e produz
// projeções estáveis para as rotas SaaS (tenant) e Console (SUPER_ADMIN_ROOMIX).
//
// Garantias inegociáveis (spec 006 §8/§13/§14 / constituição Art. II/III):
//   • NUNCA muta estado comercial: só SELECT; nada de plano/preço/MRR/acesso/paid.
//   • Tenant-scoped RÍGIDO: TODA query do SaaS filtra por context.tenantId; um
//     tenant NUNCA vê fatura/assinatura/conta de outro. As funções Console
//     (operations/divergences) são tenant-agnósticas mas SÓ chamadas atrás do RBAC
//     SUPER_ADMIN_ROOMIX no registrador.
//   • SANITIZADO: nunca expõe segredo/token/payload/headers/assinatura. As refs
//     externas só expõem { provider, environment, externalObjectType, externalObjectId
//     mascarado }. O `sanitized_error` das operações já é sanitizado na origem.
//   • Métricas via billingMetrics (fonte ÚNICA): Faturado/Recebido/Em aberto/Vencidos
//     por computeInvoiceMetrics; MRR por computeMrr (atraso/past_due NÃO sai do MRR).
//     NÃO recria métricas.
//   • Reusa billingExternalRefs/billingProvisioningOperations repositories — não
//     recria persistência.
//   • Domínio A apenas. NUNCA referencia o Domínio B.

import {
  getDatabaseProvider,
  openPostgresPool,
  openRoomixDatabase,
  type RoomixDatabase,
  type RoomixPostgresPool,
} from "../db/database.ts";
import { SecurityError, type AuthContext } from "../security.ts";
import {
  computeInvoiceMetrics,
  computeMrr,
  type InvoiceMetricInput,
  type InvoiceStatus,
  type SubscriptionMrrInput,
} from "./billingMetrics.ts";

// ---------------------------------------------------------------------------
// Tipos públicos (projeções SANITIZADAS — sem segredo/PII/payload)
// ---------------------------------------------------------------------------

export type ReadModelInvoiceStatus = InvoiceStatus;

/** Linha de fatura projetada (sanitizada). */
export interface InvoiceLineView {
  readonly id: string;
  readonly kind: string;
  readonly description: string;
  readonly quantity: number;
  readonly unitAmount: number;
  readonly amount: number;
  readonly currency: string;
}

/** Referência externa SANITIZADA (id mascarado; nunca payload/segredo). */
export interface ExternalRefView {
  readonly provider: string;
  readonly environment: string;
  readonly externalObjectType: string;
  /** id externo mascarado (ex.: 'cus_…AB12'); nunca o id cru completo. */
  readonly externalObjectId: string;
}

/** Item de fatura na listagem (sanitizado). */
export interface InvoiceListItemView {
  readonly id: string;
  readonly invoiceNumber: string;
  readonly planName: string;
  readonly billingCycle: "monthly" | "annual";
  readonly amount: number;
  readonly currency: string;
  readonly status: ReadModelInvoiceStatus;
  readonly issuedAt: string | null;
  readonly dueAt: string | null;
  readonly paidAt: string | null;
  readonly provider: string | null;
  /** evidência de liquidação (paidAt presente + status paid). NUNCA inferida de redirect/checkout. */
  readonly hasSettlementEvidence: boolean;
}

/** Detalhe de uma fatura (sanitizado): linhas, estado, vencimento, provider, refs, evidência. */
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

/** Resumo financeiro do tenant (SaaS / Console por tenant). */
export interface BillingSummaryView {
  readonly tenantId: string;
  readonly currency: string;
  readonly metrics: {
    /** Faturado = faturas emitidas (open|paid|overdue) no período. */
    readonly faturado: number;
    /** Recebido = SÓ liquidado com evidência (paid + paidAt). */
    readonly recebido: number;
    /** Em aberto = emitida + não paga + não vencida. */
    readonly emAberto: number;
    /** Vencidos = emitida + não paga + vencida. */
    readonly vencidos: number;
    readonly currency: string;
  };
  /** MRR via billingMetrics (active + past_due). Atraso NÃO remove do MRR. */
  readonly mrr: number;
  readonly invoiceCounts: {
    readonly total: number;
    readonly paid: number;
    readonly open: number;
    readonly overdue: number;
    readonly cancelled: number;
  };
}

/** Assinatura projetada (sanitizada). */
export interface SubscriptionView {
  readonly id: string;
  readonly status: string;
  readonly planCode: string | null;
  readonly planName: string | null;
  readonly monthlyAmount: number;
  readonly currency: string;
  readonly currentPeriodStart: string | null;
  readonly currentPeriodEnd: string | null;
  /** conta para MRR? (active|past_due) */
  readonly countsForMrr: boolean;
}

/** Divergência de provisionamento/reconciliação (Console; sanitizada). */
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

/** Operação de provisionamento (Console; sanitizada). */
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

/** Filtros de listagem de faturas (sanitizados pelo read-model). */
export interface ListInvoicesFilter {
  readonly status?: ReadModelInvoiceStatus;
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
// Store
// ---------------------------------------------------------------------------

export interface BillingReadModelsStore {
  /** Resumo financeiro tenant-scoped (Faturado/Recebido/Em aberto/Vencidos + MRR). */
  buildBillingSummary(context: AuthContext): Promise<BillingSummaryView>;
  /** Lista de faturas do tenant (filtros + paginação). Tenant-scoped. */
  listInvoices(context: AuthContext, filter?: ListInvoicesFilter): Promise<ListInvoicesResult>;
  /** Detalhe de UMA fatura do tenant. 404 se não for do tenant. */
  getInvoice(context: AuthContext, invoiceId: string): Promise<InvoiceDetailView>;
  /** Assinatura(s) ativas do tenant projetadas para SaaS. */
  getSubscription(context: AuthContext): Promise<SubscriptionView | null>;
  /** Console: divergências (estados de falha/recovery das operações). Tenant-agnóstico. */
  listDivergences(limit?: number): Promise<ReadonlyArray<DivergenceView>>;
  /** Console: operações de provisionamento. Tenant-agnóstico. */
  listOperations(limit?: number): Promise<ReadonlyArray<OperationView>>;
}

// ---------------------------------------------------------------------------
// Helpers PUROS (sem I/O)
// ---------------------------------------------------------------------------

const INVOICE_STATUSES: ReadonlySet<string> = new Set([
  "draft",
  "open",
  "paid",
  "overdue",
  "cancelled",
  "void",
]);

const MRR_ACTIVE: ReadonlySet<string> = new Set(["active", "past_due"]);

const nowIso = () => new Date().toISOString();

const toIso = (value: string | Date | null | undefined): string | null => {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  const text = String(value).trim();
  return text.length > 0 ? text : null;
};

const num = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

const cleanText = (value: unknown, max = 200): string =>
  String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

const normalizeStatus = (value: unknown): ReadModelInvoiceStatus => {
  const text = String(value ?? "").trim().toLowerCase();
  return (INVOICE_STATUSES.has(text) ? text : "draft") as ReadModelInvoiceStatus;
};

const normalizeCycle = (value: unknown): "monthly" | "annual" =>
  String(value ?? "").trim().toLowerCase() === "annual" ? "annual" : "monthly";

/**
 * Mascara um id externo (cus_…, sub_…, in_…) para nunca expor o id cru completo:
 * mantém o prefixo até o primeiro '_' + os últimos 4 chars. Nunca é segredo, mas
 * limita rastreabilidade cruzada por id externo no front.
 */
const maskExternalId = (value: unknown): string => {
  const raw = cleanText(value, 255).replace(/[^A-Za-z0-9_-]/g, "");
  if (!raw) return "";
  const us = raw.indexOf("_");
  const prefix = us > 0 ? raw.slice(0, us + 1) : "";
  const tail = raw.slice(-4);
  return raw.length <= 6 ? `${prefix}…` : `${prefix}…${tail}`;
};

/** Sanitiza limit/offset de paginação (defensivo contra valores absurdos). */
const sanitizeLimit = (value: number | undefined, fallback = 50): number => {
  const n = Math.round(Number(value ?? fallback));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(1, Math.min(200, n));
};

const sanitizeOffset = (value: number | undefined): number => {
  const n = Math.round(Number(value ?? 0));
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(100000, n);
};

const sanitizeStatusFilter = (value: unknown): ReadModelInvoiceStatus | null => {
  if (value === undefined || value === null || value === "") return null;
  const text = String(value).trim().toLowerCase();
  return INVOICE_STATUSES.has(text) ? (text as ReadModelInvoiceStatus) : null;
};

const assertTenantContext = (context: AuthContext): string => {
  const tenantId = String(context?.tenantId ?? "").trim();
  if (!tenantId) throw new SecurityError(400, "TENANT_REQUIRED");
  return tenantId;
};

// Linha de banco (forma neutra entre SQLite/Postgres).
interface InvoiceRow {
  id: string;
  tenant_id: string;
  organization_id: string;
  property_id: string;
  invoice_number: string;
  plan_name: string;
  billing_cycle: string;
  amount: number | string;
  currency: string;
  status: string;
  issued_at: string | Date | null;
  due_at: string | Date | null;
  paid_at: string | Date | null;
  gateway_provider: string | null;
  subscription_id: string | null;
  created_at: string | Date;
  updated_at: string | Date;
}

interface SubscriptionRow {
  id: string;
  status: string;
  plan_code: string | null;
  plan_name: string | null;
  limits_json: string | Record<string, unknown> | null;
  currency: string | null;
  current_period_start: string | Date | null;
  current_period_end: string | Date | null;
}

interface InvoiceLineRow {
  id: string;
  kind: string;
  description: string;
  quantity: number | string;
  unit_amount: number | string;
  amount: number | string;
  currency: string;
}

interface ExternalRefRow {
  provider: string;
  environment: string;
  external_object_type: string;
  external_object_id: string;
}

interface OperationRow {
  id: string;
  provider: string;
  environment: string;
  operation_type: string;
  state: string;
  attempt: number | string;
  sanitized_error: string | null;
  correlation_id: string | null;
  created_at: string | Date;
  updated_at: string | Date;
}

const parseLimits = (value: string | Record<string, unknown> | null | undefined): Record<string, unknown> => {
  if (!value) return {};
  if (typeof value === "object") return value as Record<string, unknown>;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
};

const invoiceListItemFromRow = (row: InvoiceRow): InvoiceListItemView => {
  const status = normalizeStatus(row.status);
  const paidAt = toIso(row.paid_at);
  return {
    id: row.id,
    invoiceNumber: cleanText(row.invoice_number, 120),
    planName: cleanText(row.plan_name, 160),
    billingCycle: normalizeCycle(row.billing_cycle),
    amount: num(row.amount),
    currency: cleanText(row.currency, 8) || "BRL",
    status,
    issuedAt: toIso(row.issued_at),
    dueAt: toIso(row.due_at),
    paidAt,
    provider: cleanText(row.gateway_provider, 60) || null,
    hasSettlementEvidence: status === "paid" && Boolean(paidAt),
  };
};

const metricInputFromRow = (row: InvoiceRow): InvoiceMetricInput => ({
  status: normalizeStatus(row.status),
  amount: num(row.amount),
  dueAt: toIso(row.due_at),
  paidAt: toIso(row.paid_at),
});

const subscriptionMrrInput = (sub: SubscriptionView): SubscriptionMrrInput => ({
  status: sub.status,
  monthlyAmount: sub.monthlyAmount,
});

const subscriptionViewFromRow = (row: SubscriptionRow): SubscriptionView => {
  const limits = parseLimits(row.limits_json);
  const monthly = num(limits.monthlyAmount ?? limits.monthly_amount ?? 0);
  const status = cleanText(row.status, 40).toLowerCase();
  return {
    id: row.id,
    status,
    planCode: row.plan_code ? cleanText(row.plan_code, 60) : null,
    planName: row.plan_name ? cleanText(row.plan_name, 160) : null,
    monthlyAmount: monthly,
    currency: cleanText(row.currency, 8) || "BRL",
    currentPeriodStart: toIso(row.current_period_start),
    currentPeriodEnd: toIso(row.current_period_end),
    countsForMrr: MRR_ACTIVE.has(status),
  };
};

const lineViewFromRow = (row: InvoiceLineRow): InvoiceLineView => ({
  id: row.id,
  kind: cleanText(row.kind, 30),
  description: cleanText(row.description, 240),
  quantity: num(row.quantity),
  unitAmount: num(row.unit_amount),
  amount: num(row.amount),
  currency: cleanText(row.currency, 8) || "BRL",
});

const refViewFromRow = (row: ExternalRefRow): ExternalRefView => ({
  provider: cleanText(row.provider, 20),
  environment: cleanText(row.environment, 20),
  externalObjectType: cleanText(row.external_object_type, 30),
  externalObjectId: maskExternalId(row.external_object_id),
});

const operationViewFromRow = (row: OperationRow): OperationView => ({
  id: row.id,
  provider: cleanText(row.provider, 20),
  environment: cleanText(row.environment, 20),
  operationType: cleanText(row.operation_type, 40),
  state: cleanText(row.state, 40),
  attempt: num(row.attempt),
  correlationId: row.correlation_id ? cleanText(row.correlation_id, 80) : null,
  createdAt: toIso(row.created_at) ?? nowIso(),
  updatedAt: toIso(row.updated_at) ?? nowIso(),
});

const divergenceViewFromRow = (row: OperationRow): DivergenceView => ({
  operationId: row.id,
  provider: cleanText(row.provider, 20),
  environment: cleanText(row.environment, 20),
  operationType: cleanText(row.operation_type, 40),
  state: cleanText(row.state, 40),
  attempt: num(row.attempt),
  sanitizedError: row.sanitized_error ? cleanText(row.sanitized_error, 500) : null,
  updatedAt: toIso(row.updated_at) ?? nowIso(),
});

/** Estados de operação considerados divergência (falha/recovery). */
const DIVERGENCE_STATES = Object.freeze([
  "external_failed_retryable",
  "external_failed_final",
  "persistence_recovery_required",
]);

const buildSummaryFromInvoices = (
  tenantId: string,
  invoices: ReadonlyArray<InvoiceRow>,
  subscriptions: ReadonlyArray<SubscriptionView>,
): BillingSummaryView => {
  const currency =
    (invoices[0] ? cleanText(invoices[0].currency, 8) : "") ||
    (subscriptions[0]?.currency ?? "") ||
    "BRL";
  const metrics = computeInvoiceMetrics(invoices.map(metricInputFromRow), Date.now(), currency);
  const mrr = computeMrr(subscriptions.map(subscriptionMrrInput));

  let total = 0;
  let paid = 0;
  let open = 0;
  let overdue = 0;
  let cancelled = 0;
  for (const inv of invoices) {
    total += 1;
    const status = normalizeStatus(inv.status);
    if (status === "paid") paid += 1;
    else if (status === "open" || status === "draft") open += 1;
    else if (status === "overdue") overdue += 1;
    else if (status === "cancelled" || status === "void") cancelled += 1;
  }

  return {
    tenantId,
    currency,
    metrics,
    mrr,
    invoiceCounts: { total, paid, open, overdue, cancelled },
  };
};

// ---------------------------------------------------------------------------
// SQLite
// ---------------------------------------------------------------------------

export const createSqliteBillingReadModelsStore = (
  db: RoomixDatabase = openRoomixDatabase(),
): BillingReadModelsStore => {
  const listTenantInvoiceRows = (tenantId: string): InvoiceRow[] =>
    db
      .prepare(
        `SELECT id, tenant_id, organization_id, property_id, invoice_number, plan_name,
                billing_cycle, amount, currency, status, issued_at, due_at, paid_at,
                gateway_provider, subscription_id, created_at, updated_at
         FROM billing_invoices
         WHERE tenant_id = ? AND deleted_at IS NULL
         ORDER BY COALESCE(due_at, issued_at, created_at) DESC`,
      )
      .all(tenantId) as unknown as InvoiceRow[];

  const listTenantSubscriptionViews = (tenantId: string): SubscriptionView[] =>
    (db
      .prepare(
        `SELECT s.id, s.status, s.current_period_start, s.current_period_end,
                pl.code AS plan_code, pl.name AS plan_name, pl.limits_json,
                NULL AS currency
         FROM subscriptions s
         LEFT JOIN plans pl ON pl.id = s.plan_id AND pl.deleted_at IS NULL
         WHERE s.tenant_id = ? AND s.deleted_at IS NULL`,
      )
      .all(tenantId) as unknown as SubscriptionRow[]).map(subscriptionViewFromRow);

  return {
    async buildBillingSummary(context) {
      const tenantId = assertTenantContext(context);
      const invoices = listTenantInvoiceRows(tenantId);
      const subscriptions = listTenantSubscriptionViews(tenantId);
      return buildSummaryFromInvoices(tenantId, invoices, subscriptions);
    },

    async listInvoices(context, filter) {
      const tenantId = assertTenantContext(context);
      const status = sanitizeStatusFilter(filter?.status);
      const limit = sanitizeLimit(filter?.limit);
      const offset = sanitizeOffset(filter?.offset);

      const where = status
        ? "tenant_id = ? AND deleted_at IS NULL AND status = ?"
        : "tenant_id = ? AND deleted_at IS NULL";
      const params: string[] = status ? [tenantId, status] : [tenantId];

      const totalRow = db
        .prepare(`SELECT COUNT(*) AS c FROM billing_invoices WHERE ${where}`)
        .get(...params) as { c: number | string };
      const rows = db
        .prepare(
          `SELECT id, tenant_id, organization_id, property_id, invoice_number, plan_name,
                  billing_cycle, amount, currency, status, issued_at, due_at, paid_at,
                  gateway_provider, subscription_id, created_at, updated_at
           FROM billing_invoices
           WHERE ${where}
           ORDER BY COALESCE(due_at, issued_at, created_at) DESC
           LIMIT ? OFFSET ?`,
        )
        .all(...params, limit, offset) as unknown as InvoiceRow[];
      return {
        items: rows.map(invoiceListItemFromRow),
        limit,
        offset,
        total: num(totalRow?.c),
      };
    },

    async getInvoice(context, invoiceId) {
      const tenantId = assertTenantContext(context);
      const id = cleanText(invoiceId, 80);
      // Tenant-scoped: a fatura DEVE pertencer ao tenant do contexto — senão 404
      // (não distingue "não existe" de "de outro tenant": nunca vaza existência).
      const row = db
        .prepare(
          `SELECT id, tenant_id, organization_id, property_id, invoice_number, plan_name,
                  billing_cycle, amount, currency, status, issued_at, due_at, paid_at,
                  gateway_provider, subscription_id, created_at, updated_at
           FROM billing_invoices
           WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL
           LIMIT 1`,
        )
        .get(id, tenantId) as unknown as InvoiceRow | undefined;
      if (!row) throw new SecurityError(404, "BILLING_INVOICE_NOT_FOUND");

      const lineRows = db
        .prepare(
          `SELECT id, kind, description, quantity, unit_amount, amount, currency
           FROM invoice_lines
           WHERE invoice_id = ? AND tenant_id = ?
           ORDER BY created_at ASC`,
        )
        .all(row.id, tenantId) as unknown as InvoiceLineRow[];

      // Refs externas: vínculo da billing_invoice (e do billing_account, se houver)
      // — SANITIZADAS (id mascarado). Só leitura da tabela de mapeamento.
      const refRows = db
        .prepare(
          `SELECT provider, environment, external_object_type, external_object_id
           FROM billing_external_refs
           WHERE internal_type = 'billing_invoice' AND internal_id = ?`,
        )
        .all(row.id) as unknown as ExternalRefRow[];

      const base = invoiceListItemFromRow(row);
      const detail: InvoiceDetailView = {
        ...base,
        tenantId: row.tenant_id,
        organizationId: row.organization_id,
        propertyId: row.property_id,
        subscriptionId: row.subscription_id ? cleanText(row.subscription_id, 80) : null,
        lines: lineRows.map(lineViewFromRow),
        externalRefs: refRows.map(refViewFromRow),
        createdAt: toIso(row.created_at) ?? nowIso(),
        updatedAt: toIso(row.updated_at) ?? nowIso(),
      };
      return detail;
    },

    async getSubscription(context) {
      const tenantId = assertTenantContext(context);
      const subs = listTenantSubscriptionViews(tenantId);
      if (subs.length === 0) return null;
      // Prioriza assinatura que conta para MRR (active|past_due); senão a primeira.
      return subs.find((s) => s.countsForMrr) ?? subs[0];
    },

    async listDivergences(limit = 100) {
      const lim = sanitizeLimit(limit, 100);
      const placeholders = DIVERGENCE_STATES.map(() => "?").join(", ");
      const rows = db
        .prepare(
          `SELECT id, provider, environment, operation_type, state, attempt,
                  sanitized_error, correlation_id, created_at, updated_at
           FROM billing_provisioning_operations
           WHERE state IN (${placeholders})
           ORDER BY updated_at DESC
           LIMIT ?`,
        )
        .all(...DIVERGENCE_STATES, lim) as unknown as OperationRow[];
      return rows.map(divergenceViewFromRow);
    },

    async listOperations(limit = 100) {
      const lim = sanitizeLimit(limit, 100);
      const rows = db
        .prepare(
          `SELECT id, provider, environment, operation_type, state, attempt,
                  sanitized_error, correlation_id, created_at, updated_at
           FROM billing_provisioning_operations
           ORDER BY updated_at DESC
           LIMIT ?`,
        )
        .all(lim) as unknown as OperationRow[];
      return rows.map(operationViewFromRow);
    },
  };
};

// ---------------------------------------------------------------------------
// Postgres
// ---------------------------------------------------------------------------

export const createPostgresBillingReadModelsStore = (
  pool: RoomixPostgresPool = openPostgresPool(),
): BillingReadModelsStore => {
  const listTenantInvoiceRows = async (tenantId: string): Promise<InvoiceRow[]> => {
    const result = await pool.query<InvoiceRow>(
      `SELECT id, tenant_id, organization_id, property_id, invoice_number, plan_name,
              billing_cycle, amount, currency, status, issued_at, due_at, paid_at,
              gateway_provider, subscription_id, created_at, updated_at
       FROM billing_invoices
       WHERE tenant_id = $1 AND deleted_at IS NULL
       ORDER BY COALESCE(due_at, issued_at, created_at) DESC`,
      [tenantId],
    );
    return result.rows;
  };

  const listTenantSubscriptionViews = async (tenantId: string): Promise<SubscriptionView[]> => {
    const result = await pool.query<SubscriptionRow>(
      `SELECT s.id, s.status, s.current_period_start, s.current_period_end,
              pl.code AS plan_code, pl.name AS plan_name, pl.limits_json,
              NULL AS currency
       FROM subscriptions s
       LEFT JOIN plans pl ON pl.id = s.plan_id AND pl.deleted_at IS NULL
       WHERE s.tenant_id = $1 AND s.deleted_at IS NULL`,
      [tenantId],
    );
    return result.rows.map(subscriptionViewFromRow);
  };

  return {
    async buildBillingSummary(context) {
      const tenantId = assertTenantContext(context);
      const invoices = await listTenantInvoiceRows(tenantId);
      const subscriptions = await listTenantSubscriptionViews(tenantId);
      return buildSummaryFromInvoices(tenantId, invoices, subscriptions);
    },

    async listInvoices(context, filter) {
      const tenantId = assertTenantContext(context);
      const status = sanitizeStatusFilter(filter?.status);
      const limit = sanitizeLimit(filter?.limit);
      const offset = sanitizeOffset(filter?.offset);

      const where = status
        ? "tenant_id = $1 AND deleted_at IS NULL AND status = $2"
        : "tenant_id = $1 AND deleted_at IS NULL";
      const baseParams: unknown[] = status ? [tenantId, status] : [tenantId];

      const totalResult = await pool.query<{ c: number | string }>(
        `SELECT COUNT(*) AS c FROM billing_invoices WHERE ${where}`,
        baseParams,
      );
      const limitParam = baseParams.length + 1;
      const offsetParam = baseParams.length + 2;
      const result = await pool.query<InvoiceRow>(
        `SELECT id, tenant_id, organization_id, property_id, invoice_number, plan_name,
                billing_cycle, amount, currency, status, issued_at, due_at, paid_at,
                gateway_provider, subscription_id, created_at, updated_at
         FROM billing_invoices
         WHERE ${where}
         ORDER BY COALESCE(due_at, issued_at, created_at) DESC
         LIMIT $${limitParam} OFFSET $${offsetParam}`,
        [...baseParams, limit, offset],
      );
      return {
        items: result.rows.map(invoiceListItemFromRow),
        limit,
        offset,
        total: num(totalResult.rows[0]?.c),
      };
    },

    async getInvoice(context, invoiceId) {
      const tenantId = assertTenantContext(context);
      const id = cleanText(invoiceId, 80);
      const result = await pool.query<InvoiceRow>(
        `SELECT id, tenant_id, organization_id, property_id, invoice_number, plan_name,
                billing_cycle, amount, currency, status, issued_at, due_at, paid_at,
                gateway_provider, subscription_id, created_at, updated_at
         FROM billing_invoices
         WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL
         LIMIT 1`,
        [id, tenantId],
      );
      const row = result.rows[0];
      if (!row) throw new SecurityError(404, "BILLING_INVOICE_NOT_FOUND");

      const lineResult = await pool.query<InvoiceLineRow>(
        `SELECT id, kind, description, quantity, unit_amount, amount, currency
         FROM invoice_lines
         WHERE invoice_id = $1 AND tenant_id = $2
         ORDER BY created_at ASC`,
        [row.id, tenantId],
      );

      const refResult = await pool.query<ExternalRefRow>(
        `SELECT provider, environment, external_object_type, external_object_id
         FROM billing_external_refs
         WHERE internal_type = 'billing_invoice' AND internal_id = $1`,
        [row.id],
      );

      const base = invoiceListItemFromRow(row);
      const detail: InvoiceDetailView = {
        ...base,
        tenantId: row.tenant_id,
        organizationId: row.organization_id,
        propertyId: row.property_id,
        subscriptionId: row.subscription_id ? cleanText(row.subscription_id, 80) : null,
        lines: lineResult.rows.map(lineViewFromRow),
        externalRefs: refResult.rows.map(refViewFromRow),
        createdAt: toIso(row.created_at) ?? nowIso(),
        updatedAt: toIso(row.updated_at) ?? nowIso(),
      };
      return detail;
    },

    async getSubscription(context) {
      const tenantId = assertTenantContext(context);
      const subs = await listTenantSubscriptionViews(tenantId);
      if (subs.length === 0) return null;
      return subs.find((s) => s.countsForMrr) ?? subs[0];
    },

    async listDivergences(limit = 100) {
      const lim = sanitizeLimit(limit, 100);
      const result = await pool.query<OperationRow>(
        `SELECT id, provider, environment, operation_type, state, attempt,
                sanitized_error, correlation_id, created_at, updated_at
         FROM billing_provisioning_operations
         WHERE state = ANY($1::text[])
         ORDER BY updated_at DESC
         LIMIT $2`,
        [DIVERGENCE_STATES, lim],
      );
      return result.rows.map(divergenceViewFromRow);
    },

    async listOperations(limit = 100) {
      const lim = sanitizeLimit(limit, 100);
      const result = await pool.query<OperationRow>(
        `SELECT id, provider, environment, operation_type, state, attempt,
                sanitized_error, correlation_id, created_at, updated_at
         FROM billing_provisioning_operations
         ORDER BY updated_at DESC
         LIMIT $1`,
        [lim],
      );
      return result.rows.map(operationViewFromRow);
    },
  };
};

export const createConfiguredBillingReadModelsStore = (): BillingReadModelsStore =>
  getDatabaseProvider() === "postgres"
    ? createPostgresBillingReadModelsStore()
    : createSqliteBillingReadModelsStore();
