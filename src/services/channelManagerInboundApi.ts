/**
 * Client for the Channel Manager INBOUND admin endpoints (mappings + events).
 *
 * Mirrors the shape of reservationApiService / overbookingIncidentsApi:
 * session-cookie auth, JSON responses, typed errors.
 */

export type CmInboundChannel =
  | "booking"
  | "airbnb"
  | "expedia"
  | "channel_manager"
  | "direct"
  | "other";

export type CmInboundOutcome =
  | "reservation_created"
  | "reservation_replayed"
  | "incident_opened"
  | "incident_replayed"
  | "mapping_missing"
  | "invalid_payload"
  | "rejected";

export interface CmInboundMappingDto {
  id: string;
  tenantId: string;
  organizationId: string;
  propertyId: string;
  channel: CmInboundChannel;
  externalListingId: string;
  externalListingName: string | null;
  internalRoomId: string;
  active: boolean;
  createdByUserId: string | null;
  createdAt: string;
  updatedAt: string;
  deactivatedAt: string | null;
  metadata: Record<string, unknown>;
}

export interface CmInboundEventDto {
  id: string;
  tenantId: string;
  organizationId: string;
  propertyId: string;
  channel: CmInboundChannel;
  externalReservationId: string;
  externalListingId: string | null;
  idempotencyKey: string;
  outcome: CmInboundOutcome;
  reservationId: string | null;
  incidentId: string | null;
  payloadHash: string | null;
  status: "processed" | "failed" | "ignored";
  errorCode: string | null;
  notes: string | null;
  metadata: Record<string, unknown>;
  receivedAt: string;
  processedAt: string;
  resolvedAt: string | null;
}

export class CmInboundApiError extends Error {
  status: number;
  code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "CmInboundApiError";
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
    throw new CmInboundApiError(response.status, code || payload.message || "CM_INBOUND_API_ERROR", code);
  }
  const contentType = response.headers.get("content-type") || "";
  if (!contentType.toLowerCase().includes("application/json")) {
    throw new CmInboundApiError(response.status || 502, "CM_INBOUND_API_NON_JSON", "CM_INBOUND_API_NON_JSON");
  }
  try {
    return (await response.json()) as T;
  } catch {
    throw new CmInboundApiError(response.status || 502, "CM_INBOUND_API_INVALID_JSON", "CM_INBOUND_API_INVALID_JSON");
  }
};

const base = (propertyId: string, suffix = "") =>
  `/api/properties/${encodeURIComponent(propertyId)}/channel-manager/inbound${suffix}`;

export const channelManagerInboundApi = {
  async listMappings(
    propertyId: string,
    filter: { channel?: CmInboundChannel; active?: boolean } = {},
  ) {
    const params = new URLSearchParams();
    if (filter.channel) params.set("channel", filter.channel);
    if (filter.active !== undefined) params.set("active", String(filter.active));
    const qs = params.toString();
    return requestJson<{ propertyId: string; mappings: CmInboundMappingDto[] }>(
      `${base(propertyId, "/mappings")}${qs ? `?${qs}` : ""}`,
    );
  },
  async registerMapping(
    propertyId: string,
    payload: {
      channel: CmInboundChannel;
      externalListingId: string;
      externalListingName?: string | null;
      internalRoomId: string;
    },
  ) {
    const data = await requestJson<{ mapping: CmInboundMappingDto }>(
      base(propertyId, "/mappings"),
      { method: "POST", body: JSON.stringify(payload) },
    );
    return data.mapping;
  },
  async deactivateMapping(propertyId: string, mappingId: string) {
    const data = await requestJson<{ mapping: CmInboundMappingDto }>(
      base(propertyId, `/mappings/${encodeURIComponent(mappingId)}`),
      { method: "DELETE" },
    );
    return data.mapping;
  },
  async listEvents(
    propertyId: string,
    filter: { outcome?: CmInboundOutcome; pendingMappingOnly?: boolean; limit?: number } = {},
  ) {
    const params = new URLSearchParams();
    if (filter.outcome) params.set("outcome", filter.outcome);
    if (filter.pendingMappingOnly) params.set("pendingMappingOnly", "true");
    if (filter.limit) params.set("limit", String(filter.limit));
    const qs = params.toString();
    return requestJson<{ propertyId: string; events: CmInboundEventDto[] }>(
      `${base(propertyId, "/events")}${qs ? `?${qs}` : ""}`,
    );
  },
  async resolveEvent(propertyId: string, eventId: string, payload: { notes?: string } = {}) {
    const data = await requestJson<{ event: CmInboundEventDto }>(
      base(propertyId, `/events/${encodeURIComponent(eventId)}/resolve`),
      { method: "POST", body: JSON.stringify(payload) },
    );
    return data.event;
  },
};
