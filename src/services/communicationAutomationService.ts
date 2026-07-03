export type CommunicationEventType =
  | "reservation.created"
  | "reservation.confirmed"
  | "reservation.cancelled"
  | "reservation.payment_pending"
  | "reservation.payment_confirmed"
  | "reservation.payment_timeout"
  | "reservation.checkin_due"
  | "reservation.checked_in"
  | "reservation.checkout_due"
  | "reservation.checked_out"
  | "reservation.no_show"
  | "room.cleaning_required"
  | "room.cleaning_completed";

export type CommunicationChannel = "in_app" | "email" | "whatsapp_future" | "push_future";
export type CommunicationRecipientType = "guest" | "property_staff" | "owner" | "manager";
export type CommunicationOutboxStatus =
  | "pending"
  | "ready"
  | "sent"
  | "failed"
  | "skipped"
  | "disabled"
  | "disabled_provider";

export type CommunicationTemplateVariable = {
  key: string;
  label: string;
  description: string;
  category: "guest" | "reservation" | "payment" | "property" | "policy";
};

export type CommunicationTemplateApiRecord = {
  id: string;
  tenantId: string;
  organizationId: string;
  propertyId: string;
  title: string;
  type: string;
  eventType: CommunicationEventType;
  language: string;
  subject: string;
  body: string;
  active: boolean;
  variables: string[];
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
};

export type CommunicationAutomationApiRecord = {
  id: string;
  tenantId: string;
  organizationId: string;
  propertyId: string;
  eventType: CommunicationEventType;
  channel: CommunicationChannel;
  templateId: string | null;
  recipientType: CommunicationRecipientType;
  active: boolean;
  delayMinutes: number;
  conditions: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};

export type CommunicationOutboxApiRecord = {
  id: string;
  propertyId: string;
  reservationId: string | null;
  eventType: CommunicationEventType;
  channel: CommunicationChannel;
  recipientType: CommunicationRecipientType;
  recipientEmail: string | null;
  recipientPhone: string | null;
  templateId: string | null;
  subject: string | null;
  bodyRendered: string | null;
  status: CommunicationOutboxStatus;
  scheduledAt: string;
  sentAt: string | null;
  failedReason: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};

export type CommunicationPreview = {
  subject: string;
  body: string;
  variablesUsed: string[];
  missingVariables: string[];
  unknownVariables: string[];
  unsafeVariables: string[];
  warnings: Array<{ code: string; message: string; variables: string[] }>;
};

export type CommunicationCatalog = {
  events: CommunicationEventType[];
  variables: CommunicationTemplateVariable[];
  channels: CommunicationChannel[];
  recipientTypes: CommunicationRecipientType[];
  defaultTemplates: Array<{
    title: string;
    type: string;
    eventType: CommunicationEventType;
    language: string;
    subject: string;
    body: string;
    active: boolean;
  }>;
  futureContracts: {
    whatsapp: Record<string, unknown>;
    push: Record<string, unknown>;
  };
  agent: Record<string, unknown>;
};

export type CommunicationAutomationDrainSummary = {
  startedAt: string;
  finishedAt: string;
  lookaheadHours: number;
  batchSize: number;
  scanned: number;
  eligible: number;
  emitted: number;
  duplicates: number;
  failed: number;
  notificationsCreated: number;
  outboxCreated: number;
  emailDelivery?: {
    scanned: number;
    attempted: number;
    sent: number;
    failed: number;
    skipped: number;
    provider: string;
    realSendEnabled: boolean;
  };
};

export type CommunicationAutomationStatus = {
  propertyId: string;
  workerEnabled: boolean;
  intervalMs: number;
  batchSize: number;
  lookaheadHours: number;
  lastDrainAt: string | null;
  lastDrainResult: CommunicationAutomationDrainSummary | null;
  recentEventsCount: number;
  outboxByStatus: Record<CommunicationOutboxStatus, number>;
  channels: {
    email: { configured: boolean; realSendEnabled: boolean };
    whatsapp: { status: "future_disabled" };
    push: { status: "future_disabled" };
  };
};

