import crypto from "node:crypto";
import {
  getDatabaseProvider,
  openPostgresPool,
  openRoomixDatabase,
  type RoomixDatabase,
  type RoomixPostgresPool,
} from "./database.ts";
import { SecurityError, type AuthContext } from "../security.ts";

export type CommercialRequestStatus =
  | "requested"
  | "in_review"
  | "approved"
  | "rejected"
  | "completed"
  | "cancelled";

export type CommercialRequestRecord = {
  id: string;
  tenantId: string;
  organizationId: string;
  propertyId: string;
  requestedByUserId: string;
  requestedModule: string;
  requestedPlan: string | null;
  status: CommercialRequestStatus;
  message: string | null;
  sourcePage: string | null;
  createdAt: string;
  updatedAt: string;
};

export type CreateCommercialRequestInput = {
  requestedModule?: string;
  requestedPlan?: string | null;
  message?: string | null;
  sourcePage?: string | null;
};

export type UpdateCommercialRequestInput = {
  status?: CommercialRequestStatus;
  message?: string | null;
};

export type CommercialRequestStore = {
  listForProperty(context: AuthContext, propertyId: string, limit?: number): Promise<CommercialRequestRecord[]>;
  create(context: AuthContext, propertyId: string, input: CreateCommercialRequestInput): Promise<CommercialRequestRecord>;
  listPlatform(context: AuthContext, limit?: number): Promise<CommercialRequestRecord[]>;
  updatePlatform(context: AuthContext, requestId: string, input: UpdateCommercialRequestInput): Promise<CommercialRequestRecord>;
};

type PropertyRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
  name?: string | null;
};

type CommercialRequestRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
  property_id: string;
  requested_by_user_id: string;
  requested_module: string;
  requested_plan: string | null;
  status: CommercialRequestStatus;
  message: string | null;
  source_page: string | null;
  created_at: string | Date;
  updated_at: string | Date;
};

const OPEN_STATUSES: CommercialRequestStatus[] = ["requested", "in_review"];
const VALID_STATUSES: CommercialRequestStatus[] = ["requested", "in_review", "approved", "rejected", "completed", "cancelled"];
const MODULE_PATTERN = /^[a-z0-9_.:-]{2,80}$/i;

const nowIso = () => new Date().toISOString();

const toIsoString = (value: string | Date | null | undefined) =>
  value instanceof Date ? value.toISOString() : String(value || nowIso());

const cleanText = (value: unknown, max = 500) =>
  String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

const normalizeModule = (value: unknown) => {
  const normalized = cleanText(value || "upgrade", 80)
    .toLowerCase()
    .replace(/\s+/g, "_");
  if (!MODULE_PATTERN.test(normalized)) throw new SecurityError(400, "COMMERCIAL_REQUEST_MODULE_INVALID");
  return normalized;
};

const normalizeStatus = (value: unknown, fallback: CommercialRequestStatus = "requested") => {
  const normalized = String(value || fallback).trim() as CommercialRequestStatus;
  if (!VALID_STATUSES.includes(normalized)) throw new SecurityError(400, "COMMERCIAL_REQUEST_STATUS_INVALID");
  return normalized;
};

const fromRow = (row: CommercialRequestRow): CommercialRequestRecord => ({
  id: row.id,
  tenantId: row.tenant_id,
  organizationId: row.organization_id,
  propertyId: row.property_id,
  requestedByUserId: row.requested_by_user_id,
  requestedModule: row.requested_module,
  requestedPlan: row.requested_plan || null,
  status: row.status,
  message: row.message || null,
  sourcePage: row.source_page || null,
  createdAt: toIsoString(row.created_at),
  updatedAt: toIsoString(row.updated_at),
});

const assertSuperadmin = (context: AuthContext) => {
  if (context.securityRole !== "SUPER_ADMIN_ROOMIX") {
    throw new SecurityError(403, "SUPERADMIN_REQUIRED");
  }
};

const assertPropertyAccess = (context: AuthContext, propertyId: string) => {
  if (!propertyId) throw new SecurityError(400, "PROPERTY_REQUIRED");
  if (context.securityRole === "SUPER_ADMIN_ROOMIX" || context.canAccessAllProperties) return;
  if (!context.allowedPropertyIds.includes(propertyId)) throw new SecurityError(403, "PROPERTY_FORBIDDEN");
};

const buildNotification = (request: CommercialRequestRecord, property: PropertyRow) => ({
  id: `commercial-notif-${crypto.randomUUID()}`,
  tenantId: request.tenantId,
  organizationId: request.organizationId,
  propertyId: request.propertyId,
  eventType: `commercial.${request.requestedModule}.requested`,
  source: "commercial_requests",
  title: "Nova solicitacao comercial",
  summary: `${property.name || request.propertyId} solicitou ${request.requestedModule}${request.requestedPlan ? ` (${request.requestedPlan})` : ""}.`,
  linkUrl: `/?view=platform-admin&tab=commercial-requests&propertyId=${encodeURIComponent(request.propertyId)}`,
  recipientType: "platform",
  metadata: {
    requestId: request.id,
    requestedModule: request.requestedModule,
    requestedPlan: request.requestedPlan,
    status: request.status,
  },
  idempotencyKey: `commercial-request:${request.id}:platform-notification`,
});

