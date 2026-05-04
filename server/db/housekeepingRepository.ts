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

export type HousekeepingTaskType = "housekeeping_cleaning";
export type HousekeepingTaskStatus = "pending" | "in_progress" | "completed" | "cancelled";
export type HousekeepingTaskPriority = "low" | "normal" | "high" | "urgent";

export type HousekeepingTaskRecord = {
  id: string;
  tenantId: string;
  organizationId: string;
  propertyId: string;
  roomId: string;
  reservationId: string | null;
  type: HousekeepingTaskType;
  status: HousekeepingTaskStatus;
  priority: HousekeepingTaskPriority;
  title: string;
  description: string | null;
  guestName: string | null;
  createdFrom: string;
  assignedToUserId: string | null;
  dueAt: string | null;
  completedAt: string | null;
  completedByUserId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};

export type HousekeepingTaskInput = {
  roomId?: unknown;
  room_id?: unknown;
  reservationId?: unknown;
  reservation_id?: unknown;
  type?: unknown;
  status?: unknown;
  priority?: unknown;
  title?: unknown;
  description?: unknown;
  guestName?: unknown;
  guest_name?: unknown;
  createdFrom?: unknown;
  created_from?: unknown;
  assignedToUserId?: unknown;
  assigned_to_user_id?: unknown;
  dueAt?: unknown;
  due_at?: unknown;
  metadata?: unknown;
};

export type HousekeepingTaskCreateResult = {
  task: HousekeepingTaskRecord;
  reused: boolean;
};

export type HousekeepingStore = {
  provider: DatabaseProvider;
  close(): Promise<void>;
  listTasks(context: AuthContext, propertyId: string): Promise<HousekeepingTaskRecord[]>;
  createTask(context: AuthContext, propertyId: string, input: HousekeepingTaskInput): Promise<HousekeepingTaskCreateResult>;
  updateTask(
    context: AuthContext,
    propertyId: string,
    taskId: string,
    input: HousekeepingTaskInput,
  ): Promise<HousekeepingTaskRecord>;
  completeTask(
    context: AuthContext,
    propertyId: string,
    taskId: string,
    completedByUserId: string,
  ): Promise<HousekeepingTaskRecord>;
};

type PropertyRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
  workspace_id: string;
};

type RoomRow = {
  id: string;
  property_id: string;
  tenant_id: string;
  organization_id: string;
  number?: string;
  name?: string | null;
};

type ReservationRow = {
  id: string;
  property_id: string;
  tenant_id: string;
  organization_id: string;
};

type HousekeepingTaskRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
  property_id: string;
  room_id: string;
  reservation_id: string | null;
  type: HousekeepingTaskType;
  status: HousekeepingTaskStatus;
  priority: HousekeepingTaskPriority;
  title: string;
  description: string | null;
  guest_name: string | null;
  created_from: string;
  assigned_to_user_id: string | null;
  due_at: string | Date | null;
  completed_at: string | Date | null;
  completed_by_user_id: string | null;
  metadata: string | Record<string, unknown> | null;
  created_at: string | Date;
  updated_at: string | Date;
};

const allowedTypes: readonly HousekeepingTaskType[] = ["housekeeping_cleaning"];
const allowedStatuses: readonly HousekeepingTaskStatus[] = ["pending", "in_progress", "completed", "cancelled"];
const allowedPriorities: readonly HousekeepingTaskPriority[] = ["low", "normal", "high", "urgent"];

const nowIso = () => new Date().toISOString();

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

const getInput = (input: Record<string, unknown>, ...keys: string[]) => {
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(input, key)) return input[key];
  }
  return undefined;
};

const readStatus = <T extends string>(value: unknown, allowed: readonly T[], fallback: T, code: string) => {
  if (value === undefined || value === null || value === "") return fallback;
  if (allowed.includes(value as T)) return value as T;
  throw new SecurityError(400, code);
};

const readOptionalIso = (value: unknown, existing?: string | null) => {
  if (value === undefined) return existing ?? null;
  const text = cleanOptionalText(value);
  if (!text) return null;
  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) throw new SecurityError(400, "HOUSEKEEPING_DUE_AT_INVALID");
  return parsed.toISOString();
};

