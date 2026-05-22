import assert from "node:assert/strict";
import type { Pool, PoolClient } from "pg";
import { closePostgresPool, getDatabaseProvider, getDatabaseUrl, openPostgresPool } from "../server/db/database.ts";
import { runPostgresMigrations } from "../server/db/migrate.ts";
import { withDbContext, type DbContextInput } from "../server/db/dbContext.ts";
import { seedPostgresQaFoundation } from "./db-seed.ts";

process.env.NODE_ENV = process.env.NODE_ENV || "test";

const TARGET_TABLES = ["room_types", "rooms", "room_beds"] as const;
type TargetTable = (typeof TARGET_TABLES)[number];

const SHADOW_POLICIES: Record<TargetTable, string[]> = {
  room_types: ["room_types_select_policy", "room_types_insert_update_policy"],
  rooms: ["rooms_select_policy"],
  room_beds: ["room_beds_select_policy"],
};
const SHADOW_RUNTIME_ROLE = "roomix_rls_shadow_runtime";

const SHADOW = {
  tenantId: "tenant-roomix-qa",
  organizationId: "org-roomix-qa",
  propertyA: "prop-qa-alpha",
  propertyB: "prop-qa-beta",
  roomTypeA: "rt-rls-shadow-alpha",
  roomTypeB: "rt-rls-shadow-beta",
  roomTypeAllowedInsertA: "rt-rls-shadow-alpha-insert-ok",
  roomTypeBlockedInsertB: "rt-rls-shadow-beta-insert-blocked",
  roomA: "room-rls-shadow-alpha",
  roomB: "room-rls-shadow-beta",
  bedA: "bed-rls-shadow-alpha",
  bedB: "bed-rls-shadow-beta",
};

const propertyScopeExpression = `
(
  current_setting('app.is_superadmin', true) = 'true'
  OR current_setting('app.context_kind', true) = 'worker'
  OR property_id IN (
    SELECT jsonb_array_elements_text(
      COALESCE(NULLIF(current_setting('app.current_property_ids', true), ''), '[]')::jsonb
    )
  )
)`;

const localConnectionSummary = (databaseUrl: string) => {
  const parsed = new URL(databaseUrl);
  return `${parsed.hostname}:${parsed.port || "5432"}${parsed.pathname || ""}`;
};

const assertLocalPostgresOnly = () => {
  if (process.env.ROOMIX_RLS_SHADOW_CONFIRM !== "true") {
    throw new Error("Refusing RLS shadow smoke without ROOMIX_RLS_SHADOW_CONFIRM=true.");
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("Refusing RLS shadow smoke with NODE_ENV=production.");
  }
  if (getDatabaseProvider() !== "postgres") {
    throw new Error("RLS shadow smoke requires PostgreSQL. SQLite is intentionally refused.");
  }

  const databaseUrl = getDatabaseUrl();
  const parsed = new URL(databaseUrl);
  const host = parsed.hostname.toLowerCase();
  const port = parsed.port || "5432";
  const isLocalHost = host === "127.0.0.1" || host === "localhost" || host === "::1";
  if (!isLocalHost || port !== "5433") {
    throw new Error(`Refusing RLS shadow smoke against non-local PostgreSQL target (${localConnectionSummary(databaseUrl)}).`);
  }
  if (host.includes("railway") || parsed.host.toLowerCase().includes("railway")) {
    throw new Error("Refusing RLS shadow smoke against Railway-looking host.");
  }
};

const policyNames = () => Object.values(SHADOW_POLICIES).flat();

const tablePolicyNames = (table: TargetTable) => SHADOW_POLICIES[table];

const parsePolicyList = (value: string[] | string | null): string[] => {
  if (!value) return [];
  if (Array.isArray(value)) return value.filter(Boolean);
  if (value === "{}") return [];
  return value
    .replace(/^\{|\}$/g, "")
    .split(",")
    .map((policyName) => policyName.trim().replace(/^"|"$/g, ""))
    .filter(Boolean);
};

