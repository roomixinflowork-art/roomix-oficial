import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Reports + Operational Pulse smoke.
// Proves:
//   1. TENANT/PROPERTY ISOLATION — a property never sees another property's
//      aggregated data, and cross-property access throws PROPERTY_FORBIDDEN.
//   2. PLAN GATING — advancedReportLimit and the analytics (pulse) module are
//      enforced exactly per plan (Starter/Growth/Evolution/Enterprise).
//   3. The aggregation math is correct against the QA seed.

process.env.NODE_ENV = "test";
process.env.ROOMIX_AUTH_SECRET = "reports-pulse-smoke-secret-with-adequate-length";
const seedHashSalt = "reports-pulse-smoke-salt";
process.env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH = `scrypt:${seedHashSalt}:${crypto
  .scryptSync("reports-pulse-smoke-password", seedHashSalt, 64)
  .toString("hex")}`;
process.env.ROOMIX_AUTH_OWNER_PROPERTY_IDS = "prop-qa-alpha";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-reports-pulse-"));
process.env.DATABASE_URL = `file:${path.join(tempDir, "roomix.sqlite")}`;

const { openRoomixDatabase } = await import("../server/db/database.ts");
const { runMigrations } = await import("../server/db/migrate.ts");
const { seedQaFoundation } = await import("./db-seed.ts");
const { createSqliteReportsStore, normalizeReportRange } = await import(
  "../server/db/reportsRepository.ts"
);
const {
  advancedReportLimitForPlan,
  unlockedAdvancedReportsForPlan,
  canUseReportForPlan,
  canUseOperationalPulseForPlan,
} = await import("../server/planGates.ts");
const { buildAuthContext, buildAuthUsersFromEnv } = await import("../server/security.ts");

const db = openRoomixDatabase();
const c: Array<[string, () => Promise<void> | void]> = [];
const add = (label: string, fn: () => Promise<void> | void) => c.push([label, fn]);