const toIsoOrNull = (value: string | Date | null | undefined) => {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString();
};

const parseMetadata = (value: HousekeepingTaskRow["metadata"]) => {
  if (!value) return {};
  if (typeof value === "object") return value as Record<string, unknown>;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

const sanitizeMetadata = (value: unknown) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const safe: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (/tenant|organization|workspace|property|password|token|secret|credential/i.test(key)) continue;
    if (entry === undefined || typeof entry === "function") continue;
    if (entry && typeof entry === "object" && !Array.isArray(entry)) {
      safe[key] = sanitizeMetadata(entry);
    } else if (Array.isArray(entry)) {
      safe[key] = entry.slice(0, 20).map((item) =>
        item && typeof item === "object" ? sanitizeMetadata(item) : item,
      );
    } else {
      safe[key] = entry;
    }
  }
  const serialized = JSON.stringify(safe);
  if (serialized.length > 4096) throw new SecurityError(400, "HOUSEKEEPING_METADATA_TOO_LARGE");
  return safe;
};

const taskFromRow = (row: HousekeepingTaskRow): HousekeepingTaskRecord => ({
  id: row.id,
  tenantId: row.tenant_id,
  organizationId: row.organization_id,
  propertyId: row.property_id,
  roomId: row.room_id,
  reservationId: row.reservation_id,
  type: row.type,
  status: row.status,
  priority: row.priority,
  title: row.title,
  description: row.description,
  guestName: row.guest_name,
  createdFrom: row.created_from,
  assignedToUserId: row.assigned_to_user_id,
  dueAt: toIsoOrNull(row.due_at),
  completedAt: toIsoOrNull(row.completed_at),
  completedByUserId: row.completed_by_user_id,
  metadata: parseMetadata(row.metadata),
  createdAt: toIsoOrNull(row.created_at) || nowIso(),
  updatedAt: toIsoOrNull(row.updated_at) || nowIso(),
});

const normalizeTaskInput = (input: HousekeepingTaskInput, existing?: HousekeepingTaskRecord) => {
  const source = input as Record<string, unknown>;
  const roomId =
    getInput(source, "roomId", "room_id") === undefined && existing
      ? existing.roomId
      : cleanRequiredText(getInput(source, "roomId", "room_id"), "HOUSEKEEPING_ROOM_REQUIRED");
  const reservationId =
    getInput(source, "reservationId", "reservation_id") === undefined && existing
      ? existing.reservationId
      : cleanOptionalText(getInput(source, "reservationId", "reservation_id"));
  const type = readStatus(
    getInput(source, "type"),
    allowedTypes,
    existing?.type ?? "housekeeping_cleaning",
    "HOUSEKEEPING_TYPE_INVALID",
  );
  const status = readStatus(
    getInput(source, "status"),
    allowedStatuses,
    existing?.status ?? "pending",
    "HOUSEKEEPING_STATUS_INVALID",
  );
  const priority = readStatus(
    getInput(source, "priority"),
    allowedPriorities,
    existing?.priority ?? "normal",
    "HOUSEKEEPING_PRIORITY_INVALID",
  );
  const title =
    getInput(source, "title") === undefined && existing
      ? existing.title
      : cleanOptionalText(getInput(source, "title")) || `Limpeza da unidade ${roomId}`;
  return {
    roomId,
    reservationId,
    type,
    status,
    priority,
    title,
    description:
      getInput(source, "description") === undefined && existing
        ? existing.description
        : cleanOptionalText(getInput(source, "description")),
    guestName:
      getInput(source, "guestName", "guest_name") === undefined && existing
        ? existing.guestName
        : cleanOptionalText(getInput(source, "guestName", "guest_name")),
    createdFrom:
      getInput(source, "createdFrom", "created_from") === undefined && existing
        ? existing.createdFrom
        : cleanOptionalText(getInput(source, "createdFrom", "created_from")) || "manual",
    assignedToUserId:
      getInput(source, "assignedToUserId", "assigned_to_user_id") === undefined && existing
        ? existing.assignedToUserId
        : cleanOptionalText(getInput(source, "assignedToUserId", "assigned_to_user_id")),
    dueAt: readOptionalIso(getInput(source, "dueAt", "due_at"), existing?.dueAt),
    metadata:
      getInput(source, "metadata") === undefined && existing
        ? existing.metadata
        : sanitizeMetadata(getInput(source, "metadata")),
  };
};

