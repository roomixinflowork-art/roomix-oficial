import fs from "node:fs";
import path from "node:path";
import {
  closePostgresPool,
  getDatabaseProvider,
  openPostgresPool,
  openRoomixDatabase,
} from "../db/database.ts";
import type { AuthContext } from "../security.ts";
import { redactAgentSensitiveData } from "./safety.ts";
import { buildTenantIsolationAuditReport, type TenantIsolationAuditReport } from "./securityAudit.ts";
import { getAgentLlmProviderStatus } from "./providers.ts";
import type { AgentChatResponse, AgentStoreDependencies } from "./types.ts";
import type { PropertyUsersPermissionsHealth } from "../db/usersPermissionsRepository.ts";
import {
  buildBookingEngineReadinessHealth,
  buildBookingRateCoverageSnapshot,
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

type AgentCenterLevel = "critical" | "attention" | "healthy" | "excellent";
type AgentCenterPriority = "low" | "medium" | "high" | "critical";

type SecurityGateStatus = "PASS" | "FAIL" | "missing";

type AgentCenterSecurityGateSummary = {
  status: SecurityGateStatus;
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

export type AgentCenterPropertyHealth = {
  propertyId: string;
  propertyName: string;
  accountId?: string;
  accountName?: string;
  status?: string;
  score: number;
  level: AgentCenterLevel;
  futureReservations: number;
  pendingItems: string[];
  riskSignals: string[];
  goodSignals: string[];
  recommendations: string[];
  usersPermissions?: PropertyUsersPermissionsHealth;
  roomInventory?: RoomInventoryHealth;
  availability?: AvailabilityCoverageHealth;
  bookingEngine?: BookingEngineReadinessHealth;
  paymentsFinancial?: PaymentsFinancialHealth;
  lastDiagnosisAt?: string;
  nextBestStep: string;
};

export type AgentCenterRunSummary = {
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
  toolCalls: Array<{
    id: string;
    toolName: string;
    status: string;
    errorCode?: string;
    summary?: Record<string, unknown>;
    startedAt?: string;
    completedAt?: string;
  }>;
  startedAt?: string;
  completedAt?: string;
  durationMs?: number;
};

export type AgentCenterRecommendation = {
  id: string;
  propertyId?: string;
  propertyName?: string;
  accountName?: string;
  type?: string;
  priority: AgentCenterPriority;
  status?: string;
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
};

type AgentRunRow = {
  id: string;
  conversation_id: string;
  organization_id?: string | null;
  account_name?: string | null;
  property_id?: string | null;
  property_name?: string | null;
  user_id?: string | null;
  user_name?: string | null;
  agent_code: string;
  provider?: string | null;
  status: string;
  read_only: number | boolean;
  error_code?: string | null;
  metadata_json?: unknown;
  started_at?: string | null;
  completed_at?: string | null;
};

type AgentToolCallRow = {
  id: string;
  run_id: string;
  property_id?: string | null;
  property_name?: string | null;
  account_name?: string | null;
  tool_name: string;
  status: string;
  input_json?: unknown;
  output_summary_json?: unknown;
  error_code?: string | null;
  started_at?: string | null;
  completed_at?: string | null;
};

type AgentAuditRow = {
  id: string;
  agent_code?: string | null;
  action: string;
  severity: string;
  property_id?: string | null;
  property_name?: string | null;
  user_id?: string | null;
  user_name?: string | null;
  metadata_json?: unknown;
  created_at?: string | null;
};

const clamp = (value: number, min = 0, max = 100) =>
  Math.min(Math.max(Math.round(value), min), max);

const unique = (items: string[]) =>
  Array.from(new Set(items.map((item) => item.trim()).filter(Boolean)));

const toIsoDate = (date: Date) => date.toISOString().slice(0, 10);

const addDays = (date: Date, days: number) => {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
};

const rateCoverageScore = (cells: any[] | null) => {
  if (!Array.isArray(cells) || cells.length === 0) {
    return { score: 0, missingDates: [] as string[], available: Array.isArray(cells) };
  }
  const priced = cells.filter((cell) => !cell.isMissingRate && cell.finalAmount !== null && cell.finalAmount !== undefined).length;
  const missingDates = unique(
    cells
      .filter((cell) => cell.isMissingRate || cell.finalAmount === null || cell.finalAmount === undefined)
      .map((cell) => String(cell.date || "")),
  ).sort();
  return {
    score: clamp((priced / cells.length) * 100),
    missingDates,
    available: true,
  };
};

const parseJson = (value: unknown): Record<string, unknown> => {
  if (!value) return {};
  if (typeof value === "object") return (redactAgentSensitiveData(value) || {}) as Record<string, unknown>;
  try {
    return (redactAgentSensitiveData(JSON.parse(String(value))) || {}) as Record<string, unknown>;
  } catch {
    return {};
  }
};

const safeText = (value: unknown, fallback = "") =>
  String(value || fallback).slice(0, 600);

const safeArray = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.map((item) => safeText(item)).filter(Boolean).slice(0, 12)
    : [];

const durationMs = (startedAt?: string | null, completedAt?: string | null) => {
  if (!startedAt || !completedAt) return undefined;
  const started = new Date(startedAt).getTime();
  const completed = new Date(completedAt).getTime();
  if (!Number.isFinite(started) || !Number.isFinite(completed) || completed < started) return undefined;
  return completed - started;
};

const isMissingAgentTableError = (error: unknown) =>
  error instanceof Error &&
  /agent_|no such table|does not exist|relation .* does not exist/i.test(error.message);

const runSafely = async <T>(fallback: T, fn: () => Promise<T> | T): Promise<T> => {
  try {
    return await fn();
  } catch (error) {
    if (isMissingAgentTableError(error)) return fallback;
    throw error;
  }
};

const normalizeLimit = (value: unknown, fallback = 50, max = 100) => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(Math.floor(parsed), 1), max);
};

