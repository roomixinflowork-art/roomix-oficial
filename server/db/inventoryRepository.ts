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
  status: "active" | "inactive";
  roomCount: number;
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
};

export type RoomTypeInput = {
  name?: unknown;
  description?: unknown;
  capacityAdults?: unknown;
  capacityChildren?: unknown;
  maxOccupancy?: unknown;
  baseOccupancy?: unknown;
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
  status: "active" | "inactive";
  room_count?: number | string;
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
  status: row.status,
  roomCount: Number(row.room_count || 0),
});

const roomFromRow = (row: RoomRow): RoomRecord => ({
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
});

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

const normalizePropertyInput = (input: PropertyInput) => {
  const name = cleanRequiredText(input.name, "PROPERTY_NAME_REQUIRED");
  return {
    requestedId: normalizeRequestedPropertyId(input.sourcePropertyId ?? input.id),
    name,
    code: normalizePropertyCode(input.propertyCode ?? input.code, name),
    timezone: cleanOptionalText(input.timezone) || "America/Sao_Paulo",
    currency: cleanOptionalText(input.currency) || "BRL",
    locale: cleanPropertyLocale(input.locale),
    checkInTime: cleanPropertyTime(input.checkInTime, "14:00"),
    checkOutTime: cleanPropertyTime(input.checkOutTime, "11:00"),
  };
};

const readInt = (value: unknown, fallback: number, code: string, min = 0) => {
  const raw = value === undefined || value === null || value === "" ? fallback : Number(value);
  if (!Number.isInteger(raw) || raw < min) throw new SecurityError(400, code);
  return raw;
};

const readStatus = <T extends string>(value: unknown, allowed: readonly T[], fallback: T, code: string) => {
  if (value === undefined || value === null || value === "") return fallback;
  if (allowed.includes(value as T)) return value as T;
  throw new SecurityError(400, code);
};

