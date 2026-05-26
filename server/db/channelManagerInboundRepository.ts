/**
 * Channel Manager INBOUND persistence (room mappings + event ledger).
 *
 * Two related but independent stores in one module, both keyed by
 * (tenant_id, property_id). Cross-tenant / cross-property reads are
 * physically impossible because every SQL query filters by `tenant_id`
 * AND the property is asserted upfront via `getPropertyRow()`.
 *
 *  - createConfiguredChannelManagerInboundStore() → picks the provider
 *    via getDatabaseProvider() (sqlite | postgres).
 *  - Public surface mirrors the previous in-memory shape so existing
 *    callers (the inbound endpoint) don't need to change their signatures.
 *
 * Idempotency story
 *  - Mapping uniqueness is enforced by partial UNIQUE index on the
 *    "active" subset. Reactivating a deactivated mapping is allowed.
 *  - Event idempotency is enforced by UNIQUE on idempotency_key. A retry
 *    of the same external reservation always returns the stored outcome
 *    — restart-safe, since the row survives container restarts.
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

export type ChannelManagerInboundChannelDb =
  | "booking"
  | "airbnb"
  | "expedia"
  | "channel_manager"
  | "direct"
  | "other";

export type ChannelManagerInboundOutcomeDb =
  | "reservation_created"
  | "reservation_replayed"
  | "incident_opened"
  | "incident_replayed"
  | "mapping_missing"
  | "invalid_payload"
  | "rejected";

export type ChannelManagerInboundEventStatusDb = "processed" | "failed" | "ignored";

export interface InboundRoomMappingRecord {
  id: string;
  tenantId: string;
  organizationId: string;
  propertyId: string;
  channel: ChannelManagerInboundChannelDb;
  externalListingId: string;
  externalListingName: string | null;
  internalRoomId: string;
  active: boolean;
  createdByUserId: string | null;
  createdAt: string;
  updatedAt: string;
  deactivatedAt: string | null;
  metadata: Record<string, unknown>;
}

export interface RegisterInboundRoomMappingInput {
  channel: ChannelManagerInboundChannelDb;
  externalListingId: string;
  externalListingName?: string | null;
  internalRoomId: string;
  createdByUserId?: string | null;
  metadata?: Record<string, unknown>;
}

export interface InboundEventRecord {
  id: string;
  tenantId: string;
  organizationId: string;
  propertyId: string;
  channel: ChannelManagerInboundChannelDb;
  externalReservationId: string;
  externalListingId: string | null;
  idempotencyKey: string;
  outcome: ChannelManagerInboundOutcomeDb;
  reservationId: string | null;
  incidentId: string | null;
  payloadHash: string | null;
  status: ChannelManagerInboundEventStatusDb;
  errorCode: string | null;
  notes: string | null;
  metadata: Record<string, unknown>;
  receivedAt: string;
  processedAt: string;
  resolvedAt: string | null;
}

export interface RecordInboundEventInput {
  channel: ChannelManagerInboundChannelDb;
  externalReservationId: string;
  externalListingId?: string | null;
  idempotencyKey: string;
  outcome: ChannelManagerInboundOutcomeDb;
  reservationId?: string | null;
  incidentId?: string | null;
  payloadHash?: string | null;
  status?: ChannelManagerInboundEventStatusDb;
  errorCode?: string | null;
  notes?: string | null;
  metadata?: Record<string, unknown>;
}

export interface ChannelManagerInboundStore {
  provider: DatabaseProvider;
  close(): Promise<void>;
  // Mappings
  registerInboundRoomMapping(
    context: AuthContext,
    propertyId: string,
    input: RegisterInboundRoomMappingInput,
  ): Promise<InboundRoomMappingRecord>;
  resolveInboundRoomMapping(
    context: AuthContext,
    propertyId: string,
    channel: ChannelManagerInboundChannelDb,
    externalListingId: string,
  ): Promise<InboundRoomMappingRecord | null>;
  listInboundRoomMappings(
    context: AuthContext,
    propertyId: string,
    filter?: { channel?: ChannelManagerInboundChannelDb; active?: boolean },
  ): Promise<InboundRoomMappingRecord[]>;
  getInboundRoomMapping(
    context: AuthContext,
    propertyId: string,
    mappingId: string,
  ): Promise<InboundRoomMappingRecord | null>;
  deactivateInboundRoomMapping(
    context: AuthContext,
    propertyId: string,
    mappingId: string,
  ): Promise<InboundRoomMappingRecord | null>;
  // Events
  recordInboundEvent(
    context: AuthContext,
    propertyId: string,
    input: RecordInboundEventInput,
  ): Promise<{ event: InboundEventRecord; created: boolean }>;
  getInboundEventByIdempotency(
    context: AuthContext,
    propertyId: string,
    idempotencyKey: string,
  ): Promise<InboundEventRecord | null>;
  listInboundEvents(
    context: AuthContext,
    propertyId: string,
    filter?: { outcome?: ChannelManagerInboundOutcomeDb; pendingMappingOnly?: boolean; limit?: number },
  ): Promise<InboundEventRecord[]>;
  resolveInboundEvent(
    context: AuthContext,
    propertyId: string,
    eventId: string,
    payload: { notes?: string | null },
  ): Promise<InboundEventRecord | null>;
}

type PropertyRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
  workspace_id: string;
};

type MappingRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
  property_id: string;
  channel: ChannelManagerInboundChannelDb;
  external_listing_id: string;
  external_listing_name: string | null;
  internal_room_id: string;
  active: boolean | number | null;
  metadata_json: string | Record<string, unknown> | null;
  created_by_user_id: string | null;
  created_at: string | Date;
  updated_at: string | Date;
  deactivated_at: string | Date | null;
};

type EventRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
  property_id: string;
  channel: ChannelManagerInboundChannelDb;
  external_reservation_id: string;
  external_listing_id: string | null;
  idempotency_key: string;
  outcome: ChannelManagerInboundOutcomeDb;
  reservation_id: string | null;
  incident_id: string | null;
  payload_hash: string | null;
  status: ChannelManagerInboundEventStatusDb;
  error_code: string | null;
  notes: string | null;
  metadata_json: string | Record<string, unknown> | null;
  received_at: string | Date;
  processed_at: string | Date;
  resolved_at: string | Date | null;
};

const ALLOWED_CHANNELS: ReadonlySet<ChannelManagerInboundChannelDb> = new Set([
  "booking",
  "airbnb",
  "expedia",
  "channel_manager",
  "direct",
  "other",
]);

const isoOrNull = (value: string | Date | null | undefined) => {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString();
};

const nowIso = () => new Date().toISOString();

const cleanText = (value: unknown) => {
  if (value === undefined || value === null) return "";
  return String(value).trim();
};

const requiredText = (value: unknown, code: string) => {
  const text = cleanText(value);
  if (!text) throw new SecurityError(400, code);
  return text;
};

const parseMetadata = (value: MappingRow["metadata_json"]): Record<string, unknown> => {
  if (!value) return {};
  if (typeof value === "object") return value as Record<string, unknown>;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

const mappingFromRow = (row: MappingRow): InboundRoomMappingRecord => ({
  id: row.id,
  tenantId: row.tenant_id,
  organizationId: row.organization_id,
  propertyId: row.property_id,
  channel: row.channel,
  externalListingId: row.external_listing_id,
  externalListingName: row.external_listing_name,
  internalRoomId: row.internal_room_id,
  active: Boolean(row.active),
  createdByUserId: row.created_by_user_id,
  createdAt: isoOrNull(row.created_at) || nowIso(),
  updatedAt: isoOrNull(row.updated_at) || nowIso(),
  deactivatedAt: isoOrNull(row.deactivated_at),
  metadata: parseMetadata(row.metadata_json),
});

const eventFromRow = (row: EventRow): InboundEventRecord => ({
  id: row.id,
  tenantId: row.tenant_id,
  organizationId: row.organization_id,
  propertyId: row.property_id,
  channel: row.channel,
  externalReservationId: row.external_reservation_id,
  externalListingId: row.external_listing_id,
  idempotencyKey: row.idempotency_key,
  outcome: row.outcome,
  reservationId: row.reservation_id,
  incidentId: row.incident_id,
  payloadHash: row.payload_hash,
  status: row.status,
  errorCode: row.error_code,
  notes: row.notes,
  metadata: parseMetadata(row.metadata_json),
  receivedAt: isoOrNull(row.received_at) || nowIso(),
  processedAt: isoOrNull(row.processed_at) || nowIso(),
  resolvedAt: isoOrNull(row.resolved_at),
});

const validateChannel = (channel: ChannelManagerInboundChannelDb) => {
  if (!ALLOWED_CHANNELS.has(channel)) {
    throw new SecurityError(400, "CHANNEL_MANAGER_INBOUND_CHANNEL_INVALID");
  }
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

export const createSqliteChannelManagerInboundStore = (
  db: RoomixDatabase = openRoomixDatabase(),
): ChannelManagerInboundStore => {
  const getPropertyRow = (context: AuthContext, propertyId: string): PropertyRow => {
    if (!propertyId) throw new SecurityError(400, "PROPERTY_REQUIRED");
    const where = sqlitePropertyWhere(context);
    const row = db
      .prepare(
        `SELECT p.id, p.tenant_id, p.organization_id, p.workspace_id
         FROM properties p WHERE ${where.sql}`,
      )
      .get(...where.params(propertyId)) as PropertyRow | undefined;
    if (!row) throw new SecurityError(403, "PROPERTY_FORBIDDEN");
    return row;
  };

  const fetchMapping = (tenantId: string, propertyId: string, id: string) =>
    db
      .prepare(
        `SELECT * FROM channel_manager_inbound_room_mappings
         WHERE id = ? AND tenant_id = ? AND property_id = ?`,
      )
      .get(id, tenantId, propertyId) as MappingRow | undefined;

  return {
    provider: "sqlite",
    async close() {
      // no-op; outer caller owns the connection
    },
    async registerInboundRoomMapping(context, propertyId, input) {
      const property = getPropertyRow(context, propertyId);
      validateChannel(input.channel);
      const externalListingId = requiredText(input.externalListingId, "CHANNEL_MANAGER_INBOUND_LISTING_REQUIRED");
      const internalRoomId = requiredText(input.internalRoomId, "CHANNEL_MANAGER_INBOUND_ROOM_REQUIRED");
      const externalListingName = cleanText(input.externalListingName) || null;
      // Verify the internal room belongs to this property.
      const room = db
        .prepare(
          `SELECT id FROM rooms WHERE id = ? AND tenant_id = ? AND property_id = ? AND deleted_at IS NULL`,
        )
        .get(internalRoomId, context.tenantId, propertyId) as { id: string } | undefined;
      if (!room) throw new SecurityError(404, "CHANNEL_MANAGER_INBOUND_ROOM_NOT_FOUND");
      const existing = db
        .prepare(
          `SELECT * FROM channel_manager_inbound_room_mappings
           WHERE tenant_id = ? AND property_id = ? AND channel = ? AND external_listing_id = ?
           LIMIT 1`,
        )
        .get(context.tenantId, propertyId, input.channel, externalListingId) as MappingRow | undefined;
      const timestamp = nowIso();
      const metadataJson = JSON.stringify(input.metadata || {});
      if (existing) {
        // Reactivate / update internalRoomId.
        db.prepare(
          `UPDATE channel_manager_inbound_room_mappings
           SET internal_room_id = ?, external_listing_name = ?,
               active = 1, deactivated_at = NULL,
               metadata_json = ?, updated_at = ?
           WHERE id = ?`,
        ).run(internalRoomId, externalListingName, metadataJson, timestamp, existing.id);
        const row = fetchMapping(context.tenantId, propertyId, existing.id);
        if (!row) throw new SecurityError(500, "CHANNEL_MANAGER_INBOUND_MAPPING_UPDATE_FAILED");
        return mappingFromRow(row);
      }
      const id = `cmim_${crypto.randomUUID()}`;
      db.prepare(
        `INSERT INTO channel_manager_inbound_room_mappings (
           id, tenant_id, organization_id, property_id, channel,
           external_listing_id, external_listing_name, internal_room_id,
           active, metadata_json, created_by_user_id, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
      ).run(
        id,
        context.tenantId,
        property.organization_id,
        propertyId,
        input.channel,
        externalListingId,
        externalListingName,
        internalRoomId,
        metadataJson,
        cleanText(input.createdByUserId) || null,
        timestamp,
        timestamp,
      );
      const row = fetchMapping(context.tenantId, propertyId, id);
      if (!row) throw new SecurityError(500, "CHANNEL_MANAGER_INBOUND_MAPPING_CREATE_FAILED");
      return mappingFromRow(row);
    },
    async resolveInboundRoomMapping(context, propertyId, channel, externalListingId) {
      getPropertyRow(context, propertyId);
      validateChannel(channel);
      const row = db
        .prepare(
          `SELECT * FROM channel_manager_inbound_room_mappings
           WHERE tenant_id = ? AND property_id = ? AND channel = ? AND external_listing_id = ?
             AND active = 1
           LIMIT 1`,
        )
        .get(context.tenantId, propertyId, channel, externalListingId) as MappingRow | undefined;
      return row ? mappingFromRow(row) : null;
    },
    async listInboundRoomMappings(context, propertyId, filter = {}) {
      getPropertyRow(context, propertyId);
      const conds = ["tenant_id = ?", "property_id = ?"];
      const params: (string | number)[] = [context.tenantId, propertyId];
      if (filter.channel) {
        validateChannel(filter.channel);
        conds.push("channel = ?");
        params.push(filter.channel);
      }
      if (filter.active !== undefined) {
        conds.push("active = ?");
        params.push(filter.active ? 1 : 0);
      }
      return (
        db
          .prepare(
            `SELECT * FROM channel_manager_inbound_room_mappings
             WHERE ${conds.join(" AND ")}
             ORDER BY active DESC, created_at DESC`,
          )
          .all(...params) as MappingRow[]
      ).map(mappingFromRow);
    },
    async getInboundRoomMapping(context, propertyId, mappingId) {
      getPropertyRow(context, propertyId);
      const row = fetchMapping(context.tenantId, propertyId, mappingId);
      return row ? mappingFromRow(row) : null;
    },
    async deactivateInboundRoomMapping(context, propertyId, mappingId) {
      getPropertyRow(context, propertyId);
      const existing = fetchMapping(context.tenantId, propertyId, mappingId);
      if (!existing) return null;
      const timestamp = nowIso();
      db.prepare(
        `UPDATE channel_manager_inbound_room_mappings
         SET active = 0, deactivated_at = ?, updated_at = ?
         WHERE id = ? AND tenant_id = ? AND property_id = ?`,
      ).run(timestamp, timestamp, mappingId, context.tenantId, propertyId);
      const row = fetchMapping(context.tenantId, propertyId, mappingId);
      return row ? mappingFromRow(row) : null;
    },
    async recordInboundEvent(context, propertyId, input) {
      const property = getPropertyRow(context, propertyId);
      validateChannel(input.channel);
      const idempotencyKey = requiredText(input.idempotencyKey, "CHANNEL_MANAGER_INBOUND_IDEMPOTENCY_REQUIRED");
      const externalReservationId = requiredText(
        input.externalReservationId,
        "CHANNEL_MANAGER_INBOUND_EXTERNAL_RESERVATION_REQUIRED",
      );
      const existing = db
        .prepare(
          `SELECT * FROM channel_manager_inbound_events
           WHERE idempotency_key = ? AND tenant_id = ? AND property_id = ?
           LIMIT 1`,
        )
        .get(idempotencyKey, context.tenantId, propertyId) as EventRow | undefined;
      if (existing) {
        return { event: eventFromRow(existing), created: false };
      }
      const id = `cmie_${crypto.randomUUID()}`;
      const timestamp = nowIso();
      db.prepare(
        `INSERT INTO channel_manager_inbound_events (
           id, tenant_id, organization_id, property_id, channel,
           external_reservation_id, external_listing_id, idempotency_key,
           outcome, reservation_id, incident_id, payload_hash,
           status, error_code, notes, metadata_json,
           received_at, processed_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        context.tenantId,
        property.organization_id,
        propertyId,
        input.channel,
        externalReservationId,
        cleanText(input.externalListingId) || null,
        idempotencyKey,
        input.outcome,
        cleanText(input.reservationId) || null,
        cleanText(input.incidentId) || null,
        cleanText(input.payloadHash) || null,
        input.status || "processed",
        cleanText(input.errorCode) || null,
        cleanText(input.notes) || null,
        JSON.stringify(input.metadata || {}),
        timestamp,
        timestamp,
      );
      const row = db
        .prepare(
          `SELECT * FROM channel_manager_inbound_events
           WHERE id = ? AND tenant_id = ? AND property_id = ?`,
        )
        .get(id, context.tenantId, propertyId) as EventRow | undefined;
      if (!row) throw new SecurityError(500, "CHANNEL_MANAGER_INBOUND_EVENT_CREATE_FAILED");
      return { event: eventFromRow(row), created: true };
    },
    async getInboundEventByIdempotency(context, propertyId, idempotencyKey) {
      getPropertyRow(context, propertyId);
      const row = db
        .prepare(
          `SELECT * FROM channel_manager_inbound_events
           WHERE idempotency_key = ? AND tenant_id = ? AND property_id = ?`,
        )
        .get(idempotencyKey, context.tenantId, propertyId) as EventRow | undefined;
      return row ? eventFromRow(row) : null;
    },
    async listInboundEvents(context, propertyId, filter = {}) {
      getPropertyRow(context, propertyId);
      const conds = ["tenant_id = ?", "property_id = ?"];
      const params: (string | number)[] = [context.tenantId, propertyId];
      if (filter.outcome) {
        conds.push("outcome = ?");
        params.push(filter.outcome);
      }
      if (filter.pendingMappingOnly) {
        conds.push("outcome = 'mapping_missing'");
        conds.push("resolved_at IS NULL");
      }
      const limit = Math.min(Math.max(filter.limit ?? 100, 1), 500);
      params.push(limit);
      return (
        db
          .prepare(
            `SELECT * FROM channel_manager_inbound_events
             WHERE ${conds.join(" AND ")}
             ORDER BY received_at DESC
             LIMIT ?`,
          )
          .all(...params) as EventRow[]
      ).map(eventFromRow);
    },
    async resolveInboundEvent(context, propertyId, eventId, payload) {
      getPropertyRow(context, propertyId);
      const timestamp = nowIso();
      db.prepare(
        `UPDATE channel_manager_inbound_events
         SET resolved_at = ?, notes = COALESCE(?, notes), processed_at = ?
         WHERE id = ? AND tenant_id = ? AND property_id = ?`,
      ).run(timestamp, cleanText(payload.notes) || null, timestamp, eventId, context.tenantId, propertyId);
      const row = db
        .prepare(
          `SELECT * FROM channel_manager_inbound_events
           WHERE id = ? AND tenant_id = ? AND property_id = ?`,
        )
        .get(eventId, context.tenantId, propertyId) as EventRow | undefined;
      return row ? eventFromRow(row) : null;
    },
  };
};

export const createPostgresChannelManagerInboundStore = (
  pool: RoomixPostgresPool = openPostgresPool(),
): ChannelManagerInboundStore => {
  const getPropertyRow = async (context: AuthContext, propertyId: string): Promise<PropertyRow> => {
    if (!propertyId) throw new SecurityError(400, "PROPERTY_REQUIRED");
    const where = postgresPropertyWhere(context);
    const result = await pool.query<PropertyRow>(
      `SELECT p.id, p.tenant_id, p.organization_id, p.workspace_id
       FROM properties p WHERE ${where.sql}`,
      where.params(propertyId),
    );
    if (!result.rows[0]) throw new SecurityError(403, "PROPERTY_FORBIDDEN");
    return result.rows[0];
  };

  const fetchMappingById = async (tenantId: string, propertyId: string, id: string) => {
    const result = await pool.query<MappingRow>(
      `SELECT * FROM channel_manager_inbound_room_mappings
       WHERE id = $1 AND tenant_id = $2 AND property_id = $3`,
      [id, tenantId, propertyId],
    );
    return result.rows[0];
  };

  return {
    provider: "postgres",
    async close() {},
    async registerInboundRoomMapping(context, propertyId, input) {
      const property = await getPropertyRow(context, propertyId);
      validateChannel(input.channel);
      const externalListingId = requiredText(input.externalListingId, "CHANNEL_MANAGER_INBOUND_LISTING_REQUIRED");
      const internalRoomId = requiredText(input.internalRoomId, "CHANNEL_MANAGER_INBOUND_ROOM_REQUIRED");
      const externalListingName = cleanText(input.externalListingName) || null;
      // Verify the internal room belongs to this property.
      const roomResult = await pool.query<{ id: string }>(
        `SELECT id FROM rooms WHERE id = $1 AND tenant_id = $2 AND property_id = $3 AND deleted_at IS NULL`,
        [internalRoomId, context.tenantId, propertyId],
      );
      if (!roomResult.rows[0]) throw new SecurityError(404, "CHANNEL_MANAGER_INBOUND_ROOM_NOT_FOUND");
      const existingResult = await pool.query<MappingRow>(
        `SELECT * FROM channel_manager_inbound_room_mappings
         WHERE tenant_id = $1 AND property_id = $2 AND channel = $3 AND external_listing_id = $4
         LIMIT 1`,
        [context.tenantId, propertyId, input.channel, externalListingId],
      );
      const existing = existingResult.rows[0];
      if (existing) {
        await pool.query(
          `UPDATE channel_manager_inbound_room_mappings
           SET internal_room_id = $1, external_listing_name = $2,
               active = true, deactivated_at = NULL,
               metadata_json = $3::jsonb, updated_at = now()
           WHERE id = $4`,
          [internalRoomId, externalListingName, JSON.stringify(input.metadata || {}), existing.id],
        );
        const row = await fetchMappingById(context.tenantId, propertyId, existing.id);
        if (!row) throw new SecurityError(500, "CHANNEL_MANAGER_INBOUND_MAPPING_UPDATE_FAILED");
        return mappingFromRow(row);
      }
      const id = `cmim_${crypto.randomUUID()}`;
      await pool.query(
        `INSERT INTO channel_manager_inbound_room_mappings (
           id, tenant_id, organization_id, property_id, channel,
           external_listing_id, external_listing_name, internal_room_id,
           active, metadata_json, created_by_user_id
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8, true, $9::jsonb, $10
         )`,
        [
          id,
          context.tenantId,
          property.organization_id,
          propertyId,
          input.channel,
          externalListingId,
          externalListingName,
          internalRoomId,
          JSON.stringify(input.metadata || {}),
          cleanText(input.createdByUserId) || null,
        ],
      );
      const row = await fetchMappingById(context.tenantId, propertyId, id);
      if (!row) throw new SecurityError(500, "CHANNEL_MANAGER_INBOUND_MAPPING_CREATE_FAILED");
      return mappingFromRow(row);
    },
    async resolveInboundRoomMapping(context, propertyId, channel, externalListingId) {
      await getPropertyRow(context, propertyId);
      validateChannel(channel);
      const result = await pool.query<MappingRow>(
        `SELECT * FROM channel_manager_inbound_room_mappings
         WHERE tenant_id = $1 AND property_id = $2 AND channel = $3 AND external_listing_id = $4
           AND active = true
         LIMIT 1`,
        [context.tenantId, propertyId, channel, externalListingId],
      );
      return result.rows[0] ? mappingFromRow(result.rows[0]) : null;
    },
    async listInboundRoomMappings(context, propertyId, filter = {}) {
      await getPropertyRow(context, propertyId);
      const conds = ["tenant_id = $1", "property_id = $2"];
      const params: unknown[] = [context.tenantId, propertyId];
      let i = 3;
      if (filter.channel) {
        validateChannel(filter.channel);
        conds.push(`channel = $${i++}`);
        params.push(filter.channel);
      }
      if (filter.active !== undefined) {
        conds.push(`active = $${i++}`);
        params.push(filter.active);
      }
      const result = await pool.query<MappingRow>(
        `SELECT * FROM channel_manager_inbound_room_mappings
         WHERE ${conds.join(" AND ")}
         ORDER BY active DESC, created_at DESC`,
        params,
      );
      return result.rows.map(mappingFromRow);
    },
    async getInboundRoomMapping(context, propertyId, mappingId) {
      await getPropertyRow(context, propertyId);
      const row = await fetchMappingById(context.tenantId, propertyId, mappingId);
      return row ? mappingFromRow(row) : null;
    },
    async deactivateInboundRoomMapping(context, propertyId, mappingId) {
      await getPropertyRow(context, propertyId);
      const existing = await fetchMappingById(context.tenantId, propertyId, mappingId);
      if (!existing) return null;
      await pool.query(
        `UPDATE channel_manager_inbound_room_mappings
         SET active = false, deactivated_at = now(), updated_at = now()
         WHERE id = $1 AND tenant_id = $2 AND property_id = $3`,
        [mappingId, context.tenantId, propertyId],
      );
      const row = await fetchMappingById(context.tenantId, propertyId, mappingId);
      return row ? mappingFromRow(row) : null;
    },
    async recordInboundEvent(context, propertyId, input) {
      const property = await getPropertyRow(context, propertyId);
      validateChannel(input.channel);
      const idempotencyKey = requiredText(input.idempotencyKey, "CHANNEL_MANAGER_INBOUND_IDEMPOTENCY_REQUIRED");
      const externalReservationId = requiredText(
        input.externalReservationId,
        "CHANNEL_MANAGER_INBOUND_EXTERNAL_RESERVATION_REQUIRED",
      );
      const existingResult = await pool.query<EventRow>(
        `SELECT * FROM channel_manager_inbound_events
         WHERE idempotency_key = $1 AND tenant_id = $2 AND property_id = $3
         LIMIT 1`,
        [idempotencyKey, context.tenantId, propertyId],
      );
      if (existingResult.rows[0]) {
        return { event: eventFromRow(existingResult.rows[0]), created: false };
      }
      const id = `cmie_${crypto.randomUUID()}`;
      await pool.query(
        `INSERT INTO channel_manager_inbound_events (
           id, tenant_id, organization_id, property_id, channel,
           external_reservation_id, external_listing_id, idempotency_key,
           outcome, reservation_id, incident_id, payload_hash,
           status, error_code, notes, metadata_json
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16::jsonb
         )`,
        [
          id,
          context.tenantId,
          property.organization_id,
          propertyId,
          input.channel,
          externalReservationId,
          cleanText(input.externalListingId) || null,
          idempotencyKey,
          input.outcome,
          cleanText(input.reservationId) || null,
          cleanText(input.incidentId) || null,
          cleanText(input.payloadHash) || null,
          input.status || "processed",
          cleanText(input.errorCode) || null,
          cleanText(input.notes) || null,
          JSON.stringify(input.metadata || {}),
        ],
      );
      const row = (
        await pool.query<EventRow>(
          `SELECT * FROM channel_manager_inbound_events
           WHERE id = $1 AND tenant_id = $2 AND property_id = $3`,
          [id, context.tenantId, propertyId],
        )
      ).rows[0];
      if (!row) throw new SecurityError(500, "CHANNEL_MANAGER_INBOUND_EVENT_CREATE_FAILED");
      return { event: eventFromRow(row), created: true };
    },
    async getInboundEventByIdempotency(context, propertyId, idempotencyKey) {
      await getPropertyRow(context, propertyId);
      const result = await pool.query<EventRow>(
        `SELECT * FROM channel_manager_inbound_events
         WHERE idempotency_key = $1 AND tenant_id = $2 AND property_id = $3`,
        [idempotencyKey, context.tenantId, propertyId],
      );
      return result.rows[0] ? eventFromRow(result.rows[0]) : null;
    },
    async listInboundEvents(context, propertyId, filter = {}) {
      await getPropertyRow(context, propertyId);
      const conds = ["tenant_id = $1", "property_id = $2"];
      const params: unknown[] = [context.tenantId, propertyId];
      let i = 3;
      if (filter.outcome) {
        conds.push(`outcome = $${i++}`);
        params.push(filter.outcome);
      }
      if (filter.pendingMappingOnly) {
        conds.push("outcome = 'mapping_missing'");
        conds.push("resolved_at IS NULL");
      }
      const limit = Math.min(Math.max(filter.limit ?? 100, 1), 500);
      params.push(limit);
      const result = await pool.query<EventRow>(
        `SELECT * FROM channel_manager_inbound_events
         WHERE ${conds.join(" AND ")}
         ORDER BY received_at DESC
         LIMIT $${i}`,
        params,
      );
      return result.rows.map(eventFromRow);
    },
    async resolveInboundEvent(context, propertyId, eventId, payload) {
      await getPropertyRow(context, propertyId);
      await pool.query(
        `UPDATE channel_manager_inbound_events
         SET resolved_at = now(), notes = COALESCE($1, notes), processed_at = now()
         WHERE id = $2 AND tenant_id = $3 AND property_id = $4`,
        [cleanText(payload.notes) || null, eventId, context.tenantId, propertyId],
      );
      const row = (
        await pool.query<EventRow>(
          `SELECT * FROM channel_manager_inbound_events
           WHERE id = $1 AND tenant_id = $2 AND property_id = $3`,
          [eventId, context.tenantId, propertyId],
        )
      ).rows[0];
      return row ? eventFromRow(row) : null;
    },
  };
};

export const createConfiguredChannelManagerInboundStore = (): ChannelManagerInboundStore =>
  getDatabaseProvider() === "postgres"
    ? createPostgresChannelManagerInboundStore()
    : createSqliteChannelManagerInboundStore();
