import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";

process.env.NODE_ENV = "test";
process.env.ROOMIX_DATABASE_PROVIDER = "sqlite";
process.env.ROOMIX_AUTH_SECRET = "communication-smoke-secret-with-adequate-length";
process.env.ROOMIX_LOGIN_RATE_LIMIT_MAX = "100";
process.env.ROOMIX_SENSITIVE_RATE_LIMIT_MAX = "1000";
delete process.env.ROOMIX_EMAIL_PROVIDER;
delete process.env.EMAIL_PROVIDER;
delete process.env.ROOMIX_EMAIL_REAL_SEND;
delete process.env.ROOMIX_ALLOW_REAL_EMAIL;
delete process.env.ROOMIX_ALLOW_STAGING_REAL_EMAIL;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-communication-smoke-"));
const databasePath = path.join(tempDir, "roomix.sqlite");
const password = "communication-smoke-password";
const seedHashSalt = "communication-smoke-salt";

process.env.DATABASE_URL = `file:${databasePath}`;
process.env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH = `scrypt:${seedHashSalt}:${crypto
  .scryptSync(password, seedHashSalt, 64)
  .toString("hex")}`;

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const dateOffset = (days: number) => {
  const date = new Date();
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

const dateTimeOffset = (hours: number) => {
  const date = new Date();
  date.setUTCHours(12, 0, 0, 0);
  date.setUTCHours(date.getUTCHours() + hours);
  return date.toISOString();
};

const getFreePort = async () => {
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return address.port;
};

const waitForApp = async (baseUrl: string, child: ChildProcessWithoutNullStreams, output: string[]) => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode !== null) {
      throw new Error(`Roomix server exited early with ${child.exitCode}:\n${output.join("")}`);
    }
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return;
    } catch {
      // Keep polling until the server binds.
    }
    await delay(250);
  }
  throw new Error(`Timed out waiting for Roomix server:\n${output.join("")}`);
};

const stopChild = async (child: ChildProcessWithoutNullStreams | null) => {
  if (!child || child.exitCode !== null) return;
  child.kill();
  await Promise.race([
    new Promise<void>((resolve) => child.once("exit", () => resolve())),
    delay(5_000).then(() => {
      if (child.exitCode === null) child.kill("SIGKILL");
    }),
  ]);
};

const removeTempDir = async (dir: string) => {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      return;
    } catch (error) {
      if (attempt === 4) throw error;
      await delay(250 * (attempt + 1));
    }
  }
};

const getSetCookie = (headers: Headers) => {
  const withGetSetCookie = headers as Headers & { getSetCookie?: () => string[] };
  const cookies = typeof withGetSetCookie.getSetCookie === "function" ? withGetSetCookie.getSetCookie() : [];
  return cookies[0] || headers.get("set-cookie") || "";
};

const expectJson = async <T = any>(response: Response, expectedStatus: number, label: string): Promise<T> => {
  const text = await response.text();
  assert.equal(response.status, expectedStatus, `${label}: expected ${expectedStatus}, got ${response.status}. Body: ${text}`);
  assert(
    response.headers.get("content-type")?.includes("application/json"),
    `${label}: expected application/json, got ${response.headers.get("content-type") || "missing"}`,
  );
  assert(!text.includes("<!doctype html"), `${label}: API must not return SPA HTML`);
  return text ? JSON.parse(text) : ({} as T);
};

let appProcess: ChildProcessWithoutNullStreams | null = null;

