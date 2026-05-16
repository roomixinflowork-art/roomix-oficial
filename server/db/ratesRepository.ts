import crypto from "node:crypto";
import type { Pool, PoolClient } from "pg";
import {
  closePostgresPool,
  getDatabaseProvider,
  openPostgresPool,
  openRoomixDatabase,
  type DatabaseProvider,
  type RoomixDatabase,
  type RoomixPostgresPool,
} from "./database.ts";
import { sanitizeAuditDetails, SecurityError, type AuthContext } from "../security.ts";
import type {
  ApplyRatePayload,
  ConfirmRatePreviewPayload,
  CopyRatePeriodPayload,
  CreateRateRestrictionPayload,
  CreateRateTemplatePayload,
  CreateSeasonPayload,
  GenerateRatePreviewPayload,
  RateActionType,
  RateApplication,
  RateCalendarCell,
  RateCalendarFilters,
  RateChangeHistory,
  RateException,
  RatePreview,
  RatePreviewConflict,
  RatePreviewOptions,
  RateRestriction,
  RateScopeType,
  RateSourceType,
  RateTemplate,
  RateTemplateStatus,
  RateWeekday,
  Season,
  SeasonStatus,
  UpdateRateTemplatePayload,
  WeekdayPrice,
} from "../../src/types/rates.ts";

export type RateExceptionInput = Omit<RateException, "id" | "propertyId"> & {
  propertyId?: string;
};

export type UpdateSeasonPayload = Partial<CreateSeasonPayload>;
export type UpdateRateRestrictionPayload = Partial<CreateRateRestrictionPayload>;
export type UpdateRateExceptionPayload = Partial<RateExceptionInput>;
export type ApplyRateRequestPayload = ApplyRatePayload & { previewId?: string };
export type CopyRatePeriodRequestPayload = CopyRatePeriodPayload & { previewId?: string };

type SqlValue = string | number | boolean | null;
type Queryable = Pool | PoolClient;

type PropertyRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
  workspace_id: string;
  currency?: string | null;
};

type RoomTypeRow = {
  id: string;
  property_id: string;
};

type RoomRow = {
  id: string;
  property_id: string;
  room_type_id: string;
};

type RateTemplateRow = {
  id: string;
  property_id: string;
  name: string;
  description: string | null;
  base_amount: number | string;
  currency: string;
  status: RateTemplateStatus;
  last_used_at: string | Date | null;
  created_at: string | Date;
  updated_at: string | Date;
};

type RateApplicationRow = {
  id: string;
  property_id: string;
  rate_template_id: string | null;
  source_type: RateSourceType;
  start_date: string | Date;
  end_date: string | Date;
  scope_type: RateScopeType;
  default_price: number | string | null;
  preserve_exceptions: number | boolean;
  replace_existing: number | boolean;
  apply_only_empty_dates: number | boolean;
  include_min_nights: number | boolean;
  include_restrictions: number | boolean;
  created_at: string | Date;
  updated_at: string | Date;
};

type SeasonRow = {
  id: string;
  property_id: string;
  name: string;
  start_date: string | Date;
  end_date: string | Date;
  rate_template_id: string;
  color: string;
  status: SeasonStatus;
  scope_type: RateScopeType;
  created_at?: string | Date;
};

type RateRestrictionRow = {
  id: string;
  property_id: string;
  start_date: string | Date;
  end_date: string | Date;
  min_nights: number | string;
  closed_to_arrival: number | boolean;
  closed_to_departure: number | boolean;
  stop_sell: number | boolean;
  package_name: string | null;
  holiday_name: string | null;
  scope_type: RateScopeType;
};

type RateExceptionRow = {
  id: string;
  property_id: string;
  date: string | Date;
  scope_type: RateScopeType;
  room_type_id: string | null;
  room_id: string | null;
  amount: number | string;
  reason: string;
  source: RateSourceType;
};

type RatePreviewRow = {
  id: string;
  property_id: string;
  action_type: RateActionType;
  payload_json: string | Record<string, unknown>;
  preview_json: string | Record<string, unknown>;
  status: "generated" | "confirmed" | "expired";
};

type RateChangeHistoryRow = {
  id: string;
  property_id: string;
  action_type: RateActionType;
  actor_name: string;
  actor_role: string;
  created_at: string | Date;
  period_start: string | Date | null;
  period_end: string | Date | null;
  scope_summary: string;
  summary: string;
  metadata_json: string | Record<string, unknown> | null;
};

type CalendarTarget = {
  roomTypeId?: string;
  roomId?: string;
};

type InternalApplication = RateApplication & {
  createdAt: string;
};

export type RatesStore = {
  provider: DatabaseProvider;
  close(): Promise<void>;
  listRateTemplates(context: AuthContext, propertyId: string): Promise<RateTemplate[]>;
  createRateTemplate(context: AuthContext, propertyId: string, input: CreateRateTemplatePayload): Promise<RateTemplate>;
  updateRateTemplate(context: AuthContext, propertyId: string, templateId: string, input: UpdateRateTemplatePayload): Promise<RateTemplate>;
  deleteRateTemplate(context: AuthContext, propertyId: string, templateId: string): Promise<{ id: string; deleted: true }>;
  listSeasons(context: AuthContext, propertyId: string): Promise<Season[]>;
  createSeason(context: AuthContext, propertyId: string, input: CreateSeasonPayload): Promise<Season>;
  updateSeason(context: AuthContext, propertyId: string, seasonId: string, input: UpdateSeasonPayload): Promise<Season>;
  deleteSeason(context: AuthContext, propertyId: string, seasonId: string): Promise<{ id: string; deleted: true }>;
  listRateRestrictions(context: AuthContext, propertyId: string): Promise<RateRestriction[]>;
  createRateRestriction(context: AuthContext, propertyId: string, input: CreateRateRestrictionPayload): Promise<RateRestriction>;
  updateRateRestriction(context: AuthContext, propertyId: string, restrictionId: string, input: UpdateRateRestrictionPayload): Promise<RateRestriction>;
  deleteRateRestriction(context: AuthContext, propertyId: string, restrictionId: string): Promise<{ id: string; deleted: true }>;
  listRateExceptions(context: AuthContext, propertyId: string): Promise<RateException[]>;
  createRateException(context: AuthContext, propertyId: string, input: RateExceptionInput): Promise<RateException>;
  updateRateException(context: AuthContext, propertyId: string, exceptionId: string, input: UpdateRateExceptionPayload): Promise<RateException>;
  deleteRateException(context: AuthContext, propertyId: string, exceptionId: string): Promise<{ id: string; deleted: true }>;
  getRateCalendar(context: AuthContext, propertyId: string, filters: RateCalendarFilters): Promise<RateCalendarCell[]>;
  generateRatePreview(context: AuthContext, propertyId: string, payload: GenerateRatePreviewPayload): Promise<RatePreview>;
  applyRate(context: AuthContext, propertyId: string, payload: ApplyRateRequestPayload): Promise<RateApplication>;
  copyRatePeriod(context: AuthContext, propertyId: string, payload: CopyRatePeriodRequestPayload): Promise<RateApplication | null>;
  confirmRatePreview(context: AuthContext, propertyId: string, payload: ConfirmRatePreviewPayload): Promise<RatePreview>;
  listRateChangeHistory(context: AuthContext, propertyId: string): Promise<RateChangeHistory[]>;
  createRateChangeHistory(
    context: AuthContext,
    propertyId: string,
    input: {
      actionType: RateActionType;
      periodStart?: string | null;
      periodEnd?: string | null;
      scopeSummary: string;
      summary: string;
      metadata?: Record<string, unknown>;
    },
  ): Promise<RateChangeHistory>;
};

const nowIso = () => new Date().toISOString();

const toPgSql = (sql: string) => {
  let index = 0;
  return sql.replace(/\?/g, () => `$${++index}`);
};

const sqliteValue = (value: SqlValue) => {
  if (typeof value === "boolean") return value ? 1 : 0;
  return value;
};

class SqlExecutor {
  constructor(
    readonly provider: DatabaseProvider,
    private readonly sqliteDb?: RoomixDatabase,
    private readonly pgPool?: RoomixPostgresPool,
    private readonly pgClient?: PoolClient,
  ) {}

  async all<T>(sql: string, params: SqlValue[] = []) {
    if (this.provider === "sqlite") {
      return this.sqliteDb!.prepare(sql).all(...params.map(sqliteValue)) as T[];
    }
    const result = await this.pgQueryable().query<T>(toPgSql(sql), params);
    return result.rows;
  }

  async get<T>(sql: string, params: SqlValue[] = []) {
    if (this.provider === "sqlite") {
      return this.sqliteDb!.prepare(sql).get(...params.map(sqliteValue)) as T | undefined;
    }
    const result = await this.pgQueryable().query<T>(toPgSql(sql), params);
    return result.rows[0];
  }

  async run(sql: string, params: SqlValue[] = []) {
    if (this.provider === "sqlite") {
      const result = this.sqliteDb!.prepare(sql).run(...params.map(sqliteValue));
      return { changes: Number(result.changes || 0) };
    }
    const result = await this.pgQueryable().query(toPgSql(sql), params);
    return { changes: Number(result.rowCount || 0) };
  }

