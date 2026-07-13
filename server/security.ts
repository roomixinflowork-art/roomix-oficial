import crypto from "crypto";
import type { NextFunction, Request, Response } from "express";
import { readChannelManagerMode } from "./channelManagerMode.ts";

export type LegacyAuthRole = "SUPER_ADMIN" | "QA" | "OWNER" | "RECEPTION" | "HOUSEKEEPING";

export type SecurityRole =
  | "SUPER_ADMIN_ROOMIX"
  | "TENANT_OWNER"
  | "PROPERTY_ADMIN"
  | "MANAGER"
  | "FRONT_DESK"
  | "HOUSEKEEPING"
  | "FINANCE"
  | "VIEWER";

/**
 * Principal type, orthogonal to SecurityRole.
 *
 * security_role answers what a user can do. account_type answers who the user
 * is for commercial-entitlement purposes. Internal Roomix principals are
 * exempt from commercial gates, while customers and demo accounts remain gated.
 */
export type AccountType = "CUSTOMER" | "DEMO" | "EMPLOYEE" | "SUPER_ADMIN" | "OWNER";

export const ACCOUNT_TYPES: readonly AccountType[] = [
  "CUSTOMER",
  "DEMO",
  "EMPLOYEE",
  "SUPER_ADMIN",
  "OWNER",
];

const INTERNAL_ACCOUNT_TYPES: ReadonlySet<AccountType> = new Set(["EMPLOYEE", "SUPER_ADMIN", "OWNER"]);

export const isInternalAccountType = (accountType: AccountType): boolean =>
  INTERNAL_ACCOUNT_TYPES.has(accountType);

export const normalizeAccountType = (
  value: string | null | undefined,
  securityRole?: SecurityRole,
): AccountType => {
  const normalized = String(value || "").trim().toUpperCase();
  const known = (ACCOUNT_TYPES as readonly string[]).includes(normalized)
    ? (normalized as AccountType)
    : null;

  if (securityRole === "SUPER_ADMIN_ROOMIX") {
    return known && isInternalAccountType(known) ? known : "SUPER_ADMIN";
  }
  if (known) return known;
  return "CUSTOMER";
};

export interface EntitlementDecision {
  accountType: AccountType;
  isInternal: boolean;
  commercialGatesApply: boolean;
}

export const resolveEntitlement = (input: { accountType: AccountType }): EntitlementDecision => {
  const isInternal = isInternalAccountType(input.accountType);
  return {
    accountType: input.accountType,
    isInternal,
    commercialGatesApply: !isInternal,
  };
};

export type Permission =
  | "properties:create"
  | "reservations:read"
  | "reservations:write"
  | "reservations:delete"
  | "guests:read"
  | "guests:write"
  | "guests:delete"
  | "documents:read"
  | "documents:write"
  | "finance:read"
  | "finance:write"
  | "settings:read"
  | "settings:write"
  | "housekeeping:read"
  | "housekeeping:write"
  | "inventory:read"
  | "inventory:write"
  | "inventory:delete"
  | "inventory:pos_view"
  | "inventory:manage_items"
  | "inventory:adjust_stock"
  | "inventory:view_cost"
  | "inventory:create_sale"
  | "inventory:apply_discount"
  | "inventory:cancel_sale"
  | "inventory:view_history"
  | "inventory:view_reports"
  | "inventory:export"
  | "rates:read"
  | "rates:write"
  | "rates:delete"
  | "rates:apply"
  | "rates:history"
  | "users:manage"
  | "channel:read"
  | "channel:write"
  | "channel:advanced"
  | "integrations:write"
  | "compliance:read"
  | "compliance:write"
  | "compliance:diagnose"
  | "commercial:read"
  | "commercial:write"
  | "commercial:diagnose"
  | "audit:read"
  | "reports:view"
  | "reports:export"
  | "reports:view_financial";

export interface QaAuthUser {
  id: string;
  name: string;
  email: string;
  role: LegacyAuthRole | SecurityRole;
  securityRole: SecurityRole;
  accountType?: AccountType;
  passwordHash: string;
  mfaEnabled?: boolean;
  mfaMethod?: string;
  tenantId: string;
  organizationId: string;
  workspaceId: string;
  propertyIds: string[];
  activePropertyId?: string;
  preferredLanguage?: string;
  sessionVersion: number;
  /**
   * ISO timestamp of the user's PREVIOUS login (the access before the current
   * one), or null/undefined if they have never logged in before. This is NOT
   * the current session's login — see authRepository.recordLogin().
   */
  lastLoginAt?: string | null;
}

export interface SessionPayload {
  sub: string;
  email: string;
  exp: number;
  iat: number;
  sv: number;
}

