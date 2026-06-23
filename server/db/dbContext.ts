import type { PoolClient, QueryResult, QueryResultRow } from "pg";
import {
  closePostgresPool,
  getDatabaseProvider,
  isRecoverablePostgresConnectionError,
  openPostgresPool,
  type DatabaseProvider,
  type RoomixPostgresPool,
} from "./database.ts";
import type { AuthContext, SecurityRole } from "../security.ts";

export type DbContextKind =
  | "user_request"
  | "superadmin_request"
  | "worker"
  | "migration"
  | "system_test";

export interface DbContextInput {
  currentUserId?: string | null;
  tenantId?: string | null;
  organizationId?: string | null;
  propertyIds?: readonly string[] | null;
  securityRole?: SecurityRole | string | null;
  isSuperAdmin?: boolean | null;
  contextKind: DbContextKind;
}

export interface NormalizedDbContext {
  currentUserId: string;
  tenantId: string;
  organizationId: string;
  propertyIds: string[];
  securityRole: string;
  isSuperAdmin: boolean;
  contextKind: DbContextKind;
}

export interface DbContextHandle {
  provider: DatabaseProvider;
  context: NormalizedDbContext;
  client?: PoolClient;
  query<T extends QueryResultRow = QueryResultRow>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<QueryResult<T>>;
}

export interface WithDbContextOptions {
  provider?: DatabaseProvider;
  postgresPool?: RoomixPostgresPool;
}

export const DB_CONTEXT_SETTING_NAMES = [
  "app.current_user_id",
  "app.current_tenant_id",
  "app.current_organization_id",
  "app.current_property_ids",
  "app.security_role",
  "app.is_superadmin",
  "app.context_kind",
] as const;

export type DbContextSettingName = (typeof DB_CONTEXT_SETTING_NAMES)[number];

type DbContextSettingMap = Record<DbContextSettingName, string>;

const allowedContextKinds = new Set<DbContextKind>([
  "user_request",
  "superadmin_request",
  "worker",
  "migration",
  "system_test",
]);

const cleanContextValue = (value: unknown) => {
  if (value === undefined || value === null) return "";
  return String(value).trim().replace(/[\u0000-\u001f\u007f]/g, "");
};

export const normalizeDbContext = (input: DbContextInput): NormalizedDbContext => {
  if (!allowedContextKinds.has(input.contextKind)) {
    throw new Error(`Unsupported DB context kind: ${String(input.contextKind)}`);
  }

  const propertyIds = Array.from(
    new Set((input.propertyIds || []).map(cleanContextValue).filter(Boolean)),
  ).sort();
  const securityRole = cleanContextValue(input.securityRole);
  const isSuperAdmin =
    input.isSuperAdmin === true ||
    input.contextKind === "superadmin_request" ||
    securityRole === "SUPER_ADMIN_ROOMIX";

  return {
    currentUserId: cleanContextValue(input.currentUserId),
    tenantId: cleanContextValue(input.tenantId),
    organizationId: cleanContextValue(input.organizationId),
    propertyIds,
    securityRole,
    isSuperAdmin,
    contextKind: input.contextKind,
  };
};

export const serializeDbContextSettings = (context: DbContextInput): DbContextSettingMap => {
  const normalized = normalizeDbContext(context);
  return {
    "app.current_user_id": normalized.currentUserId,
    "app.current_tenant_id": normalized.tenantId,
    "app.current_organization_id": normalized.organizationId,
    "app.current_property_ids": JSON.stringify(normalized.propertyIds),
    "app.security_role": normalized.securityRole,
    "app.is_superadmin": normalized.isSuperAdmin ? "true" : "false",
    "app.context_kind": normalized.contextKind,
  };
};

export const dbContextFromAuthContext = (
  context: AuthContext,
  overrides: Partial<DbContextInput> = {},
): DbContextInput => ({
  currentUserId: context.actorUserId,
  tenantId: context.tenantId,
  organizationId: context.organizationId,
  propertyIds: context.allowedPropertyIds,
  securityRole: context.securityRole,
  isSuperAdmin: context.canAccessAllProperties,
  contextKind: context.canAccessAllProperties ? "superadmin_request" : "user_request",
  ...overrides,
});

const setPostgresDbContext = async (client: PoolClient, context: DbContextInput) => {
  const settings = serializeDbContextSettings(context);
  for (const settingName of DB_CONTEXT_SETTING_NAMES) {
    await client.query("SELECT set_config($1, $2, true)", [settingName, settings[settingName]]);
  }
};

const sqliteQueryNotAvailable = async <T extends QueryResultRow = QueryResultRow>(): Promise<QueryResult<T>> => {
  throw new Error("DbContext query helper is available only for PostgreSQL clients.");
};

export const withDbContext = async <T>(
  context: DbContextInput,
  fn: (handle: DbContextHandle) => Promise<T>,
  options: WithDbContextOptions = {},
): Promise<T> => {
  const normalized = normalizeDbContext(context);
  const provider = options.provider || getDatabaseProvider();

  if (provider === "sqlite") {
    return fn({
      provider,
      context: normalized,
      query: sqliteQueryNotAvailable,
    });
  }

  const pool = options.postgresPool || openPostgresPool();
  const shouldClosePool = !options.postgresPool;
  // The Supavisor transaction pooler can hand back a client whose upstream
  // connection it already recycled. If that surfaces BEFORE the transaction
  // commits, the server never applied any writes, so re-running the whole unit of
  // work on a fresh client is safe and turns a hard 500 into a transparent retry.
  const maxAttempts = Math.max(1, Number(process.env.ROOMIX_DATABASE_QUERY_RETRIES || 2));

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const client = await pool.connect();
    let transactionStarted = false;
    let committed = false;
    // A client whose connection died must be removed from the pool, not returned
    // to it; releasing with an error tells pg to destroy it.
    let clientIsBroken = false;

    try {
      await client.query("BEGIN");
      transactionStarted = true;
      await setPostgresDbContext(client, normalized);
      const value = await fn({
        provider,
        context: normalized,
        client,
        query: (sql, params) => client.query(sql, params ? [...params] : undefined),
      });
      await client.query("COMMIT");
      transactionStarted = false;
      committed = true;
      return value;
    } catch (error) {
      lastError = error;
      const recoverable = isRecoverablePostgresConnectionError(error);
      if (recoverable) clientIsBroken = true;
      if (transactionStarted && !recoverable) {
        // Only attempt ROLLBACK on a live connection; a dead socket would throw.
        try {
          await client.query("ROLLBACK");
        } catch {
          clientIsBroken = true;
        }
      }
      // Retry only a pre-commit connection failure; real SQL/app errors and any
      // post-commit failure propagate immediately.
      if (recoverable && !committed && attempt < maxAttempts) {
        console.warn(
          `[db] withDbContext hit a recycled connection (attempt ${attempt}/${maxAttempts}); retrying on a fresh client`,
        );
        continue;
      }
      throw error;
    } finally {
      client.release(clientIsBroken ? (lastError instanceof Error ? lastError : new Error("broken pg client")) : undefined);
      if (shouldClosePool) {
        await closePostgresPool(pool);
      }
    }
  }
  throw lastError;
};

export const readPostgresDbContextSettingsForTest = async (client: PoolClient) => {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("DB context settings can only be inspected in test mode.");
  }

  const values = {} as Record<DbContextSettingName, string | null>;
  for (const settingName of DB_CONTEXT_SETTING_NAMES) {
    const result = await client.query<{ value: string | null }>(
      "SELECT current_setting($1, true) AS value",
      [settingName],
    );
    values[settingName] = result.rows[0]?.value || null;
  }
  return values;
};
