/**
 * Overbooking incident persistence (SQLite + Postgres).
 *
 * Pattern follows server/db/channelManagerOutboxRepository.ts: a single
 * factory returning a provider-specific store that implements a common
 * interface. The runtime chooses sqlite or postgres via
 * `getDatabaseProvider()`.
 *
 * All public methods are scoped by AuthContext. The repository never returns
 * incidents from a different tenant/property than the one the caller is
 * authenticated against, and the underlying SQL always filters by
 * tenant_id + property_id.
 */
import crypto from "node:crypto";
import {
  getDatabaseProvider,
  openPostgresPool,
  openRoomixDatabase,
  type DatabaseProvider,
  type RoomixDatabase,
  type RoomixPostgresPool,
} from "./database.ts";
import { SecurityError, type AuthContext } from "../security.ts";

export type OverbookingSourceChannel =
  | "booking"
  | "airbnb"
  | "expedia"
  | "channel_manager"
  | "roomix_direct"
  | "direct"
  | "manual"
  | "other";

export type OverbookingResolutionType =
  | "relocated"
  | "cancelled_external"
  | "cancelled_internal"
  | "accepted_risk"
  | "ignored"
  | "other";

export type OverbookingStatus = "open" | "resolved" | "ignored";
export type OverbookingSeverity = "warning" | "critical";

export interface OverbookingIncidentRecord {
  id: string;
  tenantId: string;
  organizationId: string;
  propertyId: string;
  roomId: string;
  bedId: string | null;
  existingReservationId: string | null;
  existingBlockId: string | null;
  incomingReservationId: string | null;
  sourceChannel: OverbookingSourceChannel;
  externalReservationId: string | null;
  checkInDate: string;
  checkOutDate: string;
  nights: number;
  severity: OverbookingSeverity;
  status: OverbookingStatus;
  resolutionType: OverbookingResolutionType | null;
  notes: string | null;
  createdByUserId: string | null;
  resolvedByUserId: string | null;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
}

export interface RecordOverbookingIncidentInput {
  tenantId: string;
  propertyId: string;
  roomId: string;
  bedId?: string | null;
  existingReservationId?: string | null;
  existingBlockId?: string | null;
  incomingReservationId?: string | null;
  sourceChannel: OverbookingSourceChannel;
  externalReservationId?: string | null;
  checkInDate: string;
  checkOutDate: string;
  severity?: OverbookingSeverity;
  notes?: string | null;
  createdByUserId?: string | null;
}

export interface OverbookingListFilter {
  status?: OverbookingStatus;
  sourceChannel?: OverbookingSourceChannel;
  roomId?: string;
  limit?: number;
}

export interface OverbookingResolutionInput {
  resolutionType: OverbookingResolutionType;
  notes?: string | null;
  resolvedByUserId?: string | null;
}

export interface OverbookingIncidentStore {
  provider: DatabaseProvider;
  close(): Promise<void>;
  recordOverbookingIncident(
    context: AuthContext,
    propertyId: string,
    input: RecordOverbookingIncidentInput,
  ): Promise<{ incident: OverbookingIncidentRecord; created: boolean }>;
  listOverbookingIncidents(
    context: AuthContext,
    propertyId: string,
    filter?: OverbookingListFilter,
  ): Promise<OverbookingIncidentRecord[]>;
  getOverbookingIncident(
    context: AuthContext,
    propertyId: string,
    id: string,
  ): Promise<OverbookingIncidentRecord | null>;
  resolveOverbookingIncident(
    context: AuthContext,
    propertyId: string,
    id: string,
    payload: OverbookingResolutionInput,
  ): Promise<OverbookingIncidentRecord>;
  ignoreOverbookingIncident(
    context: AuthContext,
    propertyId: string,
    id: string,
    payload: { notes?: string | null; resolvedByUserId?: string | null },
  ): Promise<OverbookingIncidentRecord>;
  countOpenOverbookingIncidents(
    context: AuthContext,
    propertyId: string,
  ): Promise<number>;
  /**
   * Rooms available to host the EXISTING reservation pointed to by the
   * incident. Filters out any room that has a conflicting active reservation
   * (other than the incident's existing_reservation_id itself) in the
   * [checkInDate, checkOutDate) window. Used by the relocation picker.
   *
   * Does NOT mutate anything. Backend remains source of truth: even after
   * the UI presents these options, the actual relocation re-runs
   * `ensureNoReservationConflict` inside updateReservation, so a race
   * between picker and another booking still 409s correctly.
   */
  listAvailableRoomsForIncident(
    context: AuthContext,
    propertyId: string,
    incidentId: string,
  ): Promise<{
    incident: OverbookingIncidentRecord;
    currentRoomId: string;
    availableRooms: Array<{ id: string; code: string | null; name: string | null; isCurrent: boolean }>;
  }>;
}

type PropertyRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
  workspace_id: string;
};

type OverbookingIncidentRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
  property_id: string;
  room_id: string;
  bed_id: string | null;
  existing_reservation_id: string | null;
  existing_block_id: string | null;
  incoming_reservation_id: string | null;
  source_channel: OverbookingSourceChannel;
  external_reservation_id: string | null;
  check_in_date: string | Date;
  check_out_date: string | Date;
  nights: number;
  severity: OverbookingSeverity;
  status: OverbookingStatus;
  resolution_type: OverbookingResolutionType | null;
  notes: string | null;
  created_by_user_id: string | null;
  resolved_by_user_id: string | null;
  created_at: string | Date;
  updated_at: string | Date;
  resolved_at: string | Date | null;
};

const ALLOWED_CHANNELS: ReadonlySet<OverbookingSourceChannel> = new Set([
  "booking",
  "airbnb",
  "expedia",
  "channel_manager",
  "roomix_direct",
  "direct",
  "manual",
  "other",
]);

const ALLOWED_RESOLUTIONS: ReadonlySet<OverbookingResolutionType> = new Set([
  "relocated",
  "cancelled_external",
  "cancelled_internal",
  "accepted_risk",
  "ignored",
  "other",
]);

const dateKey = (value: string | Date) =>
  value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);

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

const truncate = (value: string | null | undefined, max: number) => {
  if (!value) return null;
  const trimmed = String(value).trim();
  return trimmed.slice(0, max) || null;
};

const computeNights = (checkInDate: string, checkOutDate: string) => {
  const a = new Date(`${dateKey(checkInDate)}T00:00:00Z`).getTime();
  const b = new Date(`${dateKey(checkOutDate)}T00:00:00Z`).getTime();
  if (Number.isNaN(a) || Number.isNaN(b) || b <= a) {
    throw new SecurityError(400, "OVERBOOKING_DATES_INVALID");
  }
  return Math.max(1, Math.round((b - a) / 86_400_000));
};

const recordFromRow = (row: OverbookingIncidentRow): OverbookingIncidentRecord => ({
  id: row.id,
  tenantId: row.tenant_id,
  organizationId: row.organization_id,
  propertyId: row.property_id,
  roomId: row.room_id,
  bedId: row.bed_id,
  existingReservationId: row.existing_reservation_id,
  existingBlockId: row.existing_block_id,
  incomingReservationId: row.incoming_reservation_id,
  sourceChannel: row.source_channel,
  externalReservationId: row.external_reservation_id,
  checkInDate: dateKey(row.check_in_date),
  checkOutDate: dateKey(row.check_out_date),
  nights: Number(row.nights || 0),
  severity: row.severity,
  status: row.status,
  resolutionType: row.resolution_type,
  notes: row.notes,
  createdByUserId: row.created_by_user_id,
  resolvedByUserId: row.resolved_by_user_id,
  createdAt: isoOrNull(row.created_at) || nowIso(),
  updatedAt: isoOrNull(row.updated_at) || nowIso(),
  resolvedAt: isoOrNull(row.resolved_at),
});

