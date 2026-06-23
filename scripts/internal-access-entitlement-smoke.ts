// Smoke: internal principal-type model + commercial-entitlement decision.

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.NODE_ENV = "test";
process.env.ROOMIX_DATABASE_PROVIDER = "sqlite";
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-entitlement-"));
const databasePath = path.join(tempDir, "roomix.sqlite");
process.env.DATABASE_URL = `file:${databasePath}`;
process.env.ROOMIX_AUTH_SECRET = "entitlement-smoke-secret-with-adequate-length-0001";

const log = (msg: string) => console.log(`[internal-access:test] ${msg}`);
const realHash = () => `scrypt:salt:${crypto.scryptSync("pw", "salt", 64).toString("hex")}`;

const main = async () => {
  const {
    ACCOUNT_TYPES,
    normalizeAccountType,
    isInternalAccountType,
    resolveEntitlement,
    buildAuthContext,
    safeAuthUser,
    buildAuthUsersFromEnv,
  } = await import("../server/security.ts");

  for (const accountType of ["EMPLOYEE", "SUPER_ADMIN", "OWNER"] as const) {
    const decision = resolveEntitlement({ accountType });
    assert.equal(decision.isInternal, true, `${accountType} must be internal`);
    assert.equal(decision.commercialGatesApply, false, `${accountType} must be exempt from gates`);
  }
  for (const accountType of ["CUSTOMER", "DEMO"] as const) {
    const decision = resolveEntitlement({ accountType });
    assert.equal(decision.isInternal, false, `${accountType} must not be internal`);
    assert.equal(decision.commercialGatesApply, true, `${accountType} must keep gates`);
  }
  assert.deepEqual([...ACCOUNT_TYPES], ["CUSTOMER", "DEMO", "EMPLOYEE", "SUPER_ADMIN", "OWNER"]);

  assert.equal(normalizeAccountType("OWNER"), "OWNER");
  assert.equal(normalizeAccountType("owner"), "OWNER", "case-insensitive");
  assert.equal(normalizeAccountType(" employee "), "EMPLOYEE", "trimmed");
  assert.equal(normalizeAccountType("bogus"), "CUSTOMER", "unknown => CUSTOMER");
  assert.equal(normalizeAccountType(null), "CUSTOMER");
  assert.equal(normalizeAccountType("", "TENANT_OWNER"), "CUSTOMER");
  assert.equal(normalizeAccountType("EMPLOYEE", "MANAGER"), "EMPLOYEE");
  assert.equal(normalizeAccountType("", "SUPER_ADMIN_ROOMIX"), "SUPER_ADMIN");
  assert.equal(normalizeAccountType("CUSTOMER", "SUPER_ADMIN_ROOMIX"), "SUPER_ADMIN");
  assert.equal(normalizeAccountType("DEMO", "SUPER_ADMIN_ROOMIX"), "SUPER_ADMIN");
  assert.equal(normalizeAccountType("OWNER", "SUPER_ADMIN_ROOMIX"), "OWNER");

  assert.equal(isInternalAccountType("OWNER"), true);
  assert.equal(isInternalAccountType("EMPLOYEE"), true);
  assert.equal(isInternalAccountType("CUSTOMER"), false);

  process.env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH = realHash();
  const envUsers = buildAuthUsersFromEnv();
  const superAdminEnv = envUsers.find((u) => u.securityRole === "SUPER_ADMIN_ROOMIX");
  assert(superAdminEnv, "env SUPER_ADMIN user present");
  assert.equal(superAdminEnv!.accountType, "SUPER_ADMIN");
  const superCtx = buildAuthContext(superAdminEnv!);
  assert.equal(superCtx.accountType, "SUPER_ADMIN");
  assert.equal(superCtx.entitlement?.commercialGatesApply, false);
  const superSafe = safeAuthUser(superAdminEnv!);
  assert.equal(superSafe.accountType, "SUPER_ADMIN");
  assert.equal(superSafe.commercialGatesApply, false);
  assert.equal(superSafe.isInternalAccount, true);
  assert.equal(superSafe.isPlatformUser, true);
  const ownerEnv = envUsers.find((u) => u.role === "OWNER");
  if (ownerEnv) {
    assert.equal(ownerEnv.accountType, "CUSTOMER", "legacy OWNER env user is a CUSTOMER tenant-owner");
    assert.equal(safeAuthUser(ownerEnv).commercialGatesApply, true, "customer owner stays gated");
  }

  const { runConfiguredMigrations } = await import("../server/db/migrate.ts");
  await runConfiguredMigrations();

  const { openRoomixDatabase } = await import("../server/db/database.ts");
  const seed = openRoomixDatabase();
  try {
    const now = new Date().toISOString();
    const hash = realHash();
    seed.prepare(`INSERT INTO tenants (id, name) VALUES ('tenant-ent', 'Entitlement Test')`).run();
    const insertUser = seed.prepare(
      `INSERT INTO users (id, tenant_id, email, name, password_hash, security_role, account_type, status, session_version, created_at, updated_at)
       VALUES (?, 'tenant-ent', ?, ?, ?, ?, ?, 'active', 1, ?, ?)`,
    );
    insertUser.run("u-owner", "infloworkdigital@gmail.com", "Owner", hash, "SUPER_ADMIN_ROOMIX", "OWNER", now, now);
    insertUser.run("u-super", "op@roomix.test", "Operator", hash, "SUPER_ADMIN_ROOMIX", "CUSTOMER", now, now);
    insertUser.run("u-cust", "cust@example.com", "Customer", hash, "TENANT_OWNER", "CUSTOMER", now, now);

    assert.throws(
      () =>
        seed
          .prepare(
            `INSERT INTO users (id, tenant_id, email, name, password_hash, security_role, account_type, status, session_version)
             VALUES ('u-bad', 'tenant-ent', 'bad@example.com', 'Bad', 'x', 'VIEWER', 'HACKER', 'active', 1)`,
          )
          .run(),
      /CHECK|constraint/i,
      "invalid account_type must be rejected by the DB CHECK constraint",
    );
  } finally {
    seed.close();
  }

  const { createConfiguredAuthStore } = await import("../server/db/authRepository.ts");
  const store = createConfiguredAuthStore();
  try {
    const owner = await store.buildAuthUser("u-owner");
    assert(owner, "owner resolves");
    assert.equal(owner!.accountType, "OWNER");
    assert.equal(safeAuthUser(owner!).commercialGatesApply, false, "platform owner is exempt");

    const operator = await store.buildAuthUser("u-super");
    assert.equal(operator!.accountType, "SUPER_ADMIN", "stale CUSTOMER on god role forced internal at read time");
    assert.equal(safeAuthUser(operator!).commercialGatesApply, false);

    const customer = await store.buildAuthUser("u-cust");
    assert.equal(customer!.accountType, "CUSTOMER");
    assert.equal(safeAuthUser(customer!).commercialGatesApply, true, "customer stays gated");
  } finally {
    await store.close();
  }

  log("OK - entitlement model, account_type invariant, migration column + CHECK, and live store path all validated.");
};

main()
  .then(() => {
    fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  })
  .catch((err) => {
    console.error("[internal-access:test] FAILED:", err instanceof Error ? err.stack : err);
    try {
      fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      /* ignore */
    }
    process.exitCode = 1;
  });
