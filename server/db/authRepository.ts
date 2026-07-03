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
  AUTH_SESSION_TTL_SECONDS,
  getAuthLockoutPolicy,
  getRetryAfterSeconds,
  hashAuthThrottleKey,
  normalizeAuthEmail,
  normalizeAccountType,
  SecurityError,
  permissionsForRole,
  sanitizeAuditDetails,
  toSecurityRole,
  type AuthThrottleScope,
  type AuthContext,
  type QaAuthUser,
} from "../security.ts";

export type PersistentUserRow = {
  id: string;
  tenant_id: string;
  email: string;
  name: string;
  password_hash: string;
  security_role: string;
  account_type?: string | null;
  status: string;
  session_version: number;
  mfa_enabled?: boolean | number;
  mfa_method?: string | null;
  /** Timestamp of the CURRENT (most recent) successful login, or null. */
  last_login_at?: string | Date | null;
  /** Timestamp of the login BEFORE the current one — surfaced as `lastLoginAt`. */
  previous_login_at?: string | Date | null;
  preferred_language?: string | null;
};

/**
 * Encrypted-at-rest MFA secret material for a single user. `mfaSecret` is the
 * ciphertext produced by encryptField(); recovery code hashes are sha256.
 * NEVER contains a plaintext secret or plaintext recovery code.
 */
export type MfaSecretRecord = {
  userId: string;
  tenantId: string;
  mfaEnabled: boolean;
  mfaMethod: string | null;
  /** AES-256-GCM ciphertext of the base32 TOTP secret, or null if none enrolled. */
  encryptedSecret: string | null;
  /** sha256 hashes of remaining (unconsumed) single-use recovery codes. */
  recoveryCodeHashes: string[];
};

export type MfaChallengeRecord = {
  id: string;
  tenantId: string;
  userId: string;
  method: string;
  status: "pending" | "approved" | "failed" | "expired" | "cancelled";
  attempts: number;
  expiresAt: Date;
  consumedAt: Date | null;
};

export type MfaChallengeVerifyResult =
  | { status: "ok"; challenge: MfaChallengeRecord }
  | { status: "not_found" }
  | { status: "expired" }
  | { status: "consumed" }
  | { status: "too_many_attempts"; attempts: number };

export type PersistentPropertyRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
  workspace_id: string;
  name: string;
  code: string;
  status: string;
};

export type ChannelManagerEntitlement = {
  included: boolean;
  source: "superadmin" | "feature_flag" | "plan" | "env" | "none";
  planCode?: string;
};

export type PersistentSessionResolution =
  | { status: "ok"; sessionId: string; user: QaAuthUser }
  | { status: "invalid" | "revoked" | "expired"; sessionId?: string; userId?: string; tenantId?: string };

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

export type PersistentAuditLog = {
  id: string;
  tenantId?: string;
  organizationId?: string;
  propertyId?: string;
  actorUserId?: string;
  actorRole?: string;
  eventType: string;
  action: string;
  entityType: string;
  entityId?: string;
  severity: "info" | "warning" | "error";
  metadata: Record<string, unknown>;
  ip?: string;
  userAgent?: string;
  createdAt: string;
};

export type PersistentAuditLogFilter = {
  tenantId?: string;
  propertyId?: string;
  eventType?: string;
  severity?: "info" | "warning" | "error";
  limit?: number;
};

export type AuthLoginThrottleInput = {
  email: string;
  ip: string;
};

export type AuthLoginThrottleResult = {
  allowed: boolean;
  locked: boolean;
  retryAfterSeconds: number;
  lockedUntil?: Date;
  failureCount?: number;
  keyHashes: {
    ip: string;
    email: string;
  };
};

export type PersistentAuthStore = {
  provider: DatabaseProvider;
  close(): Promise<void>;
  findActiveUserByEmail(email: string): Promise<PersistentUserRow | null>;
  getUserById(userId: string): Promise<PersistentUserRow | null>;
  buildAuthUser(userId: string): Promise<QaAuthUser | null>;
  assessLoginThrottle(input: AuthLoginThrottleInput): Promise<AuthLoginThrottleResult>;
  recordLoginFailure(input: AuthLoginThrottleInput): Promise<AuthLoginThrottleResult>;
  resetLoginThrottle(input: AuthLoginThrottleInput): Promise<void>;
  /**
   * Stamp a successful login. Shifts users.last_login_at -> previous_login_at,
   * then sets last_login_at = now(). Call this on EVERY successful auth (login,
   * MFA-verified login, invite acceptance) right before building the session so
   * the subsequently-built auth user exposes `lastLoginAt` = the PREVIOUS login.
   * Returns the previous login timestamp (ISO) for convenience, or null.
   */
  recordLogin(userId: string): Promise<string | null>;
  updatePreferredLanguage(userId: string, language: string): Promise<QaAuthUser | null>;
  createSession(user: QaAuthUser): Promise<{ token: string; sessionId: string; expiresAt: Date }>;
  resolveSessionToken(token?: string): Promise<PersistentSessionResolution>;
  revokeSessionToken(token?: string): Promise<PersistentSessionResolution>;
  assertUserPropertyAccess(context: AuthContext, propertyId: string): Promise<PersistentPropertyRow>;
  getChannelManagerEntitlement(context: AuthContext, propertyId: string): Promise<ChannelManagerEntitlement>;
  recordAudit(input: PersistentAuditInput): Promise<string>;
  listAuditLogs(input: PersistentAuditLogFilter): Promise<PersistentAuditLog[]>;
  // --- MFA (TOTP) ---------------------------------------------------------
  /** Read the encrypted MFA secret material for a user (null if user missing). */
  getMfaSecret(userId: string): Promise<MfaSecretRecord | null>;
  /**
   * Persist a PENDING enrollment: store the encrypted secret but leave
   * mfa_enabled=false. Recovery codes are not written until verify-setup.
   */
  setPendingMfaSecret(userId: string, encryptedSecret: string): Promise<void>;
  /**
   * Activate MFA after a successful verify-setup: flip mfa_enabled=true, set
   * method, persist the encrypted secret and the recovery-code hashes.
   */
  activateMfa(input: {
    userId: string;
    method: string;
    encryptedSecret: string;
    recoveryCodeHashes: string[];
  }): Promise<void>;
  /** Fully clear MFA for a user (disable + wipe secret + wipe recovery codes). */
  clearMfa(userId: string): Promise<void>;
  /**
   * Atomically consume a single recovery code hash. Returns true only if the
   * hash was present and is now removed (single-use guarantee).
   */
  consumeRecoveryCode(userId: string, codeHash: string): Promise<boolean>;
  /** Create a short-lived login MFA challenge bound to a user. */
  createMfaChallenge(input: {
    userId: string;
    tenantId: string;
    method: string;
    ttlSeconds: number;
  }): Promise<MfaChallengeRecord>;
  /** Look up a pending, unexpired challenge by id (no state mutation). */
  getMfaChallenge(challengeId: string): Promise<MfaChallengeRecord | null>;
  /** Increment the attempt counter for a challenge; returns the new count. */
  incrementMfaChallengeAttempts(challengeId: string, tenantId: string): Promise<number>;
  /** Mark a challenge as approved+consumed so it can never be replayed. */
  consumeMfaChallenge(challengeId: string, tenantId: string): Promise<void>;
  /** Mark a challenge failed (e.g. attempts exhausted). */
  failMfaChallenge(challengeId: string, tenantId: string): Promise<void>;
};

