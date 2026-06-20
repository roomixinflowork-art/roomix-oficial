import {
  hasPermission,
  sanitizeAuditDetails,
  SecurityError,
  type AuthContext,
} from "../security.ts";
import type {
  AgentAuditStore,
  AgentStoreDependencies,
  AgentToolResult,
  RoomixAgentCode,
  RoomixAgentToolName,
} from "./types.ts";
import { redactAgentSensitiveData } from "./safety.ts";
import {
  buildBookingEngineReadinessHealth,
  type BookingEngineReadinessHealth,
} from "./bookingEngineReadiness.ts";
import {
  buildAvailabilityCoverageHealth,
  type AvailabilityCoverageHealth,
} from "./availabilityCoverage.ts";
import {
  buildRoomInventoryHealth,
  type RoomInventoryHealth,
} from "./roomInventoryHealth.ts";
import {
  buildPaymentsFinancialHealth,
  type PaymentsFinancialHealth,
} from "./paymentsFinancialHealth.ts";
import { buildTenantIsolationAuditReport } from "./securityAudit.ts";

type PropertyCore = Awaited<ReturnType<typeof loadPropertyCoreUncached>>;

type ToolExecutionContext = {
  authContext: AuthContext;
  runId: string;
  agentCode: RoomixAgentCode;
  propertyId?: string;
  stores: AgentStoreDependencies;
  // Per-request memoization of loadPropertyCore. The orchestrator builds ONE
  // context per /api/agent/chat call and shares it across every tool of that
  // request, so this Map caches the ~26-query property snapshot ONCE per
  // (request, propertyId) instead of re-firing it for each of the ~9 tools that
  // need it. The cache lives and dies with the request context, so it never
  // leaks across requests or tenants. Storing the in-flight Promise (not the
  // resolved value) also de-duplicates tools that run concurrently.
  coreCache?: Map<string, Promise<PropertyCore>>;
};

type HealthStatus = "configured" | "partially_configured" | "missing" | "unavailable";

type HealthArea = {
  area: string;
  status: HealthStatus;
  evidence: string;
  risk: string;
  recommendation: string;
};

type RateCoverageHealth = {
  status: HealthStatus;
  coverage: {
    next30Days: number;
    next60Days: number;
    next90Days: number;
  };
  missingDates: string[];
  missingRanges: Array<{
    startDate: string;
    endDate: string;
    days: number;
  }>;
  affectedRoomTypes: string[];
  evidence: string[];
  risk: string;
  recommendation: string;
};

type ScoreComponent = {
  key: string;
  category: "setup" | "usage";
  available: boolean;
  score: number;
  evidence: string;
  goodSignal?: string;
  riskSignal?: string;
  missingData?: string;
  recommendation?: string;
};

const nowIso = () => new Date().toISOString();

const toIsoDate = (date: Date) => date.toISOString().slice(0, 10);

const addDays = (date: Date, days: number) => {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
};

const daysBetween = (startDate: string, endDate: string) => {
  const start = new Date(`${startDate}T00:00:00.000Z`).getTime();
  const end = new Date(`${endDate}T00:00:00.000Z`).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return 1;
  return Math.round((end - start) / 86_400_000) + 1;
};

const asDate = (value: unknown) => {
  const date = new Date(String(value || ""));
  return Number.isNaN(date.getTime()) ? null : date;
};

const countBy = <T>(items: T[], mapper: (item: T) => string | undefined | null) =>
  items.reduce<Record<string, number>>((acc, item) => {
    const key = mapper(item) || "unknown";
    acc[key] = (acc[key] || 0) + 1;
    return acc;
  }, {});

const unique = (items: string[]) =>
  Array.from(new Set(items.map((item) => item.trim()).filter(Boolean)));

const clamp = (value: number, min = 0, max = 100) =>
  Math.min(Math.max(Math.round(value), min), max);

const ratioScore = (passed: number, total: number) =>
  total > 0 ? clamp((passed / total) * 100) : 0;

const weightedAverage = (components: ScoreComponent[]) => {
  const available = components.filter((item) => item.available);
  if (available.length === 0) return 0;
  return clamp(available.reduce((sum, item) => sum + item.score, 0) / available.length);
};