const readAgentRunRows = async ({
  limit = 50,
  propertyId,
  agentCode,
}: {
  limit?: number;
  propertyId?: string;
  agentCode?: string;
}) =>
  runSafely<AgentRunRow[]>([], async () => {
    if (getDatabaseProvider() === "postgres") {
      const pool = openPostgresPool();
      try {
        const result = await pool.query<AgentRunRow>(
          `SELECT ar.id, ar.conversation_id, ar.organization_id, o.name AS account_name,
                  ar.property_id, p.name AS property_name, ar.user_id, u.name AS user_name,
                  ar.agent_code, ar.provider, ar.status, ar.read_only, ar.error_code,
                  ar.metadata_json, ar.started_at, ar.completed_at
             FROM agent_runs ar
             LEFT JOIN properties p ON p.id = ar.property_id
              AND p.tenant_id = ar.tenant_id
              AND p.organization_id = ar.organization_id
             LEFT JOIN organizations o ON o.id = ar.organization_id AND o.tenant_id = ar.tenant_id
             LEFT JOIN users u ON u.id = ar.user_id AND u.tenant_id = ar.tenant_id
            WHERE ($1::text IS NULL OR ar.property_id = $1)
              AND ($2::text IS NULL OR ar.agent_code = $2)
            ORDER BY ar.started_at DESC
            LIMIT $3`,
          [propertyId || null, agentCode || null, limit],
        );
        return result.rows;
      } finally {
        await closePostgresPool(pool);
      }
    }

    const db = openRoomixDatabase();
    try {
      return db.prepare(
        `SELECT ar.id, ar.conversation_id, ar.organization_id, o.name AS account_name,
                ar.property_id, p.name AS property_name, ar.user_id, u.name AS user_name,
                ar.agent_code, ar.provider, ar.status, ar.read_only, ar.error_code,
                ar.metadata_json, ar.started_at, ar.completed_at
           FROM agent_runs ar
           LEFT JOIN properties p ON p.id = ar.property_id
            AND p.tenant_id = ar.tenant_id
            AND p.organization_id = ar.organization_id
           LEFT JOIN organizations o ON o.id = ar.organization_id AND o.tenant_id = ar.tenant_id
           LEFT JOIN users u ON u.id = ar.user_id AND u.tenant_id = ar.tenant_id
          WHERE (? IS NULL OR ar.property_id = ?)
            AND (? IS NULL OR ar.agent_code = ?)
          ORDER BY ar.started_at DESC
          LIMIT ?`,
      ).all(propertyId || null, propertyId || null, agentCode || null, agentCode || null, limit) as AgentRunRow[];
    } finally {
      db.close();
    }
  });

const readToolRowsForRuns = async (runIds: string[]) =>
  runSafely<AgentToolCallRow[]>([], async () => {
    if (runIds.length === 0) return [];
    if (getDatabaseProvider() === "postgres") {
      const pool = openPostgresPool();
      try {
        const result = await pool.query<AgentToolCallRow>(
          `SELECT id, run_id, property_id, tool_name, status, input_json, output_summary_json,
                  error_code, started_at, completed_at
             FROM agent_tool_calls
            WHERE run_id = ANY($1::text[])
            ORDER BY completed_at ASC`,
          [runIds],
        );
        return result.rows;
      } finally {
        await closePostgresPool(pool);
      }
    }

    const db = openRoomixDatabase();
    try {
      const placeholders = runIds.map(() => "?").join(",");
      return db.prepare(
        `SELECT id, run_id, property_id, tool_name, status, input_json, output_summary_json,
                error_code, started_at, completed_at
           FROM agent_tool_calls
          WHERE run_id IN (${placeholders})
          ORDER BY completed_at ASC`,
      ).all(...runIds) as AgentToolCallRow[];
    } finally {
      db.close();
    }
  });