const normalizeInput = (input: RecordOverbookingIncidentInput, property: PropertyRow) => {
  const sourceChannel = requiredText(input.sourceChannel, "OVERBOOKING_CHANNEL_REQUIRED") as OverbookingSourceChannel;
  if (!ALLOWED_CHANNELS.has(sourceChannel)) {
    throw new SecurityError(400, "OVERBOOKING_CHANNEL_INVALID");
  }
  const roomId = requiredText(input.roomId, "OVERBOOKING_ROOM_REQUIRED");
  const checkInDate = dateKey(requiredText(input.checkInDate, "OVERBOOKING_CHECK_IN_REQUIRED"));
  const checkOutDate = dateKey(requiredText(input.checkOutDate, "OVERBOOKING_CHECK_OUT_REQUIRED"));
  const nights = computeNights(checkInDate, checkOutDate);
  return {
    id: `ovb_${crypto.randomUUID()}`,
    tenantId: property.tenant_id,
    organizationId: property.organization_id,
    propertyId: property.id,
    roomId,
    bedId: cleanText(input.bedId) || null,
    existingReservationId: cleanText(input.existingReservationId) || null,
    existingBlockId: cleanText(input.existingBlockId) || null,
    incomingReservationId: cleanText(input.incomingReservationId) || null,
    sourceChannel,
    externalReservationId: cleanText(input.externalReservationId) || null,
    checkInDate,
    checkOutDate,
    nights,
    severity: (input.severity || "warning") as OverbookingSeverity,
    notes: truncate(input.notes ?? null, 2000),
    createdByUserId: cleanText(input.createdByUserId) || null,
  };
};

