import {
  getDatabaseProvider,
  openPostgresPool,
  openRoomixDatabase,
  type RoomixDatabase,
  type RoomixPostgresPool,
} from "./database.ts";
import { SecurityError, type AuthContext } from "../security.ts";
import {
  createConfiguredCommercialRequestStore,
  type CommercialRequestRecord,
} from "./commercialRequestsRepository.ts";
// Fonte única de métricas financeiras (Billing & Payments Core, Fase A).
import { computeInvoiceMetrics, type InvoiceMetricInput, type InvoiceStatus } from "../billing/billingMetrics.ts";

export type BillingInvoiceStatus = "draft" | "open" | "paid" | "overdue" | "cancelled" | "void";
export type BillingCycle = "monthly" | "annual";
export type BillingPlanStatus = "ativo" | "pendente" | "vencido" | "cancelado" | "teste";
export type BillingAddonStatus =
  | "not_contracted"
  | "requested"
  | "in_review"
  | "active"
  | "blocked_by_plan"
  | "preparing";

export type BillingInvoicePublic = {
  id: string;
  tenantId: string;
  organizationId: string;
  propertyId: string;
  invoiceNumber: string;
  planName: string;
  billingCycle: BillingCycle;
  amount: number;
  currency: string;
  status: BillingInvoiceStatus;
  issuedAt: string | null;
  dueAt: string | null;
  paidAt: string | null;
  externalReference: string | null;
  gatewayProvider: string | null;
  externalInvoiceUrl: string | null;
  pdfUrl: string | null;
  paymentMethod: string | null;
  actions: {
    viewAvailable: boolean;
    downloadAvailable: boolean;
  };
  createdAt: string;
  updatedAt: string;
};

export type BillingAddonPublic = {
  id: string;
  label: string;
  description: string;
  status: BillingAddonStatus;
  requiredPlan: string | null;
  commercialRequestId: string | null;
  commercialRequestStatus: string | null;
  gatewayProviders?: string[];
  note?: string;
};

export type BillingSummary = {
  tenantId: string;
  organizationId: string;
  propertyId: string;
  propertyName: string;
  plan: {
    code: string;
    name: string;
    status: BillingPlanStatus;
    billingCycle: BillingCycle;
    amount: number;
    currency: string;
    includedUnits: number | null;
    source: "subscription" | "organization" | "fallback";
    modulesEssential: string[];
    modulesOptional: string[];
    addOnsContracted: string[];
  };
  subscription: {
    id: string | null;
    status: string | null;
    currentPeriodStart: string | null;
    currentPeriodEnd: string | null;
  };
  nextInvoice: {
    status: "planned" | "not_generated";
    dueAt: string | null;
    amount: number;
    currency: string;
    note: string;
  };
  invoiceSummary: {
    total: number;
    paid: number;
    open: number;
    overdue: number;
    cancelled: number;
  };
  // Métricas em moeda calculadas pelo serviço ÚNICO (billingMetrics) — Faturado/
  // Recebido (só com evidência)/Em aberto/Vencidos. Aditivo; consumidores antigos
  // ignoram. MRR é tenant-level (Console), não entra no resumo por-propriedade.
  financialMetrics: {
    faturado: number;
    recebido: number;
    emAberto: number;
    vencidos: number;
    currency: string;
  };
  addOns: BillingAddonPublic[];
  paymentDisclaimer: string;
};

export type BillingStore = {
  getSummary(context: AuthContext, propertyId: string): Promise<BillingSummary>;
  listInvoices(context: AuthContext, propertyId: string, limit?: number): Promise<BillingInvoicePublic[]>;
  getInvoice(context: AuthContext, propertyId: string, invoiceId: string): Promise<BillingInvoicePublic>;
  listAddOns(context: AuthContext, propertyId: string): Promise<BillingAddonPublic[]>;
  requestAddon(context: AuthContext, propertyId: string, addonId: string): Promise<{
    request: CommercialRequestRecord;
    addOn: BillingAddonPublic;
  }>;
};