export interface AuthContext {
  user: QaAuthUser;
  actorUserId: string;
  tenantId: string;
  organizationId: string;
  workspaceId: string;
  role: LegacyAuthRole | SecurityRole;
  securityRole: SecurityRole;
  accountType?: AccountType;
  entitlement?: EntitlementDecision;
  permissions: Permission[];
  allowedPropertyIds: string[];
  activePropertyId?: string;
  canAccessAllProperties: boolean;
  resolvedPropertyId?: string;
  // Set when the request is authenticated as an agent service principal
  // (header x-roomix-service-token) rather than a human session. Such a
  // context carries permissions: [] so every requireDbPermission guard and
  // requirePlatformSuperadmin guard rejects it — defense in depth behind the
  // approval queue. agentId names which agent (e.g. "jarvis").
  isServicePrincipal?: boolean;
  agentId?: string;
}

export interface AuditEvent {
  id: string;
  actor_user_id?: string;
  actor_role?: SecurityRole;
  tenant_id?: string;
  organization_id?: string;
  property_id?: string;
  action: string;
  resource_type: string;
  resource_id?: string;
  timestamp: string;
  ip?: string;
  user_agent?: string;
  metadata?: Record<string, unknown>;
}

declare global {
  namespace Express {
    interface Request {
      security?: AuthContext;
      persistedAuditKeys?: Set<string>;
    }
  }
}

export class SecurityError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message = code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const AUTH_COOKIE_NAME = "roomix_session";
export const AUTH_SESSION_TTL_SECONDS = Number(process.env.AUTH_SESSION_TTL_SECONDS || 60 * 60 * 8);
export const AUTH_LOGIN_LOCKOUT_MAX_FAILURES = Number(process.env.ROOMIX_AUTH_LOCKOUT_MAX_FAILURES || 5);
export const AUTH_LOGIN_LOCKOUT_WINDOW_MS = Number(process.env.ROOMIX_AUTH_LOCKOUT_WINDOW_MS || 15 * 60 * 1000);
export const AUTH_LOGIN_LOCKOUT_MS = Number(process.env.ROOMIX_AUTH_LOCKOUT_MS || 15 * 60 * 1000);

export type AuthThrottleScope = "ip" | "email";

export const normalizeAuthEmail = (email: string) => String(email || "").trim().toLowerCase();

export const hashAuthThrottleKey = (scope: AuthThrottleScope | "rate", value: string) =>
  crypto
    .createHash("sha256")
    .update(`roomix-auth:${scope}:${String(value || "").trim().toLowerCase()}`)
    .digest("hex");

export const getAuthLockoutPolicy = () => ({
  maxFailures: Math.max(1, Number(process.env.ROOMIX_AUTH_LOCKOUT_MAX_FAILURES || AUTH_LOGIN_LOCKOUT_MAX_FAILURES)),
  windowMs: Math.max(1_000, Number(process.env.ROOMIX_AUTH_LOCKOUT_WINDOW_MS || AUTH_LOGIN_LOCKOUT_WINDOW_MS)),
  lockoutMs: Math.max(1_000, Number(process.env.ROOMIX_AUTH_LOCKOUT_MS || AUTH_LOGIN_LOCKOUT_MS)),
});

export const getRetryAfterSeconds = (lockedUntil?: Date | string | null) => {
  if (!lockedUntil) return 0;
  const timestamp = lockedUntil instanceof Date ? lockedUntil.getTime() : new Date(lockedUntil).getTime();
  if (!Number.isFinite(timestamp)) return 0;
  return Math.max(0, Math.ceil((timestamp - Date.now()) / 1000));
};

/**
 * True when this user must complete an MFA challenge to finish logging in.
 *
 * This is now driven ONLY by whether the user has ALREADY ENROLLED
 * (`user.mfaEnabled`). It is intentionally independent of
 * `ROOMIX_MFA_REQUIRED`: once an operator has set up TOTP, they must always
 * pass it — turning the global flag off must never silently downgrade an
 * enrolled account's security. Enrollment is opt-in via
 * `mfaLoginRequirement`, so this can never lock out a user who never enrolled.
 */
export const isMfaRequiredForUser = (user: Pick<QaAuthUser, "mfaEnabled">) => Boolean(user.mfaEnabled);

/** Whether org-wide MFA enforcement is switched on. Default OFF (unset/false). */
export const isMfaEnforcementEnabled = () => process.env.ROOMIX_MFA_REQUIRED === "true";

export type MfaLoginRequirement = "challenge" | "enroll" | "none";

/**
 * Decide, at login time, what (if anything) MFA demands of this user. The three
 * outcomes are all NON-lockout — each has a forward path the UI can act on:
 *
 *   • "challenge" — the user is enrolled, so they must pass a TOTP/recovery
 *                   challenge before a session is issued. Applies regardless of
 *                   the global flag (enrolled accounts stay protected).
 *   • "enroll"    — enforcement is ON and this is a SUPER_ADMIN_ROOMIX who has
 *                   NOT yet enrolled. We must route them to enrollment, not hand
 *                   out a session, and not dead-end them.
 *   • "none"      — nothing required; issue the session normally. This is the
 *                   default for everyone while enforcement is OFF, which is why
 *                   flipping the flag can never lock anyone out by itself.
 */
export const mfaLoginRequirement = (
  user: Pick<QaAuthUser, "mfaEnabled" | "securityRole">,
): MfaLoginRequirement => {
  if (isMfaRequiredForUser(user)) return "challenge";
  if (isMfaEnforcementEnabled() && user.securityRole === "SUPER_ADMIN_ROOMIX") return "enroll";
  return "none";
};