export const createOpaqueSessionToken = () => crypto.randomBytes(32).toString("base64url");

export const hashSessionToken = (token: string) =>
  crypto.createHash("sha256").update(token).digest("hex");

const nowIso = () => new Date().toISOString();

export const normalizePreferredLanguage = (value: unknown): "pt-BR" | "en" | "es" => {
  const normalized = String(value || "").trim().toLowerCase();
  if (normalized === "en" || normalized.startsWith("en-")) return "en";
  if (normalized === "es" || normalized.startsWith("es-")) return "es";
  return "pt-BR";
};

type AuthThrottleKey = {
  scope: AuthThrottleScope;
  keyHash: string;
};

type AuthThrottleRow = {
  key_scope: AuthThrottleScope;
  key_hash: string;
  failure_count: number;
  first_failed_at?: string | Date | null;
  locked_until?: string | Date | null;
};

const toDate = (value?: string | Date | null) => {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
};

const isFuture = (value?: string | Date | null) => {
  const date = toDate(value);
  return Boolean(date && date.getTime() > Date.now());
};

const getLoginThrottleKeys = (input: AuthLoginThrottleInput): AuthThrottleKey[] => [
  { scope: "ip", keyHash: hashAuthThrottleKey("ip", input.ip || "unknown") },
  { scope: "email", keyHash: hashAuthThrottleKey("email", normalizeAuthEmail(input.email) || "unknown") },
];

const getLoginThrottleKeyHashes = (input: AuthLoginThrottleInput) => ({
  ip: hashAuthThrottleKey("ip", input.ip || "unknown"),
  email: hashAuthThrottleKey("email", normalizeAuthEmail(input.email) || "unknown"),
});

const buildThrottleAssessment = (
  input: AuthLoginThrottleInput,
  rows: AuthThrottleRow[],
): AuthLoginThrottleResult => {
  const lockedRows = rows.filter((row) => isFuture(row.locked_until));
  const lockedUntil = lockedRows
    .map((row) => toDate(row.locked_until))
    .filter((date): date is Date => Boolean(date))
    .sort((a, b) => b.getTime() - a.getTime())[0];
  return {
    allowed: !lockedUntil,
    locked: Boolean(lockedUntil),
    retryAfterSeconds: getRetryAfterSeconds(lockedUntil),
    lockedUntil,
    failureCount: rows.reduce((max, row) => Math.max(max, Number(row.failure_count || 0)), 0),
    keyHashes: getLoginThrottleKeyHashes(input),
  };
};

const nextThrottleState = (row: AuthThrottleRow | undefined) => {
  const policy = getAuthLockoutPolicy();
  const now = new Date();
  const firstFailedAt = toDate(row?.first_failed_at);
  const withinWindow = Boolean(firstFailedAt && now.getTime() - firstFailedAt.getTime() <= policy.windowMs);
  const existingLock = isFuture(row?.locked_until) ? toDate(row?.locked_until) : null;
  const failureCount = withinWindow ? Number(row?.failure_count || 0) + 1 : 1;
  const lockoutStarted = failureCount >= policy.maxFailures;
  const lockedUntil = existingLock || (lockoutStarted ? new Date(now.getTime() + policy.lockoutMs) : null);
  return {
    failureCount,
    firstFailedAt: withinWindow && firstFailedAt ? firstFailedAt : now,
    lastFailedAt: now,
    lockedUntil,
  };
};

const inferAuditSeverity = (input: PersistentAuditInput): "info" | "warning" | "error" => {
  const value = `${input.severity || ""} ${input.action} ${input.eventType || ""}`.toLowerCase();
  if (/dead_letter|failed|error|blocked/.test(value)) return "error";
  if (/denied|forbidden|unauthenticated|expired|revoked|invalid|rejected/.test(value)) return "warning";
  return "info";
};

const normalizeAuditLog = (row: {
  id: string;
  tenant_id?: string | null;
  organization_id?: string | null;
  property_id?: string | null;
  actor_user_id?: string | null;
  actor_role?: string | null;
  event_type?: string | null;
  action: string;
  entity_type: string;
  entity_id?: string | null;
  severity?: string | null;
  metadata_json?: string | Record<string, unknown> | null;
  ip?: string | null;
  user_agent?: string | null;
  created_at: string | Date;
}): PersistentAuditLog => {
  let metadata: Record<string, unknown> = {};
  if (typeof row.metadata_json === "string" && row.metadata_json) {
    try {
      metadata = JSON.parse(row.metadata_json) as Record<string, unknown>;
    } catch {
      metadata = {};
    }
  } else if (row.metadata_json && typeof row.metadata_json === "object") {
    metadata = row.metadata_json as Record<string, unknown>;
  }

  return {
    id: row.id,
    tenantId: row.tenant_id || undefined,
    organizationId: row.organization_id || undefined,
    propertyId: row.property_id || undefined,
    actorUserId: row.actor_user_id || undefined,
    actorRole: row.actor_role || undefined,
    eventType: row.event_type || row.action,
    action: row.action,
    entityType: row.entity_type,
    entityId: row.entity_id || undefined,
    severity: row.severity === "warning" || row.severity === "error" ? row.severity : "info",
    metadata,
    ip: row.ip || undefined,
    userAgent: row.user_agent || undefined,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  };
};

const toIsoOrNull = (value?: string | Date | null): string | null => {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
};

const normalizeAuthUser = (user: PersistentUserRow, properties: PersistentPropertyRow[]): QaAuthUser => {
  const securityRole = toSecurityRole(user.security_role);
  const firstProperty = properties[0];
  return {
    id: user.id,
    name: user.name,
    email: user.email.toLowerCase(),
    role: securityRole,
    securityRole,
    accountType: normalizeAccountType(user.account_type, securityRole),
    passwordHash: user.password_hash,
    mfaEnabled: user.mfa_enabled === true || Number(user.mfa_enabled || 0) === 1,
    mfaMethod: user.mfa_method || undefined,
    tenantId: user.tenant_id,
    organizationId: firstProperty?.organization_id || "",
    workspaceId: firstProperty?.workspace_id || "",
    propertyIds: properties.map((property) => property.id),
    activePropertyId: firstProperty?.id,
    preferredLanguage: normalizePreferredLanguage(user.preferred_language),
    sessionVersion: Number(user.session_version || 1),
    // `lastLoginAt` is intentionally the PREVIOUS login, not the current one.
    // recordLogin() shifts last_login_at -> previous_login_at before stamping
    // the new login, so by the time the auth payload is built the "previous"
    // column holds the access right before this one.
    lastLoginAt: toIsoOrNull(user.previous_login_at),
  };
};

