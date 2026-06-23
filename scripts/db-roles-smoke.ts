import assert from "node:assert/strict";
import type { Pool, PoolClient } from "pg";
import { closePostgresPool, getDatabaseProvider, getDatabaseUrl, openOwnedPostgresPool } from "../server/db/database.ts";
import { runPostgresMigrations } from "../server/db/migrate.ts";
import { seedPostgresQaFoundation } from "./db-seed.ts";

process.env.NODE_ENV = process.env.NODE_ENV || "test";

const ROLES = {
  migration: "roomix_migration_admin_local",
  runtime: "roomix_app_runtime_local",
  worker: "roomix_worker_runtime_local",
} as const;

const WORKER_TABLES = [
  "communication_outbox",
  "channel_manager_outbox_events",
  "fnrh_reservation_status",
  "fnrh_submission_logs",
  "audit_logs",
] as const;

const RUNTIME_ROOM_TYPE_ID = "rt-db-roles-runtime-smoke";
const MIGRATION_PROBE_TABLE = "rls_roles_smoke_ddl_probe";
const RUNTIME_FORBIDDEN_TABLE = "rls_roles_runtime_forbidden";
const RLS_PROBE_TABLE = "rls_roles_runtime_rls_probe";

const quoteIdent = (value: string) => `"${value.replace(/"/g, '""')}"`;

const localConnectionSummary = (databaseUrl: string) => {
  const parsed = new URL(databaseUrl);
  return `${parsed.hostname}:${parsed.port || "5432"}${parsed.pathname || ""}`;
};

const assertLocalPostgresOnly = () => {
  if (process.env.ROOMIX_DB_ROLES_CONFIRM !== "true") {
    throw new Error("Refusing DB roles smoke without ROOMIX_DB_ROLES_CONFIRM=true.");
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("Refusing DB roles smoke with NODE_ENV=production.");
  }
  if (process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_SERVICE_ID) {
    throw new Error("Refusing DB roles smoke inside a Railway environment.");
  }
  if (getDatabaseProvider() !== "postgres") {
    throw new Error("DB roles smoke requires PostgreSQL. SQLite is intentionally refused.");
  }

  const databaseUrl = getDatabaseUrl();
  const parsed = new URL(databaseUrl);
  const host = parsed.hostname.toLowerCase();
  const port = parsed.port || "5432";
  const isLocalHost = host === "127.0.0.1" || host === "localhost" || host === "::1";
  if (!isLocalHost || port !== "5433") {
    throw new Error(`Refusing DB roles smoke against non-local PostgreSQL target (${localConnectionSummary(databaseUrl)}).`);
  }
  if (host.includes("railway") || parsed.host.toLowerCase().includes("railway")) {
    throw new Error("Refusing DB roles smoke against Railway-looking host.");
  }
};

const roleNames = () => Object.values(ROLES);

const cleanupRuntimeData = async (pool: Pool) => {
  await pool.query("DELETE FROM room_types WHERE id = $1", [RUNTIME_ROOM_TYPE_ID]).catch(() => undefined);
};

const cleanupRoles = async (pool: Pool) => {
  await pool.query(`DROP TABLE IF EXISTS ${quoteIdent(MIGRATION_PROBE_TABLE)}`).catch(() => undefined);
  await pool.query(`DROP TABLE IF EXISTS ${quoteIdent(RUNTIME_FORBIDDEN_TABLE)}`).catch(() => undefined);
  await pool.query(`DROP TABLE IF EXISTS ${quoteIdent(RLS_PROBE_TABLE)}`).catch(() => undefined);

  for (const roleName of roleNames()) {
    await pool.query(`DROP OWNED BY ${quoteIdent(roleName)}`).catch(() => undefined);
  }
  for (const roleName of roleNames()) {
    await pool.query(`DROP ROLE IF EXISTS ${quoteIdent(roleName)}`).catch(() => undefined);
  }
};

