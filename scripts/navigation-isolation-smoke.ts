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
process.env.ROOMIX_AUTH_SECRET = "navigation-isolation-smoke-secret-with-adequate-length";
process.env.ROOMIX_LOGIN_RATE_LIMIT_MAX = "100";
process.env.ROOMIX_SENSITIVE_RATE_LIMIT_MAX = "1000";
process.env.CHANNEL_MANAGER_MODE = "mock";
process.env.ROOMIX_CHANNEL_MANAGER_CONFIGURED_PROPERTY_IDS = "prop-qa-alpha";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-navigation-isolation-"));
const databasePath = path.join(tempDir, "roomix.sqlite");
const password = "navigation-isolation-password";
const seedHashSalt = "navigation-isolation-salt";

process.env.DATABASE_URL = `file:${databasePath}`;
process.env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH = `scrypt:${seedHashSalt}:${crypto
  .scryptSync(password, seedHashSalt, 64)
  .toString("hex")}`;

type LoginSession = {
  cookie: string;
  user: {
    id: string;
    role?: string;
    securityRole?: string;
    propertyIds?: string[];
    activePropertyId?: string;
  };
};

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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

const removeTempDir = async (target: string) => {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      fs.rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      return;
    } catch (error) {
      if (attempt === 5) {
        const message = error instanceof Error ? error.message : String(error);
        console.warn(`[navigation:isolation:test] Temporary cleanup skipped: ${message}`);
        return;
      }
      await delay(150 + attempt * 100);
    }
  }
};

const getFreePort = async () => {
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return address.port;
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
  assert(!text.toLowerCase().includes("<!doctype html"), `${label}: /api must not fall through to SPA HTML`);
  return text ? JSON.parse(text) : ({} as T);
};

