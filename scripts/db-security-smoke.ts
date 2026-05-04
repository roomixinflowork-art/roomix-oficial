import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.NODE_ENV = "test";
process.env.ROOMIX_AUTH_SECRET = "db-security-smoke-secret-with-adequate-length";
const seedHashSalt = "db-security-smoke-salt";
process.env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH = `scrypt:${seedHashSalt}:${crypto
  .scryptSync("db-security-smoke-password", seedHashSalt, 64)
  .toString("hex")}`;
process.env.ROOMIX_AUTH_OWNER_PROPERTY_IDS = "prop-qa-alpha";
process.env.ROOMIX_AUTH_RECEPTION_PROPERTY_IDS = "prop-qa-alpha";
process.env.ROOMIX_AUTH_HOUSEKEEPING_PROPERTY_IDS = "prop-qa-alpha";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-db-security-"));
process.env.DATABASE_URL = `file:${path.join(tempDir, "roomix.sqlite")}`;

const { openRoomixDatabase } = await import("../server/db/database.ts");
const {
  assertDatabaseRuntimeSafety,
  getDatabaseProvider,
  openRoomixDatabase: openProviderDatabase,
} = await import("../server/db/database.ts");
const { runMigrations } = await import("../server/db/migrate.ts");
const { seedQaFoundation } = await import("./db-seed.ts");
const { createSqliteAuthStore, hashSessionToken } = await import("../server/db/authRepository.ts");
const { createSqliteGuestReservationStore } = await import("../server/db/guestReservationRepository.ts");
const { createSqliteInventoryStore } = await import("../server/db/inventoryRepository.ts");
const { createSqliteHousekeepingStore } = await import("../server/db/housekeepingRepository.ts");
const { createSqliteRatesStore } = await import("../server/db/ratesRepository.ts");
const {
  assertUserPropertyAccess,
  getScopedPersistentPropertyContext,
  getAllowedPropertyIdsForUser,
  recordPersistentAuditLog,
} = await import("../server/db/tenantRepository.ts");
const {
  buildAuthContext,
  buildAuthUsersFromEnv,
  permissionsForRole,
  SecurityError,
} = await import("../server/security.ts");

const db = openRoomixDatabase();
const dateOffset = (days: number) => {
  const date = new Date();
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};
const dateTimeOffset = (hours: number) => {
  const date = new Date();
  date.setUTCHours(date.getUTCHours() + hours, 0, 0, 0);
  return date.toISOString();
};