const sqlitePropertyWhere = (context: AuthContext) =>
  context.canAccessAllProperties || context.securityRole === "SUPER_ADMIN_ROOMIX"
    ? {
        sql: "p.id = ? AND p.tenant_id = ? AND p.status = 'active' AND p.deleted_at IS NULL",
        params: (propertyId: string) => [propertyId, context.tenantId],
      }
    : {
        sql: `p.id = ? AND p.tenant_id = ? AND p.status = 'active' AND p.deleted_at IS NULL
          AND EXISTS (
            SELECT 1 FROM user_property_access a
            WHERE a.tenant_id = p.tenant_id
              AND a.property_id = p.id
              AND a.user_id = ?
              AND a.status = 'active'
              AND a.deleted_at IS NULL
          )`,
        params: (propertyId: string) => [propertyId, context.tenantId, context.actorUserId],
      };

const postgresPropertyWhere = (context: AuthContext) =>
  context.canAccessAllProperties || context.securityRole === "SUPER_ADMIN_ROOMIX"
    ? {
        sql: "p.id = $1 AND p.tenant_id = $2 AND p.status = 'active' AND p.deleted_at IS NULL",
        params: (propertyId: string) => [propertyId, context.tenantId],
      }
    : {
        sql: `p.id = $1 AND p.tenant_id = $2 AND p.status = 'active' AND p.deleted_at IS NULL
          AND EXISTS (
            SELECT 1 FROM user_property_access a
            WHERE a.tenant_id = p.tenant_id
              AND a.property_id = p.id
              AND a.user_id = $3
              AND a.status = 'active'
              AND a.deleted_at IS NULL
          )`,
        params: (propertyId: string) => [propertyId, context.tenantId, context.actorUserId],
      };

