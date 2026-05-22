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
import { sanitizeAuditDetails, SecurityError, type AuthContext } from "../security.ts";

export const LGPD_REQUEST_TYPES = [
  "access_export",
  "correction",
  "anonymization",
  "deletion",
  "consent_revocation",
  "portability",
] as const;

export const LGPD_REQUEST_STATUSES = [
  "received",
  "reviewing",
  "approved",
  "rejected",
  "completed",
  "canceled",
] as const;

export const LGPD_REQUESTER_TYPES = ["guest", "saas_user", "property_owner", "internal"] as const;
export const LGPD_SUBJECT_TYPES = ["guest", "saas_user", "property", "reservation"] as const;
export const LGPD_EVENT_TYPES = ["created", "status_changed", "event_added", "rejected", "completed", "canceled"] as const;

export type LgpdRequestType = (typeof LGPD_REQUEST_TYPES)[number];
export type LgpdRequestStatus = (typeof LGPD_REQUEST_STATUSES)[number];
export type LgpdRequesterType = (typeof LGPD_REQUESTER_TYPES)[number];
export type LgpdSubjectType = (typeof LGPD_SUBJECT_TYPES)[number];
export type LgpdEventType = (typeof LGPD_EVENT_TYPES)[number];

export type LgpdRequestRecord = {
  id: string;
  tenantId: string;
  organizationId: string;
  propertyId: string | null;
  requestType: LgpdRequestType;
  status: LgpdRequestStatus;
  requesterType: LgpdRequesterType;
  requesterName: string | null;
  requesterEmail: string | null;
  requesterPhone: string | null;
  subjectType: LgpdSubjectType;
  subjectGuestId: string | null;
  subjectUserId: string | null;
  subjectReservationId: string | null;
  subjectEmailHash: string | null;
  subjectDocumentHash: string | null;
  description: string | null;
  legalBasisNotes: string | null;
  rejectionReason: string | null;
  dueAt: string | null;
  completedAt: string | null;
  createdByUserId: string | null;
  assignedToUserId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};

export type LgpdRequestEventRecord = {
  id: string;
  requestId: string;
  tenantId: string;
  organizationId: string;
  propertyId: string | null;
  eventType: LgpdEventType;
  fromStatus: LgpdRequestStatus | null;
  toStatus: LgpdRequestStatus | null;
  actorUserId: string | null;
  actorRole: string | null;
  note: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
};

export type LgpdRequestDetail = {
  request: LgpdRequestRecord;
  events: LgpdRequestEventRecord[];
};

export type CreateLgpdRequestInput = {
  requestType?: unknown;
  request_type?: unknown;
  requesterType?: unknown;
  requester_type?: unknown;
  requesterName?: unknown;
  requester_name?: unknown;
  requesterEmail?: unknown;
  requester_email?: unknown;
  requesterPhone?: unknown;
  requester_phone?: unknown;
  subjectType?: unknown;
  subject_type?: unknown;
  subjectGuestId?: unknown;
  subject_guest_id?: unknown;
  subjectUserId?: unknown;
  subject_user_id?: unknown;
  subjectReservationId?: unknown;
  subject_reservation_id?: unknown;
  subjectEmail?: unknown;
  subject_email?: unknown;
  subjectEmailHash?: unknown;
  subject_email_hash?: unknown;
  subjectDocument?: unknown;
  subject_document?: unknown;
  subjectDocumentHash?: unknown;
  subject_document_hash?: unknown;
  description?: unknown;
  legalBasisNotes?: unknown;
  legal_basis_notes?: unknown;
  dueAt?: unknown;
  due_at?: unknown;
  assignedToUserId?: unknown;
  assigned_to_user_id?: unknown;
  metadata?: unknown;
};

export type UpdateLgpdRequestStatusInput = {
  status?: unknown;
  note?: unknown;
  rejectionReason?: unknown;
  rejection_reason?: unknown;
  legalBasisNotes?: unknown;
  legal_basis_notes?: unknown;
  assignedToUserId?: unknown;
  assigned_to_user_id?: unknown;
  metadata?: unknown;
};

export type AddLgpdRequestEventInput = {
  eventType?: unknown;
  event_type?: unknown;
  note?: unknown;
  metadata?: unknown;
};

export type LgpdRequestListFilter = {
  status?: unknown;
  requestType?: unknown;
  limit?: unknown;
};

