import crypto from "node:crypto";
import type { Pool, PoolClient, QueryResult } from "pg";
import {
  closePostgresPool,
  getDatabaseProvider,
  openPostgresPool,
  openRoomixDatabase,
  type DatabaseProvider,
  type RoomixDatabase,
} from "./database.ts";
import {
  deriveCustomerActivationToken,
  hashCustomerActivationToken,
} from "../customerOnboarding/customerActivationTokens.ts";

export class OwnerAccessError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

export type OwnerAccessStatusValue =
  | "not_invited"
  | "invitation_pending"
  | "active"
  | "expired"
  | "blocked";

export type OwnerAccessStatus = {
  status: OwnerAccessStatusValue;
  userId: string | null;
  email: string | null;
  ownerName: string | null;
  invitedAt: string | null;
  expiresAt: string | null;
  sentAt: string | null;
  acceptedAt: string | null;
};

export type OwnerAccessActor = {
  userId: string;
  role: string;
  ip?: string;
  userAgent?: string;
};

export type OwnerAccessDeliveryMethod = "copy_link" | "email" | "whatsapp";

export type OwnerAccessInviteResult = {
  inviteId: string;
  propertyName: string;
  ownerName: string;
  email: string;
  expiresAt: string;
  status: OwnerAccessStatus;
};

type DbTransaction = {
  run(sql: string, params?: unknown[]): Promise<number>;
  one<T>(sql: string, params?: unknown[]): Promise<T | null>;
  all<T>(sql: string, params?: unknown[]): Promise<T[]>;
};

type PropertyRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
  name: string;
};

type UserRow = {
  id: string;
  tenant_id: string;
  email: string;
  name: string;
  status: string;
  password_hash: string;
  security_role: string;
  account_type?: string | null;
};

type InviteRow = {
  id: string;
  status: string;
  email_status: string;
  delivery_method: string;
  expires_at: string | Date;
  used_at?: string | Date | null;
  created_at: string | Date;
  updated_at: string | Date;
};

type OwnerAccessRow = {
  user_id: string;
  email: string;
  name: string;
  user_status: string;
  invite_id?: string | null;
  invite_status?: string | null;
  email_status?: string | null;
  expires_at?: string | Date | null;
  used_at?: string | Date | null;
  invite_created_at?: string | Date | null;
  invite_updated_at?: string | Date | null;
};

export type OwnerAccessStore = {
  provider: DatabaseProvider;
  close(): Promise<void>;
  getStatus(propertyId: string): Promise<OwnerAccessStatus>;
  createInvite(input: {
    propertyId: string;
    email: string;
    ownerName: string;
    deliveryMethod: OwnerAccessDeliveryMethod;
    expiresAt: string;
    actor: OwnerAccessActor;
  }): Promise<OwnerAccessInviteResult>;
  getPendingInvite(propertyId: string): Promise<OwnerAccessInviteResult | null>;
  updateInviteEmailStatus(
    inviteId: string,
    emailStatus: "not_configured" | "pending" | "sent" | "failed" | "suppressed",
    metadata: Record<string, unknown>,
  ): Promise<OwnerAccessStatus>;
};

const nowIso = () => new Date().toISOString();
const newId = (prefix: string) => `${prefix}-${crypto.randomUUID()}`;
const toIsoString = (value: string | Date | null | undefined) => {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
};

const adaptPostgresSql = (sql: string) => {
  let index = 0;
  return sql.replace(/\?/g, () => `$${++index}`);
};

const sqliteParams = (params: unknown[]) =>
  params.map((value) => (typeof value === "boolean" ? (value ? 1 : 0) : value)) as any[];

const parseJson = <T>(value: unknown, fallback: T): T => {
  if (!value) return fallback;
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  }
  return value as T;
};

const sqliteTx = (db: RoomixDatabase): DbTransaction => ({
  async run(sql, params = []) {
    const result = db.prepare(sql).run(...sqliteParams(params));
    return Number(result.changes || 0);
  },
  async one<T>(sql, params = []) {
    return (db.prepare(sql).get(...sqliteParams(params)) as T | undefined) || null;
  },
  async all<T>(sql, params = []) {
    return db.prepare(sql).all(...sqliteParams(params)) as T[];
  },
});

const postgresTx = (client: PoolClient | Pool): DbTransaction => ({
  async run(sql, params = []) {
    const result = await client.query(adaptPostgresSql(sql), params);
    return Number(result.rowCount || 0);
  },
  async one<T>(sql, params = []) {
    const result: QueryResult<T & Record<string, unknown>> = await client.query(adaptPostgresSql(sql), params);
    return (result.rows[0] as T | undefined) || null;
  },
  async all<T>(sql, params = []) {
    const result: QueryResult<T & Record<string, unknown>> = await client.query(adaptPostgresSql(sql), params);
    return result.rows as T[];
  },
});

