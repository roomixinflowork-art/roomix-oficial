import assert from "node:assert/strict";
import crypto from "node:crypto";

process.env.NODE_ENV = process.env.NODE_ENV || "test";
const seedHashSalt = "db-postgres-readiness-salt";
process.env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH = `scrypt:${seedHashSalt}:${crypto
  .scryptSync("db-security-smoke-password", seedHashSalt, 64)
  .toString("hex")}`;

const { closePostgresPool, getDatabaseProvider, openOwnedPostgresPool } = await import("../server/db/database.ts");
const { runPostgresMigrations } = await import("../server/db/migrate.ts");
const { seedPostgresQaFoundation } = await import("./db-seed.ts");
const { createPostgresAuthStore, hashSessionToken } = await import("../server/db/authRepository.ts");
const { createPostgresGuestReservationStore } = await import("../server/db/guestReservationRepository.ts");
const { createPostgresInventoryStore } = await import("../server/db/inventoryRepository.ts");
const { createPostgresRatesStore } = await import("../server/db/ratesRepository.ts");
const { buildAuthContext, hasPermission, permissionsForRole, sanitizeAuditDetails, SecurityError, verifyPasswordHash } = await import("../server/security.ts");

if (getDatabaseProvider() !== "postgres") {
  console.log("[db:postgres:test] Skipped. Set ROOMIX_DATABASE_PROVIDER=postgres and a postgresql:// DATABASE_URL to run.");
  process.exit(0);
}