const readRecentAuditRows = async (limit = 40) =>
  runSafely<AgentAuditRow[]>([], async () => {
    if (getDatabaseProvider() === "postgres") {
      const pool = openPostgresPool();
      try {
        const result = await pool.query<AgentAuditRow>(
          `SELECT aal.id, aal.agent_code, aal.action, aal.severity, aal.property_id,
                  p.name AS property_name, aal.user_id, u.name AS user_name,
                  aal.metadata_json, aal.created_at
             FROM agent_audit_logs aal
             LEFT JOIN properties p ON p.id = aal.property_id
              AND p.tenant_id = aal.tenant_id
              AND p.organization_id = aal.organization_id
             LEFT JOIN users u ON u.id = aal.user_id AND u.tenant_id = aal.tenant_id
            ORDER BY aal.created_at DESC
            LIMIT $1`,
          [limit],
        );
        return result.rows;
      } finally {
        await closePostgresPool(pool);
      }
    }

    const db = openRoomixDatabase();
    try {
      return db.prepare(
        `SELECT aal.id, aal.agent_code, aal.action, aal.severity, aal.property_id,
                p.name AS property_name, aal.user_id, u.name AS user_name,
                aal.metadata_json, aal.created_at
           FROM agent_audit_logs aal
           LEFT JOIN properties p ON p.id = aal.property_id
            AND p.tenant_id = aal.tenant_id
            AND p.organization_id = aal.organization_id
           LEFT JOIN users u ON u.id = aal.user_id AND u.tenant_id = aal.tenant_id
          ORDER BY aal.created_at DESC
          LIMIT ?`,
      ).all(limit) as AgentAuditRow[];
    } finally {
      db.close();
    }
  });

const readFollowUpToolRows = async (limit = 50) =>
  runSafely<AgentToolCallRow[]>([], async () => {
    if (getDatabaseProvider() === "postgres") {
      const pool = openPostgresPool();
      try {
        const result = await pool.query<AgentToolCallRow>(
          `SELECT atc.id, atc.run_id, atc.property_id, p.name AS property_name,
                  o.name AS account_name, atc.tool_name, atc.status, atc.input_json,
                  atc.output_summary_json, atc.error_code, atc.started_at, atc.completed_at
             FROM agent_tool_calls atc
             LEFT JOIN agent_runs ar ON ar.id = atc.run_id
             LEFT JOIN properties p ON p.id = atc.property_id
              AND p.tenant_id = ar.tenant_id
              AND p.organization_id = ar.organization_id
             LEFT JOIN organizations o ON o.id = ar.organization_id AND o.tenant_id = ar.tenant_id
            WHERE atc.tool_name = 'createFollowUpRecommendation'
              AND atc.status = 'ok'
            ORDER BY atc.completed_at DESC
            LIMIT $1`,
          [limit],
        );
        return result.rows;
      } finally {
        await closePostgresPool(pool);
      }
    }

    const db = openRoomixDatabase();
    try {
      return db.prepare(
        `SELECT atc.id, atc.run_id, atc.property_id, p.name AS property_name,
                o.name AS account_name, atc.tool_name, atc.status, atc.input_json,
                atc.output_summary_json, atc.error_code, atc.started_at, atc.completed_at
           FROM agent_tool_calls atc
           LEFT JOIN agent_runs ar ON ar.id = atc.run_id
           LEFT JOIN properties p ON p.id = atc.property_id
            AND p.tenant_id = ar.tenant_id
            AND p.organization_id = ar.organization_id
           LEFT JOIN organizations o ON o.id = ar.organization_id AND o.tenant_id = ar.tenant_id
          WHERE atc.tool_name = 'createFollowUpRecommendation'
            AND atc.status = 'ok'
          ORDER BY atc.completed_at DESC
          LIMIT ?`,
      ).all(limit) as AgentToolCallRow[];
    } finally {
      db.close();
    }
  });

