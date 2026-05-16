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
process.env.ROOMIX_AUTH_SECRET = "billing-smoke-secret-with-adequate-length";
process.env.ROOMIX_LOGIN_RATE_LIMIT_MAX = "100";
process.env.ROOMIX_SENSITIVE_RATE_LIMIT_MAX = "1000";
process.env.CHANNEL_MANAGER_MODE = "mock";
process.env.PAYMENT_GATEWAY_REAL_CONNECT_ENABLED = "false";
process.env.COMMUNICATION_AUTOMATION_WORKER_ENABLED = "false";
delete process.env.MERCADO_PAGO_CLIENT_ID;
delete process.env.MERCADO_PAGO_REDIRECT_URI;
delete process.env.INFINITEPAY_ACCESS_TOKEN;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-billing-smoke-"));
const databasePath = path.join(tempDir, "roomix.sqlite");
const password = "billing-smoke-password";
const seedHashSalt = "billing-smoke-salt";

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
        console.warn(`[billing:test] Temporary cleanup skipped: ${message}`);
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
  const serialized = JSON.stringify(value).toLowerCase();
  for (const forbidden of [
    "accesstokenencrypted",
    "refreshtokenencrypted",
    "publickeyencrypted",
    "secretsencrypted",
    "mercado_pago_client_secret",
    "infinitepay_access_token",
    "mp-access-token",
    "infinite-secret",
    "roomix_auth_secret",
  ]) {
    assert(!serialized.includes(forbidden), `${label}: response must not expose ${forbidden}.`);
  }
};