const validateResolution = (payload: OverbookingResolutionInput) => {
  if (!ALLOWED_RESOLUTIONS.has(payload.resolutionType)) {
    throw new SecurityError(400, "OVERBOOKING_RESOLUTION_INVALID");
  }
  return { notes: truncate(payload.notes ?? null, 2000), resolvedBy: cleanText(payload.resolvedByUserId) || null };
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

export const createSqliteOverbookingIncidentStore = (
  db: RoomixDatabase = openRoomixDatabase(),
): OverbookingIncidentStore => {
  const getPropertyRow = (context: AuthContext, propertyId: string): PropertyRow => {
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

  const fetchById = (tenantId: string, propertyId: string, id: string) =>
    db
      .prepare(
        `SELECT * FROM overbooking_incidents
         WHERE id = ? AND tenant_id = ? AND property_id = ?`,
      )
      .get(id, tenantId, propertyId) as OverbookingIncidentRow | undefined;

  return {
    provider: "sqlite",
    async close() {
      db.close();
    },
    async recordOverbookingIncident(context, propertyId, input) {
      const property = getPropertyRow(context, propertyId);
      const data = normalizeInput(input, property);
      // Idempotency check
      if (data.externalReservationId) {
        const existing = db
          .prepare(
            `SELECT * FROM overbooking_incidents
             WHERE tenant_id = ? AND property_id = ? AND source_channel = ? AND external_reservation_id = ?
             LIMIT 1`,
          )
          .get(data.tenantId, data.propertyId, data.sourceChannel, data.externalReservationId) as
          | OverbookingIncidentRow
          | undefined;
        if (existing) {
          return { incident: recordFromRow(existing), created: false };
        }
      }
      const timestamp = nowIso();
      db.prepare(
        `INSERT INTO overbooking_incidents (
           id, tenant_id, organization_id, property_id, room_id, bed_id,
           existing_reservation_id, existing_block_id, incoming_reservation_id,
           source_channel, external_reservation_id,
           check_in_date, check_out_date, nights, severity, status, notes,
           created_by_user_id, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)`,
      ).run(
        data.id,
        data.tenantId,
        data.organizationId,
        data.propertyId,
        data.roomId,
        data.bedId,
        data.existingReservationId,
        data.existingBlockId,
        data.incomingReservationId,
        data.sourceChannel,
        data.externalReservationId,
        data.checkInDate,
        data.checkOutDate,
        data.nights,
        data.severity,
        data.notes,
        data.createdByUserId,
        timestamp,
        timestamp,
      );
      const row = fetchById(data.tenantId, data.propertyId, data.id);
      if (!row) throw new SecurityError(500, "OVERBOOKING_CREATE_FAILED");
      return { incident: recordFromRow(row), created: true };
    },
    async listOverbookingIncidents(context, propertyId, filter = {}) {
      getPropertyRow(context, propertyId);
      const conds = ["tenant_id = ?", "property_id = ?"];
      const params: (string | number)[] = [context.tenantId, propertyId];
      if (filter.status) {
        conds.push("status = ?");
        params.push(filter.status);
      }
      if (filter.sourceChannel) {
        conds.push("source_channel = ?");
        params.push(filter.sourceChannel);
      }
      if (filter.roomId) {
        conds.push("room_id = ?");
        params.push(filter.roomId);
      }
      const limit = Math.min(Math.max(filter.limit ?? 100, 1), 500);
      params.push(limit);
      return (
        db
          .prepare(
            `SELECT * FROM overbooking_incidents
             WHERE ${conds.join(" AND ")}
             ORDER BY created_at DESC
             LIMIT ?`,
          )
          .all(...params) as OverbookingIncidentRow[]
      ).map(recordFromRow);
    },
    async getOverbookingIncident(context, propertyId, id) {
      getPropertyRow(context, propertyId);
      const row = fetchById(context.tenantId, propertyId, id);
      return row ? recordFromRow(row) : null;
    },
    async resolveOverbookingIncident(context, propertyId, id, payload) {
      getPropertyRow(context, propertyId);
      const { notes, resolvedBy } = validateResolution(payload);
      const existing = fetchById(context.tenantId, propertyId, id);
      if (!existing) throw new SecurityError(404, "OVERBOOKING_INCIDENT_NOT_FOUND");
      if (existing.status !== "open") {
        throw new SecurityError(409, "OVERBOOKING_INCIDENT_ALREADY_CLOSED");
      }
      const timestamp = nowIso();
      const isIgnore = payload.resolutionType === "ignored";
      db.prepare(
        `UPDATE overbooking_incidents
         SET status = ?, resolution_type = ?, notes = COALESCE(?, notes),
             resolved_by_user_id = ?, resolved_at = ?, updated_at = ?
         WHERE id = ? AND tenant_id = ? AND property_id = ?`,
      ).run(
        isIgnore ? "ignored" : "resolved",
        payload.resolutionType,
        notes,
        resolvedBy,
        timestamp,
        timestamp,
        id,
        context.tenantId,
        propertyId,
      );
      const row = fetchById(context.tenantId, propertyId, id);
      if (!row) throw new SecurityError(500, "OVERBOOKING_RESOLVE_FAILED");
      return recordFromRow(row);
    },
    async ignoreOverbookingIncident(context, propertyId, id, payload) {
      return this.resolveOverbookingIncident(context, propertyId, id, {
        resolutionType: "ignored",
        notes: payload.notes,
        resolvedByUserId: payload.resolvedByUserId,
      });
    },
    async countOpenOverbookingIncidents(context, propertyId) {
      getPropertyRow(context, propertyId);
      const row = db
        .prepare(
          `SELECT COUNT(*) AS count FROM overbooking_incidents
           WHERE tenant_id = ? AND property_id = ? AND status = 'open'`,
        )
        .get(context.tenantId, propertyId) as { count: number | string } | undefined;
      return Number(row?.count || 0);
    },
    async listAvailableRoomsForIncident(context, propertyId, incidentId) {
      getPropertyRow(context, propertyId);
      const incidentRow = fetchById(context.tenantId, propertyId, incidentId);
      if (!incidentRow) throw new SecurityError(404, "OVERBOOKING_INCIDENT_NOT_FOUND");
      const incident = recordFromRow(incidentRow);
      const checkIn = incident.checkInDate;
      const checkOut = incident.checkOutDate;
      const exceptId = incident.existingReservationId || null;
      const rows = db
        .prepare(
          `SELECT r.id, r.code, r.name
           FROM rooms r
           WHERE r.tenant_id = ? AND r.property_id = ? AND r.deleted_at IS NULL
             AND NOT EXISTS (
               SELECT 1 FROM reservations rsv
               WHERE rsv.tenant_id = r.tenant_id
                 AND rsv.property_id = r.property_id
                 AND rsv.room_id = r.id
                 AND rsv.deleted_at IS NULL
                 AND rsv.status IN ('pending','confirmed','pre_checkin','checked_in','in_stay','blocked')
                 AND rsv.check_in_date < ?
                 AND rsv.check_out_date > ?
                 AND (? IS NULL OR rsv.id <> ?)
             )
           ORDER BY r.code, r.name`,
        )
        .all(
          context.tenantId,
          propertyId,
          checkOut,
          checkIn,
          exceptId,
          exceptId,
        ) as Array<{ id: string; code: string | null; name: string | null }>;
      const currentRoomId = incident.roomId;
      return {
        incident,
        currentRoomId,
        availableRooms: rows.map((r) => ({
          id: r.id,
          code: r.code,
          name: r.name,
          isCurrent: r.id === currentRoomId,
        })),
      };
    },
  };
};

export const createPostgresOverbookingIncidentStore = (
  pool: RoomixPostgresPool = openPostgresPool(),
): OverbookingIncidentStore => {
  const getPropertyRow = async (context: AuthContext, propertyId: string): Promise<PropertyRow> => {
    if (!propertyId) throw new SecurityError(400, "PROPERTY_REQUIRED");
    const where = postgresPropertyWhere(context);
    const result = await pool.query<PropertyRow>(
      `SELECT p.id, p.tenant_id, p.organization_id, p.workspace_id
       FROM properties p
       WHERE ${where.sql}`,
      where.params(propertyId),
    );
    if (!result.rows[0]) throw new SecurityError(403, "PROPERTY_FORBIDDEN");
    return result.rows[0];
  };

  const fetchById = async (tenantId: string, propertyId: string, id: string) => {
    const result = await pool.query<OverbookingIncidentRow>(
      `SELECT * FROM overbooking_incidents
       WHERE id = $1 AND tenant_id = $2 AND property_id = $3`,
      [id, tenantId, propertyId],
    );
    return result.rows[0];
  };

  return {
    provider: "postgres",
    async close() {
      // pool is shared and cleaned up by closePostgresPool elsewhere
    },
    async recordOverbookingIncident(context, propertyId, input) {
      const property = await getPropertyRow(context, propertyId);
      const data = normalizeInput(input, property);
      if (data.externalReservationId) {
        const existingResult = await pool.query<OverbookingIncidentRow>(
          `SELECT * FROM overbooking_incidents
           WHERE tenant_id = $1 AND property_id = $2 AND source_channel = $3 AND external_reservation_id = $4
           LIMIT 1`,
          [data.tenantId, data.propertyId, data.sourceChannel, data.externalReservationId],
        );
        if (existingResult.rows[0]) {
          return { incident: recordFromRow(existingResult.rows[0]), created: false };
        }
      }
      await pool.query(
        `INSERT INTO overbooking_incidents (
           id, tenant_id, organization_id, property_id, room_id, bed_id,
           existing_reservation_id, existing_block_id, incoming_reservation_id,
           source_channel, external_reservation_id,
           check_in_date, check_out_date, nights, severity, status, notes,
           created_by_user_id
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, 'open', $16, $17
         )`,
        [
          data.id,
          data.tenantId,
          data.organizationId,
          data.propertyId,
          data.roomId,
          data.bedId,
          data.existingReservationId,
          data.existingBlockId,
          data.incomingReservationId,
          data.sourceChannel,
          data.externalReservationId,
          data.checkInDate,
          data.checkOutDate,
          data.nights,
          data.severity,
          data.notes,
          data.createdByUserId,
        ],
      );
      const row = await fetchById(data.tenantId, data.propertyId, data.id);
      if (!row) throw new SecurityError(500, "OVERBOOKING_CREATE_FAILED");
      return { incident: recordFromRow(row), created: true };
    },
    async listOverbookingIncidents(context, propertyId, filter = {}) {
      await getPropertyRow(context, propertyId);
      const conds = ["tenant_id = $1", "property_id = $2"];
      const params: unknown[] = [context.tenantId, propertyId];
      let i = 3;
      if (filter.status) {
        conds.push(`status = $${i++}`);
        params.push(filter.status);
      }
      if (filter.sourceChannel) {
        conds.push(`source_channel = $${i++}`);
        params.push(filter.sourceChannel);
      }
      if (filter.roomId) {
        conds.push(`room_id = $${i++}`);
        params.push(filter.roomId);
      }
      const limit = Math.min(Math.max(filter.limit ?? 100, 1), 500);
      params.push(limit);
      const result = await pool.query<OverbookingIncidentRow>(
        `SELECT * FROM overbooking_incidents
         WHERE ${conds.join(" AND ")}
         ORDER BY created_at DESC
         LIMIT $${i}`,
        params,
      );
      return result.rows.map(recordFromRow);
    },
    async getOverbookingIncident(context, propertyId, id) {
      await getPropertyRow(context, propertyId);
      const row = await fetchById(context.tenantId, propertyId, id);
      return row ? recordFromRow(row) : null;
    },
    async resolveOverbookingIncident(context, propertyId, id, payload) {
      await getPropertyRow(context, propertyId);
      const { notes, resolvedBy } = validateResolution(payload);
      const existing = await fetchById(context.tenantId, propertyId, id);
      if (!existing) throw new SecurityError(404, "OVERBOOKING_INCIDENT_NOT_FOUND");
      if (existing.status !== "open") {
        throw new SecurityError(409, "OVERBOOKING_INCIDENT_ALREADY_CLOSED");
      }
      const isIgnore = payload.resolutionType === "ignored";
      await pool.query(
        `UPDATE overbooking_incidents
         SET status = $1, resolution_type = $2, notes = COALESCE($3, notes),
             resolved_by_user_id = $4, resolved_at = now(), updated_at = now()
         WHERE id = $5 AND tenant_id = $6 AND property_id = $7`,
        [
          isIgnore ? "ignored" : "resolved",
          payload.resolutionType,
          notes,
          resolvedBy,
          id,
          context.tenantId,
          propertyId,
        ],
      );
      const row = await fetchById(context.tenantId, propertyId, id);
      if (!row) throw new SecurityError(500, "OVERBOOKING_RESOLVE_FAILED");
      return recordFromRow(row);
    },
    async ignoreOverbookingIncident(context, propertyId, id, payload) {
      return this.resolveOverbookingIncident(context, propertyId, id, {
        resolutionType: "ignored",
        notes: payload.notes,
        resolvedByUserId: payload.resolvedByUserId,
      });
    },
    async countOpenOverbookingIncidents(context, propertyId) {
      await getPropertyRow(context, propertyId);
      const result = await pool.query<{ count: string | number }>(
        `SELECT COUNT(*) AS count FROM overbooking_incidents
         WHERE tenant_id = $1 AND property_id = $2 AND status = 'open'`,
        [context.tenantId, propertyId],
      );
      return Number(result.rows[0]?.count || 0);
    },
    async listAvailableRoomsForIncident(context, propertyId, incidentId) {
      await getPropertyRow(context, propertyId);
      const incidentRow = await fetchById(context.tenantId, propertyId, incidentId);
      if (!incidentRow) throw new SecurityError(404, "OVERBOOKING_INCIDENT_NOT_FOUND");
      const incident = recordFromRow(incidentRow);
      const checkIn = incident.checkInDate;
      const checkOut = incident.checkOutDate;
      const exceptId = incident.existingReservationId || null;
      const result = await pool.query<{ id: string; code: string | null; name: string | null }>(
        `SELECT r.id, r.code, r.name
         FROM rooms r
         WHERE r.tenant_id = $1 AND r.property_id = $2 AND r.deleted_at IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM reservations rsv
             WHERE rsv.tenant_id = r.tenant_id
               AND rsv.property_id = r.property_id
               AND rsv.room_id = r.id
               AND rsv.deleted_at IS NULL
               AND rsv.status = ANY($5::text[])
               AND rsv.check_in_date < $3::date
               AND rsv.check_out_date > $4::date
               AND ($6::text IS NULL OR rsv.id <> $6)
           )
         ORDER BY r.code, r.name`,
        [
          context.tenantId,
          propertyId,
          checkOut,
          checkIn,
          ["pending", "confirmed", "pre_checkin", "checked_in", "in_stay", "blocked"],
          exceptId,
        ],
      );
      const currentRoomId = incident.roomId;
      return {
        incident,
        currentRoomId,
        availableRooms: result.rows.map((r) => ({
          id: r.id,
          code: r.code,
          name: r.name,
          isCurrent: r.id === currentRoomId,
        })),
      };
    },
  };
};

export const createConfiguredOverbookingIncidentStore = (): OverbookingIncidentStore =>
  getDatabaseProvider() === "postgres"
    ? createPostgresOverbookingIncidentStore()
    : createSqliteOverbookingIncidentStore();