const queryRlsState = async (pool: Pool) => {
  const result = await pool.query<{
    relname: TargetTable;
    owner: string;
    relrowsecurity: boolean;
    relforcerowsecurity: boolean;
    policies: string[] | string | null;
    current_user: string;
  }>(
    `SELECT c.relname,
            pg_get_userbyid(c.relowner) AS owner,
            c.relrowsecurity,
            c.relforcerowsecurity,
            COALESCE(array_remove(array_agg(p.polname ORDER BY p.polname), NULL), '{}') AS policies,
            current_user AS current_user
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       LEFT JOIN pg_policy p ON p.polrelid = c.oid
      WHERE n.nspname = 'public'
        AND c.relname = ANY($1::text[])
      GROUP BY c.relname, c.relowner, c.relrowsecurity, c.relforcerowsecurity
      ORDER BY c.relname`,
    [TARGET_TABLES],
  );
  return result.rows.map((row) => ({
    ...row,
    policies: parsePolicyList(row.policies),
  }));
};

const assertNoNonShadowPolicies = async (pool: Pool) => {
  const rows = await queryRlsState(pool);
  assert.equal(rows.length, TARGET_TABLES.length, "Target tables must exist before RLS shadow smoke.");
  const allowed = new Set(policyNames());
  const unexpected = rows.flatMap((row) => row.policies.filter((policyName) => !allowed.has(policyName)));
  assert.deepEqual(unexpected, [], "RLS shadow smoke refuses to run over non-shadow policies.");
};

const rollbackShadowPolicies = async (pool: Pool) => {
  for (const table of TARGET_TABLES) {
    for (const policyName of tablePolicyNames(table)) {
      await pool.query(`DROP POLICY IF EXISTS ${policyName} ON ${table}`);
    }
    await pool.query(`ALTER TABLE ${table} NO FORCE ROW LEVEL SECURITY`);
    await pool.query(`ALTER TABLE ${table} DISABLE ROW LEVEL SECURITY`);
  }
};

const verifyNoPoliciesLeft = async (pool: Pool) => {
  const rows = await queryRlsState(pool);
  const remainingShadowPolicies = rows.flatMap((row) =>
    row.policies.filter((policyName) => policyNames().includes(policyName)),
  );
  assert.deepEqual(remainingShadowPolicies, [], "Shadow policies must be removed after rollback.");
  for (const row of rows) {
    assert.equal(row.relrowsecurity, false, `${row.relname} RLS must be disabled after rollback.`);
    assert.equal(row.relforcerowsecurity, false, `${row.relname} FORCE RLS must be disabled after rollback.`);
  }
};

const ensureShadowRuntimeRole = async (pool: Pool) => {
  await pool.query(`
    DO $$
    BEGIN
      CREATE ROLE ${SHADOW_RUNTIME_ROLE} NOLOGIN NOSUPERUSER NOBYPASSRLS;
    EXCEPTION
      WHEN duplicate_object THEN NULL;
    END
    $$;
  `);
  await pool.query(`ALTER ROLE ${SHADOW_RUNTIME_ROLE} NOSUPERUSER NOBYPASSRLS`);
  await pool.query(`GRANT USAGE ON SCHEMA public TO ${SHADOW_RUNTIME_ROLE}`);
  await pool.query(`GRANT SELECT ON room_types, rooms, room_beds TO ${SHADOW_RUNTIME_ROLE}`);
  await pool.query(`GRANT INSERT, UPDATE ON room_types TO ${SHADOW_RUNTIME_ROLE}`);

  const result = await pool.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
    "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1",
    [SHADOW_RUNTIME_ROLE],
  );
  assert.deepEqual(result.rows[0], { rolsuper: false, rolbypassrls: false }, "Shadow runtime role must not bypass RLS.");
};

const cleanupShadowRuntimeRole = async (pool: Pool) => {
  await pool.query(`REVOKE INSERT, UPDATE ON room_types FROM ${SHADOW_RUNTIME_ROLE}`).catch(() => undefined);
  await pool.query(`REVOKE SELECT ON room_types, rooms, room_beds FROM ${SHADOW_RUNTIME_ROLE}`).catch(() => undefined);
  await pool.query(`REVOKE USAGE ON SCHEMA public FROM ${SHADOW_RUNTIME_ROLE}`).catch(() => undefined);
  await pool.query(`DROP ROLE IF EXISTS ${SHADOW_RUNTIME_ROLE}`).catch(() => undefined);
};

const useShadowRuntimeRole = async (client: PoolClient) => {
  await client.query(`SET LOCAL ROLE ${SHADOW_RUNTIME_ROLE}`);
};