export const createSqliteCommercialRequestStore = (db: RoomixDatabase = openRoomixDatabase()): CommercialRequestStore => {
  const getProperty = (context: AuthContext, propertyId: string) => {
    assertPropertyAccess(context, propertyId);
    const row = db
      .prepare(
        `SELECT id, tenant_id, organization_id, name
         FROM properties
         WHERE id = ? AND tenant_id = ? AND status = 'active' AND deleted_at IS NULL
         LIMIT 1`,
      )
      .get(propertyId, context.tenantId) as PropertyRow | undefined;
    if (!row) throw new SecurityError(404, "PROPERTY_NOT_FOUND");
    return row;
  };

  const createPlatformNotification = (request: CommercialRequestRecord, property: PropertyRow) => {
    const notification = buildNotification(request, property);
    db.prepare(
      `INSERT INTO communication_notifications (
        id, tenant_id, organization_id, property_id, reservation_id, event_type, source,
        title, summary, link_url, recipient_type, metadata_json, idempotency_key, created_at
      )
       VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(idempotency_key) DO NOTHING`,
    ).run(
      notification.id,
      notification.tenantId,
      notification.organizationId,
      notification.propertyId,
      notification.eventType,
      notification.source,
      notification.title,
      notification.summary,
      notification.linkUrl,
      notification.recipientType,
      JSON.stringify(notification.metadata),
      notification.idempotencyKey,
      nowIso(),
    );
  };

  return {
    async listForProperty(context, propertyId, limit = 50) {
      getProperty(context, propertyId);
      return (db
        .prepare(
          `SELECT *
           FROM commercial_requests
           WHERE property_id = ? AND tenant_id = ? AND deleted_at IS NULL
           ORDER BY created_at DESC
           LIMIT ?`,
        )
        .all(propertyId, context.tenantId, Math.max(1, Math.min(200, Math.round(limit)))) as CommercialRequestRow[]).map(fromRow);
    },
    async create(context, propertyId, input) {
      const property = getProperty(context, propertyId);
      const requestedModule = normalizeModule(input.requestedModule);
      const requestedPlan = cleanText(input.requestedPlan, 80) || null;
      const message = cleanText(input.message, 1000) || null;
      const sourcePage = cleanText(input.sourcePage, 160) || null;
      const existing = db
        .prepare(
          `SELECT *
           FROM commercial_requests
           WHERE property_id = ? AND tenant_id = ? AND requested_module = ?
             AND COALESCE(requested_plan, '') = COALESCE(?, '')
             AND status IN (${OPEN_STATUSES.map(() => "?").join(", ")})
             AND deleted_at IS NULL
           ORDER BY created_at DESC
           LIMIT 1`,
        )
        .get(property.id, property.tenant_id, requestedModule, requestedPlan, ...OPEN_STATUSES) as CommercialRequestRow | undefined;
      if (existing) return fromRow(existing);

      const id = `commercial-request-${crypto.randomUUID()}`;
      const createdAt = nowIso();
      db.prepare(
        `INSERT INTO commercial_requests (
          id, tenant_id, organization_id, property_id, requested_by_user_id, requested_module,
          requested_plan, status, message, source_page, created_at, updated_at
        )
         VALUES (?, ?, ?, ?, ?, ?, ?, 'requested', ?, ?, ?, ?)`,
      ).run(
        id,
        property.tenant_id,
        property.organization_id,
        property.id,
        context.actorUserId,
        requestedModule,
        requestedPlan,
        message,
        sourcePage,
        createdAt,
        createdAt,
      );
      const inserted = db.prepare("SELECT * FROM commercial_requests WHERE id = ?").get(id) as CommercialRequestRow;
      const request = fromRow(inserted);
      createPlatformNotification(request, property);
      return request;
    },
    async listPlatform(context, limit = 100) {
      assertSuperadmin(context);
      return (db
        .prepare(
          `SELECT *
           FROM commercial_requests
           WHERE deleted_at IS NULL
           ORDER BY created_at DESC
           LIMIT ?`,
        )
        .all(Math.max(1, Math.min(500, Math.round(limit)))) as CommercialRequestRow[]).map(fromRow);
    },
    async updatePlatform(context, requestId, input) {
      assertSuperadmin(context);
      const status = normalizeStatus(input.status, "in_review");
      const message = input.message === undefined ? undefined : cleanText(input.message, 1000) || null;
      const existing = db.prepare("SELECT * FROM commercial_requests WHERE id = ? AND deleted_at IS NULL").get(requestId) as CommercialRequestRow | undefined;
      if (!existing) throw new SecurityError(404, "COMMERCIAL_REQUEST_NOT_FOUND");
      db.prepare(
        `UPDATE commercial_requests
         SET status = ?, message = COALESCE(?, message), updated_at = ?
         WHERE id = ? AND deleted_at IS NULL`,
      ).run(status, message ?? null, nowIso(), requestId);
      const updated = db.prepare("SELECT * FROM commercial_requests WHERE id = ?").get(requestId) as CommercialRequestRow;
      return fromRow(updated);
    },
  };
};

