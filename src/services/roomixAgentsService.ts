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

export interface RoomixAgentSelectedEntity {
  type: string;
  id?: string;
  label?: string;
}

export interface RoomixAgentChatContext {
  route: string;
  view?: string;
  userRole: string;
  accountId?: string;
  propertyId?: string;
  propertyName?: string;
  selectedEntity?: RoomixAgentSelectedEntity;
  language?: string;
  readOnly?: boolean;
}

export interface RoomixAgentChatBlock {
  id?: string;
  type?: string;
  kind?: string;
  title?: string;
  text?: string;
  content?: string;
  items?: Array<string | Record<string, unknown>>;
  severity?: "info" | "success" | "warning" | "danger" | string;
}

export interface RoomixAgentLlmProviderStatus {
  provider: "mock" | "openai" | "anthropic" | "gemini" | "minimax" | string;
  requestedProvider: "mock" | "openai" | "anthropic" | "gemini" | "minimax" | string;
  model?: string;
  status: "configured" | "fallback" | "missing_key" | string;
  reason?: string;
}

export interface RoomixAgentActionSuggestion {
  id: string;
  label: string;
  type: "prompt" | "analysis" | "proposal" | string;
  message: string;
  requiresApproval: boolean;
}

export interface RoomixAgentActionProposal {
  id: string;
  title: string;
  description: string;
  riskLevel: "low" | "medium" | "high" | string;
  requiresApproval: true;
  actionType: string;
  preview: Record<string, unknown>;
  status: "proposed" | string;
}

export interface RoomixAgentChatResponse {
  conversationId?: string;
  messageId?: string;
  runId?: string;
  status?: string;
  summary?: string;
  answer?: string;
  message?: string;
  createdAt?: string;
  blocks?:
    | RoomixAgentChatBlock[]
    | Record<string, string | string[] | RoomixAgentChatBlock>;
  suggestedPrompts?: string[];
  actionSuggestions?: RoomixAgentActionSuggestion[];
  actionProposals?: RoomixAgentActionProposal[];
  provider?: string;
  llmProvider?: RoomixAgentLlmProviderStatus;
}

export interface RoomixAgentChatPayload {
  message: string;
  context: RoomixAgentChatContext;
}

export interface AgentCenterCountItem {
  key: string;
  count: number;
}

export interface AgentUsersPermissionsHealth {
  status: "configured" | "partially_configured" | "missing" | "unavailable";
  summary: string;
  usersCount: number;
  activeUsersCount: number;
  roles: Array<{
    role: string;
    usersCount: number;
    activeUsersCount: number;
    broadAccess: boolean;
    permissionsCount: number;
  }>;
  accessEntries: Array<{
    userId: string;
    displayName: string;
    emailMasked?: string;
    securityRole: string;
    accessRole: string;
    status: string;
    accessStatus: string;
    permissionCount: number;
    flags: string[];
  }>;
  risks: string[];
  recommendations: string[];
  evidence: string[];
  missingData: string[];
}

export interface AgentBookingEngineReadinessHealth {
  status: "ready" | "partially_ready" | "not_ready" | "unavailable";
  score: number;
  summary: string;
  publicStatus: {
    enabled: boolean;
    published: boolean;
    publicationStatus?: string;
    publicUrl: string | null;
    slug: string | null;
  };
  requirements: Array<{
    key: string;
    label: string;
    status: "complete" | "partial" | "missing" | "unavailable";
    evidence: string[];
    risk: string;
    recommendation: string;
  }>;
  blockingIssues: string[];
  warnings: string[];
  goodSignals: string[];
  missingData: string[];
  recommendations: string[];
  evidence: string[];
}