const assertRequiredTablesExist = async (pool: Pool) => {
  const requiredTables = [
    "users",
    "properties",
    "room_types",
    "rooms",
    "room_beds",
    "reservations",
    "guests",
    ...WORKER_TABLES,
  ];
  const result = await pool.query<{ table_name: string }>(
    `SELECT table_name
       FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_name = ANY($1::text[])
      ORDER BY table_name`,
    [requiredTables],
  );
  assert.deepEqual(
    result.rows.map((row) => row.table_name),
    [...requiredTables].sort(),
    "DB roles smoke requires migrated QA schema with critical tables.",
  );
};

const listPublicTables = async (pool: Pool) => {
  const result = await pool.query<{ table_name: string }>(
    `SELECT table_name
       FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_type = 'BASE TABLE'
      ORDER BY table_name`,
  );
  return result.rows.map((row) => row.table_name);
};

const grantTablePrivileges = async (pool: Pool, privileges: string, tables: readonly string[], roleName: string) => {
  if (tables.length === 0) return;
  await pool.query(`GRANT ${privileges} ON ${tables.map(quoteIdent).join(", ")} TO ${quoteIdent(roleName)}`);
};

const assertCurrentLocalRoleCanAdmin = async (pool: Pool) => {
  const result = await pool.query<{
    current_user: string;
    current_database: string;
    rolsuper: boolean;
    rolbypassrls: boolean;
    rolcreaterole: boolean;
  }>(
    `SELECT current_user,
            current_database(),
            rolsuper,
            rolbypassrls,
            rolcreaterole
       FROM pg_roles
      WHERE rolname = current_user`,
  );
  const role = result.rows[0];
  assert(role, "Current local PostgreSQL role must be inspectable.");
  assert.equal(role.current_database, "roomix", "DB roles smoke expects the local QA database.");
  assert.equal(role.rolcreaterole, true, "Current local PostgreSQL role must be able to create temporary local roles.");
  return role;
};

const createLocalRoles = async (pool: Pool) => {
  for (const roleName of roleNames()) {
    await pool.query(`
      DO $$
      BEGIN
        CREATE ROLE ${quoteIdent(roleName)}
          LOGIN
          NOINHERIT
          NOSUPERUSER
          NOBYPASSRLS
          NOCREATEDB
          NOCREATEROLE
          NOREPLICATION;
      EXCEPTION
        WHEN duplicate_object THEN NULL;
      END
      $$;
    `);
    await pool.query(`
      ALTER ROLE ${quoteIdent(roleName)}
        LOGIN
        NOINHERIT
        NOSUPERUSER
        NOBYPASSRLS
        NOCREATEDB
        NOCREATEROLE
        NOREPLICATION
    `);
  }
};

const grantLocalPrivileges = async (pool: Pool) => {
  const databaseNameResult = await pool.query<{ current_database: string }>("SELECT current_database()");
  const databaseName = quoteIdent(databaseNameResult.rows[0].current_database);
  const publicTables = await listPublicTables(pool);
  const runtimeDmlTables = publicTables.filter((tableName) => tableName !== "schema_migrations");

  await pool.query(`GRANT CONNECT ON DATABASE ${databaseName} TO ${quoteIdent(ROLES.migration)}, ${quoteIdent(ROLES.runtime)}, ${quoteIdent(ROLES.worker)}`);
  await pool.query(`GRANT USAGE ON SCHEMA public TO ${quoteIdent(ROLES.migration)}, ${quoteIdent(ROLES.runtime)}, ${quoteIdent(ROLES.worker)}`);
  await pool.query(`GRANT CREATE ON SCHEMA public TO ${quoteIdent(ROLES.migration)}`);
  await pool.query(`GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO ${quoteIdent(ROLES.migration)}`);
  await pool.query(`GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO ${quoteIdent(ROLES.migration)}`);

  await grantTablePrivileges(pool, "SELECT", publicTables, ROLES.runtime);
  await grantTablePrivileges(pool, "INSERT, UPDATE, DELETE", runtimeDmlTables, ROLES.runtime);
  await pool.query(`GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO ${quoteIdent(ROLES.runtime)}`);

  await grantTablePrivileges(pool, "SELECT, INSERT, UPDATE, DELETE", WORKER_TABLES, ROLES.worker);
};