type PropertyPlanRow = {
  property_id: string;
  tenant_id: string;
  organization_id: string;
  property_name: string;
  property_currency: string | null;
  organization_plan_code: string | null;
  subscription_id: string | null;
  subscription_status: string | null;
  current_period_start: string | Date | null;
  current_period_end: string | Date | null;
  plan_code: string | null;
  plan_name: string | null;
  limits_json: string | Record<string, unknown> | null;
};

type BillingInvoiceRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
  property_id: string;
  invoice_number: string;
  plan_name: string;
  billing_cycle: BillingCycle;
  amount: number | string;
  currency: string;
  status: BillingInvoiceStatus;
  issued_at: string | Date | null;
  due_at: string | Date | null;
  paid_at: string | Date | null;
  external_reference: string | null;
  gateway_provider: string | null;
  external_invoice_url: string | null;
  pdf_url: string | null;
  metadata_json: string | Record<string, unknown> | null;
  created_at: string | Date;
  updated_at: string | Date;
};

type GatewayStatusRow = {
  provider: string;
  status: string;
};

const PAYMENT_DISCLAIMER =
  "A Roomix não recebe, retém ou intermedia valores. Os pagamentos são processados pela conta conectada da própria propriedade.";

const PLAN_CATALOG: Record<string, {
  code: string;
  name: string;
  amount: number;
  includedUnits: number | null;
  modulesEssential: string[];
  modulesOptional: string[];
}> = {
  starter: {
    code: "starter",
    name: "Plano Starter",
    amount: 199,
    includedUnits: 5,
    modulesEssential: ["Mapa de reservas", "Tarifas", "Relatorios operacionais", "Motor direto"],
    modulesOptional: ["Mensagens basicas", "Governanca basica"],
  },
  growth: {
    code: "growth",
    name: "Plano Growth",
    amount: 299,
    includedUnits: 15,
    modulesEssential: ["Mapa de reservas", "Tarifas", "Governanca", "Mensagens S.O.", "CRM"],
    modulesOptional: ["Relatorios avancados", "Canais por add-on"],
  },
  evolution: {
    code: "evolution",
    name: "Plano Evolution",
    amount: 499,
    includedUnits: 40,
    modulesEssential: ["Operacao completa", "Governanca", "Inventario & POS", "Automacoes", "Financeiro"],
    modulesOptional: ["Pagamentos Integrados", "Canais Manager", "Agentes Roomix"],
  },
  enterprise: {
    code: "enterprise",
    name: "Plano Enterprise",
    amount: 899,
    includedUnits: null,
    modulesEssential: ["Operacao completa", "Multi-propriedade", "Integracoes avancadas", "Auditoria"],
    modulesOptional: ["Pagamentos Integrados", "Canais Manager", "Agentes Roomix", "Fiscal sob contrato"],
  },
};

const ADDON_LABELS: Record<string, string> = {
  integrated_payments: "Pagamentos Integrados",
  channel_manager: "Canais Manager",
  roomix_agents: "Agentes Roomix",
  housekeeping: "Governanca",
  inventory_pos: "Inventario & POS",
  fiscal: "Nota Fiscal & Fiscal",
};

const ADDON_DESCRIPTIONS: Record<string, string> = {
  integrated_payments: "Conexao controlada com Mercado Pago ou InfinitePay da propria propriedade.",
  channel_manager: "Sincronizacao via Channel Manager em ambiente controlado.",
  roomix_agents: "Assistentes Roomix para leitura, auditoria e recomendacoes operacionais.",
  housekeeping: "Rotina de governanca, limpeza, inspecao e prioridade operacional.",
  inventory_pos: "Estoque, consumo interno e ponto de venda operacional.",
  fiscal: "Recursos fiscais e documentos integrados quando contratados.",
};

