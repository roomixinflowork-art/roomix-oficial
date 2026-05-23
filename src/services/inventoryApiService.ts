export type InventoryApiProperty = {
  id: string;
  tenantId: string;
  organizationId: string;
  workspaceId: string;
  name: string;
  code: string;
  status: string;
  timezone: string;
  currency: string;
  locale: string;
  checkInTime: string;
  checkOutTime: string;
  planTier?: "Starter" | "Growth" | "Evolution" | "Enterprise";
  postalCode?: string | null;
  street?: string | null;
  addressNumber?: string | null;
  addressComplement?: string | null;
  neighborhood?: string | null;
  city?: string | null;
  state?: string | null;
  country?: string | null;
  logo?: string | null;
  propertyColor?: string | null;
};

export type InventoryApiRoomType = {
  id: string;
  tenantId: string;
  organizationId: string;
  propertyId: string;
  name: string;
  description: string | null;
  capacityAdults: number;
  capacityChildren: number;
  maxOccupancy: number;
  baseOccupancy: number;
  isShared: boolean;
  defaultSalesBase: "per-room" | "per-bed";
  bedCount: number;
  status: "active" | "inactive";
  roomCount: number;
};

export type InventoryApiBed = {
  id: string;
  tenantId: string;
  organizationId: string;
  propertyId: string;
  roomId: string;
  roomTypeId: string;
  label: string;
  code: string | null;
  position?: number;
  order?: number;
  status: "active" | "inactive" | "maintenance" | "blocked";
  isActive?: boolean;
  active?: boolean;
};

export type InventoryApiRoom = {
  id: string;
  tenantId: string;
  organizationId: string;
  propertyId: string;
  roomTypeId: string;
  number: string;
  name: string | null;
  floor: string | null;
  status: "active" | "inactive" | "maintenance" | "blocked";
  housekeepingStatus: "clean" | "dirty" | "cleaning" | "inspected";
  maintenanceStatus: "ok" | "needs_attention" | "out_of_order";
  isActive: boolean;
  isShared: boolean;
  capacity: number;
  defaultSalesBase: "per-room" | "per-bed";
  beds: InventoryApiBed[];
};

export type InventoryApiRoomTypePayload = {
  name: string;
  description?: string | null;
  capacityAdults: number;
  capacityChildren: number;
  maxOccupancy: number;
  baseOccupancy: number;
  isShared?: boolean;
  isPrivateRoom?: boolean;
  defaultSalesBase?: "per-room" | "per-bed";
  pricingUnit?: "room" | "bed";
  bedCount?: number;
  status: "active" | "inactive";
};

export type InventoryApiPropertyPayload = {
  sourcePropertyId?: string | null;
  name: string;
  propertyCode?: string | null;
  timezone?: string | null;
  currency?: string | null;
  locale?: string | null;
  checkInTime?: string | null;
  checkOutTime?: string | null;
  provisioningMode?: "new-account" | "new-network" | "existing-account";
  organizationId?: string | null;
  organizationName?: string | null;
  planTier?: "Starter" | "Growth" | "Evolution" | "Enterprise" | null;
  totalUnits?: number | null;
  city?: string | null;
  state?: string | null;
  country?: string | null;
  postalCode?: string | null;
  street?: string | null;
  addressNumber?: string | null;
  addressComplement?: string | null;
  neighborhood?: string | null;
  logo?: string | null;
  propertyColor?: string | null;
};

export type BrazilCepLookupResult = {
  postalCode: string;
  street: string;
  complement: string;
  neighborhood: string;
  city: string;
  state: string;
  country: string;
  provider: string;
};

export type InventoryApiRoomPayload = {
  roomTypeId: string;
  number: string;
  name?: string | null;
  floor?: string | null;
  status: "active" | "inactive" | "maintenance" | "blocked";
  housekeepingStatus: "clean" | "dirty" | "cleaning" | "inspected";
  maintenanceStatus: "ok" | "needs_attention" | "out_of_order";
  isActive: boolean;
  beds?: Array<{
    id?: string;
    label?: string;
    name?: string;
    code?: string | null;
    position?: number;
    order?: number;
    status?: "active" | "inactive" | "maintenance" | "blocked";
    isActive?: boolean;
    active?: boolean;
  }>;
};

export class InventoryApiError extends Error {
  status: number;
  code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "InventoryApiError";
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
    throw new InventoryApiError(
      response.status,
      code || payload.message || "INVENTORY_API_ERROR",
      code,
    );
  }

  const contentType = response.headers.get("content-type") || "";
  if (!contentType.toLowerCase().includes("application/json")) {
    const preview = await response.clone().text().catch(() => "");
    const isHtml = /<!doctype html|<html[\s>]/i.test(preview) || contentType.toLowerCase().includes("text/html");
    const code = isHtml ? "INVENTORY_API_HTML_RESPONSE" : "INVENTORY_API_NON_JSON_RESPONSE";
    throw new InventoryApiError(response.status || 502, code, code);
  }

  try {
    return (await response.json()) as T;
  } catch {
    throw new InventoryApiError(response.status || 502, "INVENTORY_API_INVALID_JSON", "INVENTORY_API_INVALID_JSON");
  }
};