  async transaction<T>(fn: (tx: SqlExecutor) => Promise<T>) {
    if (this.provider === "sqlite") {
      this.sqliteDb!.exec("BEGIN;");
      try {
        const value = await fn(this);
        this.sqliteDb!.exec("COMMIT;");
        return value;
      } catch (error) {
        this.sqliteDb!.exec("ROLLBACK;");
        throw error;
      }
    }

    const client = await this.pgPool!.connect();
    const tx = new SqlExecutor("postgres", undefined, this.pgPool, client);
    try {
      await client.query("BEGIN");
      const value = await fn(tx);
      await client.query("COMMIT");
      return value;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  private pgQueryable(): Queryable {
    return this.pgClient || this.pgPool!;
  }
}

const cleanText = (value: unknown) => {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return text || null;
};

const requiredText = (value: unknown, code: string) => {
  const text = cleanText(value);
  if (!text) throw new SecurityError(400, code);
  return text;
};

const optionalNumber = (value: unknown, fallback: number | null, code: string, min = 0) => {
  if (value === undefined || value === null || value === "") return fallback;
  const number = Number(value);
  if (!Number.isFinite(number) || number < min) throw new SecurityError(400, code);
  return number;
};

const requiredNumber = (value: unknown, code: string, min = 0) => {
  const number = optionalNumber(value, null, code, min);
  if (number === null) throw new SecurityError(400, code);
  return number;
};

const optionalBool = (value: unknown, fallback: boolean) => {
  if (value === undefined || value === null) return fallback;
  return value === true || value === 1 || value === "1" || value === "true";
};

const ensureOneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T, code: string) => {
  if (value === undefined || value === null || value === "") return fallback;
  if (allowed.includes(value as T)) return value as T;
  throw new SecurityError(400, code);
};

const normalizeDate = (value: unknown, code: string) => {
  const text = requiredText(value, code);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new SecurityError(400, code);
  const date = new Date(`${text}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== text) {
    throw new SecurityError(400, code);
  }
  return text;
};

const ensurePeriod = (startDate: string, endDate: string) => {
  if (endDate < startDate) throw new SecurityError(400, "RATE_PERIOD_INVALID");
};

const toDateKey = (value: string | Date | null | undefined) => {
  if (!value) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
};

const toDateTime = (value: string | Date | null | undefined) => {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
};

const parseJson = (value: string | Record<string, unknown> | null | undefined) => {
  if (!value) return {};
  if (typeof value === "object") return value;
  try {
    return JSON.parse(value) as Record<string, unknown>;
  } catch {
    return {};
  }
};

const truthy = (value: number | boolean | null | undefined) => value === true || value === 1;

const dateRange = (startDate: string, endDate: string) => {
  const dates: string[] = [];
  const current = new Date(`${startDate}T00:00:00.000Z`);
  const end = new Date(`${endDate}T00:00:00.000Z`);
  while (current <= end) {
    dates.push(current.toISOString().slice(0, 10));
    current.setUTCDate(current.getUTCDate() + 1);
  }
  return dates;
};

const shiftDate = (date: string, days: number) => {
  const shifted = new Date(`${date}T00:00:00.000Z`);
  shifted.setUTCDate(shifted.getUTCDate() + days);
  return shifted.toISOString().slice(0, 10);
};

const diffDays = (startDate: string, endDate: string) =>
  Math.round((new Date(`${endDate}T00:00:00.000Z`).getTime() - new Date(`${startDate}T00:00:00.000Z`).getTime()) / 86_400_000);

const weekdayOf = (date: string) => new Date(`${date}T00:00:00.000Z`).getUTCDay() as RateWeekday;

const templateFromRow = (row: RateTemplateRow): RateTemplate => ({
  id: row.id,
  propertyId: row.property_id,
  name: row.name,
  description: row.description || "",
  baseAmount: Number(row.base_amount),
  currency: row.currency,
  status: row.status,
  lastUsedAt: toDateTime(row.last_used_at),
  createdAt: toDateTime(row.created_at) || nowIso(),
  updatedAt: toDateTime(row.updated_at) || nowIso(),
});

const applicationFromRow = (
  row: RateApplicationRow,
  weekdayPrices: WeekdayPrice[],
  roomTypeIds: string[],
  roomIds: string[],
): InternalApplication => ({
  id: row.id,
  propertyId: row.property_id,
  rateTemplateId: row.rate_template_id || undefined,
  sourceType: row.source_type,
  startDate: toDateKey(row.start_date),
  endDate: toDateKey(row.end_date),
  scopeType: row.scope_type,
  roomTypeIds,
  roomIds,
  weekdays: weekdayPrices.filter((item) => item.enabled).map((item) => item.weekday),
  weekdayPrices,
  defaultPrice: row.default_price === null ? null : Number(row.default_price),
  preserveExceptions: truthy(row.preserve_exceptions),
  replaceExisting: truthy(row.replace_existing),
  applyOnlyEmptyDates: truthy(row.apply_only_empty_dates),
  includeMinNights: truthy(row.include_min_nights),
  includeRestrictions: truthy(row.include_restrictions),
  createdAt: toDateTime(row.created_at) || nowIso(),
  updatedAt: toDateTime(row.updated_at) || nowIso(),
});

const seasonFromRow = (row: SeasonRow, roomTypeIds: string[], roomIds: string[]): Season => ({
  id: row.id,
  propertyId: row.property_id,
  name: row.name,
  startDate: toDateKey(row.start_date),
  endDate: toDateKey(row.end_date),
  rateTemplateId: row.rate_template_id,
  color: row.color,
  status: row.status,
  scopeType: row.scope_type,
  roomTypeIds,
  roomIds,
});

const restrictionFromRow = (row: RateRestrictionRow, roomTypeIds: string[], roomIds: string[]): RateRestriction => ({
  id: row.id,
  propertyId: row.property_id,
  startDate: toDateKey(row.start_date),
  endDate: toDateKey(row.end_date),
  minNights: Number(row.min_nights),
  closedToArrival: truthy(row.closed_to_arrival),
  closedToDeparture: truthy(row.closed_to_departure),
  stopSell: truthy(row.stop_sell),
  packageName: row.package_name || undefined,
  holidayName: row.holiday_name || undefined,
  scopeType: row.scope_type,
  roomTypeIds,
  roomIds,
});

const exceptionFromRow = (row: RateExceptionRow): RateException => ({
  id: row.id,
  propertyId: row.property_id,
  date: toDateKey(row.date),
  scopeType: row.scope_type,
  roomTypeId: row.room_type_id || undefined,
  roomId: row.room_id || undefined,
  amount: Number(row.amount),
  reason: row.reason,
  source: row.source,
});

const historyFromRow = (row: RateChangeHistoryRow): RateChangeHistory => {
  const metadata = parseJson(row.metadata_json);
  const scope = (metadata.scope && typeof metadata.scope === "object" ? metadata.scope : {}) as {
    scopeType?: RateScopeType;
    roomTypeIds?: string[];
    roomIds?: string[];
  };
  return {
    id: row.id,
    propertyId: row.property_id,
    actionType: row.action_type,
    actorName: row.actor_name,
    actorRole: row.actor_role,
    createdAt: toDateTime(row.created_at) || nowIso(),
    period: {
      startDate: toDateKey(row.period_start),
      endDate: toDateKey(row.period_end),
    },
    scope: {
      scopeType: scope.scopeType || "property",
      roomTypeIds: Array.isArray(scope.roomTypeIds) ? scope.roomTypeIds : [],
      roomIds: Array.isArray(scope.roomIds) ? scope.roomIds : [],
    },
    summary: row.summary,
    metadata,
  };
};

const basePreviewOptions = (input: {
  preserveExceptions?: boolean;
  replaceExisting?: boolean;
  includeMinNights?: boolean;
  includeRestrictions?: boolean;
  copyMinNights?: boolean;
  copyRestrictions?: boolean;
}): RatePreviewOptions => ({
  applyPrice: true,
  copyMinNights: Boolean(input.includeMinNights || input.copyMinNights),
  copyRestrictions: Boolean(input.includeRestrictions || input.copyRestrictions),
  preserveExceptions: input.preserveExceptions !== false,
  replaceExceptions: input.replaceExisting === true && input.preserveExceptions === false,
});

const isEventSeason = (season: Season) => /feriado|reveillon|natal|ano novo|evento|pacote/i.test(season.name);

const matchesScopedTarget = (
  scopeType: RateScopeType,
  roomTypeIds: string[],
  roomIds: string[],
  target: CalendarTarget,
) => {
  if (scopeType === "property") return true;
  if (scopeType === "room_type") return Boolean(target.roomTypeId && roomTypeIds.includes(target.roomTypeId));
  return Boolean(target.roomId && roomIds.includes(target.roomId));
};

const scopeSummary = (scopeType: RateScopeType, roomTypeIds: string[], roomIds: string[]) => {
  if (scopeType === "property") return "Toda a propriedade";
  if (scopeType === "room_type") return `${roomTypeIds.length} categoria(s)`;
  return `${roomIds.length} unidade(s)`;
};

export const createRatesStore = (executor: SqlExecutor, close: () => Promise<void>): RatesStore => {
  const getPropertyRow = async (context: AuthContext, propertyId: string) => {
    if (!propertyId) throw new SecurityError(400, "PROPERTY_REQUIRED");
    const row = await executor.get<PropertyRow>(
      `SELECT id, tenant_id, organization_id, workspace_id, currency
       FROM properties
       WHERE id = ? AND tenant_id = ? AND status = 'active' AND deleted_at IS NULL
       LIMIT 1`,
      [propertyId, context.tenantId],
    );
    if (!row) throw new SecurityError(404, "PROPERTY_NOT_FOUND");
    if (context.canAccessAllProperties || context.securityRole === "SUPER_ADMIN_ROOMIX") return row;

    const membership = await executor.get<{ id: string }>(
      `SELECT id FROM user_property_access
       WHERE tenant_id = ? AND property_id = ? AND user_id = ? AND status = 'active' AND deleted_at IS NULL
       LIMIT 1`,
      [context.tenantId, propertyId, context.actorUserId],
    );
    if (!membership || !context.allowedPropertyIds.includes(propertyId)) {
      throw new SecurityError(403, "PROPERTY_FORBIDDEN");
    }
    return row;
  };

  const getTemplateRow = async (context: AuthContext, propertyId: string, templateId: string) => {
    await getPropertyRow(context, propertyId);
    const row = await executor.get<RateTemplateRow>(
      `SELECT * FROM rate_templates
       WHERE id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL
       LIMIT 1`,
      [templateId, propertyId, context.tenantId],
    );
    if (!row) throw new SecurityError(404, "RATE_TEMPLATE_NOT_FOUND");
    return row;
  };

  const getSeasonRow = async (context: AuthContext, propertyId: string, seasonId: string) => {
    await getPropertyRow(context, propertyId);
    const row = await executor.get<SeasonRow>(
      `SELECT * FROM seasons
       WHERE id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL
       LIMIT 1`,
      [seasonId, propertyId, context.tenantId],
    );
    if (!row) throw new SecurityError(404, "SEASON_NOT_FOUND");
    return row;
  };

  const getRestrictionRow = async (context: AuthContext, propertyId: string, restrictionId: string) => {
    await getPropertyRow(context, propertyId);
    const row = await executor.get<RateRestrictionRow>(
      `SELECT * FROM rate_restrictions
       WHERE id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL
       LIMIT 1`,
      [restrictionId, propertyId, context.tenantId],
    );
    if (!row) throw new SecurityError(404, "RATE_RESTRICTION_NOT_FOUND");
    return row;
  };

  const getExceptionRow = async (context: AuthContext, propertyId: string, exceptionId: string) => {
    await getPropertyRow(context, propertyId);
    const row = await executor.get<RateExceptionRow>(
      `SELECT * FROM rate_exceptions
       WHERE id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL
       LIMIT 1`,
      [exceptionId, propertyId, context.tenantId],
    );
    if (!row) throw new SecurityError(404, "RATE_EXCEPTION_NOT_FOUND");
    return row;
  };

  const listRoomTypeRows = async (context: AuthContext, propertyId: string) =>
    executor.all<RoomTypeRow>(
      `SELECT id, property_id FROM room_types
       WHERE property_id = ? AND tenant_id = ? AND deleted_at IS NULL
       ORDER BY name ASC`,
      [propertyId, context.tenantId],
    );

  const listRoomRows = async (context: AuthContext, propertyId: string) =>
    executor.all<RoomRow>(
      `SELECT id, property_id, room_type_id FROM rooms
       WHERE property_id = ? AND tenant_id = ? AND deleted_at IS NULL
       ORDER BY number ASC`,
      [propertyId, context.tenantId],
    );

  const validateScope = async (
    context: AuthContext,
    propertyId: string,
    rawScopeType: unknown,
    rawRoomTypeIds: unknown,
    rawRoomIds: unknown,
  ) => {
    const scopeType = ensureOneOf(
      rawScopeType,
      ["property", "room_type", "room"] as const,
      "property",
      "RATE_SCOPE_INVALID",
    );
    const roomTypeIds = Array.isArray(rawRoomTypeIds)
      ? [...new Set(rawRoomTypeIds.map((item) => String(item)).filter(Boolean))]
      : [];
    const roomIds = Array.isArray(rawRoomIds)
      ? [...new Set(rawRoomIds.map((item) => String(item)).filter(Boolean))]
      : [];

    const [roomTypes, rooms] = await Promise.all([
      listRoomTypeRows(context, propertyId),
      listRoomRows(context, propertyId),
    ]);
    const knownRoomTypes = new Set(roomTypes.map((row) => row.id));
    const knownRooms = new Set(rooms.map((row) => row.id));

    if (roomTypeIds.some((id) => !knownRoomTypes.has(id))) {
      throw new SecurityError(403, "ROOM_TYPE_FORBIDDEN");
    }
    if (roomIds.some((id) => !knownRooms.has(id))) {
      throw new SecurityError(403, "ROOM_FORBIDDEN");
    }
    if (scopeType === "room_type" && roomTypeIds.length === 0) {
      throw new SecurityError(400, "RATE_ROOM_TYPE_SCOPE_REQUIRED");
    }
    if (scopeType === "room" && roomIds.length === 0) {
      throw new SecurityError(400, "RATE_ROOM_SCOPE_REQUIRED");
    }

    return {
      scopeType,
      roomTypeIds: scopeType === "room_type" ? roomTypeIds : [],
      roomIds: scopeType === "room" ? roomIds : [],
    };
  };

  const listIds = async (table: string, idColumn: string, ownerColumn: string, ownerId: string) =>
    (
      await executor.all<{ id: string }>(
        `SELECT ${idColumn} AS id FROM ${table}
         WHERE ${ownerColumn} = ?
         ORDER BY ${idColumn} ASC`,
        [ownerId],
      )
    ).map((row) => row.id);

  const listWeekdayPrices = async (applicationId: string): Promise<WeekdayPrice[]> =>
    (
      await executor.all<{ weekday: number; amount: number | string; enabled: number | boolean }>(
        `SELECT weekday, amount, enabled
         FROM rate_weekday_prices
         WHERE rate_application_id = ?
         ORDER BY weekday ASC`,
        [applicationId],
      )
    ).map((row) => ({
      weekday: Number(row.weekday) as RateWeekday,
      amount: Number(row.amount),
      enabled: truthy(row.enabled),
    }));

  const listApplicationsInternal = async (context: AuthContext, propertyId: string) => {
    await getPropertyRow(context, propertyId);
    const rows = await executor.all<RateApplicationRow>(
      `SELECT * FROM rate_applications
       WHERE property_id = ? AND tenant_id = ? AND deleted_at IS NULL
       ORDER BY created_at DESC`,
      [propertyId, context.tenantId],
    );
    const applications: InternalApplication[] = [];
    for (const row of rows) {
      const roomTypeIds = await listIds(
        "rate_application_room_types",
        "room_type_id",
        "rate_application_id",
        row.id,
      );
      const roomIds = await listIds("rate_application_rooms", "room_id", "rate_application_id", row.id);
      const weekdayPrices = await listWeekdayPrices(row.id);
      applications.push(applicationFromRow(row, weekdayPrices, roomTypeIds, roomIds));
    }
    return applications;
  };

  const insertMappings = async (
    tx: SqlExecutor,
    ownerId: string,
    roomTypeIds: string[],
    roomIds: string[],
    owner: "rate_application" | "season" | "rate_restriction",
  ) => {
    const roomTypeTable =
      owner === "rate_application"
        ? "rate_application_room_types"
        : owner === "season"
          ? "season_room_types"
          : "rate_restriction_room_types";
    const roomTable =
      owner === "rate_application"
        ? "rate_application_rooms"
        : owner === "season"
          ? "season_rooms"
          : "rate_restriction_rooms";
    const ownerColumn =
      owner === "rate_application"
        ? "rate_application_id"
        : owner === "season"
          ? "season_id"
          : "rate_restriction_id";

    await tx.run(`DELETE FROM ${roomTypeTable} WHERE ${ownerColumn} = ?`, [ownerId]);
    await tx.run(`DELETE FROM ${roomTable} WHERE ${ownerColumn} = ?`, [ownerId]);
    for (const roomTypeId of roomTypeIds) {
      await tx.run(
        `INSERT INTO ${roomTypeTable} (${ownerColumn}, room_type_id) VALUES (?, ?)`,
        [ownerId, roomTypeId],
      );
    }
    for (const roomId of roomIds) {
      await tx.run(`INSERT INTO ${roomTable} (${ownerColumn}, room_id) VALUES (?, ?)`, [ownerId, roomId]);
    }
  };

  const normalizeWeekdayPrices = (input: {
    weekdayPrices?: unknown;
    weekdays?: unknown;
    defaultPrice?: unknown;
    template?: RateTemplate | null;
  }) => {
    const configured = Array.isArray(input.weekdayPrices)
      ? input.weekdayPrices.map((item) => item as Partial<WeekdayPrice>)
      : [];
    const enabledWeekdays = Array.isArray(input.weekdays)
      ? new Set(input.weekdays.map((item) => Number(item)).filter((item) => item >= 0 && item <= 6))
      : null;
    const defaultAmount =
      optionalNumber(input.defaultPrice, null, "RATE_PRICE_INVALID", 0) ?? input.template?.baseAmount ?? null;
    const prices: WeekdayPrice[] = [];

    for (let weekday = 0; weekday <= 6; weekday += 1) {
      const provided = configured.find((item) => Number(item.weekday) === weekday);
      const enabled = provided?.enabled === undefined ? enabledWeekdays?.has(weekday) ?? true : Boolean(provided.enabled);
      const rawAmount = (provided as { amount?: unknown } | undefined)?.amount;
      const amount =
        rawAmount === undefined || rawAmount === null || rawAmount === ""
          ? defaultAmount
          : requiredNumber(rawAmount, "RATE_PRICE_INVALID", 0);
      if (enabled && (amount === null || amount <= 0)) throw new SecurityError(400, "RATE_PRICE_INVALID");
      prices.push({
        weekday: weekday as RateWeekday,
        amount: amount || 0,
        enabled,
      });
    }

    if (!prices.some((item) => item.enabled)) throw new SecurityError(400, "RATE_WEEKDAY_REQUIRED");
    return prices;
  };

  const amountForDate = (
    date: string,
    weekdayPrices: WeekdayPrice[],
    defaultPrice: number | null,
    template?: RateTemplate | null,
  ) => {
    const weekday = weekdayOf(date);
    const price = weekdayPrices.find((item) => item.weekday === weekday && item.enabled);
    if (price) return price.amount;
    return defaultPrice ?? template?.baseAmount ?? null;
  };

  const resolveTargets = async (
    context: AuthContext,
    propertyId: string,
    scopeType: RateScopeType = "room_type",
    roomTypeIds: string[] = [],
    roomIds: string[] = [],
  ): Promise<CalendarTarget[]> => {
    const [roomTypes, rooms] = await Promise.all([
      listRoomTypeRows(context, propertyId),
      listRoomRows(context, propertyId),
    ]);
    if (scopeType === "room") {
      const ids = roomIds.length ? roomIds : rooms.map((row) => row.id);
      return rooms
        .filter((row) => ids.includes(row.id))
        .map((row) => ({ roomId: row.id, roomTypeId: row.room_type_id }));
    }
    const ids = scopeType === "room_type" && roomTypeIds.length ? roomTypeIds : roomTypes.map((row) => row.id);
    return roomTypes.filter((row) => ids.includes(row.id)).map((row) => ({ roomTypeId: row.id }));
  };

  const listSeasonsInternal = async (context: AuthContext, propertyId: string) => {
    await getPropertyRow(context, propertyId);
    const rows = await executor.all<SeasonRow>(
      `SELECT * FROM seasons
       WHERE property_id = ? AND tenant_id = ? AND deleted_at IS NULL
       ORDER BY start_date ASC, name ASC`,
      [propertyId, context.tenantId],
    );
    const seasons: Season[] = [];
    for (const row of rows) {
      seasons.push(
        seasonFromRow(
          row,
          await listIds("season_room_types", "room_type_id", "season_id", row.id),
          await listIds("season_rooms", "room_id", "season_id", row.id),
        ),
      );
    }
    return seasons;
  };

  const listRestrictionsInternal = async (context: AuthContext, propertyId: string) => {
    await getPropertyRow(context, propertyId);
    const rows = await executor.all<RateRestrictionRow>(
      `SELECT * FROM rate_restrictions
       WHERE property_id = ? AND tenant_id = ? AND deleted_at IS NULL
       ORDER BY start_date ASC, end_date ASC`,
      [propertyId, context.tenantId],
    );
    const restrictions: RateRestriction[] = [];
    for (const row of rows) {
      restrictions.push(
        restrictionFromRow(
          row,
          await listIds("rate_restriction_room_types", "room_type_id", "rate_restriction_id", row.id),
          await listIds("rate_restriction_rooms", "room_id", "rate_restriction_id", row.id),
        ),
      );
    }
    return restrictions;
  };

  const listExceptionsInternal = async (context: AuthContext, propertyId: string) => {
    await getPropertyRow(context, propertyId);
    return (
      await executor.all<RateExceptionRow>(
        `SELECT * FROM rate_exceptions
         WHERE property_id = ? AND tenant_id = ? AND deleted_at IS NULL
         ORDER BY date ASC`,
        [propertyId, context.tenantId],
      )
    ).map(exceptionFromRow);
  };

  const calendarFor = async (context: AuthContext, propertyId: string, filters: RateCalendarFilters) => {
    await getPropertyRow(context, propertyId);
    const startDate = normalizeDate(filters.startDate, "RATE_START_DATE_INVALID");
    const endDate = normalizeDate(filters.endDate, "RATE_END_DATE_INVALID");
    ensurePeriod(startDate, endDate);
    const targets = await resolveTargets(
      context,
      propertyId,
      filters.scopeType || "room_type",
      filters.roomTypeIds || [],
      filters.roomIds || [],
    );
    const [templates, seasons, restrictions, exceptions, applications] = await Promise.all([
      executor
        .all<RateTemplateRow>(
          `SELECT * FROM rate_templates
           WHERE property_id = ? AND tenant_id = ? AND deleted_at IS NULL`,
          [propertyId, context.tenantId],
        )
        .then((rows) => rows.map(templateFromRow)),
      listSeasonsInternal(context, propertyId),
      listRestrictionsInternal(context, propertyId),
      listExceptionsInternal(context, propertyId),
      listApplicationsInternal(context, propertyId),
    ]);
    const templateById = new Map(templates.map((template) => [template.id, template]));

    const cells: RateCalendarCell[] = [];
    for (const date of dateRange(startDate, endDate)) {
      for (const target of targets) {
        const matchingRestrictions = restrictions.filter(
          (restriction) =>
            restriction.startDate <= date &&
            restriction.endDate >= date &&
            matchesScopedTarget(restriction.scopeType, restriction.roomTypeIds, restriction.roomIds, target),
        );
        const restrictionLabels = matchingRestrictions
          .flatMap((restriction) => [
            restriction.packageName,
            restriction.holidayName,
            restriction.stopSell ? "Stop sell" : null,
            restriction.closedToArrival ? "Fechado chegada" : null,
            restriction.closedToDeparture ? "Fechado saida" : null,
          ])
          .filter((item): item is string => Boolean(item));
        const minNights = matchingRestrictions.reduce((max, restriction) => Math.max(max, restriction.minNights), 1);
        const restrictionSummary = {
          closedToArrival: matchingRestrictions.some((restriction) => restriction.closedToArrival),
          closedToDeparture: matchingRestrictions.some((restriction) => restriction.closedToDeparture),
          stopSell: matchingRestrictions.some((restriction) => restriction.stopSell),
          labels: [...new Set(restrictionLabels)],
        };

        const exception = exceptions.find((item) => {
          if (item.date !== date) return false;
          if (item.scopeType === "room") return Boolean(target.roomId && item.roomId === target.roomId);
          if (item.scopeType === "room_type") return Boolean(target.roomTypeId && item.roomTypeId === target.roomTypeId);
          return item.scopeType === "property";
        });
        if (exception) {
          cells.push({
            date,
            propertyId,
            roomTypeId: target.roomTypeId,
            roomId: target.roomId,
            finalAmount: exception.amount,
            sourceType: "exception",
            sourceLabel: exception.reason,
            minNights,
            restrictions: restrictionSummary,
            hasException: true,
            hasConflict: false,
            isMissingRate: false,
          });
          continue;
        }

        const matchingSeasons = seasons
          .filter(
            (season) =>
              season.status === "active" &&
              season.startDate <= date &&
              season.endDate >= date &&
              matchesScopedTarget(season.scopeType, season.roomTypeIds, season.roomIds, target),
          )
          .sort((a, b) => Number(isEventSeason(b)) - Number(isEventSeason(a)));
        const season = matchingSeasons[0];
        const seasonTemplate = season ? templateById.get(season.rateTemplateId) : undefined;
        if (season && seasonTemplate) {
          cells.push({
            date,
            propertyId,
            roomTypeId: target.roomTypeId,
            roomId: target.roomId,
            finalAmount: seasonTemplate.baseAmount,
            sourceType: "season",
            sourceLabel: season.name,
            minNights,
            restrictions: restrictionSummary,
            hasException: false,
            hasConflict: matchingSeasons.length > 1,
            isMissingRate: false,
          });
          continue;
        }

        const candidates = applications.filter(
          (application) =>
            application.startDate <= date &&
            application.endDate >= date &&
            matchesScopedTarget(application.scopeType, application.roomTypeIds, application.roomIds, target),
        );
        let application: InternalApplication | undefined;
        for (const candidate of candidates) {
          if (candidate.applyOnlyEmptyDates && candidates.some((other) => other.id !== candidate.id && !other.applyOnlyEmptyDates)) {
            continue;
          }
          const amount = amountForDate(date, candidate.weekdayPrices, candidate.defaultPrice, templateById.get(candidate.rateTemplateId || ""));
          if (amount !== null) {
            application = candidate;
            break;
          }
        }
        if (application) {
          const template = templateById.get(application.rateTemplateId || "");
          const amount = amountForDate(date, application.weekdayPrices, application.defaultPrice, template);
          cells.push({
            date,
            propertyId,
            roomTypeId: target.roomTypeId,
            roomId: target.roomId,
            finalAmount: amount,
            sourceType: application.sourceType,
            sourceLabel: template?.name || (application.sourceType === "copied_period" ? "Periodo copiado" : "Aplicacao manual"),
            minNights,
            restrictions: restrictionSummary,
            hasException: false,
            hasConflict: candidates.length > 1,
            isMissingRate: amount === null,
          });
          continue;
        }

        cells.push({
          date,
          propertyId,
          roomTypeId: target.roomTypeId,
          roomId: target.roomId,
          finalAmount: null,
          sourceType: "missing",
          sourceLabel: "Sem tarifa",
          minNights,
          restrictions: restrictionSummary,
          hasException: false,
          hasConflict: false,
          isMissingRate: true,
        });
      }
    }
    return cells;
  };

  const getPreviewRow = async (context: AuthContext, propertyId: string, previewId: string, actionType?: RateActionType) => {
    if (!previewId) throw new SecurityError(409, "RATE_PREVIEW_REQUIRED");
    await getPropertyRow(context, propertyId);
    const row = await executor.get<RatePreviewRow>(
      `SELECT * FROM rate_previews
       WHERE id = ? AND property_id = ? AND tenant_id = ? AND status = 'generated'
       LIMIT 1`,
      [previewId, propertyId, context.tenantId],
    );
    if (!row) throw new SecurityError(409, "RATE_PREVIEW_INVALID");
    if (actionType && row.action_type !== actionType) throw new SecurityError(409, "RATE_PREVIEW_ACTION_MISMATCH");
    return row;
  };

  const storePreview = async (
    context: AuthContext,
    property: PropertyRow,
    payload: GenerateRatePreviewPayload,
    preview: RatePreview,
  ) => {
    await executor.run(
      `INSERT INTO rate_previews (
        id, tenant_id, organization_id, property_id, action_type, payload_json, preview_json,
        status, created_by_user_id, created_at, expires_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'generated', ?, ?, ?)`,
      [
        preview.id,
        property.tenant_id,
        property.organization_id,
        property.id,
        payload.actionType,
        JSON.stringify(payload),
        JSON.stringify(preview),
        context.actorUserId,
        nowIso(),
        new Date(Date.now() + 15 * 60_000).toISOString(),
      ],
    );
  };

  const createHistoryWithExecutor = async (
    tx: SqlExecutor,
    context: AuthContext,
    property: PropertyRow,
    input: {
      actionType: RateActionType;
      periodStart?: string | null;
      periodEnd?: string | null;
      scopeSummary: string;
      summary: string;
      metadata?: Record<string, unknown>;
    },
  ) => {
    const id = crypto.randomUUID();
    const sanitized = sanitizeAuditDetails(input.metadata || {});
    await tx.run(
      `INSERT INTO rate_change_history (
        id, tenant_id, organization_id, property_id, action_type, actor_user_id, actor_name,
        actor_role, period_start, period_end, scope_summary, summary, metadata_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        property.tenant_id,
        property.organization_id,
        property.id,
        input.actionType,
        context.actorUserId,
        context.user.name,
        context.securityRole,
        input.periodStart || null,
        input.periodEnd || null,
        input.scopeSummary,
        input.summary,
        JSON.stringify(sanitized || {}),
        nowIso(),
      ],
    );
    const row = await tx.get<RateChangeHistoryRow>(
      `SELECT * FROM rate_change_history WHERE id = ? LIMIT 1`,
      [id],
    );
    return historyFromRow(row!);
  };