const queryRoleAttributes = async (pool: Pool) => {
  const result = await pool.query<{
    rolname: string;
    rolcanlogin: boolean;
    rolsuper: boolean;
    rolbypassrls: boolean;
    rolcreatedb: boolean;
    rolcreaterole: boolean;
    rolreplication: boolean;
  }>(
    `SELECT rolname,
            rolcanlogin,
            rolsuper,
            rolbypassrls,
            rolcreatedb,
            rolcreaterole,
            rolreplication
       FROM pg_roles
      WHERE rolname = ANY($1::text[])
      ORDER BY rolname`,
    [roleNames()],
  );
  return result.rows;
};

const assertSafeRoleAttributes = async (pool: Pool) => {
  const rows = await queryRoleAttributes(pool);
  assert.equal(rows.length, roleNames().length, "All temporary local roles must exist.");
  for (const row of rows) {
    assert.equal(row.rolcanlogin, true, `${row.rolname} should model a login-capable future role.`);
    assert.equal(row.rolsuper, false, `${row.rolname} must not be SUPERUSER.`);
    assert.equal(row.rolbypassrls, false, `${row.rolname} must not BYPASSRLS.`);
    assert.equal(row.rolcreatedb, false, `${row.rolname} must not CREATEDB.`);
    assert.equal(row.rolcreaterole, false, `${row.rolname} must not CREATEROLE.`);
    assert.equal(row.rolreplication, false, `${row.rolname} must not REPLICATION.`);
  }
};

const runAsRole = async <T>(pool: Pool, roleName: string, fn: (client: PoolClient) => Promise<T>) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`SET LOCAL ROLE ${quoteIdent(roleName)}`);
    const value = await fn(client);
    await client.query("COMMIT");
    return value;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
};

const assertRejectsPrivilege = async (fn: () => Promise<unknown>, label: string) => {
  await assert.rejects(
    fn,
    (error: unknown) =>
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      ["42501", "2BP01"].includes(String((error as { code?: unknown }).code)),
    label,
  );
};

const assertMigrationCanDdl = async (pool: Pool) => {
  await runAsRole(pool, ROLES.migration, async (client) => {
    await client.query(`CREATE TABLE ${quoteIdent(MIGRATION_PROBE_TABLE)} (id TEXT PRIMARY KEY)`);
    await client.query(`ALTER TABLE ${quoteIdent(MIGRATION_PROBE_TABLE)} ADD COLUMN note TEXT`);
    await client.query(`DROP TABLE ${quoteIdent(MIGRATION_PROBE_TABLE)}`);
  });
};

const assertRuntimeCannotDdl = async (pool: Pool) => {
  await assertRejectsPrivilege(
    () =>
      runAsRole(pool, ROLES.runtime, async (client) => {
        await client.query(`CREATE TABLE ${quoteIdent(RUNTIME_FORBIDDEN_TABLE)} (id TEXT PRIMARY KEY)`);
      }),
    "Runtime role must not CREATE tables.",
  );

  await assertRejectsPrivilege(
    () =>
      runAsRole(pool, ROLES.runtime, async (client) => {
        await client.query("ALTER TABLE room_types ADD COLUMN rls_roles_runtime_forbidden TEXT");
      }),
    "Runtime role must not ALTER existing tables.",
  );
};

