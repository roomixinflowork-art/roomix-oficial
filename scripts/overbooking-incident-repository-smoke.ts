import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.NODE_ENV = "test";
process.env.ROOMIX_AUTH_SECRET = "ovb-incident-smoke-secret-with-adequate-length";
const seedHashSalt = "ovb-incident-smoke-salt";
process.env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH = `scrypt:${seedHashSalt}:${crypto
  .scryptSync("ovb-incident-smoke-password", seedHashSalt, 64)
  .toString("hex")}`;
process.env.ROOMIX_AUTH_OWNER_PROPERTY_IDS = "prop-qa-alpha";
process.env.ROOMIX_AUTH_RECEPTION_PROPERTY_IDS = "prop-qa-alpha";
process.env.ROOMIX_AUTH_HOUSEKEEPING_PROPERTY_IDS = "prop-qa-alpha";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-ovb-incident-"));
process.env.DATABASE_URL = `file:${path.join(tempDir, "roomix.sqlite")}`;

const { openRoomixDatabase } = await import("../server/db/database.ts");
const { runMigrations } = await import("../server/db/migrate.ts");
const { seedQaFoundation } = await import("./db-seed.ts");
const { createSqliteOverbookingIncidentStore } = await import(
  "../server/db/overbookingIncidentRepository.ts"
);
const { buildAuthContext, buildAuthUsersFromEnv } = await import("../server/security.ts");

const db = openRoomixDatabase();

const c: Array<[string, () => Promise<void> | void]> = [];
const add = (label: string, fn: () => Promise<void> | void) => c.push([label, fn]);