export class CommunicationAutomationApiError extends Error {
  status: number;
  code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "CommunicationAutomationApiError";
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

  if (response.status === 401) {
    window.dispatchEvent(new CustomEvent("roomix:auth-required"));
  }

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    const code = payload.code || payload.error;
    throw new CommunicationAutomationApiError(
      response.status,
      code || payload.message || "COMMUNICATION_API_ERROR",
      code,
    );
  }

  return (await response.json()) as T;
};

const propertyPath = (propertyId: string, suffix = "") =>
  `/api/properties/${encodeURIComponent(propertyId)}/communications${suffix}`;

export const communicationAutomationService = {
  getCatalog(propertyId: string) {
    return requestJson<CommunicationCatalog>(propertyPath(propertyId, "/catalog"));
  },

  async listTemplates(propertyId: string) {
    const data = await requestJson<{ templates: CommunicationTemplateApiRecord[] }>(
      propertyPath(propertyId, "/templates"),
    );
    return data.templates;
  },

  async createTemplate(propertyId: string, payload: Partial<CommunicationTemplateApiRecord>) {
    const data = await requestJson<{ template: CommunicationTemplateApiRecord }>(
      propertyPath(propertyId, "/templates"),
      { method: "POST", body: JSON.stringify(payload) },
    );
    return data.template;
  },

  async updateTemplate(propertyId: string, templateId: string, payload: Partial<CommunicationTemplateApiRecord>) {
    const data = await requestJson<{ template: CommunicationTemplateApiRecord }>(
      propertyPath(propertyId, `/templates/${encodeURIComponent(templateId)}`),
      { method: "PATCH", body: JSON.stringify(payload) },
    );
    return data.template;
  },

  deleteTemplate(propertyId: string, templateId: string) {
    return requestJson<{ id: string; deleted: true }>(
      propertyPath(propertyId, `/templates/${encodeURIComponent(templateId)}`),
      { method: "DELETE" },
    );
  },

  async previewTemplate(
    propertyId: string,
    payload: {
      templateId?: string;
      reservationId?: string;
      subject?: string;
      body?: string;
    },
  ) {
    const data = await requestJson<{ preview: CommunicationPreview }>(
      propertyPath(propertyId, "/templates/preview"),
      { method: "POST", body: JSON.stringify(payload) },
    );
    return data.preview;
  },

  async listAutomations(propertyId: string) {
    const data = await requestJson<{ automations: CommunicationAutomationApiRecord[] }>(
      propertyPath(propertyId, "/automations"),
    );
    return data.automations;
  },

  async createAutomation(propertyId: string, payload: Partial<CommunicationAutomationApiRecord>) {
    const data = await requestJson<{ automation: CommunicationAutomationApiRecord }>(
      propertyPath(propertyId, "/automations"),
      { method: "POST", body: JSON.stringify(payload) },
    );
    return data.automation;
  },

  async updateAutomation(propertyId: string, ruleId: string, payload: Partial<CommunicationAutomationApiRecord>) {
    const data = await requestJson<{ automation: CommunicationAutomationApiRecord }>(
      propertyPath(propertyId, `/automations/${encodeURIComponent(ruleId)}`),
      { method: "PATCH", body: JSON.stringify(payload) },
    );
    return data.automation;
  },

  async getAutomationStatus(propertyId: string) {
    const data = await requestJson<{ status: CommunicationAutomationStatus }>(
      propertyPath(propertyId, "/automation-status"),
    );
    return data.status;
  },

  async drainAutomations(payload: { batchSize?: number; lookaheadHours?: number } = {}) {
    const data = await requestJson<{ summary: CommunicationAutomationDrainSummary }>(
      "/api/platform/communication-automations/drain",
      { method: "POST", body: JSON.stringify(payload) },
    );
    return data.summary;
  },

  async listOutbox(propertyId: string) {
    const data = await requestJson<{ outbox: CommunicationOutboxApiRecord[] }>(
      propertyPath(propertyId, "/outbox"),
    );
    return data.outbox;
  },
};
