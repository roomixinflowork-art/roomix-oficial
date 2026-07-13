export type InventoryPosAvailability = {
  pos: boolean;
  minibar: boolean;
  reception: boolean;
  direct: boolean;
};

export type InventoryPosItem = {
  id: string;
  propertyId: string;
  type: "product" | "service";
  name: string;
  category: string;
  sku: string | null;
  description: string | null;
  priceCents: number;
  costCents: number | null;
  promotionalPriceCents: number | null;
  saleUnit: string;
  stockControlled: boolean;
  minimumStock: number;
  stock: number | null;
  active: boolean;
  allowDiscount: boolean;
  allowPriceOverride: boolean;
  requireAvailableStock: boolean;
  allowNegativeStock: boolean;
  stockDecrementMode: "automatic" | "manual";
  defaultLocationId: string | null;
  availability: InventoryPosAvailability;
  lastMovementAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type InventoryPosLocation = {
  id: string;
  propertyId: string;
  name: string;
  code: string;
  status: "active" | "inactive";
  isDefault: boolean;
};

export type InventoryPosCapabilities = {
  manageItems: boolean;
  adjustStock: boolean;
  viewCost: boolean;
  createSale: boolean;
  applyDiscount: boolean;
  cancelSale: boolean;
  viewHistory: boolean;
  viewReports: boolean;
  exportData: boolean;
};

export type InventoryPosBootstrap = {
  items: InventoryPosItem[];
  locations: InventoryPosLocation[];
  summary: {
    activeItems: number;
    totalStockValueCents: number | null;
    lowStockCount: number;
    monthMovementCount: number;
    activeLocationCount: number;
  };
  capabilities: InventoryPosCapabilities;
  plan: { tier: string; itemLimit: number | null };
  integrations: { imageUpload: false; roomixDirect: false; stayChargeLedger: "linked_only" };
};

export type InventoryPosHistoryEvent = {
  id: string;
  occurredAt: string;
  type: "sale" | "stay_charge" | "stock_adjustment" | "loss" | "cancellation";
  description: string;
  reservationId: string | null;
  reservationCode: string | null;
  roomName: string | null;
  valueCents: number | null;
  actorUserId: string;
  actorName: string;
  status: string;
  saleId: string | null;
};

export type InventoryPosHistory = {
  rows: InventoryPosHistoryEvent[];
  totalCount: number;
  page: number;
  pageSize: number;
  users: Array<{ id: string; name: string }>;
  summary: {
    salesCents: number;
    stayCharges: number;
    stockAdjustments: number;
    cancellations: number;
  };
};

export type InventoryPosStay = {
  id: string;
  reservationCode: string;
  status: string;
  checkInDate: string;
  checkOutDate: string;
  guestId: string;
  guestName: string;
  roomId: string;
  roomName: string;
};

export type InventoryPosReport = {
  range: { from: string; to: string };
  kpis: {
    salesTodayCents: number;
    salesMonthCents: number;
    criticalItems: number;
    recentMovements: number;
  };
  salesSummary: {
    series: Array<{ date: string; valueCents: number }>;
    averageTicketCents: number;
    itemsSold: number;
    stayCharges: number;
  };
  bestSellers: Array<{
    rank: number;
    itemId: string;
    name: string;
    quantity: number;
    salesCount: number;
    valueCents: number;
  }>;
  criticalStock: Array<{
    itemId: string;
    name: string;
    current: number;
    minimum: number;
    status: "critical" | "low_stock";
  }>;
  recentMovements: InventoryPosHistoryEvent[];
};

export class InventoryPosApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string) {
    super(code);
    this.name = "InventoryPosApiError";
    this.status = status;
    this.code = code;
  }
}

const request = async <T>(url: string, init: RequestInit = {}): Promise<T> => {
  const response = await fetch(url, {
    ...init,
    credentials: "include",
    headers: {
      Accept: "application/json",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(init.headers || {}),
    },
  });
  const contentType = response.headers.get("content-type") || "";
  let body: any = null;
  if (contentType.includes("application/json")) {
    body = await response.json();
  } else {
    const text = await response.text();
    if (!response.ok || /<!doctype html/i.test(text)) {
      throw new InventoryPosApiError(response.status || 502, "INVENTORY_API_NON_JSON_RESPONSE");
    }
  }
  if (!response.ok) {
    throw new InventoryPosApiError(response.status, String(body?.error || body?.code || `HTTP_${response.status}`));
  }
  return body as T;
};

const base = (propertyId: string) =>
  `/api/properties/${encodeURIComponent(propertyId)}/inventory-pos`;
const query = (values: Record<string, unknown>) => {
  const params = new URLSearchParams();
  Object.entries(values).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "" && value !== "all") params.set(key, String(value));
  });
  const result = params.toString();
  return result ? `?${result}` : "";
};

export const inventoryPosApiService = {
  async getBootstrap(propertyId: string) {
    return (await request<{ inventory: InventoryPosBootstrap }>(`${base(propertyId)}/bootstrap`)).inventory;
  },
  async createLocation(propertyId: string, payload: { name: string; code?: string; isDefault?: boolean }) {
    return (await request<{ location: InventoryPosLocation }>(`${base(propertyId)}/locations`, {
      method: "POST", body: JSON.stringify(payload),
    })).location;
  },
  async createItem(propertyId: string, payload: Record<string, unknown>) {
    return (await request<{ item: InventoryPosItem }>(`${base(propertyId)}/items`, {
      method: "POST", body: JSON.stringify(payload),
    })).item;
  },
  async updateItem(propertyId: string, itemId: string, payload: Record<string, unknown>) {
    return (await request<{ item: InventoryPosItem }>(`${base(propertyId)}/items/${encodeURIComponent(itemId)}`, {
      method: "PATCH", body: JSON.stringify(payload),
    })).item;
  },
  async removeItem(propertyId: string, itemId: string) {
    return request<{ id: string; disposition: "deleted" | "deactivated" }>(
      `${base(propertyId)}/items/${encodeURIComponent(itemId)}`,
      { method: "DELETE" },
    );
  },
  async adjustStock(propertyId: string, payload: Record<string, unknown>) {
    return request<{ item: InventoryPosItem; movementId: string }>(`${base(propertyId)}/stock-adjustments`, {
      method: "POST", body: JSON.stringify(payload),
    });
  },
  async getEligibleStays(propertyId: string) {
    return (await request<{ stays: InventoryPosStay[] }>(`${base(propertyId)}/eligible-stays`)).stays;
  },
  async createSale(propertyId: string, payload: Record<string, unknown>) {
    return request<{ sale: any; replayed: boolean }>(`${base(propertyId)}/sales`, {
      method: "POST", body: JSON.stringify(payload),
    });
  },
  async cancelSale(propertyId: string, saleId: string, reason: string) {
    return request<{ sale: any; replayed: boolean }>(
      `${base(propertyId)}/sales/${encodeURIComponent(saleId)}/cancel`,
      { method: "POST", body: JSON.stringify({ reason }) },
    );
  },
  async getHistory(propertyId: string, filters: Record<string, unknown>) {
    return (await request<{ history: InventoryPosHistory }>(`${base(propertyId)}/history${query(filters)}`)).history;
  },
  async getReports(propertyId: string, filters: Record<string, unknown>) {
    return (await request<{ report: InventoryPosReport }>(`${base(propertyId)}/reports${query(filters)}`)).report;
  },
  exportUrl(propertyId: string, filters: Record<string, unknown>) {
    return `${base(propertyId)}/export${query(filters)}`;
  },
};