const assertRuntimeCanUseAppTables = async (pool: Pool) => {
  await cleanupRuntimeData(pool);
  await runAsRole(pool, ROLES.runtime, async (client) => {
    const appProbe = await client.query<{ users: number; properties: number; room_types: number }>(
      `SELECT
         (SELECT COUNT(*)::int FROM users) AS users,
         (SELECT COUNT(*)::int FROM properties) AS properties,
         (SELECT COUNT(*)::int FROM room_types) AS room_types`,
    );
    assert(appProbe.rows[0].users >= 1, "Runtime role should read users for auth/session flows.");
    assert(appProbe.rows[0].properties >= 1, "Runtime role should read properties for app scoping.");
    assert(appProbe.rows[0].room_types >= 1, "Runtime role should read inventory.");

    await client.query(
      `INSERT INTO room_types (
         id, tenant_id, organization_id, property_id, name, description,
         capacity_adults, capacity_children, max_occupancy, base_occupancy,
         status, is_shared, default_sales_base, bed_count
       )
       VALUES ($1, 'tenant-roomix-qa', 'org-roomix-qa', 'prop-qa-alpha',
         'DB Roles Runtime Smoke', 'runtime insert', 2, 0, 2, 2, 'active', false, 'per-room', 0)`,
      [RUNTIME_ROOM_TYPE_ID],
    );
    const updated = await client.query(
      "UPDATE room_types SET description = 'runtime update' WHERE id = $1",
      [RUNTIME_ROOM_TYPE_ID],
    );
    assert.equal(updated.rowCount, 1, "Runtime role should UPDATE allowed app rows.");
    const selected = await client.query<{ description: string }>(
      "SELECT description FROM room_types WHERE id = $1",
      [RUNTIME_ROOM_TYPE_ID],
    );
    assert.equal(selected.rows[0].description, "runtime update");
    const deleted = await client.query("DELETE FROM room_types WHERE id = $1", [RUNTIME_ROOM_TYPE_ID]);
    assert.equal(deleted.rowCount, 1, "Runtime role should DELETE allowed app rows.");
  });
};

const assertRuntimeCannotWriteMigrationLedger = async (pool: Pool) => {
  await runAsRole(pool, ROLES.runtime, async (client) => {
    await client.query("SELECT COUNT(*)::int AS count FROM schema_migrations");
  });
  await assertRejectsPrivilege(
    () =>
      runAsRole(pool, ROLES.runtime, async (client) => {
        await client.query("UPDATE schema_migrations SET version = version WHERE false");
      }),
    "Runtime role must not UPDATE schema_migrations.",
  );
};

const assertWorkerScope = async (pool: Pool) => {
  for (const tableName of WORKER_TABLES) {
    await runAsRole(pool, ROLES.worker, async (client) => {
      await client.query(`SELECT COUNT(*)::int AS count FROM ${quoteIdent(tableName)}`);
      await client.query(`UPDATE ${quoteIdent(tableName)} SET id = id WHERE false`);
    });
  }

  await assertRejectsPrivilege(
    () =>
      runAsRole(pool, ROLES.worker, async (client) => {
        await client.query("SELECT COUNT(*)::int AS count FROM users");
      }),
    "Worker role must not read auth users outside its expected table set.",
  );
};

const propertyScopeExpression = `
(
  property_id IN (
    SELECT jsonb_array_elements_text(
      COALESCE(NULLIF(current_setting('app.current_property_ids', true), ''), '[]')::jsonb
    )
  )
)`;

