const BASE = "/api";

export class RoomixAgentsApiError extends Error {
  status: number;
  code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "RoomixAgentsApiError";
    this.status = status;
    this.code = code;
  }
}

const notifyUnauthenticated = () => {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent("roomix:auth-required", {
      detail: { source: "roomix-agents" },
    }),
  );
};

const readErrorPayload = async (response: Response) => {
  const contentType = response.headers.get("content-type") || "";
  if (contentType.toLowerCase().includes("application/json")) {
    return response.json().catch(() => ({}));
  }
  const text = await response.text().catch(() => "");
  return { error: text ? `HTTP_${response.status}` : response.statusText };
};

const jsonRequest = async <T = any>(path: string, init: RequestInit = {}): Promise<T> => {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    credentials: "include",
    headers: {
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(init.headers || {}),
    },
  });
  if (!res.ok) {
    const payload = (await readErrorPayload(res)) as {
      error?: string;
      code?: string;
      message?: string;
    };
    const code = payload.code || payload.error || `HTTP_${res.status}`;
    if (res.status === 401) notifyUnauthenticated();
    throw new RoomixAgentsApiError(
      res.status,
      code || payload.message || `Request failed: ${res.status}`,
      code,
    );
  }
  return res.json();
};

export interface RoomixAgent {
  code: string;
  name: string;
  description: string;
  category: string;
  riskLevel: "LOW" | "MEDIUM" | "HIGH";
  enabled: boolean;
}

export interface AgentRunWarning {
  code: string;
  message: string;
  source: string;
  severity: string;
}

export interface AgentRunRecommendation {
  action: string;
  reason: string;
  priority: string;
}

export interface AgentRun {
  agentRunId: string;
  agentCode: string;
  status: string;
  summary?: string;
  score?: number;
  riskLevel?: string;
  blockers?: AgentRunWarning[];
  warnings?: AgentRunWarning[];
  recommendations?: AgentRunRecommendation[];
  tasksCreated?: any[];
  actionsAwaitingApproval?: any[];
  nextBestAction?: string;
  startedAt?: string;
  completedAt?: string;
}

export interface AgentTask {
  id: string;
  title: string;
  status: string;
  priority: string;
  agentCode?: string;
  recommendation?: string;
  nextBestAction?: string;
  createdAt?: string;
}

export interface IntakeTrigger {
  id: string;
  agentCode: string;
  status: string;
  result: string | null;
  createdAt: string;
}

export interface ConnectionIntakeSummary {
  id: string;
  status: string;
  requesterName?: string;
  desiredChannels?: string[];
  nextBestAction?: string;
  createdAt?: string;
  updatedAt?: string;
}

export const roomixAgentsService = {
  listAgents: async (propertyId: string): Promise<{ agents: RoomixAgent[] }> =>
    jsonRequest(`/properties/${propertyId}/roomix-agents`),

  runAgent: async (propertyId: string, agentCode: string): Promise<AgentRun> =>
    jsonRequest(`/properties/${propertyId}/roomix-agents/${encodeURIComponent(agentCode)}/run`, {
      method: "POST",
      body: JSON.stringify({ dryRun: false, metadata: { requestedFrom: "roomix-saas-agent-card" } }),
    }),

  listRuns: async (propertyId: string, agentCode?: string): Promise<{ runs: AgentRun[] }> => {
    const q = agentCode ? `?agentCode=${encodeURIComponent(agentCode)}` : "";
    return jsonRequest(`/properties/${propertyId}/roomix-agents/runs${q}`);
  },

  getRunDetail: async (propertyId: string, runId: string): Promise<AgentRun> =>
    jsonRequest(`/properties/${propertyId}/roomix-agents/runs/${encodeURIComponent(runId)}`),

  listTasks: async (propertyId: string, status?: string): Promise<{ tasks: AgentTask[] }> => {
    const q = status ? `?status=${encodeURIComponent(status)}` : "";
    return jsonRequest(`/properties/${propertyId}/roomix-agents/tasks${q}`);
  },

  listConnectionIntakes: async (propertyId: string): Promise<{ intakes: ConnectionIntakeSummary[] }> =>
    jsonRequest(`/properties/${propertyId}/roomix-agents/connection-intakes`),

  getConnectionIntake: async (propertyId: string, intakeId: string) =>
    jsonRequest(`/properties/${propertyId}/roomix-agents/connection-intakes/${encodeURIComponent(intakeId)}`),

  createConnectionIntake: async (propertyId: string, payload: any) =>
    jsonRequest(`/properties/${propertyId}/roomix-agents/connection-intakes`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  getIntakeTriggers: async (propertyId: string, intakeId: string): Promise<{ triggers: IntakeTrigger[] }> =>
    jsonRequest(`/properties/${propertyId}/roomix-agents/connection-intakes/${encodeURIComponent(intakeId)}/triggers`),

  runIntakeTriggers: async (propertyId: string, intakeId: string) =>
    jsonRequest(`/properties/${propertyId}/roomix-agents/connection-intakes/${encodeURIComponent(intakeId)}/run-triggers`, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  runTriggerJob: async (propertyId: string, jobId: string) =>
    jsonRequest(`/properties/${propertyId}/roomix-agents/trigger-jobs/${encodeURIComponent(jobId)}/run`, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  retryTriggerJob: async (propertyId: string, jobId: string) =>
    jsonRequest(`/properties/${propertyId}/roomix-agents/trigger-jobs/${encodeURIComponent(jobId)}/retry`, {
      method: "POST",
      body: JSON.stringify({}),
    }),
};
