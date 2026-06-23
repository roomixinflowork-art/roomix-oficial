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
import {
  normalizeAccountType,
  normalizeAuthEmail,
  SecurityError,
  toSecurityRole,
  type AccountType,
  type AuthContext,
  type SecurityRole,
} from "../security.ts";

export type InternalAccountType = Extract<AccountType, "OWNER" | "SUPER_ADMIN" | "EMPLOYEE">;
export type InternalUserStatus = "invited" | "active" | "suspended" | "revoked";

export type InternalUserRecord = {
  id: string;
  email: string;
  name: string;
  accountType: InternalAccountType;
  securityRole: SecurityRole;
  status: InternalUserStatus;
  sessionVersion: number;
  createdAt: string;
  updatedAt: string;
  isSelf: boolean;
  propertyIds: string[];
};

export type PendingInternalInvite = {
  id: string;
  email: string;
  name: string;
  accountType: InternalAccountType;
  securityRole: SecurityRole;
  createdAt: string;
  updatedAt: string;
};

export type InternalUserSnapshot = {
  id: string;
  email: string;
  name: string;
  accountType: InternalAccountType;
  securityRole: SecurityRole;
  status: InternalUserStatus;
  propertyIds: string[];
};

export type InternalUserAuditEntry = {
  id: string;
  action: string;
  eventType: string;
  severity: "info" | "warning" | "error";
  actorUserId?: string;
  actorRole?: string;
  metadata: Record<string, unknown>;
  createdAt: string;
};

export type CreateInternalUserInput = {
  email?: string;
  name?: string;
  accountType?: string;
  securityRole?: string;
  propertyIds?: string[];
};

export type UpdateInternalUserRoleInput = {
  accountType?: string;
  securityRole?: string;
  propertyIds?: string[];
};

export type InternalUserMutationResult = {
  user: InternalUserRecord;
  before: InternalUserSnapshot | null;
  after: InternalUserSnapshot;
  sessionsRevoked: boolean;
};

export type InternalUsersStore = {
  provider: DatabaseProvider;
  close(): Promise<void>;
  listMembers(context: AuthContext): Promise<{ members: InternalUserRecord[]; activeCount: number }>;
  listInvites(context: AuthContext): Promise<{ invites: PendingInternalInvite[] }>;
  createInvite(context: AuthContext, input: CreateInternalUserInput): Promise<InternalUserMutationResult>;
  updateRole(context: AuthContext, userId: string, input: UpdateInternalUserRoleInput): Promise<InternalUserMutationResult>;
  suspend(context: AuthContext, userId: string): Promise<InternalUserMutationResult>;
  reactivate(context: AuthContext, userId: string): Promise<InternalUserMutationResult>;
  revoke(context: AuthContext, userId: string): Promise<InternalUserMutationResult>;
  listAudit(context: AuthContext, userId: string, limit?: number): Promise<InternalUserAuditEntry[]>;
};

type InternalUserRow = {
  id: string;
  tenant_id: string;
  email: string;
  name: string;
  password_hash: string;
  security_role: string;
  account_type?: string | null;
  status: string;
  session_version: number;
  created_at: string | Date;
  updated_at: string | Date;
};

type AuditRow = {
  id: string;
  actor_user_id?: string | null;
  actor_role?: string | null;
  event_type?: string | null;
  action: string;
  severity?: string | null;
  metadata_json?: unknown;
  created_at: string | Date;
};

const INTERNAL_ACCOUNT_TYPES: readonly InternalAccountType[] = ["OWNER", "SUPER_ADMIN", "EMPLOYEE"];
const ELEVATED_INTERNAL_TYPES = new Set<InternalAccountType>(["OWNER", "SUPER_ADMIN"]);
const EMPLOYEE_SECURITY_ROLES = new Set<SecurityRole>([
  "TENANT_OWNER",
  "PROPERTY_ADMIN",
  "MANAGER",
  "FRONT_DESK",
  "HOUSEKEEPING",
  "FINANCE",
  "VIEWER",
]);

const nowIso = () => new Date().toISOString();

const toIsoString = (value: string | Date | null | undefined) =>
  value instanceof Date ? value.toISOString() : String(value || nowIso());

const unique = (items: string[] = []) =>
  Array.from(new Set(items.map((item) => String(item || "").trim()).filter(Boolean)));

const normalizeInternalAccountType = (value: unknown, fallback: InternalAccountType = "EMPLOYEE") => {
  const normalized = String(value || fallback).trim().toUpperCase();
  if ((INTERNAL_ACCOUNT_TYPES as readonly string[]).includes(normalized)) {
    return normalized as InternalAccountType;
  }
  throw new SecurityError(400, "INTERNAL_ACCOUNT_TYPE_INVALID");
};

