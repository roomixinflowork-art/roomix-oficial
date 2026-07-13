import axios, { AxiosError, type AxiosRequestConfig } from "axios";
import { SecurityError } from "./security.ts";
import { readChannelManagerMode } from "./channelManagerMode.ts";

/**
 * ROOMIX Channel Manager client (server-side only).
 *
 * The service token belongs only to this backend. Frontend code must call the
 * SaaS API, never the Channel Manager API directly.
 */

/** All external OTA channels that require credentials, listings, mapping, and sync windows. */
export type ExternalOtaChannelCode = "BOOKING" | "AIRBNB" | "EXPEDIA" | "HOSTELWORLD";

/** Native Roomix channels — internal, no external connectors, no OTA sync. */
export type NativeChannelCode = "ROOMIX_DIRECT";

/** Union of all channel codes. For OTA-specific functions, use ExternalOtaChannelCode. */
export type RoomixChannelCode = ExternalOtaChannelCode | NativeChannelCode;

export type ChannelKind = "external_ota" | "native_direct";

export const isExternalOtaChannel = (code: string): code is ExternalOtaChannelCode =>
  ["BOOKING", "AIRBNB", "EXPEDIA", "HOSTELWORLD"].includes(code);

export const isNativeChannel = (code: string): code is NativeChannelCode =>
  code === "ROOMIX_DIRECT";

type ChannelManagerContext = {
  tenantId: string;
  workspaceId: string;
  externalPropertyId: string;
  actorId?: string;
};

export type RoomixOperationalEventPayload = {
  eventId: string;
  eventType: "reservation.created" | "reservation.cancelled" | "availability.blocked" | "availability.released";
  idempotencyKey: string;
  propertyId: string;
  externalPropertyId: string;
  workspaceId?: string;
  roomId?: string;
  roomTypeId?: string;
  reservationId: string;
  source: string;
  checkIn: string;
  checkOut: string;
  status: string;
  timestamp: string;
  metadata?: Record<string, unknown>;
};

type IntakeRecord = {
  id: string;
  propertyId: string;
  propertyName?: string;
  externalPropertyId: string;
  channelCode?: string;
  status: string;
  requester?: Record<string, unknown>;
  requesterName: string;
  requesterWhatsapp: string;
  requesterEmail: string;
  desiredChannels: RoomixChannelCode[];
  observations?: string;
  listingMappings?: any[];
  roomTypes?: any[];
  rooms?: any[];
  rates?: any[];
  availabilityRules?: any[];
  readiness?: any;
  statusReadiness?: string;
  roomixDirect?: any;
  timestamp?: string;
  credentialMetadata: Array<{
    id: string;
    channelCode: RoomixChannelCode;
    username?: string;
    receivedAt: string;
    status: string;
  }>;
  listings: any[];
  extractedListingIds: Array<{ channelCode: RoomixChannelCode; listingId: string; source: string }>;
  mappingSuggestions: any[];
  messages: any[];
  challenges: any[];
  nextBestAction: string;
  mode: "disabled" | "mock" | "api";
  createdAt: string;
  updatedAt: string;
};

const BASE_URL = process.env.CHANNEL_MANAGER_BASE_URL || "http://127.0.0.1:3333";
const SERVICE_TOKEN = process.env.CHANNEL_MANAGER_SERVICE_TOKEN || "";
const MODE = readChannelManagerMode();
const TIMEOUT = Number.parseInt(process.env.CHANNEL_MANAGER_TIMEOUT_MS || "10000", 10);

// One-shot startup warning if the SaaS will operate in mock mode in
// production. Real provision/resync calls return synthetic success
// without contacting the Channel Manager — silent and easy to miss
// when investigating "property created but not visible in CM".
if (MODE === "mock" && process.env.NODE_ENV === "production") {
  console.warn(
    "[channelManagerClient] WARNING: CHANNEL_MANAGER_MODE=mock in production. Provisioning calls will return synthetic success and never reach the Channel Manager. Set CHANNEL_MANAGER_MODE=api to enable real sync.",
  );
}
const CHANNEL_MANAGER_PERMISSIONS =
  "view,request_channel,direct_reservation,sync_event,pricing_rules,preflight,test_connection,agent_run";
const MOCK_CONFIGURED_PROPERTY_IDS = (process.env.ROOMIX_CHANNEL_MANAGER_CONFIGURED_PROPERTY_IDS || "prop-01")
  .split(",")
  .map((item) => item.trim().toLowerCase())
  .filter(Boolean);
const CHANNEL_CODES: RoomixChannelCode[] = ["BOOKING", "AIRBNB", "EXPEDIA", "HOSTELWORLD"];

const client = axios.create({
  baseURL: BASE_URL,
  timeout: TIMEOUT,
  headers: {
    "Content-Type": "application/json",
  },
});

const mockIntakes = new Map<string, IntakeRecord>();

const nowIso = () => new Date().toISOString();

const normalizeExternalPropertyId = (externalPropertyId: string) =>
  externalPropertyId.replace(/^ROOMIX-/i, "").toLowerCase();

const isMockPropertyConfigured = (externalPropertyId: string) =>
  MOCK_CONFIGURED_PROPERTY_IDS.includes(normalizeExternalPropertyId(externalPropertyId));

const normalizeChannelCode = (value: unknown): RoomixChannelCode | null => {
  const code = String(value || "").trim().toUpperCase();
  return CHANNEL_CODES.includes(code as RoomixChannelCode) ? (code as RoomixChannelCode) : null;
};

const configuredHeaders = (context: Pick<ChannelManagerContext, "tenantId" | "workspaceId">) => ({
  "x-roomix-service-token": SERVICE_TOKEN,
  "x-roomix-tenant-id": context.tenantId,
  "x-roomix-workspace-id": context.workspaceId,
  "x-roomix-actor-id": "roomix-saas",
  "x-roomix-permissions": CHANNEL_MANAGER_PERMISSIONS,
});

