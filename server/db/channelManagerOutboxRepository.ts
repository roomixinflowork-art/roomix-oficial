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
import type { RoomixOperationalEventPayload } from "../channelManagerClient.ts";

export type ChannelManagerOutboxEventType =
  | "reservation.created"
  | "reservation.cancelled"
  | "availability.blocked"
  | "availability.released";

export type ChannelManagerOutboxStatus =
  | "pending"
  | "delivering"
  | "delivered"
  | "failed"
  | "retrying"
  | "ignored";

export type ChannelManagerOutboxRecord = {
  id: string;
  eventId: string;
  idempotencyKey: string;
  eventType: ChannelManagerOutboxEventType;
  tenantId: string;
  organizationId: string;
  propertyId: string;
  workspaceId: string;
  externalPropertyId: string;
  roomId: string | null;
  roomTypeId: string | null;
  reservationId: string | null;
  source: string;
  checkIn: string;
  checkOut: string;
  status: ChannelManagerOutboxStatus;
  attempts: number;
  lockedAt: string | null;
  lockedBy: string | null;
  lastDeliveryStartedAt: string | null;
  lastAttemptAt: string | null;
  nextRetryAt: string | null;
  deliveredAt: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  deadLetteredAt: string | null;
  deadLetterReason: string | null;
  requiresManualReview: boolean;
  lastFailureSummary: string | null;
  reviewedAt: string | null;
  reviewedByUserId: string | null;
  payload: RoomixOperationalEventPayload;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};

export type CreateChannelManagerOutboxEventInput = {
  tenantId: string;
  propertyId: string;
  workspaceId?: string;
  externalPropertyId?: string;
  eventId: string;
  idempotencyKey: string;
  eventType: ChannelManagerOutboxEventType;
  roomId?: string | null;
  roomTypeId?: string | null;
  reservationId?: string | null;
  source?: string | null;
  checkIn: string;
  checkOut: string;
  payload: RoomixOperationalEventPayload;
  metadata?: Record<string, unknown>;
};

export type ChannelManagerOutboxStats = {
  total: number;
  pending: number;
  delivering: number;
  retrying: number;
  delivered: number;
  sent: number;
  failed: number;
  ignored: number;
};

export type ChannelManagerOutboxStore = {
  provider: DatabaseProvider;
  close(): Promise<void>;
  createOrGetEvent(input: CreateChannelManagerOutboxEventInput): Promise<{ event: ChannelManagerOutboxRecord; reused: boolean }>;
  getByEventId(eventId: string): Promise<ChannelManagerOutboxRecord | null>;
  listDueEvents(limit?: number, now?: Date, lockTimeoutMs?: number): Promise<ChannelManagerOutboxRecord[]>;
  listByProperty(context: AuthContext, propertyId: string, limit?: number): Promise<ChannelManagerOutboxRecord[]>;
  markDelivering(
    eventId: string,
    attemptedAt?: Date,
    workerId?: string,
    staleBefore?: Date,
  ): Promise<ChannelManagerOutboxRecord | null>;
  markDelivered(eventId: string, metadata?: Record<string, unknown>): Promise<ChannelManagerOutboxRecord | null>;
  markIgnored(eventId: string, code: string, message?: string): Promise<ChannelManagerOutboxRecord | null>;
  markFailed(
    eventId: string,
    error: { code: string; message: string; retryAt?: Date | null; retrying?: boolean },
  ): Promise<ChannelManagerOutboxRecord | null>;
  scheduleRetry(eventId: string, retryAt: Date, error?: { code?: string; message?: string }): Promise<ChannelManagerOutboxRecord | null>;
  retryManually(
    eventId: string,
    requestedByUserId: string,
    retryAt: Date,
    error?: { code?: string; message?: string },
  ): Promise<ChannelManagerOutboxRecord | null>;
  getStats(): Promise<ChannelManagerOutboxStats>;
};

type PropertyRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
  workspace_id: string;
};