const normalizeInternalSecurityRole = (accountType: InternalAccountType, value: unknown): SecurityRole => {
  if (accountType === "OWNER" || accountType === "SUPER_ADMIN") return "SUPER_ADMIN_ROOMIX";
  const role = toSecurityRole(String(value || "VIEWER"));
  if (role === "SUPER_ADMIN_ROOMIX" || !EMPLOYEE_SECURITY_ROLES.has(role)) {
    throw new SecurityError(400, "INTERNAL_EMPLOYEE_ROLE_INVALID");
  }
  return role;
};

const actorInternalAccountType = (context: AuthContext): InternalAccountType | null => {
  const accountType = normalizeAccountType(context.accountType, context.securityRole);
  return (INTERNAL_ACCOUNT_TYPES as readonly string[]).includes(accountType)
    ? (accountType as InternalAccountType)
    : null;
};

const assertInternalManager = (context: AuthContext) => {
  if (context.securityRole !== "SUPER_ADMIN_ROOMIX") throw new SecurityError(403, "SUPERADMIN_REQUIRED");
  const accountType = actorInternalAccountType(context);
  if (!accountType || !ELEVATED_INTERNAL_TYPES.has(accountType)) {
    throw new SecurityError(403, "INTERNAL_MANAGER_REQUIRED");
  }
  return accountType;
};

const assertCanManageTypeChange = (
  actorAccountType: InternalAccountType,
  currentAccountType: InternalAccountType | null,
  nextAccountType: InternalAccountType,
) => {
  const touchesElevated =
    nextAccountType === "OWNER" ||
    nextAccountType === "SUPER_ADMIN" ||
    currentAccountType === "OWNER" ||
    currentAccountType === "SUPER_ADMIN";
  if (touchesElevated && actorAccountType !== "OWNER") {
    throw new SecurityError(403, "OWNER_REQUIRED");
  }
};

const sanitizeName = (value: unknown, fallbackEmail: string) => {
  const name = String(value || "")
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  if (name) return name;
  return fallbackEmail.split("@")[0]?.replace(/[._-]+/g, " ").trim() || "Usuario Roomix";
};

const assertValidEmail = (value: unknown) => {
  const email = normalizeAuthEmail(String(value || ""));
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new SecurityError(400, "INVALID_EMAIL");
  }
  return email;
};

const mapStatus = (value: string): InternalUserStatus => {
  if (value === "invited" || value === "active" || value === "suspended" || value === "revoked") return value;
  return "suspended";
};

const rowAccountType = (row: Pick<InternalUserRow, "account_type" | "security_role">): InternalAccountType => {
  const accountType = normalizeAccountType(row.account_type, toSecurityRole(row.security_role));
  return normalizeInternalAccountType(accountType, "EMPLOYEE");
};

const snapshotFrom = (row: InternalUserRow, propertyIds: string[] = []): InternalUserSnapshot => ({
  id: row.id,
  email: row.email.toLowerCase(),
  name: row.name,
  accountType: rowAccountType(row),
  securityRole: toSecurityRole(row.security_role),
  status: mapStatus(row.status),
  propertyIds,
});

const recordFrom = (row: InternalUserRow, context: AuthContext, propertyIds: string[] = []): InternalUserRecord => ({
  ...snapshotFrom(row, propertyIds),
  sessionVersion: Number(row.session_version || 1),
  createdAt: toIsoString(row.created_at),
  updatedAt: toIsoString(row.updated_at),
  isSelf: row.id === context.actorUserId,
});