try {
  const { openRoomixDatabase } = await import("../server/db/database.ts");
  const { runMigrations } = await import("../server/db/migrate.ts");
  const { seedQaFoundation } = await import("./db-seed.ts");
  const db = openRoomixDatabase();
  try {
    runMigrations(db);
    seedQaFoundation(db);
  } finally {
    db.close();
  }

  const appPort = await getFreePort();
  const appBaseUrl = `http://127.0.0.1:${appPort}`;
  const tsxCli = path.join(root, "node_modules", "tsx", "dist", "cli.mjs");
  const output: string[] = [];
  appProcess = spawn(process.execPath, [tsxCli, "server.ts"], {
    cwd: root,
    env: {
      ...process.env,
      NODE_ENV: "test",
      ROOMIX_DATABASE_PROVIDER: "sqlite",
      DATABASE_URL: `file:${databasePath}`,
      PORT: String(appPort),
      API_PORT: String(appPort),
      ROOMIX_AUTH_SECRET: process.env.ROOMIX_AUTH_SECRET || "",
      ROOMIX_AUTH_DEFAULT_PASSWORD_HASH: process.env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH || "",
      ROOMIX_LOGIN_RATE_LIMIT_MAX: "100",
      ROOMIX_SENSITIVE_RATE_LIMIT_MAX: "1000",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  appProcess.stdout.on("data", (chunk) => output.push(String(chunk)));
  appProcess.stderr.on("data", (chunk) => output.push(String(chunk)));

  await waitForApp(appBaseUrl, appProcess, output);

  const api = (pathName: string, init: RequestInit = {}) =>
    fetch(`${appBaseUrl}${pathName}`, {
      ...init,
      headers: {
        ...(init.headers || {}),
      },
    });

  const login = async (email: string) => {
    const response = await api("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const setCookie = getSetCookie(response.headers);
    const data = await expectJson<{ user: { securityRole: string } }>(response, 200, `login ${email}`);
    assert(setCookie, `login ${email} must set a session cookie`);
    return { cookie: setCookie.split(";")[0], user: data.user };
  };

  const admin = await login("admin.alpha@roomix.test");
  assert.equal(admin.user.securityRole, "PROPERTY_ADMIN");
  const viewer = await login("viewer.alpha@roomix.test");
  assert.equal(viewer.user.securityRole, "VIEWER");
  const owner = await login("owner@roomix.test");
  assert.equal(owner.user.securityRole, "TENANT_OWNER");
  const superadmin = await login("superadmin@roomix.test");
  assert.equal(superadmin.user.securityRole, "SUPER_ADMIN_ROOMIX");

  const adminHeaders = { cookie: admin.cookie };
  const adminJsonHeaders = { cookie: admin.cookie, "content-type": "application/json" };

  const catalog = await expectJson<{
    events: string[];
    variables: Array<{ key: string }>;
    futureContracts: { whatsapp: Record<string, unknown>; push: Record<string, unknown> };
  }>(
    await api("/api/properties/prop-qa-alpha/communications/catalog", { headers: adminHeaders }),
    200,
    "communication catalog",
  );
  assert(catalog.events.includes("reservation.created"), "catalog must expose reservation.created");
  assert(catalog.events.includes("room.cleaning_required"), "catalog must expose room cleaning events");
  for (const key of ["guest_name", "booking_id", "payment_link", "checkout_instructions"]) {
    assert(catalog.variables.some((variable) => variable.key === key), `official variable ${key} must exist`);
  }
  assert.equal(catalog.futureContracts.whatsapp.status, "future_disabled", "WhatsApp must remain future disabled");
  assert.equal(catalog.futureContracts.push.status, "future_disabled", "Push must remain future disabled");

  const viewerStatus = await expectJson<{
    status: {
      propertyId: string;
      workerEnabled: boolean;
      channels: { email: { configured: boolean; realSendEnabled: boolean }; whatsapp: { status: string }; push: { status: string } };
      outboxByStatus: Record<string, number>;
      lastDrainResult: null;
    };
  }>(
    await api("/api/properties/prop-qa-alpha/communications/automation-status", { headers: { cookie: viewer.cookie } }),
    200,
    "viewer can read safe communication automation status",
  );
  assert.equal(viewerStatus.status.propertyId, "prop-qa-alpha", "status must remain property-scoped");
  assert.equal(viewerStatus.status.workerEnabled, false, "worker must remain disabled by default");
  assert.equal(viewerStatus.status.channels.email.configured, false, "real e-mail must not be configured in smoke");
  assert.equal(viewerStatus.status.channels.email.realSendEnabled, false, "real e-mail send must remain disabled in smoke");
  assert.equal(viewerStatus.status.channels.whatsapp.status, "future_disabled", "WhatsApp status must remain future disabled");
  assert.equal(viewerStatus.status.channels.push.status, "future_disabled", "Push status must remain future disabled");
  assert.equal(viewerStatus.status.lastDrainResult, null, "viewer must not see technical drain result");

  const templatesBody = await expectJson<{ templates: Array<{ id: string; propertyId: string; title: string }> }>(
    await api("/api/properties/prop-qa-alpha/communications/templates", { headers: adminHeaders }),
    200,
    "list communication templates",
  );
  assert(templatesBody.templates.length >= 7, "default templates must be available per property");
  assert(templatesBody.templates.every((template) => template.propertyId === "prop-qa-alpha"), "templates must be property-scoped");

  const preview = await expectJson<{ preview: { subject: string; body: string; unknownVariables: string[]; warnings: any[] } }>(
    await api("/api/properties/prop-qa-alpha/communications/templates/preview", {
      method: "POST",
      headers: adminJsonHeaders,
      body: JSON.stringify({
        reservationId: "res-qa-alpha-101-confirmed",
        subject: "Ola {{guest_name}} {{bad_var}}",
        body: "Reserva {{booking_id}} em {{property_name}}",
      }),
    }),
    200,
    "preview with invalid variable",
  );
  assert(preview.preview.subject.includes("Ana QA Alpha"), "preview must resolve guest_name on backend");
  assert(preview.preview.body.includes("QA-ALPHA-001"), "preview must resolve booking_id on backend");
  assert(preview.preview.unknownVariables.includes("bad_var"), "preview must warn unknown variable");
  assert(preview.preview.warnings.some((warning) => warning.code === "COMMUNICATION_VARIABLE_UNKNOWN"), "preview must expose warning");

  const viewerCreateTemplate = await api("/api/properties/prop-qa-alpha/communications/templates", {
    method: "POST",
    headers: { cookie: viewer.cookie, "content-type": "application/json" },
    body: JSON.stringify({ title: "Viewer blocked", body: "Ola {{guest_name}}" }),
  });
  await expectJson(viewerCreateTemplate, 403, "viewer cannot edit template");

  const adminCreateTemplate = await expectJson<{ template: { id: string; propertyId: string } }>(
    await api("/api/properties/prop-qa-alpha/communications/templates", {
      method: "POST",
      headers: adminJsonHeaders,
      body: JSON.stringify({
        title: "Template QA",
        eventType: "reservation.created",
        subject: "QA {{booking_id}}",
        body: "Ola {{guest_name}}",
      }),
    }),
    201,
    "admin can edit template",
  );
  assert.equal(adminCreateTemplate.template.propertyId, "prop-qa-alpha");

  const rulesBody = await expectJson<{ automations: Array<{ channel: string; active: boolean; propertyId: string }> }>(
    await api("/api/properties/prop-qa-alpha/communications/automations", { headers: adminHeaders }),
    200,
    "list automation rules",
  );
  assert(rulesBody.automations.some((rule) => rule.channel === "in_app" && rule.active), "in_app rule must be active");
  assert(rulesBody.automations.some((rule) => rule.channel === "whatsapp_future" && !rule.active), "WhatsApp rule must stay disabled/future");
  assert(
    rulesBody.automations.some((rule) => rule.channel === "email" && rule.active && (rule as any).eventType === "reservation.checkin_due"),
    "checkin_due email rule must be available",
  );
  assert(rulesBody.automations.every((rule) => rule.propertyId === "prop-qa-alpha"), "rules must be property-scoped");

  const createdReservation = await expectJson<{ reservation: { id: string; propertyId: string } }>(
    await api("/api/properties/prop-qa-alpha/reservations", {
      method: "POST",
      headers: adminJsonHeaders,
      body: JSON.stringify({
        guestId: "guest-qa-alpha-ana",
        roomId: "room-qa-alpha-102",
        roomTypeId: "rt-qa-alpha-standard",
        reservationCode: "QA-COMM-AUTO-001",
        checkInDate: "2031-02-10",
        checkOutDate: "2031-02-12",
        status: "confirmed",
        source: "roomix_direct",
        adults: 2,
        children: 0,
        totalAmount: 850,
        paidAmount: 0,
        paymentStatus: "manual_pending",
        paymentDueAt: "2031-02-08T18:00:00.000Z",
      }),
    }),
    201,
    "create reservation emits communication event",
  );
  assert.equal(createdReservation.reservation.propertyId, "prop-qa-alpha");

  const notifications = await expectJson<{ notifications: Array<{ propertyId: string; reservationId: string; title: string }> }>(
    await api("/api/properties/prop-qa-alpha/communications/notifications", { headers: adminHeaders }),
    200,
    "list notifications",
  );
  assert(
    notifications.notifications.some((notification) => notification.reservationId === createdReservation.reservation.id && notification.title === "Nova reserva recebida"),
    "reservation.created must create internal notification",
  );
  assert(notifications.notifications.every((notification) => notification.propertyId === "prop-qa-alpha"), "notifications must be property-scoped");

  const outbox = await expectJson<{ outbox: Array<{ propertyId: string; reservationId: string; channel: string; status: string }> }>(
    await api("/api/properties/prop-qa-alpha/communications/outbox", { headers: adminHeaders }),
    200,
    "list outbox",
  );
  assert(
    outbox.outbox.some(
      (entry) =>
        entry.reservationId === createdReservation.reservation.id &&
        entry.channel === "email" &&
        ["ready", "disabled_provider"].includes(entry.status),
    ),
    "reservation.created must create email outbox in ready/disabled_provider",
  );
  assert(outbox.outbox.every((entry) => entry.propertyId === "prop-qa-alpha"), "outbox must be property-scoped");

  const ownerBetaOutbox = await api("/api/properties/prop-qa-beta/communications/outbox", {
    headers: { cookie: owner.cookie },
  });
  await expectJson(ownerBetaOutbox, 403, "owner cannot read beta communication outbox");

  const createReservation = async (label: string, payload: Record<string, unknown>) =>
    expectJson<{ reservation: { id: string; propertyId: string } }>(
      await api("/api/properties/prop-qa-alpha/reservations", {
        method: "POST",
        headers: adminJsonHeaders,
        body: JSON.stringify(payload),
      }),
      201,
      label,
    );

  const checkinDueReservation = await createReservation("create checkin due reservation", {
    guestId: "guest-qa-alpha-ana",
    roomId: "room-qa-alpha-102",
    roomTypeId: "rt-qa-alpha-standard",
    reservationCode: "QA-COMM-CHECKIN-DUE",
    checkInDate: dateOffset(1),
    checkOutDate: dateOffset(2),
    status: "confirmed",
    source: "roomix_direct",
    adults: 2,
    children: 0,
    totalAmount: 420,
    paidAmount: 420,
    paymentStatus: "paid",
  });

  const checkoutDueReservation = await createReservation("create checkout due reservation", {
    guestId: "guest-qa-alpha-bruno",
    roomId: "room-qa-alpha-201",
    roomTypeId: "rt-qa-alpha-family",
    reservationCode: "QA-COMM-CHECKOUT-DUE",
    checkInDate: dateOffset(0),
    checkOutDate: dateOffset(1),
    status: "checked_in",
    source: "roomix_direct",
    adults: 2,
    children: 1,
    totalAmount: 620,
    paidAmount: 620,
    paymentStatus: "paid",
  });

  const paymentTimeoutReservation = await createReservation("create payment timeout reservation", {
    guestId: "guest-qa-alpha-ana",
    roomId: "room-qa-alpha-101",
    roomTypeId: "rt-qa-alpha-standard",
    reservationCode: "QA-COMM-PAYMENT-TIMEOUT",
    checkInDate: dateOffset(1),
    checkOutDate: dateOffset(2),
    status: "pending",
    source: "roomix_direct",
    adults: 1,
    children: 0,
    totalAmount: 310,
    paidAmount: 0,
    paymentStatus: "manual_pending",
    paymentDueAt: dateTimeOffset(-24),
  });

  const viewerDrain = await api("/api/platform/communication-automations/drain", {
    method: "POST",
    headers: { cookie: viewer.cookie, "content-type": "application/json" },
    body: JSON.stringify({ lookaheadHours: 48 }),
  });
  await expectJson(viewerDrain, 403, "viewer cannot execute communication automation drain");

  const drainOnce = await expectJson<{
    summary: {
      emitted: number;
      duplicates: number;
      failed: number;
      notificationsCreated: number;
      outboxCreated: number;
      events: Array<{ eventType: string; reservationId: string; status: string }>;
      emailDelivery: {
        provider: string;
        realSendEnabled: boolean;
        scanned: number;
        attempted: number;
        sent: number;
        failed: number;
        skipped: number;
      };
    };
  }>(
    await api("/api/platform/communication-automations/drain", {
      method: "POST",
      headers: { cookie: superadmin.cookie, "content-type": "application/json" },
      body: JSON.stringify({ lookaheadHours: 48, batchSize: 50 }),
    }),
    200,
    "superadmin executes communication automation drain",
  );
  assert.equal(drainOnce.summary.failed, 0, "drain must not fail eligible communication events");
  assert.equal(drainOnce.summary.emailDelivery.realSendEnabled, false, "drain must keep real e-mail disabled by default");
  assert.equal(drainOnce.summary.emailDelivery.attempted, 0, "drain must not attempt provider delivery without explicit flags");
  assert.equal(drainOnce.summary.emailDelivery.sent, 0, "drain must not send real e-mail without explicit flags");
  assert(
    drainOnce.summary.events.some(
      (event) => event.eventType === "reservation.checkin_due" && event.reservationId === checkinDueReservation.reservation.id && event.status === "emitted",
    ),
    "drain must emit checkin_due",
  );
  assert(
    drainOnce.summary.events.some(
      (event) => event.eventType === "reservation.checkout_due" && event.reservationId === checkoutDueReservation.reservation.id && event.status === "emitted",
    ),
    "drain must emit checkout_due",
  );
  assert(
    drainOnce.summary.events.some(
      (event) => event.eventType === "reservation.payment_timeout" && event.reservationId === paymentTimeoutReservation.reservation.id && event.status === "emitted",
    ),
    "drain must emit payment_timeout",
  );

  const outboxAfterDrain = await expectJson<{ outbox: Array<{ propertyId: string; reservationId: string; eventType: string; channel: string; status: string }> }>(
    await api("/api/properties/prop-qa-alpha/communications/outbox?limit=100", { headers: adminHeaders }),
    200,
    "list outbox after scheduler drain",
  );
  const emailOutboxFor = (reservationId: string, eventType: string) =>
    outboxAfterDrain.outbox.filter((entry) => entry.reservationId === reservationId && entry.eventType === eventType && entry.channel === "email");
  assert.equal(emailOutboxFor(checkinDueReservation.reservation.id, "reservation.checkin_due").length, 1, "checkin_due email outbox must be idempotent");
  assert.equal(emailOutboxFor(checkoutDueReservation.reservation.id, "reservation.checkout_due").length, 1, "checkout_due email outbox must be idempotent");
  assert.equal(emailOutboxFor(paymentTimeoutReservation.reservation.id, "reservation.payment_timeout").length, 1, "payment_timeout email outbox must be idempotent");
  assert(
    emailOutboxFor(paymentTimeoutReservation.reservation.id, "reservation.payment_timeout").every((entry) => entry.status === "disabled_provider"),
    "scheduler must not send real e-mail without provider flags",
  );
  assert(outboxAfterDrain.outbox.every((entry) => entry.propertyId === "prop-qa-alpha"), "scheduler outbox must remain property-scoped");

  const superadminStatusAfterDrain = await expectJson<{
    status: {
      propertyId: string;
      lastDrainAt: string | null;
      outboxByStatus: Record<string, number>;
      lastDrainResult: { emitted: number; duplicates: number; failed: number } | null;
    };
  }>(
    await api("/api/properties/prop-qa-alpha/communications/automation-status", { headers: { cookie: superadmin.cookie } }),
    200,
    "superadmin can read technical communication automation status",
  );
  assert.equal(superadminStatusAfterDrain.status.propertyId, "prop-qa-alpha", "technical status must remain property-scoped");
  assert(superadminStatusAfterDrain.status.lastDrainAt, "status must expose the latest property drain timestamp");
  assert(
    superadminStatusAfterDrain.status.outboxByStatus.disabled_provider >= 1,
    "status must count disabled_provider outbox rows",
  );
  assert.equal(superadminStatusAfterDrain.status.lastDrainResult?.failed, 0, "technical drain result must be safe counts only");

  const notificationsAfterDrain = await expectJson<{ notifications: Array<{ propertyId: string; reservationId: string; eventType: string }> }>(
    await api("/api/properties/prop-qa-alpha/communications/notifications?limit=100", { headers: adminHeaders }),
    200,
    "list notifications after scheduler drain",
  );
  assert(
    notificationsAfterDrain.notifications.some(
      (notification) => notification.reservationId === checkinDueReservation.reservation.id && notification.eventType === "reservation.checkin_due",
    ),
    "scheduler must create internal notification when in_app rule is active",
  );
  assert(notificationsAfterDrain.notifications.every((notification) => notification.propertyId === "prop-qa-alpha"), "scheduler notifications must remain property-scoped");

  const drainTwice = await expectJson<{ summary: { emitted: number; duplicates: number; failed: number } }>(
    await api("/api/platform/communication-automations/drain", {
      method: "POST",
      headers: { cookie: superadmin.cookie, "content-type": "application/json" },
      body: JSON.stringify({ lookaheadHours: 48, batchSize: 50 }),
    }),
    200,
    "second drain is idempotent",
  );
  assert.equal(drainTwice.summary.failed, 0, "second drain must not fail");
  assert(drainTwice.summary.duplicates >= 3, "second drain must report duplicate temporal events");

  const outboxAfterSecondDrain = await expectJson<{ outbox: Array<{ reservationId: string; eventType: string; channel: string }> }>(
    await api("/api/properties/prop-qa-alpha/communications/outbox?limit=100", { headers: adminHeaders }),
    200,
    "list outbox after second scheduler drain",
  );
  const secondEmailOutboxFor = (reservationId: string, eventType: string) =>
    outboxAfterSecondDrain.outbox.filter((entry) => entry.reservationId === reservationId && entry.eventType === eventType && entry.channel === "email");
  assert.equal(secondEmailOutboxFor(checkinDueReservation.reservation.id, "reservation.checkin_due").length, 1, "second drain must not duplicate checkin_due outbox");
  assert.equal(secondEmailOutboxFor(checkoutDueReservation.reservation.id, "reservation.checkout_due").length, 1, "second drain must not duplicate checkout_due outbox");
  assert.equal(secondEmailOutboxFor(paymentTimeoutReservation.reservation.id, "reservation.payment_timeout").length, 1, "second drain must not duplicate payment_timeout outbox");

  await stopChild(appProcess);
  appProcess = null;

  process.env.ROOMIX_EMAIL_PROVIDER = "test";
  process.env.ROOMIX_EMAIL_REAL_SEND = "true";
  process.env.ROOMIX_ALLOW_REAL_EMAIL = "true";

  const readyAt = new Date(Date.now() - 1_000).toISOString();
  const deliveryDb = openRoomixDatabase();
  let deliveryCandidate: { id: string } | undefined;
  try {
    deliveryCandidate = deliveryDb
      .prepare(
        `SELECT id
         FROM communication_outbox
         WHERE property_id = 'prop-qa-alpha'
           AND channel = 'email'
           AND status = 'disabled_provider'
           AND recipient_email IS NOT NULL
           AND subject IS NOT NULL
           AND body_rendered IS NOT NULL
         ORDER BY created_at DESC
         LIMIT 1`,
      )
      .get() as { id: string } | undefined;
    assert(deliveryCandidate, "smoke must have a disabled e-mail outbox candidate to replay with test provider");
    deliveryDb
      .prepare(
        `UPDATE communication_outbox
         SET status = 'ready',
             failed_reason = NULL,
             scheduled_at = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(readyAt, readyAt, deliveryCandidate.id);
  } finally {
    deliveryDb.close();
  }

  const { createSqliteCommunicationAutomationStore } = await import("../server/db/communicationAutomationRepository.ts");
  const { permissionsForRole } = await import("../server/security.ts");
  const deliveryStore = createSqliteCommunicationAutomationStore();
  try {
    const deliverySummary = await deliveryStore.deliverReadyEmailOutbox(
      {
        user: {
          id: "communication-smoke-superadmin",
          name: "Communication Smoke Superadmin",
          email: "communication-smoke-superadmin@roomix.test",
          role: "SUPER_ADMIN_ROOMIX",
          securityRole: "SUPER_ADMIN_ROOMIX",
          passwordHash: "",
          tenantId: "tenant-roomix-qa",
          organizationId: "org-roomix-qa",
          workspaceId: "ws-prop-qa-alpha",
          propertyIds: ["prop-qa-alpha"],
          activePropertyId: "prop-qa-alpha",
          preferredLanguage: "pt-BR",
          sessionVersion: 1,
        },
        actorUserId: "communication-smoke-superadmin",
        tenantId: "tenant-roomix-qa",
        organizationId: "org-roomix-qa",
        workspaceId: "ws-prop-qa-alpha",
        role: "SUPER_ADMIN_ROOMIX",
        securityRole: "SUPER_ADMIN_ROOMIX",
        permissions: permissionsForRole("SUPER_ADMIN_ROOMIX"),
        allowedPropertyIds: ["prop-qa-alpha"],
        activePropertyId: "prop-qa-alpha",
        canAccessAllProperties: true,
        resolvedPropertyId: "prop-qa-alpha",
      },
      { limit: 5 },
    );
    assert.equal(deliverySummary.provider, "test", "test provider must be selected by env");
    assert.equal(deliverySummary.realSendEnabled, true, "test provider must require explicit real-send flags");
    assert.equal(deliverySummary.attempted, 1, "ready outbox must be attempted with configured provider");
    assert.equal(deliverySummary.sent, 1, "ready outbox must be marked sent with configured provider");
    assert.equal(deliverySummary.failed, 0, "configured test provider must not fail delivery");
  } finally {
    await deliveryStore.close();
  }

  const deliveredDb = openRoomixDatabase();
  try {
    const deliveredRow = deliveredDb
      .prepare("SELECT status, sent_at, failed_reason FROM communication_outbox WHERE id = ?")
      .get(deliveryCandidate!.id) as { status: string; sent_at: string | null; failed_reason: string | null } | undefined;
    assert.equal(deliveredRow?.status, "sent", "delivered ready outbox must persist sent status");
    assert(deliveredRow?.sent_at, "delivered ready outbox must persist sent_at");
    assert.equal(deliveredRow?.failed_reason, null, "delivered ready outbox must clear failed_reason");
  } finally {
    deliveredDb.close();
  }

  console.log("[communication:test] Communication automation smoke checks passed.");
} finally {
  await stopChild(appProcess);
  await removeTempDir(tempDir).catch((error) => {
    console.warn(
      "[communication:test] Temp cleanup skipped.",
      error instanceof Error ? error.message : "unknown error",
    );
  });
}