export type LgpdRequestStore = {
  provider: DatabaseProvider;
  close(): Promise<void>;
  createLgpdRequest(context: AuthContext, propertyId: string, input: CreateLgpdRequestInput): Promise<LgpdRequestDetail>;
  listLgpdRequests(context: AuthContext, propertyId: string, filter?: LgpdRequestListFilter): Promise<LgpdRequestRecord[]>;
  getLgpdRequest(context: AuthContext, propertyId: string, requestId: string): Promise<LgpdRequestDetail>;
  updateLgpdRequestStatus(
    context: AuthContext,
    propertyId: string,
    requestId: string,
    input: UpdateLgpdRequestStatusInput,
  ): Promise<LgpdRequestDetail>;
  addLgpdRequestEvent(
    context: AuthContext,
    propertyId: string,
    requestId: string,
    input: AddLgpdRequestEventInput,
  ): Promise<LgpdRequestDetail>;
  listPlatformLgpdRequests(context: AuthContext, filter?: LgpdRequestListFilter): Promise<LgpdRequestRecord[]>;
  getPlatformLgpdRequest(context: AuthContext, requestId: string): Promise<LgpdRequestDetail>;
  updatePlatformLgpdRequestStatus(
    context: AuthContext,
    requestId: string,
    input: UpdateLgpdRequestStatusInput,
  ): Promise<LgpdRequestDetail>;
};

type PropertyScopeRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
};

type LgpdRequestRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
  property_id: string | null;
  request_type: LgpdRequestType;
  status: LgpdRequestStatus;
  requester_type: LgpdRequesterType;
  requester_name: string | null;
  requester_email: string | null;
  requester_phone: string | null;
  subject_type: LgpdSubjectType;
  subject_guest_id: string | null;
  subject_user_id: string | null;
  subject_reservation_id: string | null;
  subject_email_hash: string | null;
  subject_document_hash: string | null;
  description: string | null;
  legal_basis_notes: string | null;
  rejection_reason: string | null;
  due_at: string | Date | null;
  completed_at: string | Date | null;
  created_by_user_id: string | null;
  assigned_to_user_id: string | null;
  metadata_json: string | Record<string, unknown> | null;
  created_at: string | Date;
  updated_at: string | Date;
};

type LgpdRequestEventRow = {
  id: string;
  request_id: string;
  tenant_id: string;
  organization_id: string;
  property_id: string | null;
  event_type: LgpdEventType;
  from_status: LgpdRequestStatus | null;
  to_status: LgpdRequestStatus | null;
  actor_user_id: string | null;
  actor_role: string | null;
  note: string | null;
  metadata_json: string | Record<string, unknown> | null;
  created_at: string | Date;
};

const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 50;
const HASH_RE = /^[a-f0-9]{64}$/i;

const nowIso = () => new Date().toISOString();

const toIsoString = (value: string | Date | null | undefined) =>
  value instanceof Date ? value.toISOString() : value ? new Date(value).toISOString() : null;

const cleanText = (value: unknown, max = 500) =>
  String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

const optionalText = (value: unknown, max = 500) => cleanText(value, max) || null;

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const parseJsonRecord = (value: string | Record<string, unknown> | null | undefined): Record<string, unknown> => {
  if (!value) return {};
  if (typeof value === "object") return value;
  try {
    const parsed = JSON.parse(value);
    return asRecord(parsed);
  } catch {
    return {};
  }
};

const sanitizeMetadata = (value: unknown) => {
  const sanitized = sanitizeAuditDetails(asRecord(value)) || {};
  const serialized = JSON.stringify(sanitized);
  if (serialized.length > 4000) {
    throw new SecurityError(400, "LGPD_METADATA_TOO_LARGE");
  }
  return sanitized;
};

const normalizeEnum = <T extends readonly string[]>(
  value: unknown,
  allowed: T,
  errorCode: string,
  fallback?: T[number],
): T[number] => {
  const normalized = cleanText(value || fallback, 80) as T[number];
  if (!allowed.includes(normalized)) throw new SecurityError(400, errorCode);
  return normalized;
};

const normalizeHash = (value: unknown, errorCode: string) => {
  const normalized = cleanText(value, 128).toLowerCase();
  if (!normalized) return null;
  if (!HASH_RE.test(normalized)) throw new SecurityError(400, errorCode);
  return normalized;
};

const hashIdentifier = (value: unknown, kind: "email" | "document") => {
  const normalized =
    kind === "email"
      ? cleanText(value, 320).toLowerCase()
      : cleanText(value, 120).toLowerCase().replace(/[\s.\-/]/g, "");
  if (!normalized) return null;
  return crypto.createHash("sha256").update(normalized).digest("hex");
};

const normalizeOptionalDate = (value: unknown, errorCode: string) => {
  const raw = cleanText(value, 80);
  if (!raw) return null;
  const date = new Date(raw);
  if (!Number.isFinite(date.getTime())) throw new SecurityError(400, errorCode);
  return date.toISOString();
};

const normalizeLimit = (value: unknown) => {
  const parsed = Number(value || DEFAULT_LIMIT);
  if (!Number.isFinite(parsed)) return DEFAULT_LIMIT;
  return Math.max(1, Math.min(MAX_LIMIT, Math.round(parsed)));
};

const assertSuperadmin = (context: AuthContext) => {
  if (context.securityRole !== "SUPER_ADMIN_ROOMIX") throw new SecurityError(403, "SUPERADMIN_REQUIRED");
};