export interface AgentPaymentsFinancialHealth {
  status: "healthy" | "partial" | "at_risk" | "missing" | "unavailable";
  summary: string;
  checkoutReadiness: {
    status: "ready" | "partially_ready" | "not_ready" | "unavailable";
    score: number;
    canAcceptDirectBookingPayment: boolean;
    blockingIssues: string[];
    warnings: string[];
    goodSignals: string[];
  };
  paymentMethods: Array<{
    type: "pix" | "card" | "bank_transfer" | "cash" | "invoice" | "boleto" | "other";
    status: "configured" | "partial" | "missing" | "unavailable";
    enabled: boolean;
    safeLabel: string;
    evidence: string[];
    risk: string;
    recommendation: string;
  }>;
  gatewayConnections: Array<{
    provider: string;
    status: "connected" | "partial" | "missing" | "error" | "unavailable";
    mode: "sandbox" | "production" | "unknown";
    safeAccountLabel: string;
    lastKnownHealth: string;
    evidence: string[];
    risk: string;
    recommendation: string;
  }>;
  reservationPaymentSignals: {
    recentPaidReservations: number;
    recentPendingPayments: number;
    recentFailedPayments: number;
    futureReservationsWithPaymentInfo: number;
    paymentRecordsByStatus: Record<string, number>;
    missingData: string[];
  };
  financialConfiguration: {
    hasPaymentPolicy: boolean;
    hasCancellationPolicy: boolean;
    hasDepositRule: boolean;
    hasTaxesOrFeesConfig: boolean;
    hasInvoiceOrReceiptConfig: boolean;
  };
  securitySignals: string[];
  blockingIssues: string[];
  warnings: string[];
  goodSignals: string[];
  recommendations: string[];
  evidence: string[];
  missingData: string[];
}

export interface AgentAvailabilityCoverageHealth {
  status: "healthy" | "partial" | "at_risk" | "missing" | "unavailable";
  summary: string;
  coverage: {
    next30Days: number;
    next60Days: number;
    next90Days: number;
  };
  inventory: {
    roomsCount: number;
    roomTypesCount: number;
    activeRoomsCount: number;
    activeRoomTypesCount: number;
  };
  availabilitySignals: string[];
  missingDates: Array<{
    date: string;
    reason: string;
    affectedRoomTypes?: string[];
    affectedRoomsCount?: number;
  }>;
  blockedDates: Array<{
    date: string;
    reason: string;
    affectedRoomTypes?: string[];
    affectedRoomsCount?: number;
  }>;
  soldOutDates: Array<{
    date: string;
    reason: string;
    affectedRoomTypes?: string[];
    affectedRoomsCount?: number;
  }>;
  overbookingRisks: Array<{
    date: string;
    roomId?: string;
    roomTypeId?: string;
    reservationCount?: number;
    reason: string;
  }>;
  reservationConflicts: Array<{
    date: string;
    roomId?: string;
    roomTypeId?: string;
    reservationCount?: number;
    reason: string;
  }>;
  rateGapsImpact: Array<{
    date: string;
    reason: string;
    affectedRoomTypes?: string[];
  }>;
  bookingEngineImpact: string[];
  goodSignals: string[];
  warnings: string[];
  blockingIssues: string[];
  recommendations: string[];
  evidence: string[];
  missingData: string[];
}

export interface AgentRoomInventoryHealth {
  status: "healthy" | "partial" | "at_risk" | "missing" | "unavailable";
  summary: string;
  inventory: {
    roomsCount: number;
    activeRoomsCount: number;
    inactiveRoomsCount: number;
    roomTypesCount: number;
    activeRoomTypesCount: number;
    roomTypesWithoutRooms: string[];
    roomsWithoutRoomType: string[];
  };
  housekeeping: {
    available: boolean;
    cleanCount: number;
    dirtyCount: number;
    maintenanceCount: number;
    outOfServiceCount: number;
    unknownStatusCount: number;
    openTasksCount: number;
    urgentTasksCount: number;
    overdueTasksCount: number;
    pendingTasksCount: number;
  };
  operationalBlocks: string[];
  reservationAssignmentRisks: string[];
  availabilityImpact: string[];
  bookingEngineImpact: string[];
  goodSignals: string[];
  warnings: string[];
  blockingIssues: string[];
  recommendations: string[];
  evidence: string[];
  missingData: string[];
}

export interface AgentCenterPropertyHealth {
  propertyId: string;
  propertyName: string;
  accountId?: string;
  accountName?: string;
  status?: string;
  score: number;
  level: "critical" | "attention" | "healthy" | "excellent";
  futureReservations: number;
  pendingItems: string[];
  riskSignals: string[];
  goodSignals: string[];
  recommendations: string[];
  usersPermissions?: AgentUsersPermissionsHealth;
  roomInventory?: AgentRoomInventoryHealth;
  availability?: AgentAvailabilityCoverageHealth;
  bookingEngine?: AgentBookingEngineReadinessHealth;
  paymentsFinancial?: AgentPaymentsFinancialHealth;
  lastDiagnosisAt?: string;
  nextBestStep: string;
}

