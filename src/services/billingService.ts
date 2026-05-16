import type { CommercialRequest } from "./commercialRequestService";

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

export type BillingInvoice = {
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

export type BillingAddon = {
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
  addOns: BillingAddon[];
  paymentDisclaimer: string;
};

export class BillingApiError extends Error {
  status: number;
  code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "BillingApiError";
    this.status = status;
    this.code = code;
  }
}

const readErrorPayload = async (response: Response) => {
  try {
    return (await response.json()) as { error?: string; code?: string; message?: string };
  } catch {
    return {};
  }
};

const requestJson = async <T>(url: string, init: RequestInit = {}): Promise<T> => {
  const response = await fetch(url, {
    ...init,
    credentials: "include",
    headers: {
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(init.headers || {}),
    },
  });

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    const code = payload.code || payload.error;
    throw new BillingApiError(
      response.status,
      code || payload.message || "BILLING_API_ERROR",
      code,
    );
  }

  return (await response.json()) as T;
};

const propertyPath = (propertyId: string, suffix = "") =>
  `/api/properties/${encodeURIComponent(propertyId)}${suffix}`;

export const billingService = {
  async getSummary(propertyId: string): Promise<BillingSummary> {
    const data = await requestJson<{ summary: BillingSummary }>(
      propertyPath(propertyId, "/billing/summary"),
    );
    return data.summary;
  },

  async listInvoices(propertyId: string): Promise<BillingInvoice[]> {
    const data = await requestJson<{ invoices: BillingInvoice[] }>(
      propertyPath(propertyId, "/billing/invoices"),
    );
    return data.invoices;
  },

  async getInvoice(propertyId: string, invoiceId: string): Promise<BillingInvoice> {
    const data = await requestJson<{ invoice: BillingInvoice }>(
      propertyPath(propertyId, `/billing/invoices/${encodeURIComponent(invoiceId)}`),
    );
    return data.invoice;
  },

  async listAddOns(propertyId: string): Promise<BillingAddon[]> {
    const data = await requestJson<{ addOns: BillingAddon[] }>(
      propertyPath(propertyId, "/billing/add-ons"),
    );
    return data.addOns;
  },

  async requestAddon(propertyId: string, addonId: string): Promise<{
    request: CommercialRequest;
    addOn: BillingAddon;
  }> {
    return requestJson(
      propertyPath(propertyId, `/billing/add-ons/${encodeURIComponent(addonId)}/request`),
      { method: "POST", body: JSON.stringify({}) },
    );
  },
};
