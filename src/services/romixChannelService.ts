/**
 * Romix Channel Service
 *
 * Provides operational status and diagnostic methods for the native Romix distribution engine.
 * Optimized for SaaS final client visibility.
 */

export interface ChannelEntitlement {
  channelId: string;
  channelName: string;
  includedInPlan: boolean;
  contracted: boolean;
  status:
    | 'not_contracted'
    | 'requested'
    | 'setup_required'
    | 'in_configuration'
    | 'active'
    | 'attention'
    | 'blocked';
  billingMode:
    | 'included'
    | 'paid_addon'
    | 'trial'
    | 'internal';
  requestedAt?: string;
  activatedAt?: string;
  canRequestSetup: boolean;
  canRunDiagnostics: boolean;
  visibleToClient: boolean;
  visibleToInternal: boolean;
}

export interface RomixChannelSummary {
  propertyName: string;
  channelManagerStatus: 'not_connected' | 'configuring' | 'active' | 'alerts' | 'blocked';
  readinessScore: number;
  readinessStatus: 'good' | 'warning' | 'critical';
  mappedUnitsCount: number;
  totalUnitsCount: number;
  activeChannels: number;
  channelsInSetup: number;
  blockedChannels: number;
  lastSyncAt: string;
  lastHealthCheckAt: string;
  activeAlertsCount: number;
  criticalAlerts: number;
  nextRecommendedAction: string;
  mode: 'mock' | 'api' | 'dry-run' | 'real-pilot' | 'active';
  canRunPreflight: boolean;
  canTestConnection: boolean;
  canOpenAdvancedPanel: boolean;
  canRequestSetup: boolean;
  entitlements: ChannelEntitlement[];
}

export interface ChannelMappingItem {
  unitName: string;
  unitType: string;
  occupancy: number;
  mappedChannels: string[];
  missingChannels: string[];
  mappingStatus: 'ok' | 'incomplete' | 'error';
  roomMappingStatus: 'ok' | 'pending' | 'error';
  rateMappingStatus: 'ok' | 'pending' | 'error';
  lastValidationAt: string;
  blockerReason?: string;
}

export interface ChannelStatus {
  channelName: string;
  status: 'not_configured' | 'prepared' | 'configuring' | 'active' | 'attention' | 'blocked' | 'simulator' | 'dry_run' | 'real_pilot';
  mode: 'mock' | 'api' | 'dry-run' | 'real-pilot' | 'active';
  readinessScore: number;
  lastSyncAt: string;
  lastHealthCheckAt: string;
  credentialStatus: 'ok' | 'pending' | 'expired' | 'missing';
  mappingStatus: 'ok' | 'partial' | 'missing';
  alertCount: number;
  nextAction: string;
  availableActions: string[];
}

export interface RomixAlert {
  id: string;
  severity: 'critical' | 'warning' | 'info';
  channel: string;
  message: string;
  nextAction: string;
  createdAt: string;
}

export type RoomixChannelCode = "BOOKING" | "AIRBNB" | "EXPEDIA" | "HOSTELWORLD";

export interface ConnectionIntakeListingPayload {
  channelCode: RoomixChannelCode;
  linkOrId?: string;
  listingId?: string;
  externalListingId?: string;
  listingUrl?: string;
  listingName?: string;
  username?: string;
  password?: string;
  notes?: string;
  roomTypeId?: string;
  roomTypeName?: string;
  roomId?: string;
  roomName?: string;
  roomixUnitId?: string;
  roomixUnitName?: string;
}

export interface ConnectionIntakePayload {
  requesterName: string;
  requesterWhatsapp: string;
  requesterEmail: string;
  desiredChannels: RoomixChannelCode[];
  listingMappings?: ConnectionIntakeListingPayload[];
  observations?: string;
}

