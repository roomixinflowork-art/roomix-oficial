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
process.env.ROOMIX_AUTH_SECRET = "platform-provisioning-smoke-secret";
process.env.ROOMIX_LOGIN_RATE_LIMIT_MAX = "100";
process.env.ROOMIX_SENSITIVE_RATE_LIMIT_MAX = "1000";
process.env.CHANNEL_MANAGER_MODE = "mock";
process.env.ROOMIX_CEP_PROVIDER_MOCK = "true";
process.env.PAYMENT_GATEWAY_REAL_CONNECT_ENABLED = "false";
process.env.COMMUNICATION_AUTOMATION_WORKER_ENABLED = "false";
delete process.env.MERCADO_PAGO_CLIENT_ID;
delete process.env.MERCADO_PAGO_REDIRECT_URI;
delete process.env.INFINITEPAY_ACCESS_TOKEN;
delete process.env.OPENAI_API_KEY;
delete process.env.ROOMIX_OPENAI_API_KEY;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-platform-provisioning-"));
const databasePath = path.join(tempDir, "roomix.sqlite");
const password = "platform-provisioning-password";
const seedHashSalt = "platform-provisioning-salt";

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

const getSetCookie = (headers: Headers) => {
  const withGetSetCookie = headers as Headers & { getSetCookie?: () => string[] };
  const cookies = typeof withGetSetCookie.getSetCookie === "function" ? withGetSetCookie.getSetCookie() : [];
  return cookies[0] || headers.get("set-cookie") || "";
};

const assertNoSensitiveLeak = (value: unknown, label: string) => {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  assert(!/<!doctype html|<html[\s>]/i.test(text), `${label}: API response must not be HTML`);
  assert(!/\bat\s+.+:\d+:\d+/.test(text), `${label}: response leaked stack trace`);
  assert(
    !/password_hash|passwordHash|"password"|Bearer\s+[A-Za-z0-9._-]+|roomix_session=|set-cookie|sessionToken|accessToken|refreshToken|clientSecret|secretKey|apiKey|cookie/i.test(text),
    `${label}: response leaked sensitive markers`,
  );
};

const expectJson = async <T = any>(response: Response, expectedStatus: number, label: string): Promise<T> => {
  const text = await response.text();
  assert.equal(response.status, expectedStatus, `${label}: expected ${expectedStatus}, got ${response.status}. Body: ${text}`);
  assert(response.headers.get("content-type")?.includes("application/json"), `${label}: expected JSON response`);
  assertNoSensitiveLeak(text, label);
  return text ? JSON.parse(text) : ({} as T);
};

const waitForApp = async (baseUrl: string, child: ChildProcessWithoutNullStreams, output: string[]) => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`App exited early (${child.exitCode}): ${output.join("\n")}`);
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return;
    } catch {
      // Wait until the temporary server is ready.
    }
    await delay(250);
  }
  throw new Error(`App did not become healthy: ${output.join("\n")}`);
};

const stopChild = async (child: ChildProcessWithoutNullStreams | null) => {
  if (!child || child.exitCode !== null) return;
  const waitForExit = () => new Promise<void>((resolve) => child.once("exit", () => resolve()));
  child.kill("SIGTERM");
  const exited = await Promise.race([waitForExit().then(() => true), delay(5_000).then(() => false)]);
  if (!exited && child.exitCode === null) child.kill("SIGKILL");
  await delay(250);
};