const statusFromRow = (row: OwnerAccessRow | null): OwnerAccessStatus => {
  if (!row) {
    return {
      status: "not_invited",
      userId: null,
      email: null,
      ownerName: null,
      invitedAt: null,
      expiresAt: null,
      sentAt: null,
      acceptedAt: null,
    };
  }

  const expiresAt = toIsoString(row.expires_at);
  const acceptedAt = toIsoString(row.used_at);
  const sentAt = row.email_status === "sent" ? toIsoString(row.invite_updated_at) : null;
  let status: OwnerAccessStatusValue = "not_invited";
  if (row.user_status === "active") {
    status = "active";
  } else if (row.user_status === "suspended" || row.user_status === "blocked") {
    status = "blocked";
  } else if (row.invite_status === "pending") {
    status = expiresAt && new Date(expiresAt).getTime() <= Date.now() ? "expired" : "invitation_pending";
  } else if (row.invite_status === "expired") {
    status = "expired";
  } else if (row.invite_status === "used") {
    status = row.user_status === "active" ? "active" : "blocked";
  }

  return {
    status,
    userId: row.user_id,
    email: row.email,
    ownerName: row.name,
    invitedAt: toIsoString(row.invite_created_at),
    expiresAt,
    sentAt,
    acceptedAt,
  };
};