const isExpired = (expiresAt: string | Date) => new Date(expiresAt).getTime() <= Date.now();

/** Max verify attempts allowed against a single login MFA challenge. */
export const MFA_CHALLENGE_MAX_ATTEMPTS = 5;

/** Parse the JSON array of recovery-code hashes stored in users.mfa_recovery_codes. */
const parseRecoveryCodeHashes = (raw: unknown): string[] => {
  if (!raw) return [];
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((value): value is string => typeof value === "string");
  } catch {
    return [];
  }
};

type MfaChallengeRowShape = {
  id: string;
  tenant_id: string;
  user_id: string;
  method: string;
  status: string;
  attempts: number;
  expires_at: string | Date;
  consumed_at?: string | Date | null;
};

const normalizeMfaChallenge = (row: MfaChallengeRowShape): MfaChallengeRecord => {
  const status: MfaChallengeRecord["status"] =
    row.status === "approved" ||
    row.status === "failed" ||
    row.status === "expired" ||
    row.status === "cancelled"
      ? row.status
      : "pending";
  return {
    id: row.id,
    tenantId: row.tenant_id,
    userId: row.user_id,
    method: row.method,
    status,
    attempts: Number(row.attempts || 0),
    expiresAt: row.expires_at instanceof Date ? row.expires_at : new Date(row.expires_at),
    consumedAt: row.consumed_at ? (row.consumed_at instanceof Date ? row.consumed_at : new Date(row.consumed_at)) : null,
  };
};

const CHANNEL_MANAGER_FLAG_KEYS = [
  "channel_manager",
  "channel_manager_included",
  "roomix_channel_manager",
  "roomix.channel_manager",
];

const parseLimits = (value: unknown): Record<string, unknown> => {
  if (!value) return {};
  if (typeof value === "object") return value as Record<string, unknown>;
  try {
    return JSON.parse(String(value)) as Record<string, unknown>;
  } catch {
    return {};
  }
};

const limitsIncludeChannelManager = (limits: Record<string, unknown>) => {
  const value =
    limits.channelManager ??
    limits.channel_manager ??
    limits.channelManagerIncluded ??
    limits.channel_manager_included;
  const connectionLimit = limits.channelConnectionLimit ?? limits.channel_connection_limit;
  return (
    value === true ||
    value === "true" ||
    value === "included" ||
    (typeof connectionLimit === "number" && connectionLimit > 0) ||
    (typeof connectionLimit === "string" && Number(connectionLimit) > 0)
  );
};

const envIncludesChannelManager = (propertyId: string) =>
  (process.env.ROOMIX_CHANNEL_MANAGER_CONFIGURED_PROPERTY_IDS || "")
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean)
    .includes(propertyId.toLowerCase());