  const normalizeApply = async (context: AuthContext, propertyId: string, input: Partial<ApplyRateRequestPayload>) => {
    const property = await getPropertyRow(context, propertyId);
    const template = input.rateTemplateId
      ? templateFromRow(await getTemplateRow(context, propertyId, String(input.rateTemplateId)))
      : null;
    const startDate = normalizeDate(input.startDate, "RATE_START_DATE_INVALID");
    const endDate = normalizeDate(input.endDate, "RATE_END_DATE_INVALID");
    ensurePeriod(startDate, endDate);
    const scope = await validateScope(context, propertyId, input.scopeType, input.roomTypeIds, input.roomIds);
    const sourceType = ensureOneOf(
      input.sourceType,
      ["manual", "template", "season", "copied_period", "exception"] as const,
      template ? "template" : "manual",
      "RATE_SOURCE_INVALID",
    );
    const defaultPrice = optionalNumber(input.defaultPrice, template?.baseAmount ?? null, "RATE_PRICE_INVALID", 0);
    const weekdayPrices = normalizeWeekdayPrices({
      weekdayPrices: input.weekdayPrices,
      weekdays: input.weekdays,
      defaultPrice,
      template,
    });
    return {
      property,
      template,
      data: {
        rateTemplateId: template?.id,
        sourceType,
        startDate,
        endDate,
        ...scope,
        weekdays: weekdayPrices.filter((item) => item.enabled).map((item) => item.weekday),
        weekdayPrices,
        defaultPrice,
        preserveExceptions: optionalBool(input.preserveExceptions, true),
        replaceExisting: optionalBool(input.replaceExisting, false),
        applyOnlyEmptyDates: optionalBool(input.applyOnlyEmptyDates, false),
        includeMinNights: optionalBool(input.includeMinNights, false),
        includeRestrictions: optionalBool(input.includeRestrictions, false),
        previewId: cleanText(input.previewId),
      },
    };
  };

