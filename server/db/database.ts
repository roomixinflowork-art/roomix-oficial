import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { Pool } from "pg";

export type RoomixDatabase = DatabaseSync;
export type RoomixPostgresPool = Pool;
export type DatabaseProvider = "sqlite" | "postgres";

export const DEFAULT_DATABASE_URL = "file:./data/roomix.sqlite";

// Supabase exposes two kinds of Postgres endpoints (see
// https://supabase.com/docs/guides/database/connecting-to-postgres):
//   - Direct:  db.<ref>.supabase.co:5432  — IPv6-only unless the paid IPv4
//              add-on is enabled. Vercel's serverless runtime is IPv4-only, so a
//              direct host resolves to an AAAA record with no A record and every
//              connection fails with `getaddrinfo ENOTFOUND`.
//   - Pooler:  aws-<n>-<region>.pooler.supabase.com:6543 (Supavisor, transaction
//              mode) — always IPv4, the supported path for serverless/edge.
// In serverless we therefore rewrite a direct DATABASE_URL to the IPv4 pooler
// form, preserving the password (never logged) and switching the username to the
// pooler-required `postgres.<ref>` form. Opt out with ROOMIX_DB_FORCE_POOLER=0;
// override the shard/region with ROOMIX_SUPABASE_POOLER_SHARD / ROOMIX_SUPABASE_REGION.
export const normalizeSupabaseDatabaseUrl = (
  rawUrl: string,
  env: NodeJS.ProcessEnv = process.env,
): string => {
  const forcePooler = (env.ROOMIX_DB_FORCE_POOLER ?? "auto").trim().toLowerCase();
  if (forcePooler === "0" || forcePooler === "off" || forcePooler === "false") return rawUrl;
  // Default: only rewrite in the serverless entrypoint (Vercel), where the
  // IPv4-only constraint applies. Set ROOMIX_DB_FORCE_POOLER=1 to always rewrite.
  const serverless = env.ROOMIX_SERVERLESS === "1";
  const always = forcePooler === "1" || forcePooler === "on" || forcePooler === "true";
  if (!serverless && !always) return rawUrl;

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return rawUrl;
  }
  const directMatch = parsed.hostname.match(/^db\.([a-z0-9]+)\.supabase\.co$/i);
  if (!directMatch) return rawUrl; // already a pooler host (or not Supabase) — leave untouched
  const ref = directMatch[1];
  const region = (env.ROOMIX_SUPABASE_REGION || "sa-east-1").trim();
  const shard = (env.ROOMIX_SUPABASE_POOLER_SHARD || "aws-1").trim();

  parsed.hostname = `${shard}-${region}.pooler.supabase.com`;
  parsed.port = (env.ROOMIX_SUPABASE_POOLER_PORT || "6543").trim();
  // Supavisor multiplexes tenants, so the login role must carry the project ref.
  if (!parsed.username.includes(".")) {
    parsed.username = `postgres.${ref}`;
  }
  return parsed.toString();
};

export const getDatabaseUrl = (env: NodeJS.ProcessEnv = process.env) => {
  const raw =
    env.DATABASE_URL && env.DATABASE_URL.trim() ? env.DATABASE_URL.trim() : DEFAULT_DATABASE_URL;
  if (!isPostgresDatabaseUrl(raw)) return raw;
  return normalizeSupabaseDatabaseUrl(raw, env);
};

export const isSqliteDatabaseUrl = (databaseUrl: string) =>
  databaseUrl === ":memory:" ||
  databaseUrl === "file::memory:" ||
  databaseUrl.startsWith("file:") ||
  databaseUrl.startsWith("sqlite:");

export const isPostgresDatabaseUrl = (databaseUrl: string) =>
  databaseUrl.startsWith("postgres://") || databaseUrl.startsWith("postgresql://");

export const maskDatabaseUrl = (databaseUrl: string) => {
  if (!databaseUrl) return "";
  if (isSqliteDatabaseUrl(databaseUrl)) return databaseUrl.replace(/(file:|sqlite:).+/, "$1***");

  try {
    const parsed = new URL(databaseUrl);
    const databaseName = parsed.pathname && parsed.pathname !== "/" ? parsed.pathname : "";
    return `${parsed.protocol}//***:***@***${databaseName}`;
  } catch {
    return databaseUrl.replace(/:.+@/, ":***@").replace(/@[^/:]+/, "@***");
  }
};