const propertyPath = (propertyId: string, suffix = "") =>
  `/api/properties/${encodeURIComponent(propertyId)}${suffix}`;

export const inventoryApiService = {
  async listProperties() {
    const data = await requestJson<{ properties: InventoryApiProperty[] }>("/api/properties");
    return data.properties;
  },

  async getProperty(propertyId: string) {
    const data = await requestJson<{ property: InventoryApiProperty }>(propertyPath(propertyId));
    return data.property;
  },

  async createProperty(payload: InventoryApiPropertyPayload) {
    const data = await requestJson<{
      property: InventoryApiProperty;
      provisioningStatus?: string;
      channelManagerPropertyId?: string;
    }>("/api/properties", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    return data.property;
  },

  async lookupBrazilCep(cep: string) {
    const digits = cep.replace(/\D/g, "");
    const data = await requestJson<{ address: BrazilCepLookupResult }>(
      `/api/addresses/br/cep/${encodeURIComponent(digits)}`,
    );
    return data.address;
  },

  async updateProperty(propertyId: string, payload: InventoryApiPropertyPayload) {
    const data = await requestJson<{
      property: InventoryApiProperty;
      channelManagerResync?: { status: "synced" | "failed"; error?: string };
    }>(propertyPath(propertyId), {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
    // Legacy shape — callers expect just the property. The `channelManagerResync`
    // metadata is exposed by the server but consumed by Audit / manual resync UI,
    // not by the update path.
    return data.property;
  },

  /**
   * Manual "Reenviar ao Channel Manager" — exige SUPER_ADMIN_ROOMIX no backend.
   * Cookie/sessão é gerenciada pelo navegador. O service token nunca trafega
   * pelo frontend; o servidor é quem assina a chamada ao Channel Manager.
   */
  async resyncToChannelManager(propertyId: string) {
    const data = await requestJson<{
      ok: boolean;
      channelManagerResync: { status: "synced" | "failed"; at: string };
      error?: string;
      externalPropertyId?: string;
    }>(propertyPath(propertyId, "/channel-manager/resync"), {
      method: "POST",
      body: JSON.stringify({}),
    });
    return data;
  },

  async listRoomTypes(propertyId: string) {
    const data = await requestJson<{ roomTypes: InventoryApiRoomType[] }>(
      propertyPath(propertyId, "/room-types"),
    );
    return data.roomTypes;
  },

  async createRoomType(propertyId: string, payload: InventoryApiRoomTypePayload) {
    const data = await requestJson<{ roomType: InventoryApiRoomType }>(
      propertyPath(propertyId, "/room-types"),
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
    return data.roomType;
  },

  async updateRoomType(
    propertyId: string,
    roomTypeId: string,
    payload: InventoryApiRoomTypePayload,
  ) {
    const data = await requestJson<{ roomType: InventoryApiRoomType }>(
      propertyPath(propertyId, `/room-types/${encodeURIComponent(roomTypeId)}`),
      {
        method: "PATCH",
        body: JSON.stringify(payload),
      },
    );
    return data.roomType;
  },

  async deleteRoomType(propertyId: string, roomTypeId: string) {
    return requestJson<{ id: string; deleted: true }>(
      propertyPath(propertyId, `/room-types/${encodeURIComponent(roomTypeId)}`),
      { method: "DELETE" },
    );
  },

  async listRooms(propertyId: string) {
    const data = await requestJson<{ rooms: InventoryApiRoom[] }>(
      propertyPath(propertyId, "/rooms"),
    );
    return data.rooms;
  },

  async createRoom(propertyId: string, payload: InventoryApiRoomPayload) {
    const data = await requestJson<{ room: InventoryApiRoom }>(
      propertyPath(propertyId, "/rooms"),
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
    return data.room;
  },

  async updateRoom(propertyId: string, roomId: string, payload: InventoryApiRoomPayload) {
    const data = await requestJson<{ room: InventoryApiRoom }>(
      propertyPath(propertyId, `/rooms/${encodeURIComponent(roomId)}`),
      {
        method: "PATCH",
        body: JSON.stringify(payload),
      },
    );
    return data.room;
  },

  async deleteRoom(propertyId: string, roomId: string) {
    return requestJson<{ id: string; deleted: true }>(
      propertyPath(propertyId, `/rooms/${encodeURIComponent(roomId)}`),
      { method: "DELETE" },
    );
  },
};
