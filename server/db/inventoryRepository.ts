import crypto from "node:crypto";
import {
  closePostgresPool,
  getDatabaseProvider,
  openPostgresPool,
  openRoomixDatabase,
  type DatabaseProvider,
  type RoomixDatabase,
  type RoomixPostgresPool,
} from "./database.ts";
import { SecurityError, type AuthContext } from "../security.ts";

export type InventoryProperty = {
  id: string;
  tenantId: string;
  organizationId: string;
  workspaceId: string;
  name: string;
  code: string;
  status: string;
  timezone: string;
  currency: string;
  locale: string;
  checkInTime: string;
  checkOutTime: string;
  planTier?: string;
  logo?: string | null;
  propertyColor?: string | null;
};

export type RoomTypeRecord = {
  id: string;
  tenantId: string;
  organizationId: string;
  propertyId: string;
  name: string;
  description: string | null;
  capacityAdults: number;
  capacityChildren: number;
  maxOccupancy: number;
  baseOccupancy: number;
  isShared: boolean;
  defaultSalesBase: "per-room" | "per-bed";
  bedCount: number;
  status: "active" | "inactive";
  roomCount: number;
};

export type BedRecord = {
  id: string;
  tenantId: string;
  organizationId: string;
  propertyId: string;
  roomId: string;
  roomTypeId: string;
  label: string;
  status: "active" | "inactive" | "maintenance" | "blocked";
  occupancy: "vacant" | "occupied";
  active: boolean;
  order: number;
};

export type RoomRecord = {
  id: string;
  tenantId: string;
  organizationId: string;
  propertyId: string;
  roomTypeId: string;
  number: string;
  name: string | null;
  floor: string | null;
  status: "active" | "inactive" | "maintenance" | "blocked";
  housekeepingStatus: "clean" | "dirty" | "cleaning" | "inspected";
  maintenanceStatus: "ok" | "needs_attention" | "out_of_order";
  isActive: boolean;
  isShared: boolean;
  capacity: number;
  defaultSalesBase: "per-room" | "per-bed";
  beds: BedRecord[];
};

export type RoomTypeInput = {
  name?: unknown;
  description?: unknown;
  capacityAdults?: unknown;
  capacityChildren?: unknown;
  maxOccupancy?: unknown;
  baseOccupancy?: unknown;
  isShared?: unknown;
  isPrivateRoom?: unknown;
  defaultSalesBase?: unknown;
  pricingUnit?: unknown;
  bedCount?: unknown;
  status?: unknown;
};

export type PropertyInput = {
  sourcePropertyId?: unknown;
  id?: unknown;
  name?: unknown;
  propertyCode?: unknown;
  code?: unknown;
  timezone?: unknown;
  currency?: unknown;
  locale?: unknown;
  checkInTime?: unknown;
  checkOutTime?: unknown;
  logo?: unknown;
  brandLogoUrl?: unknown;
  propertyColor?: unknown;
  brandColor?: unknown;
};

export type RoomInput = {
  roomTypeId?: unknown;
  number?: unknown;
  name?: unknown;
  floor?: unknown;
  status?: unknown;
  housekeepingStatus?: unknown;
  maintenanceStatus?: unknown;
  isActive?: unknown;
  beds?: unknown;
};

type PropertyRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
  workspace_id: string;
  name: string;
  code: string;
  status: string;
  timezone: string;
  currency: string;
  locale?: string;
  check_in_time?: string;
  check_out_time?: string;
  plan_code?: string;
  brand_logo_url?: string | null;
  brand_color?: string | null;
};

type RoomTypeRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
  property_id: string;
  name: string;
  description: string | null;
  capacity_adults: number;
  capacity_children: number;
  max_occupancy: number;
  base_occupancy: number;
  is_shared?: boolean | number;
  default_sales_base?: "per-room" | "per-bed";
  bed_count?: number | string;
  status: "active" | "inactive";
  room_count?: number | string;
};

type BedRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
  property_id: string;
  room_id: string;
  room_type_id: string;
  label: string;
  status: "active" | "inactive" | "maintenance" | "blocked";
  occupancy: "vacant" | "occupied";
  is_active: boolean | number;
  sort_order: number | string;
};

type RoomRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
  property_id: string;
  room_type_id: string;
  number: string;
  name: string | null;
  floor: string | null;
  status: "active" | "inactive" | "maintenance" | "blocked";
  housekeeping_status: "clean" | "dirty" | "cleaning" | "inspected";
  maintenance_status: "ok" | "needs_attention" | "out_of_order";
  is_active: boolean | number;
  is_shared?: boolean | number;
  default_sales_base?: "per-room" | "per-bed";
  room_type_max_occupancy?: number | string;
  room_type_bed_count?: number | string;
};

const toPlanTier = (planCode?: string | null) => {
  const normalized = String(planCode || "starter").toLowerCase();
  if (normalized === "growth") return "Growth";
  if (normalized === "evolution") return "Evolution";
  if (normalized === "enterprise") return "Enterprise";
  return "Starter";
};

export type InventoryStore = {
  provider: DatabaseProvider;
  close(): Promise<void>;
  listProperties(context: AuthContext): Promise<InventoryProperty[]>;
  getProperty(context: AuthContext, propertyId: string): Promise<InventoryProperty>;
  createProperty(context: AuthContext, input: PropertyInput): Promise<InventoryProperty>;
  updateProperty(context: AuthContext, propertyId: string, input: PropertyInput): Promise<InventoryProperty>;
  listRoomTypes(context: AuthContext, propertyId: string): Promise<RoomTypeRecord[]>;
  createRoomType(context: AuthContext, propertyId: string, input: RoomTypeInput): Promise<RoomTypeRecord>;
  updateRoomType(context: AuthContext, propertyId: string, roomTypeId: string, input: RoomTypeInput): Promise<RoomTypeRecord>;
  deleteRoomType(context: AuthContext, propertyId: string, roomTypeId: string): Promise<{ id: string; deleted: true }>;
  listRooms(context: AuthContext, propertyId: string): Promise<RoomRecord[]>;
  createRoom(context: AuthContext, propertyId: string, input: RoomInput): Promise<RoomRecord>;
  updateRoom(context: AuthContext, propertyId: string, roomId: string, input: RoomInput): Promise<RoomRecord>;
  deleteRoom(context: AuthContext, propertyId: string, roomId: string): Promise<{ id: string; deleted: true }>;
};

const nowIso = () => new Date().toISOString();

const propertyFromRow = (row: PropertyRow): InventoryProperty => ({
  id: row.id,
  tenantId: row.tenant_id,
  organizationId: row.organization_id,
  workspaceId: row.workspace_id,
  name: row.name,
  code: row.code,
  status: row.status,
  timezone: row.timezone,
  currency: row.currency,
  locale: row.locale || "pt-BR",
  checkInTime: row.check_in_time || "14:00",
  checkOutTime: row.check_out_time || "11:00",
  planTier: toPlanTier(row.plan_code),
  logo: row.brand_logo_url || null,
  propertyColor: row.brand_color || null,
});

const roomTypeFromRow = (row: RoomTypeRow): RoomTypeRecord => ({
  id: row.id,
  tenantId: row.tenant_id,
  organizationId: row.organization_id,
  propertyId: row.property_id,
  name: row.name,
  description: row.description,
  capacityAdults: Number(row.capacity_adults),
  capacityChildren: Number(row.capacity_children),
  maxOccupancy: Number(row.max_occupancy),
  baseOccupancy: Number(row.base_occupancy),
  isShared: row.is_shared === true || row.is_shared === 1,
  defaultSalesBase:
    row.default_sales_base === "per-bed" || row.is_shared === true || row.is_shared === 1
      ? "per-bed"
      : "per-room",
  bedCount: Math.max(0, Number(row.bed_count || 0)),
  status: row.status,
  roomCount: Number(row.room_count || 0),
});

const bedFromRow = (row: BedRow): BedRecord => ({
  id: row.id,
  tenantId: row.tenant_id,
  organizationId: row.organization_id,
  propertyId: row.property_id,
  roomId: row.room_id,
  roomTypeId: row.room_type_id,
  label: row.label,
  status: row.status,
  occupancy: row.occupancy,
  active: row.is_active === true || row.is_active === 1,
  order: Number(row.sort_order || 1),
});