export const getDatabaseProvider = (
  env: NodeJS.ProcessEnv = process.env,
  databaseUrl = getDatabaseUrl(env),
): DatabaseProvider => {
  const configuredProvider = env.ROOMIX_DATABASE_PROVIDER?.trim().toLowerCase();
  if (
    configuredProvider &&
    configuredProvider !== "sqlite" &&
    configuredProvider !== "postgres"
  ) {
    throw new Error(
      `Unsupported ROOMIX_DATABASE_PROVIDER. Use sqlite or postgres. Received: ${configuredProvider}`,
    );
  }

  const inferredProvider: DatabaseProvider = isPostgresDatabaseUrl(databaseUrl) ? "postgres" : "sqlite";
  const provider = (configuredProvider as DatabaseProvider | undefined) || inferredProvider;

  if (provider === "postgres" && !isPostgresDatabaseUrl(databaseUrl)) {
    throw new Error("ROOMIX_DATABASE_PROVIDER=postgres requires a postgresql:// DATABASE_URL.");
  }

  if (provider === "sqlite" && !isSqliteDatabaseUrl(databaseUrl)) {
    throw new Error("ROOMIX_DATABASE_PROVIDER=sqlite requires a file: or sqlite: DATABASE_URL.");
  }

  return provider;
};

export const assertDatabaseRuntimeSafety = (
  databaseUrl = getDatabaseUrl(),
  env: NodeJS.ProcessEnv = process.env,
) => {
  const provider = getDatabaseProvider(env, databaseUrl);
  if (env.NODE_ENV !== "production") return;

  const configuredDatabaseUrl = env.DATABASE_URL?.trim();
  if (!configuredDatabaseUrl) {
    throw new Error(
      "DATABASE_URL must be explicitly configured before opening the persistent Roomix database in production.",
    );
  }

  if (provider !== "sqlite") return;

  const databaseMode = env.ROOMIX_DATABASE_MODE?.trim();
  const sqliteModeAllowed =
    databaseMode === "sqlite_staging" || databaseMode === "sqlite_production_acknowledged";
  if (!sqliteModeAllowed) {
    throw new Error(
      "Refusing to open SQLite in production without explicit ROOMIX_DATABASE_MODE=sqlite_staging or sqlite_production_acknowledged.",
    );
  }
};

export const resolveSqliteFilename = (databaseUrl = getDatabaseUrl()) => {
  if (databaseUrl === ":memory:" || databaseUrl === "file::memory:") return ":memory:";

  if (databaseUrl.startsWith("file://")) {
    return fileURLToPath(databaseUrl);
  }

  if (databaseUrl.startsWith("file:")) {
    return path.resolve(process.cwd(), databaseUrl.slice("file:".length));
  }

  if (databaseUrl.startsWith("sqlite://")) {
    const rawPath = databaseUrl.slice("sqlite://".length);
    return path.resolve(process.cwd(), rawPath);
  }

  if (databaseUrl.startsWith("sqlite:")) {
    return path.resolve(process.cwd(), databaseUrl.slice("sqlite:".length));
  }

  throw new Error(
    `Unsupported DATABASE_URL for this foundation layer. Use file:./data/roomix.sqlite, sqlite:./data/roomix.sqlite or postgresql://. Received: ${maskDatabaseUrl(databaseUrl)}`,
  );
};

export const openRoomixDatabase = (databaseUrl = getDatabaseUrl()): RoomixDatabase => {
  const provider = getDatabaseProvider(process.env, databaseUrl);
  assertDatabaseRuntimeSafety(databaseUrl);
  if (provider !== "sqlite") {
    throw new Error(
      "openRoomixDatabase opens SQLite only. Use openPostgresPool for ROOMIX_DATABASE_PROVIDER=postgres.",
    );
  }

  const filename = resolveSqliteFilename(databaseUrl);
  if (filename !== ":memory:") {
    fs.mkdirSync(path.dirname(filename), { recursive: true });
  }

  const db = new DatabaseSync(filename);
  db.exec("PRAGMA foreign_keys = ON;");
  if (filename !== ":memory:") {
    db.exec("PRAGMA journal_mode = WAL;");
  }
  db.exec("PRAGMA busy_timeout = 5000;");
  return db;
};

type PostgresSslConfig = false | { rejectUnauthorized: boolean; ca?: string };