const OPEN_COMMERCIAL_STATUSES = new Set(["requested", "in_review"]);
const ACTIVE_COMMERCIAL_STATUSES = new Set(["approved", "completed"]);
const PAYMENT_ALLOWED_PLANS = new Set(["evolution", "enterprise"]);

const nowIso = () => new Date().toISOString();

const toIsoString = (value: string | Date | null | undefined) => {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
};

const parseJsonObject = (value: string | Record<string, unknown> | null | undefined) => {
  if (!value) return {};
  if (typeof value === "object") return value;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
};

const normalizePlanCode = (code?: string | null) => {
  const normalized = String(code || "").trim().toLowerCase();
  if (normalized === "starter" || normalized === "growth" || normalized === "evolution" || normalized === "enterprise") {
    return normalized;
  }
  return "starter";
};

const normalizeBillingCycle = (value: unknown): BillingCycle =>
  String(value || "").toLowerCase() === "annual" ? "annual" : "monthly";

const mapSubscriptionStatus = (status?: string | null): BillingPlanStatus => {
  switch (String(status || "").toLowerCase()) {
    case "active":
      return "ativo";
    case "pending":
      return "pendente";
    case "past_due":
    case "suspended":
      return "vencido";
    case "cancelled":
      return "cancelado";
    case "trial":
    default:
      return "teste";
  }
};

const addDaysIso = (value: string | Date | null | undefined, days: number) => {
  const date = value ? new Date(value) : new Date();
  if (Number.isNaN(date.getTime())) return nowIso();
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString();
};