const pool = openOwnedPostgresPool();
const dateOffset = (days: number) => {
  const date = new Date();
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

const assertPostgresPropertyAccess = async ({
  tenantId,
  userId,
  propertyId,
  canAccessAllProperties = false,
}: {
  tenantId: string;
  userId: string;
  propertyId: string;
  canAccessAllProperties?: boolean;
}) => {
  const property = await pool.query<{ id: string; tenant_id: string }>(
    `SELECT id, tenant_id
     FROM properties
     WHERE id = $1 AND status = 'active' AND deleted_at IS NULL
     LIMIT 1`,
    [propertyId],
  );
  if (property.rowCount !== 1 || property.rows[0].tenant_id !== tenantId) {
    throw new SecurityError(404, "PROPERTY_NOT_FOUND");
  }
  if (canAccessAllProperties) return property.rows[0];

  const access = await pool.query<{ id: string }>(
    `SELECT id
     FROM user_property_access
     WHERE tenant_id = $1
       AND property_id = $2
       AND user_id = $3
       AND status = 'active'
       AND deleted_at IS NULL
     LIMIT 1`,
    [tenantId, propertyId, userId],
  );
  if (access.rowCount !== 1) throw new SecurityError(403, "PROPERTY_FORBIDDEN");
  return property.rows[0];
};

try {
  await pool.query("SELECT 1");
  await runPostgresMigrations(pool);
  await seedPostgresQaFoundation(pool);
  await seedPostgresQaFoundation(pool);

  const tenantCount = await pool.query<{ count: string }>(
    "SELECT COUNT(*) AS count FROM tenants WHERE id = $1",
    ["tenant-roomix-qa"],
  );
  assert.equal(Number(tenantCount.rows[0].count), 1, "PostgreSQL seed must be idempotent for tenants.");

  const propertyCount = await pool.query<{ count: string }>(
    "SELECT COUNT(*) AS count FROM properties WHERE tenant_id = $1",
    ["tenant-roomix-qa"],
  );
  assert.equal(Number(propertyCount.rows[0].count), 3, "PostgreSQL seed must be idempotent for properties.");

  await assert.rejects(
    () =>
      pool.query(
        `INSERT INTO properties (id, tenant_id, organization_id, workspace_id, name, code)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        ["prop-orphan-postgres", "tenant-missing", "org-missing", "ws-orphan", "Orphan Property", "ORPHAN-PG"],
      ),
    (error: unknown) =>
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { code?: string }).code === "23503",
    "PostgreSQL foreign keys must block orphan scoped records.",
  );

  assert.equal(
    (await assertPostgresPropertyAccess({
      tenantId: "tenant-roomix-qa",
      userId: "user-roomix-alpha-admin",
      propertyId: "prop-qa-alpha",
    })).id,
    "prop-qa-alpha",
  );

  await assert.rejects(
    () =>
      assertPostgresPropertyAccess({
        tenantId: "tenant-roomix-qa",
        userId: "user-roomix-alpha-admin",
        propertyId: "prop-qa-beta",
      }),
    (error) => error instanceof SecurityError && error.code === "PROPERTY_FORBIDDEN",
    "Property A user must not access Property B in PostgreSQL.",
  );

  const authStore = createPostgresAuthStore(pool);
  const ownerUser = await authStore.findActiveUserByEmail("owner@roomix.test");
  assert(ownerUser, "PostgreSQL owner user should be available from the database.");
  assert(
    await verifyPasswordHash("db-security-smoke-password", ownerUser!.password_hash),
    "PostgreSQL persistent login should validate the seeded scrypt password hash.",
  );
  assert(!(await verifyPasswordHash("wrong-password", ownerUser!.password_hash)));

  await pool.query("UPDATE users SET status = 'inactive' WHERE email = $1", ["reception@roomix.test"]);
  assert.equal(await authStore.findActiveUserByEmail("reception@roomix.test"), null);
  await pool.query("UPDATE users SET status = 'active' WHERE email = $1", ["reception@roomix.test"]);

  const ownerAuthUser = await authStore.buildAuthUser(ownerUser!.id);
  assert(ownerAuthUser);
  assert.deepEqual(ownerAuthUser!.propertyIds, ["prop-qa-alpha"]);
  await assert.rejects(
    () => authStore.assertUserPropertyAccess(buildAuthContext(ownerAuthUser!), "prop-qa-beta"),
    (error) => error instanceof SecurityError && error.code === "PROPERTY_FORBIDDEN",
  );

  const housekeepingUser = await authStore.findActiveUserByEmail("housekeeping@roomix.test");
  assert(housekeepingUser);
  const housekeepingAuthUser = await authStore.buildAuthUser(housekeepingUser!.id);
  assert(housekeepingAuthUser);
  assert(!hasPermission(buildAuthContext(housekeepingAuthUser!), "finance:read"));

  const authSession = await authStore.createSession(ownerAuthUser!);
  assert.equal((await authStore.resolveSessionToken(authSession.token)).status, "ok");
  await authStore.revokeSessionToken(authSession.token);
  assert.equal((await authStore.resolveSessionToken(authSession.token)).status, "revoked");

  const expiredSession = await authStore.createSession(ownerAuthUser!);
  await pool.query("UPDATE auth_sessions SET expires_at = now() - interval '1 minute' WHERE session_hash = $1", [
    hashSessionToken(expiredSession.token),
  ]);
  assert.equal((await authStore.resolveSessionToken(expiredSession.token)).status, "expired");

  const inventoryStore = createPostgresInventoryStore(pool);
  const guestReservationStore = createPostgresGuestReservationStore(pool);
  const ratesStore = createPostgresRatesStore(pool);
  const ownerContext = buildAuthContext(ownerAuthUser!);
  const ownerProperties = await inventoryStore.listProperties(ownerContext);
  assert.deepEqual(
    ownerProperties.map((property) => property.id),
    ["prop-qa-alpha"],
    "PostgreSQL owner must list only allowed properties.",
  );
  await assert.rejects(
    () => inventoryStore.getProperty(ownerContext, "prop-qa-beta"),
    (error) => error instanceof SecurityError && error.code === "PROPERTY_FORBIDDEN",
    "PostgreSQL owner must not read Property B inventory.",
  );

  const alphaRoomTypes = await inventoryStore.listRoomTypes(ownerContext, "prop-qa-alpha");
  assert(alphaRoomTypes.length >= 2, "PostgreSQL seed should create Alpha room types.");
  assert(alphaRoomTypes.every((roomType) => roomType.propertyId === "prop-qa-alpha"));
  await assert.rejects(
    () => inventoryStore.listRoomTypes(ownerContext, "prop-qa-beta"),
    (error) => error instanceof SecurityError && error.code === "PROPERTY_FORBIDDEN",
    "PostgreSQL Property A user must not list Property B room types.",
  );

  const alphaRooms = await inventoryStore.listRooms(ownerContext, "prop-qa-alpha");
  assert(alphaRooms.length >= 3, "PostgreSQL seed should create Alpha rooms.");
  assert(alphaRooms.every((room) => room.propertyId === "prop-qa-alpha"));
  await assert.rejects(
    () => inventoryStore.listRooms(ownerContext, "prop-qa-beta"),
    (error) => error instanceof SecurityError && error.code === "PROPERTY_FORBIDDEN",
    "PostgreSQL Property A user must not list Property B rooms.",
  );

  const adminAuthUser = await authStore.buildAuthUser("user-roomix-alpha-admin");
  assert(adminAuthUser);
  const adminContext = buildAuthContext(adminAuthUser!);
  const testSuffix = crypto.randomUUID().slice(0, 8);
  const createdRoomType = await inventoryStore.createRoomType(adminContext, "prop-qa-alpha", {
    name: `PG Smoke ${testSuffix}`,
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
        number: `PGX-${testSuffix}`,
      }),
    (error) => error instanceof SecurityError && error.code === "ROOM_TYPE_NOT_FOUND",
    "PostgreSQL room creation must reject a room type from another property.",
  );

  const createdRoom = await inventoryStore.createRoom(adminContext, "prop-qa-alpha", {
    roomTypeId: createdRoomType.id,
    number: `PG-${testSuffix}`,
    name: "PG Smoke Room",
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
    "PostgreSQL soft-deleted rooms must not be listed.",
  );

  const linkedRoom = await inventoryStore.createRoom(adminContext, "prop-qa-alpha", {
    roomTypeId: createdRoomType.id,
    number: `PGL-${testSuffix}`,
  });
  await inventoryStore.deleteRoomType(adminContext, "prop-qa-alpha", createdRoomType.id);
  assert(
    !(await inventoryStore.listRoomTypes(adminContext, "prop-qa-alpha")).some((roomType) => roomType.id === createdRoomType.id),
    "PostgreSQL soft-deleted room types must not be listed.",
  );
  assert(
    !(await inventoryStore.listRooms(adminContext, "prop-qa-alpha")).some((room) => room.id === linkedRoom.id),
    "PostgreSQL rooms linked to a deleted room type must be soft-deleted too.",
  );

  assert(permissionsForRole("VIEWER").includes("inventory:read"));
  assert(!permissionsForRole("VIEWER").includes("inventory:write"));
  assert(!permissionsForRole("MANAGER").includes("inventory:delete"));
  assert(permissionsForRole("PROPERTY_ADMIN").includes("inventory:delete"));
  assert(permissionsForRole("VIEWER").includes("guests:read"));
  assert(!permissionsForRole("VIEWER").includes("guests:write"));
  assert(!permissionsForRole("VIEWER").includes("reservations:write"));
  assert(permissionsForRole("FRONT_DESK").includes("guests:write"));
  assert(permissionsForRole("FRONT_DESK").includes("reservations:write"));
  assert(!permissionsForRole("MANAGER").includes("reservations:delete"));
  assert(permissionsForRole("PROPERTY_ADMIN").includes("reservations:delete"));
  assert(permissionsForRole("VIEWER").includes("rates:read"));
  assert(!permissionsForRole("VIEWER").includes("rates:apply"));
  assert(!permissionsForRole("FRONT_DESK").includes("rates:apply"));
  assert(permissionsForRole("MANAGER").includes("rates:apply"));
  assert(permissionsForRole("PROPERTY_ADMIN").includes("rates:delete"));

  const alphaRateTemplates = await ratesStore.listRateTemplates(ownerContext, "prop-qa-alpha");
  assert(alphaRateTemplates.length >= 5, "PostgreSQL seed should create Alpha rate templates.");
  assert(!alphaRateTemplates.some((template) => template.id === "rate-template-beta-standard"));
  await assert.rejects(
    () => ratesStore.listRateTemplates(ownerContext, "prop-qa-beta"),
    (error) => error instanceof SecurityError && error.code === "PROPERTY_FORBIDDEN",
    "PostgreSQL Property A user must not list Property B rates.",
  );
  await assert.rejects(
    () =>
      ratesStore.createSeason(adminContext, "prop-qa-alpha", {
        propertyId: "prop-qa-alpha",
        name: "Cross template PG",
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
    "PostgreSQL season creation must reject template from another property.",
  );
  const pgExceptionCell = (
    await ratesStore.getRateCalendar(adminContext, "prop-qa-alpha", {
      startDate: "2026-07-15",
      endDate: "2026-07-15",
      scopeType: "room_type",
      roomTypeIds: ["rt-qa-alpha-standard"],
    })
  )[0];
  assert.equal(pgExceptionCell.finalAmount, 279);
  assert.equal(pgExceptionCell.sourceType, "exception");

  const pgApplyPayload = {
    propertyId: "prop-qa-alpha",
    rateTemplateId: "rate-template-alpha-holiday",
    sourceType: "template" as const,
    startDate: "2027-04-01",
    endDate: "2027-04-03",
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
  const pgPreview = await ratesStore.generateRatePreview(adminContext, "prop-qa-alpha", {
    actionType: "apply_rate",
    ...pgApplyPayload,
  });
  assert.equal(pgPreview.affectedDatesCount, 3);
  await assert.rejects(
    () => ratesStore.applyRate(adminContext, "prop-qa-alpha", pgApplyPayload),
    (error) => error instanceof SecurityError && error.code === "RATE_PREVIEW_REQUIRED",
    "PostgreSQL bulk apply must require preview.",
  );
  const pgApplication = await ratesStore.applyRate(adminContext, "prop-qa-alpha", {
    ...pgApplyPayload,
    previewId: pgPreview.id,
  });
  assert.equal(pgApplication.weekdayPrices.length, 7);
  assert(
    (await ratesStore.listRateChangeHistory(adminContext, "prop-qa-alpha")).some(
      (history) => history.actionType === "apply_rate",
    ),
    "PostgreSQL apply should write rate_change_history.",
  );

  const alphaGuests = await guestReservationStore.listGuests(ownerContext, "prop-qa-alpha");
  assert(alphaGuests.length >= 2, "PostgreSQL seed should create Alpha guests.");
  assert(alphaGuests.every((guest) => guest.propertyId === "prop-qa-alpha"));
  assert(!alphaGuests.some((guest) => guest.id === "guest-qa-beta-carla"));
  await assert.rejects(
    () => guestReservationStore.listGuests(ownerContext, "prop-qa-beta"),
    (error) => error instanceof SecurityError && error.code === "PROPERTY_FORBIDDEN",
    "PostgreSQL Property A user must not list Property B guests.",
  );

  const alphaReservations = await guestReservationStore.listReservations(ownerContext, "prop-qa-alpha");
  assert(alphaReservations.length >= 2, "PostgreSQL seed should create Alpha reservations.");
  assert(alphaReservations.every((reservation) => reservation.propertyId === "prop-qa-alpha"));
  assert(!alphaReservations.some((reservation) => reservation.id === "res-qa-beta-301-confirmed"));
  await assert.rejects(
    () => guestReservationStore.listReservations(ownerContext, "prop-qa-beta"),
    (error) => error instanceof SecurityError && error.code === "PROPERTY_FORBIDDEN",
    "PostgreSQL Property A user must not list Property B reservations.",
  );

  const guestSuffix = crypto.randomUUID().slice(0, 8);
  const createdGuest = await guestReservationStore.createGuest(adminContext, "prop-qa-alpha", {
    fullName: `PG Guest ${guestSuffix}`,
    email: `pg-${guestSuffix}@roomix.test`,
    documentType: "cpf",
    documentNumber: "11122233344",
  });
  assert.equal(createdGuest.propertyId, "prop-qa-alpha");
  assert.equal(createdGuest.documentNumberMasked, "***3344");
  assert(!JSON.stringify(createdGuest).includes("11122233344"));

  await assert.rejects(
    () =>
      guestReservationStore.createGuest(adminContext, "prop-qa-beta", {
        fullName: `Forbidden PG Guest ${guestSuffix}`,
      }),
    (error) => error instanceof SecurityError && error.code === "PROPERTY_FORBIDDEN",
    "PostgreSQL Property A admin must not create a guest in Property B.",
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
    "PostgreSQL reservation creation must reject a guest from another property.",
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
    "PostgreSQL reservation creation must reject a room from another property.",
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
    "PostgreSQL reservation creation must reject a room type from another property.",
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
    "PostgreSQL reservation checkout must be greater than checkin.",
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
    "PostgreSQL reservation creation must reject inactive, blocked or maintenance rooms.",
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
    "PostgreSQL reservation creation must block overlapping active reservations in the same room.",
  );

  const createdReservation = await guestReservationStore.createReservation(adminContext, "prop-qa-alpha", {
    guestId: createdGuest.id,
    roomId: "room-qa-alpha-102",
    roomTypeId: "rt-qa-alpha-standard",
    reservationCode: `PG-SMOKE-${guestSuffix}`,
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
  assert.equal(checkedInReservation.status, "checked_in", "PostgreSQL check-in should mark reservation as checked_in.");
  await assert.rejects(
    () =>
      guestReservationStore.updateReservation(adminContext, "prop-qa-alpha", createdReservation.id, {
        status: "checked_in",
        operationalAction: "check_in",
      }),
    (error) => error instanceof SecurityError && error.code === "RESERVATION_CHECKIN_DUPLICATE",
    "PostgreSQL duplicate check-in must be blocked server-side.",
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
    "PostgreSQL duplicate full payment collection must be blocked server-side.",
  );

  await assert.rejects(
    () =>
      guestReservationStore.updateReservation(adminContext, "prop-qa-alpha", createdReservation.id, {
        roomId: "room-qa-beta-301",
      }),
    (error) => error instanceof SecurityError && error.code === "ROOM_NOT_FOUND",
    "PostgreSQL reservation update must reject moving to a room from another property.",
  );

  await guestReservationStore.deleteReservation(adminContext, "prop-qa-alpha", createdReservation.id);
  assert(
    !(await guestReservationStore.listReservations(adminContext, "prop-qa-alpha")).some(
      (reservation) => reservation.id === createdReservation.id,
    ),
    "PostgreSQL soft-deleted reservations must not be listed.",
  );

  await guestReservationStore.deleteGuest(adminContext, "prop-qa-alpha", createdGuest.id);
  assert(
    !(await guestReservationStore.listGuests(adminContext, "prop-qa-alpha")).some((guest) => guest.id === createdGuest.id),
    "PostgreSQL soft-deleted guests must not be listed.",
  );

  const sanitized = sanitizeAuditDetails({
    password: "plain-password-must-not-persist",
    token: "token-must-not-persist",
    cookie: "cookie-must-not-persist",
    authorization: "Bearer authorization-must-not-persist",
    nested: {
      apiSecret: "nested-secret-must-not-persist",
      cpf: "98765432100",
    },
    harmless: "ok",
  });

  const auditId = "audit-postgres-readiness";
  await pool.query(
    `INSERT INTO audit_logs (
      id, tenant_id, organization_id, property_id, actor_user_id, action, entity_type, entity_id, metadata_json
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
    ON CONFLICT(id) DO UPDATE SET metadata_json = excluded.metadata_json`,
    [
      auditId,
      "tenant-roomix-qa",
      "org-roomix-qa",
      "prop-qa-alpha",
      "user-roomix-alpha-admin",
      "postgres_readiness",
      "test",
      "audit-jsonb",
      JSON.stringify(sanitized),
    ],
  );
  const audit = await pool.query<{ metadata_json: Record<string, unknown> }>(
    "SELECT metadata_json FROM audit_logs WHERE id = $1",
    [auditId],
  );
  const auditText = JSON.stringify(audit.rows[0].metadata_json);
  assert(auditText.includes("ok"));
  assert(!auditText.includes("plain-password-must-not-persist"));
  assert(!auditText.includes("token-must-not-persist"));
  assert(!auditText.includes("cookie-must-not-persist"));
  assert(!auditText.includes("authorization-must-not-persist"));
  assert(!auditText.includes("nested-secret-must-not-persist"));
  assert(!auditText.includes("98765432100"));

  const sessionId = "session-postgres-readiness";
  await pool.query(
    `INSERT INTO auth_sessions (id, tenant_id, user_id, session_hash, expires_at)
     VALUES ($1, $2, $3, $4, now() + interval '1 hour')
     ON CONFLICT(id) DO UPDATE SET session_hash = excluded.session_hash, expires_at = excluded.expires_at, revoked_at = NULL`,
    [sessionId, "tenant-roomix-qa", "user-roomix-alpha-admin", "hash-only-no-token"],
  );
  await pool.query("UPDATE auth_sessions SET revoked_at = now() WHERE id = $1", [sessionId]);
  const session = await pool.query<{ revoked_at: Date | null }>(
    "SELECT revoked_at FROM auth_sessions WHERE id = $1",
    [sessionId],
  );
  assert(session.rows[0].revoked_at, "auth_sessions must support revocation timestamp.");

  console.log("[db:postgres:test] PostgreSQL readiness checks passed.");
} finally {
  await closePostgresPool(pool);
}