export const validatePasswordPolicy = (password: string) => {
  const minLength = Math.max(8, Number(process.env.ROOMIX_PASSWORD_MIN_LENGTH || 12));
  const failures: string[] = [];
  if (password.length < minLength) failures.push("min_length");
  if (!/[A-Z]/.test(password)) failures.push("uppercase");
  if (!/[a-z]/.test(password)) failures.push("lowercase");
  if (!/[0-9]/.test(password)) failures.push("number");
  if (!/[^A-Za-z0-9]/.test(password)) failures.push("symbol");
  return { ok: failures.length === 0, failures, minLength };
};

const ROLE_PERMISSIONS: Record<SecurityRole, Permission[]> = {
  SUPER_ADMIN_ROOMIX: [
    "properties:create",
    "reservations:read",
    "reservations:write",
    "reservations:delete",
    "guests:read",
    "guests:write",
    "guests:delete",
    "documents:read",
    "documents:write",
    "finance:read",
    "finance:write",
    "settings:read",
    "settings:write",
    "housekeeping:read",
    "housekeeping:write",
    "inventory:read",
    "inventory:write",
    "inventory:delete",
    "inventory:pos_view",
    "inventory:manage_items",
    "inventory:adjust_stock",
    "inventory:view_cost",
    "inventory:create_sale",
    "inventory:apply_discount",
    "inventory:cancel_sale",
    "inventory:view_history",
    "inventory:view_reports",
    "inventory:export",
    "rates:read",
    "rates:write",
    "rates:delete",
    "rates:apply",
    "rates:history",
    "users:manage",
    "channel:read",
    "channel:write",
    "channel:advanced",
    "integrations:write",
    "compliance:read",
    "compliance:write",
    "compliance:diagnose",
    "commercial:read",
    "commercial:write",
    "commercial:diagnose",
    "audit:read",
    "reports:view",
    "reports:export",
    "reports:view_financial",
  ],
  TENANT_OWNER: [
    "properties:create",
    "reservations:read",
    "reservations:write",
    "reservations:delete",
    "guests:read",
    "guests:write",
    "guests:delete",
    "documents:read",
    "documents:write",
    "finance:read",
    "finance:write",
    "settings:read",
    "settings:write",
    "housekeeping:read",
    "housekeeping:write",
    "inventory:read",
    "inventory:write",
    "inventory:delete",
    "inventory:pos_view",
    "inventory:manage_items",
    "inventory:adjust_stock",
    "inventory:view_cost",
    "inventory:create_sale",
    "inventory:apply_discount",
    "inventory:cancel_sale",
    "inventory:view_history",
    "inventory:view_reports",
    "inventory:export",
    "rates:read",
    "rates:write",
    "rates:delete",
    "rates:apply",
    "rates:history",
    "users:manage",
    "channel:read",
    "channel:write",
    "integrations:write",
    "compliance:read",
    "compliance:write",
    "commercial:read",
    "commercial:write",
    "reports:view",
    "reports:export",
    "reports:view_financial",
  ],
  PROPERTY_ADMIN: [
    "reservations:read",
    "reservations:write",
    "reservations:delete",
    "guests:read",
    "guests:write",
    "guests:delete",
    "documents:read",
    "documents:write",
    "finance:read",
    "finance:write",
    "settings:read",
    "settings:write",
    "housekeeping:read",
    "housekeeping:write",
    "inventory:read",
    "inventory:write",
    "inventory:delete",
    "inventory:pos_view",
    "inventory:manage_items",
    "inventory:adjust_stock",
    "inventory:view_cost",
    "inventory:create_sale",
    "inventory:apply_discount",
    "inventory:cancel_sale",
    "inventory:view_history",
    "inventory:view_reports",
    "inventory:export",
    "rates:read",
    "rates:write",
    "rates:delete",
    "rates:apply",
    "rates:history",
    "users:manage",
    "channel:read",
    "channel:write",
    "integrations:write",
    "compliance:read",
    "compliance:write",
    "commercial:read",
    "commercial:write",
    "reports:view",
    "reports:export",
    "reports:view_financial",
  ],
  MANAGER: [
    "reservations:read",
    "reservations:write",
    "guests:read",
    "guests:write",
    "documents:read",
    "finance:read",
    "settings:read",
    "housekeeping:read",
    "housekeeping:write",
    "inventory:read",
    "inventory:write",
    "inventory:pos_view",
    "inventory:manage_items",
    "inventory:adjust_stock",
    "inventory:view_cost",
    "inventory:create_sale",
    "inventory:apply_discount",
    "inventory:cancel_sale",
    "inventory:view_history",
    "inventory:view_reports",
    "inventory:export",
    "rates:read",
    "rates:write",
    "rates:apply",
    "channel:read",
    "compliance:read",
    "commercial:read",
    "commercial:write",
    "reports:view",
    "reports:export",
    "reports:view_financial",
  ],
  FRONT_DESK: [
    "reservations:read",
    "reservations:write",
    "guests:read",
    "guests:write",
    "documents:read",
    "housekeeping:read",
    "inventory:read",
    "inventory:pos_view",
    "inventory:create_sale",
    "inventory:view_history",
    "rates:read",
    "channel:read",
    "compliance:read",
    "commercial:read",
    "reports:view",
  ],
  HOUSEKEEPING: [
    "reservations:read",
    "settings:read",
    "housekeeping:read",
    "housekeeping:write",
    "inventory:read",
    "inventory:write",
    "inventory:pos_view",
    "inventory:view_history",
  ],
  FINANCE: [
    "reservations:read",
    "guests:read",
    "finance:read",
    "finance:write",
    "documents:read",
    "commercial:read",
    "commercial:write",
    "reports:view",
    "reports:view_financial",
  ],
  VIEWER: [
    "reservations:read",
    "guests:read",
    "settings:read",
    "housekeeping:read",
    "inventory:read",
    "inventory:pos_view",
    "inventory:view_history",
    "inventory:view_reports",
    "rates:read",
    "channel:read",
    "commercial:read",
    "reports:view",
  ],
};