const roomFromRow = (row: RoomRow, beds: BedRecord[] = []): RoomRecord => {
  const isShared = row.is_shared === true || row.is_shared === 1;
  const capacity = Math.max(
    1,
    Number(row.room_type_bed_count || 0) ||
      Number(row.room_type_max_occupancy || 0) ||
      (isShared ? beds.length : 1),
  );

  return {
  id: row.id,
  tenantId: row.tenant_id,
  organizationId: row.organization_id,
  propertyId: row.property_id,
  roomTypeId: row.room_type_id,
  number: row.number,
  name: row.name,
  floor: row.floor,
  status: row.status,
  housekeepingStatus: row.housekeeping_status,
  maintenanceStatus: row.maintenance_status,
  isActive: row.is_active === true || row.is_active === 1,
  isShared,
  capacity,
  defaultSalesBase: isShared || row.default_sales_base === "per-bed" ? "per-bed" : "per-room",
  beds: beds.sort((a, b) => a.order - b.order),
  };
};

const cleanOptionalText = (value: unknown) => {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return text || null;
};

const cleanRequiredText = (value: unknown, code: string) => {
  const text = cleanOptionalText(value);
  if (!text) throw new SecurityError(400, code);
  return text;
};

const normalizePropertyCode = (value: unknown, fallbackName: string) => {
  const source = cleanOptionalText(value) || fallbackName;
  const code = source
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toUpperCase()
    .slice(0, 28);
  return code || `PROP-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
};

const normalizeRequestedPropertyId = (value: unknown) => {
  const id = cleanOptionalText(value);
  return id && /^prop-[A-Za-z0-9_-]{3,80}$/.test(id) ? id : null;
};

const cleanPropertyTime = (value: unknown, fallback: string) => {
  const text = cleanOptionalText(value);
  return text && /^\d{2}:\d{2}$/.test(text) ? text : fallback;
};

const cleanPropertyLocale = (value: unknown) => cleanOptionalText(value) || "pt-BR";

const firstDefined = (...values: unknown[]) => values.find((value) => value !== undefined);

const cleanPropertyLogo = (value: unknown, fallback: string | null = null) => {
  if (value === undefined) return fallback;
  if (value === null) return null;
  const text = String(value).trim();
  if (!text) return null;
  if (text.length > 400_000) throw new SecurityError(400, "PROPERTY_LOGO_TOO_LARGE");
  if (/^https:\/\/[^\s<>"']{1,2048}$/i.test(text)) return text;
  if (/^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(text)) return text;
  throw new SecurityError(400, "PROPERTY_LOGO_INVALID");
};

const cleanPropertyBrandColor = (value: unknown, fallback: string | null = null) => {
  if (value === undefined) return fallback;
  if (value === null) return null;
  const text = String(value).trim();
  if (!text) return null;
  if (!/^#[0-9A-F]{6}$/i.test(text)) throw new SecurityError(400, "PROPERTY_BRAND_COLOR_INVALID");
  return text.toUpperCase();
};

const normalizePropertyInput = (input: PropertyInput, existing?: PropertyRow) => {
  const name =
    input.name === undefined && existing
      ? existing.name
      : cleanRequiredText(input.name, "PROPERTY_NAME_REQUIRED");
  const codeInput = input.propertyCode ?? input.code;
  return {
    requestedId: normalizeRequestedPropertyId(input.sourcePropertyId ?? input.id),
    name,
    code:
      codeInput === undefined && existing
        ? existing.code
        : normalizePropertyCode(codeInput, name),
    timezone:
      input.timezone === undefined && existing
        ? existing.timezone
        : cleanOptionalText(input.timezone) || "America/Sao_Paulo",
    currency:
      input.currency === undefined && existing
        ? existing.currency
        : cleanOptionalText(input.currency) || "BRL",
    locale:
      input.locale === undefined && existing
        ? existing.locale || "pt-BR"
        : cleanPropertyLocale(input.locale),
    checkInTime:
      input.checkInTime === undefined && existing
        ? existing.check_in_time || "14:00"
        : cleanPropertyTime(input.checkInTime, "14:00"),
    checkOutTime:
      input.checkOutTime === undefined && existing
        ? existing.check_out_time || "11:00"
        : cleanPropertyTime(input.checkOutTime, "11:00"),
    logo: cleanPropertyLogo(
      firstDefined(input.logo, input.brandLogoUrl),
      existing?.brand_logo_url || null,
    ),
    brandColor: cleanPropertyBrandColor(
      firstDefined(input.propertyColor, input.brandColor),
      existing?.brand_color || null,
    ),
  };
};

const readInt = (value: unknown, fallback: number, code: string, min = 0) => {
  const raw = value === undefined || value === null || value === "" ? fallback : Number(value);
  if (!Number.isInteger(raw) || raw < min) throw new SecurityError(400, code);
  return raw;
};

const readBoolean = (value: unknown, fallback = false) => {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value === 1;
  const normalized = String(value).trim().toLowerCase();
  if (["true", "1", "yes", "sim"].includes(normalized)) return true;
  if (["false", "0", "no", "nao", "não"].includes(normalized)) return false;
  return fallback;
};

const readStatus = <T extends string>(value: unknown, allowed: readonly T[], fallback: T, code: string) => {
  if (value === undefined || value === null || value === "") return fallback;
  if (allowed.includes(value as T)) return value as T;
  throw new SecurityError(400, code);
};

const normalizeRoomTypeInput = (input: RoomTypeInput, existing?: RoomTypeRecord) => {
  const name =
    input.name === undefined && existing ? existing.name : cleanRequiredText(input.name, "ROOM_TYPE_NAME_REQUIRED");
  const privateInput = input.isPrivateRoom === undefined ? undefined : readBoolean(input.isPrivateRoom, true);
  const sharedInput = input.isShared === undefined ? undefined : readBoolean(input.isShared, false);
  const isShared =
    privateInput !== undefined
      ? !privateInput
      : sharedInput !== undefined
        ? sharedInput
        : existing?.isShared ?? false;
  const requestedSalesBase = cleanOptionalText(input.defaultSalesBase ?? input.pricingUnit);
  const defaultSalesBase =
    isShared || requestedSalesBase === "per-bed" ? "per-bed" : "per-room";
  const rawCapacityAdults = readInt(input.capacityAdults, existing?.capacityAdults ?? 2, "ROOM_TYPE_CAPACITY_INVALID");
  const capacityChildren = isShared
    ? 0
    : readInt(input.capacityChildren, existing?.capacityChildren ?? 0, "ROOM_TYPE_CAPACITY_INVALID");
  const requestedBedCount = readInt(input.bedCount, existing?.bedCount ?? 0, "ROOM_TYPE_CAPACITY_INVALID");
  const maxOccupancy = readInt(
    input.maxOccupancy,
    existing?.maxOccupancy ?? rawCapacityAdults + capacityChildren,
    "ROOM_TYPE_OCCUPANCY_INVALID",
    1,
  );
  const sharedCapacity = Math.max(1, requestedBedCount || maxOccupancy || rawCapacityAdults || existing?.bedCount || 1);
  const capacityAdults = isShared ? sharedCapacity : rawCapacityAdults;
  const baseOccupancy = isShared
    ? 1
    : readInt(
        input.baseOccupancy,
        existing?.baseOccupancy ?? Math.min(maxOccupancy, Math.max(1, capacityAdults)),
        "ROOM_TYPE_OCCUPANCY_INVALID",
        1,
      );
  const normalizedMaxOccupancy = isShared ? sharedCapacity : maxOccupancy;
  if (baseOccupancy > normalizedMaxOccupancy) throw new SecurityError(400, "ROOM_TYPE_OCCUPANCY_INVALID");

  return {
    name,
    description: input.description === undefined && existing ? existing.description : cleanOptionalText(input.description),
    capacityAdults,
    capacityChildren,
    maxOccupancy: normalizedMaxOccupancy,
    baseOccupancy,
    isShared,
    defaultSalesBase,
    bedCount: isShared ? sharedCapacity : 0,
    status: readStatus(input.status, ["active", "inactive"] as const, existing?.status ?? "active", "ROOM_TYPE_STATUS_INVALID"),
  };
};

const normalizeRoomInput = (input: RoomInput, existing?: RoomRecord) => ({
  roomTypeId:
    input.roomTypeId === undefined && existing
      ? existing.roomTypeId
      : cleanRequiredText(input.roomTypeId, "ROOM_TYPE_REQUIRED"),
  number: input.number === undefined && existing ? existing.number : cleanRequiredText(input.number, "ROOM_NUMBER_REQUIRED"),
  name: input.name === undefined && existing ? existing.name : cleanOptionalText(input.name),
  floor: input.floor === undefined && existing ? existing.floor : cleanOptionalText(input.floor),
  status: readStatus(
    input.status,
    ["active", "inactive", "maintenance", "blocked"] as const,
    existing?.status ?? "active",
    "ROOM_STATUS_INVALID",
  ),
  housekeepingStatus: readStatus(
    input.housekeepingStatus,
    ["clean", "dirty", "cleaning", "inspected"] as const,
    existing?.housekeepingStatus ?? "clean",
    "ROOM_HOUSEKEEPING_STATUS_INVALID",
  ),
  maintenanceStatus: readStatus(
    input.maintenanceStatus,
    ["ok", "needs_attention", "out_of_order"] as const,
    existing?.maintenanceStatus ?? "ok",
    "ROOM_MAINTENANCE_STATUS_INVALID",
  ),
  isActive: input.isActive === undefined && existing ? existing.isActive : input.isActive !== false,
  beds: Array.isArray(input.beds) ? input.beds : undefined,
});

const normalizeBedInput = (input: unknown, fallbackOrder: number) => {
  const source = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const label = cleanOptionalText(source.label ?? source.name) || `Cama ${fallbackOrder}`;
  const rawStatus = source.status === "out-of-service" ? "inactive" : source.status === "clean" ? "active" : source.status;
  const status = readStatus(
    rawStatus,
    ["active", "inactive", "maintenance", "blocked"] as const,
    "active",
    "BED_STATUS_INVALID",
  );
  const occupancy = readStatus(
    source.occupancy,
    ["vacant", "occupied"] as const,
    "vacant",
    "BED_OCCUPANCY_INVALID",
  );
  const order = readInt(source.order, fallbackOrder, "BED_ORDER_INVALID", 1);
  const id = cleanOptionalText(source.id);
  return {
    id,
    label,
    status,
    occupancy,
    isActive: readBoolean(source.active ?? source.isActive, true),
    order,
  };
};

const sqlitePropertyWhere = (context: AuthContext) =>
  context.canAccessAllProperties || context.securityRole === "SUPER_ADMIN_ROOMIX"
    ? {
        sql: `p.tenant_id = ? AND p.status = 'active' AND p.deleted_at IS NULL`,
        params: [context.tenantId],
      }
    : {
        sql: `p.tenant_id = ?
          AND p.status = 'active'
          AND p.deleted_at IS NULL
          AND EXISTS (
            SELECT 1 FROM user_property_access a
            WHERE a.tenant_id = p.tenant_id
              AND a.property_id = p.id
              AND a.user_id = ?
              AND a.status = 'active'
              AND a.deleted_at IS NULL
          )`,
        params: [context.tenantId, context.actorUserId],
      };

const postgresPropertyWhere = (context: AuthContext) =>
  context.canAccessAllProperties || context.securityRole === "SUPER_ADMIN_ROOMIX"
    ? {
        sql: `p.tenant_id = $1 AND p.status = 'active' AND p.deleted_at IS NULL`,
        params: [context.tenantId],
      }
    : {
        sql: `p.tenant_id = $1
          AND p.status = 'active'
          AND p.deleted_at IS NULL
          AND EXISTS (
            SELECT 1 FROM user_property_access a
            WHERE a.tenant_id = p.tenant_id
              AND a.property_id = p.id
              AND a.user_id = $2
              AND a.status = 'active'
              AND a.deleted_at IS NULL
          )`,
        params: [context.tenantId, context.actorUserId],
      };

export const createSqliteInventoryStore = (db = openRoomixDatabase()): InventoryStore => {
  const getPropertyRow = (context: AuthContext, propertyId: string) => {
    if (!propertyId) throw new SecurityError(400, "PROPERTY_REQUIRED");
    const row = db
      .prepare(
        `SELECT p.id, p.tenant_id, p.organization_id, p.workspace_id, p.name, p.code, p.status,
          p.timezone, p.currency, p.locale, p.check_in_time, p.check_out_time,
          p.brand_logo_url, p.brand_color,
          (SELECT o.plan_code FROM organizations o WHERE o.id = p.organization_id AND o.tenant_id = p.tenant_id LIMIT 1) AS plan_code
         FROM properties p
         WHERE p.id = ? AND p.tenant_id = ? AND p.status = 'active' AND p.deleted_at IS NULL
         LIMIT 1`,
      )
      .get(propertyId, context.tenantId) as PropertyRow | undefined;
    if (!row) throw new SecurityError(404, "PROPERTY_NOT_FOUND");
    if (context.canAccessAllProperties || context.securityRole === "SUPER_ADMIN_ROOMIX") return row;

    const membership = db
      .prepare(
        `SELECT id FROM user_property_access
         WHERE tenant_id = ? AND property_id = ? AND user_id = ? AND status = 'active' AND deleted_at IS NULL
         LIMIT 1`,
      )
      .get(context.tenantId, propertyId, context.actorUserId);
    if (!membership || !context.allowedPropertyIds.includes(propertyId)) throw new SecurityError(403, "PROPERTY_FORBIDDEN");
    return row;
  };

  const getRoomTypeRow = (context: AuthContext, propertyId: string, roomTypeId: string) => {
    getPropertyRow(context, propertyId);
    const row = db
      .prepare(
        `SELECT rt.*, (
          SELECT COUNT(*) FROM rooms r
          WHERE r.room_type_id = rt.id AND r.property_id = rt.property_id AND r.deleted_at IS NULL
        ) AS room_count
         FROM room_types rt
         WHERE rt.id = ? AND rt.property_id = ? AND rt.tenant_id = ? AND rt.deleted_at IS NULL
         LIMIT 1`,
      )
      .get(roomTypeId, propertyId, context.tenantId) as RoomTypeRow | undefined;
    if (!row) throw new SecurityError(404, "ROOM_TYPE_NOT_FOUND");
    return row;
  };

  const getRoomRow = (context: AuthContext, propertyId: string, roomId: string) => {
    getPropertyRow(context, propertyId);
    const row = db
      .prepare(
        `SELECT r.*, rt.is_shared, rt.default_sales_base,
           rt.max_occupancy AS room_type_max_occupancy,
           rt.bed_count AS room_type_bed_count
         FROM rooms r
         LEFT JOIN room_types rt
           ON rt.id = r.room_type_id
          AND rt.property_id = r.property_id
          AND rt.tenant_id = r.tenant_id
          AND rt.organization_id = r.organization_id
          AND rt.deleted_at IS NULL
         WHERE r.id = ? AND r.property_id = ? AND r.tenant_id = ? AND r.deleted_at IS NULL
         LIMIT 1`,
      )
      .get(roomId, propertyId, context.tenantId) as RoomRow | undefined;
    if (!row) throw new SecurityError(404, "ROOM_NOT_FOUND");
    return row;
  };

  const listBedRowsForRoom = (propertyId: string, roomId: string) =>
    (
      db
        .prepare(
          `SELECT * FROM room_beds
           WHERE property_id = ? AND room_id = ? AND deleted_at IS NULL
           ORDER BY sort_order ASC, label ASC`,
        )
        .all(propertyId, roomId) as BedRow[]
    ).map(bedFromRow);

  const listBedRowsForRooms = (propertyId: string, roomIds: string[]) => {
    if (roomIds.length === 0) return new Map<string, BedRecord[]>();
    const placeholders = roomIds.map(() => "?").join(", ");
    const rows = db
      .prepare(
        `SELECT * FROM room_beds
         WHERE property_id = ? AND room_id IN (${placeholders}) AND deleted_at IS NULL
         ORDER BY room_id ASC, sort_order ASC, label ASC`,
      )
      .all(propertyId, ...roomIds) as BedRow[];
    const byRoom = new Map<string, BedRecord[]>();
    rows.forEach((row) => {
      const current = byRoom.get(row.room_id) || [];
      current.push(bedFromRow(row));
      byRoom.set(row.room_id, current);
    });
    return byRoom;
  };

  const hasActiveReservationForBed = (propertyId: string, bedId: string) => {
    const existing = db
      .prepare(
        `SELECT id FROM reservations
         WHERE property_id = ? AND bed_id = ? AND deleted_at IS NULL
           AND status NOT IN ('cancelled', 'no_show', 'checked_out')
         LIMIT 1`,
      )
      .get(propertyId, bedId);
    return Boolean(existing);
  };

  const syncRoomBeds = (
    property: PropertyRow,
    room: RoomRow,
    roomType: RoomTypeRow,
    requestedBeds?: unknown[],
  ) => {
    const timestamp = nowIso();
    const existingRows = db
      .prepare(
        `SELECT * FROM room_beds
         WHERE property_id = ? AND room_id = ? AND deleted_at IS NULL
         ORDER BY sort_order ASC, label ASC`,
      )
      .all(property.id, room.id) as BedRow[];
    const existingById = new Map(existingRows.map((row) => [row.id, row]));
    const shared = roomType.is_shared === true || roomType.is_shared === 1;

    if (!shared) {
      for (const bed of existingRows) {
        if (hasActiveReservationForBed(property.id, bed.id)) continue;
        db.prepare(
          `UPDATE room_beds
           SET deleted_at = ?, updated_at = ?, is_active = 0
           WHERE id = ? AND property_id = ? AND tenant_id = ?`,
        ).run(timestamp, timestamp, bed.id, property.id, property.tenant_id);
      }
      return;
    }

    const desiredCount = Math.max(
      1,
      requestedBeds?.length || Number(roomType.bed_count || 0) || Number(roomType.max_occupancy || 1),
    );
    const normalizedRequestedBeds =
      requestedBeds && requestedBeds.length > 0
        ? requestedBeds.map((bed, index) => normalizeBedInput(bed, index + 1))
        : Array.from({ length: desiredCount }, (_, index) => normalizeBedInput({}, index + 1));
    const touchedIds = new Set<string>();

    normalizedRequestedBeds.forEach((bed, index) => {
      const existing = bed.id ? existingById.get(bed.id) : undefined;
      const bedId = existing?.id || crypto.randomUUID();
      touchedIds.add(bedId);
      if (existing) {
        db.prepare(
          `UPDATE room_beds
           SET room_type_id = ?, label = ?, status = ?, occupancy = ?, is_active = ?, sort_order = ?, updated_at = ?
           WHERE id = ? AND property_id = ? AND room_id = ? AND tenant_id = ? AND deleted_at IS NULL`,
        ).run(
          room.room_type_id,
          bed.label,
          bed.status,
          bed.occupancy,
          bed.isActive ? 1 : 0,
          bed.order || index + 1,
          timestamp,
          bedId,
          property.id,
          room.id,
          property.tenant_id,
        );
        return;
      }
      db.prepare(
        `INSERT INTO room_beds (
          id, tenant_id, organization_id, property_id, room_id, room_type_id, label,
          status, occupancy, is_active, sort_order, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        bedId,
        property.tenant_id,
        property.organization_id,
        property.id,
        room.id,
        room.room_type_id,
        bed.label,
        bed.status,
        bed.occupancy,
        bed.isActive ? 1 : 0,
        bed.order || index + 1,
        timestamp,
        timestamp,
      );
    });

    for (const existing of existingRows) {
      if (touchedIds.has(existing.id)) continue;
      if (hasActiveReservationForBed(property.id, existing.id)) continue;
      db.prepare(
        `UPDATE room_beds
         SET deleted_at = ?, updated_at = ?, is_active = 0
         WHERE id = ? AND property_id = ? AND room_id = ? AND tenant_id = ?`,
      ).run(timestamp, timestamp, existing.id, property.id, room.id, property.tenant_id);
    }
  };

  const ensureRoomNumberAvailable = (propertyId: string, number: string, exceptRoomId?: string) => {
    const existing = db
      .prepare(
        `SELECT id FROM rooms
         WHERE property_id = ? AND lower(number) = lower(?) AND deleted_at IS NULL
           AND (? IS NULL OR id <> ?)
         LIMIT 1`,
      )
      .get(propertyId, number, exceptRoomId || null, exceptRoomId || null);
    if (existing) throw new SecurityError(409, "ROOM_NUMBER_EXISTS");
  };

  const buildUniquePropertyCode = (tenantId: string, baseCode: string) => {
    for (let index = 0; index < 50; index += 1) {
      const suffix = index === 0 ? "" : `-${index + 1}`;
      const candidate = `${baseCode.slice(0, 28 - suffix.length)}${suffix}`;
      const existing = db
        .prepare(
          `SELECT id FROM properties
           WHERE tenant_id = ? AND lower(code) = lower(?) AND deleted_at IS NULL
           LIMIT 1`,
        )
        .get(tenantId, candidate);
      if (!existing) return candidate;
    }
    return `PROP-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  };

  const buildPropertyId = (requestedId?: string | null) => {
    if (requestedId) {
      const existing = db
        .prepare(
          `SELECT id FROM properties
           WHERE id = ? AND deleted_at IS NULL
           LIMIT 1`,
        )
        .get(requestedId);
      if (!existing) return requestedId;
    }
    return `prop-${crypto.randomUUID()}`;
  };

  return {
    provider: "sqlite",
    async close() {
      db.close();
    },
    async listProperties(context) {
      const where = sqlitePropertyWhere(context);
      return (
        db
          .prepare(
            `SELECT p.id, p.tenant_id, p.organization_id, p.workspace_id, p.name, p.code, p.status,
              p.timezone, p.currency, p.locale, p.check_in_time, p.check_out_time,
              p.brand_logo_url, p.brand_color,
              (SELECT o.plan_code FROM organizations o WHERE o.id = p.organization_id AND o.tenant_id = p.tenant_id LIMIT 1) AS plan_code
             FROM properties p
             WHERE ${where.sql}
             ORDER BY p.name ASC`,
          )
          .all(...where.params) as PropertyRow[]
      ).map(propertyFromRow);
    },
    async getProperty(context, propertyId) {
      return propertyFromRow(getPropertyRow(context, propertyId));
    },
    async createProperty(context, input) {
      const data = normalizePropertyInput(input);
      const id = buildPropertyId(data.requestedId);
      const workspaceId = `ws-${id}`;
      const code = buildUniquePropertyCode(context.tenantId, data.code);
      const timestamp = nowIso();
      db.exec("BEGIN;");
      try {
        db.prepare(
          `INSERT INTO properties (
            id, tenant_id, organization_id, workspace_id, name, code, status,
            timezone, currency, locale, check_in_time, check_out_time,
            brand_logo_url, brand_color, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          context.tenantId,
          context.organizationId,
          workspaceId,
          data.name,
          code,
          data.timezone,
          data.currency,
          data.locale,
          data.checkInTime,
          data.checkOutTime,
          data.logo,
          data.brandColor,
          timestamp,
          timestamp,
        );
        db.prepare(
          `INSERT INTO user_property_access (
            id, tenant_id, organization_id, property_id, user_id, role,
            permissions_json, status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, '[]', 'active', ?, ?)
          ON CONFLICT(user_id, property_id) DO UPDATE SET
            role = excluded.role,
            status = 'active',
            deleted_at = NULL,
            updated_at = excluded.updated_at`,
        ).run(
          crypto.randomUUID(),
          context.tenantId,
          context.organizationId,
          id,
          context.actorUserId,
          context.securityRole,
          timestamp,
          timestamp,
        );
        db.exec("COMMIT;");
      } catch (error) {
        db.exec("ROLLBACK;");
        throw error;
      }
      return propertyFromRow(
        db
          .prepare(
          `SELECT p.id, p.tenant_id, p.organization_id, p.workspace_id, p.name, p.code, p.status,
          p.timezone, p.currency, p.locale, p.check_in_time, p.check_out_time,
          p.brand_logo_url, p.brand_color,
              (SELECT o.plan_code FROM organizations o WHERE o.id = p.organization_id AND o.tenant_id = p.tenant_id LIMIT 1) AS plan_code
             FROM properties p
             WHERE p.id = ? AND p.tenant_id = ? AND p.deleted_at IS NULL
             LIMIT 1`,
          )
          .get(id, context.tenantId) as PropertyRow,
      );
    },
    async updateProperty(context, propertyId, input) {
      const existing = getPropertyRow(context, propertyId);
      const data = normalizePropertyInput(input, existing);
      const timestamp = nowIso();
      db.prepare(
        `UPDATE properties
         SET name = ?, code = ?, timezone = ?, currency = ?, locale = ?,
             check_in_time = ?, check_out_time = ?, brand_logo_url = ?,
             brand_color = ?, updated_at = ?
         WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL`,
      ).run(
        data.name,
        data.code,
        data.timezone,
        data.currency,
        data.locale,
        data.checkInTime,
        data.checkOutTime,
        data.logo,
        data.brandColor,
        timestamp,
        propertyId,
        context.tenantId,
      );
      return propertyFromRow(getPropertyRow(context, propertyId));
    },
    async listRoomTypes(context, propertyId) {
      getPropertyRow(context, propertyId);
      return (
        db
          .prepare(
            `SELECT rt.*, (
              SELECT COUNT(*) FROM rooms r
              WHERE r.room_type_id = rt.id AND r.property_id = rt.property_id AND r.deleted_at IS NULL
            ) AS room_count
             FROM room_types rt
             WHERE rt.property_id = ? AND rt.tenant_id = ? AND rt.deleted_at IS NULL
             ORDER BY rt.name ASC`,
          )
          .all(propertyId, context.tenantId) as RoomTypeRow[]
      ).map(roomTypeFromRow);
    },
    async createRoomType(context, propertyId, input) {
      const property = getPropertyRow(context, propertyId);
      const data = normalizeRoomTypeInput(input);
      const id = crypto.randomUUID();
      db.prepare(
        `INSERT INTO room_types (
          id, tenant_id, organization_id, property_id, name, description, capacity_adults,
          capacity_children, max_occupancy, base_occupancy, is_shared, default_sales_base,
          bed_count, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        property.tenant_id,
        property.organization_id,
        property.id,
        data.name,
        data.description,
        data.capacityAdults,
        data.capacityChildren,
        data.maxOccupancy,
        data.baseOccupancy,
        data.isShared ? 1 : 0,
        data.defaultSalesBase,
        data.bedCount,
        data.status,
        nowIso(),
        nowIso(),
      );
      return roomTypeFromRow(getRoomTypeRow(context, propertyId, id));
    },
    async updateRoomType(context, propertyId, roomTypeId, input) {
      const existing = roomTypeFromRow(getRoomTypeRow(context, propertyId, roomTypeId));
      const data = normalizeRoomTypeInput(input, existing);
      db.prepare(
        `UPDATE room_types
         SET name = ?, description = ?, capacity_adults = ?, capacity_children = ?,
             max_occupancy = ?, base_occupancy = ?, is_shared = ?, default_sales_base = ?,
             bed_count = ?, status = ?, updated_at = ?
         WHERE id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL`,
      ).run(
        data.name,
        data.description,
        data.capacityAdults,
        data.capacityChildren,
        data.maxOccupancy,
        data.baseOccupancy,
        data.isShared ? 1 : 0,
        data.defaultSalesBase,
        data.bedCount,
        data.status,
        nowIso(),
        roomTypeId,
        propertyId,
        context.tenantId,
      );
      const roomRows = db
        .prepare(
          `SELECT r.*, rt.is_shared, rt.default_sales_base,
             rt.max_occupancy AS room_type_max_occupancy,
             rt.bed_count AS room_type_bed_count
           FROM rooms r
           JOIN room_types rt
             ON rt.id = r.room_type_id
            AND rt.property_id = r.property_id
            AND rt.tenant_id = r.tenant_id
            AND rt.organization_id = r.organization_id
           WHERE r.room_type_id = ? AND r.property_id = ? AND r.tenant_id = ? AND r.deleted_at IS NULL`,
        )
        .all(roomTypeId, propertyId, context.tenantId) as RoomRow[];
      const roomTypeRow = getRoomTypeRow(context, propertyId, roomTypeId);
      for (const room of roomRows) syncRoomBeds(getPropertyRow(context, propertyId), room, roomTypeRow);
      return roomTypeFromRow(getRoomTypeRow(context, propertyId, roomTypeId));
    },
    async deleteRoomType(context, propertyId, roomTypeId) {
      getRoomTypeRow(context, propertyId, roomTypeId);
      const deletedAt = nowIso();
      db.exec("BEGIN;");
      try {
        db.prepare(
          `UPDATE rooms
           SET deleted_at = ?, updated_at = ?, status = 'inactive', is_active = 0
           WHERE room_type_id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL`,
        ).run(deletedAt, deletedAt, roomTypeId, propertyId, context.tenantId);
        db.prepare(
          `UPDATE room_beds
           SET deleted_at = ?, updated_at = ?, is_active = 0
           WHERE room_type_id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL`,
        ).run(deletedAt, deletedAt, roomTypeId, propertyId, context.tenantId);
        db.prepare(
          `UPDATE room_types
           SET deleted_at = ?, updated_at = ?, status = 'inactive'
           WHERE id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL`,
        ).run(deletedAt, deletedAt, roomTypeId, propertyId, context.tenantId);
        db.exec("COMMIT;");
      } catch (error) {
        db.exec("ROLLBACK;");
        throw error;
      }
      return { id: roomTypeId, deleted: true };
    },
    async listRooms(context, propertyId) {
      getPropertyRow(context, propertyId);
      const rows = (
        db
          .prepare(
            `SELECT r.*, rt.is_shared, rt.default_sales_base,
               rt.max_occupancy AS room_type_max_occupancy,
               rt.bed_count AS room_type_bed_count
             FROM rooms r
             LEFT JOIN room_types rt
               ON rt.id = r.room_type_id
              AND rt.property_id = r.property_id
              AND rt.tenant_id = r.tenant_id
              AND rt.organization_id = r.organization_id
              AND rt.deleted_at IS NULL
             WHERE r.property_id = ? AND r.tenant_id = ? AND r.deleted_at IS NULL
             ORDER BY r.number ASC`,
          )
          .all(propertyId, context.tenantId) as RoomRow[]
      );
      const bedsByRoom = listBedRowsForRooms(propertyId, rows.map((row) => row.id));
      return rows.map((row) => roomFromRow(row, bedsByRoom.get(row.id) || []));
    },
    async createRoom(context, propertyId, input) {
      const property = getPropertyRow(context, propertyId);
      const data = normalizeRoomInput(input);
      const roomType = getRoomTypeRow(context, propertyId, data.roomTypeId);
      ensureRoomNumberAvailable(propertyId, data.number);
      const id = crypto.randomUUID();
      db.exec("BEGIN;");
      try {
      db.prepare(
        `INSERT INTO rooms (
          id, tenant_id, organization_id, property_id, room_type_id, number, name, floor,
          status, housekeeping_status, maintenance_status, is_active, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        property.tenant_id,
        property.organization_id,
        property.id,
        data.roomTypeId,
        data.number,
        data.name,
        data.floor,
        data.status,
        data.housekeepingStatus,
        data.maintenanceStatus,
        data.isActive ? 1 : 0,
        nowIso(),
        nowIso(),
      );
        const row = getRoomRow(context, propertyId, id);
        syncRoomBeds(property, row, roomType, data.beds);
        db.exec("COMMIT;");
      } catch (error) {
        db.exec("ROLLBACK;");
        throw error;
      }
      return roomFromRow(getRoomRow(context, propertyId, id), listBedRowsForRoom(propertyId, id));
    },
    async updateRoom(context, propertyId, roomId, input) {
      const existing = roomFromRow(getRoomRow(context, propertyId, roomId));
      const data = normalizeRoomInput(input, existing);
      const property = getPropertyRow(context, propertyId);
      const roomType = getRoomTypeRow(context, propertyId, data.roomTypeId);
      ensureRoomNumberAvailable(propertyId, data.number, roomId);
      db.exec("BEGIN;");
      try {
      db.prepare(
        `UPDATE rooms
         SET room_type_id = ?, number = ?, name = ?, floor = ?, status = ?, housekeeping_status = ?,
             maintenance_status = ?, is_active = ?, updated_at = ?
         WHERE id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL`,
      ).run(
        data.roomTypeId,
        data.number,
        data.name,
        data.floor,
        data.status,
        data.housekeepingStatus,
        data.maintenanceStatus,
        data.isActive ? 1 : 0,
        nowIso(),
        roomId,
        propertyId,
        context.tenantId,
      );
        const row = getRoomRow(context, propertyId, roomId);
        syncRoomBeds(property, row, roomType, data.beds);
        db.exec("COMMIT;");
      } catch (error) {
        db.exec("ROLLBACK;");
        throw error;
      }
      return roomFromRow(getRoomRow(context, propertyId, roomId), listBedRowsForRoom(propertyId, roomId));
    },
    async deleteRoom(context, propertyId, roomId) {
      getRoomRow(context, propertyId, roomId);
      const deletedAt = nowIso();
      db.exec("BEGIN;");
      try {
      db.prepare(
        `UPDATE rooms
         SET deleted_at = ?, updated_at = ?, status = 'inactive', is_active = 0
         WHERE id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL`,
      ).run(deletedAt, deletedAt, roomId, propertyId, context.tenantId);
      db.prepare(
        `UPDATE room_beds
         SET deleted_at = ?, updated_at = ?, is_active = 0
         WHERE room_id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL`,
      ).run(deletedAt, deletedAt, roomId, propertyId, context.tenantId);
        db.exec("COMMIT;");
      } catch (error) {
        db.exec("ROLLBACK;");
        throw error;
      }
      return { id: roomId, deleted: true };
    },
  };
};