const toRunSummary = (row: AgentRunRow, tools: AgentToolCallRow[]): AgentCenterRunSummary => {
  const metadata = parseJson(row.metadata_json);
  const toolCalls = tools.map((tool) => ({
    id: tool.id,
    toolName: tool.tool_name,
    status: tool.status,
    errorCode: tool.error_code || undefined,
    summary: parseJson(tool.output_summary_json),
    startedAt: tool.started_at || undefined,
    completedAt: tool.completed_at || undefined,
  }));
  const summaryText = safeText(metadata.summary || metadata.title || "");
  return {
    runId: row.id,
    conversationId: row.conversation_id,
    agent: row.agent_code,
    userId: row.user_id || undefined,
    userName: row.user_name || undefined,
    propertyId: row.property_id || undefined,
    propertyName: row.property_name || undefined,
    accountId: row.organization_id || undefined,
    accountName: row.account_name || undefined,
    status: row.status,
    readOnly: row.read_only === true || row.read_only === 1,
    provider: row.provider || undefined,
    errorCode: row.error_code || undefined,
    summary: summaryText || undefined,
    toolsCalled: unique(toolCalls.map((tool) => tool.toolName)),
    toolCalls,
    startedAt: row.started_at || undefined,
    completedAt: row.completed_at || undefined,
    durationMs: durationMs(row.started_at, row.completed_at),
  };
};

export const listAgentCenterRuns = async ({
  limit,
  propertyId,
  agentCode,
}: {
  limit?: unknown;
  propertyId?: string;
  agentCode?: string;
} = {}) => {
  const runRows = await readAgentRunRows({
    limit: normalizeLimit(limit, 50, 100),
    propertyId,
    agentCode,
  });
  const toolRows = await readToolRowsForRuns(runRows.map((run) => run.id));
  const byRun = new Map<string, AgentToolCallRow[]>();
  for (const tool of toolRows) {
    byRun.set(tool.run_id, [...(byRun.get(tool.run_id) || []), tool]);
  }
  return runRows.map((row) => toRunSummary(row, byRun.get(row.id) || []));
};

export const listAgentCenterAudits = async () => {
  const report = buildTenantIsolationAuditReport(process.cwd());
  const latestSecurityRun = (await listAgentCenterRuns({
    limit: 1,
    agentCode: "roomix_security_auditor",
  }))[0];
  const auditLogs = await readRecentAuditRows(40);
  return {
    report,
    latestAuditAt: latestSecurityRun?.startedAt,
    recentAuditLogs: auditLogs.map((row) => ({
      id: row.id,
      agent: row.agent_code || undefined,
      action: row.action,
      severity: row.severity,
      propertyId: row.property_id || undefined,
      propertyName: row.property_name || undefined,
      userId: row.user_id || undefined,
      userName: row.user_name || undefined,
      metadata: parseJson(row.metadata_json),
      createdAt: row.created_at || undefined,
    })),
  };
};

const scoreLevel = (score: number): AgentCenterLevel => {
  if (score < 40) return "critical";
  if (score < 70) return "attention";
  if (score < 90) return "healthy";
  return "excellent";
};

const recentDate = new Date();
recentDate.setDate(recentDate.getDate() - 30);