try {
  assert.equal(
    getDatabaseProvider({ DATABASE_URL: "file:./data/roomix.sqlite" } as NodeJS.ProcessEnv),
    "sqlite",
    "file: DATABASE_URL should infer SQLite.",
  );
  assert.equal(
    getDatabaseProvider({
      DATABASE_URL: "postgresql://roomix_app:secret@example.invalid:5432/roomix",
    } as NodeJS.ProcessEnv),
    "postgres",
    "postgresql:// DATABASE_URL should infer PostgreSQL.",
  );
  assert.throws(
    () =>
      getDatabaseProvider({
        ROOMIX_DATABASE_PROVIDER: "postgres",
        DATABASE_URL: "file:./data/roomix.sqlite",
      } as NodeJS.ProcessEnv),
    /postgresql/,
    "PostgreSQL provider must not silently accept a SQLite URL.",
  );

  assert.throws(
    () =>
      assertDatabaseRuntimeSafety("file:./data/roomix.sqlite", {
        NODE_ENV: "production",
        DATABASE_URL: "file:./data/roomix.sqlite",
      } as NodeJS.ProcessEnv),
    /ROOMIX_DATABASE_MODE/,
    "Production SQLite must require an explicit database mode.",
  );
  assert.doesNotThrow(() =>
    assertDatabaseRuntimeSafety("file:./data/roomix.sqlite", {
      NODE_ENV: "production",
      DATABASE_URL: "file:./data/roomix.sqlite",
      ROOMIX_DATABASE_MODE: "sqlite_staging",
    } as NodeJS.ProcessEnv),
  );
  assert.doesNotThrow(() =>
    assertDatabaseRuntimeSafety("postgresql://roomix_app:secret@example.invalid:5432/roomix", {
      NODE_ENV: "production",
      DATABASE_URL: "postgresql://roomix_app:secret@example.invalid:5432/roomix",
      ROOMIX_DATABASE_PROVIDER: "postgres",
    } as NodeJS.ProcessEnv),
  );
  assert.throws(
    () => openProviderDatabase("postgresql://roomix_app:secret@example.invalid:5432/roomix"),
    /openRoomixDatabase opens SQLite only/,
    "PostgreSQL provider should not be opened through the SQLite helper.",
  );

  runMigrations(db);
  seedQaFoundation(db);
  seedQaFoundation(db);

  const foreignKeys = db.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number };
  assert.equal(foreignKeys.foreign_keys, 1, "SQLite foreign keys must be enabled.");

  assert.throws(
    () =>
      db
        .prepare(
          `INSERT INTO properties (id, tenant_id, organization_id, workspace_id, name, code)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run("prop-orphan", "tenant-missing", "org-missing", "ws-orphan", "Orphan Property", "ORPHAN"),
    /FOREIGN KEY/,
    "Foreign keys must block orphan scoped records.",
  );

  assert.equal(
    (db.prepare("SELECT COUNT(*) AS count FROM tenants WHERE id = ?").get("tenant-roomix-qa") as { count: number })
      .count,
    1,
    "Seed must be idempotent for tenants.",
  );
  assert.equal(
    (db.prepare("SELECT COUNT(*) AS count FROM properties WHERE tenant_id = ?").get("tenant-roomix-qa") as { count: number })
      .count,
    3,
    "Seed must be idempotent for properties.",
  );
  assert.equal(
    (db.prepare("SELECT COUNT(*) AS count FROM user_property_access WHERE user_id = ?").get("user-roomix-alpha-admin") as { count: number })
      .count,
    1,
    "Seed must not duplicate membership rows.",
  );

  const superadminContext = {
    ...buildAuthContext(buildAuthUsersFromEnv()[0]),
    actorUserId: "user-roomix-superadmin",
    tenantId: "tenant-roomix-qa",
    securityRole: "SUPER_ADMIN_ROOMIX" as const,
    allowedPropertyIds: ["prop-qa-alpha", "prop-qa-beta"],
    canAccessAllProperties: true,
  };

  const alphaAdminContext = {
    ...buildAuthContext(buildAuthUsersFromEnv().find((user) => user.role === "OWNER") || buildAuthUsersFromEnv()[0]),
    actorUserId: "user-roomix-alpha-admin",
    tenantId: "tenant-roomix-qa",
    securityRole: "PROPERTY_ADMIN" as const,
    allowedPropertyIds: ["prop-qa-alpha"],
    canAccessAllProperties: false,
  };

  const frontDeskContext = {
    ...alphaAdminContext,
    actorUserId: "user-roomix-alpha-frontdesk",
    securityRole: "FRONT_DESK" as const,
    permissions: permissionsForRole("FRONT_DESK"),
  };

  assert.deepEqual(getAllowedPropertyIdsForUser(db, "user-roomix-alpha-admin"), ["prop-qa-alpha"]);
  assert.equal(assertUserPropertyAccess(db, alphaAdminContext, "prop-qa-alpha").id, "prop-qa-alpha");
  assert.deepEqual(getScopedPersistentPropertyContext(db, alphaAdminContext, "prop-qa-alpha"), {
    tenantId: "tenant-roomix-qa",
    organizationId: "org-roomix-qa",
    workspaceId: "ws-prop-qa-alpha",
    propertyId: "prop-qa-alpha",
  });

  assert.throws(
    () => assertUserPropertyAccess(db, alphaAdminContext, "prop-qa-beta"),
    (error) => error instanceof SecurityError && error.code === "PROPERTY_FORBIDDEN",
    "Property A user must not access Property B.",
  );

  assert.throws(
    () => assertUserPropertyAccess(db, alphaAdminContext, "prop-from-payload"),
    (error) => error instanceof SecurityError && error.code === "PROPERTY_NOT_FOUND",
    "Manipulated propertyId must not grant access.",
  );

  assert(!frontDeskContext.permissions.includes("finance:read"), "Front desk must not receive finance permission.");
  assert.equal(assertUserPropertyAccess(db, superadminContext, "prop-qa-beta").id, "prop-qa-beta");

  const authStore = createSqliteAuthStore(db);
  const ownerUser = await authStore.findActiveUserByEmail("owner@roomix.test");
  assert(ownerUser, "Persistent owner user should be available from the database.");
  const { verifyPasswordHash, hasPermission } = await import("../server/security.ts");
  assert(
    await verifyPasswordHash("db-security-smoke-password", ownerUser!.password_hash),
    "Persistent login should validate the seeded scrypt password hash.",
  );
  assert(
    !(await verifyPasswordHash("wrong-password", ownerUser!.password_hash)),
    "Wrong password must not validate.",
  );

  db.prepare("UPDATE users SET status = 'inactive' WHERE email = ?").run("reception@roomix.test");
  assert.equal(
    await authStore.findActiveUserByEmail("reception@roomix.test"),
    null,
    "Inactive users must not be returned for login.",
  );
  db.prepare("UPDATE users SET status = 'active' WHERE email = ?").run("reception@roomix.test");

  const ownerAuthUser = await authStore.buildAuthUser(ownerUser!.id);
  assert(ownerAuthUser, "Persistent /me user should resolve from database.");
  assert.deepEqual(ownerAuthUser!.propertyIds, ["prop-qa-alpha"], "/me must return only allowed properties.");
  assert(!ownerAuthUser!.propertyIds.includes("prop-qa-beta"), "Property B must not leak into owner /me.");

  const ownerPersistentContext = buildAuthContext(ownerAuthUser!);
  assert.equal((await authStore.assertUserPropertyAccess(ownerPersistentContext, "prop-qa-alpha")).id, "prop-qa-alpha");
  await assert.rejects(
    () => authStore.assertUserPropertyAccess(ownerPersistentContext, "prop-qa-beta"),
    (error) => error instanceof SecurityError && error.code === "PROPERTY_FORBIDDEN",
    "Persistent property access must block manipulated propertyId.",
  );

  const housekeepingUser = await authStore.findActiveUserByEmail("housekeeping@roomix.test");
  assert(housekeepingUser, "Persistent housekeeping user should be available.");
  const housekeepingAuthUser = await authStore.buildAuthUser(housekeepingUser!.id);
  assert(housekeepingAuthUser);
  assert(
    !hasPermission(buildAuthContext(housekeepingAuthUser!), "finance:read"),
    "Housekeeping must not receive finance permission from persistent auth context.",
  );

  const session = await authStore.createSession(ownerAuthUser!);
  assert.equal((await authStore.resolveSessionToken(session.token)).status, "ok", "Persistent session should resolve.");
  await authStore.revokeSessionToken(session.token);
  assert.equal(
    (await authStore.resolveSessionToken(session.token)).status,
    "revoked",
    "Revoked persistent session must not work.",
  );

  const expiredSession = await authStore.createSession(ownerAuthUser!);
  db.prepare("UPDATE auth_sessions SET expires_at = ? WHERE session_hash = ?").run(
    new Date(Date.now() - 60_000).toISOString(),
    hashSessionToken(expiredSession.token),
  );
  assert.equal(
    (await authStore.resolveSessionToken(expiredSession.token)).status,
    "expired",
    "Expired persistent session must not work.",
  );

  const inventoryStore = createSqliteInventoryStore(db);
  const guestReservationStore = createSqliteGuestReservationStore(db);
  const housekeepingStore = createSqliteHousekeepingStore(db);
  const ratesStore = createSqliteRatesStore(db);
  const ownerProperties = await inventoryStore.listProperties(ownerPersistentContext);
  assert.deepEqual(
    ownerProperties.map((property) => property.id),
    ["prop-qa-alpha"],
    "Owner must list only allowed properties.",
  );
  await assert.rejects(
    () => inventoryStore.getProperty(ownerPersistentContext, "prop-qa-beta"),
    (error) => error instanceof SecurityError && error.code === "PROPERTY_FORBIDDEN",
    "Owner must not read Property B inventory.",
  );

  const alphaRoomTypes = await inventoryStore.listRoomTypes(ownerPersistentContext, "prop-qa-alpha");
  assert(alphaRoomTypes.length >= 2, "Seed should create Alpha room types.");
  assert(
    alphaRoomTypes.every((roomType) => roomType.propertyId === "prop-qa-alpha"),
    "Room types must be scoped to the requested property.",
  );
  await assert.rejects(
    () => inventoryStore.listRoomTypes(ownerPersistentContext, "prop-qa-beta"),
    (error) => error instanceof SecurityError && error.code === "PROPERTY_FORBIDDEN",
    "Property A user must not list Property B room types.",
  );

  const alphaRooms = await inventoryStore.listRooms(ownerPersistentContext, "prop-qa-alpha");
  assert(alphaRooms.length >= 3, "Seed should create Alpha rooms.");
  assert(
    alphaRooms.every((room) => room.propertyId === "prop-qa-alpha"),
    "Rooms must be scoped to the requested property.",
  );
  await assert.rejects(
    () => inventoryStore.listRooms(ownerPersistentContext, "prop-qa-beta"),
    (error) => error instanceof SecurityError && error.code === "PROPERTY_FORBIDDEN",
    "Property A user must not list Property B rooms.",
  );

  const adminAuthUser = await authStore.buildAuthUser("user-roomix-alpha-admin");
  assert(adminAuthUser, "Property admin should resolve from persistent auth.");
  const adminContext = buildAuthContext(adminAuthUser!);
  const viewerAuthUser = await authStore.buildAuthUser("user-roomix-alpha-viewer");
  assert(viewerAuthUser, "Property viewer should resolve from persistent auth.");
  const viewerContext = buildAuthContext(viewerAuthUser!);
  const testSuffix = crypto.randomUUID().slice(0, 8);
  const createdRoomType = await inventoryStore.createRoomType(adminContext, "prop-qa-alpha", {
    name: `QA Smoke ${testSuffix}`,
    capacityAdults: 2,
    capacityChildren: 1,
    maxOccupancy: 3,
    baseOccupancy: 2,
  });
  assert.equal(createdRoomType.propertyId, "prop-qa-alpha");

  await assert.rejects(
    () =>
      inventoryStore.createRoom(adminContext, "prop-qa-alpha", {
        roomTypeId: "rt-qa-beta-suite",
        number: `X-${testSuffix}`,
      }),
    (error) => error instanceof SecurityError && error.code === "ROOM_TYPE_NOT_FOUND",
    "Room creation must reject a room type from another property.",
  );

  const createdRoom = await inventoryStore.createRoom(adminContext, "prop-qa-alpha", {
    roomTypeId: createdRoomType.id,
    number: `QA-${testSuffix}`,
    name: "QA Smoke Room",
  });
  assert.equal(createdRoom.propertyId, "prop-qa-alpha");
  assert.equal(createdRoom.roomTypeId, createdRoomType.id);

  const updatedRoom = await inventoryStore.updateRoom(adminContext, "prop-qa-alpha", createdRoom.id, {
    status: "maintenance",
  });
  assert.equal(updatedRoom.status, "maintenance");

  await inventoryStore.deleteRoom(adminContext, "prop-qa-alpha", createdRoom.id);
  assert(
    !(await inventoryStore.listRooms(adminContext, "prop-qa-alpha")).some((room) => room.id === createdRoom.id),
    "Soft-deleted rooms must not be listed.",
  );

  const linkedRoom = await inventoryStore.createRoom(adminContext, "prop-qa-alpha", {
    roomTypeId: createdRoomType.id,
    number: `QAL-${testSuffix}`,
  });
  await inventoryStore.deleteRoomType(adminContext, "prop-qa-alpha", createdRoomType.id);
  assert(
    !(await inventoryStore.listRoomTypes(adminContext, "prop-qa-alpha")).some((roomType) => roomType.id === createdRoomType.id),
    "Soft-deleted room types must not be listed.",
  );
  assert(
    !(await inventoryStore.listRooms(adminContext, "prop-qa-alpha")).some((room) => room.id === linkedRoom.id),
    "Rooms linked to a deleted room type must be soft-deleted too.",
  );

  assert(permissionsForRole("VIEWER").includes("inventory:read"), "Viewer should read inventory.");
  assert(!permissionsForRole("VIEWER").includes("inventory:write"), "Viewer must not write inventory.");
  assert(!permissionsForRole("MANAGER").includes("inventory:delete"), "Manager must not delete inventory.");
  assert(permissionsForRole("PROPERTY_ADMIN").includes("inventory:delete"), "Property admin should delete inventory.");
  assert(permissionsForRole("VIEWER").includes("guests:read"), "Viewer should read guests.");
  assert(!permissionsForRole("VIEWER").includes("guests:write"), "Viewer must not write guests.");
  assert(!permissionsForRole("VIEWER").includes("reservations:write"), "Viewer must not write reservations.");
  assert(permissionsForRole("FRONT_DESK").includes("guests:write"), "Front desk should write guests.");
  assert(permissionsForRole("FRONT_DESK").includes("reservations:write"), "Front desk should write reservations.");
  assert(!permissionsForRole("MANAGER").includes("reservations:delete"), "Manager must not delete reservations.");
  assert(permissionsForRole("PROPERTY_ADMIN").includes("reservations:delete"), "Property admin should delete reservations.");
  assert(permissionsForRole("VIEWER").includes("housekeeping:read"), "Viewer should read housekeeping.");
  assert(!permissionsForRole("VIEWER").includes("housekeeping:write"), "Viewer must not write housekeeping.");
  assert(permissionsForRole("HOUSEKEEPING").includes("housekeeping:write"), "Housekeeping should update housekeeping tasks.");
  assert(permissionsForRole("MANAGER").includes("housekeeping:write"), "Manager should update housekeeping tasks.");
  assert(permissionsForRole("VIEWER").includes("rates:read"), "Viewer should read rates.");
  assert(!permissionsForRole("VIEWER").includes("rates:apply"), "Viewer must not apply rates.");
  assert(permissionsForRole("FRONT_DESK").includes("rates:read"), "Front desk should read rates.");
  assert(!permissionsForRole("FRONT_DESK").includes("rates:apply"), "Front desk must not apply rates.");
  assert(permissionsForRole("MANAGER").includes("rates:apply"), "Manager should apply rates.");
  assert(!permissionsForRole("MANAGER").includes("rates:delete"), "Manager must not delete rates.");
  assert(permissionsForRole("PROPERTY_ADMIN").includes("rates:delete"), "Property admin should delete rates.");
  assert(permissionsForRole("PROPERTY_ADMIN").includes("rates:history"), "Property admin should read rate history.");

  const alphaRateTemplates = await ratesStore.listRateTemplates(ownerPersistentContext, "prop-qa-alpha");
  assert(alphaRateTemplates.length >= 5, "Seed should create Alpha rate templates.");
  assert(
    alphaRateTemplates.some((template) => template.name === "Tarifa Padrao" && template.baseAmount === 219),
    "Alpha seed should include the approved standard rate.",
  );
  assert(
    !alphaRateTemplates.some((template) => template.id === "rate-template-beta-standard"),
    "Beta templates must not leak into Alpha list.",
  );
  await assert.rejects(
    () => ratesStore.listRateTemplates(ownerPersistentContext, "prop-qa-beta"),
    (error) => error instanceof SecurityError && error.code === "PROPERTY_FORBIDDEN",
    "Property A user must not list Property B rates.",
  );
  const betaRateTemplates = await ratesStore.listRateTemplates(superadminContext, "prop-qa-beta");
  assert(
    betaRateTemplates.some((template) => template.name === "Tarifa Padrao Beta" && template.baseAmount === 179),
    "Beta seed should create a visually distinct standard rate.",
  );
  assert.notEqual(
    alphaRateTemplates.find((template) => template.name === "Tarifa Padrao")?.baseAmount,
    betaRateTemplates.find((template) => template.name === "Tarifa Padrao Beta")?.baseAmount,
    "Alpha and Beta rate seeds must be different for visual isolation checks.",
  );
  await assert.rejects(
    () => ratesStore.listSeasons(ownerPersistentContext, "prop-qa-beta"),
    (error) => error instanceof SecurityError && error.code === "PROPERTY_FORBIDDEN",
    "Property A user must not list Property B seasons.",
  );
  await assert.rejects(
    () => ratesStore.listRateRestrictions(ownerPersistentContext, "prop-qa-beta"),
    (error) => error instanceof SecurityError && error.code === "PROPERTY_FORBIDDEN",
    "Property A user must not list Property B rate restrictions.",
  );
  await assert.rejects(
    () => ratesStore.listRateExceptions(ownerPersistentContext, "prop-qa-beta"),
    (error) => error instanceof SecurityError && error.code === "PROPERTY_FORBIDDEN",
    "Property A user must not list Property B rate exceptions.",
  );
  await assert.rejects(
    () => ratesStore.listRateChangeHistory(ownerPersistentContext, "prop-qa-beta"),
    (error) => error instanceof SecurityError && error.code === "PROPERTY_FORBIDDEN",
    "Property A user must not list Property B rate history.",
  );
  await assert.rejects(
    () =>
      ratesStore.getRateCalendar(ownerPersistentContext, "prop-qa-beta", {
        startDate: "2026-08-10",
        endDate: "2026-08-20",
      }),
    (error) => error instanceof SecurityError && error.code === "PROPERTY_FORBIDDEN",
    "Property A user must not read Property B rate calendar.",
  );
  await assert.rejects(
    () =>
      ratesStore.generateRatePreview(ownerPersistentContext, "prop-qa-beta", {
        actionType: "apply_rate",
        propertyId: "prop-qa-alpha",
        rateTemplateId: "rate-template-alpha-standard",
        sourceType: "template",
        startDate: "2026-08-10",
        endDate: "2026-08-11",
        scopeType: "property",
        roomTypeIds: [],
        roomIds: [],
        weekdays: [1, 2],
        weekdayPrices: [
          { weekday: 1, amount: 179, enabled: true },
          { weekday: 2, amount: 179, enabled: true },
        ],
        defaultPrice: 179,
        preserveExceptions: true,
        replaceExisting: false,
        applyOnlyEmptyDates: false,
        includeMinNights: false,
        includeRestrictions: false,
      }),
    (error) => error instanceof SecurityError && error.code === "PROPERTY_FORBIDDEN",
    "Preview with manipulated property route must fail before fallback or payload trust.",
  );

  await assert.rejects(
    () =>
      ratesStore.createRateTemplate(adminContext, "prop-qa-alpha", {
        propertyId: "prop-qa-beta",
        name: "Invalid negative",
        description: "Should fail",
        baseAmount: -1,
        currency: "BRL",
        status: "active",
      }),
    (error) => error instanceof SecurityError && error.code === "RATE_TEMPLATE_AMOUNT_INVALID",
    "Invalid template amount must fail.",
  );

  const rateSuffix = crypto.randomUUID().slice(0, 8);
  const createdRateTemplate = await ratesStore.createRateTemplate(adminContext, "prop-qa-alpha", {
    propertyId: "prop-qa-beta",
    name: `QA Rate ${rateSuffix}`,
    description: "Payload propertyId must be ignored.",
    baseAmount: 245,
    currency: "BRL",
    status: "draft",
  });
  assert.equal(createdRateTemplate.propertyId, "prop-qa-alpha", "Rate template property must come from route/context.");
  const updatedRateTemplate = await ratesStore.updateRateTemplate(
    adminContext,
    "prop-qa-alpha",
    createdRateTemplate.id,
    { status: "active", baseAmount: 255 },
  );
  assert.equal(updatedRateTemplate.baseAmount, 255);
  await ratesStore.deleteRateTemplate(adminContext, "prop-qa-alpha", createdRateTemplate.id);
  assert(
    !(await ratesStore.listRateTemplates(adminContext, "prop-qa-alpha")).some((template) => template.id === createdRateTemplate.id),
    "Soft-deleted rate templates must not be listed.",
  );

  await assert.rejects(
    () =>
      ratesStore.createSeason(adminContext, "prop-qa-alpha", {
        propertyId: "prop-qa-alpha",
        name: "Cross template",
        startDate: "2026-10-01",
        endDate: "2026-10-03",
        rateTemplateId: "rate-template-beta-standard",
        color: "#111111",
        status: "active",
        scopeType: "property",
        roomTypeIds: [],
        roomIds: [],
      }),
    (error) => error instanceof SecurityError && error.code === "RATE_TEMPLATE_NOT_FOUND",
    "Season creation must reject template from another property.",
  );

  await assert.rejects(
    () =>
      ratesStore.createRateRestriction(adminContext, "prop-qa-alpha", {
        propertyId: "prop-qa-alpha",
        startDate: "2026-10-01",
        endDate: "2026-10-03",
        minNights: 2,
        closedToArrival: false,
        closedToDeparture: false,
        stopSell: false,
        scopeType: "room_type",
        roomTypeIds: ["rt-qa-beta-suite"],
        roomIds: [],
      }),
    (error) => error instanceof SecurityError && error.code === "ROOM_TYPE_FORBIDDEN",
    "Restriction creation must reject room type from another property.",
  );

  const exceptionCell = (
    await ratesStore.getRateCalendar(adminContext, "prop-qa-alpha", {
      startDate: "2026-07-15",
      endDate: "2026-07-15",
      scopeType: "room_type",
      roomTypeIds: ["rt-qa-alpha-standard"],
    })
  )[0];
  assert.equal(exceptionCell.finalAmount, 279, "Manual exception must override season/template.");
  assert.equal(exceptionCell.sourceType, "exception");

  const applyPayload = {
    propertyId: "prop-qa-alpha",
    rateTemplateId: "rate-template-alpha-holiday",
    sourceType: "template" as const,
    startDate: "2027-02-01",
    endDate: "2027-02-03",
    scopeType: "room_type" as const,
    roomTypeIds: ["rt-qa-alpha-standard"],
    roomIds: [],
    weekdays: [0, 1, 2, 3, 4, 5, 6] as (0 | 1 | 2 | 3 | 4 | 5 | 6)[],
    weekdayPrices: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
      weekday: weekday as 0 | 1 | 2 | 3 | 4 | 5 | 6,
      amount: weekday >= 5 ? 420 : 390,
      enabled: true,
    })),
    defaultPrice: 390,
    preserveExceptions: true,
    replaceExisting: false,
    applyOnlyEmptyDates: false,
    includeMinNights: true,
    includeRestrictions: false,
  };
  await assert.rejects(
    () =>
      ratesStore.generateRatePreview(adminContext, "prop-qa-alpha", {
        actionType: "apply_rate",
        ...applyPayload,
        roomTypeIds: ["rt-qa-beta-suite"],
      }),
    (error) => error instanceof SecurityError && error.code === "ROOM_TYPE_FORBIDDEN",
    "Preview/apply must reject a room type from another property.",
  );
  const preview = await ratesStore.generateRatePreview(adminContext, "prop-qa-alpha", {
    actionType: "apply_rate",
    ...applyPayload,
  });
  assert.equal(preview.affectedDatesCount, 3, "Preview should calculate affected dates.");
  assert(preview.newValues.some((value) => value.amount === 390), "Preview should include weekday prices.");
  assert(preview.conflicts.some((conflict) => conflict.message.includes("Data sem tarifa")), "Preview should identify missing rates.");

  await assert.rejects(
    () => ratesStore.applyRate(adminContext, "prop-qa-alpha", applyPayload),
    (error) => error instanceof SecurityError && error.code === "RATE_PREVIEW_REQUIRED",
    "Bulk apply must require a generated preview.",
  );
  const application = await ratesStore.applyRate(adminContext, "prop-qa-alpha", {
    ...applyPayload,
    previewId: preview.id,
  });
  assert.equal(application.sourceType, "template");
  assert.equal(application.weekdayPrices.length, 7, "Apply should persist weekday prices.");
  assert(
    (await ratesStore.listRateTemplates(adminContext, "prop-qa-alpha")).find(
      (template) => template.id === "rate-template-alpha-holiday",
    )?.lastUsedAt,
    "Applying a template must update last_used_at.",
  );

  const emptyOnlyPreview = await ratesStore.generateRatePreview(adminContext, "prop-qa-alpha", {
    actionType: "apply_rate",
    ...applyPayload,
    defaultPrice: 999,
    weekdayPrices: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
      weekday: weekday as 0 | 1 | 2 | 3 | 4 | 5 | 6,
      amount: 999,
      enabled: true,
    })),
    applyOnlyEmptyDates: true,
  });
  await ratesStore.applyRate(adminContext, "prop-qa-alpha", {
    ...applyPayload,
    defaultPrice: 999,
    weekdayPrices: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
      weekday: weekday as 0 | 1 | 2 | 3 | 4 | 5 | 6,
      amount: 999,
      enabled: true,
    })),
    applyOnlyEmptyDates: true,
    previewId: emptyOnlyPreview.id,
  });
  const preservedCell = (
    await ratesStore.getRateCalendar(adminContext, "prop-qa-alpha", {
      startDate: "2027-02-02",
      endDate: "2027-02-02",
      scopeType: "room_type",
      roomTypeIds: ["rt-qa-alpha-standard"],
    })
  )[0];
  assert.notEqual(preservedCell.finalAmount, 999, "applyOnlyEmptyDates must not override an existing rate.");

  const copyPreview = await ratesStore.generateRatePreview(adminContext, "prop-qa-alpha", {
    actionType: "copy_period",
    propertyId: "prop-qa-alpha",
    sourceStartDate: "2026-06-01",
    sourceEndDate: "2026-06-07",
    targetStartDate: "2027-03-01",
    targetEndDate: "2027-03-07",
    scopeType: "room_type",
    roomTypeIds: ["rt-qa-alpha-standard"],
    roomIds: [],
    copyRate: true,
    copyMinNights: true,
    copyRestrictions: true,
    copyPackageRules: true,
    preserveExceptions: true,
    replaceExisting: false,
    applyOnlyEmptyDates: false,
  });
  const copiedApplication = await ratesStore.copyRatePeriod(adminContext, "prop-qa-alpha", {
    propertyId: "prop-qa-alpha",
    sourceStartDate: "2026-06-01",
    sourceEndDate: "2026-06-07",
    targetStartDate: "2027-03-01",
    targetEndDate: "2027-03-07",
    scopeType: "room_type",
    roomTypeIds: ["rt-qa-alpha-standard"],
    roomIds: [],
    copyRate: true,
    copyMinNights: true,
    copyRestrictions: true,
    copyPackageRules: true,
    preserveExceptions: true,
    replaceExisting: false,
    applyOnlyEmptyDates: false,
    previewId: copyPreview.id,
  });
  assert.equal(copiedApplication?.sourceType, "copied_period", "Copy period should create a copied application.");
  assert(
    (await ratesStore.listRateChangeHistory(adminContext, "prop-qa-alpha")).some(
      (history) => history.actionType === "apply_rate" || history.actionType === "copy_period",
    ),
    "Apply/copy should write rate_change_history.",
  );

  const alphaGuests = await guestReservationStore.listGuests(ownerPersistentContext, "prop-qa-alpha");
  assert(alphaGuests.length >= 2, "Seed should create Alpha guests.");
  assert(alphaGuests.every((guest) => guest.propertyId === "prop-qa-alpha"), "Guests must be scoped to Alpha.");
  assert(!alphaGuests.some((guest) => guest.id === "guest-qa-beta-carla"), "Beta guest must not leak into Alpha list.");
  await assert.rejects(
    () => guestReservationStore.listGuests(ownerPersistentContext, "prop-qa-beta"),
    (error) => error instanceof SecurityError && error.code === "PROPERTY_FORBIDDEN",
    "Property A user must not list Property B guests.",
  );

  const alphaReservations = await guestReservationStore.listReservations(ownerPersistentContext, "prop-qa-alpha");
  assert(alphaReservations.length >= 2, "Seed should create Alpha reservations.");
  assert(
    alphaReservations.every((reservation) => reservation.propertyId === "prop-qa-alpha"),
    "Reservations must be scoped to Alpha.",
  );
  assert(
    !alphaReservations.some((reservation) => reservation.id === "res-qa-beta-301-confirmed"),
    "Beta reservation must not leak into Alpha list.",
  );
  await assert.rejects(
    () => guestReservationStore.listReservations(ownerPersistentContext, "prop-qa-beta"),
    (error) => error instanceof SecurityError && error.code === "PROPERTY_FORBIDDEN",
    "Property A user must not list Property B reservations.",
  );

  const guestSuffix = crypto.randomUUID().slice(0, 8);
  const createdGuest = await guestReservationStore.createGuest(adminContext, "prop-qa-alpha", {
    fullName: `QA Guest ${guestSuffix}`,
    email: `qa-${guestSuffix}@roomix.test`,
    documentType: "cpf",
    documentNumber: "11122233344",
  });
  assert.equal(createdGuest.propertyId, "prop-qa-alpha");
  assert.equal(createdGuest.documentNumberMasked, "***3344");
  assert(!JSON.stringify(createdGuest).includes("11122233344"), "Guest API record must not expose full document number.");

  await assert.rejects(
    () =>
      guestReservationStore.createGuest(adminContext, "prop-qa-beta", {
        fullName: `Forbidden Guest ${guestSuffix}`,
      }),
    (error) => error instanceof SecurityError && error.code === "PROPERTY_FORBIDDEN",
    "Property A admin must not create a guest in Property B.",
  );

  await assert.rejects(
    () =>
      guestReservationStore.createReservation(adminContext, "prop-qa-alpha", {
        guestId: "guest-qa-beta-carla",
        roomId: "room-qa-alpha-102",
        roomTypeId: "rt-qa-alpha-standard",
        checkInDate: dateOffset(12),
        checkOutDate: dateOffset(14),
      }),
    (error) => error instanceof SecurityError && error.code === "GUEST_NOT_FOUND",
    "Reservation creation must reject a guest from another property.",
  );

  await assert.rejects(
    () =>
      guestReservationStore.createReservation(adminContext, "prop-qa-alpha", {
        guestId: createdGuest.id,
        roomId: "room-qa-beta-301",
        roomTypeId: "rt-qa-alpha-standard",
        checkInDate: dateOffset(12),
        checkOutDate: dateOffset(14),
      }),
    (error) => error instanceof SecurityError && error.code === "ROOM_NOT_FOUND",
    "Reservation creation must reject a room from another property.",
  );

  await assert.rejects(
    () =>
      guestReservationStore.createReservation(adminContext, "prop-qa-alpha", {
        guestId: createdGuest.id,
        roomId: "room-qa-alpha-102",
        roomTypeId: "rt-qa-beta-suite",
        checkInDate: dateOffset(12),
        checkOutDate: dateOffset(14),
      }),
    (error) => error instanceof SecurityError && error.code === "ROOM_TYPE_NOT_FOUND",
    "Reservation creation must reject a room type from another property.",
  );

  await assert.rejects(
    () =>
      guestReservationStore.createReservation(adminContext, "prop-qa-alpha", {
        guestId: createdGuest.id,
        roomId: "room-qa-alpha-102",
        roomTypeId: "rt-qa-alpha-standard",
        checkInDate: dateOffset(14),
        checkOutDate: dateOffset(14),
      }),
    (error) => error instanceof SecurityError && error.code === "RESERVATION_DATES_INVALID",
    "Reservation checkout must be greater than checkin.",
  );

  await inventoryStore.updateRoom(adminContext, "prop-qa-alpha", "room-qa-alpha-102", { status: "maintenance" });
  await assert.rejects(
    () =>
      guestReservationStore.createReservation(adminContext, "prop-qa-alpha", {
        guestId: createdGuest.id,
        roomId: "room-qa-alpha-102",
        roomTypeId: "rt-qa-alpha-standard",
        checkInDate: dateOffset(12),
        checkOutDate: dateOffset(14),
      }),
    (error) => error instanceof SecurityError && error.code === "ROOM_UNAVAILABLE",
    "Reservation creation must reject inactive, blocked or maintenance rooms.",
  );
  await inventoryStore.updateRoom(adminContext, "prop-qa-alpha", "room-qa-alpha-102", { status: "active" });

  await assert.rejects(
    () =>
      guestReservationStore.createReservation(adminContext, "prop-qa-alpha", {
        guestId: createdGuest.id,
        roomId: "room-qa-alpha-101",
        roomTypeId: "rt-qa-alpha-standard",
        checkInDate: dateOffset(4),
        checkOutDate: dateOffset(6),
      }),
    (error) => error instanceof SecurityError && error.code === "RESERVATION_DATE_CONFLICT",
    "Reservation creation must block overlapping active reservations in the same room.",
  );

  const createdReservation = await guestReservationStore.createReservation(adminContext, "prop-qa-alpha", {
    guestId: createdGuest.id,
    roomId: "room-qa-alpha-102",
    roomTypeId: "rt-qa-alpha-standard",
    reservationCode: `QA-SMOKE-${guestSuffix}`,
    checkInDate: dateOffset(15),
    checkOutDate: dateOffset(17),
    status: "confirmed",
    adults: 1,
    children: 0,
  });
  assert.equal(createdReservation.propertyId, "prop-qa-alpha");

  const checkedInReservation = await guestReservationStore.updateReservation(
    adminContext,
    "prop-qa-alpha",
    createdReservation.id,
    { status: "checked_in", operationalAction: "check_in" },
  );
  assert.equal(checkedInReservation.status, "checked_in", "Check-in action should mark reservation as checked_in.");
  await assert.rejects(
    () =>
      guestReservationStore.updateReservation(adminContext, "prop-qa-alpha", createdReservation.id, {
        status: "checked_in",
        operationalAction: "check_in",
      }),
    (error) => error instanceof SecurityError && error.code === "RESERVATION_CHECKIN_DUPLICATE",
    "Duplicate check-in must be blocked server-side.",
  );

  const checkoutTask = await housekeepingStore.createTask(adminContext, "prop-qa-alpha", {
    roomId: createdReservation.roomId,
    reservationId: createdReservation.id,
    type: "housekeeping_cleaning",
    status: "pending",
    priority: "normal",
    title: "Limpeza apos check-out smoke",
    guestName: createdGuest.fullName,
    createdFrom: "checkout",
    tenantId: "tenant-forged",
    organizationId: "org-forged",
    metadata: {
      tenantId: "tenant-forged",
      organizationId: "org-forged",
      propertyId: "prop-qa-beta",
      harmless: "ok",
    },
  } as any);
  assert.equal(checkoutTask.reused, false, "First checkout task should be created.");
  assert.equal(checkoutTask.task.propertyId, "prop-qa-alpha", "Task property must come from route/context.");
  assert.equal(checkoutTask.task.tenantId, "tenant-roomix-qa", "Task tenant must come from auth context.");
  assert.equal(checkoutTask.task.metadata.harmless, "ok", "Safe metadata should persist.");
  assert(!("tenantId" in checkoutTask.task.metadata), "Forged tenant metadata must be stripped.");
  assert(!("organizationId" in checkoutTask.task.metadata), "Forged organization metadata must be stripped.");
  assert(!("propertyId" in checkoutTask.task.metadata), "Forged property metadata must be stripped.");

  const duplicateCheckoutTask = await housekeepingStore.createTask(adminContext, "prop-qa-alpha", {
    roomId: createdReservation.roomId,
    reservationId: createdReservation.id,
    type: "housekeeping_cleaning",
    createdFrom: "checkout",
  });
  assert.equal(duplicateCheckoutTask.reused, true, "Duplicate checkout task should be reused.");
  assert.equal(duplicateCheckoutTask.task.id, checkoutTask.task.id, "Duplicate checkout task must not create a new task.");
  assert.equal(
    (await housekeepingStore.listTasks(adminContext, "prop-qa-alpha")).filter(
      (task) =>
        task.roomId === createdReservation.roomId &&
        task.reservationId === createdReservation.id &&
        task.status !== "completed",
    ).length,
    1,
    "There must be only one open cleaning task for the same checkout.",
  );
  await assert.rejects(
    () => housekeepingStore.listTasks(ownerPersistentContext, "prop-qa-beta"),
    (error) => error instanceof SecurityError && error.code === "PROPERTY_FORBIDDEN",
    "Property A user must not list Property B housekeeping tasks.",
  );
  await assert.rejects(
    () =>
      housekeepingStore.createTask(adminContext, "prop-qa-alpha", {
        roomId: "room-qa-beta-301",
        reservationId: createdReservation.id,
      }),
    (error) => error instanceof SecurityError && error.code === "ROOM_NOT_FOUND",
    "Housekeeping task creation must reject a room from another property.",
  );
  const completedCheckoutTask = await housekeepingStore.completeTask(
    adminContext,
    "prop-qa-alpha",
    checkoutTask.task.id,
    adminContext.actorUserId,
  );
  assert.equal(completedCheckoutTask.status, "completed", "Completing task should persist completed status.");
  assert(completedCheckoutTask.completedAt, "Completing task should persist completed_at.");
  assert(
    (await housekeepingStore.listTasks(viewerContext, "prop-qa-alpha")).some((task) => task.id === checkoutTask.task.id),
    "Viewer should be able to read housekeeping tasks for its property.",
  );

  await guestReservationStore.updateReservation(adminContext, "prop-qa-alpha", createdReservation.id, {
    totalAmount: 500,
    paidAmount: 500,
    paymentAction: "confirm_payment",
  });
  await assert.rejects(
    () =>
      guestReservationStore.updateReservation(adminContext, "prop-qa-alpha", createdReservation.id, {
        totalAmount: 500,
        paidAmount: 500,
        paymentAction: "confirm_payment",
      }),
    (error) => error instanceof SecurityError && error.code === "RESERVATION_PAYMENT_DUPLICATE",
    "Duplicate full payment collection must be blocked server-side.",
  );

  const manualReservation = await guestReservationStore.createReservation(adminContext, "prop-qa-alpha", {
    guestId: createdGuest.id,
    roomId: "room-qa-alpha-102",
    roomTypeId: "rt-qa-alpha-standard",
    reservationCode: `QA-DIRECT-MANUAL-${guestSuffix}`,
    checkInDate: dateOffset(18),
    checkOutDate: dateOffset(20),
    status: "pending",
    source: "roomix_direct",
    adults: 1,
    children: 0,
    totalAmount: 700,
    paidAmount: 0,
    paymentStatus: "manual_pending",
    paymentDueAt: dateTimeOffset(24),
    manualPaymentMethod: "pix_manual",
    metadata: {
      tenantId: "tenant-forged",
      organizationId: "org-forged",
      propertyId: "prop-qa-beta",
      harmless: "manual-ok",
      cardNumber: "4111111111111111",
      cvv: "123",
    },
  } as any);
  assert.equal(manualReservation.source, "roomix_direct", "Manual reservation must keep Roomix Direct source.");
  assert.equal(manualReservation.paymentStatus, "manual_pending", "Roomix Direct manual reservation should await payment.");
  assert(manualReservation.paymentDueAt, "Manual reservation must persist payment_due_at.");
  assert.equal(manualReservation.metadata.harmless, "manual-ok", "Safe reservation metadata should persist.");
  assert(!("tenantId" in manualReservation.metadata), "Reservation metadata must strip forged tenant.");
  assert(!("organizationId" in manualReservation.metadata), "Reservation metadata must strip forged organization.");
  assert(!("propertyId" in manualReservation.metadata), "Reservation metadata must strip forged property.");
  assert(!("cardNumber" in manualReservation.metadata), "Reservation metadata must strip card-like data.");
  assert(!("cvv" in manualReservation.metadata), "Reservation metadata must strip CVV-like data.");
  assert(
    (await guestReservationStore.listPaymentPending(adminContext, "prop-qa-alpha")).some(
      (reservation) => reservation.id === manualReservation.id,
    ),
    "Pending manual payment list must include the Roomix Direct reservation.",
  );
  await assert.rejects(
    () => guestReservationStore.listPaymentPending(ownerPersistentContext, "prop-qa-beta"),
    (error) => error instanceof SecurityError && error.code === "PROPERTY_FORBIDDEN",
    "Property A user must not list payment-pending reservations from Beta.",
  );

  const confirmedManualReservation = await guestReservationStore.confirmManualPayment(
    adminContext,
    "prop-qa-alpha",
    manualReservation.id,
    {
      manualPaymentMethod: "pix_manual",
      manualPaymentReference: "PIX-SMOKE",
      metadata: {
        tenantId: "tenant-forged",
        harmlessConfirmation: "ok",
      },
    } as any,
    adminContext.actorUserId,
  );
  assert.equal(confirmedManualReservation.paymentStatus, "paid", "Manual confirmation must mark payment as paid.");
  assert.equal(confirmedManualReservation.status, "confirmed", "Manual confirmation should confirm pending reservation.");
  assert.equal(confirmedManualReservation.paidAmount, confirmedManualReservation.totalAmount, "Manual confirmation should settle the balance.");
  assert(confirmedManualReservation.paymentConfirmedAt, "Manual confirmation must store payment_confirmed_at.");
  assert.equal(confirmedManualReservation.paymentConfirmedByUserId, adminContext.actorUserId);
  assert.equal(confirmedManualReservation.manualPaymentReference, "PIX-SMOKE");
  assert(!("tenantId" in confirmedManualReservation.metadata), "Manual confirmation metadata must strip forged tenant.");
  assert.equal(confirmedManualReservation.metadata.harmlessConfirmation, "ok");

  const expirableManualReservation = await guestReservationStore.createReservation(adminContext, "prop-qa-alpha", {
    guestId: createdGuest.id,
    roomId: "room-qa-alpha-102",
    roomTypeId: "rt-qa-alpha-standard",
    reservationCode: `QA-DIRECT-EXPIRE-${guestSuffix}`,
    checkInDate: dateOffset(21),
    checkOutDate: dateOffset(23),
    status: "pending",
    source: "roomix_direct",
    adults: 1,
    children: 0,
    totalAmount: 500,
    paidAmount: 0,
    paymentStatus: "manual_pending",
    paymentDueAt: dateTimeOffset(-2),
    manualPaymentMethod: "bank_transfer",
  });
  assert(
    (await guestReservationStore.findExpiredManualPaymentReservations(adminContext, "prop-qa-alpha", new Date())).some(
      (reservation) => reservation.id === expirableManualReservation.id,
    ),
    "Expired manual payment query must find overdue Roomix Direct reservations.",
  );
  const expiredManualReservation = await guestReservationStore.expireManualPaymentReservation(
    adminContext,
    "prop-qa-alpha",
    expirableManualReservation.id,
    "system",
    new Date(),
  );
  assert.equal(expiredManualReservation.status, "cancelled", "Expired manual payment should cancel reservation.");
  assert.equal(expiredManualReservation.paymentStatus, "expired", "Expired manual payment should mark payment expired.");
  assert.equal(expiredManualReservation.cancellationReason, "payment_timeout", "Cancellation reason must be payment_timeout.");
  assert(expiredManualReservation.cancelledAt, "Expired manual payment must persist cancelled_at.");
  assert.equal(expiredManualReservation.cancelledBy, "system", "Expired manual payment should record actor/system.");
  assert.equal(
    expiredManualReservation.metadata.event,
    "reservation_cancelled_payment_timeout",
    "Expiration metadata should expose the future event name.",
  );

  await assert.rejects(
    () =>
      guestReservationStore.updateReservation(adminContext, "prop-qa-alpha", createdReservation.id, {
        roomId: "room-qa-beta-301",
      }),
    (error) => error instanceof SecurityError && error.code === "ROOM_NOT_FOUND",
    "Reservation update must reject moving to a room from another property.",
  );

  await guestReservationStore.deleteReservation(adminContext, "prop-qa-alpha", createdReservation.id);
  assert(
    !(await guestReservationStore.listReservations(adminContext, "prop-qa-alpha")).some(
      (reservation) => reservation.id === createdReservation.id,
    ),
    "Soft-deleted reservations must not be listed.",
  );

  await guestReservationStore.deleteGuest(adminContext, "prop-qa-alpha", createdGuest.id);
  assert(
    !(await guestReservationStore.listGuests(adminContext, "prop-qa-alpha")).some((guest) => guest.id === createdGuest.id),
    "Soft-deleted guests must not be listed.",
  );

  const auditId = recordPersistentAuditLog(db, {
    actorUserId: "user-roomix-alpha-admin",
    tenantId: "tenant-roomix-qa",
    organizationId: "org-roomix-qa",
    propertyId: "prop-qa-alpha",
    action: "security_smoke",
    entityType: "test",
    entityId: "payload-redaction",
    metadata: {
      password: "plain-password-must-not-persist",
      token: "token-must-not-persist",
      cookie: "cookie-must-not-persist",
      authorization: "Bearer authorization-must-not-persist",
      sessionId: "session-must-not-persist",
      webhookSecret: "webhook-secret-must-not-persist",
      pan: "4111111111111111",
      cvv: "123",
      documentNumber: "12345678900",
      nested: {
        apiSecret: "nested-secret-must-not-persist",
        cpf: "98765432100",
      },
      items: [
        {
          refreshToken: "array-refresh-token-must-not-persist",
          harmless: "array-ok",
        },
      ],
      harmless: "ok",
    },
  });

  const audit = db
    .prepare("SELECT event_type, severity, metadata_json FROM audit_logs WHERE id = ?")
    .get(auditId) as { event_type: string; severity: string; metadata_json: string };
  assert.equal(audit.event_type, "security_smoke", "Persistent audit event_type should default to action.");
  assert.equal(audit.severity, "info", "Persistent audit severity should default to info.");
  assert(audit.metadata_json.includes("ok"));
  assert(audit.metadata_json.includes("array-ok"));
  assert(!audit.metadata_json.includes("plain-password-must-not-persist"));
  assert(!audit.metadata_json.includes("token-must-not-persist"));
  assert(!audit.metadata_json.includes("cookie-must-not-persist"));
  assert(!audit.metadata_json.includes("authorization-must-not-persist"));
  assert(!audit.metadata_json.includes("session-must-not-persist"));
  assert(!audit.metadata_json.includes("webhook-secret-must-not-persist"));
  assert(!audit.metadata_json.includes("4111111111111111"));
  assert(!audit.metadata_json.includes("array-refresh-token-must-not-persist"));
  assert(!audit.metadata_json.includes("12345678900"));
  assert(!audit.metadata_json.includes("nested-secret-must-not-persist"));
  assert(!audit.metadata_json.includes("98765432100"));

  console.log("[db:test] Database tenant isolation smoke checks passed.");
} finally {
  db.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
}
