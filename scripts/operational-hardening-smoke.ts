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
process.env.ROOMIX_AUTH_SECRET = "operational-hardening-secret-with-adequate-length";
process.env.ROOMIX_LOGIN_RATE_LIMIT_MAX = "100";
process.env.ROOMIX_SENSITIVE_RATE_LIMIT_MAX = "1000";
process.env.CHANNEL_MANAGER_MODE = "mock";
process.env.PAYMENT_GATEWAY_REAL_CONNECT_ENABLED = "false";
delete process.env.MERCADO_PAGO_CLIENT_ID;
delete process.env.MERCADO_PAGO_REDIRECT_URI;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-operational-hardening-"));
const databasePath = path.join(tempDir, "roomix.sqlite");
const password = "operational-hardening-password";
const seedHashSalt = "operational-hardening-salt";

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
      // Keep polling until the test server binds.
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
      if (attempt === 4) {
        const message = error instanceof Error ? error.message : String(error);
        console.warn(`[operational:hardening:test] Temporary cleanup skipped: ${message}`);
        return;
      }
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
    `${label}: expected JSON, got ${response.headers.get("content-type") || "missing"}`,
  );
  assert(!text.toLowerCase().includes("<!doctype html"), `${label}: API must not return SPA HTML`);
  return text ? JSON.parse(text) : ({} as T);
};

const assertNoSecrets = (value: unknown, label: string) => {
  const serialized = JSON.stringify(value);
  for (const forbidden of [
    "accessTokenEncrypted",
    "refreshTokenEncrypted",
    "publicKeyEncrypted",
    "mp-access-token",
    "infinite-secret",
  ]) {
    assert(!serialized.includes(forbidden), `${label}: response must not expose ${forbidden}.`);
  }
};

const verifyFrontendContracts = () => {
  const appSource = fs.readFileSync(path.join(root, "src", "App.tsx"), "utf8");
  const paymentSettings = fs.readFileSync(path.join(root, "src", "components", "PaymentGatewaySettings.tsx"), "utf8");

  for (const required of [
    "APP_ROUTE_STORAGE_KEY",
    "APP_VIEW_QUERY_PARAM",
    "APP_PROPERTY_QUERY_PARAM",
    "readPersistedRouteState().propertyId",
    "writePersistedRouteState(view, property.id)",
    "A propriedade salva não está disponível para este usuário",
    "O módulo salvo não está disponível para este usuário",
    "CommercialRequestApiError",
    "commercialRequestService.listForProperty(property.id)",
    "commercialRequestService.listPlatform()",
  ]) {
    assert(appSource.includes(required), `frontend contract should include ${required}`);
  }

  for (const forbidden of [
    'loadingBrand: "Roomix staging"',
    'subtitle: "Entre com uma conta de QA/staging para continuar."',
    'stagingEnvironmentNotice: "Ambiente staging',
    'mapRateSourceMock: "Mock local',
    'alert("Upgrade request sent successfully!")',
  ]) {
    assert(!appSource.includes(forbidden), `client-facing prototype text must be removed: ${forbidden}`);
  }

  for (const required of [
    "requestCommercialActivation",
    "activation_required",
    "PAYMENT_PRODUCTION_CONNECT_BLOCKED",
    "Solicitar upgrade",
    "Solicitar produ",
    "canSeeDiagnostics",
  ]) {
    assert(paymentSettings.includes(required), `payment settings contract should include ${required}`);
  }
};

let appProcess: ChildProcessWithoutNullStreams | null = null;