const assertPropertyAccess = (context: AuthContext, propertyId: string) => {
  if (!propertyId) throw new SecurityError(400, "PROPERTY_REQUIRED");
  if (context.securityRole === "SUPER_ADMIN_ROOMIX" || context.canAccessAllProperties) return;
  if (!context.allowedPropertyIds.includes(propertyId)) throw new SecurityError(403, "PROPERTY_FORBIDDEN");
};

const fromRequestRow = (row: LgpdRequestRow): LgpdRequestRecord => ({
  id: row.id,
  tenantId: row.tenant_id,
  organizationId: row.organization_id,
  propertyId: row.property_id || null,
  requestType: row.request_type,
  status: row.status,
  requesterType: row.requester_type,
  requesterName: row.requester_name || null,
  requesterEmail: row.requester_email || null,
  requesterPhone: row.requester_phone || null,
  subjectType: row.subject_type,
  subjectGuestId: row.subject_guest_id || null,
  subjectUserId: row.subject_user_id || null,
  subjectReservationId: row.subject_reservation_id || null,
  subjectEmailHash: row.subject_email_hash || null,
  subjectDocumentHash: row.subject_document_hash || null,
  description: row.description || null,
  legalBasisNotes: row.legal_basis_notes || null,
  rejectionReason: row.rejection_reason || null,
  dueAt: toIsoString(row.due_at),
  completedAt: toIsoString(row.completed_at),
  createdByUserId: row.created_by_user_id || null,
  assignedToUserId: row.assigned_to_user_id || null,
  metadata: parseJsonRecord(row.metadata_json),
  createdAt: toIsoString(row.created_at) || nowIso(),
  updatedAt: toIsoString(row.updated_at) || nowIso(),
});

const fromEventRow = (row: LgpdRequestEventRow): LgpdRequestEventRecord => ({
  id: row.id,
  requestId: row.request_id,
  tenantId: row.tenant_id,
  organizationId: row.organization_id,
  propertyId: row.property_id || null,
  eventType: row.event_type,
  fromStatus: row.from_status || null,
  toStatus: row.to_status || null,
  actorUserId: row.actor_user_id || null,
  actorRole: row.actor_role || null,
  note: row.note || null,
  metadata: parseJsonRecord(row.metadata_json),
  createdAt: toIsoString(row.created_at) || nowIso(),
});

const buildCreatePayload = (context: AuthContext, property: PropertyScopeRow, input: CreateLgpdRequestInput) => {
  const requestType = normalizeEnum(
    input.requestType ?? input.request_type,
    LGPD_REQUEST_TYPES,
    "LGPD_REQUEST_TYPE_INVALID",
  ) as LgpdRequestType;
  const requesterType = normalizeEnum(
    input.requesterType ?? input.requester_type,
    LGPD_REQUESTER_TYPES,
    "LGPD_REQUESTER_TYPE_INVALID",
  ) as LgpdRequesterType;
  const subjectType = normalizeEnum(
    input.subjectType ?? input.subject_type,
    LGPD_SUBJECT_TYPES,
    "LGPD_SUBJECT_TYPE_INVALID",
  ) as LgpdSubjectType;
  const subjectEmail =
    hashIdentifier(input.subjectEmail ?? input.subject_email, "email") ||
    normalizeHash(input.subjectEmailHash ?? input.subject_email_hash, "LGPD_SUBJECT_EMAIL_HASH_INVALID");
  const subjectDocument =
    hashIdentifier(input.subjectDocument ?? input.subject_document, "document") ||
    normalizeHash(input.subjectDocumentHash ?? input.subject_document_hash, "LGPD_SUBJECT_DOCUMENT_HASH_INVALID");

  return {
    id: `lgpd-request-${crypto.randomUUID()}`,
    tenantId: property.tenant_id,
    organizationId: property.organization_id,
    propertyId: property.id,
    requestType,
    status: "received" as LgpdRequestStatus,
    requesterType,
    requesterName: optionalText(input.requesterName ?? input.requester_name, 160),
    requesterEmail: optionalText(input.requesterEmail ?? input.requester_email, 320),
    requesterPhone: optionalText(input.requesterPhone ?? input.requester_phone, 80),
    subjectType,
    subjectGuestId: optionalText(input.subjectGuestId ?? input.subject_guest_id, 120),
    subjectUserId: optionalText(input.subjectUserId ?? input.subject_user_id, 120),
    subjectReservationId: optionalText(input.subjectReservationId ?? input.subject_reservation_id, 120),
    subjectEmailHash: subjectEmail,
    subjectDocumentHash: subjectDocument,
    description: optionalText(input.description, 2000),
    legalBasisNotes: optionalText(input.legalBasisNotes ?? input.legal_basis_notes, 2000),
    dueAt: normalizeOptionalDate(input.dueAt ?? input.due_at, "LGPD_DUE_AT_INVALID"),
    createdByUserId: context.actorUserId,
    assignedToUserId: optionalText(input.assignedToUserId ?? input.assigned_to_user_id, 120),
    metadata: sanitizeMetadata(input.metadata),
  };
};