const normalizeRoomTypeInput = (input: RoomTypeInput, existing?: RoomTypeRecord) => {
  const name =
    input.name === undefined && existing ? existing.name : cleanRequiredText(input.name, "ROOM_TYPE_NAME_REQUIRED");
  const capacityAdults = readInt(input.capacityAdults, existing?.capacityAdults ?? 2, "ROOM_TYPE_CAPACITY_INVALID");
  const capacityChildren = readInt(input.capacityChildren, existing?.capacityChildren ?? 0, "ROOM_TYPE_CAPACITY_INVALID");
  const maxOccupancy = readInt(input.maxOccupancy, existing?.maxOccupancy ?? capacityAdults + capacityChildren, "ROOM_TYPE_OCCUPANCY_INVALID", 1);
  const baseOccupancy = readInt(input.baseOccupancy, existing?.baseOccupancy ?? Math.min(maxOccupancy, Math.max(1, capacityAdults)), "ROOM_TYPE_OCCUPANCY_INVALID", 1);
  if (baseOccupancy > maxOccupancy) throw new SecurityError(400, "ROOM_TYPE_OCCUPANCY_INVALID");

  return {
    name,
    description: input.description === undefined && existing ? existing.description : cleanOptionalText(input.description),
    capacityAdults,
    capacityChildren,
    maxOccupancy,
    baseOccupancy,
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
});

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
        `SELECT * FROM rooms
         WHERE id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL
         LIMIT 1`,
      )
      .get(roomId, propertyId, context.tenantId) as RoomRow | undefined;
    if (!row) throw new SecurityError(404, "ROOM_NOT_FOUND");
    return row;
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
            timezone, currency, locale, check_in_time, check_out_time, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?)`,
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
              (SELECT o.plan_code FROM organizations o WHERE o.id = p.organization_id AND o.tenant_id = p.tenant_id LIMIT 1) AS plan_code
             FROM properties p
             WHERE p.id = ? AND p.tenant_id = ? AND p.deleted_at IS NULL
             LIMIT 1`,
          )
          .get(id, context.tenantId) as PropertyRow,
      );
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
          capacity_children, max_occupancy, base_occupancy, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
             max_occupancy = ?, base_occupancy = ?, status = ?, updated_at = ?
         WHERE id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL`,
      ).run(
        data.name,
        data.description,
        data.capacityAdults,
        data.capacityChildren,
        data.maxOccupancy,
        data.baseOccupancy,
        data.status,
        nowIso(),
        roomTypeId,
        propertyId,
        context.tenantId,
      );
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
      return (
        db
          .prepare(
            `SELECT * FROM rooms
             WHERE property_id = ? AND tenant_id = ? AND deleted_at IS NULL
             ORDER BY number ASC`,
          )
          .all(propertyId, context.tenantId) as RoomRow[]
      ).map(roomFromRow);
    },
    async createRoom(context, propertyId, input) {
      const property = getPropertyRow(context, propertyId);
      const data = normalizeRoomInput(input);
      getRoomTypeRow(context, propertyId, data.roomTypeId);
      ensureRoomNumberAvailable(propertyId, data.number);
      const id = crypto.randomUUID();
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
      return roomFromRow(getRoomRow(context, propertyId, id));
    },
    async updateRoom(context, propertyId, roomId, input) {
      const existing = roomFromRow(getRoomRow(context, propertyId, roomId));
      const data = normalizeRoomInput(input, existing);
      getRoomTypeRow(context, propertyId, data.roomTypeId);
      ensureRoomNumberAvailable(propertyId, data.number, roomId);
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
      return roomFromRow(getRoomRow(context, propertyId, roomId));
    },
    async deleteRoom(context, propertyId, roomId) {
      getRoomRow(context, propertyId, roomId);
      const deletedAt = nowIso();
      db.prepare(
        `UPDATE rooms
         SET deleted_at = ?, updated_at = ?, status = 'inactive', is_active = 0
         WHERE id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL`,
      ).run(deletedAt, deletedAt, roomId, propertyId, context.tenantId);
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
      `SELECT * FROM rooms
       WHERE id = $1 AND property_id = $2 AND tenant_id = $3 AND deleted_at IS NULL
       LIMIT 1`,
      [roomId, propertyId, context.tenantId],
    );
    const row = result.rows[0];
    if (!row) throw new SecurityError(404, "ROOM_NOT_FOUND");
    return row;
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
            timezone, currency, locale, check_in_time, check_out_time
          ) VALUES ($1, $2, $3, $4, $5, $6, 'active', $7, $8, $9, $10, $11)`,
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
          (SELECT o.plan_code FROM organizations o WHERE o.id = p.organization_id AND o.tenant_id = p.tenant_id LIMIT 1) AS plan_code
         FROM properties p
         WHERE p.id = $1 AND p.tenant_id = $2 AND p.deleted_at IS NULL
         LIMIT 1`,
        [id, context.tenantId],
      );
      return propertyFromRow(result.rows[0]);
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
          capacity_children, max_occupancy, base_occupancy, status
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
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
             max_occupancy = $5, base_occupancy = $6, status = $7, updated_at = now()
         WHERE id = $8 AND property_id = $9 AND tenant_id = $10 AND deleted_at IS NULL`,
        [
          data.name,
          data.description,
          data.capacityAdults,
          data.capacityChildren,
          data.maxOccupancy,
          data.baseOccupancy,
          data.status,
          roomTypeId,
          propertyId,
          context.tenantId,
        ],
      );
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
        `SELECT * FROM rooms
         WHERE property_id = $1 AND tenant_id = $2 AND deleted_at IS NULL
         ORDER BY number ASC`,
        [propertyId, context.tenantId],
      );
      return result.rows.map(roomFromRow);
    },
    async createRoom(context, propertyId, input) {
      const property = await getPropertyRow(context, propertyId);
      const data = normalizeRoomInput(input);
      await getRoomTypeRow(context, propertyId, data.roomTypeId);
      await ensureRoomNumberAvailable(propertyId, data.number);
      const id = crypto.randomUUID();
      await pool.query(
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
      return roomFromRow(await getRoomRow(context, propertyId, id));
    },
    async updateRoom(context, propertyId, roomId, input) {
      const existing = roomFromRow(await getRoomRow(context, propertyId, roomId));
      const data = normalizeRoomInput(input, existing);
      await getRoomTypeRow(context, propertyId, data.roomTypeId);
      await ensureRoomNumberAvailable(propertyId, data.number, roomId);
      await pool.query(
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
      return roomFromRow(await getRoomRow(context, propertyId, roomId));
    },
    async deleteRoom(context, propertyId, roomId) {
      await getRoomRow(context, propertyId, roomId);
      await pool.query(
        `UPDATE rooms
         SET deleted_at = now(), updated_at = now(), status = 'inactive', is_active = false
         WHERE id = $1 AND property_id = $2 AND tenant_id = $3 AND deleted_at IS NULL`,
        [roomId, propertyId, context.tenantId],
      );
      return { id: roomId, deleted: true };
    },
  };
};

export const createConfiguredInventoryStore = () =>
  getDatabaseProvider() === "postgres" ? createPostgresInventoryStore() : createSqliteInventoryStore();