type ChannelManagerOutboxRow = {
  id: string;
  event_id: string;
  idempotency_key: string;
  event_type: ChannelManagerOutboxEventType;
  tenant_id: string;
  organization_id: string;
  property_id: string;
  workspace_id: string;
  external_property_id: string;
  room_id: string | null;
  room_type_id: string | null;
  reservation_id: string | null;
  source: string;
  check_in: string;
  check_out: string;
  status: ChannelManagerOutboxStatus;
  attempts: number;
  locked_at: string | Date | null;
  locked_by: string | null;
  last_delivery_started_at: string | Date | null;
  last_attempt_at: string | Date | null;
  next_retry_at: string | Date | null;
  delivered_at: string | Date | null;
  last_error_code: string | null;
  last_error_message: string | null;
  dead_lettered_at: string | Date | null;
  dead_letter_reason: string | null;
  requires_manual_review: boolean | number | null;
  last_failure_summary: string | null;
  reviewed_at: string | Date | null;
  reviewed_by_user_id: string | null;
  payload_json: string | RoomixOperationalEventPayload | null;
  metadata_json: string | Record<string, unknown> | null;
  created_at: string | Date;
  updated_at: string | Date;
};

type CountRow = {
  status: ChannelManagerOutboxStatus;
  count: number | string;
};

const nowIso = () => new Date().toISOString();

const isoOrNull = (value: string | Date | null | undefined) => {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString();
};

const cleanText = (value: unknown) => {
  if (value === undefined || value === null) return "";
  return String(value).trim();
};

const requiredText = (value: unknown, code: string) => {
  const text = cleanText(value);
  if (!text) throw new SecurityError(400, code);
  return text;
};

const isSensitiveKey = (key: string) =>
  /tenant|organization|password|token|secret|credential|authorization|cookie|pan|cvv|card|document/i.test(key);

export const sanitizeChannelManagerOutboxJson = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const safe: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (isSensitiveKey(key)) continue;
    if (entry === undefined || typeof entry === "function") continue;
    if (Array.isArray(entry)) {
      safe[key] = entry.slice(0, 50).map((item) =>
        item && typeof item === "object" && !Array.isArray(item)
          ? sanitizeChannelManagerOutboxJson(item)
          : item,
      );
    } else if (entry && typeof entry === "object") {
      safe[key] = sanitizeChannelManagerOutboxJson(entry);
    } else {
      safe[key] = entry;
    }
  }
  const serialized = JSON.stringify(safe);
  if (serialized.length > 32768) throw new SecurityError(400, "CHANNEL_MANAGER_OUTBOX_PAYLOAD_TOO_LARGE");
  return safe;
};

const parsePayload = (value: ChannelManagerOutboxRow["payload_json"]): RoomixOperationalEventPayload => {
  if (!value) return {} as RoomixOperationalEventPayload;
  if (typeof value === "object") return value as RoomixOperationalEventPayload;
  try {
    return JSON.parse(value) as RoomixOperationalEventPayload;
  } catch {
    return {} as RoomixOperationalEventPayload;
  }
};