const buildStatusPayload = (input: UpdateLgpdRequestStatusInput) => {
  const status = normalizeEnum(input.status, LGPD_REQUEST_STATUSES, "LGPD_STATUS_INVALID") as LgpdRequestStatus;
  return {
    status,
    note: optionalText(input.note, 1000),
    rejectionReason: optionalText(input.rejectionReason ?? input.rejection_reason, 1200),
    legalBasisNotes:
      input.legalBasisNotes === undefined && input.legal_basis_notes === undefined
        ? undefined
        : optionalText(input.legalBasisNotes ?? input.legal_basis_notes, 2000),
    assignedToUserId:
      input.assignedToUserId === undefined && input.assigned_to_user_id === undefined
        ? undefined
        : optionalText(input.assignedToUserId ?? input.assigned_to_user_id, 120),
    completedAt: status === "completed" ? nowIso() : null,
    eventType:
      status === "rejected" || status === "completed" || status === "canceled"
        ? (status as LgpdEventType)
        : ("status_changed" as LgpdEventType),
    metadata: sanitizeMetadata(input.metadata),
  };
};

const buildEventPayload = (input: AddLgpdRequestEventInput) => ({
  eventType: normalizeEnum(
    input.eventType ?? input.event_type,
    LGPD_EVENT_TYPES,
    "LGPD_EVENT_TYPE_INVALID",
    "event_added",
  ) as LgpdEventType,
  note: optionalText(input.note, 1000),
  metadata: sanitizeMetadata(input.metadata),
});

