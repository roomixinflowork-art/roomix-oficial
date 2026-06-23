import assert from "node:assert/strict";
import type { DbContextInput } from "../server/db/dbContext.ts";
import type { QaAuthUser } from "../server/security.ts";

process.env.NODE_ENV = process.env.NODE_ENV || "test";

const {
  closePostgresPool,
  getDatabaseProvider,
  openOwnedPostgresPool,
} = await import("../server/db/database.ts");
const {
  DB_CONTEXT_SETTING_NAMES,
  dbContextFromAuthContext,
  normalizeDbContext,
  readPostgresDbContextSettingsForTest,
  serializeDbContextSettings,
  withDbContext,
} = await import("../server/db/dbContext.ts");
const { buildAuthContext } = await import("../server/security.ts");

const baseContext: DbContextInput = {
  currentUserId: "user-db-context-smoke",
  tenantId: "tenant-roomix-qa",
  organizationId: "org-roomix-qa",
  propertyIds: ["prop-qa-beta", "prop-qa-alpha", "prop-qa-alpha", " "],
  securityRole: "PROPERTY_ADMIN",
  isSuperAdmin: false,
  contextKind: "user_request",
};

const normalizeSettingValue = (value: string | null | undefined) => value || null;

const assertContextSerialization = () => {
  const normalized = normalizeDbContext(baseContext);
  assert.deepEqual(normalized.propertyIds, ["prop-qa-alpha", "prop-qa-beta"]);
  assert.equal(normalized.isSuperAdmin, false);

  const settings = serializeDbContextSettings(baseContext);
  assert.equal(settings["app.current_user_id"], "user-db-context-smoke");
  assert.equal(settings["app.current_tenant_id"], "tenant-roomix-qa");
  assert.equal(settings["app.current_organization_id"], "org-roomix-qa");
  assert.equal(settings["app.current_property_ids"], JSON.stringify(["prop-qa-alpha", "prop-qa-beta"]));
  assert.equal(settings["app.security_role"], "PROPERTY_ADMIN");
  assert.equal(settings["app.is_superadmin"], "false");
  assert.equal(settings["app.context_kind"], "user_request");

  const authUser: QaAuthUser = {
    id: "user-superadmin-smoke",
    name: "Super Admin Smoke",
    email: "superadmin.context@roomix.test",
    role: "SUPER_ADMIN_ROOMIX",
    securityRole: "SUPER_ADMIN_ROOMIX",
    passwordHash: "not-used",
    tenantId: "tenant-roomix-qa",
    organizationId: "org-roomix-qa",
    workspaceId: "ws-roomix-qa",
    propertyIds: ["prop-qa-alpha"],
    sessionVersion: 1,
  };
  const authContext = buildAuthContext(authUser);
  const dbContext = dbContextFromAuthContext(authContext);
  assert.equal(dbContext.contextKind, "superadmin_request");
  assert.equal(dbContext.isSuperAdmin, true);
  assert.deepEqual(dbContext.propertyIds, ["prop-qa-alpha"]);
};

const assertSqliteNoop = async () => {
  const result = await withDbContext(
    baseContext,
    async (handle) => {
      assert.equal(handle.provider, "sqlite");
      assert.equal(handle.client, undefined);
      assert.equal(handle.context.tenantId, "tenant-roomix-qa");
      return "sqlite-ok";
    },
    { provider: "sqlite" },
  );
  assert.equal(result, "sqlite-ok");
};

const readCurrentSetting = async (pool: ReturnType<typeof openOwnedPostgresPool>, settingName: string) => {
  const result = await pool.query<{ value: string | null }>(
    "SELECT current_setting($1, true) AS value",
    [settingName],
  );
  return normalizeSettingValue(result.rows[0]?.value);
};

const assertPostgresContext = async () => {
  const pool = openOwnedPostgresPool();

  try {
    await pool.query("SELECT 1");
    assert.equal(await readCurrentSetting(pool, "app.current_user_id"), null);

    let outsideContextDuringTransaction: string | null = "not-checked";
    const queryResult = await withDbContext(
      baseContext,
      async (handle) => {
        assert.equal(handle.provider, "postgres");
        assert(handle.client, "PostgreSQL context must expose the transaction client.");

        const settings = await readPostgresDbContextSettingsForTest(handle.client);
        assert.equal(settings["app.current_user_id"], "user-db-context-smoke");
        assert.equal(settings["app.current_tenant_id"], "tenant-roomix-qa");
        assert.equal(settings["app.current_organization_id"], "org-roomix-qa");
        assert.equal(settings["app.current_property_ids"], JSON.stringify(["prop-qa-alpha", "prop-qa-beta"]));
        assert.equal(settings["app.security_role"], "PROPERTY_ADMIN");
        assert.equal(settings["app.is_superadmin"], "false");
        assert.equal(settings["app.context_kind"], "user_request");

        outsideContextDuringTransaction = await readCurrentSetting(pool, "app.current_user_id");

        const result = await handle.query<{ value: number }>("SELECT 1::int AS value");
        return result.rows[0].value;
      },
      { postgresPool: pool },
    );

    assert.equal(queryResult, 1);
    assert.equal(outsideContextDuringTransaction, null, "DB context must not leak to another pool client.");
    assert.equal(await readCurrentSetting(pool, "app.current_user_id"), null, "DB context must clear after commit.");

    await assert.rejects(
      () =>
        withDbContext(
          { ...baseContext, currentUserId: "user-db-context-rollback" },
          async (handle) => {
            assert(handle.client);
            const settings = await readPostgresDbContextSettingsForTest(handle.client);
            assert.equal(settings["app.current_user_id"], "user-db-context-rollback");
            throw new Error("forced rollback for db context smoke");
          },
          { postgresPool: pool },
        ),
      /forced rollback for db context smoke/,
    );
    assert.equal(await readCurrentSetting(pool, "app.current_user_id"), null, "DB context must clear after rollback.");

    const outsideCount = await pool.query<{ value: number }>(
      "SELECT COUNT(*)::int AS value FROM (SELECT 1 AS id) scoped_probe",
    );
    const insideCount = await withDbContext(
      baseContext,
      async (handle) => {
        const result = await handle.query<{ value: number }>(
          "SELECT COUNT(*)::int AS value FROM (SELECT 1 AS id) scoped_probe",
        );
        return result.rows[0].value;
      },
      { postgresPool: pool },
    );
    assert.equal(insideCount, outsideCount.rows[0].value, "DB context helper must not alter query results without RLS policies.");

    for (const settingName of DB_CONTEXT_SETTING_NAMES) {
      assert.equal(
        await readCurrentSetting(pool, settingName),
        null,
        `${settingName} must not remain set after context transactions.`,
      );
    }
  } finally {
    await closePostgresPool(pool);
  }
};

assertContextSerialization();
await assertSqliteNoop();

if (getDatabaseProvider() !== "postgres") {
  console.log("[db:context:test] PostgreSQL checks skipped. Set the local PostgreSQL provider and connection env to run.");
  console.log("[db:context:test] SQLite no-op and context serialization checks passed.");
  process.exit(0);
}

await assertPostgresContext();
console.log("[db:context:test] PostgreSQL transaction-local DB context checks passed.");