  const insertApplication = async (
    tx: SqlExecutor,
    context: AuthContext,
    property: PropertyRow,
    data: {
      rateTemplateId?: string;
      sourceType: RateSourceType;
      startDate: string;
      endDate: string;
      scopeType: RateScopeType;
      roomTypeIds: string[];
      roomIds: string[];
      weekdayPrices: WeekdayPrice[];
      defaultPrice: number | null;
      preserveExceptions: boolean;
      replaceExisting: boolean;
      applyOnlyEmptyDates: boolean;
      includeMinNights: boolean;
      includeRestrictions: boolean;
      previewId?: string | null;
    },
  ) => {
    if (data.replaceExisting) {
      await tx.run(
        `UPDATE rate_applications
         SET deleted_at = ?, updated_at = ?
         WHERE property_id = ? AND tenant_id = ? AND deleted_at IS NULL
           AND start_date <= ? AND end_date >= ?`,
        [nowIso(), nowIso(), property.id, property.tenant_id, data.endDate, data.startDate],
      );
    }

    const id = crypto.randomUUID();
    await tx.run(
      `INSERT INTO rate_applications (
        id, tenant_id, organization_id, property_id, rate_template_id, source_type,
        start_date, end_date, scope_type, default_price, preserve_exceptions, replace_existing,
        apply_only_empty_dates, include_min_nights, include_restrictions, created_by_user_id,
        preview_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        property.tenant_id,
        property.organization_id,
        property.id,
        data.rateTemplateId || null,
        data.sourceType,
        data.startDate,
        data.endDate,
        data.scopeType,
        data.defaultPrice,
        data.preserveExceptions,
        data.replaceExisting,
        data.applyOnlyEmptyDates,
        data.includeMinNights,
        data.includeRestrictions,
        context.actorUserId,
        data.previewId || null,
        nowIso(),
        nowIso(),
      ],
    );
    await insertMappings(tx, id, data.roomTypeIds, data.roomIds, "rate_application");
    for (const weekdayPrice of data.weekdayPrices) {
      await tx.run(
        `INSERT INTO rate_weekday_prices (id, rate_application_id, weekday, amount, enabled)
         VALUES (?, ?, ?, ?, ?)`,
        [crypto.randomUUID(), id, weekdayPrice.weekday, weekdayPrice.amount, weekdayPrice.enabled],
      );
    }
    if (data.rateTemplateId) {
      await tx.run(
        `UPDATE rate_templates
         SET last_used_at = ?, updated_at = ?
         WHERE id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL`,
        [nowIso(), nowIso(), data.rateTemplateId, property.id, property.tenant_id],
      );
    }
    await createHistoryWithExecutor(tx, context, property, {
      actionType: data.sourceType === "copied_period" ? "copy_period" : "apply_rate",
      periodStart: data.startDate,
      periodEnd: data.endDate,
      scopeSummary: scopeSummary(data.scopeType, data.roomTypeIds, data.roomIds),
      summary:
        data.sourceType === "copied_period"
          ? `Periodo copiado para ${data.startDate} a ${data.endDate}`
          : `Tarifa aplicada de ${data.startDate} a ${data.endDate}`,
      metadata: {
        scope: {
          scopeType: data.scopeType,
          roomTypeIds: data.roomTypeIds,
          roomIds: data.roomIds,
        },
        sourceType: data.sourceType,
        rateTemplateId: data.rateTemplateId,
        previewId: data.previewId,
        preserveExceptions: data.preserveExceptions,
        replaceExisting: data.replaceExisting,
        applyOnlyEmptyDates: data.applyOnlyEmptyDates,
      },
    });
    const row = await tx.get<RateApplicationRow>(
      `SELECT * FROM rate_applications WHERE id = ? AND property_id = ? AND tenant_id = ? LIMIT 1`,
      [id, property.id, property.tenant_id],
    );
    const weekdayPrices = await tx.all<{ weekday: number; amount: number | string; enabled: number | boolean }>(
      `SELECT weekday, amount, enabled FROM rate_weekday_prices WHERE rate_application_id = ? ORDER BY weekday ASC`,
      [id],
    );
    return applicationFromRow(
      row!,
      weekdayPrices.map((item) => ({
        weekday: Number(item.weekday) as RateWeekday,
        amount: Number(item.amount),
        enabled: truthy(item.enabled),
      })),
      data.roomTypeIds,
      data.roomIds,
    );
  };

  return {
    provider: executor.provider,
    close,

    async listRateTemplates(context, propertyId) {
      await getPropertyRow(context, propertyId);
      return (
        await executor.all<RateTemplateRow>(
          `SELECT * FROM rate_templates
           WHERE property_id = ? AND tenant_id = ? AND deleted_at IS NULL
           ORDER BY name ASC`,
          [propertyId, context.tenantId],
        )
      ).map(templateFromRow);
    },

    async createRateTemplate(context, propertyId, input) {
      const property = await getPropertyRow(context, propertyId);
      const id = crypto.randomUUID();
      await executor.run(
        `INSERT INTO rate_templates (
          id, tenant_id, organization_id, property_id, name, description, base_amount,
          currency, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          property.tenant_id,
          property.organization_id,
          property.id,
          requiredText(input.name, "RATE_TEMPLATE_NAME_REQUIRED"),
          cleanText(input.description),
          requiredNumber(input.baseAmount, "RATE_TEMPLATE_AMOUNT_INVALID", 0),
          cleanText(input.currency) || property.currency || "BRL",
          ensureOneOf(input.status, ["active", "draft", "archived"] as const, "active", "RATE_TEMPLATE_STATUS_INVALID"),
          nowIso(),
          nowIso(),
        ],
      );
      await this.createRateChangeHistory(context, propertyId, {
        actionType: "create_template",
        scopeSummary: "Biblioteca",
        summary: `Tarifa ${input.name} criada`,
        metadata: { templateId: id },
      });
      return templateFromRow(await getTemplateRow(context, propertyId, id));
    },