const initialsFor = (name?: string | null) =>
  String(name || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join("") || undefined;

const buildGuestInitials = (guests: any[]) =>
  new Map<string, string | undefined>(
    guests.map((guest) => [String(guest.id || ""), initialsFor(guest.fullName)]),
  );

const compactReservation = (reservation: any, guestInitials?: Map<string, string | undefined>) => ({
  id: reservation.id,
  reservationCode: reservation.reservationCode,
  checkInDate: reservation.checkInDate,
  checkOutDate: reservation.checkOutDate,
  status: reservation.status,
  paymentStatus: reservation.paymentStatus,
  source: reservation.source,
  roomId: reservation.roomId || undefined,
  roomTypeId: reservation.roomTypeId || undefined,
  guestInitials: guestInitials?.get(String(reservation.guestId || "")),
});

const sanitizeForAgent = (value: unknown): Record<string, unknown> =>
  (redactAgentSensitiveData(sanitizeAuditDetails(value) || value) || {}) as Record<string, unknown>;

const safeFnrhSettings = (settings: any) =>
  settings
    ? {
        enabled: Boolean(settings.enabled),
        environment: settings.environment,
        cadasturStatus: settings.cadasturStatus,
        hasCadasturNumber: Boolean(settings.cadasturNumber),
        hasResponsibleCpf: Boolean(settings.fnrhResponsibleCpfMasked),
        hasApiKey: Boolean(settings.hasApiKey),
        apiVersion: settings.apiVersion,
        lastConnectionTestAt: settings.lastConnectionTestAt,
        lastConnectionStatus: settings.lastConnectionStatus,
      }
    : null;

const safeChannelOutbox = (events: any[] | null) =>
  Array.isArray(events)
    ? events.slice(0, 10).map((event) => ({
        eventType: event.eventType,
        status: event.status,
        attempts: event.attempts,
        createdAt: event.createdAt,
        updatedAt: event.updatedAt,
        lastErrorCode: event.lastErrorCode,
      }))
    : null;

const loadUsersPermissionsHealth = async (context: ToolExecutionContext, propertyId: string) => {
  const property = await context.stores.authStore.assertUserPropertyAccess(context.authContext, propertyId);
  return context.stores.usersPermissionsStore.getPropertyUsersPermissionsHealth(context.authContext, {
    id: property.id,
    tenantId: property.tenant_id,
    organizationId: property.organization_id,
    name: property.name,
  });
};

const roomTypeLabelFor = (
  roomTypes: any[],
  rooms: any[],
  roomTypeId?: string,
  roomId?: string,
) => {
  const roomType = roomTypes.find((item: any) => item.id === roomTypeId);
  if (roomType?.name) return `${roomType.name} (${roomType.id})`;
  const room = rooms.find((item: any) => item.id === roomId);
  if (room?.name || room?.number) return `${room.name || room.number} (${room.id})`;
  return roomTypeId || roomId || "property";
};

const healthArea = (
  area: string,
  status: HealthStatus,
  evidence: string,
  risk: string,
  recommendation: string,
): HealthArea => ({ area, status, evidence, risk, recommendation });

const statusCounts = (items: any[] | null, key: string) =>
  Array.isArray(items) ? countBy(items, (item) => String(item?.[key] || "unknown")) : {};

const hasConnectedPaymentGateway = (connections: any[] | null) =>
  Array.isArray(connections) && connections.some((connection) => connection.status === "connected");

const recordToolCall = async (
  auditStore: AgentAuditStore,
  input: {
    runId: string;
    authContext: AuthContext;
    propertyId?: string;
    toolName: RoomixAgentToolName;
    status: "ok" | "error";
    toolInput?: Record<string, unknown>;
    outputSummary?: Record<string, unknown>;
    errorCode?: string;
    startedAt: string;
  },
) => {
  await auditStore.recordToolCall({
    runId: input.runId,
    tenantId: input.authContext.tenantId,
    organizationId: input.authContext.organizationId,
    propertyId: input.propertyId,
    toolName: input.toolName,
    status: input.status,
    input: input.toolInput,
    outputSummary: input.outputSummary,
    errorCode: input.errorCode,
    startedAt: input.startedAt,
    completedAt: nowIso(),
  });
};

const runTool = async (
  context: ToolExecutionContext,
  toolName: RoomixAgentToolName,
  toolInput: Record<string, unknown>,
  handler: () => Promise<AgentToolResult>,
) => {
  const startedAt = nowIso();
  try {
    const result = await handler();
    await recordToolCall(context.stores.auditStore, {
      runId: context.runId,
      authContext: context.authContext,
      propertyId: context.propertyId,
      toolName,
      status: "ok",
      toolInput,
      outputSummary: {
        status: result.status,
        summary: result.summary,
        pendingItems: result.pendingItems.length,
        riskSignals: result.riskSignals?.length || 0,
        missingData: result.missingData?.length || 0,
        recommendations: result.recommendations.length,
        ...(toolName === "createFollowUpRecommendation"
          ? { followUpRecommendation: sanitizeForAgent(result.data) }
          : {}),
        ...(toolName === "getTenantIsolationReport"
          ? {
              securityReport: {
                overallRisk: String(result.data.overallRisk || ""),
                findings: Array.isArray(result.data.findings) ? result.data.findings.length : 0,
                positiveControls: Array.isArray(result.data.positiveControls) ? result.data.positiveControls.length : 0,
                testsRecommended: Array.isArray(result.data.testsRecommended) ? result.data.testsRecommended.length : 0,
              },
            }
          : {}),
      },
      startedAt,
    });
    return result;
  } catch (error) {
    const errorCode =
      error instanceof SecurityError
        ? error.code
        : error instanceof Error
          ? error.message
          : "TOOL_ERROR";
    await recordToolCall(context.stores.auditStore, {
      runId: context.runId,
      authContext: context.authContext,
      propertyId: context.propertyId,
      toolName,
      status: "error",
      toolInput,
      outputSummary: {},
      errorCode,
      startedAt,
    });
    throw error;
  }
};

const loadPropertyCoreUncached = async (context: ToolExecutionContext, propertyId: string) => {
  const today = new Date();
  const calendarRange = {
    startDate: toIsoDate(today),
    endDate: toIsoDate(addDays(today, 89)),
  };

  const [
    property,
    roomTypes,
    rooms,
    housekeepingTasks,
    guests,
    reservations,
    rateTemplates,
    seasons,
    rateRestrictions,
    rateExceptions,
    rateHistory,
    rateCalendar,
    bookingSettings,
    readiness,
    communicationTemplates,
    automationRules,
    automationStatus,
    communicationOutbox,
    communicationNotifications,
    fnrhSettings,
    fnrhStatuses,
    fnrhLogs,
    channelManager,
    channelOutbox,
    paymentConnections,
    payments,
  ] = await Promise.all([
    context.stores.inventoryStore.getProperty(context.authContext, propertyId),
    context.stores.inventoryStore.listRoomTypes(context.authContext, propertyId),
    context.stores.inventoryStore.listRooms(context.authContext, propertyId),
    context.stores.housekeepingStore
      ? context.stores.housekeepingStore.listTasks(context.authContext, propertyId).catch(() => null)
      : Promise.resolve(null),
    context.stores.guestReservationStore.listGuests(context.authContext, propertyId).catch(() => []),
    context.stores.guestReservationStore.listReservations(context.authContext, propertyId),
    context.stores.ratesStore.listRateTemplates(context.authContext, propertyId).catch(() => []),
    context.stores.ratesStore.listSeasons(context.authContext, propertyId).catch(() => []),
    context.stores.ratesStore.listRateRestrictions(context.authContext, propertyId).catch(() => []),
    context.stores.ratesStore.listRateExceptions(context.authContext, propertyId).catch(() => []),
    context.stores.ratesStore.listRateChangeHistory(context.authContext, propertyId).catch(() => []),
    context.stores.ratesStore.getRateCalendar(context.authContext, propertyId, calendarRange).catch(() => null),
    context.stores.bookingEngineStore.getSettings(propertyId).catch(() => null),
    context.stores.bookingEngineStore.getReadiness(propertyId).catch(() => null),
    context.stores.communicationAutomationStore.listTemplates(context.authContext, propertyId).catch(() => []),
    context.stores.communicationAutomationStore.listAutomationRules(context.authContext, propertyId).catch(() => []),
    context.stores.communicationAutomationStore.getAutomationStatus(context.authContext, propertyId).catch(() => null),
    context.stores.communicationAutomationStore.listOutbox(context.authContext, propertyId, 25).catch(() => []),
    context.stores.communicationAutomationStore.listNotifications(context.authContext, propertyId, 25).catch(() => []),
    context.stores.fnrhStore.getFNRHSettings(context.authContext, propertyId).catch(() => null),
    context.stores.fnrhStore.listFNRHReservationStatuses(context.authContext, propertyId, 50).catch(() => []),
    context.stores.fnrhStore.listFNRHLogs(context.authContext, propertyId, 25).catch(() => []),
    context.stores.authStore.getChannelManagerEntitlement(context.authContext, propertyId).catch(() => null),
    context.stores.channelManagerOutboxStore
      ? context.stores.channelManagerOutboxStore.listByProperty(context.authContext, propertyId, 25).catch(() => null)
      : Promise.resolve(null),
    context.stores.paymentGatewayStore
      ? context.stores.paymentGatewayStore.listConnections(context.authContext, propertyId).catch(() => null)
      : Promise.resolve(null),
    context.stores.paymentGatewayStore
      ? context.stores.paymentGatewayStore.listPayments(context.authContext, propertyId, { limit: 50 }).catch(() => null)
      : Promise.resolve(null),
  ]);
  const usersPermissions = await loadUsersPermissionsHealth(context, propertyId).catch(() => null);

  return {
    property,
    roomTypes,
    rooms,
    housekeepingTasks,
    guests,
    reservations,
    rateTemplates,
    seasons,
    rateRestrictions,
    rateExceptions,
    rateHistory,
    rateCalendar,
    bookingSettings,
    readiness,
    communicationTemplates,
    automationRules,
    automationStatus,
    communicationOutbox,
    communicationNotifications,
    fnrhSettings,
    fnrhStatuses,
    fnrhLogs,
    channelManager,
    channelOutbox,
    paymentConnections,
    payments,
    usersPermissions,
  };
};

// Per-request cache wrapper around loadPropertyCoreUncached. Every tool that
// needs the property snapshot calls THIS, so the ~26 underlying queries run
// exactly once per (request context, propertyId) and all of the request's tools
// reuse the same snapshot (same data view within a request is desirable). The
// cache is stored on the request-scoped ToolExecutionContext, so it is created
// fresh per /api/agent/chat call and is never shared across requests/tenants.
// We cache the Promise (not the value) so concurrent tools (parallelized in the
// orchestrator) all await the SAME in-flight load instead of racing 9 copies.
const loadPropertyCore = (
  context: ToolExecutionContext,
  propertyId: string,
): Promise<PropertyCore> => {
  if (!context.coreCache) {
    return loadPropertyCoreUncached(context, propertyId);
  }
  const cached = context.coreCache.get(propertyId);
  if (cached) return cached;
  const pending = loadPropertyCoreUncached(context, propertyId);
  context.coreCache.set(propertyId, pending);
  return pending;
};

const buildMissingRanges = (missingDates: string[]) => {
  const sorted = unique(missingDates).sort();
  const ranges: RateCoverageHealth["missingRanges"] = [];
  for (const date of sorted) {
    const last = ranges[ranges.length - 1];
    if (!last) {
      ranges.push({ startDate: date, endDate: date, days: 1 });
      continue;
    }
    const nextAfterLast = toIsoDate(addDays(new Date(`${last.endDate}T00:00:00.000Z`), 1));
    if (date === nextAfterLast) {
      last.endDate = date;
      last.days = daysBetween(last.startDate, last.endDate);
    } else {
      ranges.push({ startDate: date, endDate: date, days: 1 });
    }
  }
  return ranges;
};

const buildRateCoverageHealth = (
  core: Awaited<ReturnType<typeof loadPropertyCore>>,
): RateCoverageHealth => {
  if (!Array.isArray(core.rateCalendar)) {
    return {
      status: "unavailable",
      coverage: { next30Days: 0, next60Days: 0, next90Days: 0 },
      missingDates: [],
      missingRanges: [],
      affectedRoomTypes: [],
      evidence: ["Calendario de tarifas nao ficou disponivel para leitura read-only."],
      risk: "Sem leitura do calendario, o agente nao consegue confirmar cobertura futura.",
      recommendation: "Validar a store de tarifas/calendario antes de afirmar cobertura.",
    };
  }

  const today = toIsoDate(new Date());
  const cells = core.rateCalendar.filter((cell: any) => String(cell.date || "") >= today);
  const isPriced = (cell: any) => !cell.isMissingRate && cell.finalAmount !== null && cell.finalAmount !== undefined;
  const coverageFor = (days: number) => {
    const endDate = toIsoDate(addDays(new Date(`${today}T00:00:00.000Z`), days - 1));
    const windowCells = cells.filter((cell: any) => String(cell.date || "") <= endDate);
    return ratioScore(windowCells.filter(isPriced).length, windowCells.length);
  };
  const missingCells = cells.filter((cell: any) => !isPriced(cell));
  const missingDates = unique(missingCells.map((cell: any) => String(cell.date || ""))).sort();
  const missingRanges = buildMissingRanges(missingDates);
  const affectedRoomTypes = unique(
    missingCells.map((cell: any) =>
      roomTypeLabelFor(core.roomTypes, core.rooms, cell.roomTypeId, cell.roomId),
    ),
  ).slice(0, 20);
  const coverage = {
    next30Days: coverageFor(30),
    next60Days: coverageFor(60),
    next90Days: coverageFor(90),
  };
  const totalCells = cells.length;
  const pricedCells = cells.filter(isPriced).length;
  const ratesExist = core.rateTemplates.length > 0 || core.seasons.length > 0 || core.rateHistory.length > 0;
  const status: HealthStatus =
    totalCells === 0
      ? ratesExist
        ? "partially_configured"
        : "missing"
      : missingCells.length === 0 && coverage.next90Days >= 98
        ? "configured"
        : pricedCells > 0
          ? "partially_configured"
          : "missing";
  const hasGaps = status === "partially_configured" || status === "missing";

  return {
    status,
    coverage,
    missingDates: missingDates.slice(0, 30),
    missingRanges: missingRanges.slice(0, 12),
    affectedRoomTypes,
    evidence: [
      `${pricedCells}/${totalCells} celula(s) futuras com tarifa no calendario de 90 dias.`,
      `Cobertura: 30d ${coverage.next30Days}%, 60d ${coverage.next60Days}%, 90d ${coverage.next90Days}%.`,
      ratesExist
        ? "Existem tarifas/templates/temporadas ou historico cadastrados."
        : "Nao ha tarifa/template/temporada ou historico detectado.",
      missingDates.length > 0
        ? `${missingDates.length} data(s) com lacuna total ou parcial de tarifa.`
        : "Nenhuma data com lacuna de tarifa detectada na janela lida.",
    ],
    risk: hasGaps
      ? "Existem lacunas de tarifa no calendario futuro; isso pode bloquear venda direta, mapa de reservas e sincronizacao de canais."
      : "Cobertura de tarifas futura consistente na janela analisada.",
    recommendation: hasGaps
      ? "Revisar datas e categorias afetadas e preparar preenchimento de tarifas futuras com aprovacao humana."
      : "Manter revisao semanal da cobertura de tarifas dos proximos 90 dias.",
  };
};

const buildBookingEngineHealth = (
  core: Awaited<ReturnType<typeof loadPropertyCore>>,
  rateCoverage: RateCoverageHealth = buildRateCoverageHealth(core),
  roomInventoryHealth: RoomInventoryHealth = buildRoomInventory(core),
  availabilityHealth: AvailabilityCoverageHealth = buildAvailabilityHealth(core, rateCoverage, roomInventoryHealth),
  paymentsFinancialHealth: PaymentsFinancialHealth = buildPaymentsFinancial(core),
): BookingEngineReadinessHealth =>
  buildBookingEngineReadinessHealth({
    property: core.property,
    roomTypes: core.roomTypes,
    rooms: core.rooms,
    settings: core.bookingSettings,
    readiness: core.readiness,
    rateCoverage,
    roomInventoryHealth,
    availabilityHealth,
    paymentsFinancialHealth,
    paymentConnections: core.paymentConnections,
  });

const buildPaymentsFinancial = (
  core: Awaited<ReturnType<typeof loadPropertyCore>>,
): PaymentsFinancialHealth =>
  buildPaymentsFinancialHealth({
    settings: core.bookingSettings,
    reservations: core.reservations,
    paymentConnections: core.paymentConnections,
    payments: core.payments,
  });

const buildRoomInventory = (
  core: Awaited<ReturnType<typeof loadPropertyCore>>,
): RoomInventoryHealth =>
  buildRoomInventoryHealth({
    property: core.property,
    roomTypes: core.roomTypes,
    rooms: core.rooms,
    reservations: core.reservations,
    housekeepingTasks: core.housekeepingTasks,
  });

const buildAvailabilityHealth = (
  core: Awaited<ReturnType<typeof loadPropertyCore>>,
  rateCoverage: RateCoverageHealth = buildRateCoverageHealth(core),
  roomInventoryHealth: RoomInventoryHealth = buildRoomInventory(core),
): AvailabilityCoverageHealth =>
  buildAvailabilityCoverageHealth({
    property: core.property,
    roomTypes: core.roomTypes,
    rooms: core.rooms,
    reservations: core.reservations,
    rateCoverage,
    rateCalendar: core.rateCalendar,
    roomInventoryHealth,
  });

const bookingEngineStatusToHealth = (
  status: BookingEngineReadinessHealth["status"],
): HealthStatus => {
  if (status === "ready") return "configured";
  if (status === "partially_ready") return "partially_configured";
  if (status === "not_ready") return "missing";
  return "unavailable";
};

const analyzeReservations = (reservations: any[], guests: any[] = []) => {
  const today = new Date();
  const guestInitials = buildGuestInitials(guests);
  const recent = reservations
    .filter((reservation) => {
      const checkIn = asDate(reservation.checkInDate);
      return checkIn ? checkIn >= addDays(today, -30) && checkIn <= addDays(today, 1) : false;
    })
    .sort((a, b) => String(b.checkInDate).localeCompare(String(a.checkInDate)));
  const future = reservations
    .filter((reservation) => {
      const checkIn = asDate(reservation.checkInDate);
      return checkIn ? checkIn >= today : false;
    })
    .sort((a, b) => String(a.checkInDate).localeCompare(String(b.checkInDate)));
  const nextDepartures = reservations
    .filter((reservation) => {
      const checkOut = asDate(reservation.checkOutDate);
      return checkOut ? checkOut >= today && checkOut <= addDays(today, 14) : false;
    })
    .sort((a, b) => String(a.checkOutDate).localeCompare(String(b.checkOutDate)));
  const cancelled = reservations.filter((reservation) => reservation.status === "cancelled");
  const noShow = reservations.filter((reservation) => reservation.status === "no_show");
  const paymentPending = reservations.filter((reservation) =>
    ["pending", "manual_pending", "expired"].includes(String(reservation.paymentStatus || "")),
  );

  const withoutGuest = reservations.filter((reservation) => !reservation.guestId);
  const withoutRoom = reservations.filter((reservation) => !reservation.roomId || !reservation.roomTypeId);
  const incomplete = reservations.filter((reservation) => {
    const checkIn = asDate(reservation.checkInDate);
    const checkOut = asDate(reservation.checkOutDate);
    return (
      !reservation.guestId ||
      !reservation.roomId ||
      !reservation.roomTypeId ||
      !reservation.reservationCode ||
      !reservation.status ||
      !checkIn ||
      !checkOut ||
      (checkIn && checkOut && checkOut <= checkIn) ||
      reservation.totalAmount === null
    );
  });

  const inconsistencies = reservations.flatMap((reservation) => {
    const checkIn = asDate(reservation.checkInDate);
    const checkOut = asDate(reservation.checkOutDate);
    const items: string[] = [];
    if (checkIn && checkOut && checkOut <= checkIn) items.push(`${reservation.reservationCode || reservation.id}: checkout antes ou igual ao checkin.`);
    if (!reservation.roomId || !reservation.roomTypeId) items.push(`${reservation.reservationCode || reservation.id}: sem unidade ou categoria vinculada.`);
    if (!reservation.guestId) items.push(`${reservation.reservationCode || reservation.id}: sem hospede vinculado.`);
    if (reservation.totalAmount === null) items.push(`${reservation.reservationCode || reservation.id}: valor total ausente.`);
    if (checkIn && checkIn < today && ["pending", "manual_pending", "expired"].includes(String(reservation.paymentStatus))) {
      items.push(`${reservation.reservationCode || reservation.id}: pagamento pendente apos data de chegada.`);
    }
    return items;
  });

  return {
    recent,
    future,
    nextArrivals: future.slice(0, 5).map((reservation) => compactReservation(reservation, guestInitials)),
    nextDepartures: nextDepartures.slice(0, 5).map((reservation) => compactReservation(reservation, guestInitials)),
    cancelled,
    noShow,
    paymentPending,
    withoutGuest,
    withoutRoom,
    incomplete,
    inconsistencies,
    byStatus: countBy(reservations, (reservation) => reservation.status),
    byPaymentStatus: countBy(reservations, (reservation) => reservation.paymentStatus),
    bySource: countBy(reservations, (reservation) => reservation.source),
    guestInitials,
  };
};

const buildHealthAreas = (core: Awaited<ReturnType<typeof loadPropertyCore>>): HealthArea[] => {
  const activeRooms = core.rooms.filter((room: any) => room.isActive && room.status === "active").length;
  const ratesConfigured = core.rateTemplates.length > 0 || core.seasons.length > 0 || core.rateHistory.length > 0;
  const rateCoverage = buildRateCoverageHealth(core);
  const roomInventoryHealth = buildRoomInventory(core);
  const availabilityHealth = buildAvailabilityHealth(core, rateCoverage, roomInventoryHealth);
  const calendarAvailable = availabilityHealth.status !== "unavailable";
  const hasMessages = core.communicationTemplates.length > 0;
  const activeAutomations = core.automationRules.filter((rule: any) => rule.active !== false).length;
  const fnrhConfigured = Boolean(core.fnrhSettings?.enabled);
  const fnrhReady = fnrhConfigured && core.fnrhSettings?.cadasturStatus === "regular" && core.fnrhSettings?.hasApiKey;
  const channelIncluded = Boolean(core.channelManager?.included);
  const channelFailures = Array.isArray(core.channelOutbox)
    ? core.channelOutbox.filter((event: any) => ["failed", "retrying"].includes(String(event.status))).length
    : 0;
  const paymentsFinancial = buildPaymentsFinancial(core);
  const reservationsAnalysis = analyzeReservations(core.reservations, core.guests);
  const bookingEngine = buildBookingEngineHealth(core, rateCoverage, roomInventoryHealth, availabilityHealth, paymentsFinancial);

  return [
    healthArea(
      "property_profile",
      core.property.name && core.property.status && core.property.currency && core.property.timezone
        ? "configured"
        : "partially_configured",
      `Cadastro com nome, status ${core.property.status}, moeda ${core.property.currency} e timezone ${core.property.timezone}.`,
      "Cadastro incompleto reduz confiabilidade de canais, motor direto e comunicacao.",
      "Manter dados basicos, horarios e localidade revisados.",
    ),
    healthArea(
      "rooms_or_units",
      roomInventoryHealth.status === "healthy"
        ? "configured"
        : roomInventoryHealth.status === "partial" || roomInventoryHealth.status === "at_risk"
          ? "partially_configured"
          : roomInventoryHealth.status === "unavailable"
            ? "unavailable"
            : "missing",
      roomInventoryHealth.evidence.join(" "),
      roomInventoryHealth.blockingIssues[0] || roomInventoryHealth.warnings[0] || "Inventario fisico sem risco principal nesta leitura.",
      roomInventoryHealth.recommendations[0] || "Manter revisao semanal de inventario e housekeeping.",
    ),
    healthArea(
      "housekeeping",
      !roomInventoryHealth.housekeeping.available
        ? "unavailable"
        : roomInventoryHealth.housekeeping.dirtyCount === 0 &&
          roomInventoryHealth.housekeeping.maintenanceCount === 0 &&
          roomInventoryHealth.housekeeping.openTasksCount === 0
          ? "configured"
          : "partially_configured",
      `${roomInventoryHealth.housekeeping.cleanCount} limpa(s), ${roomInventoryHealth.housekeeping.dirtyCount} suja(s)/limpeza, ${roomInventoryHealth.housekeeping.maintenanceCount} manutencao/atencao, ${roomInventoryHealth.housekeeping.openTasksCount} tarefa(s) aberta(s).`,
      roomInventoryHealth.availabilityImpact[0] || "Housekeeping sem impacto principal destacado.",
      roomInventoryHealth.recommendations[0] || "Manter rotina de limpeza/manutencao alinhada ao calendario.",
    ),
    healthArea(
      "rates",
      !ratesConfigured
        ? "missing"
        : rateCoverage.status === "configured"
          ? "configured"
          : "partially_configured",
      `${core.rateTemplates.length} tarifa(s), ${core.seasons.length} temporada(s), ${core.rateHistory.length} registro(s); cobertura 90d ${rateCoverage.coverage.next90Days}%.`,
      !ratesConfigured
        ? "Sem tarifas, venda direta e analises de receita ficam limitadas."
        : rateCoverage.status === "configured"
          ? "Tarifas existem e a janela futura analisada esta coberta."
          : "Tarifas existem, mas ha lacunas no calendario futuro.",
      !ratesConfigured
        ? "Criar uma tarifa base e aplicar ao calendario."
        : rateCoverage.recommendation,
    ),
    healthArea(
      "availability",
      !calendarAvailable
        ? "unavailable"
        : availabilityHealth.status === "healthy"
          ? "configured"
          : availabilityHealth.status === "missing"
            ? "missing"
            : "partially_configured",
      calendarAvailable
        ? availabilityHealth.evidence.join(" ")
        : "Calendario de disponibilidade nao retornou dados.",
      availabilityHealth.blockingIssues[0] || availabilityHealth.warnings[0] || "Disponibilidade vendavel sem risco principal nesta leitura.",
      availabilityHealth.recommendations[0] || "Manter revisao semanal de disponibilidade vendavel.",
    ),
    healthArea(
      "booking_engine",
      bookingEngineStatusToHealth(bookingEngine.status),
      `${bookingEngine.summary} Score ${bookingEngine.score}/100; publicacao ${bookingEngine.publicStatus.publicationStatus || "unknown"}.`,
      bookingEngine.blockingIssues[0] || bookingEngine.warnings[0] || "Booking Engine sem bloqueio principal nesta leitura.",
      bookingEngine.recommendations[0] || "Manter revisao de prontidao antes de publicar venda direta.",
    ),
    healthArea(
      "reservations",
      core.reservations.length > 0 ? "configured" : "missing",
      `${core.reservations.length} reserva(s) lida(s), ${reservationsAnalysis.future.length} futura(s).`,
      reservationsAnalysis.future.length > 0 ? "Ha demanda futura visivel." : "Sem reservas futuras detectadas.",
      reservationsAnalysis.future.length > 0 ? "Acompanhar chegadas e pagamentos pendentes." : "Confirmar se a propriedade ainda nao recebe reservas pela Roomix.",
    ),
    healthArea(
      "guests",
      core.guests.length > 0 ? "configured" : "missing",
      `${core.guests.length} hospede(s) cadastrado(s).`,
      core.guests.length > 0 ? "Base de hospedes existe." : "Sem hospedes, check-in e FNRH nao tem base operacional.",
      core.guests.length > 0 ? "Manter dados obrigatorios atualizados." : "Cadastrar hospedes junto das reservas.",
    ),
    healthArea(
      "messages_or_automations",
      hasMessages && activeAutomations > 0
        ? "configured"
        : hasMessages || activeAutomations > 0
          ? "partially_configured"
          : "missing",
      `${core.communicationTemplates.length} template(s), ${activeAutomations} automacao(oes) ativa(s), ${core.communicationNotifications.length} notificacao(oes) recente(s).`,
      hasMessages || activeAutomations > 0 ? "Comunicacao ja tem base." : "Sem mensagens, o time perde automacao de jornada.",
      hasMessages && activeAutomations > 0 ? "Revisar falhas recentes do outbox." : "Ativar templates e automacoes essenciais.",
    ),
    healthArea(
      "channel_manager",
      core.channelManager === null
        ? "unavailable"
        : channelIncluded && channelFailures === 0
          ? "configured"
          : channelIncluded
            ? "partially_configured"
            : "missing",
      core.channelManager === null
        ? "Entitlement de channel manager indisponivel nesta leitura."
        : `Entitlement ${channelIncluded ? "incluido" : "nao incluido"}; ${Array.isArray(core.channelOutbox) ? core.channelOutbox.length : 0} evento(s) de outbox lido(s).`,
      channelFailures > 0 ? "Ha eventos de canal com falha/retry." : "Risco baixo se o canal nao estiver no escopo atual.",
      channelIncluded ? "Monitorar outbox e mapeamentos antes de venda em OTA." : "Validar se a conta deve contratar ou ativar canais.",
    ),
    healthArea(
      "checkin",
      core.readiness?.items?.some((item: any) => item.id === "checkin_time" && item.passed) &&
      core.readiness?.items?.some((item: any) => item.id === "checkout_time" && item.passed)
        ? "configured"
        : core.property.checkInTime && core.property.checkOutTime
          ? "partially_configured"
          : "missing",
      `Check-in ${core.property.checkInTime || "nao informado"} e check-out ${core.property.checkOutTime || "nao informado"}.`,
      "Horarios inconsistentes prejudicam reservas e mensagens pre-stay.",
      "Conferir politicas do motor direto e cadastro da propriedade.",
    ),
    healthArea(
      "fnrh",
      fnrhReady ? "configured" : fnrhConfigured ? "partially_configured" : "missing",
      fnrhConfigured
        ? `FNRH habilitado em ${core.fnrhSettings?.environment}; Cadastur ${core.fnrhSettings?.cadasturStatus}.`
        : "FNRH digital nao habilitado.",
      fnrhReady ? "Baixo risco de configuracao FNRH." : "FNRH incompleto pode bloquear conformidade operacional.",
      fnrhReady ? "Acompanhar status e logs de envio." : "Completar Cadastur, credencial e responsavel antes de automacao.",
    ),
    healthArea(
      "payments",
      paymentsFinancial.status === "unavailable"
        ? "unavailable"
        : paymentsFinancial.status === "healthy"
          ? "configured"
          : paymentsFinancial.status === "partial" || paymentsFinancial.status === "at_risk"
            ? "partially_configured"
            : "missing",
      `${paymentsFinancial.summary} Checkout ${paymentsFinancial.checkoutReadiness.status}; score ${paymentsFinancial.checkoutReadiness.score}/100.`,
      paymentsFinancial.blockingIssues[0] ||
        paymentsFinancial.warnings[0] ||
        "Pagamentos sem risco principal nesta leitura.",
      paymentsFinancial.recommendations[0] || "Manter pagamentos e checkout revisados.",
    ),
    healthArea(
      "users_permissions",
      core.usersPermissions?.status || "unavailable",
      core.usersPermissions
        ? `${core.usersPermissions.activeUsersCount} usuario(s) ativo(s); roles: ${core.usersPermissions.roles.map((role) => `${role.role}:${role.activeUsersCount}`).join(", ") || "nenhuma"}.`
        : "Leitura read-only de usuarios/permissoes indisponivel.",
      core.usersPermissions?.risks[0] || "Sem leitura de usuarios/permissoes, a auditoria operacional fica incompleta.",
      core.usersPermissions?.recommendations[0] || "Validar store read-only de usuarios vinculados.",
    ),
  ];
};

const buildUsageScore = (core: Awaited<ReturnType<typeof loadPropertyCore>>) => {
  const activeRooms = core.rooms.filter((room: any) => room.isActive && room.status === "active").length;
  const recent = analyzeReservations(core.reservations, core.guests).recent;
  const future = analyzeReservations(core.reservations, core.guests).future;
  const rateCoverage = buildRateCoverageHealth(core);
  const roomInventoryHealth = buildRoomInventory(core);
  const availabilityHealth = buildAvailabilityHealth(core, rateCoverage, roomInventoryHealth);
  const activeAutomations = core.automationRules.filter((rule: any) => rule.active !== false).length;
  const outboxActivity = core.communicationOutbox.length + core.communicationNotifications.length;
  const channelActivity = Array.isArray(core.channelOutbox) ? core.channelOutbox.length : null;
  const paymentActivity = Array.isArray(core.payments) ? core.payments.length : null;
  const paymentsFinancial = buildPaymentsFinancial(core);
  const bookingEngine = buildBookingEngineHealth(core, rateCoverage, roomInventoryHealth, availabilityHealth, paymentsFinancial);

  const setupComponents: ScoreComponent[] = [
    {
      key: "property_profile",
      category: "setup",
      available: true,
      score: core.property.name && core.property.status && core.property.currency && core.property.timezone ? 100 : 50,
      evidence: "Cadastro basico da propriedade.",
      goodSignal: "Cadastro basico da propriedade esta presente.",
      riskSignal: "Cadastro basico incompleto.",
      recommendation: "Conferir nome, status, moeda, timezone e horarios.",
    },
    {
      key: "rooms_or_units",
      category: "setup",
      available: true,
      score:
        roomInventoryHealth.status === "healthy"
          ? 100
          : roomInventoryHealth.status === "partial"
            ? 70
            : roomInventoryHealth.status === "at_risk"
              ? 35
              : roomInventoryHealth.status === "missing"
                ? 0
                : 45,
      evidence: `${roomInventoryHealth.inventory.activeRoomsCount} unidade(s) ativa(s), ${roomInventoryHealth.housekeeping.cleanCount} limpa(s), ${roomInventoryHealth.housekeeping.maintenanceCount} manutencao/atencao.`,
      goodSignal: roomInventoryHealth.goodSignals[0] || "Inventario de unidades esta cadastrado.",
      riskSignal: roomInventoryHealth.blockingIssues[0] || roomInventoryHealth.warnings[0] || "Sem unidades/quartos ativos.",
      recommendation: roomInventoryHealth.recommendations[0] || "Completar categorias e unidades.",
    },
    {
      key: "rates",
      category: "setup",
      available: true,
      score:
        rateCoverage.status === "configured"
          ? 100
          : rateCoverage.status === "partially_configured"
            ? 65
            : core.rateTemplates.length > 0 || core.seasons.length > 0
              ? 45
              : core.rateHistory.length > 0
                ? 35
                : 0,
      evidence: `${core.rateTemplates.length} tarifa(s), ${core.seasons.length} temporada(s); cobertura 90d ${rateCoverage.coverage.next90Days}%.`,
      goodSignal:
        rateCoverage.status === "configured"
          ? "Tarifas existem e cobrem a janela futura analisada."
          : "Tarifas ou temporadas configuradas.",
      riskSignal:
        rateCoverage.status === "partially_configured"
          ? "Tarifas existem, mas ha lacunas nos proximos 90 dias."
          : "Sem tarifa base ou temporada cadastrada.",
      recommendation: rateCoverage.recommendation,
    },
    {
      key: "availability",
      category: "setup",
      available: availabilityHealth.status !== "unavailable",
      score:
        availabilityHealth.status === "healthy"
          ? 100
          : availabilityHealth.status === "partial"
            ? Math.max(50, availabilityHealth.coverage.next90Days)
            : availabilityHealth.status === "at_risk"
              ? Math.min(55, availabilityHealth.coverage.next90Days)
              : 0,
      evidence:
        availabilityHealth.status !== "unavailable"
          ? `Disponibilidade vendavel 30d ${availabilityHealth.coverage.next30Days}%, 60d ${availabilityHealth.coverage.next60Days}%, 90d ${availabilityHealth.coverage.next90Days}%.`
          : "Calendario de disponibilidade indisponivel.",
      goodSignal: "Calendario futuro tem datas vendaveis.",
      riskSignal: availabilityHealth.blockingIssues[0] || availabilityHealth.warnings[0] || "Calendario futuro tem lacunas de disponibilidade vendavel.",
      missingData: availabilityHealth.status !== "unavailable" ? undefined : "availability",
      recommendation: availabilityHealth.recommendations[0] || "Revisar disponibilidade futura.",
    },
    {
      key: "booking_engine",
      category: "setup",
      available: bookingEngine.status !== "unavailable",
      score: bookingEngine.score,
      evidence: `${bookingEngine.summary} Publicacao ${bookingEngine.publicStatus.publicationStatus || "unknown"}.`,
      goodSignal: bookingEngine.status === "ready"
        ? "Booking Engine pronta para venda direta."
        : bookingEngine.goodSignals[0] || "Booking Engine tem configuracoes lidas.",
      riskSignal: bookingEngine.blockingIssues[0] || bookingEngine.warnings[0] || "Booking Engine precisa de revisao antes de publicar.",
      missingData: bookingEngine.status === "unavailable" ? "booking_engine" : undefined,
      recommendation: bookingEngine.recommendations[0] || "Revisar readiness do Booking Engine.",
    },
    {
      key: "messages_or_automations",
      category: "setup",
      available: true,
      score: core.communicationTemplates.length > 0 && activeAutomations > 0 ? 100 : core.communicationTemplates.length > 0 || activeAutomations > 0 ? 60 : 0,
      evidence: `${core.communicationTemplates.length} template(s), ${activeAutomations} automacao(oes) ativa(s).`,
      goodSignal: "Mensagens ou automacoes existem.",
      riskSignal: "Sem automacoes de comunicacao configuradas.",
      recommendation: "Ativar mensagens de reserva, pagamento e check-in.",
    },
    {
      key: "fnrh",
      category: "setup",
      available: core.fnrhSettings !== null,
      score: core.fnrhSettings?.enabled
        ? core.fnrhSettings.cadasturStatus === "regular" && core.fnrhSettings.hasApiKey
          ? 100
          : 60
        : 0,
      evidence: core.fnrhSettings ? `FNRH ${core.fnrhSettings.enabled ? "habilitado" : "desabilitado"}.` : "FNRH indisponivel.",
      goodSignal: "FNRH digital esta habilitado.",
      riskSignal: "FNRH digital nao esta pronto.",
      missingData: core.fnrhSettings ? undefined : "fnrh",
      recommendation: "Completar configuracao FNRH antes de automacao.",
    },
    {
      key: "channel_manager",
      category: "setup",
      available: core.channelManager !== null,
      score: core.channelManager?.included ? 100 : 0,
      evidence: core.channelManager ? `Channel manager ${core.channelManager.included ? "incluido" : "nao incluido"}.` : "Entitlement indisponivel.",
      goodSignal: "Channel manager esta no escopo da propriedade.",
      riskSignal: "Channel manager nao esta ativo/incluido.",
      missingData: core.channelManager ? undefined : "channel_manager",
      recommendation: "Validar necessidade de canais/OTAs antes de ativar sincronizacao.",
    },
    {
      key: "payments",
      category: "setup",
      available: paymentsFinancial.status !== "unavailable",
      score: paymentsFinancial.checkoutReadiness.score,
      evidence: `${paymentsFinancial.summary} Checkout ${paymentsFinancial.checkoutReadiness.status}.`,
      goodSignal: paymentsFinancial.goodSignals[0] || "Pagamentos/checkout possuem sinais configurados.",
      riskSignal: paymentsFinancial.blockingIssues[0] || paymentsFinancial.warnings[0] || "Pagamentos/checkout precisam de revisao.",
      missingData: paymentsFinancial.status !== "unavailable" ? undefined : "payments",
      recommendation: paymentsFinancial.recommendations[0] || "Configurar gateway ou manter processo manual claro.",
    },
    {
      key: "users_permissions",
      category: "setup",
      available: core.usersPermissions !== null,
      score: core.usersPermissions
        ? core.usersPermissions.status === "configured"
          ? 100
          : core.usersPermissions.status === "partially_configured"
            ? 65
            : 0
        : 0,
      evidence: core.usersPermissions
        ? `${core.usersPermissions.activeUsersCount} usuario(s) ativo(s) e ${core.usersPermissions.risks.length} risco(s) de permissao.`
        : "Usuarios/permissoes indisponiveis.",
      goodSignal: "Usuarios e permissoes da propriedade foram lidos com escopo validado.",
      riskSignal: core.usersPermissions?.risks[0] || "Usuarios/permissoes sem leitura confirmada.",
      missingData: core.usersPermissions ? undefined : "users_permissions",
      recommendation: core.usersPermissions?.recommendations[0] || "Validar responsavel operacional e permissoes da propriedade.",
    },
  ];

  const usageComponents: ScoreComponent[] = [
    {
      key: "recent_reservations",
      category: "usage",
      available: true,
      score: recent.length >= 5 ? 100 : recent.length > 0 ? 60 : 0,
      evidence: `${recent.length} reserva(s) recentes.`,
      goodSignal: "Ha reservas recentes registradas.",
      riskSignal: "Sem reservas recentes.",
      recommendation: "Validar se reservas estao entrando pela Roomix.",
    },
    {
      key: "future_reservations",
      category: "usage",
      available: true,
      score: future.length >= 5 ? 100 : future.length > 0 ? 70 : 0,
      evidence: `${future.length} reserva(s) futura(s).`,
      goodSignal: "Ha reservas futuras para acompanhamento.",
      riskSignal: "Sem reservas futuras detectadas.",
      recommendation: "Revisar funil de venda, canais e disponibilidade.",
    },
    {
      key: "automation_activity",
      category: "usage",
      available: true,
      score: outboxActivity >= 10 ? 100 : outboxActivity > 0 ? 60 : activeAutomations > 0 ? 40 : 0,
      evidence: `${outboxActivity} item(ns) recentes entre outbox/notificacoes.`,
      goodSignal: "Ha uso recente de comunicacoes.",
      riskSignal: "Sem atividade recente de comunicacao automatizada.",
      recommendation: "Acompanhar outbox e ativar eventos essenciais.",
    },
    {
      key: "rates_activity",
      category: "usage",
      available: true,
      score: core.rateHistory.length > 0 ? 100 : core.rateTemplates.length > 0 ? 60 : 0,
      evidence: `${core.rateHistory.length} registro(s) de historico de tarifas.`,
      goodSignal: "Historico de tarifas mostra uso operacional.",
      riskSignal: "Sem historico recente de tarifas.",
      recommendation: "Usar historico de tarifas para validar mudancas.",
    },
    {
      key: "channel_activity",
      category: "usage",
      available: channelActivity !== null,
      score: channelActivity === null ? 0 : channelActivity > 0 ? 100 : core.channelManager?.included ? 40 : 0,
      evidence: channelActivity === null ? "Outbox de canais indisponivel." : `${channelActivity} evento(s) de channel manager.`,
      goodSignal: "Ha eventos de channel manager para acompanhar.",
      riskSignal: "Sem atividade de channel manager.",
      missingData: channelActivity === null ? "channel_manager_outbox" : undefined,
      recommendation: "Validar integracao de canais antes de ampliar distribuicao.",
    },
    {
      key: "payment_activity",
      category: "usage",
      available: paymentActivity !== null,
      score: paymentActivity === null ? 0 : paymentActivity > 0 ? 100 : hasConnectedPaymentGateway(core.paymentConnections) ? 40 : 0,
      evidence: paymentActivity === null ? "Pagamentos indisponiveis." : `${paymentActivity} pagamento(s) lido(s).`,
      goodSignal: "Ha registros de pagamento para acompanhamento.",
      riskSignal: "Sem atividade de pagamentos integrada.",
      missingData: paymentActivity === null ? "payments" : undefined,
      recommendation: "Acompanhar pendencias de pagamento e falhas de webhook.",
    },
  ];

  const setupScore = weightedAverage(setupComponents);
  const usageScore = weightedAverage(usageComponents);
  const analysis = analyzeReservations(core.reservations, core.guests);
  const riskSignals = unique([
    activeRooms === 0 ? "Sem quartos/unidades ativos." : "",
    ...(roomInventoryHealth.status === "healthy"
      ? []
      : [...roomInventoryHealth.blockingIssues, ...roomInventoryHealth.warnings].slice(0, 4)),
    analysis.future.length === 0 ? "Sem reservas futuras detectadas." : "",
    rateCoverage.status === "missing"
      ? "Sem cobertura de tarifas futuras suficiente."
      : rateCoverage.status === "partially_configured"
        ? "Tarifas existem, mas ha lacunas futuras no calendario."
        : "",
    availabilityHealth.status === "at_risk"
      ? availabilityHealth.blockingIssues[0] || "Disponibilidade futura em risco."
      : availabilityHealth.status === "partial"
        ? availabilityHealth.warnings[0] || "Disponibilidade vendavel parcial nos proximos 90 dias."
        : availabilityHealth.status === "missing"
          ? "Sem disponibilidade vendavel futura suficiente."
          : "",
    core.channelManager?.included && Array.isArray(core.channelOutbox) && core.channelOutbox.some((event: any) => ["failed", "retrying"].includes(String(event.status)))
      ? "Eventos do channel manager com falha ou retry."
      : "",
    analysis.inconsistencies.length > 0 ? "Reservas com inconsistencias operacionais." : "",
    core.fnrhSettings?.enabled && core.fnrhSettings.cadasturStatus !== "regular" ? "FNRH habilitado sem Cadastur regular." : "",
    ...(paymentsFinancial.status === "healthy"
      ? []
      : [...paymentsFinancial.blockingIssues, ...paymentsFinancial.warnings].slice(0, 4)),
    bookingEngine.status === "not_ready"
      ? bookingEngine.blockingIssues[0] || "Booking Engine nao esta pronto para venda direta."
      : bookingEngine.status === "partially_ready"
        ? bookingEngine.warnings[0] || "Booking Engine parcialmente pronto para venda direta."
        : "",
    ...(core.usersPermissions?.risks || []),
  ]);
  const riskPenalty = Math.min(90, riskSignals.length * 15);
  const riskScore = clamp(100 - riskPenalty);
  const overallScore = clamp(setupScore * 0.45 + usageScore * 0.35 + riskScore * 0.2);
  const level =
    overallScore < 40 ? "critical" : overallScore < 65 ? "attention" : overallScore < 85 ? "healthy" : "excellent";
  const goodSignals = unique([
    ...setupComponents.filter((item) => item.score >= 80).map((item) => item.goodSignal || ""),
    ...usageComponents.filter((item) => item.score >= 70).map((item) => item.goodSignal || ""),
  ]);
  const missingData = unique([
    ...setupComponents.map((item) => item.missingData || ""),
    ...usageComponents.map((item) => item.missingData || ""),
    "user_activity",
  ]);
  const recommendations = unique([
    ...setupComponents.filter((item) => item.score < 80 && item.available).map((item) => item.recommendation || ""),
    ...usageComponents.filter((item) => item.score < 70 && item.available).map((item) => item.recommendation || ""),
    riskSignals.length > 0 ? "Resolver riscos operacionais antes de liberar automacoes mais avancadas." : "",
  ]).slice(0, 8);

  return {
    overallScore,
    setupScore,
    usageScore,
    riskScore,
    level,
    goodSignals,
    riskSignals,
    missingData,
    recommendations,
    components: [...setupComponents, ...usageComponents],
  };
};

export const getPropertyOverview = async (
  context: ToolExecutionContext,
  propertyId: string,
): Promise<AgentToolResult> =>
  runTool(context, "getPropertyOverview", { propertyId }, async () => {
    const core = await loadPropertyCore(context, propertyId);
    const reservationHealth = analyzeReservations(core.reservations, core.guests);
    const areas = buildHealthAreas(core);
    const score = buildUsageScore(core);
    const rateCoverage = buildRateCoverageHealth(core);
    const roomInventoryHealth = buildRoomInventory(core);
    const availabilityHealth = buildAvailabilityHealth(core, rateCoverage, roomInventoryHealth);
    const paymentsFinancial = buildPaymentsFinancial(core);
    const bookingEngine = buildBookingEngineHealth(core, rateCoverage, roomInventoryHealth, availabilityHealth, paymentsFinancial);
    const activeRooms = core.rooms.filter((room: any) => room.isActive && room.status === "active").length;
    const maintenanceRooms = core.rooms.filter((room: any) => room.maintenanceStatus !== "ok" || room.status === "maintenance").length;
    const activeAutomations = core.automationRules.filter((rule: any) => rule.active !== false).length;
    const pendingItems = unique([
      ...areas
        .filter((area) => area.status === "missing" || area.status === "partially_configured")
        .map((area) => `${area.area}: ${area.recommendation}`),
      rateCoverage.status === "partially_configured" || rateCoverage.status === "missing"
        ? `rates_coverage: ${rateCoverage.recommendation}`
        : "",
      availabilityHealth.status === "partial" || availabilityHealth.status === "at_risk" || availabilityHealth.status === "missing"
        ? `availability: ${availabilityHealth.recommendations[0] || availabilityHealth.summary}`
        : "",
      roomInventoryHealth.status === "partial" || roomInventoryHealth.status === "at_risk" || roomInventoryHealth.status === "missing"
        ? `rooms_units: ${roomInventoryHealth.recommendations[0] || roomInventoryHealth.summary}`
        : "",
      bookingEngine.status !== "ready" && bookingEngine.status !== "unavailable"
        ? `booking_engine: ${bookingEngine.recommendations[0] || bookingEngine.summary}`
        : "",
      paymentsFinancial.status !== "healthy" && paymentsFinancial.status !== "unavailable"
        ? `payments: ${paymentsFinancial.recommendations[0] || paymentsFinancial.summary}`
        : "",
      ...reservationHealth.inconsistencies.slice(0, 5),
    ]).slice(0, 12);
    const goodPoints = unique([
      core.property.status === "active" ? "Propriedade ativa no cadastro." : "",
      activeRooms > 0 ? `${activeRooms} unidade(s) ativa(s) para operacao.` : "",
      roomInventoryHealth.status === "healthy"
        ? "Inventario e housekeeping sem bloqueio operacional destacado."
        : roomInventoryHealth.goodSignals[0] || "",
      availabilityHealth.status === "healthy"
        ? "Disponibilidade vendavel saudavel nos proximos 90 dias."
        : availabilityHealth.goodSignals[0] || "",
      reservationHealth.future.length > 0 ? `${reservationHealth.future.length} reserva(s) futura(s) para acompanhamento.` : "",
      rateCoverage.status === "configured"
        ? "Tarifas cadastradas com cobertura completa na janela futura analisada."
        : core.rateTemplates.length > 0
          ? "Tarifas cadastradas, mas cobertura futura precisa de revisao."
          : "",
      activeAutomations > 0 ? "Automacoes de comunicacao ativas." : "",
      core.fnrhSettings?.enabled ? "FNRH digital habilitado." : "",
      paymentsFinancial.status === "healthy"
        ? "Pagamentos e checkout direto saudaveis."
        : paymentsFinancial.goodSignals[0] || "",
      bookingEngine.status === "ready"
        ? "Booking Engine pronta para venda direta."
        : bookingEngine.goodSignals[0] || "",
      core.usersPermissions?.status === "configured"
        ? `Usuarios/permissoes configurados: ${core.usersPermissions.activeUsersCount} usuario(s) ativo(s).`
        : "",
    ]);

    return {
      toolName: "getPropertyOverview",
      title: "Visao geral da propriedade",
      status: score.level === "critical" || score.level === "attention" ? "warning" : "ok",
      summary: `${core.property.name} tem ${activeRooms} unidade(s) ativa(s), ${reservationHealth.future.length} reserva(s) futura(s) e score operacional ${score.overallScore}/100.`,
      data: sanitizeForAgent({
        identification: {
          id: core.property.id,
          name: core.property.name,
          code: core.property.code,
          status: core.property.status,
          timezone: core.property.timezone,
          currency: core.property.currency,
          locale: core.property.locale,
          checkInTime: core.property.checkInTime,
          checkOutTime: core.property.checkOutTime,
          planTier: core.property.planTier,
        },
        account: {
          organizationId: core.property.organizationId,
          workspaceId: core.property.workspaceId,
        },
        users: core.usersPermissions || {
          status: "unavailable",
          evidence: ["Leitura read-only de usuarios/permissoes indisponivel."],
        },
        inventory: {
          roomTypes: core.roomTypes.length,
          rooms: core.rooms.length,
          activeRooms,
          maintenanceRooms,
          byStatus: countBy(core.rooms, (room: any) => room.status),
        },
        roomInventory: roomInventoryHealth,
        reservations: {
          recentCount: reservationHealth.recent.length,
          futureCount: reservationHealth.future.length,
          nextArrivals: reservationHealth.nextArrivals,
          nextDepartures: reservationHealth.nextDepartures,
          byStatus: reservationHealth.byStatus,
          byPaymentStatus: reservationHealth.byPaymentStatus,
          bySource: reservationHealth.bySource,
        },
        rateCoverage,
        availability: availabilityHealth,
        bookingEngine,
        checkin: areas.find((area) => area.area === "checkin"),
        fnrh: {
          settings: safeFnrhSettings(core.fnrhSettings),
          statusCounts: statusCounts(core.fnrhStatuses, "status"),
        },
        channelManager: {
          entitlement: core.channelManager,
          outboxStatusCounts: statusCounts(core.channelOutbox, "status"),
          recentEvents: safeChannelOutbox(core.channelOutbox),
        },
        messagesOrAutomations: {
          templates: core.communicationTemplates.length,
          automationRules: core.automationRules.length,
          activeAutomationRules: activeAutomations,
          automationStatus: core.automationStatus,
          outboxStatusCounts: statusCounts(core.communicationOutbox, "status"),
          notifications: core.communicationNotifications.length,
        },
        financial: {
          ...paymentsFinancial,
        },
        pendingItems,
        goodPoints,
      }),
      goodPoints,
      pendingItems,
      riskSignals: score.riskSignals,
      missingData: score.missingData,
      recommendations: score.recommendations,
      nextBestStep:
        pendingItems[0] ||
        "Manter acompanhamento semanal de reservas, tarifas, mensagens e logs operacionais.",
    };
  });

export const getPropertyUsageScore = async (
  context: ToolExecutionContext,
  propertyId: string,
): Promise<AgentToolResult> =>
  runTool(context, "getPropertyUsageScore", { propertyId }, async () => {
    const core = await loadPropertyCore(context, propertyId);
    const score = buildUsageScore(core);

    return {
      toolName: "getPropertyUsageScore",
      title: "Score operacional",
      status: score.level === "critical" || score.level === "attention" ? "warning" : "ok",
      summary: `Score operacional ${score.overallScore}/100 (${score.level}).`,
      data: sanitizeForAgent({
        overallScore: score.overallScore,
        setupScore: score.setupScore,
        usageScore: score.usageScore,
        riskScore: score.riskScore,
        level: score.level,
        goodSignals: score.goodSignals,
        riskSignals: score.riskSignals,
        missingData: score.missingData,
        recommendations: score.recommendations,
        components: score.components.map((component) => ({
          key: component.key,
          category: component.category,
          available: component.available,
          score: component.score,
          evidence: component.evidence,
        })),
      }),
      goodPoints: score.goodSignals,
      pendingItems: score.riskSignals,
      riskSignals: score.riskSignals,
      missingData: score.missingData,
      recommendations: score.recommendations,
      nextBestStep: score.recommendations[0] || "Manter rotina de revisao operacional.",
    };
  });

export const getRateCoverageHealth = async (
  context: ToolExecutionContext,
  propertyId: string,
): Promise<AgentToolResult> =>
  runTool(context, "getRateCoverageHealth", { propertyId }, async () => {
    const core = await loadPropertyCore(context, propertyId);
    const coverage = buildRateCoverageHealth(core);
    const hasGaps = coverage.status === "missing" || coverage.status === "partially_configured";
    const gapSummary =
      coverage.missingRanges.length > 0
        ? `${coverage.missingRanges.length} periodo(s) com lacuna; primeira lacuna ${coverage.missingRanges[0].startDate} a ${coverage.missingRanges[0].endDate}.`
        : "Sem periodo consecutivo de lacuna detectado.";

    return {
      toolName: "getRateCoverageHealth",
      title: "Cobertura de tarifas",
      status: coverage.status === "configured" ? "ok" : "warning",
      summary:
        coverage.status === "unavailable"
          ? "Cobertura de tarifas indisponivel nesta leitura."
          : `Cobertura de tarifas: 30d ${coverage.coverage.next30Days}%, 60d ${coverage.coverage.next60Days}%, 90d ${coverage.coverage.next90Days}%. ${gapSummary}`,
      data: sanitizeForAgent(coverage),
      goodPoints: coverage.status === "configured" ? ["Tarifas completas para a janela futura analisada."] : [],
      pendingItems: hasGaps
        ? [
            `Cobertura 90d em ${coverage.coverage.next90Days}%.`,
            coverage.missingDates.length > 0
              ? `${coverage.missingDates.length} data(s) exibidas com lacuna de tarifa.`
              : "Calendario nao confirmou cobertura suficiente.",
            coverage.affectedRoomTypes.length > 0
              ? `Categorias/unidades afetadas: ${coverage.affectedRoomTypes.slice(0, 5).join(", ")}.`
              : "",
          ].filter(Boolean)
        : [],
      riskSignals: hasGaps ? [coverage.risk] : [],
      missingData: coverage.status === "unavailable" ? ["rate_calendar"] : [],
      recommendations: [coverage.recommendation],
      nextBestStep: coverage.recommendation,
    };
  });

export const getRoomInventoryHealth = async (
  context: ToolExecutionContext,
  propertyId: string,
): Promise<AgentToolResult> =>
  runTool(context, "getRoomInventoryHealth", { propertyId }, async () => {
    const core = await loadPropertyCore(context, propertyId);
    const health = buildRoomInventory(core);
    const isInternal = context.authContext.securityRole === "SUPER_ADMIN_ROOMIX";
    const priority =
      health.status === "at_risk" || health.blockingIssues.length > 0
        ? "high"
        : health.status === "missing" || health.status === "partial" || health.warnings.length > 0
          ? "medium"
          : "low";
    const savedRecommendation =
      isInternal && priority !== "low" && context.stores.recommendationsStore
        ? await context.stores.recommendationsStore.upsertAgentRecommendation({
            context: context.authContext,
            propertyId,
            sourceAgent: context.agentCode,
            sourceTool: "getRoomInventoryHealth",
            sourceRunId: context.runId,
            type: health.status === "at_risk" ? "operational_health" : "configuration",
            priority,
            title:
              health.reservationAssignmentRisks.length > 0
                ? "Revisar inventario e atribuicao de reservas"
                : "Revisar inventario e housekeeping",
            summary: health.summary,
            reason: health.blockingIssues[0] || health.warnings[0] || "Inventario operacional precisa de revisao.",
            recommendedAction: health.recommendations[0] || "Revisar quartos, categorias, housekeeping e manutencao.",
            trainingTopics: ["Inventario de quartos", "Housekeeping", "Mapa de reservas"],
            automationOpportunities:
              health.status === "healthy"
                ? ["Monitorar inventario operacional em rotina semanal."]
                : ["Preparar checklist de inventario e housekeeping para operacao."],
            detectedRisks: [...health.blockingIssues, ...health.warnings, ...health.reservationAssignmentRisks],
            evidence: {
              status: health.status,
              inventory: health.inventory,
              housekeeping: health.housekeeping,
              reservationAssignmentRisks: health.reservationAssignmentRisks.slice(0, 10),
              missingData: health.missingData,
            },
          })
        : null;

    return {
      toolName: "getRoomInventoryHealth",
      title: "Inventario e housekeeping",
      status: health.status === "healthy" ? "ok" : "warning",
      summary: health.summary,
      data: sanitizeForAgent({
        ...health,
        recommendationId: savedRecommendation?.id,
        recommendationStatus: savedRecommendation?.status,
      }),
      goodPoints: health.goodSignals,
      pendingItems: [...health.blockingIssues, ...health.warnings].slice(0, 12),
      riskSignals: [
        ...health.blockingIssues,
        ...health.warnings,
        ...health.reservationAssignmentRisks,
        ...health.availabilityImpact,
        ...health.bookingEngineImpact,
      ],
      missingData: health.missingData,
      recommendations: health.recommendations,
      nextBestStep:
        health.blockingIssues[0] ||
        health.recommendations[0] ||
        "Manter revisao semanal de inventario, housekeeping e atribuicao de reservas.",
    };
  });

export const getAvailabilityCoverageHealth = async (
  context: ToolExecutionContext,
  propertyId: string,
): Promise<AgentToolResult> =>
  runTool(context, "getAvailabilityCoverageHealth", { propertyId }, async () => {
    const core = await loadPropertyCore(context, propertyId);
    const rateCoverage = buildRateCoverageHealth(core);
    const roomInventoryHealth = buildRoomInventory(core);
    const health = buildAvailabilityHealth(core, rateCoverage, roomInventoryHealth);
    const isInternal = context.authContext.securityRole === "SUPER_ADMIN_ROOMIX";
    const priority =
      health.status === "at_risk" || health.blockingIssues.length > 0
        ? "high"
        : health.status === "missing" || health.status === "partial" || health.warnings.length > 0
          ? "medium"
          : "low";
    const savedRecommendation =
      isInternal && priority !== "low" && context.stores.recommendationsStore
        ? await context.stores.recommendationsStore.upsertAgentRecommendation({
            context: context.authContext,
            propertyId,
            sourceAgent: context.agentCode,
            sourceTool: "getAvailabilityCoverageHealth",
            sourceRunId: context.runId,
            type: health.status === "at_risk" ? "operational_health" : "configuration",
            priority,
            title:
              health.overbookingRisks.length > 0 || health.reservationConflicts.length > 0
                ? "Revisar risco de overbooking no calendario"
                : "Corrigir lacunas de disponibilidade",
            summary: health.summary,
            reason: health.blockingIssues[0] || health.warnings[0] || "Disponibilidade futura precisa de revisao.",
            recommendedAction: health.recommendations[0] || "Revisar calendario vendavel dos proximos 90 dias.",
            trainingTopics: ["Disponibilidade e calendario", "Tarifas e reservas", "Booking Engine"],
            automationOpportunities: health.status === "healthy"
              ? ["Monitorar disponibilidade futura em rotina semanal."]
              : ["Preparar checklist de cobertura vendavel para os proximos 90 dias."],
            detectedRisks: [...health.blockingIssues, ...health.warnings],
            evidence: {
              status: health.status,
              coverage: health.coverage,
              inventory: health.inventory,
              missingDates: health.missingDates.slice(0, 10),
              overbookingRisks: health.overbookingRisks.slice(0, 10),
              reservationConflicts: health.reservationConflicts.slice(0, 10),
              missingData: health.missingData,
            },
          })
        : null;

    return {
      toolName: "getAvailabilityCoverageHealth",
      title: "Disponibilidade e calendario",
      status: health.status === "healthy" ? "ok" : "warning",
      summary: health.summary,
      data: sanitizeForAgent({
        ...health,
        recommendationId: savedRecommendation?.id,
        recommendationStatus: savedRecommendation?.status,
      }),
      goodPoints: health.goodSignals,
      pendingItems: [...health.blockingIssues, ...health.warnings].slice(0, 12),
      riskSignals: [...health.blockingIssues, ...health.warnings, ...health.bookingEngineImpact],
      missingData: health.missingData,
      recommendations: health.recommendations,
      nextBestStep:
        health.blockingIssues[0] ||
        health.recommendations[0] ||
        "Manter revisao semanal de disponibilidade, tarifas e reservas.",
    };
  });

export const getBookingEngineReadinessHealth = async (
  context: ToolExecutionContext,
  propertyId: string,
): Promise<AgentToolResult> =>
  runTool(context, "getBookingEngineReadinessHealth", { propertyId }, async () => {
    const core = await loadPropertyCore(context, propertyId);
    const rateCoverage = buildRateCoverageHealth(core);
    const roomInventoryHealth = buildRoomInventory(core);
    const availabilityHealth = buildAvailabilityHealth(core, rateCoverage, roomInventoryHealth);
    const health = buildBookingEngineHealth(core, rateCoverage, roomInventoryHealth, availabilityHealth);
    const isInternal = context.authContext.securityRole === "SUPER_ADMIN_ROOMIX";
    const priority =
      health.status === "not_ready" || health.blockingIssues.length > 0
        ? "high"
        : health.status === "partially_ready" || health.warnings.length > 0
          ? "medium"
          : "low";
    const savedRecommendation =
      isInternal && priority !== "low" && context.stores.recommendationsStore
        ? await context.stores.recommendationsStore.upsertAgentRecommendation({
            context: context.authContext,
            propertyId,
            sourceAgent: context.agentCode,
            sourceTool: "getBookingEngineReadinessHealth",
            sourceRunId: context.runId,
            type: health.status === "not_ready" ? "configuration" : "operational_health",
            priority,
            title: "Completar Booking Engine antes de vender direto",
            summary: health.summary,
            reason: health.blockingIssues[0] || health.warnings[0] || "Booking Engine precisa de revisao antes de venda direta.",
            recommendedAction: health.recommendations[0] || "Revisar requisitos pendentes do Booking Engine.",
            trainingTopics: ["Booking Engine", "Tarifas e disponibilidade", "Politicas comerciais"],
            automationOpportunities: health.status === "ready"
              ? ["Monitorar prontidao do motor antes de campanhas."]
              : ["Preparar checklist de configuracao do motor de reservas."],
            detectedRisks: [...health.blockingIssues, ...health.warnings],
            evidence: {
              status: health.status,
              score: health.score,
              publicStatus: health.publicStatus,
              requirements: health.requirements.map((item) => ({
                key: item.key,
                status: item.status,
                evidence: item.evidence.slice(0, 3),
              })),
              missingData: health.missingData,
            },
          })
        : null;

    return {
      toolName: "getBookingEngineReadinessHealth",
      title: "Booking Engine readiness",
      status: health.status === "ready" ? "ok" : "warning",
      summary: `${health.summary} Score ${health.score}/100.`,
      data: sanitizeForAgent({
        ...health,
        recommendationId: savedRecommendation?.id,
        recommendationStatus: savedRecommendation?.status,
      }),
      goodPoints: health.goodSignals,
      pendingItems: health.blockingIssues.length > 0 ? health.blockingIssues : health.warnings,
      riskSignals: [...health.blockingIssues, ...health.warnings],
      missingData: health.missingData,
      recommendations: health.recommendations,
      nextBestStep: health.blockingIssues[0] || health.recommendations[0] || "Manter readiness da Booking Engine em revisao.",
    };
  });

export const getPaymentsFinancialHealth = async (
  context: ToolExecutionContext,
  propertyId: string,
): Promise<AgentToolResult> =>
  runTool(context, "getPaymentsFinancialHealth", { propertyId }, async () => {
    const core = await loadPropertyCore(context, propertyId);
    const health = buildPaymentsFinancial(core);
    const isInternal = context.authContext.securityRole === "SUPER_ADMIN_ROOMIX";
    const priority =
      health.status === "at_risk" || health.blockingIssues.length > 0
        ? "high"
        : health.status === "missing" || health.status === "partial" || health.warnings.length > 0
          ? "medium"
          : "low";
    const savedRecommendation =
      isInternal && priority !== "low" && context.stores.recommendationsStore
        ? await context.stores.recommendationsStore.upsertAgentRecommendation({
            context: context.authContext,
            propertyId,
            sourceAgent: context.agentCode,
            sourceTool: "getPaymentsFinancialHealth",
            sourceRunId: context.runId,
            type: health.status === "at_risk" ? "security" : "billing",
            priority,
            title:
              health.checkoutReadiness.status === "not_ready"
                ? "Configurar pagamento para reserva direta"
                : health.warnings.some((warning) => /sandbox/i.test(warning))
                  ? "Revisar gateway em modo sandbox"
                  : "Revisar pagamentos e checkout direto",
            summary: health.summary,
            reason: health.blockingIssues[0] || health.warnings[0] || "Checkout direto precisa de revisao de pagamentos.",
            recommendedAction: health.recommendations[0] || "Revisar metodos de pagamento, gateway e politicas comerciais.",
            trainingTopics: ["Pagamentos", "Booking Engine", "Politicas comerciais"],
            automationOpportunities:
              health.status === "healthy"
                ? ["Monitorar pagamentos pendentes e falhas de webhook."]
                : ["Preparar checklist de checkout direto antes de vender."],
            detectedRisks: [...health.blockingIssues, ...health.warnings, ...health.securitySignals],
            evidence: {
              status: health.status,
              checkoutReadiness: health.checkoutReadiness,
              paymentMethods: health.paymentMethods.map((method) => ({
                type: method.type,
                status: method.status,
                enabled: method.enabled,
                safeLabel: method.safeLabel,
              })),
              gatewayConnections: health.gatewayConnections.map((connection) => ({
                provider: connection.provider,
                status: connection.status,
                mode: connection.mode,
                safeAccountLabel: connection.safeAccountLabel,
              })),
              financialConfiguration: health.financialConfiguration,
              reservationPaymentSignals: health.reservationPaymentSignals,
              missingData: health.missingData,
            },
          })
        : null;

    return {
      toolName: "getPaymentsFinancialHealth",
      title: "Pagamentos e checkout",
      status: health.status === "healthy" ? "ok" : "warning",
      summary: `${health.summary} Checkout ${health.checkoutReadiness.status}; score ${health.checkoutReadiness.score}/100.`,
      data: sanitizeForAgent({
        ...health,
        recommendationId: savedRecommendation?.id,
        recommendationStatus: savedRecommendation?.status,
      }),
      goodPoints: health.goodSignals,
      pendingItems: [...health.blockingIssues, ...health.warnings].slice(0, 12),
      riskSignals: [...health.blockingIssues, ...health.warnings, ...health.securitySignals],
      missingData: health.missingData,
      recommendations: health.recommendations,
      nextBestStep:
        health.blockingIssues[0] ||
        health.recommendations[0] ||
        "Manter revisao de pagamentos, checkout direto e conciliacao.",
    };
  });

export const getPropertyConfigurationHealth = async (
  context: ToolExecutionContext,
  propertyId: string,
): Promise<AgentToolResult> =>
  runTool(context, "getPropertyConfigurationHealth", { propertyId }, async () => {
    const core = await loadPropertyCore(context, propertyId);
    const areas = buildHealthAreas(core);
    const pendingItems = areas
      .filter((area) => area.status === "missing" || area.status === "partially_configured")
      .map((area) => `${area.area}: ${area.risk}`);
    const missingData = areas
      .filter((area) => area.status === "unavailable")
      .map((area) => area.area);
    const goodPoints = areas
      .filter((area) => area.status === "configured")
      .map((area) => `${area.area}: ${area.evidence}`);
    const riskSignals = areas
      .filter((area) => area.status === "missing" || area.status === "partially_configured")
      .map((area) => area.risk);
    const recommendations = unique(areas
      .filter((area) => area.status !== "configured")
      .map((area) => area.recommendation))
      .slice(0, 10);

    return {
      toolName: "getPropertyConfigurationHealth",
      title: "Saude da configuracao",
      status: pendingItems.length > 0 ? "warning" : "ok",
      summary: `${goodPoints.length}/${areas.length} area(s) configurada(s); ${missingData.length} area(s) indisponivel(is) na leitura atual.`,
      data: sanitizeForAgent({ areas }),
      goodPoints,
      pendingItems,
      riskSignals,
      missingData,
      recommendations,
      nextBestStep: recommendations[0] || "Manter revisao periodica de configuracao.",
    };
  });

export const getReservationsHealth = async (
  context: ToolExecutionContext,
  propertyId: string,
): Promise<AgentToolResult> =>
  runTool(context, "getReservationsHealth", { propertyId }, async () => {
    const [reservations, guests] = await Promise.all([
      context.stores.guestReservationStore.listReservations(context.authContext, propertyId),
      context.stores.guestReservationStore.listGuests(context.authContext, propertyId).catch(() => []),
    ]);
    const analysis = analyzeReservations(reservations, guests);
    const guestInitials = buildGuestInitials(guests);
    const riskSignals = unique([
      analysis.future.length === 0 ? "Sem reservas futuras detectadas." : "",
      analysis.cancelled.length > 0 ? `${analysis.cancelled.length} reserva(s) cancelada(s) no periodo lido.` : "",
      analysis.noShow.length > 0 ? `${analysis.noShow.length} no-show(s) detectado(s).` : "",
      analysis.withoutGuest.length > 0 ? `${analysis.withoutGuest.length} reserva(s) sem hospede vinculado.` : "",
      analysis.withoutRoom.length > 0 ? `${analysis.withoutRoom.length} reserva(s) sem unidade/categoria vinculada.` : "",
      analysis.incomplete.length > 0 ? `${analysis.incomplete.length} reserva(s) com dados incompletos.` : "",
      analysis.paymentPending.length > 0 ? `${analysis.paymentPending.length} reserva(s) com pagamento pendente/expirado.` : "",
      ...analysis.inconsistencies.slice(0, 8),
    ]);

    return {
      toolName: "getReservationsHealth",
      title: "Saude de reservas",
      status: riskSignals.length > 0 ? "warning" : "ok",
      summary: `${reservations.length} reserva(s) lida(s), ${analysis.recent.length} recente(s), ${analysis.future.length} futura(s), ${riskSignals.length} risco(s) simples detectado(s).`,
      data: sanitizeForAgent({
        recentTotal: analysis.recent.length,
        futureTotal: analysis.future.length,
        nextArrivals: analysis.nextArrivals,
        nextDepartures: analysis.nextDepartures,
        cancelledTotal: analysis.cancelled.length,
        noShowTotal: analysis.noShow.length,
        withoutGuestTotal: analysis.withoutGuest.length,
        withoutRoomTotal: analysis.withoutRoom.length,
        incompleteTotal: analysis.incomplete.length,
        paymentPendingTotal: analysis.paymentPending.length,
        byStatus: analysis.byStatus,
        byPaymentStatus: analysis.byPaymentStatus,
        bySource: analysis.bySource,
        recent: analysis.recent.slice(0, 8).map((reservation) => compactReservation(reservation, guestInitials)),
        future: analysis.future.slice(0, 8).map((reservation) => compactReservation(reservation, guestInitials)),
      }),
      goodPoints: unique([
        analysis.future.length > 0 ? "Ha proximas reservas para acompanhamento operacional." : "",
        analysis.inconsistencies.length === 0 ? "Nenhuma inconsistencia simples detectada nas reservas lidas." : "",
        Object.keys(analysis.bySource).length > 1 ? "Reservas chegam por mais de uma origem/canal." : "",
      ]),
      pendingItems: riskSignals.slice(0, 12),
      riskSignals,
      missingData: [],
      recommendations: [
        analysis.incomplete.length > 0
          ? "Corrigir reservas incompletas antes de automatizar mensagens, check-in ou FNRH."
          : "Monitorar proximas chegadas, saidas e pagamentos pendentes diariamente.",
        analysis.future.length === 0
          ? "Revisar funil de venda, tarifas e disponibilidade futura."
          : "Preparar rotina de pre-check-in para as proximas chegadas.",
      ],
      nextBestStep:
        riskSignals[0] || "Usar a lista de proximas chegadas para priorizar atendimento operacional.",
    };
  });

export const getPropertyUsersPermissionsHealth = async (
  context: ToolExecutionContext,
  propertyId: string,
): Promise<AgentToolResult> =>
  runTool(context, "getPropertyUsersPermissionsHealth", { propertyId }, async () => {
    const health = await loadUsersPermissionsHealth(context, propertyId);
    const isInternal = context.authContext.securityRole === "SUPER_ADMIN_ROOMIX";
    const priority =
      health.status === "missing"
        ? "high"
        : health.risks.some((risk) => /inativo|duplicado|amplo|responsavel|admin/i.test(risk))
          ? "medium"
          : "low";
    const savedRecommendation =
      isInternal && priority !== "low" && context.stores.recommendationsStore
        ? await context.stores.recommendationsStore.upsertAgentRecommendation({
            context: context.authContext,
            propertyId,
            sourceAgent: context.agentCode,
            sourceTool: "getPropertyUsersPermissionsHealth",
            sourceRunId: context.runId,
            type: health.status === "missing" ? "configuration" : "security",
            priority,
            title: "Revisar usuarios e permissoes da propriedade",
            summary: health.summary,
            reason: health.risks[0] || "Permissoes da propriedade precisam de revisao.",
            recommendedAction: health.recommendations[0] || "Revisar responsavel operacional e acessos amplos.",
            trainingTopics: ["Usuarios e permissoes", "Governanca de acessos"],
            detectedRisks: health.risks,
            evidence: {
              usersCount: health.usersCount,
              activeUsersCount: health.activeUsersCount,
              roles: health.roles.map((role) => ({
                role: role.role,
                activeUsersCount: role.activeUsersCount,
                broadAccess: role.broadAccess,
              })),
            },
          })
        : null;

    return {
      toolName: "getPropertyUsersPermissionsHealth",
      title: "Usuarios e permissoes",
      status: health.status === "configured" ? "ok" : "warning",
      summary: health.summary,
      data: sanitizeForAgent({
        ...health,
        recommendationId: savedRecommendation?.id,
      }),
      goodPoints:
        health.status === "configured"
          ? [
              `Permissoes configuradas: ${health.activeUsersCount} usuario(s) ativo(s) com acesso.`,
              "Leitura feita com escopo de propriedade validado.",
            ]
          : ["Leitura de usuarios/permissoes foi concluida em modo read-only."],
      pendingItems: health.risks,
      riskSignals: health.risks,
      missingData: health.missingData,
      recommendations: health.recommendations,
      nextBestStep: health.recommendations[0] || "Manter revisao periodica de usuarios e permissoes.",
    };
  });

export const getFNRHComplianceStatus = async (
  context: ToolExecutionContext,
  propertyId: string,
): Promise<AgentToolResult> =>
  runTool(context, "getFNRHComplianceStatus", { propertyId }, async () => {
    const settings = await context.stores.fnrhStore
      .getFNRHSettings(context.authContext, propertyId)
      .catch(() => null);
    const statuses = await context.stores.fnrhStore
      .listFNRHReservationStatuses(context.authContext, propertyId, 20)
      .catch(() => []);
    const logs = await context.stores.fnrhStore
      .listFNRHLogs(context.authContext, propertyId, 20)
      .catch(() => []);

    const pendingItems = [
      !settings?.enabled ? "FNRH digital nao esta habilitado para esta propriedade." : null,
      settings && settings.cadasturStatus !== "regular" ? "Cadastur nao esta marcado como regular." : null,
      settings && !settings.cadasturNumber ? "Numero Cadastur ausente." : null,
      settings && !settings.hasApiKey ? "Credencial/API key FNRH nao configurada." : null,
    ].filter(Boolean) as string[];
    const failedLogs = logs.filter((log: any) => log.status === "failed");

    return {
      toolName: "getFNRHComplianceStatus",
      title: "Status FNRH",
      status: pendingItems.length > 0 || failedLogs.length > 0 ? "warning" : "ok",
      summary: settings?.enabled
        ? `FNRH habilitado em ambiente ${settings.environment}; ${pendingItems.length} pendencia(s) de configuracao.`
        : "FNRH nao configurado ou estrutura pendente para esta propriedade.",
      data: sanitizeForAgent({
        settings: safeFnrhSettings(settings),
        statusCounts: countBy(statuses, (status: any) => status.status),
        recentStatuses: statuses.slice(0, 10).map((status: any) => ({
          reservationId: status.reservationId,
          status: status.status,
          protocolNumber: status.protocolNumber ? "[present]" : undefined,
          lastErrorCode: status.lastErrorCode,
          missingFields: Array.isArray(status.missingFields) ? status.missingFields : [],
        })),
        recentLogs: logs.slice(0, 10).map((log: any) => ({
          action: log.action,
          status: log.status,
          errorCode: log.errorCode,
          createdAt: log.createdAt,
        })),
      }),
      goodPoints: [
        settings?.enabled ? "Modulo FNRH habilitado." : "",
        settings?.fnrhResponsibleCpfMasked ? "CPF do responsavel esta armazenado apenas em formato mascarado para leitura." : "",
        statuses.some((status: any) => ["sent", "accepted"].includes(status.status)) ? "Ha registros FNRH enviados ou aceitos." : "",
      ].filter(Boolean),
      pendingItems,
      riskSignals: [
        ...pendingItems,
        failedLogs.length > 0 ? `${failedLogs.length} log(s) FNRH com falha recente.` : "",
      ].filter(Boolean),
      missingData: [],
      recommendations: [
        pendingItems.length > 0
          ? "Concluir configuracao FNRH antes de depender de envio automatico."
          : "Acompanhar logs recentes de FNRH para garantir estabilidade operacional.",
      ],
      nextBestStep: pendingItems[0] || "Monitorar proximos status FNRH por reserva.",
    };
  });

export const createFollowUpRecommendation = async (
  context: ToolExecutionContext,
  propertyId: string,
): Promise<AgentToolResult> =>
  runTool(context, "createFollowUpRecommendation", { propertyId }, async () => {
    if (context.authContext.securityRole !== "SUPER_ADMIN_ROOMIX") {
      throw new SecurityError(403, "AGENT_TOOL_FORBIDDEN");
    }

    const core = await loadPropertyCore(context, propertyId);
    const score = buildUsageScore(core);
    const reservationHealth = analyzeReservations(core.reservations, core.guests);
    const healthAreas = buildHealthAreas(core);
    const missingAreas = healthAreas.filter((area) => area.status === "missing" || area.status === "partially_configured");
    const priority =
      score.level === "critical" || score.riskSignals.length >= 5
        ? "critical"
        : score.level === "attention" || score.riskSignals.length >= 3
          ? "high"
          : score.overallScore < 85 || missingAreas.length > 0
            ? "medium"
            : "low";
    const mainRisk =
      score.riskSignals[0] ||
      missingAreas[0]?.risk ||
      "Propriedade com base operacional saudavel, mas com oportunidades de amadurecimento.";
    const trainingTopics = unique([
      missingAreas.some((area) => area.area === "rates" || area.area === "availability") ? "Tarifas e disponibilidade" : "",
      missingAreas.some((area) => area.area === "booking_engine") ? "Booking Engine / venda direta" : "",
      missingAreas.some((area) => area.area === "messages_or_automations") ? "Mensagens e automacoes" : "",
      missingAreas.some((area) => area.area === "fnrh") ? "Check-in/FNRH digital" : "",
      missingAreas.some((area) => area.area === "channel_manager") ? "Canais e channel manager" : "",
      missingAreas.some((area) => area.area === "payments") ? "Pagamentos integrados" : "",
      reservationHealth.inconsistencies.length > 0 ? "Qualidade de cadastro de reservas" : "",
    ]);
    const automationOpportunities = unique([
      core.automationRules.length === 0 ? "Ativar automacoes de reserva criada e pagamento pendente." : "",
      core.fnrhSettings?.enabled && reservationHealth.future.length > 0 ? "Usar reservas futuras para rotina de pre-check-in/FNRH." : "",
      hasConnectedPaymentGateway(core.paymentConnections) ? "Automatizar comunicacao de pagamento aprovado/pendente." : "",
      core.channelManager?.included ? "Monitorar eventos de canais antes de ampliar distribuicao." : "",
      missingAreas.some((area) => area.area === "booking_engine") ? "Criar rotina de checklist read-only do Booking Engine." : "",
    ]);
    const recommendedAction =
      priority === "critical" || priority === "high"
        ? "Priorizar revisao humana das pendencias antes de novas automacoes."
        : priority === "medium"
          ? "Agendar check-in operacional com foco nas configuracoes incompletas."
          : "Manter acompanhamento periodico e explorar automacoes adicionais.";

    const messageSuggestion =
      `Oi! Fizemos uma leitura da propriedade ${core.property.name} e encontramos uma boa oportunidade de melhorar a operacao: ${mainRisk} ` +
      `Minha sugestao e revisar isso junto com voces e priorizar o proximo passo dentro da Roomix.`;
    const savedRecommendation = context.stores.recommendationsStore
      ? await context.stores.recommendationsStore.upsertAgentRecommendation({
          context: context.authContext,
          propertyId,
          sourceAgent: context.agentCode,
          sourceTool: "createFollowUpRecommendation",
          sourceRunId: context.runId,
          type: "customer_success",
          priority,
          title: `Follow-up operacional: ${core.property.name}`,
          summary: `Prioridade ${priority}: ${mainRisk}`,
          reason: mainRisk,
          recommendedAction,
          messageSuggestion,
          trainingTopics,
          automationOpportunities,
          detectedRisks: score.riskSignals,
          evidence: {
            propertyId,
            propertyName: core.property.name,
            overallScore: score.overallScore,
            level: score.level,
            pendingItems: missingAreas.map((area) => `${area.area}: ${area.recommendation}`).slice(0, 8),
            riskSignals: score.riskSignals.slice(0, 8),
            source: "createFollowUpRecommendation",
          },
        })
      : null;

    return {
      toolName: "createFollowUpRecommendation",
      title: "Recomendacao de follow-up",
      status: priority === "critical" || priority === "high" ? "warning" : "ok",
      summary: `Prioridade ${priority}: ${mainRisk}`,
      data: sanitizeForAgent({
        priority,
        reason: mainRisk,
        recommendedAction,
        messageSuggestion,
        trainingTopics,
        automationOpportunities,
        detectedRisks: score.riskSignals,
        recommendationId: savedRecommendation?.id,
        recommendationStatus: savedRecommendation?.status,
      }),
      goodPoints: score.goodSignals,
      pendingItems: missingAreas.map((area) => `${area.area}: ${area.recommendation}`).slice(0, 8),
      riskSignals: score.riskSignals,
      missingData: score.missingData,
      recommendations: [recommendedAction, ...trainingTopics.map((topic) => `Treinamento sugerido: ${topic}`)].slice(0, 8),
      nextBestStep: recommendedAction,
    };
  });

export const getTenantIsolationReport = async (
  context: ToolExecutionContext,
  scope: "codebase" | "property" = "codebase",
): Promise<AgentToolResult> =>
  runTool(context, "getTenantIsolationReport", { scope }, async () => {
    if (context.authContext.securityRole !== "SUPER_ADMIN_ROOMIX" || !hasPermission(context.authContext, "audit:read")) {
      throw new SecurityError(403, "AGENT_TOOL_FORBIDDEN");
    }

    const root = process.cwd();
    const report = buildTenantIsolationAuditReport(root, scope);
    const highFindings = report.findings.filter((finding) => ["critical", "high"].includes(finding.severity));
    const mediumLowFindings = report.findings.filter((finding) => ["medium", "low"].includes(finding.severity));
    const inconclusive = report.surfaceAreas.filter((area) => area.status === "inconclusive");
    const savedRecommendations = context.stores.recommendationsStore
      ? await Promise.all(
          highFindings.slice(0, 8).map((finding) =>
            context.stores.recommendationsStore!.upsertAgentRecommendation({
              context: context.authContext,
              sourceAgent: context.agentCode,
              sourceTool: "getTenantIsolationReport",
              sourceRunId: context.runId,
              type: "security",
              priority: finding.severity === "critical" ? "critical" : "high",
              title: finding.title,
              summary: `${finding.severity}: ${finding.title}`,
              reason: finding.impact,
              recommendedAction: finding.recommendation,
              detectedRisks: [`${finding.severity}: ${finding.title}`],
              evidence: {
                id: finding.id,
                area: finding.area,
                file: finding.file,
                endpoint: finding.endpoint,
                evidence: finding.evidence,
                testCoverage: finding.testCoverage,
              },
            }),
          ),
        )
      : [];

    return {
      toolName: "getTenantIsolationReport",
      title: "Relatorio de seguranca e tenant isolation",
      status: report.overallRisk === "low" ? "ok" : "warning",
      summary: report.summary,
      data: sanitizeForAgent({
        ...report,
        recommendationIds: savedRecommendations.map((recommendation) => recommendation.id).filter(Boolean),
      }),
      goodPoints: report.positiveControls,
      pendingItems: [
        ...highFindings.map((finding) => `${finding.severity}: ${finding.title} (${finding.file}${finding.endpoint ? ` ${finding.endpoint}` : ""})`),
        ...inconclusive.map((area) => `Inconclusivo: ${area.area} precisa de revisao/teste antes de afirmar seguranca.`),
      ],
      riskSignals: report.findings
        .filter((finding) => finding.severity !== "info")
        .map((finding) => `${finding.severity}: ${finding.title}`),
      missingData: [
        ...inconclusive.map((area) => area.area),
        ...report.findings
          .filter((finding) => finding.testCoverage === "missing")
          .map((finding) => `test:${finding.id}`),
      ],
      recommendations: [
        ...highFindings.slice(0, 6).map((finding) => finding.recommendation),
        ...mediumLowFindings.slice(0, 6).map((finding) => finding.recommendation),
        ...report.testsRecommended.slice(0, 4),
      ],
      nextBestStep:
        highFindings[0]?.recommendation ||
        report.testsRecommended[0] ||
        "Manter smoke de isolamento multi-tenant em CI e revisar achados inconclusivos.",
    };
  });

export const executeAgentTool = (
  context: ToolExecutionContext,
  toolName: RoomixAgentToolName,
  input: Record<string, unknown> = {},
) => {
  const propertyId = String(input.propertyId || context.propertyId || "");
  switch (toolName) {
    case "getPropertyOverview":
      return getPropertyOverview(context, propertyId);
    case "getPropertyUsageScore":
      return getPropertyUsageScore(context, propertyId);
    case "getRateCoverageHealth":
      return getRateCoverageHealth(context, propertyId);
    case "getRoomInventoryHealth":
      return getRoomInventoryHealth(context, propertyId);
    case "getAvailabilityCoverageHealth":
      return getAvailabilityCoverageHealth(context, propertyId);
    case "getBookingEngineReadinessHealth":
      return getBookingEngineReadinessHealth(context, propertyId);
    case "getPaymentsFinancialHealth":
      return getPaymentsFinancialHealth(context, propertyId);
    case "getPropertyConfigurationHealth":
      return getPropertyConfigurationHealth(context, propertyId);
    case "getReservationsHealth":
      return getReservationsHealth(context, propertyId);
    case "getPropertyUsersPermissionsHealth":
      return getPropertyUsersPermissionsHealth(context, propertyId);
    case "getFNRHComplianceStatus":
      return getFNRHComplianceStatus(context, propertyId);
    case "createFollowUpRecommendation":
      return createFollowUpRecommendation(context, propertyId);
    case "getTenantIsolationReport":
      return getTenantIsolationReport(context, input.scope === "property" ? "property" : "codebase");
    default:
      throw new SecurityError(400, "AGENT_TOOL_UNKNOWN");
  }
};