export const createSqliteHousekeepingStore = (db = openRoomixDatabase()): HousekeepingStore => {
  const getPropertyRow = (context: AuthContext, propertyId: string) => {
    if (!propertyId) throw new SecurityError(400, "PROPERTY_REQUIRED");
    const where = sqlitePropertyWhere(context);
    const row = db
      .prepare(
        `SELECT p.id, p.tenant_id, p.organization_id, p.workspace_id
         FROM properties p
         WHERE ${where.sql}
         LIMIT 1`,
      )
      .get(...where.params(propertyId)) as PropertyRow | undefined;
    if (!row) throw new SecurityError(403, "PROPERTY_FORBIDDEN");
    return row;
  };

  const getRoomRow = (context: AuthContext, propertyId: string, roomId: string) => {
    getPropertyRow(context, propertyId);
    const row = db
      .prepare(
        `SELECT id, property_id, tenant_id, organization_id, number, name
         FROM rooms
         WHERE id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL
         LIMIT 1`,
      )
      .get(roomId, propertyId, context.tenantId) as RoomRow | undefined;
    if (!row) throw new SecurityError(404, "ROOM_NOT_FOUND");
    return row;
  };

  const getReservationRow = (context: AuthContext, propertyId: string, reservationId: string | null) => {
    if (!reservationId) return null;
    getPropertyRow(context, propertyId);
    const row = db
      .prepare(
        `SELECT id, property_id, tenant_id, organization_id
         FROM reservations
         WHERE id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL
         LIMIT 1`,
      )
      .get(reservationId, propertyId, context.tenantId) as ReservationRow | undefined;
    if (!row) throw new SecurityError(404, "RESERVATION_NOT_FOUND");
    return row;
  };

  const getTaskRow = (context: AuthContext, propertyId: string, taskId: string) => {
    getPropertyRow(context, propertyId);
    const row = db
      .prepare(
        `SELECT *
         FROM housekeeping_tasks
         WHERE id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL
         LIMIT 1`,
      )
      .get(taskId, propertyId, context.tenantId) as HousekeepingTaskRow | undefined;
    if (!row) throw new SecurityError(404, "HOUSEKEEPING_TASK_NOT_FOUND");
    return row;
  };

  const findActiveDuplicate = (
    context: AuthContext,
    propertyId: string,
    roomId: string,
    reservationId: string | null,
    type: HousekeepingTaskType,
  ) =>
    db
      .prepare(
        `SELECT *
         FROM housekeeping_tasks
         WHERE property_id = ? AND tenant_id = ? AND room_id = ? AND reservation_id IS ?
           AND type = ? AND status IN ('pending', 'in_progress') AND deleted_at IS NULL
         ORDER BY created_at DESC
         LIMIT 1`,
      )
      .get(propertyId, context.tenantId, roomId, reservationId, type) as HousekeepingTaskRow | undefined;

  return {
    provider: "sqlite",
    async close() {
      db.close();
    },
    async listTasks(context, propertyId) {
      getPropertyRow(context, propertyId);
      return (
        db
          .prepare(
            `SELECT *
             FROM housekeeping_tasks
             WHERE property_id = ? AND tenant_id = ? AND deleted_at IS NULL
             ORDER BY
               CASE status WHEN 'pending' THEN 0 WHEN 'in_progress' THEN 1 WHEN 'completed' THEN 2 ELSE 3 END,
               created_at DESC`,
          )
          .all(propertyId, context.tenantId) as HousekeepingTaskRow[]
      ).map(taskFromRow);
    },
    async createTask(context, propertyId, input) {
      const property = getPropertyRow(context, propertyId);
      const data = normalizeTaskInput(input);
      getRoomRow(context, propertyId, data.roomId);
      getReservationRow(context, propertyId, data.reservationId);
      const duplicate = findActiveDuplicate(context, propertyId, data.roomId, data.reservationId, data.type);
      if (duplicate) return { task: taskFromRow(duplicate), reused: true };

      const id = `hk-${crypto.randomUUID()}`;
      const timestamp = nowIso();
      try {
        db.prepare(
          `INSERT INTO housekeeping_tasks (
            id, tenant_id, organization_id, property_id, room_id, reservation_id,
            type, status, priority, title, description, guest_name, created_from,
            assigned_to_user_id, due_at, metadata, created_at, updated_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          property.tenant_id,
          property.organization_id,
          propertyId,
          data.roomId,
          data.reservationId,
          data.type,
          data.status,
          data.priority,
          data.title,
          data.description,
          data.guestName,
          data.createdFrom,
          data.assignedToUserId,
          data.dueAt,
          JSON.stringify(data.metadata),
          timestamp,
          timestamp,
        );
      } catch (error) {
        const existing = findActiveDuplicate(context, propertyId, data.roomId, data.reservationId, data.type);
        if (existing) return { task: taskFromRow(existing), reused: true };
        throw error;
      }
      return { task: taskFromRow(getTaskRow(context, propertyId, id)), reused: false };
    },
    async updateTask(context, propertyId, taskId, input) {
      const existing = taskFromRow(getTaskRow(context, propertyId, taskId));
      const data = normalizeTaskInput(input, existing);
      getRoomRow(context, propertyId, data.roomId);
      getReservationRow(context, propertyId, data.reservationId);
      db.prepare(
        `UPDATE housekeeping_tasks
         SET room_id = ?, reservation_id = ?, type = ?, status = ?, priority = ?,
             title = ?, description = ?, guest_name = ?, created_from = ?,
             assigned_to_user_id = ?, due_at = ?, metadata = ?, updated_at = ?
         WHERE id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL`,
      ).run(
        data.roomId,
        data.reservationId,
        data.type,
        data.status,
        data.priority,
        data.title,
        data.description,
        data.guestName,
        data.createdFrom,
        data.assignedToUserId,
        data.dueAt,
        JSON.stringify(data.metadata),
        nowIso(),
        taskId,
        propertyId,
        context.tenantId,
      );
      return taskFromRow(getTaskRow(context, propertyId, taskId));
    },
    async completeTask(context, propertyId, taskId, completedByUserId) {
      getTaskRow(context, propertyId, taskId);
      const timestamp = nowIso();
      db.prepare(
        `UPDATE housekeeping_tasks
         SET status = 'completed', completed_at = ?, completed_by_user_id = ?, updated_at = ?
         WHERE id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL`,
      ).run(timestamp, completedByUserId, timestamp, taskId, propertyId, context.tenantId);
      return taskFromRow(getTaskRow(context, propertyId, taskId));
    },
  };
};

export const createPostgresHousekeepingStore = (pool = openPostgresPool()): HousekeepingStore => {
  const getPropertyRow = async (context: AuthContext, propertyId: string) => {
    if (!propertyId) throw new SecurityError(400, "PROPERTY_REQUIRED");
    const where = postgresPropertyWhere(context);
    const result = await pool.query<PropertyRow>(
      `SELECT p.id, p.tenant_id, p.organization_id, p.workspace_id
       FROM properties p
       WHERE ${where.sql}
       LIMIT 1`,
      where.params(propertyId),
    );
    const row = result.rows[0];
    if (!row) throw new SecurityError(403, "PROPERTY_FORBIDDEN");
    return row;
  };

  const getRoomRow = async (context: AuthContext, propertyId: string, roomId: string) => {
    await getPropertyRow(context, propertyId);
    const result = await pool.query<RoomRow>(
      `SELECT id, property_id, tenant_id, organization_id, number, name
       FROM rooms
       WHERE id = $1 AND property_id = $2 AND tenant_id = $3 AND deleted_at IS NULL
       LIMIT 1`,
      [roomId, propertyId, context.tenantId],
    );
    const row = result.rows[0];
    if (!row) throw new SecurityError(404, "ROOM_NOT_FOUND");
    return row;
  };

  const getReservationRow = async (context: AuthContext, propertyId: string, reservationId: string | null) => {
    if (!reservationId) return null;
    await getPropertyRow(context, propertyId);
    const result = await pool.query<ReservationRow>(
      `SELECT id, property_id, tenant_id, organization_id
       FROM reservations
       WHERE id = $1 AND property_id = $2 AND tenant_id = $3 AND deleted_at IS NULL
       LIMIT 1`,
      [reservationId, propertyId, context.tenantId],
    );
    const row = result.rows[0];
    if (!row) throw new SecurityError(404, "RESERVATION_NOT_FOUND");
    return row;
  };

  const getTaskRow = async (context: AuthContext, propertyId: string, taskId: string) => {
    await getPropertyRow(context, propertyId);
    const result = await pool.query<HousekeepingTaskRow>(
      `SELECT *
       FROM housekeeping_tasks
       WHERE id = $1 AND property_id = $2 AND tenant_id = $3 AND deleted_at IS NULL
       LIMIT 1`,
      [taskId, propertyId, context.tenantId],
    );
    const row = result.rows[0];
    if (!row) throw new SecurityError(404, "HOUSEKEEPING_TASK_NOT_FOUND");
    return row;
  };

  const findActiveDuplicate = async (
    context: AuthContext,
    propertyId: string,
    roomId: string,
    reservationId: string | null,
    type: HousekeepingTaskType,
  ) => {
    const result = await pool.query<HousekeepingTaskRow>(
      `SELECT *
       FROM housekeeping_tasks
       WHERE property_id = $1 AND tenant_id = $2 AND room_id = $3
         AND reservation_id IS NOT DISTINCT FROM $4
         AND type = $5 AND status IN ('pending', 'in_progress') AND deleted_at IS NULL
       ORDER BY created_at DESC
       LIMIT 1`,
      [propertyId, context.tenantId, roomId, reservationId, type],
    );
    return result.rows[0];
  };

  return {
    provider: "postgres",
    async close() {
      await closePostgresPool(pool);
    },
    async listTasks(context, propertyId) {
      await getPropertyRow(context, propertyId);
      const result = await pool.query<HousekeepingTaskRow>(
        `SELECT *
         FROM housekeeping_tasks
         WHERE property_id = $1 AND tenant_id = $2 AND deleted_at IS NULL
         ORDER BY
           CASE status WHEN 'pending' THEN 0 WHEN 'in_progress' THEN 1 WHEN 'completed' THEN 2 ELSE 3 END,
           created_at DESC`,
        [propertyId, context.tenantId],
      );
      return result.rows.map(taskFromRow);
    },
    async createTask(context, propertyId, input) {
      const property = await getPropertyRow(context, propertyId);
      const data = normalizeTaskInput(input);
      await getRoomRow(context, propertyId, data.roomId);
      await getReservationRow(context, propertyId, data.reservationId);
      const duplicate = await findActiveDuplicate(context, propertyId, data.roomId, data.reservationId, data.type);
      if (duplicate) return { task: taskFromRow(duplicate), reused: true };

      const id = `hk-${crypto.randomUUID()}`;
      try {
        await pool.query(
          `INSERT INTO housekeeping_tasks (
            id, tenant_id, organization_id, property_id, room_id, reservation_id,
            type, status, priority, title, description, guest_name, created_from,
            assigned_to_user_id, due_at, metadata
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::timestamptz, $16::jsonb)`,
          [
            id,
            property.tenant_id,
            property.organization_id,
            propertyId,
            data.roomId,
            data.reservationId,
            data.type,
            data.status,
            data.priority,
            data.title,
            data.description,
            data.guestName,
            data.createdFrom,
            data.assignedToUserId,
            data.dueAt,
            JSON.stringify(data.metadata),
          ],
        );
      } catch (error) {
        const existing = await findActiveDuplicate(context, propertyId, data.roomId, data.reservationId, data.type);
        if (existing) return { task: taskFromRow(existing), reused: true };
        throw error;
      }
      return { task: taskFromRow(await getTaskRow(context, propertyId, id)), reused: false };
    },
    async updateTask(context, propertyId, taskId, input) {
      const existing = taskFromRow(await getTaskRow(context, propertyId, taskId));
      const data = normalizeTaskInput(input, existing);
      await getRoomRow(context, propertyId, data.roomId);
      await getReservationRow(context, propertyId, data.reservationId);
      await pool.query(
        `UPDATE housekeeping_tasks
         SET room_id = $1, reservation_id = $2, type = $3, status = $4, priority = $5,
             title = $6, description = $7, guest_name = $8, created_from = $9,
             assigned_to_user_id = $10, due_at = $11::timestamptz, metadata = $12::jsonb,
             updated_at = now()
         WHERE id = $13 AND property_id = $14 AND tenant_id = $15 AND deleted_at IS NULL`,
        [
          data.roomId,
          data.reservationId,
          data.type,
          data.status,
          data.priority,
          data.title,
          data.description,
          data.guestName,
          data.createdFrom,
          data.assignedToUserId,
          data.dueAt,
          JSON.stringify(data.metadata),
          taskId,
          propertyId,
          context.tenantId,
        ],
      );
      return taskFromRow(await getTaskRow(context, propertyId, taskId));
    },
    async completeTask(context, propertyId, taskId, completedByUserId) {
      await getTaskRow(context, propertyId, taskId);
      await pool.query(
        `UPDATE housekeeping_tasks
         SET status = 'completed', completed_at = now(), completed_by_user_id = $1, updated_at = now()
         WHERE id = $2 AND property_id = $3 AND tenant_id = $4 AND deleted_at IS NULL`,
        [completedByUserId, taskId, propertyId, context.tenantId],
      );
      return taskFromRow(await getTaskRow(context, propertyId, taskId));
    },
  };
};

export const createConfiguredHousekeepingStore = () =>
  getDatabaseProvider() === "postgres" ? createPostgresHousekeepingStore() : createSqliteHousekeepingStore();