const ROLE_ALIASES: Record<string, SecurityRole> = {
  SUPER_ADMIN: "SUPER_ADMIN_ROOMIX",
  QA: "SUPER_ADMIN_ROOMIX",
  OWNER: "TENANT_OWNER",
  ACCOUNT_OWNER: "TENANT_OWNER",
  RECEPTION: "FRONT_DESK",
  HOUSEKEEPING: "HOUSEKEEPING",
  SUPER_ADMIN_ROOMIX: "SUPER_ADMIN_ROOMIX",
  TENANT_OWNER: "TENANT_OWNER",
  PROPERTY_ADMIN: "PROPERTY_ADMIN",
  MANAGER: "MANAGER",
  FRONT_DESK: "FRONT_DESK",
  FINANCE: "FINANCE",
  VIEWER: "VIEWER",
};

const authUserDefinitions: {
  suffix: string;
  role: LegacyAuthRole;
  defaultName: string;
  defaultEmail: string;
  defaultPropertyIds: string[];
  preferredLanguage?: string;
}[] = [
  {
    suffix: "SUPER_ADMIN",
    role: "SUPER_ADMIN",
    defaultName: "Superadmin Interno",
    defaultEmail: "superadmin@roomix.test",
    defaultPropertyIds: ["prop-01", "prop-02", "prop-03"],
    preferredLanguage: "pt-BR",
  },
  {
    suffix: "QA_MARYNA",
    role: "QA",
    defaultName: "QA Maryna",
    defaultEmail: "maryna.qa@roomix.test",
    defaultPropertyIds: ["prop-01", "prop-02", "prop-03"],
    preferredLanguage: "pt-BR",
  },
  {
    suffix: "OWNER",
    role: "OWNER",
    defaultName: "Proprietario Teste",
    defaultEmail: "owner@roomix.test",
    defaultPropertyIds: ["prop-01"],
    preferredLanguage: "pt-BR",
  },
  {
    suffix: "RECEPTION",
    role: "RECEPTION",
    defaultName: "Recepcao Teste",
    defaultEmail: "reception@roomix.test",
    defaultPropertyIds: ["prop-01"],
    preferredLanguage: "pt-BR",
  },
  {
    suffix: "HOUSEKEEPING",
    role: "HOUSEKEEPING",
    defaultName: "Governanca Teste",
    defaultEmail: "housekeeping@roomix.test",
    defaultPropertyIds: ["prop-01"],
    preferredLanguage: "pt-BR",
  },
];

export const getAuthRuntimeSecret = () =>
  process.env.ROOMIX_AUTH_SECRET ||
  process.env.JWT_SECRET ||
  (process.env.NODE_ENV === "production" ? "" : crypto.randomBytes(32).toString("hex"));

