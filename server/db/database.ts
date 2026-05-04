import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { Pool } from "pg";

export type RoomixDatabase = DatabaseSync;
export type RoomixPostgresPool = Pool;
export type DatabaseProvider = "sqlite" | "postgres";

export const DEFAULT_DATABASE_URL = "file:./data/roomix.sqlite";

export const getDatabaseUrl = (env: NodeJS.ProcessEnv = process.env) =>
  env.DATABASE_URL && env.DATABASE_URL.trim()
    ? env.DATABASE_URL.trim()
    : DEFAULT_DATABASE_URL;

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

export const openPostgresPool = (databaseUrl = getDatabaseUrl()): RoomixPostgresPool => {
  const provider = getDatabaseProvider(process.env, databaseUrl);
  assertDatabaseRuntimeSafety(databaseUrl);
  if (provider !== "postgres") {
    throw new Error("openPostgresPool requires ROOMIX_DATABASE_PROVIDER=postgres or a postgresql:// DATABASE_URL.");
  }

  return new Pool({
    connectionString: databaseUrl,
    max: Number(process.env.ROOMIX_DATABASE_POOL_MAX || 10),
    idleTimeoutMillis: Number(process.env.ROOMIX_DATABASE_IDLE_TIMEOUT_MS || 30_000),
    connectionTimeoutMillis: Number(process.env.ROOMIX_DATABASE_CONNECTION_TIMEOUT_MS || 10_000),
  });
};

export const closePostgresPool = async (pool: RoomixPostgresPool) => {
  await pool.end();
};