export interface ConnectionIntake {
  id: string;
  status: string;
  requesterName?: string;
  requesterWhatsapp?: string;
  requesterEmail?: string;
  desiredChannels?: RoomixChannelCode[];
  observations?: string;
  credentialMetadata?: Array<{
    id?: string;
    channelCode?: RoomixChannelCode;
    username?: string;
    receivedAt?: string;
    status?: string;
  }>;
  listings?: Array<Record<string, any>>;
  extractedListingIds?: Array<Record<string, any>>;
  mappingSuggestions?: Array<Record<string, any>>;
  messages?: Array<Record<string, any>>;
  challenges?: Array<Record<string, any>>;
  nextBestAction?: string;
  mode?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface AgentBrainStatus {
  mode?: string;
  provider?: string;
  warning?: string;
  hybrid?: boolean;
}

type ChannelManagerContext = {
  tenantId?: string;
  workspaceId?: string;
};

const BASE_API_URL = "/api";

const propertyApiPath = (propertyId: string, suffix = "") =>
  `/properties/${encodeURIComponent(propertyId)}${suffix}`;

const fullPropertyApiUrl = (propertyId: string, suffix = "") =>
  `${BASE_API_URL}${propertyApiPath(propertyId, suffix)}`;

const buildChannelHeaders = (context?: ChannelManagerContext) => {
  const headers: Record<string, string> = {};
  return headers;
};

const requestJson = async <T>(
  path: string,
  context?: ChannelManagerContext,
  init: RequestInit = {},
): Promise<T> => {
  const response = await fetch(`${BASE_API_URL}${path}`, {
    ...init,
    credentials: init.credentials ?? "include",
    headers: {
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...buildChannelHeaders(context),
      ...(init.headers || {}),
    },
  });
  if (!response.ok) throw new Error("Channel Manager request failed");
  return response.json();
};

const normalizeManagerStatus = (status?: string, alerts?: unknown[]) => {
  if (status === 'active') return 'active';
  if (status === 'blocked') return 'blocked';
  if (status === 'not_connected') return 'not_connected';
  if (status === 'configuring') return 'configuring';
  return Array.isArray(alerts) && alerts.length > 0 ? 'alerts' : 'not_connected';
};

export const romixChannelService = {
  getChannelManagerSummary: async (
    propertyId: string,
    context?: ChannelManagerContext,
  ): Promise<RomixChannelSummary> => {
    const response = await fetch(fullPropertyApiUrl(propertyId, "/channel-summary"), {
      credentials: "include",
      headers: buildChannelHeaders(context),
    });
    if (!response.ok) throw new Error("Failed to fetch channel summary");

    const backendData = await response.json();
    const alerts = Array.isArray(backendData.alerts) ? backendData.alerts : [];

    return {
      propertyName: backendData.propertyName || backendData.name || propertyId,
      channelManagerStatus: normalizeManagerStatus(backendData.status, alerts),
      readinessScore: backendData.readinessScore || 0,
      readinessStatus: backendData.readinessScore >= 80 ? 'good' : backendData.readinessScore >= 50 ? 'warning' : 'critical',
      mappedUnitsCount: backendData.mappedUnitsCount || 0,
      totalUnitsCount: backendData.totalUnitsCount || 0,
      activeChannels: backendData.activeChannels || 0,
      channelsInSetup: backendData.channelsInSetup || 0,
      blockedChannels: backendData.blockedChannels || 0,
      lastSyncAt: backendData.lastSyncAt || "",
      lastHealthCheckAt: backendData.lastHealthCheckAt || "",
      activeAlertsCount: alerts.length,
      criticalAlerts: alerts.filter((a: any) => a.severity === 'critical').length,
      nextRecommendedAction: backendData.nextAction || "",
      mode: backendData.mode || 'mock',
      canRunPreflight: Boolean(backendData.canRunPreflight ?? true),
      canTestConnection: Boolean(backendData.canTestConnection ?? false),
      canOpenAdvancedPanel: Boolean(backendData.canOpenAdvancedPanel ?? false),
      canRequestSetup: Boolean(backendData.canRequestSetup ?? true),
      entitlements: Array.isArray(backendData.entitlements) ? backendData.entitlements : [],
    };
  },

  getMappingSummary: async (
    propertyId: string,
    context?: ChannelManagerContext,
  ): Promise<ChannelMappingItem[]> => {
    const response = await fetch(fullPropertyApiUrl(propertyId, "/channel-summary"), {
      credentials: "include",
      headers: buildChannelHeaders(context),
    });
    if (!response.ok) return [];
    const data = await response.json();
    return Array.isArray(data.mapping) ? data.mapping : [];
  },

  getChannelStatus: async (
    propertyId: string,
    context?: ChannelManagerContext,
  ): Promise<ChannelStatus[]> => {
    const response = await fetch(fullPropertyApiUrl(propertyId, "/channel-summary"), {
      credentials: "include",
      headers: buildChannelHeaders(context),
    });
    if (!response.ok) return [];
    const data = await response.json();
    return Array.isArray(data.channels) ? data.channels : [];
  },

  getAlerts: async (
    propertyId: string,
    context?: ChannelManagerContext,
  ): Promise<RomixAlert[]> => {
    const response = await fetch(fullPropertyApiUrl(propertyId, "/channel-summary"), {
      credentials: "include",
      headers: buildChannelHeaders(context),
    });
    if (!response.ok) return [];
    const data = await response.json();
    return Array.isArray(data.alerts) ? data.alerts : [];
  },

  runPreflight: async (propertyId: string, context?: ChannelManagerContext): Promise<boolean> => {
    const response = await fetch(fullPropertyApiUrl(propertyId, "/channel-summary"), {
      credentials: "include",
      headers: buildChannelHeaders(context),
    });
    return response.ok;
  },

  runHealthCheck: async (propertyId: string, context?: ChannelManagerContext): Promise<boolean> => {
    const response = await fetch(fullPropertyApiUrl(propertyId, "/health-check"), {
      method: "POST",
      credentials: "include",
      headers: buildChannelHeaders(context),
    });
    return response.ok;
  },

  requestChannel: async (
    propertyId: string,
    channelId: string,
    notes: string,
    context?: ChannelManagerContext,
  ): Promise<boolean> => {
    const response = await fetch(fullPropertyApiUrl(propertyId, `/channels/${channelId}/request`), {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json", ...buildChannelHeaders(context) },
      body: JSON.stringify({ notes }),
    });
    return response.ok;
  },

  getAdvancedSessionUrl: async (propertyId: string, context?: ChannelManagerContext): Promise<string> => {
    const response = await fetch(fullPropertyApiUrl(propertyId, "/channel-manager/session"), {
      method: "POST",
      credentials: "include",
      headers: buildChannelHeaders(context),
    });
    const data = await response.json();
    return data.url;
  },

  getPricingRules: async (propertyId: string, context?: ChannelManagerContext) => {
    const response = await fetch(fullPropertyApiUrl(propertyId, "/pricing-rules"), {
      credentials: "include",
      headers: buildChannelHeaders(context),
    });
    if (!response.ok) return [];
    const data = await response.json();
    return Array.isArray(data) ? data : [];
  },

  updatePricingRule: async (
    propertyId: string,
    channelId: string,
    markup: number,
    context?: ChannelManagerContext,
  ) => {
    const response = await fetch(fullPropertyApiUrl(propertyId, "/pricing-rules"), {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json", ...buildChannelHeaders(context) },
      body: JSON.stringify({ channelId, markup }),
    });
    return response.ok;
  },

  listConnectionIntakes: async (
    propertyId: string,
    context?: ChannelManagerContext,
  ): Promise<ConnectionIntake[]> => {
    const data = await requestJson<{ intakes: ConnectionIntake[] }>(
      propertyApiPath(propertyId, "/channel-manager/intakes"),
      context,
    );
    return Array.isArray(data.intakes) ? data.intakes : [];
  },

  createConnectionIntake: async (
    propertyId: string,
    payload: ConnectionIntakePayload,
    context?: ChannelManagerContext,
  ): Promise<ConnectionIntake> =>
    requestJson(propertyApiPath(propertyId, "/channel-manager/intakes"), context, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  submitConnectionIntake: async (
    propertyId: string,
    intakeId: string,
    context?: ChannelManagerContext,
  ): Promise<ConnectionIntake> =>
    requestJson(propertyApiPath(propertyId, `/channel-manager/intakes/${intakeId}/submit`), context, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  getConnectionIntake: async (
    propertyId: string,
    intakeId: string,
    context?: ChannelManagerContext,
  ): Promise<ConnectionIntake> =>
    requestJson(propertyApiPath(propertyId, `/channel-manager/intakes/${intakeId}`), context),

  saveIntakeCredential: async (
    propertyId: string,
    intakeId: string,
    payload: { channelCode: RoomixChannelCode; username?: string; password?: string; notes?: string },
    context?: ChannelManagerContext,
  ) =>
    requestJson(propertyApiPath(propertyId, `/channel-manager/intakes/${intakeId}/credentials`), context, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  addIntakeListing: async (
    propertyId: string,
    intakeId: string,
    payload: ConnectionIntakeListingPayload,
    context?: ChannelManagerContext,
  ): Promise<ConnectionIntake> =>
    requestJson(propertyApiPath(propertyId, `/channel-manager/intakes/${intakeId}/listings`), context, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  extractListingIds: async (
    propertyId: string,
    intakeId: string,
    context?: ChannelManagerContext,
  ): Promise<ConnectionIntake> =>
    requestJson(propertyApiPath(propertyId, `/channel-manager/intakes/${intakeId}/listings/extract`), context, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  generateMappingSuggestions: async (
    propertyId: string,
    intakeId: string,
    context?: ChannelManagerContext,
  ): Promise<ConnectionIntake> =>
    requestJson(propertyApiPath(propertyId, `/channel-manager/intakes/${intakeId}/mapping-suggestions/generate`), context, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  approveMappingSuggestion: async (
    propertyId: string,
    intakeId: string,
    suggestionId: string,
    context?: ChannelManagerContext,
  ): Promise<ConnectionIntake> =>
    requestJson(
      propertyApiPath(propertyId, `/channel-manager/intakes/${intakeId}/mapping-suggestions/${suggestionId}/approve`),
      context,
      { method: "POST", body: JSON.stringify({}) },
    ),

  rejectMappingSuggestion: async (
    propertyId: string,
    intakeId: string,
    suggestionId: string,
    context?: ChannelManagerContext,
  ): Promise<ConnectionIntake> =>
    requestJson(
      propertyApiPath(propertyId, `/channel-manager/intakes/${intakeId}/mapping-suggestions/${suggestionId}/reject`),
      context,
      { method: "POST", body: JSON.stringify({}) },
    ),

  getIntakeMessages: async (
    propertyId: string,
    intakeId: string,
    context?: ChannelManagerContext,
  ): Promise<Array<Record<string, any>>> => {
    const data = await requestJson<{ messages: Array<Record<string, any>> }>(
      propertyApiPath(propertyId, `/channel-manager/intakes/${intakeId}/messages`),
      context,
    );
    return Array.isArray(data.messages) ? data.messages : [];
  },

  sendOrMarkMessage: async (
    propertyId: string,
    intakeId: string,
    messageId: string,
    context?: ChannelManagerContext,
  ): Promise<ConnectionIntake> =>
    requestJson(propertyApiPath(propertyId, `/channel-manager/intakes/${intakeId}/messages/${messageId}/mark-sent`), context, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  submitOtpCode: async (
    propertyId: string,
    intakeId: string,
    challengeId: string,
    code: string,
    context?: ChannelManagerContext,
  ): Promise<ConnectionIntake> =>
    requestJson(
      propertyApiPath(propertyId, `/channel-manager/intakes/${intakeId}/challenges/${challengeId}/submit-code`),
      context,
      { method: "POST", body: JSON.stringify({ code }) },
    ),

  getAgentRuns: async (propertyId: string, context?: ChannelManagerContext) => {
    const data = await requestJson<{ runs: Array<Record<string, any>> }>(
      propertyApiPath(propertyId, "/channel-manager/agent-runs"),
      context,
    );
    return Array.isArray(data.runs) ? data.runs : [];
  },

  getAgentTasks: async (propertyId: string, context?: ChannelManagerContext) => {
    const data = await requestJson<{ tasks: Array<Record<string, any>> }>(
      propertyApiPath(propertyId, "/channel-manager/agent-tasks"),
      context,
    );
    return Array.isArray(data.tasks) ? data.tasks : [];
  },

  getPendingAgentActions: async (propertyId: string, context?: ChannelManagerContext) => {
    const data = await requestJson<{ actions: Array<Record<string, any>> }>(
      propertyApiPath(propertyId, "/channel-manager/agent-actions/pending"),
      context,
    );
    return Array.isArray(data.actions) ? data.actions : [];
  },

  runIntakeAgent: async (propertyId: string, agentCode: string, context?: ChannelManagerContext) =>
    requestJson(propertyApiPath(propertyId, `/channel-manager/agents/${agentCode}/run`), context, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  getAgentBrainStatus: async (
    propertyId: string,
    context?: ChannelManagerContext,
  ): Promise<AgentBrainStatus> =>
    requestJson(propertyApiPath(propertyId, "/channel-manager/agent-brain/status"), context),

  getAgentBrainUsageSummary: async (propertyId: string, context?: ChannelManagerContext) =>
    requestJson(propertyApiPath(propertyId, "/channel-manager/agent-brain/usage-summary"), context),

  provisionProperty: async (name: string, workspaceId: string, accountId: string) => {
    const response = await fetch(`${BASE_API_URL}/properties`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, workspaceId, accountId }),
    });
    return response.json();
  },

  sendDirectReservationEvent: async (reservation: any) => {
    const response = await fetch(`${BASE_API_URL}/reservations`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(reservation),
    });
    return response.ok;
  },
};