const removeTempDir = async (dir: string) => {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      return;
    } catch (error) {
      if (attempt === 5) {
        console.warn(`[platform:provisioning:test] Temporary cleanup skipped: ${error instanceof Error ? error.message : "unknown"}`);
        return;
      }
      await delay(250 * (attempt + 1));
    }
  }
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
      PORT: String(appPort),
      APP_PORT: String(appPort),
      API_PORT: String(appPort),
      DATABASE_URL: `file:${databasePath}`,
      ROOMIX_DATABASE_PROVIDER: "sqlite",
      NODE_ENV: "test",
      CHANNEL_MANAGER_MODE: "mock",
      ROOMIX_CEP_PROVIDER_MOCK: "true",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  appProcess.stdout.on("data", (chunk) => output.push(String(chunk)));
  appProcess.stderr.on("data", (chunk) => output.push(String(chunk)));
  await waitForApp(appBaseUrl, appProcess, output);

  const api = (pathName: string, init: RequestInit = {}) => fetch(`${appBaseUrl}${pathName}`, init);
  const login = async (email: string) => {
    const response = await api("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    await expectJson(response, 200, `login ${email}`);
    const setCookie = getSetCookie(response.headers);
    assert(setCookie, `login ${email} must set cookie`);
    return setCookie.split(";")[0];
  };

  const superadminCookie = await login("superadmin@roomix.test");
  const ownerCookie = await login("owner@roomix.test");
  const superadminHeaders = { cookie: superadminCookie, "content-type": "application/json" };

  const cepLookup = await expectJson<{ address: any }>(
    await api("/api/addresses/br/cep/01001000", { headers: { cookie: superadminCookie } }),
    200,
    "lookup valid brazilian CEP",
  );
  assert.equal(cepLookup.address.city, "São Paulo");
  assert.equal(cepLookup.address.state, "SP");

  await expectJson(
    await api("/api/addresses/br/cep/123", { headers: { cookie: superadminCookie } }),
    400,
    "invalid CEP returns controlled error",
  );

  const suffix = crypto.randomUUID().slice(0, 8);
  const propertyPayload = {
    sourcePropertyId: `prop-platform-${suffix}`,
    provisioningMode: "new-account",
    organizationId: `org-platform-${suffix}`,
    organizationName: "Conta Enterprise Smoke",
    name: "Hotel Enterprise Smoke",
    propertyCode: `ENT${suffix}`.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 24),
    timezone: "America/Sao_Paulo",
    currency: "BRL",
    locale: "pt-BR",
    checkInTime: "14:00",
    checkOutTime: "11:00",
    planTier: "Enterprise",
    totalUnits: 5,
    postalCode: cepLookup.address.postalCode,
    street: cepLookup.address.street,
    addressNumber: "100",
    addressComplement: "Torre A",
    neighborhood: cepLookup.address.neighborhood,
    city: cepLookup.address.city,
    state: cepLookup.address.state,
    country: "Brasil",
  };

  const created = await expectJson<{ property: any }>(
    await api("/api/properties", {
      method: "POST",
      headers: superadminHeaders,
      body: JSON.stringify(propertyPayload),
    }),
    201,
    "superadmin provisions enterprise property",
  );
  assert.equal(created.property.planTier, "Enterprise", "selected Enterprise plan must persist");
  assert.equal(created.property.organizationId, propertyPayload.organizationId, "new account organization must persist");
  assert.equal(created.property.city, "São Paulo", "city must persist from CEP/address");
  assert.equal(created.property.state, "SP", "state/UF must persist");
  assert.equal(created.property.postalCode, "01001-000", "postal code must persist");

  const propertyId = created.property.id;
  const summary = await expectJson<{ summary: any }>(
    await api(`/api/properties/${encodeURIComponent(propertyId)}/billing/summary`, {
      headers: { cookie: superadminCookie },
    }),
    200,
    "billing summary for provisioned property",
  );
  assert.equal(summary.summary.plan.name, "Plano Enterprise", "billing summary must use selected plan");
  assert.equal(summary.summary.plan.source, "subscription", "selected plan must be property subscription backed");

  const roomTypes = await expectJson<{ roomTypes: any[] }>(
    await api(`/api/properties/${encodeURIComponent(propertyId)}/room-types`, {
      headers: { cookie: superadminCookie },
    }),
    200,
    "provisioned property room types",
  );
  assert.equal(roomTypes.roomTypes.length, 1, "provisioning must create one default room type");
  assert.equal(roomTypes.roomTypes[0].name, "Quarto padrão");

  const rooms = await expectJson<{ rooms: any[] }>(
    await api(`/api/properties/${encodeURIComponent(propertyId)}/rooms`, {
      headers: { cookie: superadminCookie },
    }),
    200,
    "provisioned property rooms",
  );
  assert.equal(rooms.rooms.length, 5, "totalUnits=5 must create five physical units");
  assert.deepEqual(
    rooms.rooms.map((room) => room.name),
    ["Quarto 1", "Quarto 2", "Quarto 3", "Quarto 4", "Quarto 5"],
    "provisioned room names must be predictable",
  );

  await expectJson(
    await api(`/api/properties/${encodeURIComponent(propertyId)}/rooms`, {
      headers: { cookie: ownerCookie },
    }),
    403,
    "owner must not access another provisioned property",
  );

  console.log("[platform:provisioning:test] property plan, address, CEP and initial inventory provisioning passed");
} finally {
  await stopChild(appProcess);
  await removeTempDir(tempDir);
}
