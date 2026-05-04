import crypto from "node:crypto";
import { sanitizeAuditDetails, SecurityError, type AuthContext } from "../security.ts";
import type { RoomixDatabase } from "./database.ts";

export type DbUser = {
  id: string;
  tenant_id: string;
  email: string;
  name: string;
  password_hash: string;
  security_role: string;
  status: string;
  session_version: number;
};

export type DbProperty = {
  id: string;
  tenant_id: string;
  organization_id: string;
  workspace_id: string;
  name: string;
  code: string;
  status: string;
};

export type PersistentAuditInput = {
  actorUserId?: string;
  actorRole?: string;
  tenantId?: string;
  organizationId?: string;
  propertyId?: string;
  eventType?: string;
  action: string;
  entityType: string;
  entityId?: string;
  severity?: "info" | "warning" | "error";
  metadata?: Record<string, unknown>;
  ip?: string;
  userAgent?: string;
};

export type ScopedPropertyContext = {
  tenantId: string;
  organizationId: string;
  workspaceId: string;
  propertyId: string;
};

export const getUserByEmail = (db: RoomixDatabase, tenantId: string, email: string) =>
  db
    .prepare(
      `SELECT * FROM users
       WHERE tenant_id = ? AND lower(email) = lower(?) AND status = 'active' AND deleted_at IS NULL
       LIMIT 1`,
    )
    .get(tenantId, email) as DbUser | undefined;

export const getPropertyById = (db: RoomixDatabase, propertyId: string) =>
  db
    .prepare(
      `SELECT * FROM properties
       WHERE id = ? AND status = 'active' AND deleted_at IS NULL
       LIMIT 1`,
    )
    .get(propertyId) as DbProperty | undefined;

export const getAllowedPropertyIdsForUser = (db: RoomixDatabase, userId: string) =>
  db
    .prepare(
      `SELECT property_id
       FROM user_property_access
       WHERE user_id = ? AND status = 'active' AND deleted_at IS NULL
       ORDER BY property_id ASC`,
    )
    .all(userId)
    .map((row) => String((row as { property_id: string }).property_id));

export const assertUserPropertyAccess = (
  db: RoomixDatabase,
  context: Pick<AuthContext, "actorUserId" | "tenantId" | "securityRole" | "allowedPropertyIds" | "canAccessAllProperties">,
  propertyId: string,
) => {
  if (!propertyId) throw new SecurityError(400, "PROPERTY_REQUIRED");
  const property = getPropertyById(db, propertyId);
  if (!property || property.tenant_id !== context.tenantId) {
    throw new SecurityError(404, "PROPERTY_NOT_FOUND");
  }
  if (context.canAccessAllProperties || context.securityRole === "SUPER_ADMIN_ROOMIX") {
    return property;
  }
  const membership = db
    .prepare(
      `SELECT id FROM user_property_access
       WHERE tenant_id = ? AND property_id = ? AND user_id = ? AND status = 'active' AND deleted_at IS NULL
       LIMIT 1`,
    )
    .get(context.tenantId, propertyId, context.actorUserId);
  if (!membership || !context.allowedPropertyIds.includes(propertyId)) {
    throw new SecurityError(403, "PROPERTY_FORBIDDEN");
  }
  return property;
};

export const getScopedPersistentPropertyContext = (
  db: RoomixDatabase,
  context: Pick<AuthContext, "actorUserId" | "tenantId" | "securityRole" | "allowedPropertyIds" | "canAccessAllProperties">,
  propertyId: string,
): ScopedPropertyContext => {
  const property = assertUserPropertyAccess(db, context, propertyId);
  return {
    tenantId: property.tenant_id,
    organizationId: property.organization_id,
    workspaceId: property.workspace_id,
    propertyId: property.id,
  };
};

export const resolveAllowedProperties = (db: RoomixDatabase, context: AuthContext) => {
  if (context.canAccessAllProperties) {
    return db
      .prepare(
        `SELECT id, tenant_id, organization_id, workspace_id, name, code, status
         FROM properties
         WHERE tenant_id = ? AND status = 'active' AND deleted_at IS NULL
         ORDER BY name ASC`,
      )
      .all(context.tenantId) as DbProperty[];
  }

  const ids = getAllowedPropertyIdsForUser(db, context.actorUserId).filter((propertyId) =>
    context.allowedPropertyIds.includes(propertyId),
  );
  if (ids.length === 0) return [];

  return ids
    .map((propertyId) => getPropertyById(db, propertyId))
    .filter((property): property is DbProperty => Boolean(property && property.tenant_id === context.tenantId));
};

export const recordPersistentAuditLog = (db: RoomixDatabase, input: PersistentAuditInput) => {
  const id = crypto.randomUUID();
  const sanitizedMetadata = sanitizeAuditDetails(input.metadata);
  const severity =
    input.severity ||
    (/dead_letter|failed|error|blocked/i.test(`${input.action} ${input.eventType || ""}`)
      ? "error"
      : /denied|forbidden|unauthenticated|expired|revoked|invalid|rejected/i.test(`${input.action} ${input.eventType || ""}`)
        ? "warning"
        : "info");
  db.prepare(
    `INSERT INTO audit_logs (
      id,
      tenant_id,
      organization_id,
      property_id,
      actor_user_id,
      actor_role,
      event_type,
      action,
      entity_type,
      entity_id,
      severity,
      metadata_json,
      ip,
      user_agent
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.tenantId || null,
    input.organizationId || null,
    input.propertyId || null,
    input.actorUserId || null,
    input.actorRole || null,
    input.eventType || input.action,
    input.action,
    input.entityType,
    input.entityId || null,
    severity,
    sanitizedMetadata ? JSON.stringify(sanitizedMetadata) : null,
    input.ip || null,
    input.userAgent || null,
  );
  return id;
};