export const parseListEnv = (value?: string) =>
  (value || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

export const toSecurityRole = (role: string): SecurityRole => ROLE_ALIASES[role] || "VIEWER";

export const permissionsForRole = (role: SecurityRole) => ROLE_PERMISSIONS[role] || [];

export const hasPermission = (context: AuthContext, permission: Permission) =>
  context.permissions.includes(permission);

export const isAgentActor = (context: AuthContext | undefined | null): boolean =>
  Boolean(context && context.isServicePrincipal);

export const buildAuthUsersFromEnv = (env: NodeJS.ProcessEnv = process.env): QaAuthUser[] => {
  const defaultHash = env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH || "";
  const defaultTenantId = env.ROOMIX_DEFAULT_TENANT_ID || "tenant-roomix-demo";
  const defaultOrganizationId = env.ROOMIX_DEFAULT_ORGANIZATION_ID || "org-roomix-demo";
  const defaultWorkspaceId = env.ROOMIX_DEFAULT_WORKSPACE_ID || "ws-roomix-demo";

  return authUserDefinitions
    .map((definition): QaAuthUser | null => {
      const prefix = `ROOMIX_AUTH_${definition.suffix}`;
      const passwordHash = env[`${prefix}_PASSWORD_HASH`] || defaultHash;
      if (!passwordHash) return null;

      const propertyIds =
        parseListEnv(env[`${prefix}_PROPERTY_IDS`]).length > 0
          ? parseListEnv(env[`${prefix}_PROPERTY_IDS`])
          : definition.defaultPropertyIds;
      const securityRole = toSecurityRole(env[`${prefix}_SECURITY_ROLE`] || definition.role);
      const accountType = normalizeAccountType(env[`${prefix}_ACCOUNT_TYPE`], securityRole);
      const tenantId = env[`${prefix}_TENANT_ID`] || defaultTenantId;
      const organizationId = env[`${prefix}_ORGANIZATION_ID`] || defaultOrganizationId;
      const workspaceId = env[`${prefix}_WORKSPACE_ID`] || defaultWorkspaceId;

      return {
        id: env[`${prefix}_ID`] || `qa-${definition.role.toLowerCase()}`,
        name: env[`${prefix}_NAME`] || definition.defaultName,
        email: (env[`${prefix}_EMAIL`] || definition.defaultEmail).toLowerCase(),
        role: definition.role,
        securityRole,
        accountType,
        passwordHash,
        mfaEnabled: env[`${prefix}_MFA_ENABLED`] === "true",
        mfaMethod: env[`${prefix}_MFA_METHOD`] || undefined,
        tenantId,
        organizationId,
        workspaceId,
        propertyIds,
        activePropertyId: env[`${prefix}_ACTIVE_PROPERTY_ID`] || propertyIds[0] || "prop-01",
        preferredLanguage: env[`${prefix}_LANGUAGE`] || definition.preferredLanguage || "pt-BR",
        sessionVersion: Number(env[`${prefix}_SESSION_VERSION`] || 1),
      } satisfies QaAuthUser;
    })
    .filter((user): user is QaAuthUser => Boolean(user));
};

export const safeAuthUser = (user: QaAuthUser) => {
  const accountType = normalizeAccountType(user.accountType, user.securityRole);
  const entitlement = resolveEntitlement({ accountType });
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    securityRole: user.securityRole,
    accountType,
    isInternalAccount: entitlement.isInternal,
    commercialGatesApply: entitlement.commercialGatesApply,
    mfaEnabled: Boolean(user.mfaEnabled),
    mfaMethod: user.mfaMethod,
    tenantId: user.tenantId,
    organizationId: user.organizationId,
    workspaceId: user.workspaceId,
    propertyIds: user.propertyIds,
    activePropertyId: user.activePropertyId,
    preferredLanguage: user.preferredLanguage,
    isPlatformUser: user.securityRole === "SUPER_ADMIN_ROOMIX",
    // Previous login (penultimate), not the current session. null until 2nd login.
    lastLoginAt: user.lastLoginAt ?? null,
  };
};

const scryptAsync = (password: string, salt: string) =>
  new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (error, derivedKey) => {
      if (error) reject(error);
      else resolve(derivedKey as Buffer);
    });
  });

export const verifyPasswordHash = async (password: string, storedHash: string) => {
  const [algorithm, salt, hash] = storedHash.split(":");
  if (algorithm !== "scrypt" || !salt || !hash) return false;
  const derivedKey = await scryptAsync(password, salt);
  const storedKey = Buffer.from(hash, "hex");
  return storedKey.length === derivedKey.length && crypto.timingSafeEqual(storedKey, derivedKey);
};

