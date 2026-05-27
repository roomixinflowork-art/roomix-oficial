// Roomix Platform Console — password reset token repository.
//
// Dual-provider (SQLite + Postgres) mirror of the rest of the data
// layer. Stores ONLY hashed tokens; the plaintext token returned by
// `issueToken()` exists transiently in the caller (server.ts) and is
// embedded in the URL/email — never persisted.
//
// Lifecycle:
//   issueToken({userId, ...})        → row created, plaintext returned
//   findValidToken(plainToken)       → returns userId if valid + unused + not expired
//   markTokenUsed(id)                → single-use guard
//   purgeExpired()                   → janitor (called best-effort on writes)

import crypto from "node:crypto";
import {
  getDatabaseProvider,
  openPostgresPool,
  openRoomixDatabase,
  type RoomixDatabase,
  type RoomixPostgresPool,
} from "./database.ts";

export const RESET_TOKEN_TTL_MS = 30 * 60 * 1000;
const TOKEN_BYTES = 32;

const hashToken = (plain: string): string =>
  crypto.createHash("sha256").update(plain, "utf8").digest("hex");

const hashOptional = (value: string | null | undefined): string | null => {
  if (!value) return null;
  return crypto
    .createHash("sha256")
    .update(`roomix-pw-reset-v1::${value}`, "utf8")
    .digest("hex")
    .slice(0, 32);
};

const randomTokenId = () =>
  `pw-reset-${crypto.randomBytes(6).toString("hex")}-${Date.now().toString(36)}`;

export interface IssueTokenInput {
  userId: string;
  requestedIp?: string | null;
  userAgent?: string | null;
}

export interface IssuedToken {
  id: string;
  /** Plaintext — caller surfaces in URL/email. Never logged, never re-fetchable. */
  token: string;
  expiresAt: Date;
}

export interface ValidTokenRow {
  id: string;
  userId: string;
}

export interface PasswordResetStore {
  issueToken(input: IssueTokenInput): Promise<IssuedToken>;
  findValidToken(plainToken: string): Promise<ValidTokenRow | null>;
  markTokenUsed(id: string): Promise<void>;
  purgeExpired(): Promise<number>;
}

// ---- SQLite -----------------------------------------------------

export const createSqlitePasswordResetStore = (db: RoomixDatabase = openRoomixDatabase()): PasswordResetStore => ({
  async issueToken({ userId, requestedIp, userAgent }) {
    const plain = crypto.randomBytes(TOKEN_BYTES).toString("base64url");
    const id = randomTokenId();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + RESET_TOKEN_TTL_MS);
    db.prepare(
      `INSERT INTO platform_password_reset_tokens
         (id, user_id, token_hash, created_at, expires_at, used_at, requested_ip_hash, user_agent_hash)
       VALUES (?, ?, ?, ?, ?, NULL, ?, ?)`,
    ).run(
      id,
      userId,
      hashToken(plain),
      now.toISOString(),
      expiresAt.toISOString(),
      hashOptional(requestedIp),
      hashOptional(userAgent),
    );
    return { id, token: plain, expiresAt };
  },
  async findValidToken(plainToken) {
    const trimmed = String(plainToken || "").trim();
    if (!trimmed) return null;
    const row = db
      .prepare(
        `SELECT id, user_id, expires_at, used_at
           FROM platform_password_reset_tokens
          WHERE token_hash = ?
          LIMIT 1`,
      )
      .get(hashToken(trimmed)) as
      | { id: string; user_id: string; expires_at: string; used_at: string | null }
      | undefined;
    if (!row) return null;
    if (row.used_at) return null;
    const expires = new Date(row.expires_at);
    if (!Number.isFinite(expires.getTime()) || expires.getTime() < Date.now()) return null;
    return { id: row.id, userId: row.user_id };
  },
  async markTokenUsed(id) {
    db.prepare(
      `UPDATE platform_password_reset_tokens
          SET used_at = ?
        WHERE id = ? AND used_at IS NULL`,
    ).run(new Date().toISOString(), id);
  },
  async purgeExpired() {
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const result = db
      .prepare(`DELETE FROM platform_password_reset_tokens WHERE expires_at < ?`)
      .run(cutoff);
    return Number(result.changes || 0);
  },
});

// ---- Postgres ---------------------------------------------------

export const createPostgresPasswordResetStore = (
  pool: RoomixPostgresPool = openPostgresPool(),
): PasswordResetStore => ({
  async issueToken({ userId, requestedIp, userAgent }) {
    const plain = crypto.randomBytes(TOKEN_BYTES).toString("base64url");
    const id = randomTokenId();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + RESET_TOKEN_TTL_MS);
    await pool.query(
      `INSERT INTO platform_password_reset_tokens
         (id, user_id, token_hash, created_at, expires_at, used_at, requested_ip_hash, user_agent_hash)
       VALUES ($1, $2, $3, $4, $5, NULL, $6, $7)`,
      [
        id,
        userId,
        hashToken(plain),
        now.toISOString(),
        expiresAt.toISOString(),
        hashOptional(requestedIp),
        hashOptional(userAgent),
      ],
    );
    return { id, token: plain, expiresAt };
  },
  async findValidToken(plainToken) {
    const trimmed = String(plainToken || "").trim();
    if (!trimmed) return null;
    const result = await pool.query<{
      id: string;
      user_id: string;
      expires_at: string;
      used_at: string | null;
    }>(
      `SELECT id, user_id, expires_at::text AS expires_at, used_at::text AS used_at
         FROM platform_password_reset_tokens
        WHERE token_hash = $1
        LIMIT 1`,
      [hashToken(trimmed)],
    );
    const row = result.rows[0];
    if (!row) return null;
    if (row.used_at) return null;
    const expires = new Date(row.expires_at);
    if (!Number.isFinite(expires.getTime()) || expires.getTime() < Date.now()) return null;
    return { id: row.id, userId: row.user_id };
  },
  async markTokenUsed(id) {
    await pool.query(
      `UPDATE platform_password_reset_tokens
          SET used_at = $1
        WHERE id = $2 AND used_at IS NULL`,
      [new Date().toISOString(), id],
    );
  },
  async purgeExpired() {
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const result = await pool.query(
      `DELETE FROM platform_password_reset_tokens WHERE expires_at < $1`,
      [cutoff],
    );
    return Number(result.rowCount || 0);
  },
});

// ---- Singleton -------------------------------------------------

let cachedStore: PasswordResetStore | null = null;

export const getPasswordResetStore = (): PasswordResetStore => {
  if (cachedStore) return cachedStore;
  cachedStore =
    getDatabaseProvider() === "postgres"
      ? createPostgresPasswordResetStore()
      : createSqlitePasswordResetStore();
  return cachedStore;
};

// Password policy + scrypt hash mirror the same primitives used by
// scripts/console-account.ts and scripts/db-seed.ts so all paths
// produce comparable hashes.
export const makeScryptHash = (password: string): string => {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${hash}`;
};

export const validatePasswordPolicy = (password: string): string | null => {
  if (typeof password !== "string") return "PASSWORD_REQUIRED";
  if (password.length < 12) return "PASSWORD_TOO_SHORT";
  if (password.length > 256) return "PASSWORD_TOO_LONG";
  if (!/[a-zA-Z]/.test(password)) return "PASSWORD_LETTERS_REQUIRED";
  if (!/[0-9]/.test(password)) return "PASSWORD_NUMBERS_REQUIRED";
  return null;
};