export interface AgentCenterRunToolCall {
  id: string;
  toolName: string;
  status: string;
  errorCode?: string;
  summary?: Record<string, unknown>;
  startedAt?: string;
  completedAt?: string;
}

export interface AgentCenterRun {
  runId: string;
  conversationId: string;
  agent: string;
  userId?: string;
  userName?: string;
  propertyId?: string;
  propertyName?: string;
  accountId?: string;
  accountName?: string;
  status: string;
  readOnly: boolean;
  provider?: string;
  errorCode?: string;
  summary?: string;
  toolsCalled: string[];
  toolCalls: AgentCenterRunToolCall[];
  startedAt?: string;
  completedAt?: string;
  durationMs?: number;
}

export interface AgentCenterRecommendation {
  id: string;
  propertyId?: string;
  propertyName?: string;
  accountName?: string;
  type?: string;
  priority: "low" | "medium" | "high" | "critical";
  status?: "open" | "in_review" | "copied" | "resolved" | "dismissed" | string;
  title?: string;
  summary?: string;
  reason: string;
  recommendedAction: string;
  messageSuggestion?: string;
  trainingTopics: string[];
  automationOpportunities: string[];
  detectedRisks: string[];
  evidence?: Record<string, unknown>;
  sourceAgent?: string;
  sourceTool?: string;
  sourceRunId?: string;
  createdAt?: string;
  updatedAt?: string;
  source: "recommendation_store" | "follow_up_tool" | "health_signal";
}

export interface AgentCenterSummary {
  generatedAt: string;
  operationalHealth: {
    totalProperties: number;
    healthy: number;
    excellent: number;
    attention: number;
    critical: number;
    averageScore: number;
  };
  security: {
    overallRisk: "low" | "medium" | "high" | "critical";
    findingsBySeverity: Record<string, number>;
    positiveControls: number;
    testsRecommended: number;
    inconclusiveAreas: number;
  };
  securityGate: {
    status: "PASS" | "FAIL" | "missing";
    generatedAt?: string;
    reportPath: string;
    filesScanned: number;
    findings: {
      critical: number;
      high: number;
      medium: number;
      low: number;
      info: number;
    };
    activeFindings: number;
    allowlisted: number;
  };
  llmProvider?: RoomixAgentLlmProviderStatus;
  agentUsage: {
    totalRuns: number;
    errorRuns: number;
    lastRun?: AgentCenterRun;
    toolsMostCalled: AgentCenterCountItem[];
    agentsMostUsed: AgentCenterCountItem[];
  };
  recommendations: {
    total: number;
    pending: number;
    followUpProperties: number;
    automationOpportunities: number;
    lowUsageAccounts: number;
  };
}

export interface AgentModuleCoverageItem {
  module: string;
  label: string;
  exists: boolean;
  agentAware: boolean;
  readOnlyTool: boolean;
  tools: string[];
  realData: boolean;
  coverage: "none" | "basic" | "partial" | "good" | "complete";
  tenantGuard: boolean;
  sanitized: boolean;
  tested: boolean;
  limitations: string[];
  nextToolNeeded: string;
  sourceEvidence: string[];
}

export interface AgentModuleCoverageReport {
  generatedAt: string;
  reportPath: string;
  summary: {
    totalModules: number;
    complete: number;
    good: number;
    partial: number;
    basic: number;
    none: number;
    withoutTool: number;
    withoutSmoke: number;
    incompleteAccessRisk: number;
  };
  modules: AgentModuleCoverageItem[];
}

export interface AgentCenterSecurityFinding {
  id: string;
  severity: "critical" | "high" | "medium" | "low" | "info";
  title: string;
  area: string;
  file?: string;
  endpoint?: string;
  evidence: string;
  impact: string;
  recommendation: string;
  testCoverage: "missing" | "partial" | "covered";
}

export interface AgentCenterSecurityAudit {
  report: {
    overallRisk: "low" | "medium" | "high" | "critical";
    summary: string;
    surfaceAreas: Array<{
      area: string;
      description: string;
      files: string[];
      endpoints?: string[];
      sensitiveIds: string[];
      status: "confirmed_control" | "risk_found" | "inconclusive";
    }>;
    findings: AgentCenterSecurityFinding[];
    positiveControls: string[];
    testsRecommended: string[];
    testsAdded: string[];
  };
  latestAuditAt?: string;
  recentAuditLogs: Array<{
    id: string;
    agent?: string;
    action: string;
    severity: string;
    propertyId?: string;
    propertyName?: string;
    userId?: string;
    userName?: string;
    metadata?: Record<string, unknown>;
    createdAt?: string;
  }>;
}