const channelManagerRequest = async <T = any>(
  context: Pick<ChannelManagerContext, "tenantId" | "workspaceId">,
  config: AxiosRequestConfig,
) => {
  if (MODE !== "api") {
    throw new SecurityError(503, "CHANNEL_MANAGER_DISABLED");
  }
  try {
    const response = await client.request<T>({
      ...config,
      headers: {
        ...configuredHeaders(context),
        ...(config.headers || {}),
      },
    });
    return response.data;
  } catch (error) {
    if (error instanceof AxiosError) {
      const status = error.response?.status;
      throw new Error(`CHANNEL_MANAGER_${status || "UNAVAILABLE"}`);
    }
    throw new Error("CHANNEL_MANAGER_UNAVAILABLE");
  }
};

const safeCredentialMetadata = (payload: any, channelCode: RoomixChannelCode) => ({
  id: `cred_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
  channelCode,
  username: payload?.username || payload?.email || payload?.login || undefined,
  receivedAt: nowIso(),
  status: "received",
});

const getMockIntake = (intakeId: string) => {
  const intake = mockIntakes.get(intakeId);
  if (!intake) throw new Error("INTAKE_NOT_FOUND");
  return intake;
};

const buildMockIntake = (context: ChannelManagerContext, payload: any): IntakeRecord => {
  const desiredChannels = [
    ...(Array.isArray(payload?.desiredChannels) ? payload.desiredChannels : []),
    payload?.channelCode,
  ]
    .map(normalizeChannelCode)
    .filter(Boolean) as RoomixChannelCode[];
  if (desiredChannels.length === 0) desiredChannels.push("BOOKING");
  const createdAt = nowIso();
  const id = `intake_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  return {
    id,
    propertyId: normalizeExternalPropertyId(context.externalPropertyId),
    propertyName: payload?.propertyName ? String(payload.propertyName) : undefined,
    externalPropertyId: context.externalPropertyId,
    channelCode: payload?.channelCode ? String(payload.channelCode) : undefined,
    status: "DRAFT",
    requester: payload?.requester && typeof payload.requester === "object" ? payload.requester : undefined,
    requesterName: String(payload?.requesterName || ""),
    requesterWhatsapp: String(payload?.requesterWhatsapp || ""),
    requesterEmail: String(payload?.requesterEmail || ""),
    desiredChannels,
    observations: payload?.observations ? String(payload.observations) : "",
    listingMappings: Array.isArray(payload?.listingMappings) ? payload.listingMappings : [],
    roomTypes: Array.isArray(payload?.roomTypes) ? payload.roomTypes : [],
    rooms: Array.isArray(payload?.rooms) ? payload.rooms : [],
    rates: Array.isArray(payload?.rates) ? payload.rates : [],
    availabilityRules: Array.isArray(payload?.availabilityRules) ? payload.availabilityRules : [],
    readiness: payload?.readiness && typeof payload.readiness === "object" ? payload.readiness : undefined,
    statusReadiness: payload?.statusReadiness ? String(payload.statusReadiness) : undefined,
    roomixDirect: payload?.roomixDirect && typeof payload.roomixDirect === "object" ? payload.roomixDirect : undefined,
    timestamp: payload?.timestamp ? String(payload.timestamp) : createdAt,
    credentialMetadata: [],
    listings: [],
    extractedListingIds: [],
    mappingSuggestions: [],
    messages: [
      {
        id: `msg_${id}_welcome`,
        status: "prepared",
        channel: "WHATSAPP",
        text: "Recebemos sua solicitação de conexão. A equipe ROOMIX vai validar credenciais, anúncios e mapeamento com segurança.",
        createdAt,
      },
    ],
    challenges: [],
    nextBestAction: "Enviar solicitação para análise",
    mode: "mock",
    createdAt,
    updatedAt: createdAt,
  };
};

const touch = (intake: IntakeRecord) => {
  intake.updatedAt = nowIso();
  return intake;
};

const listMockIntakes = (context: ChannelManagerContext) =>
  [...mockIntakes.values()].filter((intake) => intake.externalPropertyId === context.externalPropertyId);

const makeMockSuggestion = (intake: IntakeRecord, listing: any, index: number) => ({
  id: `sug_${intake.id}_${index + 1}`,
  channelCode: normalizeChannelCode(listing.channelCode) || intake.desiredChannels[index % Math.max(1, intake.desiredChannels.length)] || "BOOKING",
  listingId: listing.listingId || listing.linkOrId || `mock-listing-${index + 1}`,
  listingName: listing.listingName || listing.name || `Anuncio ${index + 1}`,
  suggestedUnitId: listing.roomId || listing.roomTypeId || listing.roomixUnitId || `unit-${index + 1}`,
  suggestedUnitName: listing.roomName || listing.roomTypeName || listing.roomixUnitName || listing.roomixUnit || `Unidade ROOMIX ${index + 1}`,
  confidence: Math.max(0.72, 0.94 - index * 0.07),
  reason: "Similaridade de nome e indicacao enviada no intake.",
  status: "pending",
});

const getContext = (tenantId: string, workspaceId: string, externalPropertyId: string): ChannelManagerContext => ({
  tenantId,
  workspaceId,
  externalPropertyId,
});

export const channelManagerClient = {
  provisionWorkspace: async (data: {
    tenantId: string;
    externalWorkspaceId: string;
    externalAccountId: string;
    name: string;
    plan?: string;
  }) => {
    if (MODE === "mock") {
      return {
        id: `cm_ws_${data.externalWorkspaceId}`,
        tenantId: data.tenantId,
        workspaceId: data.externalWorkspaceId,
        externalAccountId: data.externalAccountId,
        status: "ACTIVE",
        idempotent: true,
      };
    }
    return channelManagerRequest({ tenantId: data.tenantId, workspaceId: data.externalWorkspaceId }, {
      method: "POST",
      url: "/api/internal/roomix/workspaces/provision",
      data: { ...data, plan: data.plan || "default", metadata: {} },
    });
  },

  provisionProperty: async (data: {
    tenantId: string;
    externalWorkspaceId: string;
    externalAccountId: string;
    externalPropertyId: string;
    internalPropertyCode: string;
    propertyName: string;
    ownerName: string;
    city: string;
    state: string;
    country: string;
    propertyType?: string;
    units: any[];
    enabledChannels?: string[];
    metadata?: any;
  }) => {
    if (MODE === "mock") {
      return {
        tenantId: data.tenantId,
        workspaceId: data.externalWorkspaceId,
        externalAccountId: data.externalAccountId,
        externalPropertyId: data.externalPropertyId,
        internalPropertyId: data.internalPropertyCode,
        directChannelStatus: "active",
        idempotent: true,
      };
    }
    return channelManagerRequest({ tenantId: data.tenantId, workspaceId: data.externalWorkspaceId }, {
      method: "POST",
      url: "/api/internal/roomix/properties/provision",
      data: {
        ...data,
        propertyType: data.propertyType || "ROOMIX SaaS Property",
        source: "roomix",
        directBookingEnabled: true,
        // Default to empty — sending ["BOOKING","AIRBNB"] when the caller
        // didn't ask for them made every property look like it had 2 OTA
        // channels contracted by default. The caller (SaaS server) must
        // pass the real contracted list from the property's
        // channelEntitlements / metadata.selectedChannels.
        enabledChannels: Array.isArray(data.enabledChannels) ? data.enabledChannels : [],
        metadata: data.metadata || {},
      },
    });
  },

  getSummary: async (tenantId: string, workspaceId: string, externalPropertyId: string) => {
    if (MODE === "mock") {
      const intakes = listMockIntakes(getContext(tenantId, workspaceId, externalPropertyId));
      if (!isMockPropertyConfigured(externalPropertyId)) {
        return {
          propertyName: externalPropertyId,
          status: intakes.length ? "configuring" : "not_connected",
          readinessScore: intakes.length ? 35 : 0,
          mappedUnitsCount: 0,
          totalUnitsCount: 0,
          activeChannels: 0,
          channelsInSetup: intakes.length,
          blockedChannels: 0,
          lastSyncAt: "",
          lastHealthCheckAt: "",
          nextAction: intakes[0]?.nextBestAction || "Solicitar conexao de canais",
          alerts: [],
          entitlements: [],
          channels: [],
          mapping: [],
          mode: "mock",
        };
      }
      return {
        propertyName: externalPropertyId,
        status: "active",
        readinessScore: intakes.length ? 78 : 92,
        mappedUnitsCount: 0,
        totalUnitsCount: 0,
        activeChannels: 1,
        channelsInSetup: intakes.filter((intake) => intake.status !== "COMPLETED").length,
        blockedChannels: 0,
        lastSyncAt: nowIso(),
        lastHealthCheckAt: nowIso(),
        nextAction: intakes[0]?.nextBestAction || "",
        alerts: [],
        entitlements: [
          {
            channelId: "romix-direct",
            channelName: "ROOMIX Direct Channel",
            includedInPlan: true,
            contracted: true,
            status: "active",
            billingMode: "included",
            canRequestSetup: false,
            canRunDiagnostics: true,
            visibleToClient: true,
            visibleToInternal: true,
          },
        ],
        channels: [
          {
            channelName: "ROOMIX Direct Channel",
            status: "active",
            mode: "mock",
            readinessScore: 100,
            lastSyncAt: nowIso(),
            lastHealthCheckAt: nowIso(),
            credentialStatus: "ok",
            mappingStatus: "ok",
            alertCount: 0,
            nextAction: "",
            availableActions: ["diagnostic"],
          },
        ],
        mapping: [],
        mode: "mock",
      };
    }
    return channelManagerRequest({ tenantId, workspaceId }, {
      method: "GET",
      url: `/api/internal/roomix/properties/${encodeURIComponent(externalPropertyId)}/summary`,
    });
  },

  getMappingSummary: async (tenantId: string, workspaceId: string, externalPropertyId: string) => {
    if (MODE === "mock") return [];
    return channelManagerRequest({ tenantId, workspaceId }, {
      method: "GET",
      url: `/api/internal/roomix/properties/${encodeURIComponent(externalPropertyId)}/mapping-summary`,
    });
  },

  getAlerts: async (tenantId: string, workspaceId: string, externalPropertyId: string) => {
    if (MODE === "mock") return [];
    return channelManagerRequest({ tenantId, workspaceId }, {
      method: "GET",
      url: `/api/internal/roomix/properties/${encodeURIComponent(externalPropertyId)}/alerts`,
    });
  },

  requestChannel: async (
    tenantId: string,
    workspaceId: string,
    userId: string,
    externalPropertyId: string,
    channelId: string,
    notes?: string,
  ) => {
    const requestedChannel = String(channelId || "").toUpperCase();
    if (MODE === "mock") {
      return { id: `CHR_${Math.random().toString(36).slice(2, 9)}`, status: "REQUESTED", requestedChannel };
    }
    return channelManagerRequest({ tenantId, workspaceId }, {
      method: "POST",
      url: `/api/internal/roomix/properties/${encodeURIComponent(externalPropertyId)}/channel-requests`,
      data: {
        requestedChannel,
        requestedByUserId: userId,
        notes: notes || `Solicitacao via ROOMIX SaaS para ${requestedChannel}`,
      },
    });
  },

  runHealthCheck: async (tenantId: string, workspaceId: string, externalPropertyId: string) => {
    if (MODE === "mock") return { status: "healthy" };
    return channelManagerRequest({ tenantId, workspaceId }, {
      method: "POST",
      url: `/api/internal/roomix/properties/${encodeURIComponent(externalPropertyId)}/health-check`,
      data: {},
    });
  },

  sendReservationEvent: async (
    tenantId: string,
    workspaceId: string,
    externalPropertyId: string,
    eventType: "created" | "modified" | "cancelled",
    payload: any,
  ) => {
    if (MODE === "mock") {
      return {
        id: `DCE-${Math.random().toString(36).slice(2, 9)}`,
        status: payload.status || "CONFIRMED",
        reservationCode: `DR-${payload.externalReservationId}`,
      };
    }
    return channelManagerRequest({ tenantId, workspaceId }, {
      method: "POST",
      url: `/api/internal/roomix/direct-reservations/${eventType}`,
      data: { externalPropertyId, ...payload },
    });
  },

  sendOperationalEvent: async (
    tenantId: string,
    workspaceId: string,
    payload: RoomixOperationalEventPayload,
  ) => {
    if (MODE === "mock") {
      return {
        accepted: true,
        idempotent: false,
        eventId: payload.eventId,
        eventType: payload.eventType,
        idempotencyKey: payload.idempotencyKey,
        deliveryMode: "mock",
        dryRun: true,
        queuedJobs: payload.eventType.includes("availability") ? 1 : 0,
      };
    }
    return channelManagerRequest({ tenantId, workspaceId }, {
      method: "POST",
      url: "/api/roomix/events",
      data: payload,
    });
  },

  getPricingRules: async (tenantId: string, workspaceId: string, externalPropertyId: string) => {
    if (MODE === "mock") {
      if (!isMockPropertyConfigured(externalPropertyId)) return [];
      return [{ channelCode: "ROOMIX_DIRECT", percentageValue: 0, ruleType: "PERCENTAGE_MARKUP" }];
    }
    return channelManagerRequest({ tenantId, workspaceId }, {
      method: "GET",
      url: `/api/internal/roomix/properties/${encodeURIComponent(externalPropertyId)}/pricing-rules`,
    });
  },

  updatePricingRule: async (tenantId: string, workspaceId: string, externalPropertyId: string, rule: any) => {
    if (MODE === "mock") return { success: true };
    return channelManagerRequest({ tenantId, workspaceId }, {
      method: "POST",
      url: `/api/internal/roomix/properties/${encodeURIComponent(externalPropertyId)}/pricing-rules`,
      data: rule,
    });
  },

  createConnectionIntake: async (
    tenantId: string,
    workspaceId: string,
    externalPropertyId: string,
    payload: any,
  ) => {
    const context = getContext(tenantId, workspaceId, externalPropertyId);
    if (MODE === "mock") {
      const intake = buildMockIntake(context, payload);
      mockIntakes.set(intake.id, intake);
      return intake;
    }
    return channelManagerRequest(context, {
      method: "POST",
      url: `/api/internal/roomix/properties/${encodeURIComponent(externalPropertyId)}/connection-intakes`,
      data: payload,
    });
  },

  submitConnectionIntake: async (tenantId: string, workspaceId: string, intakeId: string) => {
    if (MODE === "mock") {
      const intake = getMockIntake(intakeId);
      intake.status = "ANALYSIS_IN_PROGRESS";
      intake.nextBestAction = "Aguardar analise dos agentes ROOMIX";
      intake.messages.push({
        id: `msg_${intake.id}_submitted`,
        status: "prepared",
        channel: "EMAIL",
        text: "Sua solicitacao entrou em analise. Se houver desafio OTP, a equipe ROOMIX avisara neste acompanhamento.",
        createdAt: nowIso(),
      });
      intake.challenges.push({
        id: `otp_${intake.id}_1`,
        type: "OTP_REQUIRED",
        channelCode: intake.desiredChannels[0] || "BOOKING",
        status: "pending",
        prompt: "Informe o codigo recebido pelo cliente para validar o acesso.",
        createdAt: nowIso(),
      });
      return touch(intake);
    }
    return channelManagerRequest({ tenantId, workspaceId }, {
      method: "POST",
      url: `/api/connection-intakes/${encodeURIComponent(intakeId)}/submit`,
      data: {},
    });
  },

  getConnectionIntake: async (tenantId: string, workspaceId: string, intakeId: string) => {
    if (MODE === "mock") return getMockIntake(intakeId);
    return channelManagerRequest({ tenantId, workspaceId }, {
      method: "GET",
      url: `/api/connection-intakes/${encodeURIComponent(intakeId)}`,
    });
  },

  listConnectionIntakes: async (tenantId: string, workspaceId: string, externalPropertyId: string) => {
    const context = getContext(tenantId, workspaceId, externalPropertyId);
    if (MODE === "mock") return listMockIntakes(context);
    return channelManagerRequest(context, {
      method: "GET",
      url: `/api/internal/roomix/properties/${encodeURIComponent(externalPropertyId)}/connection-intakes`,
    });
  },

  saveIntakeCredential: async (tenantId: string, workspaceId: string, intakeId: string, payload: any) => {
    const channelCode = normalizeChannelCode(payload?.channelCode) || "BOOKING";
    if (MODE === "mock") {
      const intake = getMockIntake(intakeId);
      intake.credentialMetadata.push(safeCredentialMetadata(payload, channelCode));
      intake.nextBestAction = "Adicionar anuncios e submeter intake";
      return { ok: true, credential: intake.credentialMetadata.at(-1) };
    }
    return channelManagerRequest({ tenantId, workspaceId }, {
      method: "POST",
      url: `/api/connection-intakes/${encodeURIComponent(intakeId)}/credentials`,
      data: {
        ...payload,
        secret: payload?.secret || payload?.password,
      },
    });
  },

  addIntakeListing: async (tenantId: string, workspaceId: string, intakeId: string, payload: any) => {
    if (MODE === "mock") {
      const intake = getMockIntake(intakeId);
      const listing = {
        id: `listing_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        channelCode: normalizeChannelCode(payload?.channelCode) || "BOOKING",
        linkOrId: payload?.linkOrId || payload?.listingId || "",
        listingId: payload?.listingId || payload?.externalListingId || payload?.linkOrId || "",
        externalListingId: payload?.externalListingId || payload?.listingId || "",
        listingUrl: payload?.listingUrl || payload?.url || "",
        listingName: payload?.listingName || "",
        username: payload?.username || payload?.email || "",
        notes: payload?.notes || "",
        roomTypeId: payload?.roomTypeId || "",
        roomTypeName: payload?.roomTypeName || "",
        roomId: payload?.roomId || "",
        roomName: payload?.roomName || "",
        roomixUnitId: payload?.roomixUnitId || "",
        roomixUnitName: payload?.roomixUnitName || payload?.roomixUnit || "",
        createdAt: nowIso(),
      };
      intake.listings.push(listing);
      return touch(intake);
    }
    return channelManagerRequest({ tenantId, workspaceId }, {
      method: "POST",
      url: `/api/connection-intakes/${encodeURIComponent(intakeId)}/listings`,
      data: payload,
    });
  },

  extractListingIds: async (tenantId: string, workspaceId: string, intakeId: string) => {
    if (MODE === "mock") {
      const intake = getMockIntake(intakeId);
      intake.extractedListingIds = intake.listings.map((listing, index) => ({
        channelCode: normalizeChannelCode(listing.channelCode) || "BOOKING",
        listingId:
          String(listing.listingId || listing.externalListingId || listing.linkOrId || listing.listingUrl || `mock-${index + 1}`)
            .split("/")
            .filter(Boolean)
            .at(-1) || `mock-${index + 1}`,
        source: "mock-extractor",
      }));
      return touch(intake);
    }
    return channelManagerRequest({ tenantId, workspaceId }, {
      method: "POST",
      url: `/api/connection-intakes/${encodeURIComponent(intakeId)}/listings/extract-ids`,
      data: {},
    });
  },

  generateMappingSuggestions: async (tenantId: string, workspaceId: string, intakeId: string) => {
    if (MODE === "mock") {
      const intake = getMockIntake(intakeId);
      intake.mappingSuggestions = (intake.listings.length ? intake.listings : intake.desiredChannels.map((channelCode) => ({ channelCode })))
        .map((listing, index) => makeMockSuggestion(intake, listing, index));
      return touch(intake);
    }
    return channelManagerRequest({ tenantId, workspaceId }, {
      method: "POST",
      url: `/api/connection-intakes/${encodeURIComponent(intakeId)}/mapping-suggestions/generate`,
      data: {},
    });
  },

  approveMappingSuggestion: async (tenantId: string, workspaceId: string, intakeId: string, suggestionId: string) => {
    if (MODE === "mock") {
      const intake = getMockIntake(intakeId);
      intake.mappingSuggestions = intake.mappingSuggestions.map((suggestion) =>
        suggestion.id === suggestionId ? { ...suggestion, status: "approved" } : suggestion,
      );
      intake.nextBestAction = "Mapeamento aprovado, seguir com teste de conexao";
      return touch(intake);
    }
    return channelManagerRequest({ tenantId, workspaceId }, {
      method: "POST",
      url: `/api/connection-intakes/${encodeURIComponent(intakeId)}/mapping-suggestions/${encodeURIComponent(suggestionId)}/approve`,
      data: {},
    });
  },

  rejectMappingSuggestion: async (tenantId: string, workspaceId: string, intakeId: string, suggestionId: string) => {
    if (MODE === "mock") {
      const intake = getMockIntake(intakeId);
      intake.mappingSuggestions = intake.mappingSuggestions.map((suggestion) =>
        suggestion.id === suggestionId ? { ...suggestion, status: "rejected" } : suggestion,
      );
      intake.nextBestAction = "Revisar sugestao de mapeamento";
      return touch(intake);
    }
    return channelManagerRequest({ tenantId, workspaceId }, {
      method: "POST",
      url: `/api/connection-intakes/${encodeURIComponent(intakeId)}/mapping-suggestions/${encodeURIComponent(suggestionId)}/reject`,
      data: {},
    });
  },

  getIntakeMessages: async (tenantId: string, workspaceId: string, intakeId: string) => {
    if (MODE === "mock") return getMockIntake(intakeId).messages;
    return channelManagerRequest({ tenantId, workspaceId }, {
      method: "GET",
      url: `/api/connection-intakes/${encodeURIComponent(intakeId)}/messages`,
    });
  },

  sendOrMarkMessage: async (tenantId: string, workspaceId: string, intakeId: string, messageId: string) => {
    if (MODE === "mock") {
      const intake = getMockIntake(intakeId);
      intake.messages = intake.messages.map((message) =>
        message.id === messageId ? { ...message, status: "sent", sentAt: nowIso() } : message,
      );
      return touch(intake);
    }
    return channelManagerRequest({ tenantId, workspaceId }, {
      method: "POST",
      url: `/api/connection-intakes/${encodeURIComponent(intakeId)}/messages/${encodeURIComponent(messageId)}/mark-sent`,
      data: {},
    });
  },

  submitOtpCode: async (tenantId: string, workspaceId: string, intakeId: string, challengeId: string, code: string) => {
    if (MODE === "mock") {
      const intake = getMockIntake(intakeId);
      intake.challenges = intake.challenges.map((challenge) =>
        challenge.id === challengeId ? { ...challenge, status: "submitted", submittedAt: nowIso() } : challenge,
      );
      intake.nextBestAction = "Aguardar validacao do OTP pelo Channel Manager";
      return touch(intake);
    }
    return channelManagerRequest({ tenantId, workspaceId }, {
      method: "POST",
      url: `/api/connection-intakes/${encodeURIComponent(intakeId)}/challenges/${encodeURIComponent(challengeId)}/submit-code`,
      data: { code },
    });
  },

  getAgentRuns: async (tenantId: string, workspaceId: string, externalPropertyId: string) => {
    if (MODE === "mock") {
      return [
        {
          id: `run_${normalizeExternalPropertyId(externalPropertyId)}_diagnostic`,
          agentCode: "INTAKE_DIAGNOSTIC",
          status: "completed",
          score: 86,
          warnings: ["Credenciais recebidas com metadata segura"],
          blockers: [],
          nextBestAction: "Gerar sugestoes de mapeamento",
          startedAt: nowIso(),
          completedAt: nowIso(),
        },
      ];
    }
    return channelManagerRequest({ tenantId, workspaceId }, {
      method: "GET",
      url: `/api/internal/roomix/properties/${encodeURIComponent(externalPropertyId)}/agents/runs`,
    });
  },

  getAgentTasks: async (tenantId: string, workspaceId: string, externalPropertyId: string) => {
    if (MODE === "mock") {
      return [
        {
          id: `task_${normalizeExternalPropertyId(externalPropertyId)}_mapping`,
          title: "Revisar sugestoes de mapeamento",
          status: "open",
          priority: "medium",
          recommendation: "Aprovar apenas sugestoes com confianca acima de 80%.",
          nextBestAction: "Confirmar unidade ROOMIX correspondente",
        },
      ];
    }
    return channelManagerRequest({ tenantId, workspaceId }, {
      method: "GET",
      url: `/api/internal/roomix/properties/${encodeURIComponent(externalPropertyId)}/agents/tasks`,
    });
  },

  getPendingAgentActions: async (tenantId: string, workspaceId: string, externalPropertyId: string) => {
    if (MODE === "mock") {
      return [{ id: "pending_mapping_review", label: "Revisar mapeamento", severity: "info" }];
    }
    return channelManagerRequest({ tenantId, workspaceId }, {
      method: "GET",
      url: `/api/internal/roomix/properties/${encodeURIComponent(externalPropertyId)}/agents/actions/pending`,
    });
  },

  runIntakeAgent: async (tenantId: string, workspaceId: string, externalPropertyId: string, agentCode: string) => {
    if (MODE === "mock") {
      return {
        id: `run_${String(agentCode || "diagnostic").toLowerCase()}_${Date.now()}`,
        agentCode,
        status: "queued",
        nextBestAction: "Acompanhar execucao em agentes ROOMIX",
      };
    }
    return channelManagerRequest({ tenantId, workspaceId }, {
      method: "POST",
      url: `/api/internal/roomix/properties/${encodeURIComponent(externalPropertyId)}/agents/${encodeURIComponent(agentCode)}/run`,
      data: {},
    });
  },

  getAgentBrainStatus: async (tenantId: string, workspaceId: string) => {
    if (MODE === "mock") {
      return {
        mode: "mock",
        provider: "heuristic",
        warning: "Modo mock/heuristico ativo para QA.",
        hybrid: false,
      };
    }
    return channelManagerRequest({ tenantId, workspaceId }, {
      method: "GET",
      url: "/api/agents/brain/status",
    });
  },

  getAgentBrainUsageSummary: async (tenantId: string, workspaceId: string) => {
    if (MODE === "mock") {
      return {
        mode: "mock",
        provider: "heuristic",
        period: "current",
        estimatedCost: 0,
        currency: "BRL",
        runs: 0,
      };
    }
    return channelManagerRequest({ tenantId, workspaceId }, {
      method: "GET",
      url: "/api/agents/brain/usage/summary",
    });
  },

  listAgents: async (tenantId: string, workspaceId: string) => {
    if (MODE === "mock") {
      return {
        product: "Roomix Channel Manager",
        source: "channel-manager",
        agents: [
          { code: "channel-intake", name: "Channel Intake Agent", description: "Validates channel connection requests and next actions.", category: "channel-manager", riskLevel: "LOW", enabled: true },
          { code: "channel-mapping", name: "Channel Mapping Agent", description: "Suggests mapping between OTA listings and ROOMIX room types.", category: "channel-manager", riskLevel: "LOW", enabled: true },
          { code: "preflight-readiness", name: "Preflight Readiness Agent", description: "Checks readiness before channel distribution.", category: "property-operations", riskLevel: "LOW", enabled: true },
          { code: "rates-availability", name: "Rates & Availability Agent", description: "Analyzes rates, availability and pricing readiness.", category: "rates-availability", riskLevel: "LOW", enabled: true },
          { code: "holiday-events", name: "Holiday & Events Agent", description: "Reviews holidays, events and seasonal rules.", category: "rates-availability", riskLevel: "LOW", enabled: true },
          { code: "inventory-health", name: "Inventory Health Agent", description: "Checks room types, units and inventory mapping health.", category: "inventory", riskLevel: "LOW", enabled: true },
          { code: "reservation-map-monitor", name: "Reservation Map Monitor Agent", description: "Monitors reservation map signals and operational gaps.", category: "reservations", riskLevel: "LOW", enabled: true },
          { code: "payment-status", name: "Payment Status Agent", description: "Reviews payment status signals without moving funds.", category: "property-operations", riskLevel: "LOW", enabled: true },
          { code: "property-setup", name: "Property Setup Agent", description: "Reviews property setup completeness.", category: "property-operations", riskLevel: "LOW", enabled: true },
          { code: "security-isolation", name: "Security & Isolation Agent", description: "Checks tenant, workspace and property isolation risks.", category: "security", riskLevel: "HIGH", enabled: true },
          { code: "pricing-assistant", name: "Assistente de Tarifas", description: "Customer-facing future assistant for tariff planning.", category: "customer-assistive", riskLevel: "LOW", enabled: false },
          { code: "property-setup-assistant", name: "Assistente de Configuracao da Propriedade", description: "Customer-facing future assistant for setup guidance.", category: "customer-assistive", riskLevel: "LOW", enabled: false },
          { code: "availability-assistant", name: "Assistente de Disponibilidade", description: "Customer-facing future assistant for availability guidance.", category: "customer-assistive", riskLevel: "LOW", enabled: false },
          { code: "channel-assistant", name: "Assistente de Canais", description: "Customer-facing future assistant for channels.", category: "customer-assistive", riskLevel: "LOW", enabled: false },
          { code: "reservation-assistant", name: "Assistente de Reservas", description: "Customer-facing future assistant for reservation questions.", category: "customer-assistive", riskLevel: "MEDIUM", enabled: false },
        ],
      };
    }
    return channelManagerRequest({ tenantId, workspaceId }, {
      method: "GET",
      url: "/api/internal/roomix/agents",
    });
  },

  runAgentForProperty: async (tenantId: string, workspaceId: string, externalPropertyId: string, agentCode: string, payload?: { dryRun?: boolean; metadata?: any }) => {
    if (MODE === "mock") {
      return {
        agentRunId: `run_${agentCode}_${Date.now()}`,
        agentCode,
        status: "completed",
        summary: `Mock run of ${agentCode} completed successfully.`,
        score: 85 + Math.floor(Math.random() * 15),
        riskLevel: "LOW",
        blockers: [],
        warnings: [],
        recommendations: [{ action: "Review results", reason: "Mock run", priority: "low" }],
        tasksCreated: [],
        actionsAwaitingApproval: [],
        nextBestAction: "No further action needed",
      };
    }
    return channelManagerRequest({ tenantId, workspaceId }, {
      method: "POST",
      url: `/api/internal/roomix/properties/${encodeURIComponent(externalPropertyId)}/agents/${encodeURIComponent(agentCode)}/run`,
      data: payload || { dryRun: false, metadata: { requestedFrom: "roomix-saas-agent-card" } },
    });
  },

  getAgentRunDetail: async (tenantId: string, workspaceId: string, runId: string) => {
    if (MODE === "mock") {
      return {
        agentRunId: runId,
        agentCode: "preflight-readiness",
        status: "completed",
        summary: "Property is almost ready for full channel distribution.",
        score: 92,
        riskLevel: "LOW",
        blockers: [],
        warnings: [{ code: "UNMAPPED_ROOM", message: "1 quarto nao mapeado", source: "mapping", severity: "warning" }],
        recommendations: [{ action: "Mapear quarto pendente", reason: "Distribuicao completa", priority: "high" }],
        tasksCreated: [],
        actionsAwaitingApproval: [],
        nextBestAction: "Configure mappings for unmapped virtual rooms",
      };
    }
    return channelManagerRequest({ tenantId, workspaceId }, {
      method: "GET",
      url: `/api/internal/roomix/agents/runs/${encodeURIComponent(runId)}`,
    });
  },

  listPropertyAgentRuns: async (tenantId: string, workspaceId: string, externalPropertyId: string, agentCode?: string) => {
    if (MODE === "mock") {
      const base = [
        {
          agentRunId: `run_preflight-readiness_${Date.now() - 60000}`,
          agentCode: "preflight-readiness",
          status: "completed",
          summary: "Property readiness check completed.",
          score: 92,
          riskLevel: "LOW",
          blockers: [],
          warnings: [{ code: "UNMAPPED_ROOM", message: "1 quarto nao mapeado", source: "mapping", severity: "warning" }],
          recommendations: [],
          tasksCreated: [],
          actionsAwaitingApproval: [],
          nextBestAction: "Mapear quartos pendentes",
          startedAt: new Date(Date.now() - 120000).toISOString(),
          completedAt: new Date(Date.now() - 60000).toISOString(),
        },
        {
          agentRunId: `run_rates-availability_${Date.now() - 30000}`,
          agentCode: "rates-availability",
          status: "completed",
          summary: "Pricing rules verified.",
          score: 100,
          riskLevel: "LOW",
          blockers: [],
          warnings: [],
          recommendations: [],
          tasksCreated: [],
          actionsAwaitingApproval: [],
          nextBestAction: "",
          startedAt: new Date(Date.now() - 90000).toISOString(),
          completedAt: new Date(Date.now() - 30000).toISOString(),
        },
      ];
      return agentCode ? base.filter((r) => r.agentCode === agentCode) : base;
    }
    const query = agentCode ? `?agentCode=${encodeURIComponent(agentCode)}` : "";
    return channelManagerRequest({ tenantId, workspaceId }, {
      method: "GET",
      url: `/api/internal/roomix/properties/${encodeURIComponent(externalPropertyId)}/agents/runs${query}`,
    });
  },

  listPropertyAgentTasks: async (tenantId: string, workspaceId: string, externalPropertyId: string, status?: string) => {
    if (MODE === "mock") {
      const base = [
        {
          id: `task_mapping_${Date.now()}`,
          title: "Revisar sugestoes de mapeamento",
          status: "OPEN",
          priority: "medium",
          agentCode: "channel-mapping",
          recommendation: "Aprovar apenas sugestoes com confianca acima de 80%.",
          nextBestAction: "Confirmar unidade ROOMIX correspondente",
          createdAt: nowIso(),
        },
      ];
      return status ? base.filter((t) => t.status === status) : base;
    }
    const query = status ? `?status=${encodeURIComponent(status)}` : "";
    return channelManagerRequest({ tenantId, workspaceId }, {
      method: "GET",
      url: `/api/internal/roomix/properties/${encodeURIComponent(externalPropertyId)}/agents/tasks${query}`,
    });
  },

  getIntakeTriggers: async (tenantId: string, workspaceId: string, intakeId: string) => {
    if (MODE === "mock") {
      return [
        {
          id: `trigger_${intakeId}_1`,
          agentCode: "channel-intake",
          status: "completed",
          result: "PASS",
          createdAt: nowIso(),
        },
        {
          id: `trigger_${intakeId}_2`,
          agentCode: "preflight-readiness",
          status: "pending",
          result: null,
          createdAt: nowIso(),
        },
      ];
    }
    return channelManagerRequest({ tenantId, workspaceId }, {
      method: "GET",
      url: `/api/internal/roomix/connection-intakes/${encodeURIComponent(intakeId)}/triggers`,
    });
  },

  runIntakeTriggers: async (tenantId: string, workspaceId: string, intakeId: string) => {
    if (MODE === "mock") {
      return { triggered: 2, message: "Triggers dispatched" };
    }
    return channelManagerRequest({ tenantId, workspaceId }, {
      method: "POST",
      url: `/api/internal/roomix/connection-intakes/${encodeURIComponent(intakeId)}/run-triggers`,
      data: {},
    });
  },

  runTriggerJob: async (tenantId: string, workspaceId: string, jobId: string) => {
    if (MODE === "mock") {
      return { jobId, status: "running", message: "Job started" };
    }
    return channelManagerRequest({ tenantId, workspaceId }, {
      method: "POST",
      url: `/api/internal/roomix/agent-triggers/jobs/${encodeURIComponent(jobId)}/run`,
      data: {},
    });
  },

  retryTriggerJob: async (tenantId: string, workspaceId: string, jobId: string) => {
    if (MODE === "mock") {
      return { jobId, status: "retrying", message: "Job retry started" };
    }
    return channelManagerRequest({ tenantId, workspaceId }, {
      method: "POST",
      url: `/api/internal/roomix/agent-triggers/jobs/${encodeURIComponent(jobId)}/retry`,
      data: {},
    });
  },

  getSyncWindowConfig: async (tenantId: string, workspaceId: string, channelCode: RoomixChannelCode) => {
    // Native channels do not use external sync windows
    if (isNativeChannel(channelCode)) {
      return {
        channelCode,
        channelType: "native" as const,
        channelKind: "native_direct" as const,
        requiresExternalSync: false,
        requiresCredentials: false,
        requiresListingMapping: false,
        requiresOtpChallenge: false,
        supportsFullYearSync: true,
        requiresWindowedSync: false,
        maxSyncDays: null,
        syncWindowSizeDays: null,
        windows: [],
        description: "Canal nativo da Roomix — futuro Booking Engine / motor de reservas direto.",
      };
    }
    if (MODE === "mock") {
      const defaults: Record<ExternalOtaChannelCode, { maxSyncDays: number; syncWindowSizeDays: number; supportsFullYearSync: boolean; requiresWindowedSync: boolean }> = {
        BOOKING: { maxSyncDays: 180, syncWindowSizeDays: 7, supportsFullYearSync: false, requiresWindowedSync: true },
        AIRBNB: { maxSyncDays: 365, syncWindowSizeDays: 30, supportsFullYearSync: true, requiresWindowedSync: false },
        EXPEDIA: { maxSyncDays: 365, syncWindowSizeDays: 30, supportsFullYearSync: true, requiresWindowedSync: false },
        HOSTELWORLD: { maxSyncDays: 180, syncWindowSizeDays: 30, supportsFullYearSync: false, requiresWindowedSync: true },
      };
      const config = defaults[channelCode as ExternalOtaChannelCode] || defaults.BOOKING;
      const windows: Array<{ startDay: number; endDay: number }> = [];
      if (config.requiresWindowedSync) {
        for (let s = 0; s < config.maxSyncDays; s += config.syncWindowSizeDays) {
          windows.push({ startDay: s, endDay: Math.min(s + config.syncWindowSizeDays, config.maxSyncDays) });
        }
      } else {
        windows.push({ startDay: 0, endDay: config.maxSyncDays });
      }
      return { channelCode, channelType: "external_ota", config, windows };
    }
    return channelManagerRequest({ tenantId, workspaceId }, {
      method: "GET",
      url: `/api/internal/roomix/sync-windows/${encodeURIComponent(channelCode)}`,
    });
  },

  requestAdvancedSession: async (tenantId: string, workspaceId: string, externalPropertyId: string, userId?: string) => {
    if (MODE === "mock") {
      return {
        url: `${process.env.CHANNEL_MANAGER_ADVANCED_PANEL_URL || "http://localhost:5173"}?mode=mock&property=${encodeURIComponent(externalPropertyId)}`,
      };
    }
    return channelManagerRequest({ tenantId, workspaceId }, {
      method: "POST",
      url: "/api/internal/roomix/sessions/channel-manager",
      data: {
        externalPropertyId,
        actorUserId: userId,
        scope: ["property:read", "channel-manager:advanced"],
        permissions: ["view", "preflight", "test_connection"],
        ttlMinutes: 30,
      },
    });
  },
};