const parseMetadata = (value: ChannelManagerOutboxRow["metadata_json"]) => {
  if (!value) return {};
  if (typeof value === "object") return value as Record<string, unknown>;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

const recordFromRow = (row: ChannelManagerOutboxRow): ChannelManagerOutboxRecord => ({
  id: row.id,
  eventId: row.event_id,
  idempotencyKey: row.idempotency_key,
  eventType: row.event_type,
  tenantId: row.tenant_id,
  organizationId: row.organization_id,
  propertyId: row.property_id,
  workspaceId: row.workspace_id,
  externalPropertyId: row.external_property_id,
  roomId: row.room_id,
  roomTypeId: row.room_type_id,
  reservationId: row.reservation_id,
  source: row.source,
  checkIn: row.check_in,
  checkOut: row.check_out,
  status: row.status,
  attempts: Number(row.attempts || 0),
  lockedAt: isoOrNull(row.locked_at),
  lockedBy: row.locked_by,
  lastDeliveryStartedAt: isoOrNull(row.last_delivery_started_at),
  lastAttemptAt: isoOrNull(row.last_attempt_at),
  nextRetryAt: isoOrNull(row.next_retry_at),
  deliveredAt: isoOrNull(row.delivered_at),
  lastErrorCode: row.last_error_code,
  lastErrorMessage: row.last_error_message,
  deadLetteredAt: isoOrNull(row.dead_lettered_at),
  deadLetterReason: row.dead_letter_reason,
  requiresManualReview: Boolean(row.requires_manual_review),
  lastFailureSummary: row.last_failure_summary,
  reviewedAt: isoOrNull(row.reviewed_at),
  reviewedByUserId: row.reviewed_by_user_id,
  payload: parsePayload(row.payload_json),
  metadata: parseMetadata(row.metadata_json),
  createdAt: isoOrNull(row.created_at) || nowIso(),
  updatedAt: isoOrNull(row.updated_at) || nowIso(),
});

const emptyStats = (): ChannelManagerOutboxStats => ({
  total: 0,
  pending: 0,
  delivering: 0,
  retrying: 0,
  delivered: 0,
  sent: 0,
  failed: 0,
  ignored: 0,
});

const summarizeFailure = (code: string, message: string) =>
  [code, message].filter(Boolean).join(": ").slice(0, 1000);

const mergeStats = (rows: CountRow[]): ChannelManagerOutboxStats => {
  const stats = emptyStats();
  for (const row of rows) {
    const count = Number(row.count || 0);
    stats.total += count;
    if (row.status in stats) {
      (stats as unknown as Record<string, number>)[row.status] = count;
    }
  }
  stats.sent = stats.delivered;
  return stats;
};

const sqlitePropertyWhere = (context: AuthContext) =>
  context.canAccessAllProperties || context.securityRole === "SUPER_ADMIN_ROOMIX"
    ? {
        sql: "p.id = ? AND p.tenant_id = ? AND p.status = 'active' AND p.deleted_at IS NULL",
        params: (propertyId: string) => [propertyId, context.tenantId],
      }
    : {
        sql:
          "p.id = ? AND p.tenant_id = ? AND p.organization_id = ? AND p.status = 'active' AND p.deleted_at IS NULL",
        params: (propertyId: string) => [propertyId, context.tenantId, context.organizationId],
      };

const postgresPropertyWhere = (context: AuthContext) =>
  context.canAccessAllProperties || context.securityRole === "SUPER_ADMIN_ROOMIX"
    ? {
        sql: "p.id = $1 AND p.tenant_id = $2 AND p.status = 'active' AND p.deleted_at IS NULL",
        params: (propertyId: string) => [propertyId, context.tenantId],
      }
    : {
        sql:
          "p.id = $1 AND p.tenant_id = $2 AND p.organization_id = $3 AND p.status = 'active' AND p.deleted_at IS NULL",
        params: (propertyId: string) => [propertyId, context.tenantId, context.organizationId],
      };

const normalizeCreateInput = (input: CreateChannelManagerOutboxEventInput, property: PropertyRow) => {
  const eventId = requiredText(input.eventId, "CHANNEL_MANAGER_OUTBOX_EVENT_ID_REQUIRED");
  const idempotencyKey = requiredText(input.idempotencyKey, "CHANNEL_MANAGER_OUTBOX_IDEMPOTENCY_REQUIRED");
  const checkIn = requiredText(input.checkIn, "CHANNEL_MANAGER_OUTBOX_CHECK_IN_REQUIRED");
  const checkOut = requiredText(input.checkOut, "CHANNEL_MANAGER_OUTBOX_CHECK_OUT_REQUIRED");
  const source = cleanText(input.source) || "roomix_direct";
  const payload = sanitizeChannelManagerOutboxJson({
    ...input.payload,
    eventId,
    eventType: input.eventType,
    idempotencyKey,
    propertyId: property.id,
    workspaceId: property.workspace_id,
    externalPropertyId: cleanText(input.externalPropertyId) || `ROOMIX-${property.id.toUpperCase()}`,
    checkIn,
    checkOut,
    source,
  }) as unknown as RoomixOperationalEventPayload;
  const metadata = sanitizeChannelManagerOutboxJson(input.metadata || {});
  return {
    id: `cm_outbox_${crypto.randomUUID()}`,
    eventId,
    idempotencyKey,
    eventType: input.eventType,
    tenantId: property.tenant_id,
    organizationId: property.organization_id,
    propertyId: property.id,
    workspaceId: property.workspace_id,
    externalPropertyId: cleanText(input.externalPropertyId) || `ROOMIX-${property.id.toUpperCase()}`,
    roomId: cleanText(input.roomId) || null,
    roomTypeId: cleanText(input.roomTypeId) || null,
    reservationId: cleanText(input.reservationId) || null,
    source,
    checkIn,
    checkOut,
    payload,
    metadata,
  };
};

export const createSqliteChannelManagerOutboxStore = (db: RoomixDatabase = openRoomixDatabase()): ChannelManagerOutboxStore => {
  const getPropertyByTenant = (tenantId: string, propertyId: string) => {
    const row = db
      .prepare(
        `SELECT p.id, p.tenant_id, p.organization_id, p.workspace_id
         FROM properties p
         WHERE p.id = ? AND p.tenant_id = ? AND p.status = 'active' AND p.deleted_at IS NULL`,
      )
      .get(propertyId, tenantId) as PropertyRow | undefined;
    if (!row) throw new SecurityError(403, "PROPERTY_FORBIDDEN");
    return row;
  };

  const getPropertyRow = (context: AuthContext, propertyId: string) => {
    if (!propertyId) throw new SecurityError(400, "PROPERTY_REQUIRED");
    const where = sqlitePropertyWhere(context);
    const row = db
      .prepare(
        `SELECT p.id, p.tenant_id, p.organization_id, p.workspace_id
         FROM properties p
         WHERE ${where.sql}`,
      )
      .get(...where.params(propertyId)) as PropertyRow | undefined;
    if (!row) throw new SecurityError(403, "PROPERTY_FORBIDDEN");
    return row;
  };

  const getByEventId = (eventId: string) =>
    db
      .prepare(`SELECT * FROM channel_manager_outbox_events WHERE event_id = ?`)
      .get(eventId) as ChannelManagerOutboxRow | undefined;

  return {
    provider: "sqlite",
    async close() {
      db.close();
    },
    async createOrGetEvent(input) {
      const property = getPropertyByTenant(input.tenantId, input.propertyId);
      const data = normalizeCreateInput(input, property);
      const timestamp = nowIso();
      const before = db
        .prepare(`SELECT * FROM channel_manager_outbox_events WHERE idempotency_key = ? OR event_id = ?`)
        .get(data.idempotencyKey, data.eventId) as ChannelManagerOutboxRow | undefined;
      if (!before) {
        db.prepare(
          `INSERT INTO channel_manager_outbox_events (
            id, event_id, idempotency_key, event_type, tenant_id, organization_id, property_id,
            workspace_id, external_property_id, room_id, room_type_id, reservation_id, source,
            check_in, check_out, status, attempts, payload_json, metadata_json, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?, ?)`,
        ).run(
          data.id,
          data.eventId,
          data.idempotencyKey,
          data.eventType,
          data.tenantId,
          data.organizationId,
          data.propertyId,
          data.workspaceId,
          data.externalPropertyId,
          data.roomId,
          data.roomTypeId,
          data.reservationId,
          data.source,
          data.checkIn,
          data.checkOut,
          JSON.stringify(data.payload),
          JSON.stringify(data.metadata),
          timestamp,
          timestamp,
        );
      }
      const row = db
        .prepare(`SELECT * FROM channel_manager_outbox_events WHERE idempotency_key = ? OR event_id = ?`)
        .get(data.idempotencyKey, data.eventId) as ChannelManagerOutboxRow | undefined;
      if (!row) throw new SecurityError(500, "CHANNEL_MANAGER_OUTBOX_CREATE_FAILED");
      return { event: recordFromRow(row), reused: Boolean(before) };
    },
    async getByEventId(eventId) {
      const row = getByEventId(eventId);
      return row ? recordFromRow(row) : null;
    },
    async listDueEvents(limit = 25, now = new Date(), lockTimeoutMs = 5 * 60 * 1000) {
      const staleBefore = new Date(now.getTime() - lockTimeoutMs).toISOString();
      return (
        db
          .prepare(
            `SELECT *
             FROM channel_manager_outbox_events
             WHERE (
                status IN ('pending', 'retrying')
                AND (next_retry_at IS NULL OR next_retry_at <= ?)
              )
              OR (
                status = 'delivering'
                AND locked_at IS NOT NULL
                AND locked_at <= ?
              )
             ORDER BY created_at ASC
             LIMIT ?`,
          )
          .all(now.toISOString(), staleBefore, limit) as ChannelManagerOutboxRow[]
      ).map(recordFromRow);
    },
    async listByProperty(context, propertyId, limit = 100) {
      getPropertyRow(context, propertyId);
      return (
        db
          .prepare(
            `SELECT *
             FROM channel_manager_outbox_events
             WHERE property_id = ? AND tenant_id = ?
             ORDER BY created_at DESC
             LIMIT ?`,
          )
          .all(propertyId, context.tenantId, limit) as ChannelManagerOutboxRow[]
      ).map(recordFromRow);
    },
    async markDelivering(eventId, attemptedAt = new Date(), workerId = "roomix-outbox-worker", staleBefore = new Date(Date.now() - 5 * 60 * 1000)) {
      const timestamp = attemptedAt.toISOString();
      const staleBeforeIso = staleBefore.toISOString();
      db.prepare(
        `UPDATE channel_manager_outbox_events
         SET status = 'delivering',
             attempts = attempts + 1,
             locked_at = ?,
             locked_by = ?,
             last_delivery_started_at = ?,
             last_attempt_at = ?,
             updated_at = ?
         WHERE event_id = ?
           AND status NOT IN ('delivered', 'ignored')
           AND (
             status IN ('pending', 'retrying')
             OR (status = 'delivering' AND locked_at IS NOT NULL AND locked_at <= ?)
           )`,
      ).run(timestamp, workerId, timestamp, timestamp, timestamp, eventId, staleBeforeIso);
      const row = getByEventId(eventId);
      if (!row || row.status !== "delivering" || row.locked_by !== workerId) return null;
      return recordFromRow(row);
    },
    async markDelivered(eventId, metadata = {}) {
      const timestamp = nowIso();
      db.prepare(
        `UPDATE channel_manager_outbox_events
         SET status = 'delivered', delivered_at = ?, locked_at = NULL, locked_by = NULL,
             next_retry_at = NULL, last_error_code = NULL,
             last_error_message = NULL, dead_lettered_at = NULL, dead_letter_reason = NULL,
             requires_manual_review = 0, last_failure_summary = NULL,
             metadata_json = ?, updated_at = ?
         WHERE event_id = ?`,
      ).run(timestamp, JSON.stringify(sanitizeChannelManagerOutboxJson(metadata)), timestamp, eventId);
      const row = getByEventId(eventId);
      return row ? recordFromRow(row) : null;
    },
    async markIgnored(eventId, code, message = code) {
      const timestamp = nowIso();
      db.prepare(
        `UPDATE channel_manager_outbox_events
         SET status = 'ignored', locked_at = NULL, locked_by = NULL, next_retry_at = NULL,
             last_error_code = ?, last_error_message = ?, dead_lettered_at = NULL,
             dead_letter_reason = NULL, requires_manual_review = 0,
             last_failure_summary = NULL, updated_at = ?
         WHERE event_id = ?`,
      ).run(code, message.slice(0, 1000), timestamp, eventId);
      const row = getByEventId(eventId);
      return row ? recordFromRow(row) : null;
    },
    async markFailed(eventId, error) {
      const timestamp = nowIso();
      const status: ChannelManagerOutboxStatus = error.retrying ? "retrying" : "failed";
      db.prepare(
        `UPDATE channel_manager_outbox_events
         SET status = ?, locked_at = NULL, locked_by = NULL, next_retry_at = ?,
             last_error_code = ?, last_error_message = ?,
             dead_lettered_at = ?, dead_letter_reason = ?, requires_manual_review = ?,
             last_failure_summary = ?, updated_at = ?
         WHERE event_id = ?`,
      ).run(
        status,
        error.retryAt ? error.retryAt.toISOString() : null,
        error.code,
        error.message.slice(0, 1000),
        error.retrying ? null : timestamp,
        error.retrying ? null : error.code,
        error.retrying ? 0 : 1,
        error.retrying ? null : summarizeFailure(error.code, error.message),
        timestamp,
        eventId,
      );
      const row = getByEventId(eventId);
      return row ? recordFromRow(row) : null;
    },
    async scheduleRetry(eventId, retryAt, error = {}) {
      const timestamp = nowIso();
      db.prepare(
        `UPDATE channel_manager_outbox_events
         SET status = 'retrying', locked_at = NULL, locked_by = NULL, next_retry_at = ?,
             last_error_code = ?, last_error_message = ?, updated_at = ?
         WHERE event_id = ?`,
      ).run(retryAt.toISOString(), error.code || "CHANNEL_MANAGER_RETRY_SCHEDULED", (error.message || "").slice(0, 1000), timestamp, eventId);
      const row = getByEventId(eventId);
      return row ? recordFromRow(row) : null;
    },
    async retryManually(eventId, requestedByUserId, retryAt, error = {}) {
      const timestamp = nowIso();
      db.prepare(
        `UPDATE channel_manager_outbox_events
         SET status = 'retrying', locked_at = NULL, locked_by = NULL, next_retry_at = ?,
             last_error_code = ?, last_error_message = ?,
             dead_lettered_at = NULL, dead_letter_reason = NULL,
             requires_manual_review = 0, reviewed_at = ?, reviewed_by_user_id = ?,
             updated_at = ?
         WHERE event_id = ?`,
      ).run(
        retryAt.toISOString(),
        error.code || "CHANNEL_MANAGER_OUTBOX_MANUAL_RETRY",
        (error.message || "").slice(0, 1000),
        timestamp,
        requestedByUserId,
        timestamp,
        eventId,
      );
      const row = getByEventId(eventId);
      return row ? recordFromRow(row) : null;
    },
    async getStats() {
      const rows = db
        .prepare(`SELECT status, COUNT(*) AS count FROM channel_manager_outbox_events GROUP BY status`)
        .all() as CountRow[];
      return mergeStats(rows);
    },
  };
};

export const createPostgresChannelManagerOutboxStore = (
  pool: RoomixPostgresPool = openPostgresPool(),
): ChannelManagerOutboxStore => {
  const getPropertyByTenant = async (tenantId: string, propertyId: string) => {
    const result = await pool.query<PropertyRow>(
      `SELECT p.id, p.tenant_id, p.organization_id, p.workspace_id
       FROM properties p
       WHERE p.id = $1 AND p.tenant_id = $2 AND p.status = 'active' AND p.deleted_at IS NULL`,
      [propertyId, tenantId],
    );
    const row = result.rows[0];
    if (!row) throw new SecurityError(403, "PROPERTY_FORBIDDEN");
    return row;
  };

  const getPropertyRow = async (context: AuthContext, propertyId: string) => {
    if (!propertyId) throw new SecurityError(400, "PROPERTY_REQUIRED");
    const where = postgresPropertyWhere(context);
    const result = await pool.query<PropertyRow>(
      `SELECT p.id, p.tenant_id, p.organization_id, p.workspace_id
       FROM properties p
       WHERE ${where.sql}`,
      where.params(propertyId),
    );
    const row = result.rows[0];
    if (!row) throw new SecurityError(403, "PROPERTY_FORBIDDEN");
    return row;
  };

  const getByEventId = async (eventId: string) => {
    const result = await pool.query<ChannelManagerOutboxRow>(
      `SELECT * FROM channel_manager_outbox_events WHERE event_id = $1`,
      [eventId],
    );
    return result.rows[0] || null;
  };

  return {
    provider: "postgres",
    async close() {
      await closePostgresPool(pool);
    },
    async createOrGetEvent(input) {
      const property = await getPropertyByTenant(input.tenantId, input.propertyId);
      const data = normalizeCreateInput(input, property);
      const before = await pool.query<ChannelManagerOutboxRow>(
        `SELECT * FROM channel_manager_outbox_events WHERE idempotency_key = $1 OR event_id = $2`,
        [data.idempotencyKey, data.eventId],
      );
      if (!before.rows[0]) {
        await pool.query(
          `INSERT INTO channel_manager_outbox_events (
            id, event_id, idempotency_key, event_type, tenant_id, organization_id, property_id,
            workspace_id, external_property_id, room_id, room_type_id, reservation_id, source,
            check_in, check_out, status, attempts, payload_json, metadata_json
          ) VALUES (
            $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,
            'pending', 0, $16::jsonb, $17::jsonb
          )
          ON CONFLICT (idempotency_key) DO NOTHING`,
          [
            data.id,
            data.eventId,
            data.idempotencyKey,
            data.eventType,
            data.tenantId,
            data.organizationId,
            data.propertyId,
            data.workspaceId,
            data.externalPropertyId,
            data.roomId,
            data.roomTypeId,
            data.reservationId,
            data.source,
            data.checkIn,
            data.checkOut,
            JSON.stringify(data.payload),
            JSON.stringify(data.metadata),
          ],
        );
      }
      const result = await pool.query<ChannelManagerOutboxRow>(
        `SELECT * FROM channel_manager_outbox_events WHERE idempotency_key = $1 OR event_id = $2`,
        [data.idempotencyKey, data.eventId],
      );
      const row = result.rows[0];
      if (!row) throw new SecurityError(500, "CHANNEL_MANAGER_OUTBOX_CREATE_FAILED");
      return { event: recordFromRow(row), reused: Boolean(before.rows[0]) };
    },
    async getByEventId(eventId) {
      const row = await getByEventId(eventId);
      return row ? recordFromRow(row) : null;
    },
    async listDueEvents(limit = 25, now = new Date(), lockTimeoutMs = 5 * 60 * 1000) {
      const staleBefore = new Date(now.getTime() - lockTimeoutMs).toISOString();
      const result = await pool.query<ChannelManagerOutboxRow>(
        `SELECT *
         FROM channel_manager_outbox_events
         WHERE (
            status IN ('pending', 'retrying')
            AND (next_retry_at IS NULL OR next_retry_at <= $1)
          )
          OR (
            status = 'delivering'
            AND locked_at IS NOT NULL
            AND locked_at <= $2
          )
         ORDER BY created_at ASC
         LIMIT $3`,
        [now.toISOString(), staleBefore, limit],
      );
      return result.rows.map(recordFromRow);
    },
    async listByProperty(context, propertyId, limit = 100) {
      await getPropertyRow(context, propertyId);
      const result = await pool.query<ChannelManagerOutboxRow>(
        `SELECT *
         FROM channel_manager_outbox_events
         WHERE property_id = $1 AND tenant_id = $2
         ORDER BY created_at DESC
         LIMIT $3`,
        [propertyId, context.tenantId, limit],
      );
      return result.rows.map(recordFromRow);
    },
    async markDelivering(eventId, attemptedAt = new Date(), workerId = "roomix-outbox-worker", staleBefore = new Date(Date.now() - 5 * 60 * 1000)) {
      const result = await pool.query<ChannelManagerOutboxRow>(
        `UPDATE channel_manager_outbox_events
         SET status = 'delivering',
             attempts = attempts + 1,
             locked_at = $1,
             locked_by = $2,
             last_delivery_started_at = $1,
             last_attempt_at = $1,
             updated_at = now()
         WHERE event_id = $3
           AND status NOT IN ('delivered', 'ignored')
           AND (
             status IN ('pending', 'retrying')
             OR (status = 'delivering' AND locked_at IS NOT NULL AND locked_at <= $4)
           )
         RETURNING *`,
        [attemptedAt.toISOString(), workerId, eventId, staleBefore.toISOString()],
      );
      return result.rows[0] ? recordFromRow(result.rows[0]) : null;
    },
    async markDelivered(eventId, metadata = {}) {
      const result = await pool.query<ChannelManagerOutboxRow>(
        `UPDATE channel_manager_outbox_events
         SET status = 'delivered', delivered_at = now(), locked_at = NULL, locked_by = NULL,
             next_retry_at = NULL, last_error_code = NULL,
             last_error_message = NULL, dead_lettered_at = NULL, dead_letter_reason = NULL,
             requires_manual_review = false, last_failure_summary = NULL,
             metadata_json = $1::jsonb, updated_at = now()
         WHERE event_id = $2
         RETURNING *`,
        [JSON.stringify(sanitizeChannelManagerOutboxJson(metadata)), eventId],
      );
      return result.rows[0] ? recordFromRow(result.rows[0]) : null;
    },
    async markIgnored(eventId, code, message = code) {
      const result = await pool.query<ChannelManagerOutboxRow>(
        `UPDATE channel_manager_outbox_events
         SET status = 'ignored', locked_at = NULL, locked_by = NULL, next_retry_at = NULL,
             last_error_code = $1, last_error_message = $2, dead_lettered_at = NULL,
             dead_letter_reason = NULL, requires_manual_review = false,
             last_failure_summary = NULL, updated_at = now()
         WHERE event_id = $3
         RETURNING *`,
        [code, message.slice(0, 1000), eventId],
      );
      return result.rows[0] ? recordFromRow(result.rows[0]) : null;
    },
    async markFailed(eventId, error) {
      const result = await pool.query<ChannelManagerOutboxRow>(
        `UPDATE channel_manager_outbox_events
         SET status = $1, locked_at = NULL, locked_by = NULL, next_retry_at = $2,
             last_error_code = $3, last_error_message = $4,
             dead_lettered_at = $5, dead_letter_reason = $6, requires_manual_review = $7,
             last_failure_summary = $8, updated_at = now()
         WHERE event_id = $9
         RETURNING *`,
        [
          error.retrying ? "retrying" : "failed",
          error.retryAt ? error.retryAt.toISOString() : null,
          error.code,
          error.message.slice(0, 1000),
          error.retrying ? null : new Date().toISOString(),
          error.retrying ? null : error.code,
          !error.retrying,
          error.retrying ? null : summarizeFailure(error.code, error.message),
          eventId,
        ],
      );
      return result.rows[0] ? recordFromRow(result.rows[0]) : null;
    },
    async scheduleRetry(eventId, retryAt, error = {}) {
      const result = await pool.query<ChannelManagerOutboxRow>(
        `UPDATE channel_manager_outbox_events
         SET status = 'retrying', locked_at = NULL, locked_by = NULL, next_retry_at = $1,
             last_error_code = $2, last_error_message = $3, updated_at = now()
         WHERE event_id = $4
         RETURNING *`,
        [
          retryAt.toISOString(),
          error.code || "CHANNEL_MANAGER_RETRY_SCHEDULED",
          (error.message || "").slice(0, 1000),
          eventId,
        ],
      );
      return result.rows[0] ? recordFromRow(result.rows[0]) : null;
    },
    async retryManually(eventId, requestedByUserId, retryAt, error = {}) {
      const result = await pool.query<ChannelManagerOutboxRow>(
        `UPDATE channel_manager_outbox_events
         SET status = 'retrying', locked_at = NULL, locked_by = NULL, next_retry_at = $1,
             last_error_code = $2, last_error_message = $3,
             dead_lettered_at = NULL, dead_letter_reason = NULL,
             requires_manual_review = false, reviewed_at = now(), reviewed_by_user_id = $4,
             updated_at = now()
         WHERE event_id = $5
         RETURNING *`,
        [
          retryAt.toISOString(),
          error.code || "CHANNEL_MANAGER_OUTBOX_MANUAL_RETRY",
          (error.message || "").slice(0, 1000),
          requestedByUserId,
          eventId,
        ],
      );
      return result.rows[0] ? recordFromRow(result.rows[0]) : null;
    },
    async getStats() {
      const result = await pool.query<CountRow>(
        `SELECT status, COUNT(*) AS count FROM channel_manager_outbox_events GROUP BY status`,
      );
      return mergeStats(result.rows);
    },
  };
};

export const createConfiguredChannelManagerOutboxStore = () =>
  getDatabaseProvider() === "postgres"
    ? createPostgresChannelManagerOutboxStore()
    : createSqliteChannelManagerOutboxStore();