export const createSqliteLgpdRequestStore = (db: RoomixDatabase = openRoomixDatabase()): LgpdRequestStore => {
  const getProperty = (context: AuthContext, propertyId: string) => {
    assertPropertyAccess(context, propertyId);
    const row = db
      .prepare(
        `SELECT id, tenant_id, organization_id
         FROM properties
         WHERE id = ? AND tenant_id = ? AND status = 'active' AND deleted_at IS NULL
         LIMIT 1`,
      )
      .get(propertyId, context.tenantId) as PropertyScopeRow | undefined;
    if (!row) throw new SecurityError(404, "PROPERTY_NOT_FOUND");
    return row;
  };

  const assertSubjectScope = (property: PropertyScopeRow, payload: ReturnType<typeof buildCreatePayload>) => {
    if (payload.subjectGuestId) {
      const guest = db
        .prepare("SELECT id FROM guests WHERE id = ? AND tenant_id = ? AND property_id = ? AND deleted_at IS NULL LIMIT 1")
        .get(payload.subjectGuestId, property.tenant_id, property.id);
      if (!guest) throw new SecurityError(400, "LGPD_SUBJECT_GUEST_NOT_FOUND");
    }
    if (payload.subjectReservationId) {
      const reservation = db
        .prepare("SELECT id FROM reservations WHERE id = ? AND tenant_id = ? AND property_id = ? AND deleted_at IS NULL LIMIT 1")
        .get(payload.subjectReservationId, property.tenant_id, property.id);
      if (!reservation) throw new SecurityError(400, "LGPD_SUBJECT_RESERVATION_NOT_FOUND");
    }
    if (payload.subjectUserId) {
      assertScopedUser(property, payload.subjectUserId, "LGPD_SUBJECT_USER_NOT_FOUND");
    }
  };

  const assertScopedUser = (property: PropertyScopeRow, userId: string | null | undefined, errorCode: string) => {
    if (!userId) return;
    const user = db
      .prepare(
        `SELECT u.id
         FROM users u
         LEFT JOIN user_property_access upa
           ON upa.user_id = u.id AND upa.property_id = ? AND upa.status = 'active' AND upa.deleted_at IS NULL
         WHERE u.id = ? AND u.tenant_id = ? AND u.deleted_at IS NULL
           AND (upa.id IS NOT NULL OR u.security_role = 'SUPER_ADMIN_ROOMIX')
         LIMIT 1`,
      )
      .get(property.id, userId, property.tenant_id);
    if (!user) throw new SecurityError(400, errorCode);
  };

  const listEvents = (requestId: string) =>
    (db
      .prepare("SELECT * FROM lgpd_request_events WHERE request_id = ? ORDER BY created_at ASC")
      .all(requestId) as LgpdRequestEventRow[]).map(fromEventRow);

  const getPropertyRequest = (context: AuthContext, propertyId: string, requestId: string) => {
    getProperty(context, propertyId);
    const row = db
      .prepare(
        `SELECT *
         FROM lgpd_requests
         WHERE id = ? AND tenant_id = ? AND property_id = ? AND deleted_at IS NULL
         LIMIT 1`,
      )
      .get(requestId, context.tenantId, propertyId) as LgpdRequestRow | undefined;
    if (!row) throw new SecurityError(404, "LGPD_REQUEST_NOT_FOUND");
    return row;
  };

  const getPlatformRequestRow = (context: AuthContext, requestId: string) => {
    assertSuperadmin(context);
    const row = db
      .prepare("SELECT * FROM lgpd_requests WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL LIMIT 1")
      .get(requestId, context.tenantId) as LgpdRequestRow | undefined;
    if (!row) throw new SecurityError(404, "LGPD_REQUEST_NOT_FOUND");
    return row;
  };

  const addEvent = (
    request: Pick<LgpdRequestRow, "id" | "tenant_id" | "organization_id" | "property_id" | "status">,
    context: AuthContext,
    input: {
      eventType: LgpdEventType;
      fromStatus?: LgpdRequestStatus | null;
      toStatus?: LgpdRequestStatus | null;
      note?: string | null;
      metadata?: Record<string, unknown>;
    },
  ) => {
    const id = `lgpd-event-${crypto.randomUUID()}`;
    db.prepare(
      `INSERT INTO lgpd_request_events (
        id, request_id, tenant_id, organization_id, property_id, event_type, from_status, to_status,
        actor_user_id, actor_role, note, metadata_json, created_at
      )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      request.id,
      request.tenant_id,
      request.organization_id,
      request.property_id,
      input.eventType,
      input.fromStatus || null,
      input.toStatus || null,
      context.actorUserId,
      context.securityRole,
      input.note || null,
      JSON.stringify(input.metadata || {}),
      nowIso(),
    );
  };

  return {
    provider: "sqlite",
    async close() {
      db.close();
    },
    async createLgpdRequest(context, propertyId, input) {
      const property = getProperty(context, propertyId);
      const payload = buildCreatePayload(context, property, input);
      assertSubjectScope(property, payload);
      assertScopedUser(property, payload.assignedToUserId, "LGPD_ASSIGNED_USER_NOT_FOUND");
      db.exec("BEGIN;");
      try {
        db.prepare(
          `INSERT INTO lgpd_requests (
            id, tenant_id, organization_id, property_id, request_type, status, requester_type,
            requester_name, requester_email, requester_phone, subject_type, subject_guest_id,
            subject_user_id, subject_reservation_id, subject_email_hash, subject_document_hash,
            description, legal_basis_notes, due_at, created_by_user_id, assigned_to_user_id,
            metadata_json, created_at, updated_at
          )
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          payload.id,
          payload.tenantId,
          payload.organizationId,
          payload.propertyId,
          payload.requestType,
          payload.status,
          payload.requesterType,
          payload.requesterName,
          payload.requesterEmail,
          payload.requesterPhone,
          payload.subjectType,
          payload.subjectGuestId,
          payload.subjectUserId,
          payload.subjectReservationId,
          payload.subjectEmailHash,
          payload.subjectDocumentHash,
          payload.description,
          payload.legalBasisNotes,
          payload.dueAt,
          payload.createdByUserId,
          payload.assignedToUserId,
          JSON.stringify(payload.metadata),
          nowIso(),
          nowIso(),
        );
        addEvent(
          {
            id: payload.id,
            tenant_id: payload.tenantId,
            organization_id: payload.organizationId,
            property_id: payload.propertyId,
            status: payload.status,
          },
          context,
          {
            eventType: "created",
            toStatus: payload.status,
            metadata: { requestType: payload.requestType, subjectType: payload.subjectType },
          },
        );
        db.exec("COMMIT;");
      } catch (error) {
        db.exec("ROLLBACK;");
        throw error;
      }
      return this.getLgpdRequest(context, propertyId, payload.id);
    },
    async listLgpdRequests(context, propertyId, filter = {}) {
      getProperty(context, propertyId);
      const status = filter.status ? normalizeEnum(filter.status, LGPD_REQUEST_STATUSES, "LGPD_STATUS_INVALID") : null;
      const requestType = filter.requestType
        ? normalizeEnum(filter.requestType, LGPD_REQUEST_TYPES, "LGPD_REQUEST_TYPE_INVALID")
        : null;
      return (db
        .prepare(
          `SELECT *
           FROM lgpd_requests
           WHERE tenant_id = ? AND property_id = ? AND deleted_at IS NULL
             AND (? IS NULL OR status = ?)
             AND (? IS NULL OR request_type = ?)
           ORDER BY created_at DESC
           LIMIT ?`,
        )
        .all(context.tenantId, propertyId, status, status, requestType, requestType, normalizeLimit(filter.limit)) as LgpdRequestRow[])
        .map(fromRequestRow);
    },
    async getLgpdRequest(context, propertyId, requestId) {
      const request = fromRequestRow(getPropertyRequest(context, propertyId, requestId));
      return { request, events: listEvents(request.id) };
    },
    async updateLgpdRequestStatus(context, propertyId, requestId, input) {
      const existing = getPropertyRequest(context, propertyId, requestId);
      const payload = buildStatusPayload(input);
      if (payload.assignedToUserId) {
        assertScopedUser(
          {
            id: existing.property_id || propertyId,
            tenant_id: existing.tenant_id,
            organization_id: existing.organization_id,
          },
          payload.assignedToUserId,
          "LGPD_ASSIGNED_USER_NOT_FOUND",
        );
      }
      db.exec("BEGIN;");
      try {
        db.prepare(
          `UPDATE lgpd_requests
           SET status = ?,
               rejection_reason = CASE WHEN ? IS NULL THEN rejection_reason ELSE ? END,
               legal_basis_notes = CASE WHEN ? IS NULL THEN legal_basis_notes ELSE ? END,
               assigned_to_user_id = CASE WHEN ? IS NULL THEN assigned_to_user_id ELSE ? END,
               completed_at = CASE WHEN ? IS NULL THEN completed_at ELSE ? END,
               metadata_json = ?,
               updated_at = ?
           WHERE id = ? AND tenant_id = ? AND property_id = ? AND deleted_at IS NULL`,
        ).run(
          payload.status,
          payload.rejectionReason ?? null,
          payload.rejectionReason ?? null,
          payload.legalBasisNotes ?? null,
          payload.legalBasisNotes ?? null,
          payload.assignedToUserId ?? null,
          payload.assignedToUserId ?? null,
          payload.completedAt,
          payload.completedAt,
          JSON.stringify(payload.metadata),
          nowIso(),
          requestId,
          context.tenantId,
          propertyId,
        );
        addEvent(existing, context, {
          eventType: payload.eventType,
          fromStatus: existing.status,
          toStatus: payload.status,
          note: payload.note || payload.rejectionReason,
          metadata: payload.metadata,
        });
        db.exec("COMMIT;");
      } catch (error) {
        db.exec("ROLLBACK;");
        throw error;
      }
      return this.getLgpdRequest(context, propertyId, requestId);
    },
    async addLgpdRequestEvent(context, propertyId, requestId, input) {
      const existing = getPropertyRequest(context, propertyId, requestId);
      const payload = buildEventPayload(input);
      addEvent(existing, context, {
        eventType: payload.eventType,
        fromStatus: existing.status,
        toStatus: existing.status,
        note: payload.note,
        metadata: payload.metadata,
      });
      return this.getLgpdRequest(context, propertyId, requestId);
    },
    async listPlatformLgpdRequests(context, filter = {}) {
      assertSuperadmin(context);
      const status = filter.status ? normalizeEnum(filter.status, LGPD_REQUEST_STATUSES, "LGPD_STATUS_INVALID") : null;
      const requestType = filter.requestType
        ? normalizeEnum(filter.requestType, LGPD_REQUEST_TYPES, "LGPD_REQUEST_TYPE_INVALID")
        : null;
      return (db
        .prepare(
          `SELECT *
           FROM lgpd_requests
           WHERE tenant_id = ? AND deleted_at IS NULL
             AND (? IS NULL OR status = ?)
             AND (? IS NULL OR request_type = ?)
           ORDER BY created_at DESC
           LIMIT ?`,
        )
        .all(context.tenantId, status, status, requestType, requestType, normalizeLimit(filter.limit)) as LgpdRequestRow[])
        .map(fromRequestRow);
    },
    async getPlatformLgpdRequest(context, requestId) {
      const request = fromRequestRow(getPlatformRequestRow(context, requestId));
      return { request, events: listEvents(request.id) };
    },
    async updatePlatformLgpdRequestStatus(context, requestId, input) {
      const existing = getPlatformRequestRow(context, requestId);
      return this.updateLgpdRequestStatus(context, existing.property_id || "", requestId, input);
    },
  };
};