const cleanupShadowData = async (pool: Pool) => {
  await pool.query(
    `DELETE FROM room_beds
      WHERE id = ANY($1::text[])
         OR room_id = ANY($2::text[])
         OR room_type_id = ANY($3::text[])`,
    [
      [SHADOW.bedA, SHADOW.bedB],
      [SHADOW.roomA, SHADOW.roomB],
      [SHADOW.roomTypeA, SHADOW.roomTypeB, SHADOW.roomTypeAllowedInsertA, SHADOW.roomTypeBlockedInsertB],
    ],
  );
  await pool.query("DELETE FROM rooms WHERE id = ANY($1::text[])", [[SHADOW.roomA, SHADOW.roomB]]);
  await pool.query(
    "DELETE FROM room_types WHERE id = ANY($1::text[])",
    [[SHADOW.roomTypeA, SHADOW.roomTypeB, SHADOW.roomTypeAllowedInsertA, SHADOW.roomTypeBlockedInsertB]],
  );
};

const installShadowData = async (pool: Pool) => {
  await cleanupShadowData(pool);
  await pool.query(
    `INSERT INTO room_types (
       id, tenant_id, organization_id, property_id, name, description,
       capacity_adults, capacity_children, max_occupancy, base_occupancy,
       status, is_shared, default_sales_base, bed_count
     )
     VALUES
       ($1, $2, $3, $4, 'RLS Shadow Alpha', 'Local RLS shadow smoke', 2, 0, 2, 2, 'active', true, 'per-bed', 1),
       ($5, $2, $3, $6, 'RLS Shadow Beta', 'Local RLS shadow smoke', 2, 0, 2, 2, 'active', true, 'per-bed', 1)`,
    [SHADOW.roomTypeA, SHADOW.tenantId, SHADOW.organizationId, SHADOW.propertyA, SHADOW.roomTypeB, SHADOW.propertyB],
  );
  await pool.query(
    `INSERT INTO rooms (
       id, tenant_id, organization_id, property_id, room_type_id, number, name,
       floor, status, housekeeping_status, maintenance_status, is_active
     )
     VALUES
       ($1, $2, $3, $4, $5, 'RLS-A-001', 'RLS Shadow Room Alpha', 'RLS', 'active', 'clean', 'ok', true),
       ($6, $2, $3, $7, $8, 'RLS-B-001', 'RLS Shadow Room Beta', 'RLS', 'active', 'clean', 'ok', true)`,
    [
      SHADOW.roomA,
      SHADOW.tenantId,
      SHADOW.organizationId,
      SHADOW.propertyA,
      SHADOW.roomTypeA,
      SHADOW.roomB,
      SHADOW.propertyB,
      SHADOW.roomTypeB,
    ],
  );
  await pool.query(
    `INSERT INTO room_beds (
       id, tenant_id, organization_id, property_id, room_id, room_type_id,
       label, status, occupancy, is_active, sort_order
     )
     VALUES
       ($1, $2, $3, $4, $5, $6, 'A1', 'active', 'vacant', true, 1),
       ($7, $2, $3, $8, $9, $10, 'B1', 'active', 'vacant', true, 1)`,
    [
      SHADOW.bedA,
      SHADOW.tenantId,
      SHADOW.organizationId,
      SHADOW.propertyA,
      SHADOW.roomA,
      SHADOW.roomTypeA,
      SHADOW.bedB,
      SHADOW.propertyB,
      SHADOW.roomB,
      SHADOW.roomTypeB,
    ],
  );
};

const installShadowPolicies = async (pool: Pool) => {
  for (const table of TARGET_TABLES) {
    await pool.query(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`);
    await pool.query(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`);
  }

  await pool.query(`CREATE POLICY room_types_select_policy ON room_types FOR SELECT USING (${propertyScopeExpression})`);
  await pool.query(
    `CREATE POLICY room_types_insert_update_policy ON room_types
       FOR ALL
       USING (${propertyScopeExpression})
       WITH CHECK (${propertyScopeExpression})`,
  );
  await pool.query(`CREATE POLICY rooms_select_policy ON rooms FOR SELECT USING (${propertyScopeExpression})`);
  await pool.query(`CREATE POLICY room_beds_select_policy ON room_beds FOR SELECT USING (${propertyScopeExpression})`);
};

