export type FnrhEnvironment = "disabled" | "sandbox" | "production";
export type FnrhCadasturStatus = "unknown" | "pending" | "regular" | "irregular";
export type FnrhReservationStatusValue =
  | "not_ready"
  | "pending_guest_data"
  | "ready"
  | "queued"
  | "sent"
  | "accepted"
  | "rejected"
  | "failed"
  | "skipped";
export type FnrhLogStatus = "success" | "failed" | "skipped";

export type FnrhSettings = {
  id: string | null;
  tenantId: string;
  organizationId: string;
  propertyId: string;
  enabled: boolean;
  environment: FnrhEnvironment;
  cadasturStatus: FnrhCadasturStatus;
  cadasturNumber: string | null;
  fnrhResponsibleName: string | null;
  fnrhResponsibleCpfMasked: string | null;
  hasApiKey: boolean;
  apiVersion: string;
  lastConnectionTestAt: string | null;
  lastConnectionStatus: string | null;
  lastConnectionError: string | null;
  createdAt: string | null;
  updatedAt: string | null;
};

export type FnrhSettingsPayload = {
  enabled?: boolean;
  environment?: FnrhEnvironment;
  cadasturStatus?: FnrhCadasturStatus;
  cadasturNumber?: string | null;
  fnrhResponsibleName?: string | null;
  fnrhResponsibleCpf?: string | null;
  apiKey?: string | null;
  apiVersion?: string | null;
};

export type FnrhReservationStatus = {
  id: string;
  tenantId: string;
  organizationId: string;
  propertyId: string;
  reservationId: string;
  guestId: string;
  status: FnrhReservationStatusValue;
  fnrhExternalId: string | null;
  protocolNumber: string | null;
  lastPayloadHash: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  lastAttemptAt: string | null;
  acceptedAt: string | null;
  missingFields: string[];
  createdAt: string;
  updatedAt: string;
};

export type FnrhSubmissionLog = {
  id: string;
  propertyId: string;
  reservationId: string | null;
  guestId: string | null;
  action: "validate" | "queue" | "submit" | "retry" | "skip" | "connection_test";
  status: FnrhLogStatus;
  environment: FnrhEnvironment;
  requestSummary: Record<string, unknown>;
  responseSummary: Record<string, unknown>;
  errorCode: string | null;
  errorMessage: string | null;
  createdByUserId: string | null;
  createdAt: string;
};

export type FnrhConnectionTestResult = {
  status: FnrhLogStatus;
  message: string;
  environment: FnrhEnvironment;
  dryRun: true;
  settings: FnrhSettings;
  log: FnrhSubmissionLog;
};

export type FnrhQueueResult = {
  statusRecord: FnrhReservationStatus;
  missingFields: string[];
  dryRun: true;
  queued: boolean;
  log: FnrhSubmissionLog;
};

export class FnrhApiError extends Error {
  status: number;
  code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "FnrhApiError";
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
      Accept: "application/json",
      ...(init.headers || {}),
    },
  });

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    const code = payload.code || payload.error;
    throw new FnrhApiError(response.status, code || payload.message || "FNRH_API_ERROR", code);
  }

  return (await response.json()) as T;
};

const fnrhPath = (propertyId: string, suffix = "") =>
  `/api/properties/${encodeURIComponent(propertyId)}/fnrh${suffix}`;

export const fnrhService = {
  async getSettings(propertyId: string) {
    const data = await requestJson<{ settings: FnrhSettings }>(fnrhPath(propertyId, "/settings"));
    return data.settings;
  },

  async updateSettings(propertyId: string, payload: FnrhSettingsPayload) {
    const data = await requestJson<{ settings: FnrhSettings }>(fnrhPath(propertyId, "/settings"), {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
    return data.settings;
  },

  async testConnection(propertyId: string) {
    const data = await requestJson<{ result: FnrhConnectionTestResult }>(
      fnrhPath(propertyId, "/test-connection"),
      { method: "POST", body: JSON.stringify({}) },
    );
    return data.result;
  },

  async listReservationStatuses(propertyId: string) {
    const data = await requestJson<{ statuses: FnrhReservationStatus[] }>(
      fnrhPath(propertyId, "/reservations"),
    );
    return data.statuses;
  },

  async listLogs(propertyId: string) {
    const data = await requestJson<{ logs: FnrhSubmissionLog[] }>(fnrhPath(propertyId, "/logs"));
    return data.logs;
  },

  async queueReservation(propertyId: string, reservationId: string) {
    const data = await requestJson<{ result: FnrhQueueResult }>(
      `/api/properties/${encodeURIComponent(propertyId)}/reservations/${encodeURIComponent(reservationId)}/fnrh/queue`,
      { method: "POST", body: JSON.stringify({}) },
    );
    return data.result;
  },

  async retryReservation(propertyId: string, reservationId: string) {
    const data = await requestJson<{ result: FnrhQueueResult }>(
      `/api/properties/${encodeURIComponent(propertyId)}/reservations/${encodeURIComponent(reservationId)}/fnrh/retry`,
      { method: "POST", body: JSON.stringify({}) },
    );
    return data.result;
  },
};