export const signSession = (payload: SessionPayload, secret = getAuthRuntimeSecret()) => {
  if (!secret) throw new SecurityError(503, "AUTH_NOT_CONFIGURED");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = crypto.createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${signature}`;
};

export const verifySession = (token?: string, secret = getAuthRuntimeSecret()) => {
  if (!token || !secret) return null;
  const [body, signature] = token.split(".");
  if (!body || !signature) return null;
  const expectedSignature = crypto.createHmac("sha256", secret).update(body).digest("base64url");
  const actual = Buffer.from(signature);
  const expected = Buffer.from(expectedSignature);
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return null;
  const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as SessionPayload;
  return payload.exp > Math.floor(Date.now() / 1000) ? payload : null;
};

export const getCookieValue = (cookieHeader: string | undefined, name: string) => {
  if (!cookieHeader) return undefined;
  const cookies = cookieHeader.split(";").map((cookie) => cookie.trim());
  const target = cookies.find((cookie) => cookie.startsWith(`${name}=`));
  return target ? decodeURIComponent(target.slice(name.length + 1)) : undefined;
};

const isSecureRuntime = () =>
  process.env.APP_URL?.startsWith("https://") || process.env.NODE_ENV === "production";

export const buildSessionCookie = (token: string) =>
  [
    `${AUTH_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${AUTH_SESSION_TTL_SECONDS}`,
    isSecureRuntime() ? "Secure" : "",
  ]
    .filter(Boolean)
    .join("; ");

export const clearSessionCookie = () =>
  [
    `${AUTH_COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
    isSecureRuntime() ? "Secure" : "",
  ]
    .filter(Boolean)
    .join("; ");

export const createSessionForUser = (user: QaAuthUser, secret = getAuthRuntimeSecret()) =>
  signSession(
    {
      sub: user.id,
      email: user.email,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + AUTH_SESSION_TTL_SECONDS,
      sv: user.sessionVersion,
    },
    secret,
  );

export const buildAuthContext = (user: QaAuthUser): AuthContext => {
  const securityRole = user.securityRole || toSecurityRole(String(user.role));
  const accountType = normalizeAccountType(user.accountType, securityRole);
  const entitlement = resolveEntitlement({ accountType });
  const canAccessAllProperties = securityRole === "SUPER_ADMIN_ROOMIX";
  return {
    user,
    actorUserId: user.id,
    tenantId: user.tenantId,
    organizationId: user.organizationId,
    workspaceId: user.workspaceId,
    role: user.role,
    securityRole,
    accountType,
    entitlement,
    permissions: permissionsForRole(securityRole),
    allowedPropertyIds: user.propertyIds,
    activePropertyId: user.activePropertyId,
    canAccessAllProperties,
  };
};

export const assertPropertyAccess = (context: AuthContext, propertyId?: string) => {
  if (!propertyId) throw new SecurityError(400, "PROPERTY_REQUIRED");
  if (context.canAccessAllProperties || context.allowedPropertyIds.includes(propertyId)) return;
  throw new SecurityError(403, "PROPERTY_FORBIDDEN");
};

export const resolveRequestedPropertyId = (req: Request) => {
  const paramPropertyId = typeof req.params?.propertyId === "string" ? req.params.propertyId : "";
  const bodyPropertyId = typeof req.body?.propertyId === "string" ? req.body.propertyId : "";
  const queryPropertyId = typeof req.query?.propertyId === "string" ? req.query.propertyId : "";
  return paramPropertyId || bodyPropertyId || queryPropertyId || req.security?.activePropertyId || "";
};

export const getScopedPropertyContext = (context: AuthContext, propertyId: string) => {
  assertPropertyAccess(context, propertyId);
  return {
    tenantId: context.tenantId,
    organizationId: context.organizationId,
    workspaceId: context.workspaceId,
    propertyId,
    externalPropertyId: `ROOMIX-${propertyId.toUpperCase()}`,
  };
};

export const securityHeaders = (req: Request, res: Response, next: NextFunction) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (isSecureRuntime()) {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  next();
};

/**
 * Normalize an origin spec into a deduplicated, lowercase set. The
 * `allowedOrigin` argument can be:
 *   • undefined          → empty set (no allowlist enforced)
 *   • a single origin    → set of one
 *   • a comma-separated string ("https://a, https://b") → multiple
 *   • a string[]         → kept as-is
 *
 * This lets the same env (FRONTEND_ORIGIN) keep working AND lets us
 * add cross-domain front-ends (Platform Console on its own domain)
 * via EXTRA_ALLOWED_ORIGINS without touching csrf/cors call sites.
 */
const normalizeOriginSpec = (spec?: string | string[]): Set<string> => {
  if (!spec) return new Set();
  const list = Array.isArray(spec) ? spec : spec.split(",");
  return new Set(
    list
      .map((s) => String(s || "").trim())
      .filter(Boolean)
      .map((s) => s.replace(/\/$/, "")),
  );
};

export const csrfProtection = (allowedOrigin?: string | string[]) => {
  const allowed = normalizeOriginSpec(allowedOrigin);
  return (req: Request, res: Response, next: NextFunction) => {
    if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
      next();
      return;
    }
    const origin = req.headers.origin ? String(req.headers.origin).replace(/\/$/, "") : undefined;
    const forwardedProto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim();
    const requestProto = forwardedProto || req.protocol || "http";
    const sameOrigin = req.headers.host ? `${requestProto}://${req.headers.host}` : undefined;
    if (allowed.size > 0 && origin && !allowed.has(origin) && origin !== sameOrigin) {
      sendError(res, 403, "CSRF_ORIGIN_BLOCKED");
      return;
    }
    next();
  };
};

export const applyCors = (frontendOrigin?: string | string[]) => {
  const allowed = normalizeOriginSpec(frontendOrigin);
  return (req: Request, res: Response, next: NextFunction) => {
    if (allowed.size === 0) {
      next();
      return;
    }
    const origin = req.headers.origin ? String(req.headers.origin).replace(/\/$/, "") : undefined;
    // Echo back the request's Origin only when it's in the allowlist;
    // never wildcard, because we send credentialed cookies.
    if (origin && allowed.has(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Credentials", "true");
    } else if (!origin) {
      // Same-origin / non-browser callers: fall back to the first
      // allowlisted origin so legacy tooling that doesn't send Origin
      // still works (e.g. curl probes from the same host).
      const fallback = allowed.values().next().value;
      if (fallback) {
        res.setHeader("Access-Control-Allow-Origin", fallback);
        res.setHeader("Access-Control-Allow-Credentials", "true");
      }
    }
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
    if (req.method === "OPTIONS") {
      res.sendStatus(204);
      return;
    }
    next();
  };
};

export const sendError = (res: Response, status: number, code: string) => {
  res.status(status).json({ error: code });
};

export const createMemoryRateGate = ({ windowMs, max }: { windowMs: number; max: number }) => {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  return {
    consume(key: string) {
      const now = Date.now();
      const bucket = buckets.get(key);
      if (!bucket || bucket.resetAt <= now) {
        buckets.set(key, { count: 1, resetAt: now + windowMs });
        return { allowed: true, remaining: max - 1 };
      }
      if (bucket.count >= max) {
        return { allowed: false, remaining: 0 };
      }
      bucket.count += 1;
      return { allowed: true, remaining: Math.max(0, max - bucket.count) };
    },
    reset(key: string) {
      buckets.delete(key);
    },
  };
};

export const createRateLimiter = ({
  windowMs,
  max,
  keyPrefix,
}: {
  windowMs: number;
  max: number;
  keyPrefix: string;
}) => {
  const gate = createMemoryRateGate({ windowMs, max });
  return (req: Request, res: Response, next: NextFunction) => {
    const ip = getClientIp(req);
    const authSubject = req.security?.actorUserId || req.security?.user?.email || "";
    const bodyEmail = String(req.body?.email || "").toLowerCase();
    const keySubject = authSubject || bodyEmail || "anonymous";
    const key = `${keyPrefix}:${ip}:${keySubject}`;
    const result = gate.consume(key);
    if (!result.allowed) {
      recordAuditEvent(req, "rate_limit_blocked", "request", hashAuthThrottleKey("rate", key), { path: req.path });
      sendError(res, 429, "RATE_LIMITED");
      return;
    }
    next();
  };
};

export const authenticateRequired = (req: Request, res: Response, next: NextFunction) => {
  const payload = verifySession(getCookieValue(req.headers.cookie, AUTH_COOKIE_NAME));
  if (!payload) {
    sendError(res, 401, "UNAUTHENTICATED");
    return;
  }
  const user = buildAuthUsersFromEnv().find(
    (candidate) =>
      candidate.id === payload.sub &&
      candidate.email === payload.email &&
      candidate.sessionVersion === payload.sv,
  );
  if (!user) {
    sendError(res, 401, "UNAUTHENTICATED");
    return;
  }
  req.security = buildAuthContext(user);
  next();
};

export const requirePermission = (permission: Permission) => (req: Request, res: Response, next: NextFunction) => {
  if (!req.security) {
    sendError(res, 401, "UNAUTHENTICATED");
    return;
  }
  if (!hasPermission(req.security, permission)) {
    recordAuditEvent(req, "authorization_denied", "permission", permission);
    sendError(res, 403, "FORBIDDEN");
    return;
  }
  next();
};

export const requireRole = (...roles: SecurityRole[]) => (req: Request, res: Response, next: NextFunction) => {
  if (!req.security) {
    sendError(res, 401, "UNAUTHENTICATED");
    return;
  }
  if (!roles.includes(req.security.securityRole)) {
    recordAuditEvent(req, "authorization_denied", "role", roles.join(","));
    sendError(res, 403, "FORBIDDEN");
    return;
  }
  next();
};

export const requirePropertyAccess = (req: Request, res: Response, next: NextFunction) => {
  if (!req.security) {
    sendError(res, 401, "UNAUTHENTICATED");
    return;
  }
  const requestedPropertyId = resolveRequestedPropertyId(req);
  try {
    assertPropertyAccess(req.security, requestedPropertyId);
    req.security.resolvedPropertyId = requestedPropertyId;
    next();
  } catch (error) {
    handleSecurityError(error, req, res);
  }
};

export const handleSecurityError = (error: unknown, req: Request, res: Response) => {
  if (error instanceof SecurityError) {
    recordAuditEvent(req, "security_error", "request", error.code, { status: error.status });
    sendError(res, error.status, error.code);
    return;
  }
  // Non-SecurityError exceptions are unexpected (DB failure, bug, etc.). Log the
  // real cause to the runtime logs so production 500s are diagnosable; the client
  // still only ever sees the opaque INTERNAL_ERROR code.
  const detail = error instanceof Error ? `${error.message}\n${error.stack ?? ""}` : String(error);
  console.error(`[INTERNAL_ERROR] ${req.method} ${req.originalUrl ?? req.url} -> ${detail}`);
  sendError(res, 500, "INTERNAL_ERROR");
};

export const asyncRoute =
  (handler: (req: Request, res: Response, next: NextFunction) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction) => {
    handler(req, res, next).catch((error) => handleSecurityError(error, req, res));
  };

export const getClientIp = (req: Request) =>
  String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "unknown")
    .split(",")[0]
    .trim();

const SENSITIVE_KEY_PATTERN =
  /(password|secret|token|access[_-]?token|refresh[_-]?token|authorization|cookie|session|service[_-]?token|webhook|api[_-]?key|key|credential|document|passport|cpf|cnpj|rg|fnrh|credit|card|pan|cvv)/i;

export const maskSensitiveValue = (value: unknown) => {
  if (value === null || value === undefined) return value;
  if (typeof value !== "string") return "***";
  if (value.length <= 6) return "***";
  return `${value.slice(0, 3)}...${value.slice(-2)}`;
};

const sanitizeAuditValue = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map((item) => sanitizeAuditValue(item));
  if (value && typeof value === "object") return sanitizeAuditDetails(value);
  return value;
};