const parseMetadata = (value: unknown): Record<string, unknown> => {
  if (!value) return {};
  if (typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  try {
    const parsed = JSON.parse(String(value)) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
};

const auditFrom = (row: AuditRow): InternalUserAuditEntry => ({
  id: row.id,
  action: row.action,
  eventType: row.event_type || row.action,
  severity: row.severity === "warning" || row.severity === "error" ? row.severity : "info",
  actorUserId: row.actor_user_id || undefined,
  actorRole: row.actor_role || undefined,
  metadata: parseMetadata(row.metadata_json),
  createdAt: toIsoString(row.created_at),
});

const assertTargetIsInternal = (row: InternalUserRow) => {
  const accountType = rowAccountType(row);
  if (!INTERNAL_ACCOUNT_TYPES.includes(accountType)) throw new SecurityError(400, "NOT_INTERNAL_USER");
  return accountType;
};

const assertNotSelf = (context: AuthContext, userId: string) => {
  if (userId === context.actorUserId) throw new SecurityError(400, "CANNOT_MODIFY_SELF");
};

const propertyAccessId = (userId: string, propertyId: string) => `access-${userId}-${propertyId}`.slice(0, 180);

export const createSqliteInternalUsersStore = (db: RoomixDatabase = openRoomixDatabase()): InternalUsersStore => {
  const getPropertyIds = (userId: string) =>
    (db
      .prepare(
        `SELECT property_id
         FROM user_property_access
         WHERE user_id = ? AND status = 'active' AND deleted_at IS NULL
         ORDER BY property_id ASC`,
      )
      .all(userId) as Array<{ property_id: string }>).map((row) => row.property_id);

  const getUser = (context: AuthContext, userId: string) =>
    db
      .prepare(
        `SELECT id, tenant_id, email, name, password_hash, security_role, account_type, status,
                session_version, created_at, updated_at
         FROM users
         WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL
         LIMIT 1`,
      )
      .get(userId, context.tenantId) as InternalUserRow | undefined;

  const countActiveOwnersExcluding = (tenantId: string, userId: string) =>
    Number(
      (
        db
          .prepare(
            `SELECT COUNT(*) AS n
             FROM users
             WHERE tenant_id = ?
               AND account_type = 'OWNER'
               AND status = 'active'
               AND password_hash != 'pending'
               AND deleted_at IS NULL
               AND id != ?`,
          )
          .get(tenantId, userId) as { n: number }
      ).n || 0,
    );

  const assertLastOwnerSafe = (row: InternalUserRow, nextAccountType: InternalAccountType, nextStatus: InternalUserStatus) => {
    const currentAccountType = assertTargetIsInternal(row);
    if (currentAccountType !== "OWNER" || row.status !== "active") return;
    if (nextAccountType === "OWNER" && nextStatus === "active") return;
    if (countActiveOwnersExcluding(row.tenant_id, row.id) === 0) throw new SecurityError(400, "LAST_OWNER_GUARD");
  };

  const revokeSessions = (tenantId: string, userId: string) => {
    db.prepare(
      `UPDATE auth_sessions
       SET revoked_at = COALESCE(revoked_at, ?), updated_at = ?
       WHERE tenant_id = ? AND user_id = ? AND revoked_at IS NULL`,
    ).run(nowIso(), nowIso(), tenantId, userId);
  };

  const replacePropertyScope = (tenantId: string, userId: string, securityRole: SecurityRole, propertyIds: string[]) => {
    const ids = unique(propertyIds);
    db.prepare(
      `UPDATE user_property_access
       SET status = 'revoked', deleted_at = COALESCE(deleted_at, ?), updated_at = ?
       WHERE tenant_id = ? AND user_id = ? AND status = 'active' AND deleted_at IS NULL`,
    ).run(nowIso(), nowIso(), tenantId, userId);
    for (const propertyId of ids) {
      const property = db
        .prepare(
          `SELECT id, organization_id
           FROM properties
           WHERE id = ? AND tenant_id = ? AND status != 'deleted' AND deleted_at IS NULL
           LIMIT 1`,
        )
        .get(propertyId, tenantId) as { id: string; organization_id: string } | undefined;
      if (!property) throw new SecurityError(400, "PROPERTY_SCOPE_INVALID");
      db.prepare(
        `INSERT INTO user_property_access (
          id, tenant_id, organization_id, property_id, user_id, role, permissions_json, status, created_at, updated_at, deleted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, NULL)
        ON CONFLICT(user_id, property_id) DO UPDATE SET
          role = excluded.role,
          permissions_json = excluded.permissions_json,
          status = 'active',
          deleted_at = NULL,
          updated_at = excluded.updated_at`,
      ).run(
        propertyAccessId(userId, property.id),
        tenantId,
        property.organization_id,
        property.id,
        userId,
        securityRole,
        "[]",
        nowIso(),
        nowIso(),
      );
    }
  };

  const refreshEmployeeAccessRole = (tenantId: string, userId: string, securityRole: SecurityRole) => {
    db.prepare(
      `UPDATE user_property_access
       SET role = ?, updated_at = ?
       WHERE tenant_id = ? AND user_id = ? AND status = 'active' AND deleted_at IS NULL`,
    ).run(securityRole, nowIso(), tenantId, userId);
  };

  const ensureAllPropertyAccess = (tenantId: string, userId: string) => {
    const properties = db
      .prepare(
        `SELECT id, organization_id
         FROM properties
         WHERE tenant_id = ? AND status != 'deleted' AND deleted_at IS NULL`,
      )
      .all(tenantId) as Array<{ id: string; organization_id: string }>;
    for (const property of properties) {
      db.prepare(
        `INSERT INTO user_property_access (
          id, tenant_id, organization_id, property_id, user_id, role, permissions_json, status, created_at, updated_at, deleted_at
        ) VALUES (?, ?, ?, ?, ?, 'SUPER_ADMIN_ROOMIX', ?, 'active', ?, ?, NULL)
        ON CONFLICT(user_id, property_id) DO UPDATE SET
          role = 'SUPER_ADMIN_ROOMIX',
          permissions_json = excluded.permissions_json,
          status = 'active',
          deleted_at = NULL,
          updated_at = excluded.updated_at`,
      ).run(propertyAccessId(userId, property.id), tenantId, property.organization_id, property.id, userId, "[]", nowIso(), nowIso());
    }
  };

  return {
    provider: "sqlite",
    async close() {
      db.close();
    },
    async listMembers(context) {
      assertInternalManager(context);
      const rows = db
        .prepare(
          `SELECT id, tenant_id, email, name, password_hash, security_role, account_type, status,
                  session_version, created_at, updated_at
           FROM users
           WHERE tenant_id = ?
             AND account_type IN ('OWNER', 'SUPER_ADMIN', 'EMPLOYEE')
             AND status IN ('active', 'suspended', 'revoked')
             AND password_hash != 'pending'
             AND deleted_at IS NULL
           ORDER BY CASE account_type WHEN 'OWNER' THEN 0 WHEN 'SUPER_ADMIN' THEN 1 ELSE 2 END,
                    CASE status WHEN 'active' THEN 0 WHEN 'suspended' THEN 1 ELSE 2 END,
                    lower(name) ASC
           LIMIT 500`,
        )
        .all(context.tenantId) as InternalUserRow[];
      const members = rows.map((row) => recordFrom(row, context, getPropertyIds(row.id)));
      return { members, activeCount: members.filter((member) => member.status === "active").length };
    },
    async listInvites(context) {
      assertInternalManager(context);
      const rows = db
        .prepare(
          `SELECT id, tenant_id, email, name, password_hash, security_role, account_type, status,
                  session_version, created_at, updated_at
           FROM users
           WHERE tenant_id = ?
             AND account_type IN ('OWNER', 'SUPER_ADMIN', 'EMPLOYEE')
             AND status = 'invited'
             AND password_hash = 'pending'
             AND deleted_at IS NULL
           ORDER BY updated_at DESC
           LIMIT 200`,
        )
        .all(context.tenantId) as InternalUserRow[];
      return {
        invites: rows.map((row) => ({
          id: row.id,
          email: row.email.toLowerCase(),
          name: row.name,
          accountType: rowAccountType(row),
          securityRole: toSecurityRole(row.security_role),
          createdAt: toIsoString(row.created_at),
          updatedAt: toIsoString(row.updated_at),
        })),
      };
    },
    async createInvite(context, input) {
      const actorAccountType = assertInternalManager(context);
      const email = assertValidEmail(input.email);
      const accountType = normalizeInternalAccountType(input.accountType, "EMPLOYEE");
      const securityRole = normalizeInternalSecurityRole(accountType, input.securityRole);
      assertCanManageTypeChange(actorAccountType, null, accountType);
      const existing = db
        .prepare(
          `SELECT id, tenant_id, email, name, password_hash, security_role, account_type, status,
                  session_version, created_at, updated_at
           FROM users
           WHERE tenant_id = ? AND lower(email) = lower(?) AND deleted_at IS NULL
           LIMIT 1`,
        )
        .get(context.tenantId, email) as InternalUserRow | undefined;
      if (existing && existing.password_hash !== "pending") throw new SecurityError(409, "ACCOUNT_ALREADY_EXISTS");
      const userId = existing?.id || `user-roomix-internal-${crypto.randomBytes(8).toString("hex")}`;
      const before = existing ? snapshotFrom(existing, getPropertyIds(existing.id)) : null;
      const createdAt = existing ? toIsoString(existing.created_at) : nowIso();
      db.prepare(
        `INSERT INTO users (
          id, tenant_id, email, name, password_hash, security_role, account_type, status, session_version, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'pending', ?, ?, 'invited', 1, ?, ?)
        ON CONFLICT(tenant_id, email) DO UPDATE SET
          name = excluded.name,
          security_role = excluded.security_role,
          account_type = excluded.account_type,
          status = 'invited',
          password_hash = 'pending',
          session_version = users.session_version + 1,
          updated_at = excluded.updated_at`,
      ).run(userId, context.tenantId, email, sanitizeName(input.name, email), securityRole, accountType, createdAt, nowIso());
      if (accountType === "EMPLOYEE" && input.propertyIds) {
        replacePropertyScope(context.tenantId, userId, securityRole, input.propertyIds);
      }
      const row = getUser(context, userId);
      if (!row) throw new SecurityError(500, "INTERNAL_USER_CREATE_FAILED");
      const propertyIds = getPropertyIds(userId);
      return {
        user: recordFrom(row, context, propertyIds),
        before,
        after: snapshotFrom(row, propertyIds),
        sessionsRevoked: false,
      };
    },
    async updateRole(context, userId, input) {
      const actorAccountType = assertInternalManager(context);
      const target = getUser(context, userId);
      if (!target) throw new SecurityError(404, "USER_NOT_FOUND");
      const currentAccountType = assertTargetIsInternal(target);
      const nextAccountType = normalizeInternalAccountType(input.accountType, currentAccountType);
      const nextSecurityRole = normalizeInternalSecurityRole(nextAccountType, input.securityRole || target.security_role);
      assertCanManageTypeChange(actorAccountType, currentAccountType, nextAccountType);
      assertLastOwnerSafe(target, nextAccountType, mapStatus(target.status));
      const before = snapshotFrom(target, getPropertyIds(target.id));
      db.prepare(
        `UPDATE users
         SET account_type = ?, security_role = ?, session_version = session_version + 1, updated_at = ?
         WHERE id = ? AND tenant_id = ?`,
      ).run(nextAccountType, nextSecurityRole, nowIso(), target.id, context.tenantId);
      if (nextAccountType === "EMPLOYEE") {
        if (input.propertyIds) replacePropertyScope(context.tenantId, target.id, nextSecurityRole, input.propertyIds);
        else if (currentAccountType !== "EMPLOYEE") replacePropertyScope(context.tenantId, target.id, nextSecurityRole, []);
        else refreshEmployeeAccessRole(context.tenantId, target.id, nextSecurityRole);
      } else {
        ensureAllPropertyAccess(context.tenantId, target.id);
      }
      revokeSessions(context.tenantId, target.id);
      const row = getUser(context, target.id)!;
      const propertyIds = getPropertyIds(target.id);
      return {
        user: recordFrom(row, context, propertyIds),
        before,
        after: snapshotFrom(row, propertyIds),
        sessionsRevoked: true,
      };
    },
    async suspend(context, userId) {
      const actorAccountType = assertInternalManager(context);
      assertNotSelf(context, userId);
      const target = getUser(context, userId);
      if (!target) throw new SecurityError(404, "USER_NOT_FOUND");
      const currentAccountType = assertTargetIsInternal(target);
      assertCanManageTypeChange(actorAccountType, currentAccountType, currentAccountType);
      assertLastOwnerSafe(target, currentAccountType, "suspended");
      const before = snapshotFrom(target, getPropertyIds(target.id));
      if (target.status !== "suspended") {
        db.prepare(
          `UPDATE users
           SET status = 'suspended', session_version = session_version + 1, updated_at = ?
           WHERE id = ? AND tenant_id = ?`,
        ).run(nowIso(), target.id, context.tenantId);
        revokeSessions(context.tenantId, target.id);
      }
      const row = getUser(context, target.id)!;
      const propertyIds = getPropertyIds(target.id);
      return {
        user: recordFrom(row, context, propertyIds),
        before,
        after: snapshotFrom(row, propertyIds),
        sessionsRevoked: target.status !== "suspended",
      };
    },
    async reactivate(context, userId) {
      const actorAccountType = assertInternalManager(context);
      const target = getUser(context, userId);
      if (!target) throw new SecurityError(404, "USER_NOT_FOUND");
      const currentAccountType = assertTargetIsInternal(target);
      assertCanManageTypeChange(actorAccountType, currentAccountType, currentAccountType);
      const before = snapshotFrom(target, getPropertyIds(target.id));
      db.prepare(
        `UPDATE users
         SET status = 'active', session_version = session_version + 1, updated_at = ?
         WHERE id = ? AND tenant_id = ?`,
      ).run(nowIso(), target.id, context.tenantId);
      const row = getUser(context, target.id)!;
      const propertyIds = getPropertyIds(target.id);
      return {
        user: recordFrom(row, context, propertyIds),
        before,
        after: snapshotFrom(row, propertyIds),
        sessionsRevoked: false,
      };
    },
    async revoke(context, userId) {
      const actorAccountType = assertInternalManager(context);
      assertNotSelf(context, userId);
      const target = getUser(context, userId);
      if (!target) throw new SecurityError(404, "USER_NOT_FOUND");
      const currentAccountType = assertTargetIsInternal(target);
      assertCanManageTypeChange(actorAccountType, currentAccountType, currentAccountType);
      assertLastOwnerSafe(target, currentAccountType, "revoked");
      const before = snapshotFrom(target, getPropertyIds(target.id));
      db.prepare(
        `UPDATE users
         SET status = 'revoked', session_version = session_version + 1, updated_at = ?
         WHERE id = ? AND tenant_id = ?`,
      ).run(nowIso(), target.id, context.tenantId);
      revokeSessions(context.tenantId, target.id);
      const row = getUser(context, target.id)!;
      const propertyIds = getPropertyIds(target.id);
      return {
        user: recordFrom(row, context, propertyIds),
        before,
        after: snapshotFrom(row, propertyIds),
        sessionsRevoked: true,
      };
    },
    async listAudit(context, userId, limit = 50) {
      assertInternalManager(context);
      const target = getUser(context, userId);
      if (!target) throw new SecurityError(404, "USER_NOT_FOUND");
      assertTargetIsInternal(target);
      const rows = db
        .prepare(
          `SELECT id, actor_user_id, actor_role, event_type, action, severity, metadata_json, created_at
           FROM audit_logs
           WHERE tenant_id = ? AND entity_type = 'user' AND entity_id = ?
           ORDER BY created_at DESC
           LIMIT ?`,
        )
        .all(context.tenantId, userId, Math.max(1, Math.min(200, Number(limit || 50)))) as AuditRow[];
      return rows.map(auditFrom);
    },
  };
};

export const createPostgresInternalUsersStore = (
  pool: RoomixPostgresPool = openPostgresPool(),
): InternalUsersStore => {
  const getPropertyIds = async (userId: string) => {
    const result = await pool.query<{ property_id: string }>(
      `SELECT property_id
       FROM user_property_access
       WHERE user_id = $1 AND status = 'active' AND deleted_at IS NULL
       ORDER BY property_id ASC`,
      [userId],
    );
    return result.rows.map((row) => row.property_id);
  };

  const getUser = async (context: AuthContext, userId: string) => {
    const result = await pool.query<InternalUserRow>(
      `SELECT id, tenant_id, email, name, password_hash, security_role, account_type, status,
              session_version, created_at, updated_at
       FROM users
       WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL
       LIMIT 1`,
      [userId, context.tenantId],
    );
    return result.rows[0] || null;
  };

  const countActiveOwnersExcluding = async (tenantId: string, userId: string) => {
    const result = await pool.query<{ n: string }>(
      `SELECT COUNT(*) AS n
       FROM users
       WHERE tenant_id = $1
         AND account_type = 'OWNER'
         AND status = 'active'
         AND password_hash != 'pending'
         AND deleted_at IS NULL
         AND id != $2`,
      [tenantId, userId],
    );
    return Number(result.rows[0]?.n || 0);
  };

  const assertLastOwnerSafe = async (
    row: InternalUserRow,
    nextAccountType: InternalAccountType,
    nextStatus: InternalUserStatus,
  ) => {
    const currentAccountType = assertTargetIsInternal(row);
    if (currentAccountType !== "OWNER" || row.status !== "active") return;
    if (nextAccountType === "OWNER" && nextStatus === "active") return;
    if ((await countActiveOwnersExcluding(row.tenant_id, row.id)) === 0) throw new SecurityError(400, "LAST_OWNER_GUARD");
  };

  const revokeSessions = async (tenantId: string, userId: string) => {
    await pool.query(
      `UPDATE auth_sessions
       SET revoked_at = COALESCE(revoked_at, now()), updated_at = now()
       WHERE tenant_id = $1 AND user_id = $2 AND revoked_at IS NULL`,
      [tenantId, userId],
    );
  };

  const replacePropertyScope = async (
    tenantId: string,
    userId: string,
    securityRole: SecurityRole,
    propertyIds: string[],
  ) => {
    const ids = unique(propertyIds);
    await pool.query(
      `UPDATE user_property_access
       SET status = 'revoked', deleted_at = COALESCE(deleted_at, now()), updated_at = now()
       WHERE tenant_id = $1 AND user_id = $2 AND status = 'active' AND deleted_at IS NULL`,
      [tenantId, userId],
    );
    for (const propertyId of ids) {
      const property = await pool.query<{ id: string; organization_id: string }>(
        `SELECT id, organization_id
         FROM properties
         WHERE id = $1 AND tenant_id = $2 AND status != 'deleted' AND deleted_at IS NULL
         LIMIT 1`,
        [propertyId, tenantId],
      );
      const row = property.rows[0];
      if (!row) throw new SecurityError(400, "PROPERTY_SCOPE_INVALID");
      await pool.query(
        `INSERT INTO user_property_access (
          id, tenant_id, organization_id, property_id, user_id, role, permissions_json, status, created_at, updated_at, deleted_at
        ) VALUES ($1, $2, $3, $4, $5, $6, '[]'::jsonb, 'active', now(), now(), NULL)
        ON CONFLICT(user_id, property_id) DO UPDATE SET
          role = EXCLUDED.role,
          permissions_json = EXCLUDED.permissions_json,
          status = 'active',
          deleted_at = NULL,
          updated_at = now()`,
        [propertyAccessId(userId, row.id), tenantId, row.organization_id, row.id, userId, securityRole],
      );
    }
  };

  const refreshEmployeeAccessRole = async (tenantId: string, userId: string, securityRole: SecurityRole) => {
    await pool.query(
      `UPDATE user_property_access
       SET role = $1, updated_at = now()
       WHERE tenant_id = $2 AND user_id = $3 AND status = 'active' AND deleted_at IS NULL`,
      [securityRole, tenantId, userId],
    );
  };

  const ensureAllPropertyAccess = async (tenantId: string, userId: string) => {
    const properties = await pool.query<{ id: string; organization_id: string }>(
      `SELECT id, organization_id
       FROM properties
       WHERE tenant_id = $1 AND status != 'deleted' AND deleted_at IS NULL`,
      [tenantId],
    );
    for (const property of properties.rows) {
      await pool.query(
        `INSERT INTO user_property_access (
          id, tenant_id, organization_id, property_id, user_id, role, permissions_json, status, created_at, updated_at, deleted_at
        ) VALUES ($1, $2, $3, $4, $5, 'SUPER_ADMIN_ROOMIX', '[]'::jsonb, 'active', now(), now(), NULL)
        ON CONFLICT(user_id, property_id) DO UPDATE SET
          role = 'SUPER_ADMIN_ROOMIX',
          permissions_json = EXCLUDED.permissions_json,
          status = 'active',
          deleted_at = NULL,
          updated_at = now()`,
        [propertyAccessId(userId, property.id), tenantId, property.organization_id, property.id, userId],
      );
    }
  };

  return {
    provider: "postgres",
    async close() {
      await closePostgresPool(pool);
    },
    async listMembers(context) {
      assertInternalManager(context);
      const result = await pool.query<InternalUserRow>(
        `SELECT id, tenant_id, email, name, password_hash, security_role, account_type, status,
                session_version, created_at, updated_at
         FROM users
         WHERE tenant_id = $1
           AND account_type IN ('OWNER', 'SUPER_ADMIN', 'EMPLOYEE')
           AND status IN ('active', 'suspended', 'revoked')
           AND password_hash != 'pending'
           AND deleted_at IS NULL
         ORDER BY CASE account_type WHEN 'OWNER' THEN 0 WHEN 'SUPER_ADMIN' THEN 1 ELSE 2 END,
                  CASE status WHEN 'active' THEN 0 WHEN 'suspended' THEN 1 ELSE 2 END,
                  lower(name) ASC
         LIMIT 500`,
        [context.tenantId],
      );
      const members = await Promise.all(
        result.rows.map(async (row) => recordFrom(row, context, await getPropertyIds(row.id))),
      );
      return { members, activeCount: members.filter((member) => member.status === "active").length };
    },
    async listInvites(context) {
      assertInternalManager(context);
      const result = await pool.query<InternalUserRow>(
        `SELECT id, tenant_id, email, name, password_hash, security_role, account_type, status,
                session_version, created_at, updated_at
         FROM users
         WHERE tenant_id = $1
           AND account_type IN ('OWNER', 'SUPER_ADMIN', 'EMPLOYEE')
           AND status = 'invited'
           AND password_hash = 'pending'
           AND deleted_at IS NULL
         ORDER BY updated_at DESC
         LIMIT 200`,
        [context.tenantId],
      );
      return {
        invites: result.rows.map((row) => ({
          id: row.id,
          email: row.email.toLowerCase(),
          name: row.name,
          accountType: rowAccountType(row),
          securityRole: toSecurityRole(row.security_role),
          createdAt: toIsoString(row.created_at),
          updatedAt: toIsoString(row.updated_at),
        })),
      };
    },
    async createInvite(context, input) {
      const actorAccountType = assertInternalManager(context);
      const email = assertValidEmail(input.email);
      const accountType = normalizeInternalAccountType(input.accountType, "EMPLOYEE");
      const securityRole = normalizeInternalSecurityRole(accountType, input.securityRole);
      assertCanManageTypeChange(actorAccountType, null, accountType);
      const existing = await pool.query<InternalUserRow>(
        `SELECT id, tenant_id, email, name, password_hash, security_role, account_type, status,
                session_version, created_at, updated_at
         FROM users
         WHERE tenant_id = $1 AND lower(email) = lower($2) AND deleted_at IS NULL
         LIMIT 1`,
        [context.tenantId, email],
      );
      const existingRow = existing.rows[0] || null;
      if (existingRow && existingRow.password_hash !== "pending") throw new SecurityError(409, "ACCOUNT_ALREADY_EXISTS");
      const userId = existingRow?.id || `user-roomix-internal-${crypto.randomBytes(8).toString("hex")}`;
      const before = existingRow ? snapshotFrom(existingRow, await getPropertyIds(existingRow.id)) : null;
      await pool.query(
        `INSERT INTO users (
          id, tenant_id, email, name, password_hash, security_role, account_type, status, session_version, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, 'pending', $5, $6, 'invited', 1, now(), now())
        ON CONFLICT(tenant_id, email) DO UPDATE SET
          name = EXCLUDED.name,
          security_role = EXCLUDED.security_role,
          account_type = EXCLUDED.account_type,
          status = 'invited',
          password_hash = 'pending',
          session_version = users.session_version + 1,
          updated_at = now()`,
        [userId, context.tenantId, email, sanitizeName(input.name, email), securityRole, accountType],
      );
      if (accountType === "EMPLOYEE" && input.propertyIds) {
        await replacePropertyScope(context.tenantId, userId, securityRole, input.propertyIds);
      }
      const row = await getUser(context, userId);
      if (!row) throw new SecurityError(500, "INTERNAL_USER_CREATE_FAILED");
      const propertyIds = await getPropertyIds(userId);
      return {
        user: recordFrom(row, context, propertyIds),
        before,
        after: snapshotFrom(row, propertyIds),
        sessionsRevoked: false,
      };
    },
    async updateRole(context, userId, input) {
      const actorAccountType = assertInternalManager(context);
      const target = await getUser(context, userId);
      if (!target) throw new SecurityError(404, "USER_NOT_FOUND");
      const currentAccountType = assertTargetIsInternal(target);
      const nextAccountType = normalizeInternalAccountType(input.accountType, currentAccountType);
      const nextSecurityRole = normalizeInternalSecurityRole(nextAccountType, input.securityRole || target.security_role);
      assertCanManageTypeChange(actorAccountType, currentAccountType, nextAccountType);
      await assertLastOwnerSafe(target, nextAccountType, mapStatus(target.status));
      const before = snapshotFrom(target, await getPropertyIds(target.id));
      await pool.query(
        `UPDATE users
         SET account_type = $1, security_role = $2, session_version = session_version + 1, updated_at = now()
         WHERE id = $3 AND tenant_id = $4`,
        [nextAccountType, nextSecurityRole, target.id, context.tenantId],
      );
      if (nextAccountType === "EMPLOYEE") {
        if (input.propertyIds) await replacePropertyScope(context.tenantId, target.id, nextSecurityRole, input.propertyIds);
        else if (currentAccountType !== "EMPLOYEE") await replacePropertyScope(context.tenantId, target.id, nextSecurityRole, []);
        else await refreshEmployeeAccessRole(context.tenantId, target.id, nextSecurityRole);
      } else {
        await ensureAllPropertyAccess(context.tenantId, target.id);
      }
      await revokeSessions(context.tenantId, target.id);
      const row = (await getUser(context, target.id))!;
      const propertyIds = await getPropertyIds(target.id);
      return {
        user: recordFrom(row, context, propertyIds),
        before,
        after: snapshotFrom(row, propertyIds),
        sessionsRevoked: true,
      };
    },
    async suspend(context, userId) {
      const actorAccountType = assertInternalManager(context);
      assertNotSelf(context, userId);
      const target = await getUser(context, userId);
      if (!target) throw new SecurityError(404, "USER_NOT_FOUND");
      const currentAccountType = assertTargetIsInternal(target);
      assertCanManageTypeChange(actorAccountType, currentAccountType, currentAccountType);
      await assertLastOwnerSafe(target, currentAccountType, "suspended");
      const before = snapshotFrom(target, await getPropertyIds(target.id));
      if (target.status !== "suspended") {
        await pool.query(
          `UPDATE users
           SET status = 'suspended', session_version = session_version + 1, updated_at = now()
           WHERE id = $1 AND tenant_id = $2`,
          [target.id, context.tenantId],
        );
        await revokeSessions(context.tenantId, target.id);
      }
      const row = (await getUser(context, target.id))!;
      const propertyIds = await getPropertyIds(target.id);
      return {
        user: recordFrom(row, context, propertyIds),
        before,
        after: snapshotFrom(row, propertyIds),
        sessionsRevoked: target.status !== "suspended",
      };
    },
    async reactivate(context, userId) {
      const actorAccountType = assertInternalManager(context);
      const target = await getUser(context, userId);
      if (!target) throw new SecurityError(404, "USER_NOT_FOUND");
      const currentAccountType = assertTargetIsInternal(target);
      assertCanManageTypeChange(actorAccountType, currentAccountType, currentAccountType);
      const before = snapshotFrom(target, await getPropertyIds(target.id));
      await pool.query(
        `UPDATE users
         SET status = 'active', session_version = session_version + 1, updated_at = now()
         WHERE id = $1 AND tenant_id = $2`,
        [target.id, context.tenantId],
      );
      const row = (await getUser(context, target.id))!;
      const propertyIds = await getPropertyIds(target.id);
      return {
        user: recordFrom(row, context, propertyIds),
        before,
        after: snapshotFrom(row, propertyIds),
        sessionsRevoked: false,
      };
    },
    async revoke(context, userId) {
      const actorAccountType = assertInternalManager(context);
      assertNotSelf(context, userId);
      const target = await getUser(context, userId);
      if (!target) throw new SecurityError(404, "USER_NOT_FOUND");
      const currentAccountType = assertTargetIsInternal(target);
      assertCanManageTypeChange(actorAccountType, currentAccountType, currentAccountType);
      await assertLastOwnerSafe(target, currentAccountType, "revoked");
      const before = snapshotFrom(target, await getPropertyIds(target.id));
      await pool.query(
        `UPDATE users
         SET status = 'revoked', session_version = session_version + 1, updated_at = now()
         WHERE id = $1 AND tenant_id = $2`,
        [target.id, context.tenantId],
      );
      await revokeSessions(context.tenantId, target.id);
      const row = (await getUser(context, target.id))!;
      const propertyIds = await getPropertyIds(target.id);
      return {
        user: recordFrom(row, context, propertyIds),
        before,
        after: snapshotFrom(row, propertyIds),
        sessionsRevoked: true,
      };
    },
    async listAudit(context, userId, limit = 50) {
      assertInternalManager(context);
      const target = await getUser(context, userId);
      if (!target) throw new SecurityError(404, "USER_NOT_FOUND");
      assertTargetIsInternal(target);
      const result = await pool.query<AuditRow>(
        `SELECT id, actor_user_id, actor_role, event_type, action, severity, metadata_json, created_at
         FROM audit_logs
         WHERE tenant_id = $1 AND entity_type = 'user' AND entity_id = $2
         ORDER BY created_at DESC
         LIMIT $3`,
        [context.tenantId, userId, Math.max(1, Math.min(200, Number(limit || 50)))],
      );
      return result.rows.map(auditFrom);
    },
  };
};

export const createConfiguredInternalUsersStore = () =>
  getDatabaseProvider() === "postgres" ? createPostgresInternalUsersStore() : createSqliteInternalUsersStore();