    async updateRateTemplate(context, propertyId, templateId, input) {
      const existing = templateFromRow(await getTemplateRow(context, propertyId, templateId));
      await executor.run(
        `UPDATE rate_templates
         SET name = ?, description = ?, base_amount = ?, currency = ?, status = ?, updated_at = ?
         WHERE id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL`,
        [
          input.name === undefined ? existing.name : requiredText(input.name, "RATE_TEMPLATE_NAME_REQUIRED"),
          input.description === undefined ? existing.description : cleanText(input.description),
          input.baseAmount === undefined ? existing.baseAmount : requiredNumber(input.baseAmount, "RATE_TEMPLATE_AMOUNT_INVALID", 0),
          input.currency === undefined ? existing.currency : requiredText(input.currency, "RATE_TEMPLATE_CURRENCY_REQUIRED"),
          input.status === undefined
            ? existing.status
            : ensureOneOf(input.status, ["active", "draft", "archived"] as const, existing.status, "RATE_TEMPLATE_STATUS_INVALID"),
          nowIso(),
          templateId,
          propertyId,
          context.tenantId,
        ],
      );
      await this.createRateChangeHistory(context, propertyId, {
        actionType: "update_template",
        scopeSummary: "Biblioteca",
        summary: `Tarifa ${templateId} atualizada`,
        metadata: { templateId, changedFields: Object.keys(input || {}) },
      });
      return templateFromRow(await getTemplateRow(context, propertyId, templateId));
    },

