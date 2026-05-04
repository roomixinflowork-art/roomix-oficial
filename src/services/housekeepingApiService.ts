export type HousekeepingApiTaskStatus = "pending" | "in_progress" | "completed" | "cancelled";
export type HousekeepingApiTaskPriority = "low" | "normal" | "high" | "urgent";

export type HousekeepingApiTask = {
  id: string;
  tenantId: string;
  organizationId: string;
  propertyId: string;
  roomId: string;
  reservationId: string | null;
  type: "housekeeping_cleaning";
  status: HousekeepingApiTaskStatus;
  priority: HousekeepingApiTaskPriority;
  title: string;
  description: string | null;
  guestName: string | null;
  createdFrom: string;
  assignedToUserId: string | null;
  dueAt: string | null;
  completedAt: string | null;
  completedByUserId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};

export type HousekeepingApiTaskPayload = {
  roomId: string;
  reservationId?: string | null;
  type?: "housekeeping_cleaning";
  status?: HousekeepingApiTaskStatus;
  priority?: HousekeepingApiTaskPriority;
  title?: string;
  description?: string | null;
  guestName?: string | null;
  createdFrom?: string;
  assignedToUserId?: string | null;
  dueAt?: string | null;
  metadata?: Record<string, unknown>;
};

export class HousekeepingApiError extends Error {
  status: number;
  code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "HousekeepingApiError";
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
    throw new HousekeepingApiError(
      response.status,
      code || payload.message || "HOUSEKEEPING_API_ERROR",
      code,
    );
  }

  const contentType = response.headers.get("content-type") || "";
  if (!contentType.toLowerCase().includes("application/json")) {
    const preview = await response.clone().text().catch(() => "");
    const isHtml = /<!doctype html|<html[\s>]/i.test(preview) || contentType.toLowerCase().includes("text/html");
    const code = isHtml ? "HOUSEKEEPING_API_HTML_RESPONSE" : "HOUSEKEEPING_API_NON_JSON_RESPONSE";
    throw new HousekeepingApiError(response.status || 502, code, code);
  }

  try {
    return (await response.json()) as T;
  } catch {
    throw new HousekeepingApiError(
      response.status || 502,
      "HOUSEKEEPING_API_INVALID_JSON",
      "HOUSEKEEPING_API_INVALID_JSON",
    );
  }
};

const propertyPath = (propertyId: string, suffix = "") =>
  `/api/properties/${encodeURIComponent(propertyId)}/housekeeping${suffix}`;

export const housekeepingApiService = {
  async listTasks(propertyId: string) {
    const data = await requestJson<{ tasks: HousekeepingApiTask[] }>(propertyPath(propertyId, "/tasks"));
    return data.tasks;
  },

  async createTask(propertyId: string, payload: HousekeepingApiTaskPayload) {
    const data = await requestJson<{ task: HousekeepingApiTask; reused?: boolean }>(
      propertyPath(propertyId, "/tasks"),
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
    return data;
  },

  async updateTask(propertyId: string, taskId: string, payload: Partial<HousekeepingApiTaskPayload>) {
    const data = await requestJson<{ task: HousekeepingApiTask }>(
      propertyPath(propertyId, `/tasks/${encodeURIComponent(taskId)}`),
      {
        method: "PATCH",
        body: JSON.stringify(payload),
      },
    );
    return data.task;
  },

  async completeTask(propertyId: string, taskId: string) {
    const data = await requestJson<{ task: HousekeepingApiTask; room?: unknown }>(
      propertyPath(propertyId, `/tasks/${encodeURIComponent(taskId)}/complete`),
      { method: "POST" },
    );
    return data;
  },
};