export const sanitizeAuditDetails = (details: unknown): Record<string, unknown> | undefined => {
  if (!details || typeof details !== "object") return undefined;
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(details as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      sanitized[key] = maskSensitiveValue(value);
      continue;
    }
    sanitized[key] = sanitizeAuditValue(value);
  }
  return sanitized;
};

const auditEvents: AuditEvent[] = [];
const MAX_AUDIT_EVENTS = 2000;

type AuditPersistenceSink = (event: AuditEvent) => Promise<void> | void;

let auditPersistenceSink: AuditPersistenceSink | null = null;

export const setAuditPersistenceSink = (sink: AuditPersistenceSink | null) => {
  auditPersistenceSink = sink;
};

export const buildAuditEventKey = (action: string, resourceType: string, resourceId?: string) =>
  `${action}:${resourceType}:${resourceId || ""}`;

export const getAuditEvents = () => [...auditEvents];

export const recordAuditEvent = (
  req: Request,
  action: string,
  resourceType: string,
  resourceId?: string,
  metadata?: Record<string, unknown>,
) => {
  const context = req.security;
  const event: AuditEvent = {
    id: crypto.randomUUID(),
    actor_user_id: context?.actorUserId,
    actor_role: context?.securityRole,
    tenant_id: context?.tenantId,
    organization_id: context?.organizationId,
    property_id: context?.resolvedPropertyId || context?.activePropertyId,
    action,
    resource_type: resourceType,
    resource_id: resourceId,
    timestamp: new Date().toISOString(),
    ip: getClientIp(req),
    user_agent: req.headers["user-agent"],
    metadata: sanitizeAuditDetails(metadata),
  };
  auditEvents.push(event);
  if (auditEvents.length > MAX_AUDIT_EVENTS) auditEvents.shift();
  const eventKey = buildAuditEventKey(action, resourceType, resourceId);
  if (auditPersistenceSink && !req.persistedAuditKeys?.has(eventKey)) {
    Promise.resolve(auditPersistenceSink(event)).catch((error) => {
      if (process.env.NODE_ENV !== "test") {
        console.error("[AUDIT_PERSISTENCE_ERROR]", error instanceof Error ? error.message : "unknown");
      }
    });
  }
  if (process.env.NODE_ENV !== "test") {
    console.info("[AUDIT]", JSON.stringify(event));
  }
};