const assertNoPaymentSecrets = (value: unknown, label: string) => {
  const serialized = JSON.stringify(value);
  for (const forbidden of [
    "accessTokenEncrypted",
    "refreshTokenEncrypted",
    "publicKeyEncrypted",
    "secretsEncrypted",
    "mp-access-token-smoke",
    "infinite-secret-smoke",
    "api_key_smoke",
  ]) {
    assert(!serialized.includes(forbidden), `${label}: response must not expose ${forbidden}.`);
  }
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

const sourceBetween = (source: string, start: string, end: string) => {
  const startIndex = source.indexOf(start);
  const endIndex = source.indexOf(end, startIndex + start.length);
  assert(startIndex >= 0, `Missing source marker: ${start}`);
  assert(endIndex > startIndex, `Missing source end marker: ${end}`);
  return source.slice(startIndex, endIndex);
};

const extractPlanBlock = (source: string, plan: string) => {
  const marker = `${plan}:`;
  const markerIndex = source.indexOf(marker);
  assert(markerIndex >= 0, `Missing module entitlement marker for ${plan}`);
  const openIndex = source.indexOf("[", markerIndex);
  assert(openIndex > markerIndex, `Missing module entitlement array for ${plan}`);
  let depth = 0;
  for (let index = openIndex; index < source.length; index += 1) {
    const char = source[index];
    if (char === "[") depth += 1;
    if (char === "]") {
      depth -= 1;
      if (depth === 0) return source.slice(openIndex + 1, index);
    }
  }
  throw new Error(`Unclosed module entitlement array for ${plan}`);
};

const assertIncludes = (text: string, needle: string, label: string) =>
  assert(text.includes(needle), `${label}: expected to include ${needle}`);

const assertExcludes = (text: string, needle: string, label: string) =>
  assert(!text.includes(needle), `${label}: expected not to include ${needle}`);

const verifyFrontendContracts = () => {
  const appSource = fs.readFileSync(path.join(root, "src", "App.tsx"), "utf8");
  const bookingEngineService = fs.readFileSync(path.join(root, "src", "services", "bookingEngineService.ts"), "utf8");
  const roomixAgentsService = fs.readFileSync(path.join(root, "src", "services", "roomixAgentsService.ts"), "utf8");
  const romixChannelService = fs.readFileSync(path.join(root, "src", "services", "romixChannelService.ts"), "utf8");
  const ratesApiService = fs.readFileSync(path.join(root, "src", "services", "ratesApiService.ts"), "utf8");
  const bookingEngineView = fs.readFileSync(path.join(root, "src", "components", "BookingEngineAdminView.tsx"), "utf8");

  const coreBlock = sourceBetween(appSource, "const CORE_REQUIRED_MODULES", "const MODULE_ENTITLEMENTS");
  for (const coreModule of ["map", "list", "rates", "reports", "setup", "full-reservation", "checkin-queue", "booking-engine"]) {
    assertIncludes(coreBlock, `"${coreModule}"`, "core modules");
  }

  const entitlementBlock = sourceBetween(appSource, "const MODULE_ENTITLEMENTS", "const PLAN_FEATURE_LIMITS");
  const starterBlock = extractPlanBlock(entitlementBlock, "Starter");
  const growthBlock = extractPlanBlock(entitlementBlock, "Growth");
  const evolutionBlock = extractPlanBlock(entitlementBlock, "Evolution");
  const enterpriseBlock = extractPlanBlock(entitlementBlock, "Enterprise");

  assertIncludes(starterBlock, '"messages"', "Starter modules");
  assertIncludes(starterBlock, '"housekeeping"', "Starter modules");
  for (const blocked of ['"integrations"', '"roomix-agents"', '"platform-admin"', '"inventory"', '"finance"']) {
    assertExcludes(starterBlock, blocked, "Starter modules");
  }

  assertIncludes(growthBlock, '"dashboard"', "Growth modules");
  assertIncludes(growthBlock, '"crm"', "Growth modules");
  assertIncludes(growthBlock, '"inventory"', "Growth modules");
  assertExcludes(growthBlock, '"integrations"', "Growth modules");
  assertExcludes(growthBlock, '"roomix-agents"', "Growth modules");

  assertIncludes(evolutionBlock, '"inventory"', "Evolution modules");
  assertIncludes(evolutionBlock, '"finance"', "Evolution modules");
  assertExcludes(evolutionBlock, '"integrations"', "Evolution modules");
  assertExcludes(evolutionBlock, '"roomix-agents"', "Evolution modules");

  assertIncludes(enterpriseBlock, '"integrations"', "Enterprise modules");
  assertExcludes(enterpriseBlock, '"roomix-agents"', "Enterprise modules");

  assertIncludes(
    appSource,
    'const INTERNAL_ONLY_MODULES = new Set<View>(["platform-admin", "agent-center", "roomix-agents"])',
    "internal-only modules",
  );
  assertIncludes(appSource, 'const canUseInternalRoomixModules = (user: Pick<StaffUser, "role">)', "internal role gate");
  assertIncludes(appSource, 'user.role === "SUPER_ADMIN" || user.role === "SUPER_ADMIN_ROOMIX"', "internal role gate");
  assertIncludes(appSource, 'filter((view) => !INTERNAL_ONLY_MODULES.has(view))', "customer-safe view filter");
  assertIncludes(appSource, "const fallbackView = allowedViews.includes(\"map\") ? \"map\" : getDefaultViewForUser(currentUser, property)", "stale internal view guard");
  assertIncludes(appSource, "writePersistedRouteState(view, property.id)", "route refresh persistence");
  assertIncludes(appSource, "readPersistedRouteState().propertyId", "active property refresh persistence");

  const authLoadingIndex = appSource.indexOf('if (authStatus === "checking")');
  const unauthenticatedIndex = appSource.indexOf('if (authStatus === "unauthenticated")');
  const shellIndex = appSource.indexOf("<Sidebar");
  assert(authLoadingIndex > 0 && authLoadingIndex < unauthenticatedIndex && unauthenticatedIndex < shellIndex, "Frontend must render loading/login before shell modules.");
  assertIncludes(appSource, 'window.addEventListener("roomix:auth-required"', "401 auth event listener");
  assertIncludes(appSource, 'setAuthStatus("unauthenticated")', "401 auth event listener");
  assertIncludes(appSource, "isInventoryAccessError(error)", "401/403 property list fallback guard");
  assertIncludes(appSource, "throw error;", "401/403 property list fallback guard");
  assertIncludes(appSource, 'throw new Error("NO_BACKEND_SCOPED_PROPERTY")', "missing backend property guard");

  assertIncludes(appSource, "setRoomTypes([]);", "property switch inventory reset");
  assertIncludes(appSource, "setRooms([]);", "property switch inventory reset");
  assertIncludes(appSource, "const SecureModuleLoader", "secure module loader");
  assertIncludes(appSource, "states={[inventoryDataState, reservationDataState]}", "module render must wait for scoped property data");
  assertIncludes(appSource, "ratesWorkspace.propertyId === property.id", "rates workspace property guard");
  assertIncludes(appSource, 'fallback: "none"', "rates must not render mock fallback for active property validation");
  assertIncludes(appSource, "mapRatePropertyId === property.id", "map rate property guard");
  assertIncludes(appSource, "MESSAGE_TEMPLATE_STORAGE_KEY", "message template property scope");
  assertIncludes(appSource, "getMessageTemplatesForProperty", "message template property scope");
  assertIncludes(appSource, "getAutomationRulesForProperty", "message automation property scope");
  assertIncludes(appSource, "getDeliveryLogsForProperty", "message delivery log property scope");
  assertIncludes(appSource, 'status: "paid" | "in-house" | "checked_out"', "checkout booking status");
  assertIncludes(appSource, "finalizeCheckOutForBooking", "operational checkout action");
  assertIncludes(appSource, 'status: "checked_out"', "checkout must keep operational status separate");
  assertIncludes(appSource, 'status: "dirty"', "checkout must mark the unit for cleaning");
  assertIncludes(appSource, "housekeepingApiService.createTask", "checkout must create persistent housekeeping task");
  assertIncludes(appSource, "housekeepingApiService.completeTask", "housekeeping must complete backend tasks");
  assertIncludes(appSource, "reservation_map_checkout_completed", "checkout audit event");
  assertIncludes(appSource, "PaymentGatewaySettings", "payment gateway settings UI");
  assertIncludes(appSource, "paymentGatewaysEnabled", "payment gateway plan gating UI");

  assertIncludes(bookingEngineService, 'credentials: "include"', "Roomix Direct client credentials");
  assertIncludes(bookingEngineService, "BookingEngineApiError", "Roomix Direct must surface protected API errors");
  assertIncludes(bookingEngineService, 'new CustomEvent("roomix:auth-required"', "Roomix Direct 401 event");
  assertIncludes(roomixAgentsService, 'credentials: "include"', "Roomix Agents client credentials");
  assertIncludes(roomixAgentsService, 'new CustomEvent("roomix:auth-required"', "Roomix Agents 401 event");
  assertIncludes(romixChannelService, 'credentials: init.credentials ?? "include"', "Roomix Channel requestJson client credentials");
  assertIncludes(romixChannelService, "encodeURIComponent(propertyId)", "Roomix Channel propertyId URL encoding");
  assertIncludes(ratesApiService, "isRatesMockFallbackAllowed", "Rates mock fallback environment guard");
  assertIncludes(ratesApiService, "await assertJsonResponse(response);", "Rates API errors must stay JSON before fallback");
  assertIncludes(bookingEngineView, "ensurePropertyReady", "Roomix Direct property materialization guard");
};

let appProcess: ChildProcessWithoutNullStreams | null = null;

try {
  verifyFrontendContracts();

  const { openRoomixDatabase } = await import("../server/db/database.ts");
  const { runMigrations } = await import("../server/db/migrate.ts");
  const { seedQaFoundation } = await import("./db-seed.ts");
  const {
    canUsePaymentGatewaysForPlan,
    canUseRoomixDirectAdvancedIntegrationsForPlan,
  } = await import("../server/planGates.ts");

  const emptyEnv = {} as NodeJS.ProcessEnv;
  assert.equal(canUsePaymentGatewaysForPlan("prop-plan-starter", "Starter", emptyEnv), false, "Starter must not pass payment gateway plan gate.");
  assert.equal(canUsePaymentGatewaysForPlan("prop-plan-growth", "Growth", emptyEnv), false, "Growth must not pass payment gateway plan gate by default.");
  assert.equal(canUsePaymentGatewaysForPlan("prop-plan-evolution", "Evolution", emptyEnv), true, "Evolution must pass payment gateway plan gate.");
  assert.equal(canUsePaymentGatewaysForPlan("prop-plan-enterprise", "Enterprise", emptyEnv), true, "Enterprise must pass payment gateway plan gate.");
  assert.equal(
    canUsePaymentGatewaysForPlan("prop-plan-growth", "Growth", {
      ROOMIX_PAYMENT_GATEWAYS_ENABLED_PROPERTY_IDS: "prop-plan-growth",
    } as NodeJS.ProcessEnv),
    true,
    "Explicit property unlock must pass payment gateway plan gate.",
  );
  assert.equal(
    canUseRoomixDirectAdvancedIntegrationsForPlan("prop-plan-starter", "Starter", emptyEnv),
    false,
    "Starter must not pass Roomix Direct advanced integration gate.",
  );
  assert.equal(
    canUseRoomixDirectAdvancedIntegrationsForPlan("prop-plan-growth", "Growth", emptyEnv),
    true,
    "Growth must pass Roomix Direct advanced integration gate.",
  );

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
      CHANNEL_MANAGER_MODE: "mock",
      ROOMIX_AUTH_SECRET: process.env.ROOMIX_AUTH_SECRET || "",
      ROOMIX_AUTH_DEFAULT_PASSWORD_HASH: process.env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH || "",
      ROOMIX_CHANNEL_MANAGER_CONFIGURED_PROPERTY_IDS: "prop-qa-alpha",
      PAYMENT_WEBHOOK_SECRET: "payment-smoke-secret",
      MERCADO_PAGO_WEBHOOK_SECRET: "payment-smoke-secret",
      APP_URL: appBaseUrl,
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

  const login = async (email: string): Promise<LoginSession> => {
    const response = await api("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const setCookie = getSetCookie(response.headers);
    const data = await expectJson<{ user: LoginSession["user"] }>(response, 200, `login ${email}`);
    assert(setCookie, `login ${email} must set a session cookie`);
    return { cookie: setCookie.split(";")[0], user: data.user };
  };

  const get = async <T = any>(session: LoginSession, pathName: string, status = 200, label = pathName) =>
    expectJson<T>(await api(pathName, { headers: { cookie: session.cookie } }), status, label);

  const post = async <T = any>(
    session: LoginSession,
    pathName: string,
    payload: Record<string, unknown>,
    status = 200,
    label = pathName,
  ) =>
    expectJson<T>(
      await api(pathName, {
        method: "POST",
        headers: { cookie: session.cookie, "content-type": "application/json" },
        body: JSON.stringify(payload),
      }),
      status,
      label,
    );

  const patch = async <T = any>(
    session: LoginSession,
    pathName: string,
    payload: Record<string, unknown>,
    status = 200,
    label = pathName,
  ) =>
    expectJson<T>(
      await api(pathName, {
        method: "PATCH",
        headers: { cookie: session.cookie, "content-type": "application/json" },
        body: JSON.stringify(payload),
      }),
      status,
      label,
    );

  await expectJson(await api("/api/properties/prop-qa-alpha/booking-engine/settings"), 401, "unauthenticated Roomix Direct");

  const superadmin = await login("superadmin@roomix.test");
  assert.equal(superadmin.user.securityRole || superadmin.user.role, "SUPER_ADMIN_ROOMIX");
  const missingApi = await expectJson<{ error: string }>(
    await api("/api/navigation-isolation/not-found", { headers: { cookie: superadmin.cookie } }),
    404,
    "missing api route",
  );
  assert.equal(missingApi.error, "API_ROUTE_NOT_FOUND", "Missing /api route must return JSON API_ROUTE_NOT_FOUND.");
  const superadminMe = await get<{ user: { propertyIds: string[] } }>(superadmin, "/api/auth/me", 200, "superadmin /me");
  for (const propertyId of ["prop-qa-alpha", "prop-qa-beta", "prop-qa-starter"]) {
    assert(superadminMe.user.propertyIds.includes(propertyId), `Superadmin /me must include ${propertyId}`);
  }
  await get(superadmin, "/api/properties/prop-qa-alpha/roomix-agents", 200, "superadmin Roomix Agents");

  const owner = await login("owner@roomix.test");
  assert.equal(owner.user.securityRole || owner.user.role, "TENANT_OWNER");
  const ownerMe = await get<{ user: { propertyIds: string[] } }>(owner, "/api/auth/me", 200, "owner /me");
  assert.deepEqual(ownerMe.user.propertyIds, ["prop-qa-alpha"], "Owner /me must expose only own property.");
  const ownerProperties = await get<{ properties: Array<{ id: string }> }>(owner, "/api/properties", 200, "owner properties");
  assert.deepEqual(ownerProperties.properties.map((property) => property.id), ["prop-qa-alpha"], "Owner property list must be scoped.");
  await get(owner, "/api/properties/prop-qa-alpha/booking-engine/settings", 200, "owner own Roomix Direct");
  const ownerBetaDirect = await get<{ error: string }>(owner, "/api/properties/prop-qa-beta/booking-engine/settings", 403, "owner beta Roomix Direct");
  assert.equal(ownerBetaDirect.error, "PROPERTY_FORBIDDEN", "Owner must not access beta Roomix Direct.");
  const ownerAgents = await get<{ error: string }>(owner, "/api/properties/prop-qa-alpha/roomix-agents", 403, "owner Roomix Agents");
  assert.equal(ownerAgents.error, "SUPERADMIN_REQUIRED", "Owner must not access Roomix Agents.");
  const ownerGrowthPaymentGateways = await get<{ error: string }>(
    owner,
    "/api/properties/prop-qa-alpha/payment-gateways",
    403,
    "owner Growth payment gateways blocked",
  );
  assert.equal(
    ownerGrowthPaymentGateways.error,
    "PAYMENT_GATEWAYS_NOT_ENABLED",
    "Payment gateways must be plan-gated for non Evolution/Enterprise owners.",
  );
  const ownerGrowthGatewayConnect = await post<{ error: string }>(
    owner,
    "/api/properties/prop-qa-alpha/payment-gateways/mercado_pago/connect/start",
    { mode: "sandbox" },
    403,
    "owner Growth cannot connect payment gateway via API",
  );
  assert.equal(ownerGrowthGatewayConnect.error, "PAYMENT_GATEWAYS_NOT_ENABLED", "Growth gateway connect must be blocked by backend plan gate.");
  const ownerGrowthGatewayPayment = await post<{ error: string }>(
    owner,
    "/api/properties/prop-qa-alpha/direct-booking/payment",
    { reservationId: "res-qa-alpha-101-confirmed", provider: "mercado_pago", amount: 100 },
    403,
    "owner Growth cannot create gateway payment via API",
  );
  assert.equal(ownerGrowthGatewayPayment.error, "PAYMENT_GATEWAYS_NOT_ENABLED", "Growth gateway payment must be blocked before checkout creation.");
  const ownerPaymentDiagnostics = await get<{ error: string }>(
    owner,
    "/api/payments/diagnostics/prop-qa-alpha/webhooks",
    403,
    "owner payment diagnostics blocked",
  );
  assert.equal(ownerPaymentDiagnostics.error, "FORBIDDEN", "Payment diagnostics must stay superadmin/audit only.");
  const ownerAuditLogs = await get<{ error: string }>(
    owner,
    "/api/properties/prop-qa-alpha/audit-logs",
    403,
    "owner audit logs blocked",
  );
  assert.equal(ownerAuditLogs.error, "FORBIDDEN", "Persistent audit logs must stay superadmin-only.");

  const mpConnectionStart = await post<{
    status: string;
    provider: string;
    connection: {
      provider: string;
      status: string;
      mode: string;
      hasAccessToken: boolean;
      accessTokenEncrypted?: string;
    };
  }>(
    superadmin,
    "/api/properties/prop-qa-alpha/payment-gateways/mercado_pago/connect/start",
    { mode: "sandbox" },
    200,
    "superadmin connects Mercado Pago sandbox",
  );
  assert.equal(mpConnectionStart.status, "connected", "Mercado Pago sandbox should connect in local smoke mode.");
  assert.equal(mpConnectionStart.connection.provider, "mercado_pago");
  assert.equal(mpConnectionStart.connection.hasAccessToken, false, "Sandbox fallback must not invent Mercado Pago tokens.");
  assertNoPaymentSecrets(mpConnectionStart, "Mercado Pago connect response");

  const infiniteConnection = await post<{
    connection: {
      provider: string;
      status: string;
      externalAccountId: string | null;
      hasAccessToken: boolean;
      accessTokenEncrypted?: string;
    };
  }>(
    superadmin,
    "/api/properties/prop-qa-alpha/payment-gateways/infinitepay/connect",
    {
      mode: "sandbox",
      handle: "qa-alpha-smoke",
      accessToken: "infinite-secret-smoke",
      apiKey: "api_key_smoke",
      tenantId: "tenant-forged",
      organizationId: "org-forged",
    },
    200,
    "superadmin configures InfinitePay manually",
  );
  assert.equal(infiniteConnection.connection.provider, "infinitepay");
  assert.equal(infiniteConnection.connection.status, "connected");
  assert.equal(infiniteConnection.connection.externalAccountId, "qa-alpha-smoke");
  assert.equal(infiniteConnection.connection.hasAccessToken, true, "InfinitePay token should be encrypted server-side and exposed only as a flag.");
  assertNoPaymentSecrets(infiniteConnection, "InfinitePay connect response");

  const gatewayList = await get<{ connections: Array<{ provider: string; propertyId: string; hasAccessToken: boolean }> }>(
    superadmin,
    "/api/properties/prop-qa-alpha/payment-gateways",
    200,
    "superadmin lists payment gateways",
  );
  assert(
    gatewayList.connections.some((connection) => connection.provider === "mercado_pago" && connection.propertyId === "prop-qa-alpha"),
    "Mercado Pago connection must be listed for Alpha only.",
  );
  assert(
    gatewayList.connections.some((connection) => connection.provider === "infinitepay" && connection.propertyId === "prop-qa-alpha" && connection.hasAccessToken),
    "InfinitePay connection must show token flag without exposing the token.",
  );
  assertNoPaymentSecrets(gatewayList, "Payment gateway list response");

  const alphaAuditLogs = await get<{
    events: Array<{ propertyId?: string; action: string; metadata?: Record<string, unknown> }>;
  }>(
    superadmin,
    "/api/properties/prop-qa-alpha/audit-logs?limit=200",
    200,
    "superadmin reads persistent Alpha audit logs",
  );
  assert(alphaAuditLogs.events.length > 0, "Persistent audit endpoint must return Alpha events.");
  assert(
    alphaAuditLogs.events.every((event) => event.propertyId === "prop-qa-alpha"),
    "Persistent audit endpoint must stay property-scoped.",
  );
  assert(
    alphaAuditLogs.events.some((event) => event.action === "authorization_denied" || event.action === "payment_gateways_plan_denied"),
    "Persistent audit logs must include relevant 403/plan-gate events.",
  );
  assertNoPaymentSecrets(alphaAuditLogs, "Persistent audit log response");

  const outboxBeforeDirect = await expectJson<{ outbox?: { total: number } }>(
    await api("/api/health"),
    200,
    "health before Roomix Direct operational reservation",
  );
  const directAvailability = await get<{
    availability: {
      propertyId: string;
      status: string;
      nights: number;
      roomTypes: Array<{
        roomTypeId: string;
        propertyId?: string;
        isAvailable: boolean;
        availableUnitCount: number;
        totalPrice: number | null;
        availableUnits: Array<{ roomId: string }>;
      }>;
    };
  }>(
    superadmin,
    "/api/properties/prop-qa-alpha/roomix-direct/availability?checkIn=2026-06-10&checkOut=2026-06-12&adults=2&children=0",
    200,
    "Roomix Direct real availability",
  );
  assert.equal(directAvailability.availability.propertyId, "prop-qa-alpha");
  assert.equal(directAvailability.availability.nights, 2);
  const standardAvailability = directAvailability.availability.roomTypes.find((item) => item.roomTypeId === "rt-qa-alpha-standard");
  assert(standardAvailability, "Roomix Direct availability must include real Alpha standard room type.");
  assert.equal(standardAvailability?.isAvailable, true, "Alpha standard room type should be available with configured rates.");
  assert(standardAvailability?.availableUnits.some((unit) => unit.roomId === "room-qa-alpha-102"), "Availability must expose real free unit 102.");
  assert(Number(standardAvailability?.totalPrice || 0) > 0, "Roomix Direct availability must use real rate calendar totals.");

  const noRateAvailability = await get<{
    availability: {
      roomTypes: Array<{ roomTypeId: string; isAvailable: boolean; totalPrice: number | null; unavailableReason: string | null }>;
    };
  }>(
    superadmin,
    "/api/properties/prop-qa-alpha/roomix-direct/availability?checkIn=2030-01-10&checkOut=2030-01-12&adults=2&children=0",
    200,
    "Roomix Direct availability without configured rate",
  );
  const noRateStandard = noRateAvailability.availability.roomTypes.find((item) => item.roomTypeId === "rt-qa-alpha-standard");
  assert(noRateStandard, "Roomix Direct no-rate check must keep the real room type in the response.");
  assert.equal(noRateStandard?.isAvailable, false, "Roomix Direct must not sell a period without configured rate.");
  assert.equal(noRateStandard?.totalPrice, null, "Roomix Direct must not invent a price when rate is missing.");
  assert(
    noRateStandard?.unavailableReason?.includes("Tarifa"),
    "Roomix Direct must explain that the period has no configured rate.",
  );

  const minNightAvailability = await get<{
    availability: {
      roomTypes: Array<{ roomTypeId: string; isAvailable: boolean; minNights: number; unavailableReason: string | null }>;
    };
  }>(
    superadmin,
    "/api/properties/prop-qa-alpha/roomix-direct/availability?checkIn=2026-09-03&checkOut=2026-09-05&adults=2&children=0",
    200,
    "Roomix Direct minimum nights restriction",
  );
  const minNightStandard = minNightAvailability.availability.roomTypes.find((item) => item.roomTypeId === "rt-qa-alpha-standard");
  assert(minNightStandard, "Roomix Direct min-night check must keep the real room type in the response.");
  assert.equal(minNightStandard?.isAvailable, false, "Roomix Direct must not sell below the configured minimum nights.");
  assert(Number(minNightStandard?.minNights || 0) >= 3, "Roomix Direct must expose the minimum nights restriction.");
  assert(
    minNightStandard?.unavailableReason?.includes("Minimo"),
    "Roomix Direct must explain the minimum nights restriction.",
  );

  await patch(
    superadmin,
    "/api/properties/prop-qa-alpha/rooms/room-qa-alpha-101",
    { housekeepingStatus: "dirty" },
    200,
    "mark alpha room 101 dirty for Direct availability",
  );
  const dirtyAvailability = await get<{
    availability: {
      roomTypes: Array<{ roomTypeId: string; isAvailable: boolean; availableUnits: Array<{ roomId: string }>; warnings: string[] }>;
    };
  }>(
    superadmin,
    "/api/properties/prop-qa-alpha/roomix-direct/availability?checkIn=2026-06-18&checkOut=2026-06-20&adults=2&children=0",
    200,
    "Roomix Direct excludes dirty units",
  );
  const dirtyStandard = dirtyAvailability.availability.roomTypes.find((item) => item.roomTypeId === "rt-qa-alpha-standard");
  assert(dirtyStandard, "Roomix Direct dirty-unit check must keep the real room type in the response.");
  assert.equal(dirtyStandard?.isAvailable, true, "A room type can stay sellable when another clean unit exists.");
  assert(
    !dirtyStandard?.availableUnits.some((unit) => unit.roomId === "room-qa-alpha-101"),
    "Roomix Direct must not offer dirty units.",
  );
  assert(
    dirtyStandard?.availableUnits.some((unit) => unit.roomId === "room-qa-alpha-102"),
    "Roomix Direct must continue offering a clean operational unit.",
  );
  assert(
    dirtyStandard?.warnings.some((warning) => warning.includes("sujas") || warning.includes("manutencao")),
    "Roomix Direct must explain that non-operational units were filtered.",
  );

  await patch(
    superadmin,
    "/api/properties/prop-qa-alpha/rooms/room-qa-alpha-102",
    { status: "blocked", maintenanceStatus: "out_of_order" },
    200,
    "mark alpha room 102 blocked/out-of-order for Direct availability",
  );
  const blockedAvailability = await get<{
    availability: {
      roomTypes: Array<{ roomTypeId: string; isAvailable: boolean; availableUnits: Array<{ roomId: string }>; unavailableReason: string | null }>;
    };
  }>(
    superadmin,
    "/api/properties/prop-qa-alpha/roomix-direct/availability?checkIn=2026-06-18&checkOut=2026-06-20&adults=2&children=0",
    200,
    "Roomix Direct excludes blocked and out-of-order units",
  );
  const blockedStandard = blockedAvailability.availability.roomTypes.find((item) => item.roomTypeId === "rt-qa-alpha-standard");
  assert(blockedStandard, "Roomix Direct blocked-unit check must keep the real room type in the response.");
  assert.equal(blockedStandard?.availableUnits.length, 0, "Roomix Direct must not offer dirty, blocked, or out-of-order units.");
  assert.equal(blockedStandard?.isAvailable, false, "Roomix Direct must mark the room type unavailable when no operational unit exists.");

  await patch(
    superadmin,
    "/api/properties/prop-qa-alpha/rooms/room-qa-alpha-102",
    { status: "inactive", maintenanceStatus: "ok" },
    200,
    "mark alpha room 102 inactive for Direct availability",
  );
  const inactiveAvailability = await get<{
    availability: {
      roomTypes: Array<{ roomTypeId: string; isAvailable: boolean; availableUnits: Array<{ roomId: string }>; unavailableReason: string | null }>;
    };
  }>(
    superadmin,
    "/api/properties/prop-qa-alpha/roomix-direct/availability?checkIn=2026-06-18&checkOut=2026-06-20&adults=2&children=0",
    200,
    "Roomix Direct excludes inactive units",
  );
  const inactiveStandard = inactiveAvailability.availability.roomTypes.find((item) => item.roomTypeId === "rt-qa-alpha-standard");
  assert(inactiveStandard, "Roomix Direct inactive-unit check must keep the real room type in the response.");
  assert.equal(inactiveStandard?.availableUnits.length, 0, "Roomix Direct must not offer inactive units.");
  assert.equal(inactiveStandard?.isAvailable, false, "Roomix Direct must stay unavailable when every unit is dirty or inactive.");

  await patch(
    superadmin,
    "/api/properties/prop-qa-alpha/rooms/room-qa-alpha-101",
    { status: "active", housekeepingStatus: "clean", maintenanceStatus: "ok" },
    200,
    "restore alpha room 101 after Direct availability checks",
  );
  await patch(
    superadmin,
    "/api/properties/prop-qa-alpha/rooms/room-qa-alpha-102",
    { status: "active", housekeepingStatus: "clean", maintenanceStatus: "ok" },
    200,
    "restore alpha room 102 after Direct availability checks",
  );

  const directOperationalReservation = await post<{
    reservation: {
      id: string;
      propertyId: string;
      source: string;
      roomId: string;
      roomTypeId: string;
      checkInDate: string;
      checkOutDate: string;
      status: string;
      paymentStatus: string;
      totalAmount: number | null;
      metadata: Record<string, unknown>;
    };
    notification: { id: string; propertyId: string; reservationId: string };
    outbox: { eventsPrepared: string[]; delivery: { total: number } };
  }>(
    superadmin,
    "/api/properties/prop-qa-alpha/roomix-direct/reservations",
    {
      checkIn: "2026-06-10",
      checkOut: "2026-06-12",
      adults: 2,
      children: 0,
      roomTypeId: "rt-qa-alpha-standard",
      roomId: "room-qa-alpha-102",
      guest: {
        fullName: "Hospede Roomix Direct Smoke",
        email: "direct.smoke@roomix.test",
        phone: "+55 11 95555-0000",
      },
      metadata: {
        tenantId: "forged-tenant",
        organizationId: "forged-org",
        propertyId: "prop-qa-beta",
        safeNote: "direct-operational-smoke",
      },
    },
    201,
    "create operational Roomix Direct reservation",
  );
  assert.equal(directOperationalReservation.reservation.propertyId, "prop-qa-alpha");
  assert.equal(directOperationalReservation.reservation.source, "roomix_direct");
  assert.equal(directOperationalReservation.reservation.roomId, "room-qa-alpha-102");
  assert.equal(directOperationalReservation.reservation.paymentStatus, "manual_pending");
  assert(Number(directOperationalReservation.reservation.totalAmount || 0) > 0, "Direct reservation must carry calculated rate total.");
  assert.equal(directOperationalReservation.reservation.metadata.safeNote, "direct-operational-smoke");
  assert(!("tenantId" in directOperationalReservation.reservation.metadata), "Direct reservation metadata must strip forged tenant.");
  assert(!("organizationId" in directOperationalReservation.reservation.metadata), "Direct reservation metadata must strip forged organization.");
  assert(!("propertyId" in directOperationalReservation.reservation.metadata), "Direct reservation metadata must strip forged property.");
  assert(directOperationalReservation.outbox.eventsPrepared.includes("reservation.created"), "Direct reservation must prepare reservation.created outbox event.");
  assert(directOperationalReservation.outbox.eventsPrepared.includes("availability.blocked"), "Direct reservation must prepare availability.blocked outbox event.");

  const directNotifications = await get<{ notifications: Array<{ id: string; propertyId: string; reservationId: string }> }>(
    superadmin,
    "/api/properties/prop-qa-alpha/roomix-direct/notifications",
    200,
    "Roomix Direct property-scoped notifications",
  );
  assert(
    directNotifications.notifications.some((item) => item.reservationId === directOperationalReservation.reservation.id),
    "New Roomix Direct reservation must create an internal property-scoped notification.",
  );
  assert(directNotifications.notifications.every((item) => item.propertyId === "prop-qa-alpha"), "Direct notifications must stay property-scoped.");
  const directReservationList = await get<{ reservations: Array<{ id: string; propertyId: string; source: string }> }>(
    superadmin,
    "/api/properties/prop-qa-alpha/reservations",
    200,
    "PMS reservations after Direct creation",
  );
  assert(
    directReservationList.reservations.some((item) => item.id === directOperationalReservation.reservation.id && item.source === "roomix_direct"),
    "Roomix Direct reservation must appear in the same PMS reservations list used by the map.",
  );
  const directAvailabilityAfter = await get<{
    availability: { roomTypes: Array<{ roomTypeId: string; availableUnits: Array<{ roomId: string }> }> };
  }>(
    superadmin,
    "/api/properties/prop-qa-alpha/roomix-direct/availability?checkIn=2026-06-10&checkOut=2026-06-12&adults=2&children=0",
    200,
    "Roomix Direct availability after hold",
  );
  const standardAfterHold = directAvailabilityAfter.availability.roomTypes.find((item) => item.roomTypeId === "rt-qa-alpha-standard");
  assert(
    standardAfterHold && !standardAfterHold.availableUnits.some((unit) => unit.roomId === "room-qa-alpha-102"),
    "Created Roomix Direct reservation must block the selected unit from future Direct availability.",
  );
  const directDuplicateAttempt = await post<{ error: string }>(
    superadmin,
    "/api/properties/prop-qa-alpha/roomix-direct/reservations",
    {
      checkIn: "2026-06-10",
      checkOut: "2026-06-12",
      adults: 2,
      children: 0,
      roomTypeId: "rt-qa-alpha-standard",
      roomId: "room-qa-alpha-102",
      guest: { fullName: "Duplicado Roomix Direct" },
    },
    409,
    "Direct duplicate unit blocked",
  );
  assert.equal(directDuplicateAttempt.error, "ROOMIX_DIRECT_ROOM_UNAVAILABLE", "Direct reservation must not overbook the selected unit.");
  await patch(
    superadmin,
    `/api/properties/prop-qa-alpha/reservations/${directOperationalReservation.reservation.id}`,
    { status: "cancelled", cancellationReason: "direct_smoke_release" },
    200,
    "cancel Roomix Direct reservation to release availability",
  );
  const directAvailabilityAfterCancel = await get<{
    availability: { roomTypes: Array<{ roomTypeId: string; availableUnits: Array<{ roomId: string }> }> };
  }>(
    superadmin,
    "/api/properties/prop-qa-alpha/roomix-direct/availability?checkIn=2026-06-10&checkOut=2026-06-12&adults=2&children=0",
    200,
    "Roomix Direct availability after cancellation",
  );
  const standardAfterCancel = directAvailabilityAfterCancel.availability.roomTypes.find((item) => item.roomTypeId === "rt-qa-alpha-standard");
  assert(
    standardAfterCancel?.availableUnits.some((unit) => unit.roomId === "room-qa-alpha-102"),
    "Cancelled Direct reservation must release the selected unit for future Direct availability.",
  );
  const outboxAfterDirect = await expectJson<{ outbox?: { total: number } }>(
    await api("/api/health"),
    200,
    "health after Roomix Direct operational reservation",
  );
  assert(
    Number(outboxAfterDirect.outbox?.total || 0) >= Number(outboxBeforeDirect.outbox?.total || 0) + 1,
    "Roomix Direct reservation must enqueue an outbox event for Channel Manager sync.",
  );

  const otaBlockingReservation = await post<{ reservation: { id: string; source: string; roomId: string } }>(
    superadmin,
    "/api/properties/prop-qa-alpha/reservations",
    {
      guestId: "guest-qa-alpha-ana",
      roomId: "room-qa-alpha-101",
      roomTypeId: "rt-qa-alpha-standard",
      reservationCode: "QA-OTA-BLOCKS-DIRECT",
      checkInDate: "2026-06-14",
      checkOutDate: "2026-06-16",
      status: "confirmed",
      source: "booking",
      adults: 2,
      children: 0,
      totalAmount: 500,
      paidAmount: 0,
    },
    201,
    "create OTA/PMS reservation that blocks Direct",
  );
  assert.equal(otaBlockingReservation.reservation.source, "booking");
  const directOtaConflict = await post<{ error: string }>(
    superadmin,
    "/api/properties/prop-qa-alpha/roomix-direct/reservations",
    {
      checkIn: "2026-06-14",
      checkOut: "2026-06-16",
      adults: 2,
      children: 0,
      roomTypeId: "rt-qa-alpha-standard",
      roomId: "room-qa-alpha-101",
      guest: { fullName: "Conflito OTA Direct" },
    },
    409,
    "OTA reservation blocks Roomix Direct unit",
  );
  assert.equal(directOtaConflict.error, "ROOMIX_DIRECT_ROOM_UNAVAILABLE", "OTA/PMS reservation must block Roomix Direct for the same unit and dates.");

  const gatewayReservation = await post<{
    reservation: {
      id: string;
      propertyId: string;
      source: string;
      status: string;
      paymentStatus: string;
      totalAmount: number | null;
    };
  }>(
    superadmin,
    "/api/properties/prop-qa-alpha/reservations",
    {
      guestId: "guest-qa-alpha-ana",
      roomId: "room-qa-alpha-102",
      roomTypeId: "rt-qa-alpha-standard",
      reservationCode: "QA-DIRECT-GATEWAY-API",
      checkInDate: dateOffset(90),
      checkOutDate: dateOffset(92),
      status: "pending",
      source: "roomix_direct",
      adults: 2,
      children: 0,
      totalAmount: 700,
      paidAmount: 0,
    },
    201,
    "create Roomix Direct gateway reservation",
  );
  assert.equal(gatewayReservation.reservation.source, "roomix_direct");
  assert.equal(gatewayReservation.reservation.paymentStatus, "manual_pending", "Roomix Direct reservation should begin awaiting payment before gateway link.");

  const directGatewayPayment = await post<{
    payment: {
      id: string;
      propertyId: string;
      reservationId: string;
      type: string;
      status: string;
      gatewayProvider: string;
      externalReference: string | null;
      paymentUrl: string | null;
      providerPayload: Record<string, unknown>;
    };
    paymentUrl: string | null;
  }>(
    superadmin,
    "/api/properties/prop-qa-alpha/direct-booking/payment",
    {
      reservationId: gatewayReservation.reservation.id,
      provider: "mercado_pago",
      amount: 700,
      returnUrl: appBaseUrl,
    },
    201,
    "Roomix Direct creates gateway payment link",
  );
  assert.equal(directGatewayPayment.payment.propertyId, "prop-qa-alpha");
  assert.equal(directGatewayPayment.payment.reservationId, gatewayReservation.reservation.id);
  assert.equal(directGatewayPayment.payment.type, "direct_booking");
  assert.equal(directGatewayPayment.payment.status, "pending");
  assert.equal(directGatewayPayment.payment.gatewayProvider, "mercado_pago");
  assert(directGatewayPayment.payment.externalReference?.startsWith(`roomix_direct:${gatewayReservation.reservation.id}:`));
  assert(directGatewayPayment.payment.paymentUrl?.includes(`/payment-sandbox/${directGatewayPayment.payment.id}`));
  assertNoPaymentSecrets(directGatewayPayment, "Roomix Direct gateway payment response");

  const webhookPayload = {
    id: "evt-mp-approved-smoke",
    type: "payment",
    data: { id: "mp-payment-smoke-approved", status: "approved" },
    external_reference: directGatewayPayment.payment.externalReference,
    tenantId: "tenant-forged",
    organizationId: "org-forged",
    propertyId: "prop-qa-beta",
    reservationId: "res-qa-beta-301-confirmed",
  };
  const invalidSignatureWebhookResponse = await api("/api/payments/webhooks/mercadopago", {
    method: "POST",
    headers: { "content-type": "application/json", "x-signature": "wrong-secret" },
    body: JSON.stringify({ ...webhookPayload, id: "evt-mp-invalid-signature-smoke" }),
  });
  assert.equal(invalidSignatureWebhookResponse.status, 200, "Invalid Mercado Pago webhook signature should be acknowledged and ignored.");
  const pendingAfterInvalidSignature = await get<{ payment: { status: string } }>(
    superadmin,
    `/api/properties/prop-qa-alpha/payments/${directGatewayPayment.payment.id}`,
    200,
    "read payment after invalid webhook signature",
  );
  assert.equal(pendingAfterInvalidSignature.payment.status, "pending", "Invalid webhook signature must not update PaymentRecord.");

  const unknownReferenceWebhookResponse = await api("/api/payments/webhooks/mercadopago", {
    method: "POST",
    headers: { "content-type": "application/json", "x-signature": "payment-smoke-secret" },
    body: JSON.stringify({
      id: "evt-mp-unknown-reference-smoke",
      type: "payment",
      data: { id: "mp-payment-unknown-reference", status: "approved" },
      external_reference: "roomix_direct:unknown-reservation:unknown",
      tenantId: "tenant-forged",
      organizationId: "org-forged",
    }),
  });
  assert.equal(unknownReferenceWebhookResponse.status, 200, "Unknown external_reference webhook should be ignored safely.");

  const invalidStatusWebhookResponse = await api("/api/payments/webhooks/mercadopago", {
    method: "POST",
    headers: { "content-type": "application/json", "x-signature": "payment-smoke-secret" },
    body: JSON.stringify({
      ...webhookPayload,
      id: "evt-mp-invalid-status-smoke",
      data: { id: "mp-payment-invalid-status", status: "provider_unknown_status" },
    }),
  });
  assert.equal(invalidStatusWebhookResponse.status, 200, "Unknown provider status webhook should not break processing.");
  const pendingAfterInvalidStatus = await get<{ payment: { status: string } }>(
    superadmin,
    `/api/properties/prop-qa-alpha/payments/${directGatewayPayment.payment.id}`,
    200,
    "read payment after invalid provider status",
  );
  assert.equal(pendingAfterInvalidStatus.payment.status, "pending", "Unknown provider status must not update PaymentRecord.");

  const webhookResponse = await api("/api/payments/webhooks/mercadopago", {
    method: "POST",
    headers: { "content-type": "application/json", "x-signature": "payment-smoke-secret" },
    body: JSON.stringify(webhookPayload),
  });
  assert.equal(webhookResponse.status, 200, "Mercado Pago webhook should return 200.");
  const duplicateWebhookResponse = await api("/api/payments/webhooks/mercadopago", {
    method: "POST",
    headers: { "content-type": "application/json", "x-signature": "payment-smoke-secret" },
    body: JSON.stringify(webhookPayload),
  });
  assert.equal(duplicateWebhookResponse.status, 200, "Duplicate Mercado Pago webhook should remain idempotent.");
  const approvedGatewayPayment = await get<{ payment: { status: string; externalPaymentId: string | null; paidAt: string | null } }>(
    superadmin,
    `/api/properties/prop-qa-alpha/payments/${directGatewayPayment.payment.id}`,
    200,
    "read approved gateway payment",
  );
  assert.equal(approvedGatewayPayment.payment.status, "approved", "Approved Mercado Pago webhook must update PaymentRecord.");
  assert.equal(approvedGatewayPayment.payment.externalPaymentId, "mp-payment-smoke-approved");
  assert(approvedGatewayPayment.payment.paidAt, "Approved Mercado Pago webhook must set paid_at.");

  const gatewayReservationAfterWebhook = await get<{ reservation: { id: string; paymentStatus: string; paymentConfirmedAt: string | null } }>(
    superadmin,
    `/api/properties/prop-qa-alpha/reservations/${gatewayReservation.reservation.id}`,
    200,
    "read reservation after gateway webhook",
  );
  assert.equal(gatewayReservationAfterWebhook.reservation.paymentStatus, "paid", "Approved gateway payment must sync reservation payment status.");
  assert(gatewayReservationAfterWebhook.reservation.paymentConfirmedAt, "Approved gateway payment must mark reservation payment confirmation time.");

  const otaPaymentAttempt = await post<{ error: string }>(
    superadmin,
    "/api/properties/prop-qa-alpha/reservations/res-qa-alpha-201-pending/payments/create",
    {
      provider: "mercado_pago",
      type: "reservation",
      amount: 100,
      returnUrl: appBaseUrl,
    },
    400,
    "OTA reservation gateway charge blocked",
  );
  assert.equal(otaPaymentAttempt.error, "OTA_PAYMENT_GATEWAY_BLOCKED", "OTA reservations must not generate automatic gateway charges.");

  const paymentDiagnostics = await get<{ recentPayments: Array<{ id: string; status: string }> }>(
    superadmin,
    "/api/payments/diagnostics/prop-qa-alpha/webhooks",
    200,
    "superadmin payment webhook diagnostics",
  );
  assert(
    paymentDiagnostics.recentPayments.some((payment) => payment.id === directGatewayPayment.payment.id),
    "Superadmin diagnostics should show recent payment status without exposing webhook secrets.",
  );
  assertNoPaymentSecrets(paymentDiagnostics, "Payment diagnostics response");

  await patch(
    superadmin,
    "/api/properties/prop-qa-alpha/rooms/room-qa-alpha-101",
    { housekeepingStatus: "dirty" },
    200,
    "mark alpha room dirty before housekeeping complete",
  );
  const cleaningTask = await post<{
    task: {
      id: string;
      tenantId: string;
      organizationId: string;
      propertyId: string;
      roomId: string;
      reservationId: string;
      status: string;
      metadata: Record<string, unknown>;
    };
    reused?: boolean;
  }>(
    superadmin,
    "/api/properties/prop-qa-alpha/housekeeping/tasks",
    {
      roomId: "room-qa-alpha-101",
      reservationId: "res-qa-alpha-101-confirmed",
      type: "housekeeping_cleaning",
      status: "pending",
      priority: "normal",
      title: "Limpeza smoke backend",
      createdFrom: "checkout",
      tenantId: "tenant-forged",
      organizationId: "org-forged",
      metadata: {
        tenantId: "tenant-forged",
        organizationId: "org-forged",
        propertyId: "prop-qa-beta",
        harmless: "ok",
      },
    },
    201,
    "create backend housekeeping task",
  );
  assert.equal(cleaningTask.task.propertyId, "prop-qa-alpha", "Housekeeping task must use route property.");
  assert.equal(cleaningTask.task.tenantId, "tenant-roomix-qa", "Housekeeping task must use authenticated tenant.");
  assert.equal(cleaningTask.task.metadata.harmless, "ok", "Safe metadata should persist.");
  assert(!("tenantId" in cleaningTask.task.metadata), "Housekeeping metadata must strip forged tenant.");
  assert(!("organizationId" in cleaningTask.task.metadata), "Housekeeping metadata must strip forged organization.");
  assert(!("propertyId" in cleaningTask.task.metadata), "Housekeeping metadata must strip forged property.");

  const duplicateCleaningTask = await post<{ task: { id: string }; reused?: boolean }>(
    superadmin,
    "/api/properties/prop-qa-alpha/housekeeping/tasks",
    {
      roomId: "room-qa-alpha-101",
      reservationId: "res-qa-alpha-101-confirmed",
      type: "housekeeping_cleaning",
      createdFrom: "checkout",
    },
    200,
    "reuse duplicate housekeeping task",
  );
  assert.equal(duplicateCleaningTask.reused, true, "Duplicate checkout cleaning task must be reused.");
  assert.equal(duplicateCleaningTask.task.id, cleaningTask.task.id, "Duplicate checkout task must not create another id.");

  const ownerTasks = await get<{ tasks: Array<{ id: string; propertyId: string; status: string }> }>(
    owner,
    "/api/properties/prop-qa-alpha/housekeeping/tasks",
    200,
    "owner housekeeping tasks",
  );
  assert(ownerTasks.tasks.some((task) => task.id === cleaningTask.task.id), "Owner must read own housekeeping task.");
  assert(ownerTasks.tasks.every((task) => task.propertyId === "prop-qa-alpha"), "Owner housekeeping list must be scoped.");
  const ownerBetaTasks = await get<{ error: string }>(
    owner,
    "/api/properties/prop-qa-beta/housekeeping/tasks",
    403,
    "owner beta housekeeping blocked",
  );
  assert.equal(ownerBetaTasks.error, "PROPERTY_FORBIDDEN", "Owner must not list beta housekeeping tasks.");

  const viewer = await login("viewer.alpha@roomix.test");
  const viewerTaskComplete = await post<{ error: string }>(
    viewer,
    `/api/properties/prop-qa-alpha/housekeeping/tasks/${cleaningTask.task.id}/complete`,
    {},
    403,
    "viewer cannot complete housekeeping task",
  );
  assert.equal(viewerTaskComplete.error, "FORBIDDEN", "Viewer must not complete housekeeping tasks.");
  const viewerPaymentCreate = await post<{ error: string }>(
    viewer,
    `/api/properties/prop-qa-alpha/reservations/${gatewayReservation.reservation.id}/payments/create`,
    { provider: "mercado_pago", amount: 50, type: "manual" },
    403,
    "viewer cannot create payment link",
  );
  assert.equal(viewerPaymentCreate.error, "FORBIDDEN", "Viewer must not create gateway payment links.");

  const manualReservation = await post<{
    reservation: {
      id: string;
      propertyId: string;
      source: string;
      status: string;
      paymentStatus: string;
      paymentDueAt: string | null;
      manualPaymentMethod: string | null;
      metadata: Record<string, unknown>;
    };
  }>(
    superadmin,
    "/api/properties/prop-qa-alpha/reservations",
    {
      guestId: "guest-qa-alpha-ana",
      roomId: "room-qa-alpha-102",
      roomTypeId: "rt-qa-alpha-standard",
      reservationCode: "QA-DIRECT-MANUAL-API",
      checkInDate: dateOffset(80),
      checkOutDate: dateOffset(82),
      status: "pending",
      source: "roomix_direct",
      adults: 2,
      children: 0,
      totalAmount: 900,
      paidAmount: 0,
      tenantId: "tenant-forged",
      organizationId: "org-forged",
      metadata: {
        tenantId: "tenant-forged",
        organizationId: "org-forged",
        propertyId: "prop-qa-beta",
        harmless: "api-ok",
        cvv: "123",
      },
    },
    201,
    "create Roomix Direct manual payment reservation",
  );
  assert.equal(manualReservation.reservation.propertyId, "prop-qa-alpha", "Manual reservation must use route property.");
  assert.equal(manualReservation.reservation.source, "roomix_direct", "Manual reservation must keep Roomix Direct source.");
  assert.equal(manualReservation.reservation.paymentStatus, "manual_pending", "Roomix Direct manual reservation must await payment.");
  assert(manualReservation.reservation.paymentDueAt, "Roomix Direct manual reservation must calculate payment_due_at.");
  assert.equal(manualReservation.reservation.manualPaymentMethod, "other", "Manual method defaults safely when none is configured.");
  assert.equal(manualReservation.reservation.metadata.harmless, "api-ok", "Safe manual payment metadata should persist.");
  assert(!("tenantId" in manualReservation.reservation.metadata), "Manual payment metadata must strip forged tenant.");
  assert(!("organizationId" in manualReservation.reservation.metadata), "Manual payment metadata must strip forged organization.");
  assert(!("propertyId" in manualReservation.reservation.metadata), "Manual payment metadata must strip forged property.");
  assert(!("cvv" in manualReservation.reservation.metadata), "Manual payment metadata must strip CVV.");

  const paymentPending = await get<{ reservations: Array<{ id: string; propertyId: string; paymentStatus: string }> }>(
    superadmin,
    "/api/properties/prop-qa-alpha/reservations/payment-pending",
    200,
    "manual payment pending list",
  );
  assert(
    paymentPending.reservations.some((reservation) => reservation.id === manualReservation.reservation.id),
    "Payment-pending endpoint must include manual Roomix Direct reservation.",
  );
  assert(
    paymentPending.reservations.every((reservation) => reservation.propertyId === "prop-qa-alpha"),
    "Payment-pending endpoint must stay property-scoped.",
  );
  const ownerBetaPaymentPending = await get<{ error: string }>(
    owner,
    "/api/properties/prop-qa-beta/reservations/payment-pending",
    403,
    "owner beta payment-pending blocked",
  );
  assert.equal(ownerBetaPaymentPending.error, "PROPERTY_FORBIDDEN", "Owner must not list Beta payment-pending reservations.");

  const viewerManualConfirm = await post<{ error: string }>(
    viewer,
    `/api/properties/prop-qa-alpha/reservations/${manualReservation.reservation.id}/confirm-manual-payment`,
    { manualPaymentMethod: "pix_manual" },
    403,
    "viewer cannot confirm manual payment",
  );
  assert.equal(viewerManualConfirm.error, "FORBIDDEN", "Viewer must not confirm manual payments.");

  const confirmedManualReservation = await post<{
    reservation: {
      id: string;
      status: string;
      paymentStatus: string;
      paymentConfirmedAt: string | null;
      paymentConfirmedByUserId: string | null;
      paidAmount: number | null;
      totalAmount: number | null;
    };
  }>(
    superadmin,
    `/api/properties/prop-qa-alpha/reservations/${manualReservation.reservation.id}/confirm-manual-payment`,
    { manualPaymentMethod: "pix_manual", manualPaymentReference: "PIX-API-SMOKE" },
    200,
    "superadmin confirms manual payment",
  );
  assert.equal(confirmedManualReservation.reservation.paymentStatus, "paid", "Manual confirmation endpoint must mark payment paid.");
  assert.equal(confirmedManualReservation.reservation.status, "confirmed", "Manual confirmation endpoint should confirm pending reservation.");
  assert(confirmedManualReservation.reservation.paymentConfirmedAt, "Manual confirmation endpoint must set payment_confirmed_at.");
  assert.equal(confirmedManualReservation.reservation.paymentConfirmedByUserId, superadmin.user.id);
  assert.equal(confirmedManualReservation.reservation.paidAmount, confirmedManualReservation.reservation.totalAmount);

  const expirableReservation = await post<{ reservation: { id: string; paymentStatus: string; paymentDueAt: string | null } }>(
    superadmin,
    "/api/properties/prop-qa-alpha/reservations",
    {
      guestId: "guest-qa-alpha-ana",
      roomId: "room-qa-alpha-102",
      roomTypeId: "rt-qa-alpha-standard",
      reservationCode: "QA-DIRECT-EXPIRE-API",
      checkInDate: dateOffset(83),
      checkOutDate: dateOffset(85),
      status: "pending",
      source: "roomix_direct",
      adults: 1,
      children: 0,
      totalAmount: 600,
      paidAmount: 0,
      paymentDueAt: dateTimeOffset(-3),
    },
    201,
    "create expirable manual payment reservation",
  );
  assert.equal(expirableReservation.reservation.paymentStatus, "manual_pending", "Expirable reservation should await payment.");

  const expiredReservation = await post<{
    reservation: {
      id: string;
      status: string;
      paymentStatus: string;
      cancellationReason: string | null;
      cancelledAt: string | null;
      cancelledBy: string | null;
    };
  }>(
    superadmin,
    `/api/properties/prop-qa-alpha/reservations/${expirableReservation.reservation.id}/expire-payment`,
    {},
    200,
    "expire manual payment reservation",
  );
  assert.equal(expiredReservation.reservation.status, "cancelled", "Payment expiration endpoint must cancel reservation.");
  assert.equal(expiredReservation.reservation.paymentStatus, "expired", "Payment expiration endpoint must mark payment expired.");
  assert.equal(expiredReservation.reservation.cancellationReason, "payment_timeout", "Payment expiration must keep payment_timeout reason.");
  assert(expiredReservation.reservation.cancelledAt, "Payment expiration must set cancelled_at.");
  assert.equal(expiredReservation.reservation.cancelledBy, superadmin.user.id);

  const completedTask = await post<{ task: { status: string }; room: { housekeepingStatus: string } }>(
    superadmin,
    `/api/properties/prop-qa-alpha/housekeeping/tasks/${cleaningTask.task.id}/complete`,
    {},
    200,
    "superadmin completes housekeeping task",
  );
  assert.equal(completedTask.task.status, "completed", "Housekeeping complete endpoint must complete the task.");
  assert.equal(completedTask.room.housekeepingStatus, "clean", "Housekeeping complete endpoint must release/clean room.");
  const betaTasks = await get<{ tasks: Array<{ id: string; propertyId: string }> }>(
    superadmin,
    "/api/properties/prop-qa-beta/housekeeping/tasks",
    200,
    "beta housekeeping tasks",
  );
  assert(
    !betaTasks.tasks.some((task) => task.id === cleaningTask.task.id || task.propertyId === "prop-qa-alpha"),
    "Alpha housekeeping task must not leak into Beta.",
  );

  const starter = await login("owner.starter@roomix.test");
  assert.equal(starter.user.securityRole || starter.user.role, "TENANT_OWNER");
  const starterProperties = await get<{ properties: Array<{ id: string; planTier?: string }> }>(starter, "/api/properties", 200, "starter properties");
  assert.deepEqual(starterProperties.properties.map((property) => property.id), ["prop-qa-starter"], "Starter user must list only Starter property.");
  assert.equal(starterProperties.properties[0]?.planTier, "Starter", "Starter property must keep Starter plan.");
  await get(starter, "/api/properties/prop-qa-starter/booking-engine/settings", 200, "starter Roomix Direct");
  const starterBasicDirectLink = await patch<{
    linkIntegration: { slug?: string; widgetEnabled?: boolean; widgetButtonText?: string; gtmId?: string };
  }>(
    starter,
    "/api/properties/prop-qa-starter/booking-engine/settings/linkIntegration",
    {
      slug: "starter-direct-qa",
      widgetEnabled: true,
      widgetButtonText: "Reservar agora",
    },
    200,
    "starter saves basic Roomix Direct link settings",
  );
  assert.equal(starterBasicDirectLink.linkIntegration.slug, "starter-direct-qa", "Starter must keep basic Direct slug.");
  assert.equal(starterBasicDirectLink.linkIntegration.widgetEnabled, true, "Starter must keep basic Direct widget contract.");
  const starterAdvancedDirect = await patch<{ error: string }>(
    starter,
    "/api/properties/prop-qa-starter/booking-engine/settings/linkIntegration",
    {
      gtmEnabled: true,
      gtmId: "GTM-STARTERQA",
      metaPixelId: "PIXEL-STARTERQA",
    },
    403,
    "starter cannot save Roomix Direct GTM/pixels via API",
  );
  assert.equal(
    starterAdvancedDirect.error,
    "ROOMIX_DIRECT_ADVANCED_INTEGRATIONS_NOT_ENABLED",
    "Starter GTM/pixels must be blocked by backend plan gate.",
  );
  const starterDirectAfterAdvancedAttempt = await get<{
    linkIntegration: { slug?: string; gtmId?: string; metaPixelId?: string };
  }>(starter, "/api/properties/prop-qa-starter/booking-engine/settings", 200, "starter Direct after blocked advanced attempt");
  assert.equal(starterDirectAfterAdvancedAttempt.linkIntegration.slug, "starter-direct-qa", "Blocked advanced attempt must not remove basic Direct settings.");
  assert.equal(starterDirectAfterAdvancedAttempt.linkIntegration.gtmId, undefined, "Blocked advanced attempt must not save GTM ID.");
  assert.equal(starterDirectAfterAdvancedAttempt.linkIntegration.metaPixelId, undefined, "Blocked advanced attempt must not save Meta Pixel.");
  const starterManualPaymentConfig = await patch<{
    paymentConfig: { pixManual?: boolean; pixKey?: string; paymentInstructions?: string };
  }>(
    starter,
    "/api/properties/prop-qa-starter/booking-engine/settings/paymentConfig",
    {
      pixManual: true,
      pixKey: "pix-starter-qa",
      paymentInstructions: "Pagamento manual QA",
    },
    200,
    "starter saves manual Roomix Direct payment config",
  );
  assert.equal(starterManualPaymentConfig.paymentConfig.pixManual, true, "Starter manual Pix must stay allowed.");
  const starterPaymentGateways = await get<{ error: string }>(
    starter,
    "/api/properties/prop-qa-starter/payment-gateways",
    403,
    "starter payment gateways blocked",
  );
  assert.equal(starterPaymentGateways.error, "PAYMENT_GATEWAYS_NOT_ENABLED", "Starter must not access payment gateways.");
  const starterGatewayConnect = await post<{ error: string }>(
    starter,
    "/api/properties/prop-qa-starter/payment-gateways/infinitepay/connect",
    { handle: "starter-blocked" },
    403,
    "starter cannot connect InfinitePay via API",
  );
  assert.equal(starterGatewayConnect.error, "PAYMENT_GATEWAYS_NOT_ENABLED", "Starter gateway connect must be blocked by backend plan gate.");
  const starterChannel = await get<{ error: string }>(
    starter,
    "/api/properties/prop-qa-starter/channel-manager/intakes",
    403,
    "starter Channel Manager blocked",
  );
  assert.equal(starterChannel.error, "CHANNEL_MANAGER_NOT_INCLUDED", "Starter must not access Channel Manager when not included.");
  const starterAgents = await get<{ error: string }>(
    starter,
    "/api/properties/prop-qa-starter/roomix-agents",
    403,
    "starter Roomix Agents blocked",
  );
  assert.equal(starterAgents.error, "CHANNEL_MANAGER_NOT_INCLUDED", "Starter Roomix Agents route must stay blocked before any fallback.");

  await expectJson(
    await api("/api/properties/prop-qa-beta/booking-engine/settings", { headers: { cookie: owner.cookie } }),
    403,
    "403 direct no fallback",
  );

  await expectJson(
    await api("/api/properties/prop-qa-alpha/booking-engine/settings/content", {
      method: "PATCH",
      headers: { cookie: superadmin.cookie, "content-type": "application/json" },
      body: JSON.stringify({
        commercialName: "Alpha Direct Smoke",
        tenantId: "evil-tenant",
        organizationId: "evil-org",
      }),
    }),
    200,
    "alpha Direct content save",
  );
  const ownerGrowthDirectAdvanced = await patch<{
    linkIntegration: { gtmEnabled?: boolean; gtmId?: string; metaPixelId?: string };
  }>(
    owner,
    "/api/properties/prop-qa-alpha/booking-engine/settings/linkIntegration",
    {
      gtmEnabled: true,
      gtmId: "GTM-GROWTHQA",
      metaPixelId: "PIXEL-GROWTHQA",
    },
    200,
    "Growth owner saves Roomix Direct advanced integrations",
  );
  assert.equal(ownerGrowthDirectAdvanced.linkIntegration.gtmEnabled, true, "Growth+ should save GTM enabled.");
  assert.equal(ownerGrowthDirectAdvanced.linkIntegration.gtmId, "GTM-GROWTHQA", "Growth+ should save GTM ID.");
  assert.equal(ownerGrowthDirectAdvanced.linkIntegration.metaPixelId, "PIXEL-GROWTHQA", "Growth+ should save pixel ID.");

  const emptyProperty = await post<{ property: { id: string; name: string } }>(
    superadmin,
    "/api/properties",
    {
      sourcePropertyId: "prop-navigation-empty",
      id: "prop-navigation-empty",
      name: "Navigation Smoke Empty Property",
      propertyCode: "NAVEMPTY",
      timezone: "America/Sao_Paulo",
      currency: "BRL",
    },
    201,
    "create empty property",
  );
  const emptyPropertyId = emptyProperty.property.id;

  const emptyRoomTypes = await get<{ roomTypes: unknown[] }>(superadmin, `/api/properties/${emptyPropertyId}/room-types`, 200, "empty room types");
  const emptyRooms = await get<{ rooms: unknown[] }>(superadmin, `/api/properties/${emptyPropertyId}/rooms`, 200, "empty rooms");
  const emptyGuests = await get<{ guests: unknown[] }>(superadmin, `/api/properties/${emptyPropertyId}/guests`, 200, "empty guests");
  const emptyReservations = await get<{ reservations: unknown[] }>(superadmin, `/api/properties/${emptyPropertyId}/reservations`, 200, "empty reservations");
  const emptyHousekeeping = await get<{ tasks: unknown[] }>(superadmin, `/api/properties/${emptyPropertyId}/housekeeping/tasks`, 200, "empty housekeeping tasks");
  const emptyRates = await get<{ rateTemplates: unknown[] }>(superadmin, `/api/properties/${emptyPropertyId}/rate-templates`, 200, "empty rate templates");
  const emptyDirect = await get<{ propertyId: string; content?: { commercialName?: string }; roomsDisplay: unknown[]; gallery: unknown[] }>(
    superadmin,
    `/api/properties/${emptyPropertyId}/booking-engine/settings`,
    200,
    "empty Direct settings",
  );
  const emptyPaymentGateways = await get<{ connections: unknown[] }>(
    superadmin,
    `/api/properties/${emptyPropertyId}/payment-gateways`,
    200,
    "empty payment gateway settings",
  );

  assert.equal(emptyRoomTypes.roomTypes.length, 0, "New property must start without room types.");
  assert.equal(emptyRooms.rooms.length, 0, "New property must start without rooms.");
  assert.equal(emptyGuests.guests.length, 0, "New property must start without guests.");
  assert.equal(emptyReservations.reservations.length, 0, "New property must start without reservations.");
  assert.equal(emptyHousekeeping.tasks.length, 0, "New property must start without housekeeping tasks.");
  assert.equal(emptyRates.rateTemplates.length, 0, "New property must start without rate templates.");
  assert.equal(emptyDirect.propertyId, emptyPropertyId, "Roomix Direct settings must be scoped to the new property.");
  assert.notEqual(emptyDirect.content?.commercialName, "Alpha Direct Smoke", "Roomix Direct must not inherit content from Alpha.");
  assert.equal(emptyDirect.roomsDisplay.length, 0, "Roomix Direct room display must start empty for new property.");
  assert.equal(emptyDirect.gallery.length, 0, "Roomix Direct gallery must start empty for new property.");
  assert.equal(emptyPaymentGateways.connections.length, 0, "New property must not inherit payment gateway connections.");
  const emptyDirectAvailability = await get<{ availability: { propertyId: string; status: string; roomTypes: unknown[] } }>(
    superadmin,
    `/api/properties/${emptyPropertyId}/roomix-direct/availability?checkIn=2026-06-10&checkOut=2026-06-12&adults=2&children=0`,
    200,
    "empty property Roomix Direct availability",
  );
  assert.equal(emptyDirectAvailability.availability.propertyId, emptyPropertyId, "Empty Direct availability must stay scoped to the new property.");
  assert.equal(emptyDirectAvailability.availability.roomTypes.length, 0, "Empty Direct availability must not inherit Alpha/Beta room types.");

  const alphaRoomTypes = await get<{ roomTypes: Array<{ propertyId: string }> }>(superadmin, "/api/properties/prop-qa-alpha/room-types", 200, "alpha room types");
  assert(alphaRoomTypes.roomTypes.length > 0, "Alpha seed must have room types for contrast.");
  assert(alphaRoomTypes.roomTypes.every((roomType) => roomType.propertyId === "prop-qa-alpha"), "Inventory must remain property-scoped.");

  console.log("[navigation:isolation:test] Navigation, role/plan/property isolation smoke checks passed.");
} finally {
  await stopChild(appProcess);
  await removeTempDir(tempDir);
}
