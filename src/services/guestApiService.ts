export type GuestApiGuest = {
  id: string;
  tenantId: string;
  organizationId: string;
  propertyId: string;
  fullName: string;
  email: string | null;
  phone: string | null;
  documentType: string | null;
  documentNumberMasked: string | null;
  country: string | null;
  notes: string | null;
  status: "active" | "inactive";
};

export type GuestApiPayload = {
  fullName: string;
  email?: string | null;
  phone?: string | null;
  documentType?: string | null;
  documentNumber?: string | null;
  country?: string | null;
  notes?: string | null;
  status?: "active" | "inactive";
};

export class GuestApiError extends Error {
  status: number;
  code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "GuestApiError";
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
    throw new GuestApiError(response.status, code || payload.message || "GUEST_API_ERROR", code);
  }

  const contentType = response.headers.get("content-type") || "";
  if (!contentType.toLowerCase().includes("application/json")) {
    const preview = await response.clone().text().catch(() => "");
    const isHtml = /<!doctype html|<html[\s>]/i.test(preview) || contentType.toLowerCase().includes("text/html");
    const code = isHtml ? "GUEST_API_HTML_RESPONSE" : "GUEST_API_NON_JSON_RESPONSE";
    throw new GuestApiError(response.status || 502, code, code);
  }

  try {
    return (await response.json()) as T;
  } catch {
    throw new GuestApiError(response.status || 502, "GUEST_API_INVALID_JSON", "GUEST_API_INVALID_JSON");
  }
};

const propertyPath = (propertyId: string, suffix = "") =>
  `/api/properties/${encodeURIComponent(propertyId)}${suffix}`;

export const guestApiService = {
  async listGuests(propertyId: string) {
    const data = await requestJson<{ guests: GuestApiGuest[] }>(propertyPath(propertyId, "/guests"));
    return data.guests;
  },

  async getGuest(propertyId: string, guestId: string) {
    const data = await requestJson<{ guest: GuestApiGuest }>(
      propertyPath(propertyId, `/guests/${encodeURIComponent(guestId)}`),
    );
    return data.guest;
  },

  async createGuest(propertyId: string, payload: GuestApiPayload) {
    const data = await requestJson<{ guest: GuestApiGuest }>(propertyPath(propertyId, "/guests"), {
      method: "POST",
      body: JSON.stringify(payload),
    });
    return data.guest;
  },

  async updateGuest(propertyId: string, guestId: string, payload: GuestApiPayload) {
    const data = await requestJson<{ guest: GuestApiGuest }>(
      propertyPath(propertyId, `/guests/${encodeURIComponent(guestId)}`),
      {
        method: "PATCH",
        body: JSON.stringify(payload),
      },
    );
    return data.guest;
  },

  async deleteGuest(propertyId: string, guestId: string) {
    return requestJson<{ id: string; deleted: true }>(
      propertyPath(propertyId, `/guests/${encodeURIComponent(guestId)}`),
      { method: "DELETE" },
    );
  },
};