const buildPropertyHealthItem = async (
  context: AuthContext,
  stores: AgentStoreDependencies,
  property: Awaited<ReturnType<AgentStoreDependencies["inventoryStore"]["listProperties"]>>[number],
  latestRun?: AgentCenterRunSummary,
): Promise<AgentCenterPropertyHealth> => {
  const [
    rooms,
    roomTypes,
    housekeepingTasks,
    reservations,
    rateTemplates,
    seasons,
    rateCalendar,
    bookingSettings,
    bookingReadiness,
    automationRules,
    fnrhSettings,
    channelEntitlement,
    paymentConnections,
    payments,
    usersPermissions,
  ] = await Promise.all([
    stores.inventoryStore.listRooms(context, property.id).catch(() => []),
    stores.inventoryStore.listRoomTypes(context, property.id).catch(() => []),
    stores.housekeepingStore
      ? stores.housekeepingStore.listTasks(context, property.id).catch(() => null)
      : Promise.resolve(null),
    stores.guestReservationStore.listReservations(context, property.id).catch(() => []),
    stores.ratesStore.listRateTemplates(context, property.id).catch(() => []),
    stores.ratesStore.listSeasons(context, property.id).catch(() => []),
    stores.ratesStore.getRateCalendar(context, property.id, {
      startDate: toIsoDate(new Date()),
      endDate: toIsoDate(addDays(new Date(), 89)),
    }).catch(() => null),
    stores.bookingEngineStore.getSettings(property.id).catch(() => null),
    stores.bookingEngineStore.getReadiness(property.id).catch(() => null),
    stores.communicationAutomationStore.listAutomationRules(context, property.id).catch(() => []),
    stores.fnrhStore.getFNRHSettings(context, property.id).catch(() => null),
    stores.authStore.getChannelManagerEntitlement(context, property.id).catch(() => null),
    stores.paymentGatewayStore
      ? stores.paymentGatewayStore.listConnections(context, property.id).catch(() => null)
      : Promise.resolve(null),
    stores.paymentGatewayStore
      ? stores.paymentGatewayStore.listPayments(context, property.id, { limit: 50 }).catch(() => null)
      : Promise.resolve(null),
    stores.authStore
      .assertUserPropertyAccess(context, property.id)
      .then((propertyScope) =>
        stores.usersPermissionsStore.getPropertyUsersPermissionsHealth(context, {
          id: propertyScope.id,
          tenantId: propertyScope.tenant_id,
          organizationId: propertyScope.organization_id,
          name: propertyScope.name,
        }),
      )
      .catch(() => undefined),
  ]);

  const today = new Date();
  const futureReservations = reservations.filter((reservation: any) => {
    const checkIn = new Date(String(reservation.checkInDate || ""));
    return Number.isFinite(checkIn.getTime()) && checkIn >= today;
  }).length;
  const recentReservations = reservations.filter((reservation: any) => {
    const checkIn = new Date(String(reservation.checkInDate || ""));
    return Number.isFinite(checkIn.getTime()) && checkIn >= recentDate;
  }).length;
  const rateCoverage = rateCoverageScore(rateCalendar);
  const bookingRateCoverage = buildBookingRateCoverageSnapshot({
    rateCalendar,
    roomTypes,
    rooms,
    ratesExist: rateTemplates.length > 0 || seasons.length > 0,
  });
  const roomInventory = buildRoomInventoryHealth({
    property,
    roomTypes,
    rooms,
    reservations,
    housekeepingTasks,
  });
  const availability = buildAvailabilityCoverageHealth({
    property,
    roomTypes,
    rooms,
    reservations,
    rateCalendar,
    rateCoverage: bookingRateCoverage,
    roomInventoryHealth: roomInventory,
  });
  const paymentsFinancial = buildPaymentsFinancialHealth({
    settings: bookingSettings,
    reservations,
    paymentConnections,
    payments,
  });
  const bookingEngine = buildBookingEngineReadinessHealth({
    property,
    roomTypes,
    rooms,
    settings: bookingSettings,
    readiness: bookingReadiness,
    rateCoverage: bookingRateCoverage,
    roomInventoryHealth: roomInventory,
    availabilityHealth: availability,
    paymentsFinancialHealth: paymentsFinancial,
    paymentConnections,
  });
  const pendingItems = unique([
    rooms.length === 0 && roomTypes.length === 0 ? "Cadastrar quartos/unidades antes de ampliar a operacao." : "",
    futureReservations === 0 ? "Sem reservas futuras detectadas." : "",
    rateTemplates.length === 0 && seasons.length === 0
      ? "Tarifas ainda nao aparecem configuradas."
      : rateCoverage.available && rateCoverage.score < 95
        ? `Tarifas existem, mas cobertura dos proximos 90 dias esta em ${rateCoverage.score}%.`
        : "",
    automationRules.length === 0 ? "Automacoes/mensagens ainda nao aparecem ativas." : "",
    fnrhSettings && !fnrhSettings.enabled ? "FNRH existe, mas esta desabilitado." : "",
    usersPermissions && usersPermissions.status !== "configured"
      ? `Usuarios/permissoes: ${usersPermissions.recommendations[0] || usersPermissions.summary}`
      : "",
    roomInventory.status !== "healthy" && roomInventory.status !== "unavailable"
      ? `Inventario/housekeeping: ${roomInventory.recommendations[0] || roomInventory.summary}`
      : "",
    availability.status !== "healthy" && availability.status !== "unavailable"
      ? `Disponibilidade: ${availability.recommendations[0] || availability.summary}`
      : "",
    bookingEngine.status !== "ready" && bookingEngine.status !== "unavailable"
      ? `Booking Engine: ${bookingEngine.recommendations[0] || bookingEngine.summary}`
      : "",
    paymentsFinancial.status !== "healthy" && paymentsFinancial.status !== "unavailable"
      ? `Pagamentos/checkout: ${paymentsFinancial.recommendations[0] || paymentsFinancial.summary}`
      : "",
  ]);
  const riskSignals = unique([
    rooms.length === 0 && roomTypes.length === 0 ? "Sem inventario operacional." : "",
    futureReservations === 0 ? "Baixa previsibilidade de ocupacao futura." : "",
    rateCoverage.available && rateCoverage.score < 95
      ? "Lacunas futuras de tarifa podem bloquear venda e sincronizacao."
      : "",
    reservations.some((reservation: any) => !reservation.guestId || !reservation.roomId || !reservation.roomTypeId)
      ? "Reservas com dados incompletos."
      : "",
    ...(paymentsFinancial.status === "healthy"
      ? []
      : [...paymentsFinancial.blockingIssues, ...paymentsFinancial.warnings].slice(0, 4)),
    ...(usersPermissions?.risks || []),
    ...(roomInventory.status === "healthy" ? [] : [...roomInventory.blockingIssues, ...roomInventory.warnings].slice(0, 4)),
    ...(availability.status === "healthy" ? [] : [...availability.blockingIssues, ...availability.warnings].slice(0, 4)),
    ...(bookingEngine.status === "ready" ? [] : [...bookingEngine.blockingIssues, ...bookingEngine.warnings].slice(0, 4)),
  ]);
  const goodSignals = unique([
    rooms.length > 0 || roomTypes.length > 0 ? "Inventario operacional cadastrado." : "",
    futureReservations > 0 ? "Ha reservas futuras para operar." : "",
    rateCoverage.available && rateCoverage.score >= 95
      ? "Tarifas configuradas com cobertura futura consistente."
      : rateTemplates.length > 0 || seasons.length > 0
        ? "Tarifas configuradas, com cobertura futura a validar."
        : "",
    automationRules.length > 0 ? "Automacoes/mensagens cadastradas." : "",
    fnrhSettings?.enabled ? "FNRH digital habilitado." : "",
    channelEntitlement?.included ? "Channel manager disponivel no plano." : "",
    usersPermissions?.status === "configured"
      ? `Usuarios/permissoes configurados: ${usersPermissions.activeUsersCount} usuario(s) ativo(s).`
      : "",
    roomInventory.status === "healthy"
      ? "Inventario e housekeeping saudaveis."
      : roomInventory.goodSignals[0] || "",
    availability.status === "healthy"
      ? "Disponibilidade vendavel saudavel nos proximos 90 dias."
      : availability.goodSignals[0] || "",
    bookingEngine.status === "ready"
      ? "Booking Engine pronta para venda direta."
      : bookingEngine.goodSignals[0] || "",
    paymentsFinancial.status === "healthy"
      ? "Pagamentos e checkout direto saudaveis."
      : paymentsFinancial.goodSignals[0] || "",
  ]);
  const score = clamp(
    (property.name && property.status ? 15 : 5) +
      (rooms.length > 0 || roomTypes.length > 0 ? 20 : 0) +
      (rateCoverage.available ? Math.min(20, rateCoverage.score * 0.2) : rateTemplates.length > 0 || seasons.length > 0 ? 12 : 0) +
      (futureReservations > 0 ? 20 : recentReservations > 0 ? 10 : 0) +
      (automationRules.length > 0 ? 10 : 0) +
      (fnrhSettings?.enabled ? 10 : fnrhSettings ? 4 : 0) +
      (Array.isArray(paymentConnections) && paymentConnections.some((connection: any) => connection.status === "connected") ? 10 : 0) +
      (usersPermissions?.status === "configured" ? 10 : usersPermissions?.status === "partially_configured" ? 5 : 0) +
      (roomInventory.status === "healthy" ? 10 : roomInventory.status === "partial" ? 5 : roomInventory.status === "at_risk" ? 2 : 0) +
      (availability.status === "healthy" ? 10 : availability.status === "partial" ? 5 : availability.status === "at_risk" ? 2 : 0) +
      (bookingEngine.status !== "unavailable" ? Math.min(10, bookingEngine.score * 0.1) : 0) +
      (paymentsFinancial.status === "healthy" ? 10 : paymentsFinancial.status === "partial" ? 5 : paymentsFinancial.status === "at_risk" ? 2 : 0) -
      riskSignals.length * 4,
  );
  const nextBestStep =
    pendingItems[0] ||
    riskSignals[0] ||
    latestRun?.summary ||
    "Manter acompanhamento e revisar oportunidades de automacao.";

  return {
    propertyId: property.id,
    propertyName: property.name,
    accountId: property.organizationId,
    accountName: property.organizationId,
    status: property.status,
    score,
    level: scoreLevel(score),
    futureReservations,
    pendingItems,
    riskSignals,
    goodSignals,
    recommendations: unique([
      pendingItems[0] ? `Priorizar: ${pendingItems[0]}` : "",
      rateCoverage.available && rateCoverage.score < 95
        ? "Analisar datas sem tarifa e preparar proposta de preenchimento."
        : "",
      automationRules.length === 0 ? "Avaliar automacoes de reserva, pagamento e pre-check-in." : "",
      futureReservations > 0 && fnrhSettings?.enabled ? "Usar reservas futuras para rotina de pre-check-in/FNRH." : "",
      usersPermissions && usersPermissions.status !== "configured"
        ? usersPermissions.recommendations[0] || "Revisar usuarios e permissoes da propriedade."
        : "",
      roomInventory.status !== "healthy"
        ? roomInventory.recommendations[0] || "Revisar inventario e housekeeping da propriedade."
        : "",
      availability.status !== "healthy"
        ? availability.recommendations[0] || "Revisar disponibilidade vendavel dos proximos 90 dias."
        : "",
      bookingEngine.status !== "ready"
        ? bookingEngine.recommendations[0] || "Revisar prontidao da Booking Engine antes de venda direta."
        : "",
      paymentsFinancial.status !== "healthy"
        ? paymentsFinancial.recommendations[0] || "Revisar pagamentos e checkout direto."
        : "",
    ]),
    usersPermissions,
    roomInventory,
    availability,
    bookingEngine,
    paymentsFinancial,
    lastDiagnosisAt: latestRun?.startedAt,
    nextBestStep,
  };
};