export type AgentRecommendationStatus = "open" | "in_review" | "copied" | "resolved" | "dismissed";

const buildQuery = (params: Record<string, string | number | undefined>) => {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") query.set(key, String(value));
  }
  const suffix = query.toString();
  return suffix ? `?${suffix}` : "";
};

export const roomixAgentsService = {
  chatAgent: async (payload: RoomixAgentChatPayload): Promise<RoomixAgentChatResponse> =>
    jsonRequest("/agent/chat", {
      method: "POST",
      body: JSON.stringify({
        ...payload,
        context: {
          ...payload.context,
          readOnly: true,
        },
      }),
    }),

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

  getAgentCenterSummary: async (): Promise<{ summary: AgentCenterSummary }> =>
    jsonRequest("/agents/center/summary"),

  getAgentCenterPropertiesHealth: async (): Promise<{ properties: AgentCenterPropertyHealth[] }> =>
    jsonRequest("/agents/center/properties-health"),

  getAgentCenterRuns: async (params: { propertyId?: string; agent?: string; limit?: number } = {}): Promise<{ runs: AgentCenterRun[] }> => {
    const query = new URLSearchParams();
    if (params.propertyId) query.set("propertyId", params.propertyId);
    if (params.agent) query.set("agent", params.agent);
    if (params.limit) query.set("limit", String(params.limit));
    const suffix = query.toString() ? `?${query.toString()}` : "";
    return jsonRequest(`/agents/center/runs${suffix}`);
  },

  getAgentCenterAudits: async (): Promise<AgentCenterSecurityAudit> =>
    jsonRequest("/agents/center/audits"),

  getAgentCenterModuleCoverage: async (): Promise<{ coverage: AgentModuleCoverageReport }> =>
    jsonRequest("/agents/center/module-coverage"),

  getAgentCenterRecommendations: async (params: {
    propertyId?: string;
    type?: string;
    priority?: string;
    status?: string;
    sourceAgent?: string;
    search?: string;
    limit?: number;
  } = {}): Promise<{ recommendations: AgentCenterRecommendation[] }> =>
    jsonRequest(`/agents/center/recommendations${buildQuery(params)}`),

  getAgentRecommendations: async (params: {
    propertyId?: string;
    type?: string;
    priority?: string;
    status?: string;
    sourceAgent?: string;
    search?: string;
    limit?: number;
  } = {}): Promise<{ recommendations: AgentCenterRecommendation[] }> =>
    jsonRequest(`/agents/recommendations${buildQuery(params)}`),

  getAgentRecommendation: async (id: string): Promise<{ recommendation: AgentCenterRecommendation }> =>
    jsonRequest(`/agents/recommendations/${encodeURIComponent(id)}`),

  updateAgentRecommendationStatus: async (
    id: string,
    status: AgentRecommendationStatus,
  ): Promise<{ recommendation: AgentCenterRecommendation }> =>
    jsonRequest(`/agents/recommendations/${encodeURIComponent(id)}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    }),

  dismissAgentRecommendation: async (id: string): Promise<{ recommendation: AgentCenterRecommendation }> =>
    jsonRequest(`/agents/recommendations/${encodeURIComponent(id)}/dismiss`, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  resolveAgentRecommendation: async (id: string): Promise<{ recommendation: AgentCenterRecommendation }> =>
    jsonRequest(`/agents/recommendations/${encodeURIComponent(id)}/resolve`, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  runAgentCenterSecurityAudit: async (): Promise<RoomixAgentChatResponse> =>
    jsonRequest("/agents/center/security-audit/run", {
      method: "POST",
      body: JSON.stringify({ readOnly: true }),
    }),

  analyzeAgentCenterProperty: async (propertyId: string): Promise<RoomixAgentChatResponse> =>
    jsonRequest(`/agents/center/properties/${encodeURIComponent(propertyId)}/analyze`, {
      method: "POST",
      body: JSON.stringify({ readOnly: true }),
    }),
};
