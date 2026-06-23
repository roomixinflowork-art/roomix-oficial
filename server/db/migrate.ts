import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  closePostgresPool,
  getDatabaseProvider,
  getMigrationDatabaseUrl,
  openOwnedPostgresPool,
  openRoomixDatabase,
  type DatabaseProvider,
  type RoomixDatabase,
  type RoomixPostgresPool,
} from "./database.ts";

// Stable, app-wide advisory-lock key that serializes concurrent migrators
// (e.g. parallel CI/deploy jobs) so they cannot race check-then-apply into a
// partial schema. Requires a session connection (not a transaction pooler).
const POSTGRES_MIGRATION_LOCK_KEY = 462048190;

export type MigrationResult = {
  applied: string[];
  skipped: string[];
};

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const migrationsDir = path.join(__dirname, "migrations");

export const getMigrationsDir = (provider: DatabaseProvider) => {
  const providerDir = path.join(migrationsDir, provider);
  return fs.existsSync(providerDir) ? providerDir : migrationsDir;
};

export const ensureMigrationTable = (db: RoomixDatabase) => {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
};

export const listMigrationFiles = (provider: DatabaseProvider = "sqlite") =>
  fs
    .readdirSync(getMigrationsDir(provider))
    .filter((file) => file.endsWith(".sql"))
    .sort();

export const getAppliedMigrations = (db: RoomixDatabase) => {
  ensureMigrationTable(db);
  return new Set(
    db
      .prepare("SELECT version FROM schema_migrations ORDER BY version ASC")
      .all()
      .map((row) => String((row as { version: string }).version)),
  );
};

export const runMigrations = (db = openRoomixDatabase()): MigrationResult => {
  ensureMigrationTable(db);
  const appliedVersions = getAppliedMigrations(db);
  const result: MigrationResult = { applied: [], skipped: [] };

  for (const file of listMigrationFiles("sqlite")) {
    if (appliedVersions.has(file)) {
      result.skipped.push(file);
      continue;
    }

    const sql = fs.readFileSync(path.join(getMigrationsDir("sqlite"), file), "utf8");
    db.exec("BEGIN;");
    try {
      db.exec(sql);
      db.prepare("INSERT INTO schema_migrations (version) VALUES (?)").run(file);
      db.exec("COMMIT;");
      result.applied.push(file);
    } catch (error) {
      db.exec("ROLLBACK;");
      throw error;
    }
  }

  return result;
};

export const ensurePostgresMigrationTable = async (pool: RoomixPostgresPool) => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
};

export const getAppliedPostgresMigrations = async (pool: RoomixPostgresPool) => {
  await ensurePostgresMigrationTable(pool);
  const result = await pool.query<{ version: string }>(
    "SELECT version FROM schema_migrations ORDER BY version ASC",
  );
  return new Set(result.rows.map((row) => row.version));
};

export const runPostgresMigrations = async (
  pool = openOwnedPostgresPool(getMigrationDatabaseUrl()),
): Promise<MigrationResult> => {
  // Hold a session-scoped advisory lock across the whole run so a second migrator
  // blocks here instead of racing into a partial/duplicate schema state.
  const lockClient = await pool.connect();
  try {
    await lockClient.query("SELECT pg_advisory_lock($1)", [POSTGRES_MIGRATION_LOCK_KEY]);

    await ensurePostgresMigrationTable(pool);
    const appliedVersions = await getAppliedPostgresMigrations(pool);
    const result: MigrationResult = { applied: [], skipped: [] };
    const migrationDir = getMigrationsDir("postgres");

    for (const file of listMigrationFiles("postgres")) {
      if (appliedVersions.has(file)) {
        result.skipped.push(file);
        continue;
      }

      const sql = fs.readFileSync(path.join(migrationDir, file), "utf8");
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (version) VALUES ($1)", [file]);
        await client.query("COMMIT");
        result.applied.push(file);
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    }

    return result;
  } finally {
    try {
      await lockClient.query("SELECT pg_advisory_unlock($1)", [POSTGRES_MIGRATION_LOCK_KEY]);
    } catch {
      // Best-effort unlock; the lock is also released when this session ends.
    }
    lockClient.release();
  }
};

export const runConfiguredMigrations = async (): Promise<MigrationResult> => {
  const migrationUrl = getMigrationDatabaseUrl();
  const provider = getDatabaseProvider(process.env, migrationUrl);
  if (provider === "sqlite") {
    const db = openRoomixDatabase();
    try {
      return runMigrations(db);
    } finally {
      db.close();
    }
  }

  const pool = openOwnedPostgresPool(migrationUrl);
  try {
    return await runPostgresMigrations(pool);
  } finally {
    await closePostgresPool(pool);
  }
};