export const validateWebhookSignature = (req: Request, rawBody: string) => {
  const secret = process.env.CHANNEL_MANAGER_WEBHOOK_SECRET;
  if (!secret) return readChannelManagerMode() === "mock";
  const signature = String(req.headers["x-roomix-signature"] || "");
  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

export const validateUploadMetadata = (
  context: AuthContext,
  file: { propertyId: string; fileName: string; mimeType: string; sizeBytes: number },
) => {
  assertPropertyAccess(context, file.propertyId);
  const maxBytes = Number(process.env.ROOMIX_MAX_UPLOAD_BYTES || 10 * 1024 * 1024);
  const allowedMimeTypes = new Set(["image/png", "image/jpeg", "image/webp", "application/pdf"]);
  const forbiddenExtensions = /\.(exe|bat|cmd|sh|ps1|js|mjs|vbs|scr|dll)$/i;
  if (file.sizeBytes > maxBytes) throw new SecurityError(413, "UPLOAD_TOO_LARGE");
  if (!allowedMimeTypes.has(file.mimeType)) throw new SecurityError(415, "UPLOAD_TYPE_BLOCKED");
  if (forbiddenExtensions.test(file.fileName)) throw new SecurityError(415, "UPLOAD_TYPE_BLOCKED");
};

const getFieldEncryptionKey = () => {
  const raw = process.env.ROOMIX_FIELD_ENCRYPTION_KEY;
  if (!raw) return null;
  return crypto.createHash("sha256").update(raw).digest();
};

export const encryptField = (plainText: string) => {
  const key = getFieldEncryptionKey();
  if (!key) throw new SecurityError(503, "FIELD_ENCRYPTION_NOT_CONFIGURED");
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plainText, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("base64url")}:${tag.toString("base64url")}:${encrypted.toString("base64url")}`;
};

export const decryptField = (cipherText: string) => {
  const key = getFieldEncryptionKey();
  if (!key) throw new SecurityError(503, "FIELD_ENCRYPTION_NOT_CONFIGURED");
  const [version, ivRaw, tagRaw, encryptedRaw] = cipherText.split(":");
  if (version !== "v1" || !ivRaw || !tagRaw || !encryptedRaw) {
    throw new SecurityError(400, "FIELD_ENCRYPTION_INVALID");
  }
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivRaw, "base64url"));
  decipher.setAuthTag(Buffer.from(tagRaw, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(encryptedRaw, "base64url")),
    decipher.final(),
  ]).toString("utf8");
};
