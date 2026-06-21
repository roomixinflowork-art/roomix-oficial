// Roomix — client-account invite token repository.
//
// Dual-provider (SQLite + Postgres) mirror of the password-reset token store.
// Stores ONLY hashed tokens; the plaintext returned by `issueInvite()` exists
// transiently in the caller (server.ts) and is embedded in the invite URL —
// never persisted.
//
// Lifecycle:
//   issueInvite({userId, email, ...})  → row created, plaintext returned
//   findValidInvite(plainToken)        → { id, userId, email } if valid + unused + not expired
//   markInviteUsed(id)                 → single-use guard
//   purgeExpired()                     → janitor (best-effort)

import crypto from "node:crypto";
import {
  getDatabaseProvider,
  openPostgresPool,
  openRoomixDatabase,
  type RoomixDatabase,
  type RoomixPostgresPool,
} from "./database.ts";

/** Invite links are short-lived: a superadmin sends them and the client claims
 *  promptly. Default 72h gives a reasonable window without leaving a long-lived
 *  credential floating around. Enforced in both the SQL and the read path. */
export const INVITE_TOKEN_TTL_MS = 72 * 60 * 60 * 1000;
const TOKEN_BYTES = 32;

const hashToken = (plain: string): string =>
  crypto.createHash("sha256").update(plain, "utf8").digest("hex");

const hashOptional = (value: string | null | undefined): string | null => {
  if (!value) return null;
  return crypto
    .createHash("sha256")
    .update(`roomix-client-invite-v1::${value}`, "utf8")
    .digest("hex")
    .slice(0, 32);
};

const randomTokenId = () =>
  `client-invite-${crypto.randomBytes(6).toString("hex")}-${Date.now().toString(36)}`;

export interface IssueInviteInput {
  userId: string;
  tenantId: string;
  email: string;
  invitedBy?: string | null;
  requestedIp?: string | null;
  userAgent?: string | null;
}

export interface IssuedInvite {
  id: string;
  /** Plaintext — caller surfaces in the invite URL. Never logged, never re-fetchable. */
  token: string;
  expiresAt: Date;
}

export interface ValidInviteRow {
  id: string;
  userId: string;
  email: string;
}

export interface ClientInviteStore {
  issueInvite(input: IssueInviteInput): Promise<IssuedInvite>;
  findValidInvite(plainToken: string): Promise<ValidInviteRow | null>;
  markInviteUsed(id: string): Promise<void>;
  purgeExpired(): Promise<number>;
}

// ---- SQLite -----------------------------------------------------

export const createSqliteClientInviteStore = (
  db: RoomixDatabase = openRoomixDatabase(),
): ClientInviteStore => ({
  async issueInvite({ userId, tenantId, email, invitedBy, requestedIp, userAgent }) {
    const plain = crypto.randomBytes(TOKEN_BYTES).toString("base64url");
    const id = randomTokenId();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + INVITE_TOKEN_TTL_MS);
    db.prepare(
      `INSERT INTO client_invite_tokens
         (id, user_id, tenant_id, email, token_hash, created_at, expires_at, used_at, invited_by, requested_ip_hash, user_agent_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
    ).run(
      id,
      userId,
      tenantId,
      email,
      hashToken(plain),
      now.toISOString(),
      expiresAt.toISOString(),
      invitedBy || null,
      hashOptional(requestedIp),
      hashOptional(userAgent),
    );
    return { id, token: plain, expiresAt };
  },
  async findValidInvite(plainToken) {
    const trimmed = String(plainToken || "").trim();
    if (!trimmed) return null;
    const row = db
      .prepare(
        `SELECT id, user_id, email, expires_at, used_at
           FROM client_invite_tokens
          WHERE token_hash = ?
          LIMIT 1`,
      )
      .get(hashToken(trimmed)) as
      | { id: string; user_id: string; email: string; expires_at: string; used_at: string | null }
      | undefined;
    if (!row) return null;
    if (row.used_at) return null;
    const expires = new Date(row.expires_at);
    if (!Number.isFinite(expires.getTime()) || expires.getTime() < Date.now()) return null;
    return { id: row.id, userId: row.user_id, email: row.email };
  },
  async markInviteUsed(id) {
    db.prepare(
      `UPDATE client_invite_tokens
          SET used_at = ?
        WHERE id = ? AND used_at IS NULL`,
    ).run(new Date().toISOString(), id);
  },
  async purgeExpired() {
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const result = db
      .prepare(`DELETE FROM client_invite_tokens WHERE expires_at < ?`)
      .run(cutoff);
    return Number(result.changes || 0);
  },
});

// ---- Postgres ---------------------------------------------------

export const createPostgresClientInviteStore = (
  pool: RoomixPostgresPool = openPostgresPool(),
): ClientInviteStore => ({
  async issueInvite({ userId, tenantId, email, invitedBy, requestedIp, userAgent }) {
    const plain = crypto.randomBytes(TOKEN_BYTES).toString("base64url");
    const id = randomTokenId();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + INVITE_TOKEN_TTL_MS);
    await pool.query(
      `INSERT INTO client_invite_tokens
         (id, user_id, tenant_id, email, token_hash, created_at, expires_at, used_at, invited_by, requested_ip_hash, user_agent_hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7, NULL, $8, $9, $10)`,
      [
        id,
        userId,
        tenantId,
        email,
        hashToken(plain),
        now.toISOString(),
        expiresAt.toISOString(),
        invitedBy || null,
        hashOptional(requestedIp),
        hashOptional(userAgent),
      ],
    );
    return { id, token: plain, expiresAt };
  },
  async findValidInvite(plainToken) {
    const trimmed = String(plainToken || "").trim();
    if (!trimmed) return null;
    const result = await pool.query<{
      id: string;
      user_id: string;
      email: string;
      expires_at: string;
      used_at: string | null;
    }>(
      `SELECT id, user_id, email, expires_at::text AS expires_at, used_at::text AS used_at
         FROM client_invite_tokens
        WHERE token_hash = $1
        LIMIT 1`,
      [hashToken(trimmed)],
    );
    const row = result.rows[0];
    if (!row) return null;
    if (row.used_at) return null;
    const expires = new Date(row.expires_at);
    if (!Number.isFinite(expires.getTime()) || expires.getTime() < Date.now()) return null;
    return { id: row.id, userId: row.user_id, email: row.email };
  },
  async markInviteUsed(id) {
    await pool.query(
      `UPDATE client_invite_tokens
          SET used_at = $1
        WHERE id = $2 AND used_at IS NULL`,
      [new Date().toISOString(), id],
    );
  },
  async purgeExpired() {
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const result = await pool.query(
      `DELETE FROM client_invite_tokens WHERE expires_at < $1`,
      [cutoff],
    );
    return Number(result.rowCount || 0);
  },
});

// ---- Singleton -------------------------------------------------

let cachedStore: ClientInviteStore | null = null;

export const getClientInviteStore = (): ClientInviteStore => {
  if (cachedStore) return cachedStore;
  cachedStore =
    getDatabaseProvider() === "postgres"
      ? createPostgresClientInviteStore()
      : createSqliteClientInviteStore();
  return cachedStore;
};

/** Test/teardown hook so callers can drop a cached store bound to a closed DB. */
export const resetClientInviteStoreCache = () => {
  cachedStore = null;
};