export const createPostgresInventoryStore = (pool = openPostgresPool()): InventoryStore => {
  const getPropertyRow = async (context: AuthContext, propertyId: string) => {
    if (!propertyId) throw new SecurityError(400, "PROPERTY_REQUIRED");
    const propertyResult = await pool.query<PropertyRow>(
      `SELECT p.id, p.tenant_id, p.organization_id, p.workspace_id, p.name, p.code, p.status,
        p.timezone, p.currency, p.locale, p.check_in_time, p.check_out_time,
        p.brand_logo_url, p.brand_color,
        (SELECT o.plan_code FROM organizations o WHERE o.id = p.organization_id AND o.tenant_id = p.tenant_id LIMIT 1) AS plan_code
       FROM properties p
       WHERE p.id = $1 AND p.tenant_id = $2 AND p.status = 'active' AND p.deleted_at IS NULL
       LIMIT 1`,
      [propertyId, context.tenantId],
    );
    const row = propertyResult.rows[0];
    if (!row) throw new SecurityError(404, "PROPERTY_NOT_FOUND");
    if (context.canAccessAllProperties || context.securityRole === "SUPER_ADMIN_ROOMIX") return row;

    const membership = await pool.query<{ id: string }>(
      `SELECT id FROM user_property_access
       WHERE tenant_id = $1 AND property_id = $2 AND user_id = $3 AND status = 'active' AND deleted_at IS NULL
       LIMIT 1`,
      [context.tenantId, propertyId, context.actorUserId],
    );
    if (membership.rowCount !== 1 || !context.allowedPropertyIds.includes(propertyId)) {
      throw new SecurityError(403, "PROPERTY_FORBIDDEN");
    }
    return row;
  };

  const getRoomTypeRow = async (context: AuthContext, propertyId: string, roomTypeId: string) => {
    await getPropertyRow(context, propertyId);
    const result = await pool.query<RoomTypeRow>(
      `SELECT rt.*, (
        SELECT COUNT(*) FROM rooms r
        WHERE r.room_type_id = rt.id AND r.property_id = rt.property_id AND r.deleted_at IS NULL
      ) AS room_count
       FROM room_types rt
       WHERE rt.id = $1 AND rt.property_id = $2 AND rt.tenant_id = $3 AND rt.deleted_at IS NULL
       LIMIT 1`,
      [roomTypeId, propertyId, context.tenantId],
    );
    const row = result.rows[0];
    if (!row) throw new SecurityError(404, "ROOM_TYPE_NOT_FOUND");
    return row;
  };

  const getRoomRow = async (context: AuthContext, propertyId: string, roomId: string) => {
    await getPropertyRow(context, propertyId);
    const result = await pool.query<RoomRow>(
      `SELECT r.*, rt.is_shared, rt.default_sales_base,
         rt.max_occupancy AS room_type_max_occupancy,
         rt.bed_count AS room_type_bed_count
       FROM rooms r
       LEFT JOIN room_types rt
         ON rt.id = r.room_type_id
        AND rt.property_id = r.property_id
        AND rt.tenant_id = r.tenant_id
        AND rt.organization_id = r.organization_id
        AND rt.deleted_at IS NULL
       WHERE r.id = $1 AND r.property_id = $2 AND r.tenant_id = $3 AND r.deleted_at IS NULL
       LIMIT 1`,
      [roomId, propertyId, context.tenantId],
    );
    const row = result.rows[0];
    if (!row) throw new SecurityError(404, "ROOM_NOT_FOUND");
    return row;
  };

  const listBedRowsForRoom = async (propertyId: string, roomId: string) => {
    const result = await pool.query<BedRow>(
      `SELECT * FROM room_beds
       WHERE property_id = $1 AND room_id = $2 AND deleted_at IS NULL
       ORDER BY sort_order ASC, label ASC`,
      [propertyId, roomId],
    );
    return result.rows.map(bedFromRow);
  };

  const listBedRowsForRooms = async (propertyId: string, roomIds: string[]) => {
    if (roomIds.length === 0) return new Map<string, BedRecord[]>();
    const result = await pool.query<BedRow>(
      `SELECT * FROM room_beds
       WHERE property_id = $1 AND room_id = ANY($2::text[]) AND deleted_at IS NULL
       ORDER BY room_id ASC, sort_order ASC, label ASC`,
      [propertyId, roomIds],
    );
    const byRoom = new Map<string, BedRecord[]>();
    result.rows.forEach((row) => {
      const current = byRoom.get(row.room_id) || [];
      current.push(bedFromRow(row));
      byRoom.set(row.room_id, current);
    });
    return byRoom;
  };

  const hasActiveReservationForBed = async (propertyId: string, bedId: string) => {
    const result = await pool.query<{ id: string }>(
      `SELECT id FROM reservations
       WHERE property_id = $1 AND bed_id = $2 AND deleted_at IS NULL
         AND status NOT IN ('cancelled', 'no_show', 'checked_out')
       LIMIT 1`,
      [propertyId, bedId],
    );
    return Boolean(result.rows[0]);
  };

  const syncRoomBeds = async (
    client: { query: RoomixPostgresPool["query"] },
    property: PropertyRow,
    room: RoomRow,
    roomType: RoomTypeRow,
    requestedBeds?: unknown[],
  ) => {
    const existingResult = await client.query<BedRow>(
      `SELECT * FROM room_beds
       WHERE property_id = $1 AND room_id = $2 AND deleted_at IS NULL
       ORDER BY sort_order ASC, label ASC`,
      [property.id, room.id],
    );
    const existingRows = existingResult.rows;
    const existingById = new Map(existingRows.map((row) => [row.id, row]));
    const shared = roomType.is_shared === true || roomType.is_shared === 1;

    if (!shared) {
      for (const bed of existingRows) {
        if (await hasActiveReservationForBed(property.id, bed.id)) continue;
        await client.query(
          `UPDATE room_beds
           SET deleted_at = now(), updated_at = now(), is_active = false
           WHERE id = $1 AND property_id = $2 AND tenant_id = $3`,
          [bed.id, property.id, property.tenant_id],
        );
      }
      return;
    }

    const desiredCount = Math.max(
      1,
      requestedBeds?.length || Number(roomType.bed_count || 0) || Number(roomType.max_occupancy || 1),
    );
    const normalizedRequestedBeds =
      requestedBeds && requestedBeds.length > 0
        ? requestedBeds.map((bed, index) => normalizeBedInput(bed, index + 1))
        : Array.from({ length: desiredCount }, (_, index) => normalizeBedInput({}, index + 1));
    const touchedIds = new Set<string>();

    for (const [index, bed] of normalizedRequestedBeds.entries()) {
      const existing = bed.id ? existingById.get(bed.id) : undefined;
      const bedId = existing?.id || crypto.randomUUID();
      touchedIds.add(bedId);
      if (existing) {
        await client.query(
          `UPDATE room_beds
           SET room_type_id = $1, label = $2, status = $3, occupancy = $4,
               is_active = $5, sort_order = $6, updated_at = now()
           WHERE id = $7 AND property_id = $8 AND room_id = $9 AND tenant_id = $10 AND deleted_at IS NULL`,
          [
            room.room_type_id,
            bed.label,
            bed.status,
            bed.occupancy,
            bed.isActive,
            bed.order || index + 1,
            bedId,
            property.id,
            room.id,
            property.tenant_id,
          ],
        );
        continue;
      }
      await client.query(
        `INSERT INTO room_beds (
          id, tenant_id, organization_id, property_id, room_id, room_type_id, label,
          status, occupancy, is_active, sort_order
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          bedId,
          property.tenant_id,
          property.organization_id,
          property.id,
          room.id,
          room.room_type_id,
          bed.label,
          bed.status,
          bed.occupancy,
          bed.isActive,
          bed.order || index + 1,
        ],
      );
    }

    for (const existing of existingRows) {
      if (touchedIds.has(existing.id)) continue;
      if (await hasActiveReservationForBed(property.id, existing.id)) continue;
      await client.query(
        `UPDATE room_beds
         SET deleted_at = now(), updated_at = now(), is_active = false
         WHERE id = $1 AND property_id = $2 AND room_id = $3 AND tenant_id = $4`,
        [existing.id, property.id, room.id, property.tenant_id],
      );
    }
  };

  const ensureRoomNumberAvailable = async (propertyId: string, number: string, exceptRoomId?: string) => {
    const result = await pool.query<{ id: string }>(
      `SELECT id FROM rooms
       WHERE property_id = $1 AND lower(number) = lower($2) AND deleted_at IS NULL
         AND ($3::text IS NULL OR id <> $3)
       LIMIT 1`,
      [propertyId, number, exceptRoomId || null],
    );
    if (result.rowCount) throw new SecurityError(409, "ROOM_NUMBER_EXISTS");
  };

  const buildUniquePropertyCode = async (tenantId: string, baseCode: string) => {
    for (let index = 0; index < 50; index += 1) {
      const suffix = index === 0 ? "" : `-${index + 1}`;
      const candidate = `${baseCode.slice(0, 28 - suffix.length)}${suffix}`;
      const result = await pool.query<{ id: string }>(
        `SELECT id FROM properties
         WHERE tenant_id = $1 AND lower(code) = lower($2) AND deleted_at IS NULL
         LIMIT 1`,
        [tenantId, candidate],
      );
      if (!result.rowCount) return candidate;
    }
    return `PROP-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  };

  const buildPropertyId = async (requestedId?: string | null) => {
    if (requestedId) {
      const result = await pool.query<{ id: string }>(
        `SELECT id FROM properties
         WHERE id = $1 AND deleted_at IS NULL
         LIMIT 1`,
        [requestedId],
      );
      if (!result.rowCount) return requestedId;
    }
    return `prop-${crypto.randomUUID()}`;
  };

  return {
    provider: "postgres",
    async close() {
      await closePostgresPool(pool);
    },
    async listProperties(context) {
      const where = postgresPropertyWhere(context);
      const result = await pool.query<PropertyRow>(
        `SELECT p.id, p.tenant_id, p.organization_id, p.workspace_id, p.name, p.code, p.status,
          p.timezone, p.currency, p.locale, p.check_in_time, p.check_out_time,
          p.brand_logo_url, p.brand_color,
          (SELECT o.plan_code FROM organizations o WHERE o.id = p.organization_id AND o.tenant_id = p.tenant_id LIMIT 1) AS plan_code
         FROM properties p
         WHERE ${where.sql}
         ORDER BY p.name ASC`,
        where.params,
      );
      return result.rows.map(propertyFromRow);
    },
    async getProperty(context, propertyId) {
      return propertyFromRow(await getPropertyRow(context, propertyId));
    },
    async createProperty(context, input) {
      const data = normalizePropertyInput(input);
      const id = await buildPropertyId(data.requestedId);
      const workspaceId = `ws-${id}`;
      const code = await buildUniquePropertyCode(context.tenantId, data.code);
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          `INSERT INTO properties (
            id, tenant_id, organization_id, workspace_id, name, code, status,
            timezone, currency, locale, check_in_time, check_out_time,
            brand_logo_url, brand_color
          ) VALUES ($1, $2, $3, $4, $5, $6, 'active', $7, $8, $9, $10, $11, $12, $13)`,
          [
            id,
            context.tenantId,
            context.organizationId,
            workspaceId,
            data.name,
            code,
            data.timezone,
            data.currency,
            data.locale,
            data.checkInTime,
            data.checkOutTime,
            data.logo,
            data.brandColor,
          ],
        );
        await client.query(
          `INSERT INTO user_property_access (
            id, tenant_id, organization_id, property_id, user_id, role,
            permissions_json, status
          ) VALUES ($1, $2, $3, $4, $5, $6, '[]'::jsonb, 'active')
          ON CONFLICT(user_id, property_id) DO UPDATE SET
            role = excluded.role,
            status = 'active',
            deleted_at = NULL,
            updated_at = now()`,
          [
            crypto.randomUUID(),
            context.tenantId,
            context.organizationId,
            id,
            context.actorUserId,
            context.securityRole,
          ],
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
      const result = await pool.query<PropertyRow>(
        `SELECT p.id, p.tenant_id, p.organization_id, p.workspace_id, p.name, p.code, p.status,
          p.timezone, p.currency, p.locale, p.check_in_time, p.check_out_time,
          p.brand_logo_url, p.brand_color,
          (SELECT o.plan_code FROM organizations o WHERE o.id = p.organization_id AND o.tenant_id = p.tenant_id LIMIT 1) AS plan_code
         FROM properties p
         WHERE p.id = $1 AND p.tenant_id = $2 AND p.deleted_at IS NULL
         LIMIT 1`,
        [id, context.tenantId],
      );
      return propertyFromRow(result.rows[0]);
    },
    async updateProperty(context, propertyId, input) {
      const existing = await getPropertyRow(context, propertyId);
      const data = normalizePropertyInput(input, existing);
      await pool.query(
        `UPDATE properties
         SET name = $1, code = $2, timezone = $3, currency = $4, locale = $5,
             check_in_time = $6, check_out_time = $7, brand_logo_url = $8,
             brand_color = $9, updated_at = now()
         WHERE id = $10 AND tenant_id = $11 AND deleted_at IS NULL`,
        [
          data.name,
          data.code,
          data.timezone,
          data.currency,
          data.locale,
          data.checkInTime,
          data.checkOutTime,
          data.logo,
          data.brandColor,
          propertyId,
          context.tenantId,
        ],
      );
      return propertyFromRow(await getPropertyRow(context, propertyId));
    },
    async listRoomTypes(context, propertyId) {
      await getPropertyRow(context, propertyId);
      const result = await pool.query<RoomTypeRow>(
        `SELECT rt.*, (
          SELECT COUNT(*) FROM rooms r
          WHERE r.room_type_id = rt.id AND r.property_id = rt.property_id AND r.deleted_at IS NULL
        ) AS room_count
         FROM room_types rt
         WHERE rt.property_id = $1 AND rt.tenant_id = $2 AND rt.deleted_at IS NULL
         ORDER BY rt.name ASC`,
        [propertyId, context.tenantId],
      );
      return result.rows.map(roomTypeFromRow);
    },
    async createRoomType(context, propertyId, input) {
      const property = await getPropertyRow(context, propertyId);
      const data = normalizeRoomTypeInput(input);
      const id = crypto.randomUUID();
      await pool.query(
        `INSERT INTO room_types (
          id, tenant_id, organization_id, property_id, name, description, capacity_adults,
          capacity_children, max_occupancy, base_occupancy, is_shared, default_sales_base,
          bed_count, status
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
        [
          id,
          property.tenant_id,
          property.organization_id,
          property.id,
          data.name,
          data.description,
          data.capacityAdults,
          data.capacityChildren,
          data.maxOccupancy,
          data.baseOccupancy,
          data.isShared,
          data.defaultSalesBase,
          data.bedCount,
          data.status,
        ],
      );
      return roomTypeFromRow(await getRoomTypeRow(context, propertyId, id));
    },
    async updateRoomType(context, propertyId, roomTypeId, input) {
      const existing = roomTypeFromRow(await getRoomTypeRow(context, propertyId, roomTypeId));
      const data = normalizeRoomTypeInput(input, existing);
      await pool.query(
        `UPDATE room_types
         SET name = $1, description = $2, capacity_adults = $3, capacity_children = $4,
             max_occupancy = $5, base_occupancy = $6, is_shared = $7,
             default_sales_base = $8, bed_count = $9, status = $10, updated_at = now()
         WHERE id = $11 AND property_id = $12 AND tenant_id = $13 AND deleted_at IS NULL`,
        [
          data.name,
          data.description,
          data.capacityAdults,
          data.capacityChildren,
          data.maxOccupancy,
          data.baseOccupancy,
          data.isShared,
          data.defaultSalesBase,
          data.bedCount,
          data.status,
          roomTypeId,
          propertyId,
          context.tenantId,
        ],
      );
      const property = await getPropertyRow(context, propertyId);
      const roomTypeRow = await getRoomTypeRow(context, propertyId, roomTypeId);
      const roomRows = await pool.query<RoomRow>(
        `SELECT r.*, rt.is_shared, rt.default_sales_base,
           rt.max_occupancy AS room_type_max_occupancy,
           rt.bed_count AS room_type_bed_count
         FROM rooms r
         JOIN room_types rt
           ON rt.id = r.room_type_id
          AND rt.property_id = r.property_id
          AND rt.tenant_id = r.tenant_id
          AND rt.organization_id = r.organization_id
         WHERE r.room_type_id = $1 AND r.property_id = $2 AND r.tenant_id = $3 AND r.deleted_at IS NULL`,
        [roomTypeId, propertyId, context.tenantId],
      );
      for (const room of roomRows.rows) await syncRoomBeds(pool, property, room, roomTypeRow);
      return roomTypeFromRow(await getRoomTypeRow(context, propertyId, roomTypeId));
    },
    async deleteRoomType(context, propertyId, roomTypeId) {
      await getRoomTypeRow(context, propertyId, roomTypeId);
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          `UPDATE rooms
           SET deleted_at = now(), updated_at = now(), status = 'inactive', is_active = false
           WHERE room_type_id = $1 AND property_id = $2 AND tenant_id = $3 AND deleted_at IS NULL`,
          [roomTypeId, propertyId, context.tenantId],
        );
        await client.query(
          `UPDATE room_beds
           SET deleted_at = now(), updated_at = now(), is_active = false
           WHERE room_type_id = $1 AND property_id = $2 AND tenant_id = $3 AND deleted_at IS NULL`,
          [roomTypeId, propertyId, context.tenantId],
        );
        await client.query(
          `UPDATE room_types
           SET deleted_at = now(), updated_at = now(), status = 'inactive'
           WHERE id = $1 AND property_id = $2 AND tenant_id = $3 AND deleted_at IS NULL`,
          [roomTypeId, propertyId, context.tenantId],
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
      return { id: roomTypeId, deleted: true };
    },
    async listRooms(context, propertyId) {
      await getPropertyRow(context, propertyId);
      const result = await pool.query<RoomRow>(
        `SELECT r.*, rt.is_shared, rt.default_sales_base,
           rt.max_occupancy AS room_type_max_occupancy,
           rt.bed_count AS room_type_bed_count
         FROM rooms r
         LEFT JOIN room_types rt
           ON rt.id = r.room_type_id
          AND rt.property_id = r.property_id
          AND rt.tenant_id = r.tenant_id
          AND rt.organization_id = r.organization_id
          AND rt.deleted_at IS NULL
         WHERE r.property_id = $1 AND r.tenant_id = $2 AND r.deleted_at IS NULL
         ORDER BY r.number ASC`,
        [propertyId, context.tenantId],
      );
      const bedsByRoom = await listBedRowsForRooms(propertyId, result.rows.map((row) => row.id));
      return result.rows.map((row) => roomFromRow(row, bedsByRoom.get(row.id) || []));
    },
    async createRoom(context, propertyId, input) {
      const property = await getPropertyRow(context, propertyId);
      const data = normalizeRoomInput(input);
      const roomType = await getRoomTypeRow(context, propertyId, data.roomTypeId);
      await ensureRoomNumberAvailable(propertyId, data.number);
      const id = crypto.randomUUID();
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          `INSERT INTO rooms (
            id, tenant_id, organization_id, property_id, room_type_id, number, name, floor,
            status, housekeeping_status, maintenance_status, is_active
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [
            id,
            property.tenant_id,
            property.organization_id,
            property.id,
            data.roomTypeId,
            data.number,
            data.name,
            data.floor,
            data.status,
            data.housekeepingStatus,
            data.maintenanceStatus,
            data.isActive,
          ],
        );
        await syncRoomBeds(
          client,
          property,
          {
            id,
            tenant_id: property.tenant_id,
            organization_id: property.organization_id,
            property_id: property.id,
            room_type_id: data.roomTypeId,
            number: data.number,
            name: data.name,
            floor: data.floor,
            status: data.status,
            housekeeping_status: data.housekeepingStatus,
            maintenance_status: data.maintenanceStatus,
            is_active: data.isActive,
            is_shared: roomType.is_shared,
            default_sales_base: roomType.default_sales_base,
            room_type_max_occupancy: roomType.max_occupancy,
            room_type_bed_count: roomType.bed_count,
          },
          roomType,
          data.beds,
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
      return roomFromRow(await getRoomRow(context, propertyId, id), await listBedRowsForRoom(propertyId, id));
    },
    async updateRoom(context, propertyId, roomId, input) {
      const existing = roomFromRow(await getRoomRow(context, propertyId, roomId));
      const data = normalizeRoomInput(input, existing);
      const property = await getPropertyRow(context, propertyId);
      const roomType = await getRoomTypeRow(context, propertyId, data.roomTypeId);
      await ensureRoomNumberAvailable(propertyId, data.number, roomId);
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          `UPDATE rooms
           SET room_type_id = $1, number = $2, name = $3, floor = $4, status = $5, housekeeping_status = $6,
               maintenance_status = $7, is_active = $8, updated_at = now()
           WHERE id = $9 AND property_id = $10 AND tenant_id = $11 AND deleted_at IS NULL`,
          [
            data.roomTypeId,
            data.number,
            data.name,
            data.floor,
            data.status,
            data.housekeepingStatus,
            data.maintenanceStatus,
            data.isActive,
            roomId,
            propertyId,
            context.tenantId,
          ],
        );
        await syncRoomBeds(
          client,
          property,
          {
            id: roomId,
            tenant_id: property.tenant_id,
            organization_id: property.organization_id,
            property_id: property.id,
            room_type_id: data.roomTypeId,
            number: data.number,
            name: data.name,
            floor: data.floor,
            status: data.status,
            housekeeping_status: data.housekeepingStatus,
            maintenance_status: data.maintenanceStatus,
            is_active: data.isActive,
            is_shared: roomType.is_shared,
            default_sales_base: roomType.default_sales_base,
            room_type_max_occupancy: roomType.max_occupancy,
            room_type_bed_count: roomType.bed_count,
          },
          roomType,
          data.beds,
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
      return roomFromRow(await getRoomRow(context, propertyId, roomId), await listBedRowsForRoom(propertyId, roomId));
    },
    async deleteRoom(context, propertyId, roomId) {
      await getRoomRow(context, propertyId, roomId);
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          `UPDATE rooms
           SET deleted_at = now(), updated_at = now(), status = 'inactive', is_active = false
           WHERE id = $1 AND property_id = $2 AND tenant_id = $3 AND deleted_at IS NULL`,
          [roomId, propertyId, context.tenantId],
        );
        await client.query(
          `UPDATE room_beds
           SET deleted_at = now(), updated_at = now(), is_active = false
           WHERE room_id = $1 AND property_id = $2 AND tenant_id = $3 AND deleted_at IS NULL`,
          [roomId, propertyId, context.tenantId],
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
      return { id: roomId, deleted: true };
    },
  };
};

export const createConfiguredInventoryStore = () =>
  getDatabaseProvider() === "postgres" ? createPostgresInventoryStore() : createSqliteInventoryStore();
