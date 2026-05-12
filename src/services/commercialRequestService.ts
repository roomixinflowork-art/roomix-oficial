export type CommercialRequestStatus =
  | "requested"
  | "in_review"
  | "approved"
  | "rejected"
  | "completed"
  | "cancelled";

export type CommercialRequest = {
  id: string;
  tenantId: string;
  organizationId: string;
  propertyId: string;
  requestedByUserId: string;
  requestedModule: string;
  requestedPlan: string | null;
  status: CommercialRequestStatus;
  message: string | null;
  sourcePage: string | null;
  createdAt: string;
  updatedAt: string;
};

export class CommercialRequestApiError extends Error {
  status: number;
  code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "CommercialRequestApiError";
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
    throw new CommercialRequestApiError(
      response.status,
      code || payload.message || "COMMERCIAL_REQUEST_API_ERROR",
      code,
    );
  }

  return (await response.json()) as T;
};

const propertyPath = (propertyId: string, suffix = "") =>
  `/api/properties/${encodeURIComponent(propertyId)}${suffix}`;

export const commercialRequestService = {
  async listForProperty(propertyId: string): Promise<CommercialRequest[]> {
    const data = await requestJson<{ requests: CommercialRequest[] }>(
      propertyPath(propertyId, "/commercial-requests"),
    );
    return data.requests;
  },

  async create(propertyId: string, payload: {
    requestedModule: string;
    requestedPlan?: string | null;
    message?: string | null;
    sourcePage?: string | null;
  }): Promise<CommercialRequest> {
    const data = await requestJson<{ request: CommercialRequest }>(
      propertyPath(propertyId, "/commercial-requests"),
      { method: "POST", body: JSON.stringify(payload) },
    );
    return data.request;
  },

  async listPlatform(): Promise<CommercialRequest[]> {
    const data = await requestJson<{ requests: CommercialRequest[] }>("/api/platform/commercial-requests");
    return data.requests;
  },

  async updatePlatform(requestId: string, payload: {
    status: CommercialRequestStatus;
    message?: string | null;
  }): Promise<CommercialRequest> {
    const data = await requestJson<{ request: CommercialRequest }>(
      `/api/platform/commercial-requests/${encodeURIComponent(requestId)}`,
      { method: "PATCH", body: JSON.stringify(payload) },
    );
    return data.request;
  },
};