const contextForProperty = (propertyId: string, userId: string): DbContextInput => ({
  currentUserId: userId,
  tenantId: SHADOW.tenantId,
  organizationId: SHADOW.organizationId,
  propertyIds: [propertyId],
  securityRole: "PROPERTY_ADMIN",
  isSuperAdmin: false,
  contextKind: "user_request",
});

const contextA = contextForProperty(SHADOW.propertyA, "user-roomix-alpha-admin");
const contextB = contextForProperty(SHADOW.propertyB, "user-roomix-beta-admin");
const superadminContext: DbContextInput = {
  currentUserId: "user-roomix-superadmin",
  tenantId: SHADOW.tenantId,
  organizationId: SHADOW.organizationId,
  propertyIds: [],
  securityRole: "SUPER_ADMIN_ROOMIX",
  isSuperAdmin: true,
  contextKind: "superadmin_request",
};
const workerContext: DbContextInput = {
  currentUserId: "worker-roomix-shadow",
  tenantId: SHADOW.tenantId,
  organizationId: SHADOW.organizationId,
  propertyIds: [],
  securityRole: "SYSTEM_WORKER",
  isSuperAdmin: false,
  contextKind: "worker",
};

const countVisible = async (client: Pool | PoolClient, table: TargetTable, ids: readonly string[]) => {
  const result = await client.query<{ count: number }>(
    `SELECT COUNT(*)::int AS count FROM ${table} WHERE id = ANY($1::text[])`,
    [ids],
  );
  return result.rows[0].count;
};

const countVisibleWithoutContext = async (pool: Pool, table: TargetTable, ids: readonly string[]) => {
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query("BEGIN");
    transactionStarted = true;
    await useShadowRuntimeRole(client);
    return await countVisible(client, table, ids);
  } finally {
    if (transactionStarted) {
      await client.query("ROLLBACK").catch(() => undefined);
    }
    client.release();
  }
};

const countVisibleWithContext = async (pool: Pool, context: DbContextInput, table: TargetTable, ids: readonly string[]) =>
  withDbContext(
    context,
    async (handle) => {
      assert(handle.client, "PostgreSQL RLS shadow context requires a transaction client.");
      await useShadowRuntimeRole(handle.client);
      return countVisible(handle.client, table, ids);
    },
    { postgresPool: pool },
  );

const assertRejectsRls = async (fn: () => Promise<unknown>, label: string) => {
  await assert.rejects(
    fn,
    (error: unknown) =>
      typeof error === "object" &&
      error !== null &&
      "message" in error &&
      /row-level security|violates row-level security|WITH CHECK/i.test(String((error as { message?: unknown }).message)),
    label,
  );
};