try {
  verifyFrontendContracts();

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
      PAYMENT_GATEWAY_REAL_CONNECT_ENABLED: "false",
      CHANNEL_MANAGER_MODE: "mock",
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
    const data = await expectJson<{ user: { id: string; securityRole: string; propertyIds: string[] } }>(
      response,
      200,
      `login ${email}`,
    );
    assert(setCookie, `login ${email} must set a session cookie`);
    return { cookie: setCookie.split(";")[0], user: data.user };
  };

  const owner = await login("owner@roomix.test");
  const viewer = await login("viewer.alpha@roomix.test");
  const superadmin = await login("superadmin@roomix.test");
  assert.equal(owner.user.securityRole, "TENANT_OWNER");
  assert.equal(viewer.user.securityRole, "VIEWER");
  assert.equal(superadmin.user.securityRole, "SUPER_ADMIN_ROOMIX");

  const ownerHeaders = { cookie: owner.cookie };
  const ownerJsonHeaders = { cookie: owner.cookie, "content-type": "application/json" };
  const viewerJsonHeaders = { cookie: viewer.cookie, "content-type": "application/json" };
  const superadminJsonHeaders = { cookie: superadmin.cookie, "content-type": "application/json" };

  const createRequestBody = {
    requestedModule: "integrated_payments",
    requestedPlan: "Evolution",
    message: "Ativar pagamentos integrados para esta propriedade.",
    sourcePage: "operational-hardening-smoke",
    tenantId: "forged-tenant",
    organizationId: "forged-org",
  };

  const created = await expectJson<{ request: any }>(
    await api("/api/properties/prop-qa-alpha/commercial-requests", {
      method: "POST",
      headers: ownerJsonHeaders,
      body: JSON.stringify(createRequestBody),
    }),
    201,
    "owner creates commercial request",
  );
  assert.equal(created.request.propertyId, "prop-qa-alpha");
  assert.equal(created.request.tenantId, "tenant-roomix-qa", "tenant must come from backend scope");
  assert.equal(created.request.organizationId, "org-roomix-qa", "organization must come from backend scope");
  assert.equal(created.request.status, "requested");
  assertNoSecrets(created, "commercial request create");

  const propertyRequests = await expectJson<{ requests: any[] }>(
    await api("/api/properties/prop-qa-alpha/commercial-requests", { headers: ownerHeaders }),
    200,
    "owner lists own commercial requests",
  );
  assert(propertyRequests.requests.some((request) => request.id === created.request.id), "owner should see own request");

  const notifications = await expectJson<{ notifications: any[] }>(
    await api("/api/properties/prop-qa-alpha/roomix-direct/notifications", { headers: ownerHeaders }),
    200,
    "owner lists property notifications",
  );
  assert(
    notifications.notifications.some(
      (notification) =>
        notification.eventType === "commercial.integrated_payments.requested" &&
        notification.propertyId === "prop-qa-alpha",
    ),
    `commercial request should create property-scoped platform notification. Got: ${JSON.stringify(notifications.notifications.slice(0, 5))}`,
  );
  assertNoSecrets(notifications, "commercial request notification");

  await expectJson(
    await api("/api/properties/prop-qa-beta/commercial-requests", { headers: ownerHeaders }),
    403,
    "owner cannot list other property requests",
  );

  await expectJson(
    await api("/api/properties/prop-qa-alpha/commercial-requests", {
      method: "POST",
      headers: viewerJsonHeaders,
      body: JSON.stringify(createRequestBody),
    }),
    403,
    "viewer cannot create commercial request",
  );

  await expectJson(
    await api("/api/platform/commercial-requests", { headers: ownerHeaders }),
    403,
    "owner cannot list platform commercial requests",
  );

  const platformRequests = await expectJson<{ requests: any[] }>(
    await api("/api/platform/commercial-requests", { headers: { cookie: superadmin.cookie } }),
    200,
    "superadmin lists platform commercial requests",
  );
  assert(platformRequests.requests.some((request) => request.id === created.request.id), "superadmin should see request");

  const updated = await expectJson<{ request: any }>(
    await api(`/api/platform/commercial-requests/${encodeURIComponent(created.request.id)}`, {
      method: "PATCH",
      headers: superadminJsonHeaders,
      body: JSON.stringify({ status: "in_review" }),
    }),
    200,
    "superadmin updates commercial request status",
  );
  assert.equal(updated.request.status, "in_review");

  const paymentActivation = await expectJson<{ status: string; code: string; provider: string; mode: string }>(
    await api("/api/properties/prop-qa-alpha/payment-gateways/mercado_pago/connect/start", {
      method: "POST",
      headers: superadminJsonHeaders,
      body: JSON.stringify({ mode: "production" }),
    }),
    202,
    "production payment connect without flag should request activation",
  );
  assert.equal(paymentActivation.status, "activation_required");
  assert.equal(paymentActivation.code, "PAYMENT_PRODUCTION_CONNECT_BLOCKED");
  assert.equal(paymentActivation.provider, "mercado_pago");
  assert.equal(paymentActivation.mode, "production");
  assertNoSecrets(paymentActivation, "payment activation response");

  console.log("Operational hardening smoke passed");
} finally {
  await stopChild(appProcess);
  await removeTempDir(tempDir);
}