const createStore = (provider: DatabaseProvider): OwnerAccessStore => {
  const sqlite = provider === "sqlite" ? openRoomixDatabase() : null;
  const pool: Pool | null = provider === "postgres" ? openPostgresPool() : null;

  const withTransaction = async <T>(fn: (tx: DbTransaction) => Promise<T>): Promise<T> => {
    if (sqlite) {
      sqlite.exec("BEGIN IMMEDIATE;");
      try {
        const result = await fn(sqliteTx(sqlite));
        sqlite.exec("COMMIT;");
        return result;
      } catch (error) {
        sqlite.exec("ROLLBACK;");
        throw error;
      }
    }
    const client = await pool!.connect();
    try {
      await client.query("BEGIN");
      const result = await fn(postgresTx(client));
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  };

  const queryOne = async <T>(sql: string, params: unknown[] = []): Promise<T | null> => {
    if (sqlite) return sqliteTx(sqlite).one<T>(sql, params);
    return postgresTx(pool!).one<T>(sql, params);
  };

  const getProperty = async (tx: DbTransaction, propertyId: string): Promise<PropertyRow> => {
    const property = await tx.one<PropertyRow>(
      `SELECT id, tenant_id, organization_id, name
         FROM properties
        WHERE id = ?
          AND status = 'active'
          AND deleted_at IS NULL
        LIMIT 1`,
      [propertyId],
    );
    if (!property) throw new OwnerAccessError(404, "PROPERTY_NOT_FOUND");
    return property;
  };

  const latestInviteForUser = async (tx: DbTransaction, propertyId: string, userId: string) =>
    tx.one<InviteRow>(
      `SELECT id, status, email_status, delivery_method, expires_at, used_at, created_at, updated_at
         FROM customer_activation_invites
        WHERE property_id = ?
          AND user_id = ?
        ORDER BY created_at DESC
        LIMIT 1`,
      [propertyId, userId],
    );

  const getStatusForProperty = async (tx: DbTransaction, propertyId: string) => {
    const row = await tx.one<OwnerAccessRow>(
      `SELECT
          u.id AS user_id,
          u.email,
          u.name,
          u.status AS user_status,
          i.id AS invite_id,
          i.status AS invite_status,
          i.email_status,
          i.expires_at,
          i.used_at,
          i.created_at AS invite_created_at,
          i.updated_at AS invite_updated_at
         FROM user_property_access a
         INNER JOIN users u
           ON u.id = a.user_id
          AND u.tenant_id = a.tenant_id
          AND u.deleted_at IS NULL
         LEFT JOIN customer_activation_invites i
           ON i.id = (
             SELECT ii.id
               FROM customer_activation_invites ii
              WHERE ii.property_id = a.property_id
                AND ii.user_id = a.user_id
              ORDER BY ii.created_at DESC
              LIMIT 1
           )
        WHERE a.property_id = ?
          AND a.role = 'TENANT_OWNER'
          AND a.status = 'active'
          AND a.deleted_at IS NULL
        ORDER BY
          CASE WHEN u.status = 'active' THEN 0 WHEN u.status = 'invited' THEN 1 ELSE 2 END,
          COALESCE(i.created_at, a.updated_at) DESC
        LIMIT 1`,
      [propertyId],
    );
    return statusFromRow(row);
  };

  const getExistingUserByEmail = async (tx: DbTransaction, email: string) =>
    tx.one<UserRow>(
      `SELECT id, tenant_id, email, name, status, password_hash, security_role, account_type
         FROM users
        WHERE lower(email) = lower(?)
          AND deleted_at IS NULL
        ORDER BY updated_at DESC
        LIMIT 1`,
      [email],
    );

  const getActiveAccessCount = async (tx: DbTransaction, userId: string, exceptPropertyId: string) => {
    const row = await tx.one<{ count: number | string }>(
      `SELECT COUNT(*) AS count
         FROM user_property_access
        WHERE user_id = ?
          AND property_id <> ?
          AND status = 'active'
          AND deleted_at IS NULL`,
      [userId, exceptPropertyId],
    );
    return Number(row?.count || 0);
  };

  const buildStatusForInvite = async (tx: DbTransaction, propertyId: string, userId: string) => {
    const user = await tx.one<UserRow>(
      `SELECT id, tenant_id, email, name, status, password_hash, security_role, account_type
         FROM users
        WHERE id = ?
          AND deleted_at IS NULL
        LIMIT 1`,
      [userId],
    );
    const invite = await latestInviteForUser(tx, propertyId, userId);
    return statusFromRow(
      user
        ? {
            user_id: user.id,
            email: user.email,
            name: user.name,
            user_status: user.status,
            invite_id: invite?.id || null,
            invite_status: invite?.status || null,
            email_status: invite?.email_status || null,
            expires_at: invite?.expires_at || null,
            used_at: invite?.used_at || null,
            invite_created_at: invite?.created_at || null,
            invite_updated_at: invite?.updated_at || null,
          }
        : null,
    );
  };

  return {
    provider,
    async close() {
      if (sqlite) sqlite.close();
      if (pool) await closePostgresPool(pool);
    },
    async getStatus(propertyId) {
      return withTransaction(async (tx) => {
        await getProperty(tx, propertyId);
        return getStatusForProperty(tx, propertyId);
      });
    },
    async createInvite({ propertyId, email, ownerName, deliveryMethod, expiresAt, actor }) {
      return withTransaction(async (tx) => {
        const property = await getProperty(tx, propertyId);
        const existing = await getExistingUserByEmail(tx, email);
        if (existing && existing.tenant_id !== property.tenant_id) {
          throw new OwnerAccessError(409, "OWNER_ACCESS_EMAIL_IN_USE");
        }
        if (existing && existing.security_role === "SUPER_ADMIN_ROOMIX") {
          throw new OwnerAccessError(409, "OWNER_ACCESS_INTERNAL_USER_NOT_ALLOWED");
        }
        if (existing && existing.status === "active") {
          const otherAccessCount = await getActiveAccessCount(tx, existing.id, propertyId);
          if (otherAccessCount > 0) {
            throw new OwnerAccessError(409, "OWNER_ACCESS_EMAIL_ALREADY_BOUND");
          }
        }

        const timestamp = nowIso();
        const userId = existing?.id || newId("owner-user");
        await tx.run(
          `INSERT INTO users (
             id, tenant_id, email, name, password_hash, security_role, account_type,
             status, session_version, created_at, updated_at
           ) VALUES (?, ?, ?, ?, 'activation-required', 'TENANT_OWNER', 'CUSTOMER', 'invited', 1, ?, ?)
           ON CONFLICT(tenant_id, email) DO UPDATE SET
             name = excluded.name,
             password_hash = CASE
               WHEN users.status = 'active' THEN users.password_hash
               ELSE 'activation-required'
             END,
             security_role = 'TENANT_OWNER',
             account_type = 'CUSTOMER',
             status = CASE
               WHEN users.status = 'active' THEN users.status
               ELSE 'invited'
             END,
             session_version = users.session_version + 1,
             updated_at = excluded.updated_at`,
          [userId, property.tenant_id, email, ownerName, timestamp, timestamp],
        );
        await tx.run(
          `INSERT INTO user_property_access (
             id, tenant_id, organization_id, property_id, user_id, role, permissions_json,
             status, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, 'TENANT_OWNER', ?, 'active', ?, ?)
           ON CONFLICT(user_id, property_id) DO UPDATE SET
             role = 'TENANT_OWNER',
             permissions_json = excluded.permissions_json,
             status = 'active',
             deleted_at = NULL,
             updated_at = excluded.updated_at`,
          [
            newId("owner-access"),
            property.tenant_id,
            property.organization_id,
            property.id,
            userId,
            JSON.stringify([]),
            timestamp,
            timestamp,
          ],
        );

        await tx.run(
          `UPDATE customer_activation_invites
              SET status = 'revoked',
                  revoked_at = ?,
                  updated_at = ?
            WHERE (property_id = ? OR user_id = ?)
              AND status = 'pending'`,
          [timestamp, timestamp, property.id, userId],
        );

        const inviteId = newId("owner-invite");
        const activationToken = deriveCustomerActivationToken(inviteId);
        const tokenHash = hashCustomerActivationToken(activationToken);
        await tx.run(
          `INSERT INTO customer_activation_invites (
             id, tenant_id, organization_id, property_id, user_id, token_hash, status, email_status,
             whatsapp_status, delivery_method, expires_at, created_by_user_id, created_at, updated_at,
             metadata_json
           ) VALUES (?, ?, ?, ?, ?, ?, 'pending', 'not_configured', 'prepared', ?, ?, ?, ?, ?, ?)`,
          [
            inviteId,
            property.tenant_id,
            property.organization_id,
            property.id,
            userId,
            tokenHash,
            deliveryMethod,
            expiresAt,
            actor.userId,
            timestamp,
            timestamp,
            JSON.stringify({
              ownerAccess: true,
              deliveryMethod,
              generation: 1,
            }),
          ],
        );

        await tx.run(
          `INSERT INTO audit_logs (
             id, tenant_id, organization_id, property_id, actor_user_id, actor_role, event_type,
             action, entity_type, entity_id, severity, metadata_json, ip, user_agent, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, 'owner_access_invite_created', 'owner_access_invite_created',
             'customer_activation_invite', ?, 'info', ?, ?, ?, ?)`,
          [
            newId("audit"),
            property.tenant_id,
            property.organization_id,
            property.id,
            actor.userId,
            actor.role,
            inviteId,
            JSON.stringify({
              ownerUserId: userId,
              emailDomain: email.split("@")[1] || null,
              deliveryMethod,
            }),
            actor.ip || null,
            actor.userAgent || null,
            timestamp,
          ],
        );

        return {
          inviteId,
          propertyName: property.name,
          ownerName,
          email,
          expiresAt,
          status: await buildStatusForInvite(tx, property.id, userId),
        };
      });
    },
    async getPendingInvite(propertyId) {
      return withTransaction(async (tx) => {
        const property = await getProperty(tx, propertyId);
        const invite = await tx.one<
          InviteRow & {
            user_id: string;
            email: string;
            name: string;
          }
        >(
          `SELECT i.id, i.user_id, i.status, i.email_status, i.delivery_method, i.expires_at,
                  i.used_at, i.created_at, i.updated_at, u.email, u.name
             FROM customer_activation_invites i
             INNER JOIN users u ON u.id = i.user_id
            WHERE i.property_id = ?
              AND i.status = 'pending'
            ORDER BY i.created_at DESC
            LIMIT 1`,
          [property.id],
        );
        if (!invite) return null;
        if (new Date(invite.expires_at).getTime() <= Date.now()) return null;
        return {
          inviteId: invite.id,
          propertyName: property.name,
          ownerName: invite.name,
          email: invite.email,
          expiresAt: toIsoString(invite.expires_at) || "",
          status: await buildStatusForInvite(tx, property.id, invite.user_id),
        };
      });
    },
    async updateInviteEmailStatus(inviteId, emailStatus, metadata) {
      return withTransaction(async (tx) => {
        const current = await tx.one<{
          property_id: string;
          user_id: string;
          metadata_json: unknown;
        }>(
          `SELECT property_id, user_id, metadata_json
             FROM customer_activation_invites
            WHERE id = ?
            LIMIT 1`,
          [inviteId],
        );
        if (!current) throw new OwnerAccessError(404, "OWNER_ACCESS_INVITE_NOT_FOUND");
        const mergedMetadata = {
          ...parseJson<Record<string, unknown>>(current.metadata_json, {}),
          ...metadata,
        };
        await tx.run(
          `UPDATE customer_activation_invites
              SET email_status = ?,
                  metadata_json = ?,
                  updated_at = ?
            WHERE id = ?`,
          [emailStatus, JSON.stringify(mergedMetadata), nowIso(), inviteId],
        );
        return buildStatusForInvite(tx, current.property_id, current.user_id);
      });
    },
  };
};

export const createConfiguredOwnerAccessStore = () => createStore(getDatabaseProvider());