export const createPostgresLgpdRequestStore = (pool: RoomixPostgresPool = openPostgresPool()): LgpdRequestStore => {
  const getProperty = async (context: AuthContext, propertyId: string) => {
    assertPropertyAccess(context, propertyId);
    const result = await pool.query<PropertyScopeRow>(
      `SELECT id, tenant_id, organization_id
       FROM properties
       WHERE id = $1 AND tenant_id = $2 AND status = 'active' AND deleted_at IS NULL
       LIMIT 1`,
      [propertyId, context.tenantId],
    );
    const row = result.rows[0];
    if (!row) throw new SecurityError(404, "PROPERTY_NOT_FOUND");
    return row;
  };

  const assertSubjectScope = async (property: PropertyScopeRow, payload: ReturnType<typeof buildCreatePayload>) => {
    if (payload.subjectGuestId) {
      const result = await pool.query<{ id: string }>(
        "SELECT id FROM guests WHERE id = $1 AND tenant_id = $2 AND property_id = $3 AND deleted_at IS NULL LIMIT 1",
        [payload.subjectGuestId, property.tenant_id, property.id],
      );
      if (!result.rows[0]) throw new SecurityError(400, "LGPD_SUBJECT_GUEST_NOT_FOUND");
    }
    if (payload.subjectReservationId) {
      const result = await pool.query<{ id: string }>(
        "SELECT id FROM reservations WHERE id = $1 AND tenant_id = $2 AND property_id = $3 AND deleted_at IS NULL LIMIT 1",
        [payload.subjectReservationId, property.tenant_id, property.id],
      );
      if (!result.rows[0]) throw new SecurityError(400, "LGPD_SUBJECT_RESERVATION_NOT_FOUND");
    }
    if (payload.subjectUserId) {
      await assertScopedUser(property, payload.subjectUserId, "LGPD_SUBJECT_USER_NOT_FOUND");
    }
  };

  const assertScopedUser = async (property: PropertyScopeRow, userId: string | null | undefined, errorCode: string) => {
    if (!userId) return;
    const result = await pool.query<{ id: string }>(
      `SELECT u.id
       FROM users u
       LEFT JOIN user_property_access upa
         ON upa.user_id = u.id AND upa.property_id = $1 AND upa.status = 'active' AND upa.deleted_at IS NULL
       WHERE u.id = $2 AND u.tenant_id = $3 AND u.deleted_at IS NULL
         AND (upa.id IS NOT NULL OR u.security_role = 'SUPER_ADMIN_ROOMIX')
       LIMIT 1`,
      [property.id, userId, property.tenant_id],
    );
    if (!result.rows[0]) throw new SecurityError(400, errorCode);
  };

  const listEvents = async (requestId: string) => {
    const result = await pool.query<LgpdRequestEventRow>(
      "SELECT * FROM lgpd_request_events WHERE request_id = $1 ORDER BY created_at ASC",
      [requestId],
    );
    return result.rows.map(fromEventRow);
  };

  const getPropertyRequest = async (context: AuthContext, propertyId: string, requestId: string) => {
    await getProperty(context, propertyId);
    const result = await pool.query<LgpdRequestRow>(
      `SELECT *
       FROM lgpd_requests
       WHERE id = $1 AND tenant_id = $2 AND property_id = $3 AND deleted_at IS NULL
       LIMIT 1`,
      [requestId, context.tenantId, propertyId],
    );
    const row = result.rows[0];
    if (!row) throw new SecurityError(404, "LGPD_REQUEST_NOT_FOUND");
    return row;
  };

  const getPlatformRequestRow = async (context: AuthContext, requestId: string) => {
    assertSuperadmin(context);
    const result = await pool.query<LgpdRequestRow>(
      "SELECT * FROM lgpd_requests WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL LIMIT 1",
      [requestId, context.tenantId],
    );
    const row = result.rows[0];
    if (!row) throw new SecurityError(404, "LGPD_REQUEST_NOT_FOUND");
    return row;
  };

  const addEvent = async (
    client: Pick<RoomixPostgresPool, "query">,
    request: Pick<LgpdRequestRow, "id" | "tenant_id" | "organization_id" | "property_id" | "status">,
    context: AuthContext,
    input: {
      eventType: LgpdEventType;
      fromStatus?: LgpdRequestStatus | null;
      toStatus?: LgpdRequestStatus | null;
      note?: string | null;
      metadata?: Record<string, unknown>;
    },
  ) => {
    await client.query(
      `INSERT INTO lgpd_request_events (
        id, request_id, tenant_id, organization_id, property_id, event_type, from_status, to_status,
        actor_user_id, actor_role, note, metadata_json
      )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb)`,
      [
        `lgpd-event-${crypto.randomUUID()}`,
        request.id,
        request.tenant_id,
        request.organization_id,
        request.property_id,
        input.eventType,
        input.fromStatus || null,
        input.toStatus || null,
        context.actorUserId,
        context.securityRole,
        input.note || null,
        JSON.stringify(input.metadata || {}),
      ],
    );
  };

  return {
    provider: "postgres",
    async close() {
      await closePostgresPool(pool);
    },
    async createLgpdRequest(context, propertyId, input) {
      const property = await getProperty(context, propertyId);
      const payload = buildCreatePayload(context, property, input);
      await assertSubjectScope(property, payload);
      await assertScopedUser(property, payload.assignedToUserId, "LGPD_ASSIGNED_USER_NOT_FOUND");
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          `INSERT INTO lgpd_requests (
            id, tenant_id, organization_id, property_id, request_type, status, requester_type,
            requester_name, requester_email, requester_phone, subject_type, subject_guest_id,
            subject_user_id, subject_reservation_id, subject_email_hash, subject_document_hash,
            description, legal_basis_notes, due_at, created_by_user_id, assigned_to_user_id,
            metadata_json
          )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22::jsonb)`,
          [
            payload.id,
            payload.tenantId,
            payload.organizationId,
            payload.propertyId,
            payload.requestType,
            payload.status,
            payload.requesterType,
            payload.requesterName,
            payload.requesterEmail,
            payload.requesterPhone,
            payload.subjectType,
            payload.subjectGuestId,
            payload.subjectUserId,
            payload.subjectReservationId,
            payload.subjectEmailHash,
            payload.subjectDocumentHash,
            payload.description,
            payload.legalBasisNotes,
            payload.dueAt,
            payload.createdByUserId,
            payload.assignedToUserId,
            JSON.stringify(payload.metadata),
          ],
        );
        await addEvent(
          client,
          {
            id: payload.id,
            tenant_id: payload.tenantId,
            organization_id: payload.organizationId,
            property_id: payload.propertyId,
            status: payload.status,
          },
          context,
          {
            eventType: "created",
            toStatus: payload.status,
            metadata: { requestType: payload.requestType, subjectType: payload.subjectType },
          },
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
      return this.getLgpdRequest(context, propertyId, payload.id);
    },
    async listLgpdRequests(context, propertyId, filter = {}) {
      await getProperty(context, propertyId);
      const status = filter.status ? normalizeEnum(filter.status, LGPD_REQUEST_STATUSES, "LGPD_STATUS_INVALID") : null;
      const requestType = filter.requestType
        ? normalizeEnum(filter.requestType, LGPD_REQUEST_TYPES, "LGPD_REQUEST_TYPE_INVALID")
        : null;
      const result = await pool.query<LgpdRequestRow>(
        `SELECT *
         FROM lgpd_requests
         WHERE tenant_id = $1 AND property_id = $2 AND deleted_at IS NULL
           AND ($3::text IS NULL OR status = $3)
           AND ($4::text IS NULL OR request_type = $4)
         ORDER BY created_at DESC
         LIMIT $5`,
        [context.tenantId, propertyId, status, requestType, normalizeLimit(filter.limit)],
      );
      return result.rows.map(fromRequestRow);
    },
    async getLgpdRequest(context, propertyId, requestId) {
      const request = fromRequestRow(await getPropertyRequest(context, propertyId, requestId));
      return { request, events: await listEvents(request.id) };
    },
    async updateLgpdRequestStatus(context, propertyId, requestId, input) {
      const existing = await getPropertyRequest(context, propertyId, requestId);
      const payload = buildStatusPayload(input);
      if (payload.assignedToUserId) {
        await assertScopedUser(
          {
            id: existing.property_id || propertyId,
            tenant_id: existing.tenant_id,
            organization_id: existing.organization_id,
          },
          payload.assignedToUserId,
          "LGPD_ASSIGNED_USER_NOT_FOUND",
        );
      }
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          `UPDATE lgpd_requests
           SET status = $1,
               rejection_reason = COALESCE($2, rejection_reason),
               legal_basis_notes = COALESCE($3, legal_basis_notes),
               assigned_to_user_id = COALESCE($4, assigned_to_user_id),
               completed_at = COALESCE($5, completed_at),
               metadata_json = $6::jsonb,
               updated_at = now()
           WHERE id = $7 AND tenant_id = $8 AND property_id = $9 AND deleted_at IS NULL`,
          [
            payload.status,
            payload.rejectionReason,
            payload.legalBasisNotes,
            payload.assignedToUserId,
            payload.completedAt,
            JSON.stringify(payload.metadata),
            requestId,
            context.tenantId,
            propertyId,
          ],
        );
        await addEvent(client, existing, context, {
          eventType: payload.eventType,
          fromStatus: existing.status,
          toStatus: payload.status,
          note: payload.note || payload.rejectionReason,
          metadata: payload.metadata,
        });
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
      return this.getLgpdRequest(context, propertyId, requestId);
    },
    async addLgpdRequestEvent(context, propertyId, requestId, input) {
      const existing = await getPropertyRequest(context, propertyId, requestId);
      const payload = buildEventPayload(input);
      await addEvent(pool, existing, context, {
        eventType: payload.eventType,
        fromStatus: existing.status,
        toStatus: existing.status,
        note: payload.note,
        metadata: payload.metadata,
      });
      return this.getLgpdRequest(context, propertyId, requestId);
    },
    async listPlatformLgpdRequests(context, filter = {}) {
      assertSuperadmin(context);
      const status = filter.status ? normalizeEnum(filter.status, LGPD_REQUEST_STATUSES, "LGPD_STATUS_INVALID") : null;
      const requestType = filter.requestType
        ? normalizeEnum(filter.requestType, LGPD_REQUEST_TYPES, "LGPD_REQUEST_TYPE_INVALID")
        : null;
      const result = await pool.query<LgpdRequestRow>(
        `SELECT *
         FROM lgpd_requests
         WHERE tenant_id = $1 AND deleted_at IS NULL
           AND ($2::text IS NULL OR status = $2)
           AND ($3::text IS NULL OR request_type = $3)
         ORDER BY created_at DESC
         LIMIT $4`,
        [context.tenantId, status, requestType, normalizeLimit(filter.limit)],
      );
      return result.rows.map(fromRequestRow);
    },
    async getPlatformLgpdRequest(context, requestId) {
      const request = fromRequestRow(await getPlatformRequestRow(context, requestId));
      return { request, events: await listEvents(request.id) };
    },
    async updatePlatformLgpdRequestStatus(context, requestId, input) {
      const existing = await getPlatformRequestRow(context, requestId);
      return this.updateLgpdRequestStatus(context, existing.property_id || "", requestId, input);
    },
  };
};

export const createConfiguredLgpdRequestStore = () =>
  getDatabaseProvider() === "postgres" ? createPostgresLgpdRequestStore() : createSqliteLgpdRequestStore();