const cleanExternalUrl = (value: string | null | undefined) => {
  const text = String(value || "").trim();
  if (!text) return null;
  if (!/^https:\/\//i.test(text)) return null;
  return text.slice(0, 500);
};

const cleanText = (value: unknown, max = 160) =>
  String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

const assertPropertyAccess = (context: AuthContext, propertyId: string) => {
  if (!propertyId) throw new SecurityError(400, "PROPERTY_REQUIRED");
  if (context.securityRole === "SUPER_ADMIN_ROOMIX" || context.canAccessAllProperties) return;
  if (!context.allowedPropertyIds.includes(propertyId)) throw new SecurityError(403, "PROPERTY_FORBIDDEN");
};

const safeInvoiceFromRow = (row: BillingInvoiceRow): BillingInvoicePublic => {
  const metadata = parseJsonObject(row.metadata_json);
  const paymentMethod = cleanText(metadata.paymentMethod || metadata.payment_method || "", 80) || null;
  const externalInvoiceUrl = cleanExternalUrl(row.external_invoice_url);
  const pdfUrl = cleanExternalUrl(row.pdf_url);
  return {
    id: row.id,
    tenantId: row.tenant_id,
    organizationId: row.organization_id,
    propertyId: row.property_id,
    invoiceNumber: row.invoice_number,
    planName: row.plan_name,
    billingCycle: normalizeBillingCycle(row.billing_cycle),
    amount: Number(row.amount || 0),
    currency: row.currency || "BRL",
    status: row.status,
    issuedAt: toIsoString(row.issued_at),
    dueAt: toIsoString(row.due_at),
    paidAt: toIsoString(row.paid_at),
    externalReference: cleanText(row.external_reference, 120) || null,
    gatewayProvider: cleanText(row.gateway_provider, 60) || null,
    externalInvoiceUrl,
    pdfUrl,
    paymentMethod,
    actions: {
      viewAvailable: Boolean(externalInvoiceUrl),
      downloadAvailable: Boolean(pdfUrl),
    },
    createdAt: toIsoString(row.created_at) || nowIso(),
    updatedAt: toIsoString(row.updated_at) || nowIso(),
  };
};

const invoiceSummary = (invoices: BillingInvoicePublic[]) => ({
  total: invoices.length,
  paid: invoices.filter((invoice) => invoice.status === "paid").length,
  open: invoices.filter((invoice) => invoice.status === "open" || invoice.status === "draft").length,
  overdue: invoices.filter((invoice) => invoice.status === "overdue").length,
  cancelled: invoices.filter((invoice) => invoice.status === "cancelled" || invoice.status === "void").length,
});

const requestForAddon = (requests: CommercialRequestRecord[], addonId: string) =>
  requests.find((request) => request.requestedModule === addonId);

const buildAddon = (
  addonId: string,
  planCode: string,
  requests: CommercialRequestRecord[],
  gatewayConnections: GatewayStatusRow[],
): BillingAddonPublic => {
  const request = requestForAddon(requests, addonId);
  const connectedGateways = gatewayConnections.filter((gateway) => gateway.status === "connected");

  let status: BillingAddonStatus = "not_contracted";
  let requiredPlan: string | null = null;
  let note: string | undefined;

  if (addonId === "integrated_payments") {
    requiredPlan = "Plano Evolution";
    if (connectedGateways.length > 0) {
      status = "active";
    } else if (request && OPEN_COMMERCIAL_STATUSES.has(request.status)) {
      status = request.status === "in_review" ? "in_review" : "requested";
    } else if (request && ACTIVE_COMMERCIAL_STATUSES.has(request.status)) {
      status = "preparing";
    } else if (!PAYMENT_ALLOWED_PLANS.has(planCode)) {
      status = "blocked_by_plan";
      note = "Disponivel mediante upgrade para Evolution ou Enterprise.";
    }
  } else if (addonId === "channel_manager") {
    if (planCode === "enterprise") status = "active";
    else if (request && OPEN_COMMERCIAL_STATUSES.has(request.status)) status = request.status === "in_review" ? "in_review" : "requested";
    else status = "not_contracted";
  } else if (addonId === "roomix_agents") {
    status = planCode === "enterprise" ? "active" : "preparing";
  } else if (addonId === "housekeeping") {
    status = planCode === "starter" ? "not_contracted" : "active";
  } else if (addonId === "inventory_pos") {
    status = planCode === "evolution" || planCode === "enterprise" ? "active" : "not_contracted";
  } else if (addonId === "fiscal") {
    status = "preparing";
    note = "Modulo previsto para contratacao futura.";
  }

  return {
    id: addonId,
    label: ADDON_LABELS[addonId] || addonId,
    description: ADDON_DESCRIPTIONS[addonId] || "Add-on Roomix.",
    status,
    requiredPlan,
    commercialRequestId: request?.id || null,
    commercialRequestStatus: request?.status || null,
    gatewayProviders: addonId === "integrated_payments" ? ["mercado_pago", "infinitepay"] : undefined,
    note,
  };
};

const buildAddons = (
  planCode: string,
  requests: CommercialRequestRecord[],
  gatewayConnections: GatewayStatusRow[],
) =>
  [
    "integrated_payments",
    "channel_manager",
    "roomix_agents",
    "housekeeping",
    "inventory_pos",
    "fiscal",
  ].map((addonId) => buildAddon(addonId, planCode, requests, gatewayConnections));

const buildSummaryFromParts = (
  row: PropertyPlanRow,
  invoices: BillingInvoicePublic[],
  requests: CommercialRequestRecord[],
  gatewayConnections: GatewayStatusRow[],
): BillingSummary => {
  const limits = parseJsonObject(row.limits_json);
  const planCode = normalizePlanCode(row.plan_code || row.organization_plan_code);
  const catalog = PLAN_CATALOG[planCode] || PLAN_CATALOG.starter;
  const billingCycle = normalizeBillingCycle(limits.billingCycle || limits.billing_cycle);
  const amount = Number(limits.monthlyAmount || limits.monthly_amount || catalog.amount);
  const currentPeriodEnd = toIsoString(row.current_period_end);
  const dueAt = currentPeriodEnd || addDaysIso(null, 30);
  const source = row.subscription_id ? "subscription" : row.organization_plan_code ? "organization" : "fallback";
  const addOns = buildAddons(planCode, requests, gatewayConnections);

  return {
    tenantId: row.tenant_id,
    organizationId: row.organization_id,
    propertyId: row.property_id,
    propertyName: row.property_name,
    plan: {
      code: catalog.code,
      name: catalog.name,
      status: mapSubscriptionStatus(row.subscription_status),
      billingCycle,
      amount: billingCycle === "annual" ? amount * 12 : amount,
      currency: row.property_currency || "BRL",
      includedUnits: catalog.includedUnits,
      source,
      modulesEssential: catalog.modulesEssential,
      modulesOptional: catalog.modulesOptional,
      addOnsContracted: addOns.filter((addon) => addon.status === "active").map((addon) => addon.label),
    },
    subscription: {
      id: row.subscription_id || null,
      status: row.subscription_status || null,
      currentPeriodStart: toIsoString(row.current_period_start),
      currentPeriodEnd,
    },
    nextInvoice: {
      status: "planned",
      dueAt,
      amount,
      currency: row.property_currency || "BRL",
      note: "Previsao calculada a partir do plano atual; ainda nao e uma fatura emitida.",
    },
    invoiceSummary: invoiceSummary(invoices),
    financialMetrics: computeInvoiceMetrics(
      invoices.map<InvoiceMetricInput>((inv) => ({
        status: inv.status as InvoiceStatus,
        amount: inv.amount,
        dueAt: inv.dueAt,
        paidAt: inv.paidAt,
      })),
      Date.now(),
      row.property_currency || "BRL",
    ),
    addOns,
    paymentDisclaimer: PAYMENT_DISCLAIMER,
  };
};

const normalizeAddonId = (value: unknown) => {
  const addonId = cleanText(value, 80).toLowerCase().replace(/\s+/g, "_");
  if (!Object.prototype.hasOwnProperty.call(ADDON_LABELS, addonId)) {
    throw new SecurityError(400, "BILLING_ADDON_INVALID");
  }
  return addonId;
};

export const createSqliteBillingStore = (db: RoomixDatabase = openRoomixDatabase()): BillingStore => {
  const getPropertyPlan = (context: AuthContext, propertyId: string) => {
    assertPropertyAccess(context, propertyId);
    const row = db
      .prepare(
        `SELECT
           p.id AS property_id,
           p.tenant_id,
           p.organization_id,
           p.name AS property_name,
           p.currency AS property_currency,
           o.plan_code AS organization_plan_code,
           s.id AS subscription_id,
           s.status AS subscription_status,
           s.current_period_start,
           s.current_period_end,
           pl.code AS plan_code,
           pl.name AS plan_name,
           pl.limits_json
         FROM properties p
         INNER JOIN organizations o ON o.id = p.organization_id AND o.tenant_id = p.tenant_id
         LEFT JOIN subscriptions s ON s.tenant_id = p.tenant_id
           AND s.organization_id = p.organization_id
           AND (s.property_id = p.id OR s.property_id IS NULL)
           AND s.deleted_at IS NULL
         LEFT JOIN plans pl ON pl.id = s.plan_id AND pl.deleted_at IS NULL
         WHERE p.id = ? AND p.tenant_id = ? AND p.deleted_at IS NULL
         ORDER BY CASE WHEN s.property_id = p.id THEN 0 ELSE 1 END, s.created_at DESC
         LIMIT 1`,
      )
      .get(propertyId, context.tenantId) as PropertyPlanRow | undefined;
    if (!row) throw new SecurityError(404, "PROPERTY_NOT_FOUND");
    return row;
  };

  const listGatewayConnections = (row: PropertyPlanRow) =>
    db
      .prepare(
        `SELECT provider, status
         FROM payment_gateway_connections
         WHERE property_id = ? AND tenant_id = ? AND organization_id = ?`,
      )
      .all(row.property_id, row.tenant_id, row.organization_id) as GatewayStatusRow[];

  const listPropertyInvoices = (row: PropertyPlanRow, limit = 50) =>
    (db
      .prepare(
        `SELECT *
         FROM billing_invoices
         WHERE property_id = ? AND tenant_id = ? AND organization_id = ? AND deleted_at IS NULL
         ORDER BY COALESCE(due_at, issued_at, created_at) DESC
         LIMIT ?`,
      )
      .all(row.property_id, row.tenant_id, row.organization_id, Math.max(1, Math.min(200, Math.round(limit)))) as BillingInvoiceRow[]).map(safeInvoiceFromRow);

  return {
    async getSummary(context, propertyId) {
      const row = getPropertyPlan(context, propertyId);
      const invoices = listPropertyInvoices(row, 200);
      const requests = await createConfiguredCommercialRequestStore().listForProperty(context, propertyId, 100);
      const gatewayConnections = listGatewayConnections(row);
      return buildSummaryFromParts(row, invoices, requests, gatewayConnections);
    },
    async listInvoices(context, propertyId, limit = 50) {
      const row = getPropertyPlan(context, propertyId);
      return listPropertyInvoices(row, limit);
    },
    async getInvoice(context, propertyId, invoiceId) {
      const row = getPropertyPlan(context, propertyId);
      const invoice = db
        .prepare(
          `SELECT *
           FROM billing_invoices
           WHERE id = ? AND property_id = ? AND tenant_id = ? AND organization_id = ? AND deleted_at IS NULL
           LIMIT 1`,
        )
        .get(invoiceId, row.property_id, row.tenant_id, row.organization_id) as BillingInvoiceRow | undefined;
      if (!invoice) throw new SecurityError(404, "BILLING_INVOICE_NOT_FOUND");
      return safeInvoiceFromRow(invoice);
    },
    async listAddOns(context, propertyId) {
      const row = getPropertyPlan(context, propertyId);
      const requests = await createConfiguredCommercialRequestStore().listForProperty(context, propertyId, 100);
      return buildAddons(normalizePlanCode(row.plan_code || row.organization_plan_code), requests, listGatewayConnections(row));
    },
    async requestAddon(context, propertyId, addonIdValue) {
      const row = getPropertyPlan(context, propertyId);
      const addonId = normalizeAddonId(addonIdValue);
      const request = await createConfiguredCommercialRequestStore().create(context, propertyId, {
        requestedModule: addonId,
        requestedPlan: addonId === "integrated_payments" ? "Evolution" : null,
        message: `Solicitacao para ativar ${ADDON_LABELS[addonId]} nesta propriedade.`,
        sourcePage: "billing_addons",
      });
      const requests = await createConfiguredCommercialRequestStore().listForProperty(context, propertyId, 100);
      const addOn = buildAddon(addonId, normalizePlanCode(row.plan_code || row.organization_plan_code), requests, listGatewayConnections(row));
      return { request, addOn };
    },
  };
};

export const createPostgresBillingStore = (pool: RoomixPostgresPool = openPostgresPool()): BillingStore => {
  const getPropertyPlan = async (context: AuthContext, propertyId: string) => {
    assertPropertyAccess(context, propertyId);
    const result = await pool.query<PropertyPlanRow>(
      `SELECT
         p.id AS property_id,
         p.tenant_id,
         p.organization_id,
         p.name AS property_name,
         p.currency AS property_currency,
         o.plan_code AS organization_plan_code,
         s.id AS subscription_id,
         s.status AS subscription_status,
         s.current_period_start,
         s.current_period_end,
         pl.code AS plan_code,
         pl.name AS plan_name,
         pl.limits_json
       FROM properties p
       INNER JOIN organizations o ON o.id = p.organization_id AND o.tenant_id = p.tenant_id
       LEFT JOIN subscriptions s ON s.tenant_id = p.tenant_id
         AND s.organization_id = p.organization_id
         AND (s.property_id = p.id OR s.property_id IS NULL)
         AND s.deleted_at IS NULL
       LEFT JOIN plans pl ON pl.id = s.plan_id AND pl.deleted_at IS NULL
       WHERE p.id = $1 AND p.tenant_id = $2 AND p.deleted_at IS NULL
       ORDER BY CASE WHEN s.property_id = p.id THEN 0 ELSE 1 END, s.created_at DESC
       LIMIT 1`,
      [propertyId, context.tenantId],
    );
    const row = result.rows[0];
    if (!row) throw new SecurityError(404, "PROPERTY_NOT_FOUND");
    return row;
  };

  const listGatewayConnections = async (row: PropertyPlanRow) => {
    const result = await pool.query<GatewayStatusRow>(
      `SELECT provider, status
       FROM payment_gateway_connections
       WHERE property_id = $1 AND tenant_id = $2 AND organization_id = $3`,
      [row.property_id, row.tenant_id, row.organization_id],
    );
    return result.rows;
  };

  const listPropertyInvoices = async (row: PropertyPlanRow, limit = 50) => {
    const result = await pool.query<BillingInvoiceRow>(
      `SELECT *
       FROM billing_invoices
       WHERE property_id = $1 AND tenant_id = $2 AND organization_id = $3 AND deleted_at IS NULL
       ORDER BY COALESCE(due_at, issued_at, created_at) DESC
       LIMIT $4`,
      [row.property_id, row.tenant_id, row.organization_id, Math.max(1, Math.min(200, Math.round(limit)))],
    );
    return result.rows.map(safeInvoiceFromRow);
  };

  return {
    async getSummary(context, propertyId) {
      const row = await getPropertyPlan(context, propertyId);
      const invoices = await listPropertyInvoices(row, 200);
      const requests = await createConfiguredCommercialRequestStore().listForProperty(context, propertyId, 100);
      const gatewayConnections = await listGatewayConnections(row);
      return buildSummaryFromParts(row, invoices, requests, gatewayConnections);
    },
    async listInvoices(context, propertyId, limit = 50) {
      const row = await getPropertyPlan(context, propertyId);
      return listPropertyInvoices(row, limit);
    },
    async getInvoice(context, propertyId, invoiceId) {
      const row = await getPropertyPlan(context, propertyId);
      const result = await pool.query<BillingInvoiceRow>(
        `SELECT *
         FROM billing_invoices
         WHERE id = $1 AND property_id = $2 AND tenant_id = $3 AND organization_id = $4 AND deleted_at IS NULL
         LIMIT 1`,
        [invoiceId, row.property_id, row.tenant_id, row.organization_id],
      );
      if (!result.rows[0]) throw new SecurityError(404, "BILLING_INVOICE_NOT_FOUND");
      return safeInvoiceFromRow(result.rows[0]);
    },
    async listAddOns(context, propertyId) {
      const row = await getPropertyPlan(context, propertyId);
      const requests = await createConfiguredCommercialRequestStore().listForProperty(context, propertyId, 100);
      const gatewayConnections = await listGatewayConnections(row);
      return buildAddons(normalizePlanCode(row.plan_code || row.organization_plan_code), requests, gatewayConnections);
    },
    async requestAddon(context, propertyId, addonIdValue) {
      const row = await getPropertyPlan(context, propertyId);
      const addonId = normalizeAddonId(addonIdValue);
      const request = await createConfiguredCommercialRequestStore().create(context, propertyId, {
        requestedModule: addonId,
        requestedPlan: addonId === "integrated_payments" ? "Evolution" : null,
        message: `Solicitacao para ativar ${ADDON_LABELS[addonId]} nesta propriedade.`,
        sourcePage: "billing_addons",
      });
      const requests = await createConfiguredCommercialRequestStore().listForProperty(context, propertyId, 100);
      const gatewayConnections = await listGatewayConnections(row);
      const addOn = buildAddon(addonId, normalizePlanCode(row.plan_code || row.organization_plan_code), requests, gatewayConnections);
      return { request, addOn };
    },
  };
};

export const createConfiguredBillingStore = () =>
  getDatabaseProvider() === "postgres"
    ? createPostgresBillingStore()
    : createSqliteBillingStore();