export const createSqliteAuthStore = (db = openRoomixDatabase()): PersistentAuthStore => {
  const getPropertiesForUser = (user: PersistentUserRow) => {
    if (toSecurityRole(user.security_role) === "SUPER_ADMIN_ROOMIX") {
      return db
        .prepare(
          `SELECT id, tenant_id, organization_id, workspace_id, name, code, status
           FROM properties
           WHERE tenant_id = ? AND status = 'active' AND deleted_at IS NULL
           ORDER BY name ASC`,
        )
        .all(user.tenant_id) as PersistentPropertyRow[];
    }

    return db
      .prepare(
        `SELECT p.id, p.tenant_id, p.organization_id, p.workspace_id, p.name, p.code, p.status
         FROM user_property_access a
         INNER JOIN properties p ON p.id = a.property_id
         WHERE a.user_id = ?
           AND a.tenant_id = ?
           AND p.tenant_id = a.tenant_id
           AND a.status = 'active'
           AND a.deleted_at IS NULL
           AND p.status = 'active'
           AND p.deleted_at IS NULL
         ORDER BY p.name ASC`,
      )
      .all(user.id, user.tenant_id) as PersistentPropertyRow[];
  };

  const getChannelManagerEntitlement = async (
    context: AuthContext,
    propertyId: string,
  ): Promise<ChannelManagerEntitlement> => {
    const property = await Promise.resolve(
      (db
        .prepare(
          `SELECT p.id, p.tenant_id, p.organization_id, p.workspace_id, p.name, p.code, p.status, o.plan_code
           FROM properties p
           INNER JOIN organizations o ON o.id = p.organization_id AND o.tenant_id = p.tenant_id
           WHERE p.id = ? AND p.tenant_id = ? AND p.status = 'active' AND p.deleted_at IS NULL
           LIMIT 1`,
        )
        .get(propertyId, context.tenantId) as (PersistentPropertyRow & { plan_code?: string }) | undefined) || null,
    );
    if (!property) throw new SecurityError(404, "PROPERTY_NOT_FOUND");
    if (context.securityRole === "SUPER_ADMIN_ROOMIX") {
      return { included: true, source: "superadmin", planCode: property.plan_code };
    }

    const flagRows = db
      .prepare(
        `SELECT enabled
         FROM feature_flags
         WHERE tenant_id = ?
           AND flag_key IN (${CHANNEL_MANAGER_FLAG_KEYS.map(() => "?").join(",")})
           AND deleted_at IS NULL
           AND (
             property_id = ?
             OR (property_id IS NULL AND organization_id = ?)
             OR (property_id IS NULL AND organization_id IS NULL)
           )
         ORDER BY CASE
           WHEN property_id = ? THEN 0
           WHEN organization_id = ? THEN 1
           ELSE 2
         END
         LIMIT 1`,
      )
      .all(
        context.tenantId,
        ...CHANNEL_MANAGER_FLAG_KEYS,
        propertyId,
        property.organization_id,
        propertyId,
        property.organization_id,
      ) as { enabled: number | boolean }[];
    if (flagRows.length > 0) {
      return {
        included: flagRows[0].enabled === true || Number(flagRows[0].enabled) === 1,
        source: "feature_flag",
        planCode: property.plan_code,
      };
    }

    const subscriptionPlan = db
      .prepare(
        `SELECT p.code, p.limits_json
         FROM subscriptions s
         INNER JOIN plans p ON p.id = s.plan_id
         WHERE s.tenant_id = ?
           AND s.organization_id = ?
           AND (s.property_id = ? OR s.property_id IS NULL)
           AND s.status IN ('trial', 'active')
           AND s.deleted_at IS NULL
         ORDER BY CASE WHEN s.property_id = ? THEN 0 ELSE 1 END
         LIMIT 1`,
      )
      .get(context.tenantId, property.organization_id, propertyId, propertyId) as
      | { code: string; limits_json: unknown }
      | undefined;
    if (subscriptionPlan && limitsIncludeChannelManager(parseLimits(subscriptionPlan.limits_json))) {
      return { included: true, source: "plan", planCode: subscriptionPlan.code };
    }
    if (envIncludesChannelManager(propertyId)) {
      return { included: true, source: "env", planCode: property.plan_code };
    }
    return { included: false, source: "none", planCode: property.plan_code };
  };

  const getUserById = async (userId: string) =>
    (db
      .prepare(
        `SELECT id, tenant_id, email, name, password_hash, security_role, account_type, status, session_version, mfa_enabled, mfa_method, last_login_at, previous_login_at, preferred_language
         FROM users
         WHERE id = ? AND status = 'active' AND deleted_at IS NULL
         LIMIT 1`,
      )
      .get(userId) as PersistentUserRow | undefined) || null;

  const buildAuthUser = async (userId: string) => {
    const user = await getUserById(userId);
    if (!user) return null;
    return normalizeAuthUser(user, getPropertiesForUser(user));
  };

  const recordLogin = async (userId: string): Promise<string | null> => {
    // Read the current last_login_at FIRST so we can return the value that is
    // about to become "previous". The shift is a single UPDATE so it is atomic.
    const before = db
      .prepare(`SELECT last_login_at FROM users WHERE id = ? LIMIT 1`)
      .get(userId) as { last_login_at?: string | null } | undefined;
    const previous = before?.last_login_at ? toIsoOrNull(before.last_login_at) : null;
    const now = nowIso();
    db.prepare(
      `UPDATE users
          SET previous_login_at = last_login_at,
              last_login_at = ?,
              updated_at = ?
        WHERE id = ?`,
    ).run(now, now, userId);
    return previous;
  };

  const updatePreferredLanguage = async (userId: string, language: string) => {
    const preferredLanguage = normalizePreferredLanguage(language);
    db.prepare(
      `UPDATE users
          SET preferred_language = ?,
              updated_at = ?
        WHERE id = ? AND status = 'active' AND deleted_at IS NULL`,
    ).run(preferredLanguage, nowIso(), userId);
    return buildAuthUser(userId);
  };

  const recordAudit = async (input: PersistentAuditInput) => {
    const id = crypto.randomUUID();
    const sanitizedMetadata = sanitizeAuditDetails(input.metadata);
    db.prepare(
      `INSERT INTO audit_logs (
        id, tenant_id, organization_id, property_id, actor_user_id, actor_role, event_type, action, entity_type, entity_id, severity, metadata_json, ip, user_agent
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
      inferAuditSeverity(input),
      sanitizedMetadata ? JSON.stringify(sanitizedMetadata) : null,
      input.ip || null,
      input.userAgent || null,
    );
    return id;
  };

  const listAuditLogs = async (input: PersistentAuditLogFilter) => {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (input.tenantId) {
      clauses.push("tenant_id = ?");
      params.push(input.tenantId);
    }
    if (input.propertyId) {
      clauses.push("property_id = ?");
      params.push(input.propertyId);
    }
    if (input.eventType) {
      clauses.push("event_type = ?");
      params.push(input.eventType);
    }
    if (input.severity) {
      clauses.push("severity = ?");
      params.push(input.severity);
    }
    const limit = Math.max(1, Math.min(500, Number(input.limit || 100)));
    params.push(limit);
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = db
      .prepare(
        `SELECT id, tenant_id, organization_id, property_id, actor_user_id, actor_role, event_type,
                action, entity_type, entity_id, severity, metadata_json, ip, user_agent, created_at
         FROM audit_logs
         ${where}
         ORDER BY created_at DESC
         LIMIT ?`,
      )
      .all(...params) as Parameters<typeof normalizeAuditLog>[0][];
    return rows.map(normalizeAuditLog);
  };

  const resolveSessionToken = async (token?: string): Promise<PersistentSessionResolution> => {
    if (!token) return { status: "invalid" };
    const sessionHash = hashSessionToken(token);
    const session = db
      .prepare(
        `SELECT id, tenant_id, user_id, expires_at, revoked_at
         FROM auth_sessions
         WHERE session_hash = ?
         LIMIT 1`,
      )
      .get(sessionHash) as
      | { id: string; tenant_id: string; user_id: string; expires_at: string; revoked_at?: string | null }
      | undefined;
    if (!session) return { status: "invalid" };
    if (session.revoked_at) {
      return { status: "revoked", sessionId: session.id, userId: session.user_id, tenantId: session.tenant_id };
    }
    if (isExpired(session.expires_at)) {
      db.prepare("UPDATE auth_sessions SET revoked_at = COALESCE(revoked_at, ?), updated_at = ? WHERE id = ?").run(
        nowIso(),
        nowIso(),
        session.id,
      );
      return { status: "expired", sessionId: session.id, userId: session.user_id, tenantId: session.tenant_id };
    }
    const user = await buildAuthUser(session.user_id);
    if (!user) return { status: "invalid", sessionId: session.id, userId: session.user_id, tenantId: session.tenant_id };
    return { status: "ok", sessionId: session.id, user };
  };

  const getThrottleRows = async (input: AuthLoginThrottleInput) => {
    const rows: AuthThrottleRow[] = [];
    for (const key of getLoginThrottleKeys(input)) {
      const row = db
        .prepare(
          `SELECT key_scope, key_hash, failure_count, first_failed_at, locked_until
           FROM auth_login_throttles
           WHERE key_scope = ? AND key_hash = ?
           LIMIT 1`,
        )
        .get(key.scope, key.keyHash) as AuthThrottleRow | undefined;
      if (row) rows.push(row);
    }
    return rows;
  };

  const assessLoginThrottle = async (input: AuthLoginThrottleInput) =>
    buildThrottleAssessment(input, await getThrottleRows(input));

  const recordLoginFailure = async (input: AuthLoginThrottleInput) => {
    for (const key of getLoginThrottleKeys(input)) {
      const row = db
        .prepare(
          `SELECT key_scope, key_hash, failure_count, first_failed_at, locked_until
           FROM auth_login_throttles
           WHERE key_scope = ? AND key_hash = ?
           LIMIT 1`,
        )
        .get(key.scope, key.keyHash) as AuthThrottleRow | undefined;
      const state = nextThrottleState(row);
      db.prepare(
        `INSERT INTO auth_login_throttles (
          id, key_scope, key_hash, failure_count, first_failed_at, last_failed_at, locked_until, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(key_scope, key_hash) DO UPDATE SET
          failure_count = excluded.failure_count,
          first_failed_at = excluded.first_failed_at,
          last_failed_at = excluded.last_failed_at,
          locked_until = excluded.locked_until,
          updated_at = excluded.updated_at`,
      ).run(
        crypto.randomUUID(),
        key.scope,
        key.keyHash,
        state.failureCount,
        state.firstFailedAt.toISOString(),
        state.lastFailedAt.toISOString(),
        state.lockedUntil?.toISOString() || null,
        nowIso(),
        nowIso(),
      );
    }
    return assessLoginThrottle(input);
  };

  const resetLoginThrottle = async (input: AuthLoginThrottleInput) => {
    for (const key of getLoginThrottleKeys(input)) {
      db.prepare("DELETE FROM auth_login_throttles WHERE key_scope = ? AND key_hash = ?").run(key.scope, key.keyHash);
    }
  };

  const getMfaSecret = async (userId: string): Promise<MfaSecretRecord | null> => {
    const row = db
      .prepare(
        `SELECT id, tenant_id, mfa_enabled, mfa_method, mfa_secret, mfa_recovery_codes
         FROM users
         WHERE id = ? AND status = 'active' AND deleted_at IS NULL
         LIMIT 1`,
      )
      .get(userId) as
      | {
          id: string;
          tenant_id: string;
          mfa_enabled: number | boolean;
          mfa_method: string | null;
          mfa_secret: string | null;
          mfa_recovery_codes: string | null;
        }
      | undefined;
    if (!row) return null;
    return {
      userId: row.id,
      tenantId: row.tenant_id,
      mfaEnabled: row.mfa_enabled === true || Number(row.mfa_enabled || 0) === 1,
      mfaMethod: row.mfa_method || null,
      encryptedSecret: row.mfa_secret || null,
      recoveryCodeHashes: parseRecoveryCodeHashes(row.mfa_recovery_codes),
    };
  };

  const setPendingMfaSecret = async (userId: string, encryptedSecret: string) => {
    db.prepare("UPDATE users SET mfa_secret = ?, updated_at = ? WHERE id = ?").run(
      encryptedSecret,
      nowIso(),
      userId,
    );
  };

  const activateMfa = async (input: {
    userId: string;
    method: string;
    encryptedSecret: string;
    recoveryCodeHashes: string[];
  }) => {
    db.prepare(
      `UPDATE users
       SET mfa_enabled = 1, mfa_method = ?, mfa_secret = ?, mfa_recovery_codes = ?, updated_at = ?
       WHERE id = ?`,
    ).run(input.method, input.encryptedSecret, JSON.stringify(input.recoveryCodeHashes), nowIso(), input.userId);
  };

  const clearMfa = async (userId: string) => {
    db.prepare(
      `UPDATE users
       SET mfa_enabled = 0, mfa_method = NULL, mfa_secret = NULL, mfa_recovery_codes = NULL, updated_at = ?
       WHERE id = ?`,
    ).run(nowIso(), userId);
  };

  const consumeRecoveryCode = async (userId: string, codeHash: string) => {
    const record = await getMfaSecret(userId);
    if (!record) return false;
    if (!record.recoveryCodeHashes.includes(codeHash)) return false;
    const remaining = record.recoveryCodeHashes.filter((hash) => hash !== codeHash);
    db.prepare("UPDATE users SET mfa_recovery_codes = ?, updated_at = ? WHERE id = ? AND tenant_id = ?").run(
      JSON.stringify(remaining),
      nowIso(),
      userId,
      record.tenantId,
    );
    return true;
  };

  const createMfaChallenge = async (input: {
    userId: string;
    tenantId: string;
    method: string;
    ttlSeconds: number;
  }): Promise<MfaChallengeRecord> => {
    const id = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + Math.max(30, input.ttlSeconds) * 1000);
    // challenge_hash is NOT NULL in the schema; we don't need a secret payload
    // for TOTP (the code is verified against the user's stored secret), so we
    // store a random opaque value purely to satisfy the column.
    const challengeHash = crypto.randomBytes(16).toString("hex");
    db.prepare(
      `INSERT INTO auth_mfa_challenges (id, tenant_id, user_id, method, challenge_hash, status, attempts, expires_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?)`,
    ).run(id, input.tenantId, input.userId, input.method, challengeHash, expiresAt.toISOString(), nowIso(), nowIso());
    return {
      id,
      tenantId: input.tenantId,
      userId: input.userId,
      method: input.method,
      status: "pending",
      attempts: 0,
      expiresAt,
      consumedAt: null,
    };
  };

  const getMfaChallenge = async (challengeId: string): Promise<MfaChallengeRecord | null> => {
    const row = db
      .prepare(
        `SELECT id, tenant_id, user_id, method, status, attempts, expires_at, consumed_at
         FROM auth_mfa_challenges
         WHERE id = ?
         LIMIT 1`,
      )
      .get(challengeId) as MfaChallengeRowShape | undefined;
    return row ? normalizeMfaChallenge(row) : null;
  };

  const incrementMfaChallengeAttempts = async (challengeId: string, tenantId: string) => {
    db.prepare("UPDATE auth_mfa_challenges SET attempts = attempts + 1, updated_at = ? WHERE id = ? AND tenant_id = ?").run(
      nowIso(),
      challengeId,
      tenantId,
    );
    const row = db.prepare("SELECT attempts FROM auth_mfa_challenges WHERE id = ? AND tenant_id = ?").get(challengeId, tenantId) as
      | { attempts: number }
      | undefined;
    return Number(row?.attempts || 0);
  };

  const consumeMfaChallenge = async (challengeId: string, tenantId: string) => {
    db.prepare(
      "UPDATE auth_mfa_challenges SET status = 'approved', consumed_at = ?, updated_at = ? WHERE id = ? AND tenant_id = ?",
    ).run(nowIso(), nowIso(), challengeId, tenantId);
  };

  const failMfaChallenge = async (challengeId: string, tenantId: string) => {
    db.prepare("UPDATE auth_mfa_challenges SET status = 'failed', updated_at = ? WHERE id = ? AND tenant_id = ?").run(
      nowIso(),
      challengeId,
      tenantId,
    );
  };

  return {
    provider: "sqlite",
    async close() {
      db.close();
    },
    async findActiveUserByEmail(email: string) {
      const rows = db
        .prepare(
          `SELECT id, tenant_id, email, name, password_hash, security_role, account_type, status, session_version, mfa_enabled, mfa_method, last_login_at, previous_login_at
           FROM users
           WHERE lower(email) = lower(?) AND status = 'active' AND deleted_at IS NULL`,
        )
        .all(email) as PersistentUserRow[];
      return rows.length === 1 ? rows[0] : null;
    },
    getUserById,
    buildAuthUser,
    assessLoginThrottle,
    recordLoginFailure,
    resetLoginThrottle,
    recordLogin,
    async createSession(user: QaAuthUser) {
      const token = createOpaqueSessionToken();
      const sessionId = crypto.randomUUID();
      const expiresAt = new Date(Date.now() + AUTH_SESSION_TTL_SECONDS * 1000);
      db.prepare(
        `INSERT INTO auth_sessions (id, tenant_id, user_id, session_hash, expires_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(sessionId, user.tenantId, user.id, hashSessionToken(token), expiresAt.toISOString(), nowIso(), nowIso());
      return { token, sessionId, expiresAt };
    },
    resolveSessionToken,
    async revokeSessionToken(token?: string) {
      const resolved = await resolveSessionToken(token);
      if (!token || resolved.status === "invalid") return resolved;
      const sessionHash = hashSessionToken(token);
      db.prepare("UPDATE auth_sessions SET revoked_at = COALESCE(revoked_at, ?), updated_at = ? WHERE session_hash = ?").run(
        nowIso(),
        nowIso(),
        sessionHash,
      );
      return resolved;
    },
    async assertUserPropertyAccess(context: AuthContext, propertyId: string) {
      if (!propertyId) throw new SecurityError(400, "PROPERTY_REQUIRED");
      const property = db
        .prepare(
          `SELECT id, tenant_id, organization_id, workspace_id, name, code, status
           FROM properties
           WHERE id = ? AND tenant_id = ? AND status = 'active' AND deleted_at IS NULL
           LIMIT 1`,
        )
        .get(propertyId, context.tenantId) as PersistentPropertyRow | undefined;
      if (!property) throw new SecurityError(404, "PROPERTY_NOT_FOUND");
      if (context.canAccessAllProperties || context.securityRole === "SUPER_ADMIN_ROOMIX") return property;
      const access = db
        .prepare(
          `SELECT id
           FROM user_property_access
           WHERE tenant_id = ? AND property_id = ? AND user_id = ? AND status = 'active' AND deleted_at IS NULL
           LIMIT 1`,
        )
        .get(context.tenantId, propertyId, context.actorUserId);
      if (!access || !context.allowedPropertyIds.includes(propertyId)) throw new SecurityError(403, "PROPERTY_FORBIDDEN");
      return property;
    },
    getChannelManagerEntitlement,
    updatePreferredLanguage,
    recordAudit,
    listAuditLogs,
    getMfaSecret,
    setPendingMfaSecret,
    activateMfa,
    clearMfa,
    consumeRecoveryCode,
    createMfaChallenge,
    getMfaChallenge,
    incrementMfaChallengeAttempts,
    consumeMfaChallenge,
    failMfaChallenge,
  };
};

export const createPostgresAuthStore = (pool = openPostgresPool()): PersistentAuthStore => {
  const getUserById = async (userId: string) => {
    const result = await pool.query<PersistentUserRow>(
      `SELECT id, tenant_id, email, name, password_hash, security_role, account_type, status, session_version, mfa_enabled, mfa_method,
              last_login_at::text AS last_login_at, previous_login_at::text AS previous_login_at, preferred_language
       FROM users
       WHERE id = $1 AND status = 'active' AND deleted_at IS NULL
       LIMIT 1`,
      [userId],
    );
    return result.rows[0] || null;
  };

  const getPropertiesForUser = async (user: PersistentUserRow) => {
    if (toSecurityRole(user.security_role) === "SUPER_ADMIN_ROOMIX") {
      const result = await pool.query<PersistentPropertyRow>(
        `SELECT id, tenant_id, organization_id, workspace_id, name, code, status
         FROM properties
         WHERE tenant_id = $1 AND status = 'active' AND deleted_at IS NULL
         ORDER BY name ASC`,
        [user.tenant_id],
      );
      return result.rows;
    }

    const result = await pool.query<PersistentPropertyRow>(
      `SELECT p.id, p.tenant_id, p.organization_id, p.workspace_id, p.name, p.code, p.status
       FROM user_property_access a
       INNER JOIN properties p ON p.id = a.property_id
       WHERE a.user_id = $1
         AND a.tenant_id = $2
         AND p.tenant_id = a.tenant_id
         AND a.status = 'active'
         AND a.deleted_at IS NULL
         AND p.status = 'active'
         AND p.deleted_at IS NULL
       ORDER BY p.name ASC`,
      [user.id, user.tenant_id],
    );
    return result.rows;
  };

  const getChannelManagerEntitlement = async (
    context: AuthContext,
    propertyId: string,
  ): Promise<ChannelManagerEntitlement> => {
    const propertyResult = await pool.query<PersistentPropertyRow & { plan_code?: string }>(
      `SELECT p.id, p.tenant_id, p.organization_id, p.workspace_id, p.name, p.code, p.status, o.plan_code
       FROM properties p
       INNER JOIN organizations o ON o.id = p.organization_id AND o.tenant_id = p.tenant_id
       WHERE p.id = $1 AND p.tenant_id = $2 AND p.status = 'active' AND p.deleted_at IS NULL
       LIMIT 1`,
      [propertyId, context.tenantId],
    );
    const property = propertyResult.rows[0];
    if (!property) throw new SecurityError(404, "PROPERTY_NOT_FOUND");
    if (context.securityRole === "SUPER_ADMIN_ROOMIX") {
      return { included: true, source: "superadmin", planCode: property.plan_code };
    }

    const flagResult = await pool.query<{ enabled: boolean }>(
      `SELECT enabled
       FROM feature_flags
       WHERE tenant_id = $1
         AND flag_key = ANY($2)
         AND deleted_at IS NULL
         AND (
           property_id = $3
           OR (property_id IS NULL AND organization_id = $4)
           OR (property_id IS NULL AND organization_id IS NULL)
         )
       ORDER BY CASE
         WHEN property_id = $3 THEN 0
         WHEN organization_id = $4 THEN 1
         ELSE 2
       END
       LIMIT 1`,
      [context.tenantId, CHANNEL_MANAGER_FLAG_KEYS, propertyId, property.organization_id],
    );
    if (flagResult.rows[0]) {
      return {
        included: Boolean(flagResult.rows[0].enabled),
        source: "feature_flag",
        planCode: property.plan_code,
      };
    }

    const subscriptionPlan = await pool.query<{ code: string; limits_json: unknown }>(
      `SELECT p.code, p.limits_json
       FROM subscriptions s
       INNER JOIN plans p ON p.id = s.plan_id
       WHERE s.tenant_id = $1
         AND s.organization_id = $2
         AND (s.property_id = $3 OR s.property_id IS NULL)
         AND s.status IN ('trial', 'active')
         AND s.deleted_at IS NULL
       ORDER BY CASE WHEN s.property_id = $3 THEN 0 ELSE 1 END
       LIMIT 1`,
      [context.tenantId, property.organization_id, propertyId],
    );
    const plan = subscriptionPlan.rows[0];
    if (plan && limitsIncludeChannelManager(parseLimits(plan.limits_json))) {
      return { included: true, source: "plan", planCode: plan.code };
    }
    if (envIncludesChannelManager(propertyId)) {
      return { included: true, source: "env", planCode: property.plan_code };
    }
    return { included: false, source: "none", planCode: property.plan_code };
  };

  const buildAuthUser = async (userId: string) => {
    const user = await getUserById(userId);
    if (!user) return null;
    return normalizeAuthUser(user, await getPropertiesForUser(user));
  };

  const recordLogin = async (userId: string): Promise<string | null> => {
    // RETURNING gives us the OLD last_login_at (the value that just became
    // "previous") in the same statement, so there is no read-then-write race.
    const result = await pool.query<{ previous_login_at: string | null }>(
      `UPDATE users
          SET previous_login_at = last_login_at,
              last_login_at = now(),
              updated_at = now()
        WHERE id = $1
      RETURNING previous_login_at::text AS previous_login_at`,
      [userId],
    );
    return toIsoOrNull(result.rows[0]?.previous_login_at ?? null);
  };

  const updatePreferredLanguage = async (userId: string, language: string) => {
    const preferredLanguage = normalizePreferredLanguage(language);
    await pool.query(
      `UPDATE users
          SET preferred_language = $1,
              updated_at = now()
        WHERE id = $2 AND status = 'active' AND deleted_at IS NULL`,
      [preferredLanguage, userId],
    );
    return buildAuthUser(userId);
  };

  const recordAudit = async (input: PersistentAuditInput) => {
    const id = crypto.randomUUID();
    const sanitizedMetadata = sanitizeAuditDetails(input.metadata);
    await pool.query(
      `INSERT INTO audit_logs (
        id, tenant_id, organization_id, property_id, actor_user_id, actor_role, event_type, action, entity_type, entity_id, severity, metadata_json, ip, user_agent
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, $14)`,
      [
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
        inferAuditSeverity(input),
        sanitizedMetadata ? JSON.stringify(sanitizedMetadata) : null,
        input.ip || null,
        input.userAgent || null,
      ],
    );
    return id;
  };

  const listAuditLogs = async (input: PersistentAuditLogFilter) => {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (input.tenantId) {
      params.push(input.tenantId);
      clauses.push(`tenant_id = $${params.length}`);
    }
    if (input.propertyId) {
      params.push(input.propertyId);
      clauses.push(`property_id = $${params.length}`);
    }
    if (input.eventType) {
      params.push(input.eventType);
      clauses.push(`event_type = $${params.length}`);
    }
    if (input.severity) {
      params.push(input.severity);
      clauses.push(`severity = $${params.length}`);
    }
    const limit = Math.max(1, Math.min(500, Number(input.limit || 100)));
    params.push(limit);
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const result = await pool.query<Parameters<typeof normalizeAuditLog>[0]>(
      `SELECT id, tenant_id, organization_id, property_id, actor_user_id, actor_role, event_type,
              action, entity_type, entity_id, severity, metadata_json, ip, user_agent, created_at
       FROM audit_logs
       ${where}
       ORDER BY created_at DESC
       LIMIT $${params.length}`,
      params,
    );
    return result.rows.map(normalizeAuditLog);
  };

  const resolveSessionToken = async (token?: string): Promise<PersistentSessionResolution> => {
    if (!token) return { status: "invalid" };
    const result = await pool.query<{
      id: string;
      tenant_id: string;
      user_id: string;
      expires_at: Date;
      revoked_at: Date | null;
    }>(
      `SELECT id, tenant_id, user_id, expires_at, revoked_at
       FROM auth_sessions
       WHERE session_hash = $1
       LIMIT 1`,
      [hashSessionToken(token)],
    );
    const session = result.rows[0];
    if (!session) return { status: "invalid" };
    if (session.revoked_at) {
      return { status: "revoked", sessionId: session.id, userId: session.user_id, tenantId: session.tenant_id };
    }
    if (isExpired(session.expires_at)) {
      await pool.query(
        "UPDATE auth_sessions SET revoked_at = COALESCE(revoked_at, now()), updated_at = now() WHERE id = $1",
        [session.id],
      );
      return { status: "expired", sessionId: session.id, userId: session.user_id, tenantId: session.tenant_id };
    }
    const user = await buildAuthUser(session.user_id);
    if (!user) return { status: "invalid", sessionId: session.id, userId: session.user_id, tenantId: session.tenant_id };
    return { status: "ok", sessionId: session.id, user };
  };

  const getThrottleRows = async (input: AuthLoginThrottleInput) => {
    const rows: AuthThrottleRow[] = [];
    for (const key of getLoginThrottleKeys(input)) {
      const result = await pool.query<AuthThrottleRow>(
        `SELECT key_scope, key_hash, failure_count, first_failed_at, locked_until
         FROM auth_login_throttles
         WHERE key_scope = $1 AND key_hash = $2
         LIMIT 1`,
        [key.scope, key.keyHash],
      );
      if (result.rows[0]) rows.push(result.rows[0]);
    }
    return rows;
  };

  const assessLoginThrottle = async (input: AuthLoginThrottleInput) =>
    buildThrottleAssessment(input, await getThrottleRows(input));

  const recordLoginFailure = async (input: AuthLoginThrottleInput) => {
    for (const key of getLoginThrottleKeys(input)) {
      const current = await pool.query<AuthThrottleRow>(
        `SELECT key_scope, key_hash, failure_count, first_failed_at, locked_until
         FROM auth_login_throttles
         WHERE key_scope = $1 AND key_hash = $2
         LIMIT 1`,
        [key.scope, key.keyHash],
      );
      const state = nextThrottleState(current.rows[0]);
      await pool.query(
        `INSERT INTO auth_login_throttles (
          id, key_scope, key_hash, failure_count, first_failed_at, last_failed_at, locked_until, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, now(), now())
        ON CONFLICT(key_scope, key_hash) DO UPDATE SET
          failure_count = excluded.failure_count,
          first_failed_at = excluded.first_failed_at,
          last_failed_at = excluded.last_failed_at,
          locked_until = excluded.locked_until,
          updated_at = now()`,
        [
          crypto.randomUUID(),
          key.scope,
          key.keyHash,
          state.failureCount,
          state.firstFailedAt,
          state.lastFailedAt,
          state.lockedUntil,
        ],
      );
    }
    return assessLoginThrottle(input);
  };

  const resetLoginThrottle = async (input: AuthLoginThrottleInput) => {
    for (const key of getLoginThrottleKeys(input)) {
      await pool.query("DELETE FROM auth_login_throttles WHERE key_scope = $1 AND key_hash = $2", [
        key.scope,
        key.keyHash,
      ]);
    }
  };

  const getMfaSecret = async (userId: string): Promise<MfaSecretRecord | null> => {
    const result = await pool.query<{
      id: string;
      tenant_id: string;
      mfa_enabled: boolean;
      mfa_method: string | null;
      mfa_secret: string | null;
      mfa_recovery_codes: string | null;
    }>(
      `SELECT id, tenant_id, mfa_enabled, mfa_method, mfa_secret, mfa_recovery_codes
       FROM users
       WHERE id = $1 AND status = 'active' AND deleted_at IS NULL
       LIMIT 1`,
      [userId],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      userId: row.id,
      tenantId: row.tenant_id,
      mfaEnabled: Boolean(row.mfa_enabled),
      mfaMethod: row.mfa_method || null,
      encryptedSecret: row.mfa_secret || null,
      recoveryCodeHashes: parseRecoveryCodeHashes(row.mfa_recovery_codes),
    };
  };

  const setPendingMfaSecret = async (userId: string, encryptedSecret: string) => {
    await pool.query("UPDATE users SET mfa_secret = $1, updated_at = now() WHERE id = $2", [
      encryptedSecret,
      userId,
    ]);
  };

  const activateMfa = async (input: {
    userId: string;
    method: string;
    encryptedSecret: string;
    recoveryCodeHashes: string[];
  }) => {
    await pool.query(
      `UPDATE users
       SET mfa_enabled = true, mfa_method = $1, mfa_secret = $2, mfa_recovery_codes = $3, updated_at = now()
       WHERE id = $4`,
      [input.method, input.encryptedSecret, JSON.stringify(input.recoveryCodeHashes), input.userId],
    );
  };

  const clearMfa = async (userId: string) => {
    await pool.query(
      `UPDATE users
       SET mfa_enabled = false, mfa_method = NULL, mfa_secret = NULL, mfa_recovery_codes = NULL, updated_at = now()
       WHERE id = $1`,
      [userId],
    );
  };

  const consumeRecoveryCode = async (userId: string, codeHash: string) => {
    const record = await getMfaSecret(userId);
    if (!record) return false;
    if (!record.recoveryCodeHashes.includes(codeHash)) return false;
    const remaining = record.recoveryCodeHashes.filter((hash) => hash !== codeHash);
    // Guard against a concurrent consume of the same code: only update when the
    // current stored set still contains the hash (compare against what we read).
    const result = await pool.query(
      `UPDATE users
       SET mfa_recovery_codes = $1, updated_at = now()
       WHERE id = $2 AND tenant_id = $3 AND mfa_recovery_codes = $4`,
      [JSON.stringify(remaining), userId, record.tenantId, JSON.stringify(record.recoveryCodeHashes)],
    );
    return (result.rowCount || 0) === 1;
  };

  const createMfaChallenge = async (input: {
    userId: string;
    tenantId: string;
    method: string;
    ttlSeconds: number;
  }): Promise<MfaChallengeRecord> => {
    const id = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + Math.max(30, input.ttlSeconds) * 1000);
    const challengeHash = crypto.randomBytes(16).toString("hex");
    await pool.query(
      `INSERT INTO auth_mfa_challenges (id, tenant_id, user_id, method, challenge_hash, status, attempts, expires_at)
       VALUES ($1, $2, $3, $4, $5, 'pending', 0, $6)`,
      [id, input.tenantId, input.userId, input.method, challengeHash, expiresAt],
    );
    return {
      id,
      tenantId: input.tenantId,
      userId: input.userId,
      method: input.method,
      status: "pending",
      attempts: 0,
      expiresAt,
      consumedAt: null,
    };
  };

  const getMfaChallenge = async (challengeId: string): Promise<MfaChallengeRecord | null> => {
    const result = await pool.query<MfaChallengeRowShape>(
      `SELECT id, tenant_id, user_id, method, status, attempts, expires_at, consumed_at
       FROM auth_mfa_challenges
       WHERE id = $1
       LIMIT 1`,
      [challengeId],
    );
    return result.rows[0] ? normalizeMfaChallenge(result.rows[0]) : null;
  };

  const incrementMfaChallengeAttempts = async (challengeId: string, tenantId: string) => {
    const result = await pool.query<{ attempts: number }>(
      "UPDATE auth_mfa_challenges SET attempts = attempts + 1, updated_at = now() WHERE id = $1 AND tenant_id = $2 RETURNING attempts",
      [challengeId, tenantId],
    );
    return Number(result.rows[0]?.attempts || 0);
  };

  const consumeMfaChallenge = async (challengeId: string, tenantId: string) => {
    await pool.query(
      "UPDATE auth_mfa_challenges SET status = 'approved', consumed_at = now(), updated_at = now() WHERE id = $1 AND tenant_id = $2",
      [challengeId, tenantId],
    );
  };

  const failMfaChallenge = async (challengeId: string, tenantId: string) => {
    await pool.query("UPDATE auth_mfa_challenges SET status = 'failed', updated_at = now() WHERE id = $1 AND tenant_id = $2", [
      challengeId,
      tenantId,
    ]);
  };

  return {
    provider: "postgres",
    async close() {
      await closePostgresPool(pool);
    },
    async findActiveUserByEmail(email: string) {
      const result = await pool.query<PersistentUserRow>(
        `SELECT id, tenant_id, email, name, password_hash, security_role, account_type, status, session_version, mfa_enabled, mfa_method,
                last_login_at::text AS last_login_at, previous_login_at::text AS previous_login_at
         FROM users
         WHERE lower(email) = lower($1) AND status = 'active' AND deleted_at IS NULL`,
        [email],
      );
      return result.rows.length === 1 ? result.rows[0] : null;
    },
    getUserById,
    buildAuthUser,
    assessLoginThrottle,
    recordLoginFailure,
    resetLoginThrottle,
    recordLogin,
    async createSession(user: QaAuthUser) {
      const token = createOpaqueSessionToken();
      const sessionId = crypto.randomUUID();
      const expiresAt = new Date(Date.now() + AUTH_SESSION_TTL_SECONDS * 1000);
      await pool.query(
        `INSERT INTO auth_sessions (id, tenant_id, user_id, session_hash, expires_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [sessionId, user.tenantId, user.id, hashSessionToken(token), expiresAt],
      );
      return { token, sessionId, expiresAt };
    },
    resolveSessionToken,
    async revokeSessionToken(token?: string) {
      const resolved = await resolveSessionToken(token);
      if (!token || resolved.status === "invalid") return resolved;
      await pool.query(
        "UPDATE auth_sessions SET revoked_at = COALESCE(revoked_at, now()), updated_at = now() WHERE session_hash = $1",
        [hashSessionToken(token)],
      );
      return resolved;
    },
    async assertUserPropertyAccess(context: AuthContext, propertyId: string) {
      if (!propertyId) throw new SecurityError(400, "PROPERTY_REQUIRED");
      const propertyResult = await pool.query<PersistentPropertyRow>(
        `SELECT id, tenant_id, organization_id, workspace_id, name, code, status
         FROM properties
         WHERE id = $1 AND tenant_id = $2 AND status = 'active' AND deleted_at IS NULL
         LIMIT 1`,
        [propertyId, context.tenantId],
      );
      const property = propertyResult.rows[0];
      if (!property) throw new SecurityError(404, "PROPERTY_NOT_FOUND");
      if (context.canAccessAllProperties || context.securityRole === "SUPER_ADMIN_ROOMIX") return property;
      const access = await pool.query<{ id: string }>(
        `SELECT id
         FROM user_property_access
         WHERE tenant_id = $1 AND property_id = $2 AND user_id = $3 AND status = 'active' AND deleted_at IS NULL
         LIMIT 1`,
        [context.tenantId, propertyId, context.actorUserId],
      );
      if (access.rowCount !== 1 || !context.allowedPropertyIds.includes(propertyId)) {
        throw new SecurityError(403, "PROPERTY_FORBIDDEN");
      }
      return property;
    },
    getChannelManagerEntitlement,
    updatePreferredLanguage,
    recordAudit,
    listAuditLogs,
    getMfaSecret,
    setPendingMfaSecret,
    activateMfa,
    clearMfa,
    consumeRecoveryCode,
    createMfaChallenge,
    getMfaChallenge,
    incrementMfaChallengeAttempts,
    consumeMfaChallenge,
    failMfaChallenge,
  };
};

export const createConfiguredAuthStore = () =>
  getDatabaseProvider() === "postgres" ? createPostgresAuthStore() : createSqliteAuthStore();