const runIsolationAssertions = async (pool: Pool) => {
  const roomTypeIds = [SHADOW.roomTypeA, SHADOW.roomTypeB];
  const roomIds = [SHADOW.roomA, SHADOW.roomB];
  const bedIds = [SHADOW.bedA, SHADOW.bedB];

  assert.equal(await countVisibleWithoutContext(pool, "room_types", roomTypeIds), 0, "No context must not read room_types.");
  assert.equal(await countVisibleWithoutContext(pool, "rooms", roomIds), 0, "No context must not read rooms.");
  assert.equal(await countVisibleWithoutContext(pool, "room_beds", bedIds), 0, "No context must not read room_beds.");

  assert.equal(await countVisibleWithContext(pool, contextA, "room_types", roomTypeIds), 1, "Property A context sees only A room type.");
  assert.equal(await countVisibleWithContext(pool, contextA, "rooms", roomIds), 1, "Property A context sees only A room.");
  assert.equal(await countVisibleWithContext(pool, contextA, "room_beds", bedIds), 1, "Property A context sees only A bed.");

  assert.equal(await countVisibleWithContext(pool, contextB, "room_types", roomTypeIds), 1, "Property B context sees only B room type.");
  assert.equal(await countVisibleWithContext(pool, contextB, "rooms", roomIds), 1, "Property B context sees only B room.");
  assert.equal(await countVisibleWithContext(pool, contextB, "room_beds", bedIds), 1, "Property B context sees only B bed.");

  assert.equal(await countVisibleWithContext(pool, superadminContext, "room_types", roomTypeIds), 2, "Superadmin context must be explicit and see both room types.");
  assert.equal(await countVisibleWithContext(pool, workerContext, "room_types", roomTypeIds), 2, "Worker context must be explicit and see both room types.");

  const updateOutsideScope = await withDbContext(
    contextA,
    async (handle) => {
      assert(handle.client, "PostgreSQL RLS shadow context requires a transaction client.");
      await useShadowRuntimeRole(handle.client);
      const result = await handle.query(
        "UPDATE room_types SET description = 'should not update B' WHERE id = $1",
        [SHADOW.roomTypeB],
      );
      return result.rowCount || 0;
    },
    { postgresPool: pool },
  );
  assert.equal(updateOutsideScope, 0, "Property A context must not update property B rows.");

  await assertRejectsRls(
    () =>
      withDbContext(
        contextA,
        async (handle) => {
          assert(handle.client, "PostgreSQL RLS shadow context requires a transaction client.");
          await useShadowRuntimeRole(handle.client);
          return handle.query(
            `INSERT INTO room_types (
               id, tenant_id, organization_id, property_id, name, description,
               capacity_adults, capacity_children, max_occupancy, base_occupancy,
               status, is_shared, default_sales_base, bed_count
             )
             VALUES ($1, $2, $3, $4, 'RLS Blocked Insert B', 'Should fail', 2, 0, 2, 2, 'active', false, 'per-room', 0)`,
            [SHADOW.roomTypeBlockedInsertB, SHADOW.tenantId, SHADOW.organizationId, SHADOW.propertyB],
          );
        },
        { postgresPool: pool },
      ),
    "WITH CHECK must block inserting property B with property A context.",
  );

  await withDbContext(
    contextA,
    async (handle) => {
      assert(handle.client, "PostgreSQL RLS shadow context requires a transaction client.");
      await useShadowRuntimeRole(handle.client);
      return handle.query(
        `INSERT INTO room_types (
           id, tenant_id, organization_id, property_id, name, description,
           capacity_adults, capacity_children, max_occupancy, base_occupancy,
           status, is_shared, default_sales_base, bed_count
         )
         VALUES ($1, $2, $3, $4, 'RLS Allowed Insert A', 'Should pass', 2, 0, 2, 2, 'active', false, 'per-room', 0)`,
        [SHADOW.roomTypeAllowedInsertA, SHADOW.tenantId, SHADOW.organizationId, SHADOW.propertyA],
      );
    },
    { postgresPool: pool },
  );

  await assertRejectsRls(
    () =>
      withDbContext(
        contextA,
        async (handle) => {
          assert(handle.client, "PostgreSQL RLS shadow context requires a transaction client.");
          await useShadowRuntimeRole(handle.client);
          return handle.query(
            "UPDATE room_types SET property_id = $1 WHERE id = $2",
            [SHADOW.propertyB, SHADOW.roomTypeA],
          );
        },
        { postgresPool: pool },
      ),
    "WITH CHECK must block moving property A row into property B scope.",
  );
};

const main = async () => {
  assertLocalPostgresOnly();
  const pool = openPostgresPool();
  let installedPolicies = false;

  try {
    await pool.query("SELECT 1");
    await runPostgresMigrations(pool);
    await seedPostgresQaFoundation(pool);
    await assertNoNonShadowPolicies(pool);
    await rollbackShadowPolicies(pool);
    await verifyNoPoliciesLeft(pool);
    await ensureShadowRuntimeRole(pool);

    const state = await queryRlsState(pool);
    const ownerTables = state.filter((row) => row.owner === row.current_user).map((row) => row.relname);
    console.log(
      `[rls:shadow:test] Local runtime owns ${ownerTables.join(", ")}; FORCE RLS plus ${SHADOW_RUNTIME_ROLE} will be used.`,
    );

    await installShadowData(pool);
    await installShadowPolicies(pool);
    installedPolicies = true;
    await runIsolationAssertions(pool);
    console.log("[rls:shadow:test] Isolation and WITH CHECK assertions passed.");
  } finally {
    try {
      if (installedPolicies) {
        await rollbackShadowPolicies(pool);
      } else {
        await rollbackShadowPolicies(pool).catch(() => undefined);
      }
      await cleanupShadowData(pool).catch(() => undefined);
      await cleanupShadowRuntimeRole(pool);
      await verifyNoPoliciesLeft(pool);
    } finally {
      await closePostgresPool(pool);
    }
  }

  console.log("[rls:shadow:test] Rollback verified: no shadow policies, RLS disabled on target tables.");
};

await main();