    async deleteRateTemplate(context, propertyId, templateId) {
      await getTemplateRow(context, propertyId, templateId);
      await executor.run(
        `UPDATE rate_templates
         SET deleted_at = ?, updated_at = ?
         WHERE id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL`,
        [nowIso(), nowIso(), templateId, propertyId, context.tenantId],
      );
      await this.createRateChangeHistory(context, propertyId, {
        actionType: "delete_template",
        scopeSummary: "Biblioteca",
        summary: `Tarifa ${templateId} removida`,
        metadata: { templateId, deleted: true },
      });
      return { id: templateId, deleted: true };
    },

    async listSeasons(context, propertyId) {
      return listSeasonsInternal(context, propertyId);
    },

    async createSeason(context, propertyId, input) {
      const property = await getPropertyRow(context, propertyId);
      await getTemplateRow(context, propertyId, input.rateTemplateId);
      const startDate = normalizeDate(input.startDate, "SEASON_START_DATE_INVALID");
      const endDate = normalizeDate(input.endDate, "SEASON_END_DATE_INVALID");
      ensurePeriod(startDate, endDate);
      const scope = await validateScope(context, propertyId, input.scopeType, input.roomTypeIds, input.roomIds);
      const id = crypto.randomUUID();
      await executor.transaction(async (tx) => {
        await tx.run(
          `INSERT INTO seasons (
            id, tenant_id, organization_id, property_id, name, start_date, end_date,
            rate_template_id, color, status, scope_type, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            property.tenant_id,
            property.organization_id,
            property.id,
            requiredText(input.name, "SEASON_NAME_REQUIRED"),
            startDate,
            endDate,
            input.rateTemplateId,
            cleanText(input.color) || "#2563eb",
            ensureOneOf(input.status, ["active", "draft", "inactive"] as const, "active", "SEASON_STATUS_INVALID"),
            scope.scopeType,
            nowIso(),
            nowIso(),
          ],
        );
        await insertMappings(tx, id, scope.roomTypeIds, scope.roomIds, "season");
      });
      await this.createRateChangeHistory(context, propertyId, {
        actionType: "create_season",
        periodStart: startDate,
        periodEnd: endDate,
        scopeSummary: scopeSummary(scope.scopeType, scope.roomTypeIds, scope.roomIds),
        summary: `Temporada ${input.name} criada`,
        metadata: { seasonId: id, scope },
      });
      return seasonFromRow(
        await getSeasonRow(context, propertyId, id),
        await listIds("season_room_types", "room_type_id", "season_id", id),
        await listIds("season_rooms", "room_id", "season_id", id),
      );
    },

    async updateSeason(context, propertyId, seasonId, input) {
      const existing = seasonFromRow(
        await getSeasonRow(context, propertyId, seasonId),
        await listIds("season_room_types", "room_type_id", "season_id", seasonId),
        await listIds("season_rooms", "room_id", "season_id", seasonId),
      );
      const rateTemplateId = input.rateTemplateId || existing.rateTemplateId;
      await getTemplateRow(context, propertyId, rateTemplateId);
      const startDate = input.startDate ? normalizeDate(input.startDate, "SEASON_START_DATE_INVALID") : existing.startDate;
      const endDate = input.endDate ? normalizeDate(input.endDate, "SEASON_END_DATE_INVALID") : existing.endDate;
      ensurePeriod(startDate, endDate);
      const scope = await validateScope(
        context,
        propertyId,
        input.scopeType || existing.scopeType,
        input.roomTypeIds ?? existing.roomTypeIds,
        input.roomIds ?? existing.roomIds,
      );
      await executor.transaction(async (tx) => {
        await tx.run(
          `UPDATE seasons
           SET name = ?, start_date = ?, end_date = ?, rate_template_id = ?, color = ?,
               status = ?, scope_type = ?, updated_at = ?
           WHERE id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL`,
          [
            input.name === undefined ? existing.name : requiredText(input.name, "SEASON_NAME_REQUIRED"),
            startDate,
            endDate,
            rateTemplateId,
            input.color === undefined ? existing.color : requiredText(input.color, "SEASON_COLOR_REQUIRED"),
            input.status === undefined
              ? existing.status
              : ensureOneOf(input.status, ["active", "draft", "inactive"] as const, existing.status, "SEASON_STATUS_INVALID"),
            scope.scopeType,
            nowIso(),
            seasonId,
            propertyId,
            context.tenantId,
          ],
        );
        await insertMappings(tx, seasonId, scope.roomTypeIds, scope.roomIds, "season");
      });
      await this.createRateChangeHistory(context, propertyId, {
        actionType: "update_season",
        periodStart: startDate,
        periodEnd: endDate,
        scopeSummary: scopeSummary(scope.scopeType, scope.roomTypeIds, scope.roomIds),
        summary: `Temporada ${seasonId} atualizada`,
        metadata: { seasonId, changedFields: Object.keys(input || {}), scope },
      });
      return seasonFromRow(
        await getSeasonRow(context, propertyId, seasonId),
        await listIds("season_room_types", "room_type_id", "season_id", seasonId),
        await listIds("season_rooms", "room_id", "season_id", seasonId),
      );
    },

    async deleteSeason(context, propertyId, seasonId) {
      await getSeasonRow(context, propertyId, seasonId);
      await executor.run(
        `UPDATE seasons SET deleted_at = ?, updated_at = ?
         WHERE id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL`,
        [nowIso(), nowIso(), seasonId, propertyId, context.tenantId],
      );
      await this.createRateChangeHistory(context, propertyId, {
        actionType: "delete_season",
        scopeSummary: "Temporadas",
        summary: `Temporada ${seasonId} removida`,
        metadata: { seasonId, deleted: true },
      });
      return { id: seasonId, deleted: true };
    },

    async listRateRestrictions(context, propertyId) {
      return listRestrictionsInternal(context, propertyId);
    },

    async createRateRestriction(context, propertyId, input) {
      const property = await getPropertyRow(context, propertyId);
      const startDate = normalizeDate(input.startDate, "RATE_RESTRICTION_START_DATE_INVALID");
      const endDate = normalizeDate(input.endDate, "RATE_RESTRICTION_END_DATE_INVALID");
      ensurePeriod(startDate, endDate);
      const scope = await validateScope(context, propertyId, input.scopeType, input.roomTypeIds, input.roomIds);
      const id = crypto.randomUUID();
      await executor.transaction(async (tx) => {
        await tx.run(
          `INSERT INTO rate_restrictions (
            id, tenant_id, organization_id, property_id, start_date, end_date, min_nights,
            closed_to_arrival, closed_to_departure, stop_sell, package_name, holiday_name,
            scope_type, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            property.tenant_id,
            property.organization_id,
            property.id,
            startDate,
            endDate,
            Math.max(1, Math.round(requiredNumber(input.minNights, "RATE_MIN_NIGHTS_INVALID", 1))),
            Boolean(input.closedToArrival),
            Boolean(input.closedToDeparture),
            Boolean(input.stopSell),
            cleanText(input.packageName),
            cleanText(input.holidayName),
            scope.scopeType,
            nowIso(),
            nowIso(),
          ],
        );
        await insertMappings(tx, id, scope.roomTypeIds, scope.roomIds, "rate_restriction");
      });
      await this.createRateChangeHistory(context, propertyId, {
        actionType: "create_restriction",
        periodStart: startDate,
        periodEnd: endDate,
        scopeSummary: scopeSummary(scope.scopeType, scope.roomTypeIds, scope.roomIds),
        summary: `Restricao criada para ${startDate} a ${endDate}`,
        metadata: { restrictionId: id, scope },
      });
      return restrictionFromRow(
        await getRestrictionRow(context, propertyId, id),
        await listIds("rate_restriction_room_types", "room_type_id", "rate_restriction_id", id),
        await listIds("rate_restriction_rooms", "room_id", "rate_restriction_id", id),
      );
    },

    async updateRateRestriction(context, propertyId, restrictionId, input) {
      const existing = restrictionFromRow(
        await getRestrictionRow(context, propertyId, restrictionId),
        await listIds("rate_restriction_room_types", "room_type_id", "rate_restriction_id", restrictionId),
        await listIds("rate_restriction_rooms", "room_id", "rate_restriction_id", restrictionId),
      );
      const startDate = input.startDate ? normalizeDate(input.startDate, "RATE_RESTRICTION_START_DATE_INVALID") : existing.startDate;
      const endDate = input.endDate ? normalizeDate(input.endDate, "RATE_RESTRICTION_END_DATE_INVALID") : existing.endDate;
      ensurePeriod(startDate, endDate);
      const scope = await validateScope(
        context,
        propertyId,
        input.scopeType || existing.scopeType,
        input.roomTypeIds ?? existing.roomTypeIds,
        input.roomIds ?? existing.roomIds,
      );
      await executor.transaction(async (tx) => {
        await tx.run(
          `UPDATE rate_restrictions
           SET start_date = ?, end_date = ?, min_nights = ?, closed_to_arrival = ?,
               closed_to_departure = ?, stop_sell = ?, package_name = ?, holiday_name = ?,
               scope_type = ?, updated_at = ?
           WHERE id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL`,
          [
            startDate,
            endDate,
            input.minNights === undefined ? existing.minNights : Math.max(1, Math.round(requiredNumber(input.minNights, "RATE_MIN_NIGHTS_INVALID", 1))),
            input.closedToArrival === undefined ? existing.closedToArrival : Boolean(input.closedToArrival),
            input.closedToDeparture === undefined ? existing.closedToDeparture : Boolean(input.closedToDeparture),
            input.stopSell === undefined ? existing.stopSell : Boolean(input.stopSell),
            input.packageName === undefined ? existing.packageName || null : cleanText(input.packageName),
            input.holidayName === undefined ? existing.holidayName || null : cleanText(input.holidayName),
            scope.scopeType,
            nowIso(),
            restrictionId,
            propertyId,
            context.tenantId,
          ],
        );
        await insertMappings(tx, restrictionId, scope.roomTypeIds, scope.roomIds, "rate_restriction");
      });
      await this.createRateChangeHistory(context, propertyId, {
        actionType: "update_restriction",
        periodStart: startDate,
        periodEnd: endDate,
        scopeSummary: scopeSummary(scope.scopeType, scope.roomTypeIds, scope.roomIds),
        summary: `Restricao ${restrictionId} atualizada`,
        metadata: { restrictionId, changedFields: Object.keys(input || {}), scope },
      });
      return restrictionFromRow(
        await getRestrictionRow(context, propertyId, restrictionId),
        await listIds("rate_restriction_room_types", "room_type_id", "rate_restriction_id", restrictionId),
        await listIds("rate_restriction_rooms", "room_id", "rate_restriction_id", restrictionId),
      );
    },