export const listAgentCenterPropertiesHealth = async ({
  context,
  stores,
  limit,
}: {
  context: AuthContext;
  stores: AgentStoreDependencies;
  limit?: unknown;
}) => {
  const properties = (await stores.inventoryStore.listProperties(context)).slice(0, normalizeLimit(limit, 30, 50));
  const latestRuns = await listAgentCenterRuns({ limit: 100, agentCode: "roomix_property_ops_analyst" });
  const latestByProperty = new Map<string, AgentCenterRunSummary>();
  for (const run of latestRuns) {
    if (run.propertyId && !latestByProperty.has(run.propertyId)) latestByProperty.set(run.propertyId, run);
  }
  const items: AgentCenterPropertyHealth[] = [];
  for (const property of properties) {
    items.push(await buildPropertyHealthItem(context, stores, property, latestByProperty.get(property.id)));
  }
  return items;
};

const countBy = <T>(items: T[], mapper: (item: T) => string | undefined) =>
  items.reduce<Record<string, number>>((acc, item) => {
    const key = mapper(item) || "unknown";
    acc[key] = (acc[key] || 0) + 1;
    return acc;
  }, {});

const toSortedCounts = (counts: Record<string, number>, limit = 6) =>
  Object.entries(counts)
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))
    .slice(0, limit);