try {
  runMigrations(db);
  seedQaFoundation(db);

  // Grant a non-superadmin user explicit access to prop-qa-beta so we can prove
  // beta sees ONLY beta data (the QA seed only ships alpha-scoped staff users).
  db.prepare(
    `INSERT INTO users (id, tenant_id, email, name, password_hash, security_role, status, session_version, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'active', 1, datetime('now'), datetime('now'))
     ON CONFLICT(tenant_id, email) DO NOTHING`,
  ).run(
    "user-roomix-beta-admin",
    "tenant-roomix-qa",
    "admin.beta@roomix.test",
    "Admin Propriedade Beta",
    process.env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH || "scrypt:x:00",
    "PROPERTY_ADMIN",
  );
  db.prepare(
    `INSERT INTO user_property_access (id, tenant_id, organization_id, property_id, user_id, role, permissions_json, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
     ON CONFLICT(user_id, property_id) DO UPDATE SET status = 'active'`,
  ).run(
    "access-beta-admin-reports-smoke",
    "tenant-roomix-qa",
    "org-roomix-qa",
    "prop-qa-beta",
    "user-roomix-beta-admin",
    "PROPERTY_ADMIN",
    "[]",
    "active",
  );

  const baseUser = buildAuthUsersFromEnv()[0];
  const baseContext = buildAuthContext(baseUser);

  const alphaContext = {
    ...baseContext,
    actorUserId: "user-roomix-alpha-admin",
    tenantId: "tenant-roomix-qa",
    organizationId: "org-roomix-qa",
    workspaceId: "ws-prop-qa-alpha",
    securityRole: "PROPERTY_ADMIN" as const,
    allowedPropertyIds: ["prop-qa-alpha"],
    canAccessAllProperties: false,
  };
  const betaContext = {
    ...alphaContext,
    actorUserId: "user-roomix-beta-admin",
    allowedPropertyIds: ["prop-qa-beta"],
  };
  const superContext = {
    ...baseContext,
    actorUserId: "user-roomix-superadmin",
    tenantId: "tenant-roomix-qa",
    securityRole: "SUPER_ADMIN_ROOMIX" as const,
    allowedPropertyIds: [],
    canAccessAllProperties: true,
  };

  const store = createSqliteReportsStore(db);

  // A wide range that covers the seeded relative-date reservations (now..+14d).
  const today = new Date();
  const to = new Date(today);
  to.setUTCDate(to.getUTCDate() + 14);
  const range = normalizeReportRange(today.toISOString().slice(0, 10), to.toISOString().slice(0, 10));
  const todayStr = today.toISOString().slice(0, 10);

  // --- Tenant/property isolation ----------------------------------------
  add("alpha summary aggregates only alpha reservations (excludes beta 920)", async () => {
    const report = await store.getReport(alphaContext, "prop-qa-alpha", "summary", range);
    assert.equal(report.type, "summary");
    if (report.type !== "summary") return;
    // Seeded alpha: confirmed 780 + pending 1350 expected revenue = 2130.
    assert.equal(report.totals.expectedRevenue, 2130, `unexpected alpha revenue: ${report.totals.expectedRevenue}`);
    assert.equal(report.totals.reservations, 2, "alpha must see exactly its 2 reservations");
  });

  add("beta summary aggregates only beta reservations (920, excludes alpha)", async () => {
    const report = await store.getReport(betaContext, "prop-qa-beta", "summary", range);
    assert.equal(report.type, "summary");
    if (report.type !== "summary") return;
    assert.equal(report.totals.expectedRevenue, 920, `unexpected beta revenue: ${report.totals.expectedRevenue}`);
    assert.equal(report.totals.reservations, 1, "beta must see exactly its 1 reservation");
  });

  add("alpha context requesting beta property is forbidden (no cross-property leak)", async () => {
    await assert.rejects(
      () => store.getReport(alphaContext, "prop-qa-beta", "summary", range),
      (err: Error) => /PROPERTY_FORBIDDEN/.test(err.message),
    );
  });

  add("beta context requesting alpha property is forbidden", async () => {
    await assert.rejects(
      () => store.getReport(betaContext, "prop-qa-alpha", "financial", range),
      (err: Error) => /PROPERTY_FORBIDDEN/.test(err.message),
    );
  });

  add("reservations report rows are all alpha-scoped (no beta rows)", async () => {
    const report = await store.getReport(alphaContext, "prop-qa-alpha", "reservations", range);
    assert.equal(report.type, "reservations");
    if (report.type === "reservations") {
      assert.ok(report.rows.length >= 1);
      assert.ok(
        report.rows.every((r) => !/beta/i.test(r.reservationCode) && !/Beta/.test(r.guestName)),
        "reservations report leaked beta rows",
      );
    }
  });

  add("channels report shares add up to 100% within the property", async () => {
    const report = await store.getReport(alphaContext, "prop-qa-alpha", "channels", range);
    assert.equal(report.type, "channels");
    if (report.type === "channels") {
      assert.equal(report.totals.reservations, 2);
      const totalShare = report.bySource.reduce((s, r) => s + r.sharePct, 0);
      assert.ok(Math.abs(totalShare - 100) < 0.5, `shares should sum ~100, got ${totalShare}`);
    }
  });

  add("occupancy report is property-scoped and computes byRoomType only for alpha types", async () => {
    const report = await store.getReport(alphaContext, "prop-qa-alpha", "occupancy", range);
    assert.equal(report.type, "occupancy");
    if (report.type === "occupancy") {
      assert.ok(report.byRoomType.every((rt) => !/beta/i.test(rt.roomTypeId)), "occupancy leaked beta room types");
      assert.ok(report.totals.roomNightsAvailable > 0);
    }
  });

  add("nonexistent property throws NOT_FOUND (not silent empty)", async () => {
    await assert.rejects(
      () => store.getReport(alphaContext, "prop-does-not-exist", "summary", range),
      (err: Error) => /PROPERTY_NOT_FOUND|PROPERTY_FORBIDDEN/.test(err.message),
    );
  });

  // --- Superadmin can read any property in the tenant -------------------
  add("superadmin can read beta even though not in allowedPropertyIds", async () => {
    const report = await store.getReport(superContext, "prop-qa-beta", "summary", range);
    assert.equal(report.type, "summary");
    if (report.type !== "summary") return;
    assert.equal(report.totals.expectedRevenue, 920);
  });

  // --- Operational pulse ------------------------------------------------
  add("operational pulse is tenant/property scoped and returns alpha-only counts", async () => {
    const pulse = await store.getOperationalPulse(alphaContext, "prop-qa-alpha", todayStr);
    assert.equal(pulse.date, todayStr);
    assert.ok(pulse.occupancy.activeRooms >= 3, "alpha has 3 active rooms");
    // Beta has 2 rooms; alpha pulse must never count them.
    assert.ok(pulse.occupancy.activeRooms < 5, "pulse leaked beta rooms into alpha active room count");
    assert.ok(Array.isArray(pulse.alerts));
  });

  add("operational pulse cross-property access is forbidden", async () => {
    await assert.rejects(
      () => store.getOperationalPulse(alphaContext, "prop-qa-beta", todayStr),
      (err: Error) => /PROPERTY_FORBIDDEN/.test(err.message),
    );
  });

  // --- Plan gating (defense-in-depth helpers) ---------------------------
  add("advancedReportLimit matches the plan matrix", () => {
    assert.equal(advancedReportLimitForPlan("starter"), 0);
    assert.equal(advancedReportLimitForPlan("growth"), 1);
    assert.equal(advancedReportLimitForPlan("evolution"), 5);
    assert.equal(advancedReportLimitForPlan("enterprise"), null);
    assert.equal(advancedReportLimitForPlan(undefined), 0, "unknown plan defaults to starter (0)");
  });

  add("summary is always allowed; advanced reports unlock progressively", () => {
    for (const plan of ["starter", "growth", "evolution", "enterprise"]) {
      assert.equal(canUseReportForPlan("summary", plan), true, `summary must be allowed on ${plan}`);
    }
    // Starter: no advanced reports.
    assert.equal(canUseReportForPlan("occupancy", "starter"), false);
    assert.equal(canUseReportForPlan("financial", "starter"), false);
    // Growth: exactly the first advanced report (occupancy) — not financial.
    assert.equal(canUseReportForPlan("occupancy", "growth"), true);
    assert.equal(canUseReportForPlan("financial", "growth"), false);
    assert.equal(unlockedAdvancedReportsForPlan("growth").length, 1);
    // Evolution: first 5.
    assert.equal(unlockedAdvancedReportsForPlan("evolution").length, 5);
    assert.equal(canUseReportForPlan("guests", "evolution"), true);
    assert.equal(canUseReportForPlan("cancellations", "evolution"), false, "6th report is enterprise-only");
    // Enterprise: all.
    assert.equal(canUseReportForPlan("cancellations", "enterprise"), true);
    assert.equal(unlockedAdvancedReportsForPlan("enterprise").length, 6);
  });

  add("operational pulse is Evolution+ only", () => {
    assert.equal(canUseOperationalPulseForPlan("starter"), false);
    assert.equal(canUseOperationalPulseForPlan("growth"), false);
    assert.equal(canUseOperationalPulseForPlan("evolution"), true);
    assert.equal(canUseOperationalPulseForPlan("enterprise"), true);
  });

  add("unknown report types are rejected by the plan gate", () => {
    assert.equal(canUseReportForPlan("__hack__", "enterprise"), false);
  });
} catch (error) {
  process.stderr.write(`FATAL setup error\n${(error as Error).stack || error}\n`);
  process.exit(1);
}

let failed = 0;
for (const [label, fn] of c) {
  try {
    await fn();
    process.stdout.write(`ok  ${label}\n`);
  } catch (error) {
    failed += 1;
    process.stderr.write(`FAIL ${label}\n${(error as Error).stack || error}\n`);
  }
}
if (failed) {
  process.exitCode = 1;
  process.stderr.write(`\nreports-pulse-smoke: ${failed} FAILED of ${c.length}\n`);
} else {
  process.stdout.write(`\nreports-pulse-smoke: all ${c.length} assertions passed\n`);
}