    async deleteRateRestriction(context, propertyId, restrictionId) {
      await getRestrictionRow(context, propertyId, restrictionId);
      await executor.run(
        `UPDATE rate_restrictions SET deleted_at = ?, updated_at = ?
         WHERE id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL`,
        [nowIso(), nowIso(), restrictionId, propertyId, context.tenantId],
      );
      await this.createRateChangeHistory(context, propertyId, {
        actionType: "delete_restriction",
        scopeSummary: "Restricoes",
        summary: `Restricao ${restrictionId} removida`,
        metadata: { restrictionId, deleted: true },
      });
      return { id: restrictionId, deleted: true };
    },

    async listRateExceptions(context, propertyId) {
      return listExceptionsInternal(context, propertyId);
    },

    async createRateException(context, propertyId, input) {
      const property = await getPropertyRow(context, propertyId);
      const date = normalizeDate(input.date, "RATE_EXCEPTION_DATE_INVALID");
      const scope = await validateScope(
        context,
        propertyId,
        input.scopeType,
        input.roomTypeId ? [input.roomTypeId] : [],
        input.roomId ? [input.roomId] : [],
      );
      const id = crypto.randomUUID();
      await executor.run(
        `INSERT INTO rate_exceptions (
          id, tenant_id, organization_id, property_id, date, scope_type, room_type_id,
          room_id, amount, reason, source, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          property.tenant_id,
          property.organization_id,
          property.id,
          date,
          scope.scopeType,
          scope.scopeType === "room_type" ? scope.roomTypeIds[0] : null,
          scope.scopeType === "room" ? scope.roomIds[0] : null,
          requiredNumber(input.amount, "RATE_EXCEPTION_AMOUNT_INVALID", 0),
          requiredText(input.reason, "RATE_EXCEPTION_REASON_REQUIRED"),
          ensureOneOf(input.source, ["manual", "template", "season", "copied_period", "exception"] as const, "manual", "RATE_SOURCE_INVALID"),
          nowIso(),
          nowIso(),
        ],
      );
      await this.createRateChangeHistory(context, propertyId, {
        actionType: "create_exception",
        periodStart: date,
        periodEnd: date,
        scopeSummary: scopeSummary(scope.scopeType, scope.roomTypeIds, scope.roomIds),
        summary: `Excecao criada para ${date}`,
        metadata: { exceptionId: id, scope },
      });
      return exceptionFromRow(await getExceptionRow(context, propertyId, id));
    },

    async updateRateException(context, propertyId, exceptionId, input) {
      const existing = exceptionFromRow(await getExceptionRow(context, propertyId, exceptionId));
      const date = input.date ? normalizeDate(input.date, "RATE_EXCEPTION_DATE_INVALID") : existing.date;
      const scope = await validateScope(
        context,
        propertyId,
        input.scopeType || existing.scopeType,
        input.roomTypeId ? [input.roomTypeId] : existing.roomTypeId ? [existing.roomTypeId] : [],
        input.roomId ? [input.roomId] : existing.roomId ? [existing.roomId] : [],
      );
      await executor.run(
        `UPDATE rate_exceptions
         SET date = ?, scope_type = ?, room_type_id = ?, room_id = ?, amount = ?,
             reason = ?, source = ?, updated_at = ?
         WHERE id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL`,
        [
          date,
          scope.scopeType,
          scope.scopeType === "room_type" ? scope.roomTypeIds[0] : null,
          scope.scopeType === "room" ? scope.roomIds[0] : null,
          input.amount === undefined ? existing.amount : requiredNumber(input.amount, "RATE_EXCEPTION_AMOUNT_INVALID", 0),
          input.reason === undefined ? existing.reason : requiredText(input.reason, "RATE_EXCEPTION_REASON_REQUIRED"),
          input.source === undefined
            ? existing.source
            : ensureOneOf(input.source, ["manual", "template", "season", "copied_period", "exception"] as const, existing.source, "RATE_SOURCE_INVALID"),
          nowIso(),
          exceptionId,
          propertyId,
          context.tenantId,
        ],
      );
      await this.createRateChangeHistory(context, propertyId, {
        actionType: "update_exception",
        periodStart: date,
        periodEnd: date,
        scopeSummary: scopeSummary(scope.scopeType, scope.roomTypeIds, scope.roomIds),
        summary: `Excecao ${exceptionId} atualizada`,
        metadata: { exceptionId, changedFields: Object.keys(input || {}), scope },
      });
      return exceptionFromRow(await getExceptionRow(context, propertyId, exceptionId));
    },

    async deleteRateException(context, propertyId, exceptionId) {
      await getExceptionRow(context, propertyId, exceptionId);
      await executor.run(
        `UPDATE rate_exceptions SET deleted_at = ?, updated_at = ?
         WHERE id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL`,
        [nowIso(), nowIso(), exceptionId, propertyId, context.tenantId],
      );
      await this.createRateChangeHistory(context, propertyId, {
        actionType: "delete_exception",
        scopeSummary: "Excecoes",
        summary: `Excecao ${exceptionId} removida`,
        metadata: { exceptionId, deleted: true },
      });
      return { id: exceptionId, deleted: true };
    },

    async getRateCalendar(context, propertyId, filters) {
      return calendarFor(context, propertyId, filters);
    },

    async generateRatePreview(context, propertyId, payload) {
      const property = await getPropertyRow(context, propertyId);
      const actionType = payload.actionType;
      let startDate: string;
      let endDate: string;
      let scope: { scopeType: RateScopeType; roomTypeIds: string[]; roomIds: string[] };
      let newValues: RatePreview["newValues"] = [];
      let sourceLabel = "";
      let warnings: string[] = [];
      const conflicts: RatePreviewConflict[] = [];

      if (actionType === "copy_period") {
        startDate = normalizeDate(payload.targetStartDate, "RATE_TARGET_START_DATE_INVALID");
        endDate = normalizeDate(payload.targetEndDate, "RATE_TARGET_END_DATE_INVALID");
        ensurePeriod(normalizeDate(payload.sourceStartDate, "RATE_SOURCE_START_DATE_INVALID"), normalizeDate(payload.sourceEndDate, "RATE_SOURCE_END_DATE_INVALID"));
        ensurePeriod(startDate, endDate);
        scope = await validateScope(context, propertyId, payload.scopeType, payload.roomTypeIds, payload.roomIds);
        sourceLabel = "Copia de periodo";
        warnings = [
          payload.preserveExceptions ? "Excecoes existentes serao preservadas." : "Excecoes existentes poderao ser substituidas.",
          payload.copyRestrictions ? "Restricoes entram no preview da copia." : "Restricoes nao serao copiadas.",
        ];
      } else if (actionType === "apply_rate") {
        const normalized = await normalizeApply(context, propertyId, payload);
        startDate = normalized.data.startDate;
        endDate = normalized.data.endDate;
        scope = {
          scopeType: normalized.data.scopeType,
          roomTypeIds: normalized.data.roomTypeIds,
          roomIds: normalized.data.roomIds,
        };
        sourceLabel = normalized.template?.name || "Preco manual";
        const dates = dateRange(startDate, endDate);
        const targets = await resolveTargets(context, propertyId, scope.scopeType, scope.roomTypeIds, scope.roomIds);
        newValues = dates.flatMap((date) =>
          targets.map((target) => ({
            date,
            scopeType: scope.scopeType,
            roomTypeId: target.roomTypeId,
            roomId: target.roomId,
            amount: amountForDate(date, normalized.data.weekdayPrices, normalized.data.defaultPrice, normalized.template),
            sourceType: normalized.data.sourceType,
          })),
        );
      } else if (actionType === "create_season") {
        startDate = normalizeDate(payload.startDate, "SEASON_START_DATE_INVALID");
        endDate = normalizeDate(payload.endDate, "SEASON_END_DATE_INVALID");
        ensurePeriod(startDate, endDate);
        await getTemplateRow(context, propertyId, payload.rateTemplateId);
        scope = await validateScope(context, propertyId, payload.scopeType, payload.roomTypeIds, payload.roomIds);
        sourceLabel = "Nova temporada";
      } else {
        startDate = normalizeDate(payload.startDate, "RATE_RESTRICTION_START_DATE_INVALID");
        endDate = normalizeDate(payload.endDate, "RATE_RESTRICTION_END_DATE_INVALID");
        ensurePeriod(startDate, endDate);
        scope = await validateScope(context, propertyId, payload.scopeType, payload.roomTypeIds, payload.roomIds);
        sourceLabel = "Nova restricao";
      }

      const currentCells = await calendarFor(context, propertyId, {
        startDate,
        endDate,
        scopeType: scope.scopeType,
        roomTypeIds: scope.roomTypeIds,
        roomIds: scope.roomIds,
      });
      const affectedDatesCount = dateRange(startDate, endDate).length;
      const targets = await resolveTargets(context, propertyId, scope.scopeType, scope.roomTypeIds, scope.roomIds);
      if (newValues.length === 0) {
        newValues = currentCells.map((cell) => ({
          date: cell.date,
          scopeType: scope.scopeType,
          roomTypeId: cell.roomTypeId,
          roomId: cell.roomId,
          amount: cell.finalAmount,
          sourceType: actionType === "copy_period" ? "copied_period" : "season",
        }));
      }
      for (const cell of currentCells) {
        if (cell.hasException) {
          conflicts.push({
            id: `exception-${cell.date}-${cell.roomTypeId || cell.roomId || "property"}`,
            severity: "warning",
            message: `Excecao existente em ${cell.date}.`,
            date: cell.date,
            roomTypeId: cell.roomTypeId,
            roomId: cell.roomId,
          });
        }
        if (cell.isMissingRate) {
          conflicts.push({
            id: `missing-${cell.date}-${cell.roomTypeId || cell.roomId || "property"}`,
            severity: "info",
            message: `Data sem tarifa em ${cell.date}.`,
            date: cell.date,
            roomTypeId: cell.roomTypeId,
            roomId: cell.roomId,
          });
        }
      }
      if (currentCells.some((cell) => cell.restrictions.labels.length > 0)) {
        warnings.push("Existem minimos/restricoes no periodo selecionado.");
      }

      const preview: RatePreview = {
        id: crypto.randomUUID(),
        propertyId,
        actionType,
        affectedDatesCount,
        affectedRoomsCount: targets.filter((target) => target.roomId).length,
        affectedRoomTypesCount: [...new Set(targets.map((target) => target.roomTypeId).filter(Boolean))].length,
        currentValues: currentCells.map((cell) => ({
          date: cell.date,
          scopeType: scope.scopeType,
          roomTypeId: cell.roomTypeId,
          roomId: cell.roomId,
          amount: cell.finalAmount,
          sourceType: cell.sourceType,
        })),
        newValues,
        conflicts,
        warnings: [...new Set(warnings)],
        options: basePreviewOptions(payload as {
          preserveExceptions?: boolean;
          replaceExisting?: boolean;
          includeMinNights?: boolean;
          includeRestrictions?: boolean;
          copyMinNights?: boolean;
          copyRestrictions?: boolean;
        }),
        summary: `${sourceLabel}: ${affectedDatesCount} data(s), ${targets.length} alvo(s).`,
      };
      await storePreview(context, property, payload, preview);
      await createHistoryWithExecutor(executor, context, property, {
        actionType: "confirm_preview",
        periodStart: startDate,
        periodEnd: endDate,
        scopeSummary: scopeSummary(scope.scopeType, scope.roomTypeIds, scope.roomIds),
        summary: `Preview gerado para ${actionType}`,
        metadata: { previewId: preview.id, actionType },
      });
      return preview;
    },

    async applyRate(context, propertyId, payload) {
      const normalized = await normalizeApply(context, propertyId, payload);
      await getPreviewRow(context, propertyId, normalized.data.previewId || "", "apply_rate");
      return executor.transaction(async (tx) => {
        const application = await insertApplication(tx, context, normalized.property, normalized.data);
        await tx.run(
          `UPDATE rate_previews SET status = 'confirmed', confirmed_at = ?
           WHERE id = ? AND property_id = ? AND tenant_id = ?`,
          [nowIso(), normalized.data.previewId || "", propertyId, context.tenantId],
        );
        return application;
      });
    },

    async copyRatePeriod(context, propertyId, payload) {
      const property = await getPropertyRow(context, propertyId);
      await getPreviewRow(context, propertyId, cleanText(payload.previewId) || "", "copy_period");
      const sourceStartDate = normalizeDate(payload.sourceStartDate, "RATE_SOURCE_START_DATE_INVALID");
      const sourceEndDate = normalizeDate(payload.sourceEndDate, "RATE_SOURCE_END_DATE_INVALID");
      const targetStartDate = normalizeDate(payload.targetStartDate, "RATE_TARGET_START_DATE_INVALID");
      const targetEndDate = normalizeDate(payload.targetEndDate, "RATE_TARGET_END_DATE_INVALID");
      ensurePeriod(sourceStartDate, sourceEndDate);
      ensurePeriod(targetStartDate, targetEndDate);
      const scope = await validateScope(context, propertyId, payload.scopeType, payload.roomTypeIds, payload.roomIds);
      const sourceCells = await calendarFor(context, propertyId, {
        startDate: sourceStartDate,
        endDate: sourceEndDate,
        scopeType: scope.scopeType,
        roomTypeIds: scope.roomTypeIds,
        roomIds: scope.roomIds,
      });
      const weekdayBuckets = new Map<RateWeekday, number[]>();
      for (const cell of sourceCells) {
        if (cell.finalAmount === null) continue;
        const bucket = weekdayBuckets.get(weekdayOf(cell.date)) || [];
        bucket.push(cell.finalAmount);
        weekdayBuckets.set(weekdayOf(cell.date), bucket);
      }
      const weekdayPrices: WeekdayPrice[] = Array.from({ length: 7 }, (_, weekday) => {
        const bucket = weekdayBuckets.get(weekday as RateWeekday) || [];
        const average = bucket.length ? bucket.reduce((sum, value) => sum + value, 0) / bucket.length : 0;
        return {
          weekday: weekday as RateWeekday,
          amount: Math.round(average * 100) / 100,
          enabled: payload.copyRate && average > 0,
        };
      });

      return executor.transaction(async (tx) => {
        let application: RateApplication | null = null;
        if (payload.copyRate && weekdayPrices.some((item) => item.enabled)) {
          application = await insertApplication(tx, context, property, {
            sourceType: "copied_period",
            startDate: targetStartDate,
            endDate: targetEndDate,
            scopeType: scope.scopeType,
            roomTypeIds: scope.roomTypeIds,
            roomIds: scope.roomIds,
            weekdayPrices,
            defaultPrice: null,
            preserveExceptions: optionalBool(payload.preserveExceptions, true),
            replaceExisting: optionalBool(payload.replaceExisting, false),
            applyOnlyEmptyDates: optionalBool(payload.applyOnlyEmptyDates, false),
            includeMinNights: Boolean(payload.copyMinNights),
            includeRestrictions: Boolean(payload.copyRestrictions),
            previewId: cleanText(payload.previewId),
          });
        }

        if (payload.copyMinNights || payload.copyRestrictions || payload.copyPackageRules) {
          const offset = diffDays(sourceStartDate, targetStartDate);
          const sourceRestrictions = (await listRestrictionsInternal(context, propertyId)).filter(
            (restriction) =>
              restriction.startDate <= sourceEndDate &&
              restriction.endDate >= sourceStartDate &&
              matchesScopedTarget(restriction.scopeType, restriction.roomTypeIds, restriction.roomIds, {
                roomTypeId: scope.roomTypeIds[0],
                roomId: scope.roomIds[0],
              }),
          );
          for (const restriction of sourceRestrictions) {
            const id = crypto.randomUUID();
            await tx.run(
              `INSERT INTO rate_restrictions (
                id, tenant_id, organization_id, property_id, start_date, end_date, min_nights,
                closed_to_arrival, closed_to_departure, stop_sell, package_name, holiday_name,
                scope_type, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                id,
                property.tenant_id,
                property.organization_id,
                property.id,
                shiftDate(restriction.startDate, offset),
                shiftDate(restriction.endDate, offset),
                payload.copyMinNights ? restriction.minNights : 1,
                payload.copyRestrictions ? restriction.closedToArrival : false,
                payload.copyRestrictions ? restriction.closedToDeparture : false,
                payload.copyRestrictions ? restriction.stopSell : false,
                payload.copyPackageRules ? restriction.packageName || null : null,
                payload.copyPackageRules ? restriction.holidayName || null : null,
                restriction.scopeType,
                nowIso(),
                nowIso(),
              ],
            );
            await insertMappings(tx, id, restriction.roomTypeIds, restriction.roomIds, "rate_restriction");
          }
        }

        await tx.run(
          `UPDATE rate_previews SET status = 'confirmed', confirmed_at = ?
           WHERE id = ? AND property_id = ? AND tenant_id = ?`,
          [nowIso(), cleanText(payload.previewId) || "", propertyId, context.tenantId],
        );
        return application;
      });
    },

    async confirmRatePreview(context, propertyId, payload) {
      const row = await getPreviewRow(context, propertyId, payload.previewId, payload.actionType);
      await executor.run(
        `UPDATE rate_previews SET status = 'confirmed', confirmed_at = ?
         WHERE id = ? AND property_id = ? AND tenant_id = ?`,
        [nowIso(), payload.previewId, propertyId, context.tenantId],
      );
      return parseJson(row.preview_json) as unknown as RatePreview;
    },

    async listRateChangeHistory(context, propertyId) {
      await getPropertyRow(context, propertyId);
      return (
        await executor.all<RateChangeHistoryRow>(
          `SELECT * FROM rate_change_history
           WHERE property_id = ? AND tenant_id = ?
           ORDER BY created_at DESC
           LIMIT 200`,
          [propertyId, context.tenantId],
        )
      ).map(historyFromRow);
    },

    async createRateChangeHistory(context, propertyId, input) {
      const property = await getPropertyRow(context, propertyId);
      return createHistoryWithExecutor(executor, context, property, input);
    },
  };
};

export const createSqliteRatesStore = (db = openRoomixDatabase()): RatesStore =>
  createRatesStore(new SqlExecutor("sqlite", db), async () => {
    db.close();
  });

export const createPostgresRatesStore = (pool = openPostgresPool()): RatesStore =>
  createRatesStore(new SqlExecutor("postgres", undefined, pool), async () => {
    await closePostgresPool(pool);
  });

export const createConfiguredRatesStore = () =>
  getDatabaseProvider() === "postgres" ? createPostgresRatesStore() : createSqliteRatesStore();