// Resolve TLS for the Postgres connection.
// - ROOMIX_DATABASE_SSL=disable|off|false → no TLS (e.g. local Docker Postgres).
// - ROOMIX_DATABASE_SSL=require|on|true     → always TLS.
// - ROOMIX_DATABASE_SSL=auto (default)      → TLS for remote hosts, off for localhost.
// Managed Postgres (Supabase) requires TLS; its pooler cert is not in the system
// trust store, so we default to rejectUnauthorized:false unless a CA is supplied
// (ROOMIX_DATABASE_SSL_CA = PEM text or a file path) or strict mode is requested.
export const resolvePostgresSsl = (
  databaseUrl: string,
  env: NodeJS.ProcessEnv = process.env,
): PostgresSslConfig => {
  const mode = (env.ROOMIX_DATABASE_SSL || "auto").trim().toLowerCase();
  if (mode === "disable" || mode === "off" || mode === "false" || mode === "0") {
    return false;
  }

  let hostname = "";
  try {
    hostname = new URL(databaseUrl).hostname.toLowerCase();
  } catch {
    hostname = "";
  }
  const isLocalHost =
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1" ||
    hostname === "";

  const forceTls = mode === "require" || mode === "on" || mode === "true" || mode === "1";
  if (!forceTls && isLocalHost) {
    return false;
  }

  const caInput = env.ROOMIX_DATABASE_SSL_CA?.trim();
  if (caInput) {
    const ca = caInput.includes("BEGIN CERTIFICATE") ? caInput : fs.readFileSync(caInput, "utf8");
    return { ca, rejectUnauthorized: true };
  }

  const rejectUnauthorized =
    (env.ROOMIX_DATABASE_SSL_REJECT_UNAUTHORIZED || "false").trim().toLowerCase() === "true";
  return { rejectUnauthorized };
};

const buildPostgresPool = (databaseUrl: string): RoomixPostgresPool => {
  const pool = new Pool({
    connectionString: databaseUrl,
    max: Number(process.env.ROOMIX_DATABASE_POOL_MAX || 10),
    idleTimeoutMillis: Number(process.env.ROOMIX_DATABASE_IDLE_TIMEOUT_MS || 30_000),
    connectionTimeoutMillis: Number(process.env.ROOMIX_DATABASE_CONNECTION_TIMEOUT_MS || 10_000),
    ssl: resolvePostgresSsl(databaseUrl),
  });
  // Without an 'error' listener, an idle-client error (e.g. a managed pooler
  // dropping an idle connection) is thrown as an uncaught exception and crashes
  // the process. Log and let pg evict the bad client.
  pool.on("error", (error) => {
    console.error(`[db] postgres idle client error: ${error?.message ?? String(error)}`);
  });
  return pool;
};

const assertOpenablePostgres = (databaseUrl: string) => {
  const provider = getDatabaseProvider(process.env, databaseUrl);
  assertDatabaseRuntimeSafety(databaseUrl);
  if (provider !== "postgres") {
    throw new Error(
      "openPostgresPool requires ROOMIX_DATABASE_PROVIDER=postgres or a postgresql:// DATABASE_URL.",
    );
  }
};

// Process-lifetime pools keyed by connection string. Reusing a single shared
// pool per URL prevents the per-request / per-store connection storm that would
// otherwise exhaust a managed Postgres (e.g. Supabase) connection pooler.
const sharedPostgresPools = new Map<string, RoomixPostgresPool>();

export const openPostgresPool = (databaseUrl = getDatabaseUrl()): RoomixPostgresPool => {
  assertOpenablePostgres(databaseUrl);
  const cached = sharedPostgresPools.get(databaseUrl);
  if (cached) return cached;
  const pool = buildPostgresPool(databaseUrl);
  sharedPostgresPools.set(databaseUrl, pool);
  return pool;
};

// A fresh, NON-shared pool for one-shot owners (CLI scripts, migrations) that
// must fully close it so the process can exit. Never cached — closePostgresPool
// will actually end() it.
export const openOwnedPostgresPool = (databaseUrl = getDatabaseUrl()): RoomixPostgresPool => {
  assertOpenablePostgres(databaseUrl);
  return buildPostgresPool(databaseUrl);
};

export const closePostgresPool = async (pool: RoomixPostgresPool) => {
  // Shared pools live for the process lifetime; ending one on a request/store
  // path would tear down connections other callers are still using. Only end
  // pools that are not shared (those returned by openOwnedPostgresPool).
  for (const shared of sharedPostgresPools.values()) {
    if (shared === pool) return;
  }
  await pool.end();
};

// Gracefully end every shared pool (call on process shutdown).
export const closeAllPostgresPools = async () => {
  const pools = Array.from(sharedPostgresPools.values());
  sharedPostgresPools.clear();
  await Promise.allSettled(pools.map((pool) => pool.end()));
};

// Migrations should run against a SESSION/direct connection (e.g. Supabase port
// 5432) where pg_advisory_lock is held for the whole run; the serverless runtime
// uses the transaction pooler (6543). DATABASE_URL_MIGRATION lets them differ and
// falls back to DATABASE_URL when unset.
export const getMigrationDatabaseUrl = (env: NodeJS.ProcessEnv = process.env) => {
  const migrationUrl = env.DATABASE_URL_MIGRATION?.trim();
  return migrationUrl && migrationUrl.length > 0 ? migrationUrl : getDatabaseUrl(env);
};