try {
  runMigrations(db);
  seedQaFoundation(db);

  const baseUser = buildAuthUsersFromEnv().find((u) => u.role === "OWNER") || buildAuthUsersFromEnv()[0];
  const baseContext = buildAuthContext(baseUser);

  const alphaAdminContext = {
    ...baseContext,
    actorUserId: "user-roomix-alpha-admin",
    tenantId: "tenant-roomix-qa",
    organizationId: "org-roomix-qa",
    workspaceId: "ws-roomix-qa",
    securityRole: "PROPERTY_ADMIN" as const,
    allowedPropertyIds: ["prop-qa-alpha"],
    canAccessAllProperties: false,
  };

  const betaAdminContext = {
    ...alphaAdminContext,
    actorUserId: "user-roomix-beta-admin",
    allowedPropertyIds: ["prop-qa-beta"],
  };

  const store = createSqliteOverbookingIncidentStore(db);

  add("the new table exists", () => {
    const row = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='overbooking_incidents'")
      .get();
    assert.ok(row, "overbooking_incidents table should exist after runMigrations");
  });

  add("record creates an incident with status=open + computed nights", async () => {
    const { incident, created } = await store.recordOverbookingIncident(alphaAdminContext, "prop-qa-alpha", {
      tenantId: "tenant-roomix-qa",
      propertyId: "prop-qa-alpha",
      roomId: "room-qa-alpha-101",
      sourceChannel: "booking",
      externalReservationId: "BK-001",
      checkInDate: "2026-06-10",
      checkOutDate: "2026-06-12",
    });
    assert.equal(created, true);
    assert.equal(incident.status, "open");
    assert.equal(incident.nights, 2);
    assert.equal(incident.severity, "warning");
    assert.equal(incident.sourceChannel, "booking");
    assert.equal(incident.tenantId, "tenant-roomix-qa");
    assert.equal(incident.propertyId, "prop-qa-alpha");
  });

  add("record is idempotent on (tenant, property, channel, externalReservationId)", async () => {
    const a = await store.recordOverbookingIncident(alphaAdminContext, "prop-qa-alpha", {
      tenantId: "tenant-roomix-qa",
      propertyId: "prop-qa-alpha",
      roomId: "room-qa-alpha-101",
      sourceChannel: "booking",
      externalReservationId: "BK-001",
      checkInDate: "2026-06-10",
      checkOutDate: "2026-06-12",
    });
    assert.equal(a.created, false, "second record with same external id must reuse the first incident");
  });

  add("list returns only the requested property scope", async () => {
    const incidents = await store.listOverbookingIncidents(alphaAdminContext, "prop-qa-alpha");
    assert.ok(incidents.length >= 1);
    assert.ok(incidents.every((i) => i.propertyId === "prop-qa-alpha"));
  });

  add("listing another property under alpha context throws 403", async () => {
    await assert.rejects(
      () => store.listOverbookingIncidents(alphaAdminContext, "prop-qa-beta"),
      (err: Error) => /PROPERTY_FORBIDDEN/.test(err.message),
    );
  });

  add("countOpen counts only this property", async () => {
    const count = await store.countOpenOverbookingIncidents(alphaAdminContext, "prop-qa-alpha");
    assert.equal(count >= 1, true);
  });

  add("get returns incident under correct scope", async () => {
    const list = await store.listOverbookingIncidents(alphaAdminContext, "prop-qa-alpha");
    const found = await store.getOverbookingIncident(alphaAdminContext, "prop-qa-alpha", list[0].id);
    assert.ok(found);
    assert.equal(found!.id, list[0].id);
  });

  add("get for an alpha incident under beta context returns null (tenant/property scoped)", async () => {
    const list = await store.listOverbookingIncidents(alphaAdminContext, "prop-qa-alpha");
    await assert.rejects(
      () => store.getOverbookingIncident(betaAdminContext, "prop-qa-alpha", list[0].id),
      (err: Error) => /PROPERTY_FORBIDDEN/.test(err.message),
    );
  });

  add("resolve transitions to resolved", async () => {
    const list = await store.listOverbookingIncidents(alphaAdminContext, "prop-qa-alpha", { status: "open" });
    const target = list[0];
    const resolved = await store.resolveOverbookingIncident(alphaAdminContext, "prop-qa-alpha", target.id, {
      resolutionType: "relocated",
      notes: "Realocado para 102",
    });
    assert.equal(resolved.status, "resolved");
    assert.equal(resolved.resolutionType, "relocated");
    assert.ok(resolved.resolvedAt);
  });

  add("resolve twice throws 409 (already closed)", async () => {
    const list = await store.listOverbookingIncidents(alphaAdminContext, "prop-qa-alpha", { status: "resolved" });
    const target = list[0];
    await assert.rejects(
      () =>
        store.resolveOverbookingIncident(alphaAdminContext, "prop-qa-alpha", target.id, {
          resolutionType: "relocated",
        }),
      (err: Error) => /OVERBOOKING_INCIDENT_ALREADY_CLOSED/.test(err.message),
    );
  });

  add("ignore creates with status=ignored", async () => {
    const fresh = await store.recordOverbookingIncident(alphaAdminContext, "prop-qa-alpha", {
      tenantId: "tenant-roomix-qa",
      propertyId: "prop-qa-alpha",
      roomId: "room-qa-alpha-101",
      sourceChannel: "airbnb",
      externalReservationId: "AB-001",
      checkInDate: "2026-07-01",
      checkOutDate: "2026-07-03",
    });
    const ignored = await store.ignoreOverbookingIncident(alphaAdminContext, "prop-qa-alpha", fresh.incident.id, {
      notes: "Duplicado",
    });
    assert.equal(ignored.status, "ignored");
    assert.equal(ignored.resolutionType, "ignored");
  });

  add("checkout <= checkin rejected at validation layer", async () => {
    await assert.rejects(
      () =>
        store.recordOverbookingIncident(alphaAdminContext, "prop-qa-alpha", {
          tenantId: "tenant-roomix-qa",
          propertyId: "prop-qa-alpha",
          roomId: "room-qa-alpha-101",
          sourceChannel: "booking",
          checkInDate: "2026-07-10",
          checkOutDate: "2026-07-10",
        }),
      (err: Error) => /OVERBOOKING_DATES_INVALID/.test(err.message),
    );
  });

  add("invalid source channel rejected", async () => {
    await assert.rejects(
      () =>
        store.recordOverbookingIncident(alphaAdminContext, "prop-qa-alpha", {
          tenantId: "tenant-roomix-qa",
          propertyId: "prop-qa-alpha",
          roomId: "room-qa-alpha-101",
          sourceChannel: "intruder" as never,
          checkInDate: "2026-07-10",
          checkOutDate: "2026-07-12",
        }),
      (err: Error) => /OVERBOOKING_CHANNEL_INVALID/.test(err.message),
    );
  });

  add("listing under wrong-tenant context throws 403 (no cross-tenant leak)", async () => {
    const otherTenantContext = { ...alphaAdminContext, tenantId: "tenant-other" };
    await assert.rejects(
      () => store.listOverbookingIncidents(otherTenantContext, "prop-qa-alpha"),
      (err: Error) => /PROPERTY_FORBIDDEN/.test(err.message),
    );
  });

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
    process.stderr.write(`\noverbooking-incident-repository-smoke: ${failed} FAILED of ${c.length}\n`);
  } else {
    process.stdout.write(`\noverbooking-incident-repository-smoke: all ${c.length} assertions passed\n`);
  }
} finally {
  try {
    db.close();
  } catch {
    // ignore
  }
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // ignore
  }
}
