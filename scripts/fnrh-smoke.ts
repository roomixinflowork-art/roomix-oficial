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
process.env.ROOMIX_AUTH_SECRET = "fnrh-smoke-secret-with-adequate-length";
process.env.ROOMIX_FIELD_ENCRYPTION_KEY = "fnrh-smoke-field-encryption-key";
process.env.ROOMIX_LOGIN_RATE_LIMIT_MAX = "100";
process.env.ROOMIX_SENSITIVE_RATE_LIMIT_MAX = "1000";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-fnrh-smoke-"));
const databasePath = path.join(tempDir, "roomix.sqlite");
const password = "fnrh-smoke-password";
const seedHashSalt = "fnrh-smoke-salt";
const fnrhApiKey = "fnrh-test-api-key-secret";
const responsibleCpf = "12345678900";

process.env.DATABASE_URL = `file:${databasePath}`;
process.env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH = `scrypt:${seedHashSalt}:${crypto
  .scryptSync(password, seedHashSalt, 64)
  .toString("hex")}`;

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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
      // Keep polling until the test server is ready.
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
      ROOMIX_FIELD_ENCRYPTION_KEY: process.env.ROOMIX_FIELD_ENCRYPTION_KEY || "",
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
  const viewer = await login("viewer.alpha@roomix.test");
  const owner = await login("owner@roomix.test");
  const superadmin = await login("superadmin@roomix.test");
  assert.equal(admin.user.securityRole, "PROPERTY_ADMIN");
  assert.equal(viewer.user.securityRole, "VIEWER");
  assert.equal(owner.user.securityRole, "TENANT_OWNER");
  assert.equal(superadmin.user.securityRole, "SUPER_ADMIN_ROOMIX");

  const adminHeaders = { cookie: admin.cookie };
  const adminJsonHeaders = { cookie: admin.cookie, "content-type": "application/json" };
  const viewerJsonHeaders = { cookie: viewer.cookie, "content-type": "application/json" };
  const ownerJsonHeaders = { cookie: owner.cookie, "content-type": "application/json" };

  const viewerSettings = await expectJson<{ settings: { propertyId: string; hasApiKey: boolean } }>(
    await api("/api/properties/prop-qa-alpha/fnrh/settings", { headers: { cookie: viewer.cookie } }),
    200,
    "viewer can read FNRH settings",
  );
  assert.equal(viewerSettings.settings.propertyId, "prop-qa-alpha");
  assert.equal(viewerSettings.settings.hasApiKey, false);

  const viewerPatch = await api("/api/properties/prop-qa-alpha/fnrh/settings", {
    method: "PATCH",
    headers: viewerJsonHeaders,
    body: JSON.stringify({ enabled: true, environment: "homologation" }),
  });
  await expectJson(viewerPatch, 403, "viewer cannot alter FNRH settings");

  const blockedAutomatic = await api("/api/properties/prop-qa-alpha/fnrh/settings", {
    method: "PATCH",
    headers: adminJsonHeaders,
    body: JSON.stringify({
      enabled: true,
      environment: "homologation",
      operationMode: "automatic_integration",
      automaticSubmissionEnabled: true,
    }),
  });
  await expectJson(blockedAutomatic, 400, "automatic FNRH submission requires minimum configuration");

  const adminSettings = await expectJson<{
    settings: {
      propertyId: string;
      environment: string;
      cadasturStatus: string;
      cadasturExpiresAt: string | null;
      hasApiKey: boolean;
      apiVersion: string;
      apiDocVersion: string;
      operationMode: string;
      credentialStatus: string;
      automaticSubmissionEnabled: boolean;
      fnrhResponsibleCpfMasked: string | null;
      apiKey?: string;
    };
  }>(
    await api("/api/properties/prop-qa-alpha/fnrh/settings", {
      method: "PATCH",
      headers: adminJsonHeaders,
      body: JSON.stringify({
        enabled: true,
        environment: "homologation",
        cadasturStatus: "regular",
        cadasturNumber: "CADASTUR-QA-001",
        cadasturExpiresAt: "2036-12-31",
        fnrhResponsibleName: "Responsavel FNRH QA",
        fnrhResponsibleEmail: "responsavel.fnrh@roomix.test",
        fnrhResponsiblePhone: "+55 11 99999-0000",
        fnrhResponsibleCpf: responsibleCpf,
        govResponsibleLinkStatus: "linked",
        apiKey: fnrhApiKey,
        apiUserIdentifier: "fnrh-api-user-qa",
        apiVersion: "v2",
        apiDocVersion: "2.3",
        operationMode: "automatic_integration",
        automaticSubmissionEnabled: true,
      }),
    }),
    200,
    "admin can alter FNRH settings",
  );
  assert.equal(adminSettings.settings.propertyId, "prop-qa-alpha");
  assert.equal(adminSettings.settings.environment, "homologation");
  assert.equal(adminSettings.settings.apiVersion, "v2");
  assert.equal(adminSettings.settings.apiDocVersion, "2.3");
  assert.equal(adminSettings.settings.operationMode, "automatic_integration");
  assert.equal(adminSettings.settings.automaticSubmissionEnabled, true);
  assert.equal(adminSettings.settings.credentialStatus, "saved");
  assert.equal(adminSettings.settings.cadasturExpiresAt, "2036-12-31");
  assert.equal(adminSettings.settings.hasApiKey, true);
  assert.equal(adminSettings.settings.apiKey, undefined, "API key must never be returned");
  assert.equal(adminSettings.settings.fnrhResponsibleCpfMasked, "***.***.***-00");
  assert(!JSON.stringify(adminSettings).includes(responsibleCpf), "full CPF must never return to frontend");
  assert(!JSON.stringify(adminSettings).includes(fnrhApiKey), "API key must never return to frontend");

  const ownerUpdate = await expectJson<{ settings: { cadasturNumber: string } }>(
    await api("/api/properties/prop-qa-alpha/fnrh/settings", {
      method: "PATCH",
      headers: ownerJsonHeaders,
      body: JSON.stringify({ cadasturNumber: "CADASTUR-QA-OWNER-001" }),
    }),
    200,
    "owner can alter own property FNRH settings",
  );
  assert.equal(ownerUpdate.settings.cadasturNumber, "CADASTUR-QA-OWNER-001");

  const adminBetaSettings = await api("/api/properties/prop-qa-beta/fnrh/settings", { headers: adminHeaders });
  await expectJson(adminBetaSettings, 403, "admin alpha cannot read beta FNRH settings");

  const productionPatch = await api("/api/properties/prop-qa-alpha/fnrh/settings", {
    method: "PATCH",
    headers: adminJsonHeaders,
    body: JSON.stringify({ environment: "production" }),
  });
  await expectJson(productionPatch, 403, "FNRH production remains blocked");

  const connectionTest = await expectJson<{
    result: {
      status: string;
      dryRun: true;
      settings: { credentialStatus: string };
      log: { action: string; responseSummary: { externalCall?: boolean } };
    };
  }>(
    await api("/api/properties/prop-qa-alpha/fnrh/test-connection", {
      method: "POST",
      headers: adminJsonHeaders,
      body: JSON.stringify({}),
    }),
    200,
    "homologation connection test is dry-run",
  );
  assert.equal(connectionTest.result.status, "success");
  assert.equal(connectionTest.result.dryRun, true);
  assert.equal(connectionTest.result.settings.credentialStatus, "valid");
  assert.equal(connectionTest.result.log.action, "connection_test");
  assert.equal(connectionTest.result.log.responseSummary.externalCall, false);

  const missingGuest = await expectJson<{ guest: { id: string } }>(
    await api("/api/properties/prop-qa-alpha/guests", {
      method: "POST",
      headers: adminJsonHeaders,
      body: JSON.stringify({
        fullName: "Hospede FNRH Sem Documento",
        email: "fnrh.missing@roomix.test",
        phone: "+55 11 99999-0000",
      }),
    }),
    201,
    "create guest missing FNRH data",
  );
  const missingReservation = await expectJson<{ reservation: { id: string } }>(
    await api("/api/properties/prop-qa-alpha/reservations", {
      method: "POST",
      headers: adminJsonHeaders,
      body: JSON.stringify({
        guestId: missingGuest.guest.id,
        roomId: "room-qa-alpha-102",
        roomTypeId: "rt-qa-alpha-standard",
        reservationCode: "QA-FNRH-MISSING",
        checkInDate: "2035-04-10",
        checkOutDate: "2035-04-12",
        status: "confirmed",
        source: "roomix_direct",
        adults: 1,
        children: 0,
        totalAmount: 300,
        paidAmount: 300,
        paymentStatus: "paid",
      }),
    }),
    201,
    "create reservation missing FNRH data",
  );
  const missingQueue = await expectJson<{
    result: {
      queued: boolean;
      dryRun: true;
      statusRecord: { status: string; missingFields: string[] };
      log: { errorMessage: string | null };
    };
  }>(
    await api(`/api/properties/prop-qa-alpha/reservations/${missingReservation.reservation.id}/fnrh/queue`, {
      method: "POST",
      headers: adminJsonHeaders,
      body: JSON.stringify({}),
    }),
    200,
    "queue missing data stays dry-run",
  );
  assert.equal(missingQueue.result.dryRun, true);
  assert.equal(missingQueue.result.queued, false);
  assert.equal(missingQueue.result.statusRecord.status, "pending_guest_data");
  assert(missingQueue.result.statusRecord.missingFields.includes("guest.document_number"));
  assert(
    missingQueue.result.log.errorMessage?.includes("Proxima acao") &&
      missingQueue.result.log.errorMessage.includes("documento"),
    "missing FNRH queue must explain the next human action",
  );

  const validQueue = await expectJson<{
    result: { queued: boolean; dryRun: true; statusRecord: { status: string }; log: { responseSummary: { realSubmission?: boolean } } };
  }>(
    await api("/api/properties/prop-qa-alpha/reservations/res-qa-alpha-101-confirmed/fnrh/queue", {
      method: "POST",
      headers: adminJsonHeaders,
      body: JSON.stringify({}),
    }),
    200,
    "queue valid reservation remains dry-run",
  );
  assert.equal(validQueue.result.dryRun, true);
  assert.equal(validQueue.result.queued, true);
  assert.equal(validQueue.result.statusRecord.status, "queued");
  assert.equal(validQueue.result.log.responseSummary.realSubmission, false);

  const viewerRetry = await api("/api/properties/prop-qa-alpha/reservations/res-qa-alpha-101-confirmed/fnrh/retry", {
    method: "POST",
    headers: viewerJsonHeaders,
    body: JSON.stringify({}),
  });
  await expectJson(viewerRetry, 403, "viewer cannot retry FNRH submission");

  const adminRetry = await expectJson<{
    result: { queued: boolean; dryRun: true; statusRecord: { status: string }; log: { id: string; responseSummary: { realSubmission?: boolean } } };
  }>(
    await api("/api/properties/prop-qa-alpha/reservations/res-qa-alpha-101-confirmed/fnrh/retry", {
      method: "POST",
      headers: adminJsonHeaders,
      body: JSON.stringify({}),
    }),
    200,
    "admin retry remains dry-run",
  );
  assert.equal(adminRetry.result.dryRun, true);
  assert.equal(adminRetry.result.queued, true);
  assert.equal(adminRetry.result.log.responseSummary.realSubmission, false);

  const monitor = await expectJson<{
    monitor: {
      rows: Array<{
        propertyId?: string;
        reservationId: string;
        status: string;
        latestLogId: string | null;
        retryScheduled: boolean;
        hasRequestResponse: boolean;
        message: string | null;
      }>;
      total: number;
      applicable: boolean;
      environment: string;
    };
  }>(
    await api("/api/properties/prop-qa-alpha/fnrh/monitor?dateFrom=2000-01-01&dateTo=2099-12-31&pageSize=50", {
      headers: adminHeaders,
    }),
    200,
    "list FNRH monitor",
  );
  assert.equal(monitor.monitor.environment, "homologation");
  assert.equal(monitor.monitor.applicable, true);
  assert(monitor.monitor.total >= 2, "monitor must include evaluated reservations");
  assert(
    monitor.monitor.rows.some((row) => row.reservationId === missingReservation.reservation.id && row.status === "pending_guest_data"),
    "monitor must include missing-data reservation",
  );
  assert(
    monitor.monitor.rows.some((row) => row.reservationId === "res-qa-alpha-101-confirmed" && row.status === "queued"),
    "monitor must include queued reservation",
  );
  const monitorJson = JSON.stringify(monitor);
  assert(!monitorJson.includes(fnrhApiKey), "monitor must not include API key");
  assert(!monitorJson.includes(responsibleCpf), "monitor must not include full responsible CPF");
  assert(!monitorJson.includes("12345678900"), "monitor must not include full document number");

  const queuedMonitor = await expectJson<{ monitor: { rows: Array<{ status: string }> } }>(
    await api("/api/properties/prop-qa-alpha/fnrh/monitor?status=queued", { headers: adminHeaders }),
    200,
    "monitor filter by queued status",
  );
  assert(queuedMonitor.monitor.rows.length >= 1, "queued filter must return queued rows");
  assert(queuedMonitor.monitor.rows.every((row) => row.status === "queued"), "queued filter must only return queued statuses");

  const pendingMonitor = await expectJson<{ monitor: { rows: Array<{ reservationId: string; status: string; message: string | null }> } }>(
    await api("/api/properties/prop-qa-alpha/fnrh/monitor?status=pending_guest_data", { headers: adminHeaders }),
    200,
    "monitor filter by pending data",
  );
  const pendingMissingRow = pendingMonitor.monitor.rows.find((row) => row.reservationId === missingReservation.reservation.id);
  assert(pendingMissingRow?.message, "pending filter must surface missing-data message");
  assert(
    pendingMissingRow.message.includes("Proxima acao") && pendingMissingRow.message.includes("documento"),
    "pending filter must surface actionable FNRH blockers",
  );

  const rescheduledMonitor = await expectJson<{ monitor: { rows: Array<{ reservationId: string; retryScheduled: boolean }> } }>(
    await api("/api/properties/prop-qa-alpha/fnrh/monitor?status=rescheduled", { headers: adminHeaders }),
    200,
    "monitor filter by rescheduled",
  );
  assert(
    rescheduledMonitor.monitor.rows.some((row) => row.reservationId === "res-qa-alpha-101-confirmed" && row.retryScheduled),
    "rescheduled filter must include retry row",
  );

  const viewerMonitor = await expectJson<{ monitor: { rows: Array<{ reservationId: string }> } }>(
    await api("/api/properties/prop-qa-alpha/fnrh/monitor", { headers: { cookie: viewer.cookie } }),
    200,
    "viewer can read FNRH monitor",
  );
  assert(viewerMonitor.monitor.rows.length >= 1, "viewer monitor read should return scoped rows");

  const betaMonitor = await api("/api/properties/prop-qa-beta/fnrh/monitor", { headers: adminHeaders });
  await expectJson(betaMonitor, 403, "admin alpha cannot read beta FNRH monitor");

  const detailLogId = monitor.monitor.rows.find((row) => row.latestLogId)?.latestLogId || adminRetry.result.log.id;
  const logDetail = await expectJson<{ log: Record<string, unknown> }>(
    await api(`/api/properties/prop-qa-alpha/fnrh/logs/${detailLogId}`, { headers: adminHeaders }),
    200,
    "FNRH log detail is available",
  );
  const detailJson = JSON.stringify(logDetail);
  assert(!detailJson.includes(fnrhApiKey), "log detail must not include API key");
  assert(!detailJson.includes(responsibleCpf), "log detail must not include full responsible CPF");
  assert(!detailJson.includes("12345678900"), "log detail must not include full document number");
  assert(logDetail.log.request && logDetail.log.response, "log detail must return sanitized request and response");

  const logs = await expectJson<{ logs: Array<Record<string, unknown>> }>(
    await api("/api/properties/prop-qa-alpha/fnrh/logs", { headers: adminHeaders }),
    200,
    "list FNRH logs",
  );
  assert(logs.logs.length >= 3, "FNRH actions must create logs");
  const logsJson = JSON.stringify(logs);
  assert(!logsJson.includes(fnrhApiKey), "logs must not include API key");
  assert(!logsJson.includes(responsibleCpf), "logs must not include full CPF");
  assert(!logsJson.includes("12345678900"), "logs must not include full document number");
  assert(logs.logs.every((log) => (log as any).propertyId === "prop-qa-alpha"), "logs must be property-scoped");

  const statuses = await expectJson<{ statuses: Array<{ propertyId: string; reservationId: string; status: string }> }>(
    await api("/api/properties/prop-qa-alpha/fnrh/reservations", { headers: adminHeaders }),
    200,
    "list FNRH reservation statuses",
  );
  assert(statuses.statuses.some((status) => status.reservationId === missingReservation.reservation.id && status.status === "pending_guest_data"));
  assert(statuses.statuses.some((status) => status.reservationId === "res-qa-alpha-101-confirmed" && status.status === "queued"));
  assert(statuses.statuses.every((status) => status.propertyId === "prop-qa-alpha"), "statuses must be property-scoped");

  console.log("FNRH Digital smoke passed");
} finally {
  await stopChild(appProcess);
  await removeTempDir(tempDir);
}
