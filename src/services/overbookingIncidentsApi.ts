/**
 * Client for /api/properties/:propertyId/overbooking/incidents.
 *
 * Mirrors the shape of reservationApiService. All calls go through the
 * authenticated session cookie and the property is enforced server-side.
 */

export type OverbookingSourceChannel =
  | "booking"
  | "airbnb"
  | "expedia"
  | "channel_manager"
  | "roomix_direct"
  | "direct"
  | "manual"
  | "other";

export type OverbookingResolutionType =
  | "relocated"
  | "cancelled_external"
  | "cancelled_internal"
  | "accepted_risk"
  | "ignored"
  | "other";

export type OverbookingStatus = "open" | "resolved" | "ignored";
export type OverbookingSeverity = "warning" | "critical";

export interface OverbookingIncidentDto {
  id: string;
  tenantId: string;
  organizationId: string;
  propertyId: string;
  roomId: string;
  bedId: string | null;
  existingReservationId: string | null;
  existingBlockId: string | null;
  incomingReservationId: string | null;
  sourceChannel: OverbookingSourceChannel;
  externalReservationId: string | null;
  checkInDate: string;
  checkOutDate: string;
  nights: number;
  severity: OverbookingSeverity;
  status: OverbookingStatus;
  resolutionType: OverbookingResolutionType | null;
  notes: string | null;
  createdByUserId: string | null;
  resolvedByUserId: string | null;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
}

export class OverbookingApiError extends Error {
  status: number;
  code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "OverbookingApiError";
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
    throw new OverbookingApiError(response.status, code || payload.message || "OVERBOOKING_API_ERROR", code);
  }
  const contentType = response.headers.get("content-type") || "";
  if (!contentType.toLowerCase().includes("application/json")) {
    throw new OverbookingApiError(response.status || 502, "OVERBOOKING_API_NON_JSON", "OVERBOOKING_API_NON_JSON");
  }
  try {
    return (await response.json()) as T;
  } catch {
    throw new OverbookingApiError(response.status || 502, "OVERBOOKING_API_INVALID_JSON", "OVERBOOKING_API_INVALID_JSON");
  }
};

const base = (propertyId: string, suffix = "") =>
  `/api/properties/${encodeURIComponent(propertyId)}/overbooking${suffix}`;

export interface ListOverbookingIncidentsFilter {
  status?: OverbookingStatus;
  sourceChannel?: OverbookingSourceChannel;
  roomId?: string;
  limit?: number;
}

export const overbookingIncidentsApi = {
  async list(propertyId: string, filter: ListOverbookingIncidentsFilter = {}) {
    const params = new URLSearchParams();
    if (filter.status) params.set("status", filter.status);
    if (filter.sourceChannel) params.set("sourceChannel", filter.sourceChannel);
    if (filter.roomId) params.set("roomId", filter.roomId);
    if (filter.limit) params.set("limit", String(filter.limit));
    const qs = params.toString();
    return requestJson<{ propertyId: string; incidents: OverbookingIncidentDto[]; openCount: number }>(
      `${base(propertyId, "/incidents")}${qs ? `?${qs}` : ""}`,
    );
  },

  async get(propertyId: string, incidentId: string) {
    const data = await requestJson<{ incident: OverbookingIncidentDto }>(
      base(propertyId, `/incidents/${encodeURIComponent(incidentId)}`),
    );
    return data.incident;
  },

  async resolve(
    propertyId: string,
    incidentId: string,
    payload: { resolutionType: OverbookingResolutionType; notes?: string | null },
  ) {
    const data = await requestJson<{ incident: OverbookingIncidentDto }>(
      base(propertyId, `/incidents/${encodeURIComponent(incidentId)}/resolve`),
      { method: "POST", body: JSON.stringify(payload) },
    );
    return data.incident;
  },

  async ignore(propertyId: string, incidentId: string, payload: { notes?: string | null } = {}) {
    const data = await requestJson<{ incident: OverbookingIncidentDto }>(
      base(propertyId, `/incidents/${encodeURIComponent(incidentId)}/ignore`),
      { method: "POST", body: JSON.stringify(payload) },
    );
    return data.incident;
  },

  async simulateInbound(
    propertyId: string,
    payload: {
      roomId: string;
      checkInDate: string;
      checkOutDate: string;
      sourceChannel?: OverbookingSourceChannel;
      externalReservationId?: string;
      existingReservationId?: string;
      notes?: string;
    },
  ) {
    return requestJson<
      | { outcome: "incident_opened" | "incident_replayed"; incident: OverbookingIncidentDto }
      | { outcome: "reservation_created"; reservation: unknown }
    >(base(propertyId, "/simulate-inbound"), {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  /**
   * Rooms available to host the existing reservation pointed to by the
   * incident. Backend filters by tenant + property + window conflict.
   */
  async listAvailableRooms(propertyId: string, incidentId: string) {
    return requestJson<{
      incident: OverbookingIncidentDto;
      currentRoomId: string;
      availableRooms: Array<{ id: string; code: string | null; name: string | null; isCurrent: boolean }>;
    }>(base(propertyId, `/incidents/${encodeURIComponent(incidentId)}/available-rooms`));
  },

  /**
   * Move the existing reservation pointed to by the incident to a new room.
   * Backend re-validates conflict; on success the incident is auto-resolved
   * with resolutionType="relocated".
   */
  async relocate(
    propertyId: string,
    incidentId: string,
    payload: { newRoomId: string; newBedId?: string | null; notes?: string },
  ) {
    return requestJson<{ reservation: unknown; incident: OverbookingIncidentDto }>(
      base(propertyId, `/incidents/${encodeURIComponent(incidentId)}/relocate`),
      { method: "POST", body: JSON.stringify(payload) },
    );
  },
};