const verifyFrontendContracts = () => {
  const appSource = fs.readFileSync(path.join(root, "src", "App.tsx"), "utf8");
  const billingServicePath = path.join(root, "src", "services", "billingService.ts");
  const billingPanelPath = path.join(root, "src", "components", "BillingPlanPanel.tsx");
  assert(fs.existsSync(billingServicePath), "billingService.ts must exist");
  assert(fs.existsSync(billingPanelPath), "BillingPlanPanel.tsx must exist");

  const billingService = fs.readFileSync(billingServicePath, "utf8");
  const billingPanel = fs.readFileSync(billingPanelPath, "utf8");
  const paymentSettings = fs.readFileSync(path.join(root, "src", "components", "PaymentGatewaySettings.tsx"), "utf8");

  for (const required of [
    "<BillingPlanPanel",
    "billingService.getSummary",
    "billingService.listInvoices",
    "billingService.requestAddon",
  ]) {
    const source = required === "<BillingPlanPanel" ? appSource : billingPanel;
    assert(source.includes(required), `frontend billing contract should include ${required}`);
  }

  for (const required of [
    "/billing/summary",
    "/billing/invoices",
    "/billing/add-ons",
  ]) {
    assert(billingService.includes(required), `billing service should call ${required}`);
  }

  const disclaimer =
    "A Roomix não recebe, retém ou intermedia valores. Os pagamentos são processados pela conta conectada da própria propriedade.";
  assert(billingPanel.includes(disclaimer), "billing panel must show the required payment disclaimer");
  assert(paymentSettings.includes(disclaimer), "payment settings must keep the required payment disclaimer");
  assert(!appSource.includes("Roomix{\" \"}"), "plan tab should not keep the old Roomix OS hero");
  assert(!appSource.includes("usedCapacity: 18, // Mock usage"), "plan tab should not depend on mock usage stats");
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
      COMMUNICATION_AUTOMATION_WORKER_ENABLED: "false",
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
  const viewerHeaders = { cookie: viewer.cookie };
  const viewerJsonHeaders = { cookie: viewer.cookie, "content-type": "application/json" };
  const superadminHeaders = { cookie: superadmin.cookie };

  const summary = await expectJson<{ summary: any }>(
    await api("/api/properties/prop-qa-alpha/billing/summary", { headers: ownerHeaders }),
    200,
    "owner reads own billing summary",
  );
  assert.equal(summary.summary.propertyId, "prop-qa-alpha");
  assert.equal(summary.summary.tenantId, "tenant-roomix-qa");
  assert.equal(summary.summary.organizationId, "org-roomix-qa");
  assert.equal(summary.summary.plan.name, "Plano Growth");
  assert.equal(summary.summary.plan.source, "subscription");
  assert(["ativo", "teste", "pendente"].includes(summary.summary.plan.status), "plan status must be user-facing");
  assert(summary.summary.nextInvoice.status, "summary must expose next invoice preview state");
  assertNoSecrets(summary, "billing summary");

  const addons = await expectJson<{ addOns: any[] }>(
    await api("/api/properties/prop-qa-alpha/billing/add-ons", { headers: ownerHeaders }),
    200,
    "owner reads own billing add-ons",
  );
  const integratedPayments = addons.addOns.find((addon) => addon.id === "integrated_payments");
  assert(integratedPayments, "integrated payments add-on must be present");
  assert(
    ["not_contracted", "requested", "in_review", "active", "blocked_by_plan", "preparing"].includes(integratedPayments.status),
    `unexpected integrated payments status: ${integratedPayments?.status}`,
  );
  assertNoSecrets(addons, "billing add-ons");

  const invoices = await expectJson<{ invoices: any[] }>(
    await api("/api/properties/prop-qa-alpha/billing/invoices", { headers: ownerHeaders }),
    200,
    "owner reads own billing invoices",
  );
  assert(invoices.invoices.length >= 1, "QA alpha should have a seed invoice");
  assert(invoices.invoices.every((invoice) => invoice.propertyId === "prop-qa-alpha"), "invoices must be property-scoped");
  const qaInvoice = invoices.invoices.find((invoice) => invoice.invoiceNumber === "QA-ALPHA-2026-001");
  assert(qaInvoice, "QA alpha seed invoice should be returned");
  assert.equal(qaInvoice.actions.downloadAvailable, false, "missing PDF must not expose an enabled download action");
  assertNoSecrets(invoices, "billing invoice list");

  const invoiceDetail = await expectJson<{ invoice: any }>(
    await api(`/api/properties/prop-qa-alpha/billing/invoices/${encodeURIComponent(qaInvoice.id)}`, { headers: ownerHeaders }),
    200,
    "owner reads own billing invoice detail",
  );
  assert.equal(invoiceDetail.invoice.id, qaInvoice.id);
  assert.equal(invoiceDetail.invoice.propertyId, "prop-qa-alpha");
  assertNoSecrets(invoiceDetail, "billing invoice detail");

  await expectJson(
    await api("/api/properties/prop-qa-beta/billing/summary", { headers: viewerHeaders }),
    403,
    "viewer cannot read another property billing summary",
  );

  const viewerSummary = await expectJson<{ summary: any }>(
    await api("/api/properties/prop-qa-alpha/billing/summary", { headers: viewerHeaders }),
    200,
    "viewer reads allowed property billing summary",
  );
  assert.equal(viewerSummary.summary.propertyId, "prop-qa-alpha");

  await expectJson(
    await api("/api/properties/prop-qa-alpha/billing/add-ons/integrated_payments/request", {
      method: "POST",
      headers: viewerJsonHeaders,
      body: JSON.stringify({ tenantId: "forged", organizationId: "forged" }),
    }),
    403,
    "viewer cannot request billing add-ons",
  );

  const requestResult = await expectJson<{ request: any; addOn: any }>(
    await api("/api/properties/prop-qa-alpha/billing/add-ons/integrated_payments/request", {
      method: "POST",
      headers: ownerJsonHeaders,
      body: JSON.stringify({ tenantId: "forged-tenant", organizationId: "forged-org" }),
    }),
    201,
    "owner requests integrated payments add-on",
  );
  assert.equal(requestResult.request.propertyId, "prop-qa-alpha");
  assert.equal(requestResult.request.tenantId, "tenant-roomix-qa", "tenant must come from backend scope");
  assert.equal(requestResult.request.organizationId, "org-roomix-qa", "organization must come from backend scope");
  assert.equal(requestResult.request.requestedModule, "integrated_payments");
  assert(["requested", "in_review"].includes(requestResult.addOn.status), "add-on should reflect commercial request state");
  assertNoSecrets(requestResult, "billing add-on request");

  const propertyRequests = await expectJson<{ requests: any[] }>(
    await api("/api/properties/prop-qa-alpha/commercial-requests", { headers: ownerHeaders }),
    200,
    "owner lists commercial requests after add-on request",
  );
  assert(
    propertyRequests.requests.some((request) => request.id === requestResult.request.id),
    "integrated payments request should be persisted as commercial_request",
  );

  const superadminBeta = await expectJson<{ summary: any }>(
    await api("/api/properties/prop-qa-beta/billing/summary", { headers: superadminHeaders }),
    200,
    "superadmin diagnoses beta billing summary",
  );
  assert.equal(superadminBeta.summary.propertyId, "prop-qa-beta");
  assertNoSecrets(superadminBeta, "superadmin billing summary");

  const paymentStartResponse = await api("/api/properties/prop-qa-alpha/payment-gateways/mercado_pago/connect/start", {
      method: "POST",
      headers: ownerJsonHeaders,
      body: JSON.stringify({ mode: "production" }),
    });
  assert(
    paymentStartResponse.status === 202 || paymentStartResponse.status === 403,
    `real payment gateway remains blocked: expected 202 or 403, got ${paymentStartResponse.status}. Body: ${await paymentStartResponse.clone().text()}`,
  );
  const paymentStart = await expectJson<{ status?: string; code?: string; error?: string }>(
    paymentStartResponse,
    paymentStartResponse.status,
    "real payment gateway remains blocked",
  );
  assert(
    paymentStart.code === "PAYMENT_PRODUCTION_CONNECT_BLOCKED" ||
      paymentStart.error === "PAYMENT_GATEWAYS_NOT_ENABLED",
    `unexpected payment block response: ${JSON.stringify(paymentStart)}`,
  );
  assertNoSecrets(paymentStart, "payment gateway activation response");
} finally {
  await stopChild(appProcess);
  await removeTempDir(tempDir);
}