const recommendationsFromHealth = (health: AgentCenterPropertyHealth[]): AgentCenterRecommendation[] =>
  health
    .filter((item) => item.level === "critical" || item.level === "attention" || item.riskSignals.length > 0)
    .slice(0, 20)
    .map((item) => ({
      id: `health-${item.propertyId}`,
      propertyId: item.propertyId,
      propertyName: item.propertyName,
      accountName: item.accountName,
      priority: item.level === "critical" ? "critical" : item.riskSignals.length >= 2 ? "high" : "medium",
      reason: item.riskSignals[0] || item.pendingItems[0] || "Uso operacional precisa de revisao.",
      recommendedAction: item.nextBestStep,
      messageSuggestion: `Oi! Fizemos uma leitura da ${item.propertyName} e o melhor proximo passo e: ${item.nextBestStep}`,
      trainingTopics: item.pendingItems.slice(0, 4),
      automationOpportunities: item.recommendations.filter((entry) => /automacao|pre-check/i.test(entry)),
      detectedRisks: item.riskSignals,
      createdAt: item.lastDiagnosisAt,
      source: "health_signal",
    }));

export const listAgentCenterRecommendations = async ({
  context,
  stores,
  limit,
  propertyId,
  type,
  priority,
  status,
  sourceAgent,
  search,
}: {
  context: AuthContext;
  stores: AgentStoreDependencies;
  limit?: unknown;
  propertyId?: string;
  type?: string;
  priority?: string;
  status?: string;
  sourceAgent?: string;
  search?: string;
}) => {
  if (!stores.recommendationsStore) return [];
  const rows = await stores.recommendationsStore.listAgentRecommendations(context, {
    propertyId,
    type,
    priority,
    status: status || "active",
    sourceAgent,
    search,
    limit,
  });
  return rows.map<AgentCenterRecommendation>((row) => ({
    id: row.id,
    propertyId: row.propertyId,
    propertyName: row.propertyName,
    accountName: row.accountName || row.accountId,
    type: row.type,
    priority: row.priority,
    status: row.status,
    title: row.title,
    summary: safeText(row.summary),
    reason: safeText(row.reason || row.summary || "Recomendacao gerada pelo agente."),
    recommendedAction: safeText(row.recommendedAction),
    messageSuggestion: row.messageSuggestion ? String(row.messageSuggestion).slice(0, 1200) : undefined,
    trainingTopics: safeArray(row.trainingTopics),
    automationOpportunities: safeArray(row.automationOpportunities),
    detectedRisks: safeArray(row.detectedRisks),
    evidence: parseJson(row.evidence),
    sourceAgent: row.sourceAgent,
    sourceTool: row.sourceTool,
    sourceRunId: row.sourceRunId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    source: "recommendation_store",
  }));
};