export const createPostgresCommercialRequestStore = (pool: RoomixPostgresPool = openPostgresPool()): CommercialRequestStore => {
  const getProperty = async (context: AuthContext, propertyId: string) => {
    assertPropertyAccess(context, propertyId);
    const result = await pool.query<PropertyRow>(
      `SELECT id, tenant_id, organization_id, name
       FROM properties
       WHERE id = $1 AND tenant_id = $2 AND status = 'active' AND deleted_at IS NULL
       LIMIT 1`,
      [propertyId, context.tenantId],
    );
    const row = result.rows[0];
    if (!row) throw new SecurityError(404, "PROPERTY_NOT_FOUND");
    return row;
  };

  const createPlatformNotification = async (request: CommercialRequestRecord, property: PropertyRow) => {
    const notification = buildNotification(request, property);
    await pool.query(
      `INSERT INTO communication_notifications (
        id, tenant_id, organization_id, property_id, reservation_id, event_type, source,
        title, summary, link_url, recipient_type, metadata_json, idempotency_key, created_at
      )
       VALUES ($1, $2, $3, $4, NULL, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, now())
       ON CONFLICT(idempotency_key) DO NOTHING`,
      [
        notification.id,
        notification.tenantId,
        notification.organizationId,
        notification.propertyId,
        notification.eventType,
        notification.source,
        notification.title,
        notification.summary,
        notification.linkUrl,
        notification.recipientType,
        JSON.stringify(notification.metadata),
        notification.idempotencyKey,
      ],
    );
  };

  return {
    async listForProperty(context, propertyId, limit = 50) {
      await getProperty(context, propertyId);
      const result = await pool.query<CommercialRequestRow>(
        `SELECT *
         FROM commercial_requests
         WHERE property_id = $1 AND tenant_id = $2 AND deleted_at IS NULL
         ORDER BY created_at DESC
         LIMIT $3`,
        [propertyId, context.tenantId, Math.max(1, Math.min(200, Math.round(limit)))],
      );
      return result.rows.map(fromRow);
    },
    async create(context, propertyId, input) {
      const property = await getProperty(context, propertyId);
      const requestedModule = normalizeModule(input.requestedModule);
      const requestedPlan = cleanText(input.requestedPlan, 80) || null;
      const message = cleanText(input.message, 1000) || null;
      const sourcePage = cleanText(input.sourcePage, 160) || null;
      const existing = await pool.query<CommercialRequestRow>(
        `SELECT *
         FROM commercial_requests
         WHERE property_id = $1 AND tenant_id = $2 AND requested_module = $3
           AND COALESCE(requested_plan, '') = COALESCE($4, '')
           AND status = ANY($5::text[])
           AND deleted_at IS NULL
         ORDER BY created_at DESC
         LIMIT 1`,
        [property.id, property.tenant_id, requestedModule, requestedPlan, OPEN_STATUSES],
      );
      if (existing.rows[0]) return fromRow(existing.rows[0]);

      const id = `commercial-request-${crypto.randomUUID()}`;
      const result = await pool.query<CommercialRequestRow>(
        `INSERT INTO commercial_requests (
          id, tenant_id, organization_id, property_id, requested_by_user_id, requested_module,
          requested_plan, status, message, source_page
        )
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'requested', $8, $9)
         RETURNING *`,
        [id, property.tenant_id, property.organization_id, property.id, context.actorUserId, requestedModule, requestedPlan, message, sourcePage],
      );
      const request = fromRow(result.rows[0]);
      await createPlatformNotification(request, property);
      return request;
    },
    async listPlatform(context, limit = 100) {
      assertSuperadmin(context);
      const result = await pool.query<CommercialRequestRow>(
        `SELECT *
         FROM commercial_requests
         WHERE deleted_at IS NULL
         ORDER BY created_at DESC
         LIMIT $1`,
        [Math.max(1, Math.min(500, Math.round(limit)))],
      );
      return result.rows.map(fromRow);
    },
    async updatePlatform(context, requestId, input) {
      assertSuperadmin(context);
      const status = normalizeStatus(input.status, "in_review");
      const message = input.message === undefined ? undefined : cleanText(input.message, 1000) || null;
      const result = await pool.query<CommercialRequestRow>(
        `UPDATE commercial_requests
         SET status = $1,
             message = COALESCE($2, message),
             updated_at = now()
         WHERE id = $3 AND deleted_at IS NULL
         RETURNING *`,
        [status, message ?? null, requestId],
      );
      if (!result.rows[0]) throw new SecurityError(404, "COMMERCIAL_REQUEST_NOT_FOUND");
      return fromRow(result.rows[0]);
    },
  };
};

export const createConfiguredCommercialRequestStore = () =>
  getDatabaseProvider() === "postgres"
    ? createPostgresCommercialRequestStore()
    : createSqliteCommercialRequestStore();