const assertRuntimeCanParticipateInRls = async (pool: Pool) => {
  await pool.query(`DROP TABLE IF EXISTS ${quoteIdent(RLS_PROBE_TABLE)}`);
  await pool.query(`CREATE TABLE ${quoteIdent(RLS_PROBE_TABLE)} (id TEXT PRIMARY KEY, property_id TEXT NOT NULL)`);
  await pool.query(`ALTER TABLE ${quoteIdent(RLS_PROBE_TABLE)} ENABLE ROW LEVEL SECURITY`);
  await pool.query(`ALTER TABLE ${quoteIdent(RLS_PROBE_TABLE)} FORCE ROW LEVEL SECURITY`);
  await pool.query(
    `CREATE POLICY rls_roles_runtime_probe_policy ON ${quoteIdent(RLS_PROBE_TABLE)}
       FOR ALL
       USING (${propertyScopeExpression})
       WITH CHECK (${propertyScopeExpression})`,
  );
  await pool.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ${quoteIdent(RLS_PROBE_TABLE)} TO ${quoteIdent(ROLES.runtime)}`);

  const noContextCount = await runAsRole(pool, ROLES.runtime, async (client) => {
    const result = await client.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count FROM ${quoteIdent(RLS_PROBE_TABLE)}`,
    );
    return result.rows[0].count;
  });
  assert.equal(noContextCount, 0, "Runtime role without DB context must not see RLS probe rows.");

  await runAsRole(pool, ROLES.runtime, async (client) => {
    await client.query("SELECT set_config($1, $2, true)", [
      "app.current_property_ids",
      JSON.stringify(["prop-qa-alpha"]),
    ]);
    await client.query(
      `INSERT INTO ${quoteIdent(RLS_PROBE_TABLE)} (id, property_id) VALUES ('allowed', 'prop-qa-alpha')`,
    );
    const result = await client.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count FROM ${quoteIdent(RLS_PROBE_TABLE)}`,
    );
    assert.equal(result.rows[0].count, 1, "Runtime role with scoped DB context must see allowed RLS probe row.");
  });

  await assertRejectsPrivilege(
    () =>
      runAsRole(pool, ROLES.runtime, async (client) => {
        await client.query("SELECT set_config($1, $2, true)", [
          "app.current_property_ids",
          JSON.stringify(["prop-qa-alpha"]),
        ]);
        await client.query(
          `INSERT INTO ${quoteIdent(RLS_PROBE_TABLE)} (id, property_id) VALUES ('blocked', 'prop-qa-beta')`,
        );
      }),
    "Runtime role with scoped DB context must not write outside RLS scope.",
  );

  await pool.query(`DROP TABLE IF EXISTS ${quoteIdent(RLS_PROBE_TABLE)}`);
};

const assertRuntimeGrantShape = async (pool: Pool) => {
  const result = await pool.query<{ table_name: string; privilege_type: string }>(
    `SELECT table_name, privilege_type
       FROM information_schema.role_table_grants
      WHERE grantee = $1
        AND table_schema = 'public'
        AND table_name IN ('room_types', 'users', 'audit_logs')
      ORDER BY table_name, privilege_type`,
    [ROLES.runtime],
  );
  const privileges = new Set(result.rows.map((row) => `${row.table_name}:${row.privilege_type}`));
  for (const tableName of ["room_types", "users", "audit_logs"]) {
    for (const privilege of ["SELECT", "INSERT", "UPDATE", "DELETE"]) {
      assert(privileges.has(`${tableName}:${privilege}`), `Runtime role should have ${privilege} on ${tableName}.`);
    }
  }
};

const assertNoTemporaryRolesLeft = async (pool: Pool) => {
  const result = await pool.query<{ count: number }>(
    "SELECT COUNT(*)::int AS count FROM pg_roles WHERE rolname = ANY($1::text[])",
    [roleNames()],
  );
  assert.equal(result.rows[0].count, 0, "Temporary local DB roles must be removed after smoke.");
};

const main = async () => {
  assertLocalPostgresOnly();
  const pool = openOwnedPostgresPool();

  try {
    await pool.query("SELECT 1");
    await runPostgresMigrations(pool);
    await seedPostgresQaFoundation(pool);
    await assertRequiredTablesExist(pool);
    const currentRole = await assertCurrentLocalRoleCanAdmin(pool);
    await cleanupRuntimeData(pool);
    await cleanupRoles(pool);

    await createLocalRoles(pool);
    await assertSafeRoleAttributes(pool);
    await grantLocalPrivileges(pool);
    await assertRuntimeGrantShape(pool);
    await assertMigrationCanDdl(pool);
    await assertRuntimeCannotDdl(pool);
    await assertRuntimeCanUseAppTables(pool);
    await assertRuntimeCannotWriteMigrationLedger(pool);
    await assertWorkerScope(pool);
    await assertRuntimeCanParticipateInRls(pool);

    console.log(
      `[db:roles:test] Local admin role ${currentRole.current_user} created temporary roles and validated migration/runtime/worker grants.`,
    );
  } finally {
    await cleanupRuntimeData(pool);
    await cleanupRoles(pool);
    await assertNoTemporaryRolesLeft(pool);
    await closePostgresPool(pool);
  }

  console.log("[db:roles:test] Cleanup verified: no temporary DB roles or probe tables remain.");
};

await main();