const findingCounts = (report: TenantIsolationAuditReport) => ({
  critical: report.findings.filter((finding) => finding.severity === "critical").length,
  high: report.findings.filter((finding) => finding.severity === "high").length,
  medium: report.findings.filter((finding) => finding.severity === "medium").length,
  low: report.findings.filter((finding) => finding.severity === "low").length,
  info: report.findings.filter((finding) => finding.severity === "info").length,
});

const readSecurityGateSummary = (): AgentCenterSecurityGateSummary => {
  const reportPath = path.join(process.cwd(), "tmp", "agent-security-gate-report.json");
  const relativeReportPath = "tmp/agent-security-gate-report.json";
  if (!fs.existsSync(reportPath)) {
    return {
      status: "missing",
      reportPath: relativeReportPath,
      filesScanned: 0,
      findings: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
      activeFindings: 0,
      allowlisted: 0,
    };
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(reportPath, "utf8")) as {
      generatedAt?: string;
      status?: string;
      filesScanned?: number;
      counts?: Partial<Record<"critical" | "high" | "medium" | "low" | "info", number>>;
      activeFindings?: unknown[];
      allowlistedCount?: number;
    };
    return {
      status: parsed.status === "FAIL" ? "FAIL" : "PASS",
      generatedAt: parsed.generatedAt,
      reportPath: relativeReportPath,
      filesScanned: Number(parsed.filesScanned || 0),
      findings: {
        critical: Number(parsed.counts?.critical || 0),
        high: Number(parsed.counts?.high || 0),
        medium: Number(parsed.counts?.medium || 0),
        low: Number(parsed.counts?.low || 0),
        info: Number(parsed.counts?.info || 0),
      },
      activeFindings: Array.isArray(parsed.activeFindings) ? parsed.activeFindings.length : 0,
      allowlisted: Number(parsed.allowlistedCount || 0),
    };
  } catch {
    return {
      status: "missing",
      reportPath: relativeReportPath,
      filesScanned: 0,
      findings: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
      activeFindings: 0,
      allowlisted: 0,
    };
  }
};

export const getAgentCenterSummary = async ({
  context,
  stores,
}: {
  context: AuthContext;
  stores: AgentStoreDependencies;
}) => {
  const [propertiesHealth, runs, recommendations] = await Promise.all([
    listAgentCenterPropertiesHealth({ context, stores, limit: 30 }),
    listAgentCenterRuns({ limit: 100 }),
    listAgentCenterRecommendations({ context, stores, limit: 50 }),
  ]);
  const securityReport = buildTenantIsolationAuditReport(process.cwd());
  const toolCounts = countBy(runs.flatMap((run) => run.toolsCalled), (toolName) => toolName);
  const agentCounts = countBy(runs, (run) => run.agent);
  const averageScore =
    propertiesHealth.length > 0
      ? clamp(propertiesHealth.reduce((sum, property) => sum + property.score, 0) / propertiesHealth.length)
      : 0;

  return redactAgentSensitiveData({
    generatedAt: new Date().toISOString(),
    operationalHealth: {
      totalProperties: propertiesHealth.length,
      healthy: propertiesHealth.filter((item) => item.level === "healthy").length,
      excellent: propertiesHealth.filter((item) => item.level === "excellent").length,
      attention: propertiesHealth.filter((item) => item.level === "attention").length,
      critical: propertiesHealth.filter((item) => item.level === "critical").length,
      averageScore,
    },
    security: {
      overallRisk: securityReport.overallRisk,
      findingsBySeverity: findingCounts(securityReport),
      positiveControls: securityReport.positiveControls.length,
      testsRecommended: securityReport.testsRecommended.length,
      inconclusiveAreas: securityReport.surfaceAreas.filter((area) => area.status === "inconclusive").length,
    },
    securityGate: readSecurityGateSummary(),
    llmProvider: getAgentLlmProviderStatus(),
    agentUsage: {
      totalRuns: runs.length,
      errorRuns: runs.filter((run) => run.status === "failed" || run.errorCode).length,
      lastRun: runs[0],
      toolsMostCalled: toSortedCounts(toolCounts),
      agentsMostUsed: toSortedCounts(agentCounts),
    },
    recommendations: {
      total: recommendations.length,
      pending: recommendations.filter((item) => item.priority !== "low").length,
      followUpProperties: unique(recommendations.map((item) => item.propertyId || "")).length,
      automationOpportunities: recommendations.reduce((sum, item) => sum + item.automationOpportunities.length, 0),
      lowUsageAccounts: propertiesHealth.filter((item) => item.level === "critical" || item.score < 50).length,
    },
  });
};

export const sanitizeAgentCenterResponse = (response: AgentChatResponse) =>
  redactAgentSensitiveData(response) as AgentChatResponse;
