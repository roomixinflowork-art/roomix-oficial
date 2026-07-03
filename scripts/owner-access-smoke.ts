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
process.env.ROOMIX_AUTH_SECRET = "owner-access-smoke-secret";
process.env.ROOMIX_CUSTOMER_ACTIVATION_SECRET = "owner-access-activation-secret-with-32-chars";
process.env.ROOMIX_LOGIN_RATE_LIMIT_MAX = "100";
process.env.ROOMIX_SENSITIVE_RATE_LIMIT_MAX = "1000";
process.env.CHANNEL_MANAGER_MODE = "mock";
process.env.ROOMIX_CEP_PROVIDER_MOCK = "true";
process.env.PAYMENT_GATEWAY_REAL_CONNECT_ENABLED = "false";
process.env.COMMUNICATION_AUTOMATION_WORKER_ENABLED = "false";
process.env.EMAIL_PROVIDER = "disabled";
delete process.env.MERCADO_PAGO_CLIENT_ID;
delete process.env.MERCADO_PAGO_REDIRECT_URI;
delete process.env.INFINITEPAY_ACCESS_TOKEN;
delete process.env.OPENAI_API_KEY;
delete process.env.ROOMIX_OPENAI_API_KEY;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-owner-access-"));
const databasePath = path.join(tempDir, "roomix.sqlite");
const password = "owner-access-seed-password";
const seedHashSalt = "owner-access-salt";

process.env.DATABASE_URL = `file:${databasePath}`;
process.env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH = `scrypt:${seedHashSalt}:${crypto
  .scryptSync(password, seedHashSalt, 64)
  .toString("hex")}`;
process.env.APP_URL = "http://localhost:3000";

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
        console.warn(`[owner-access:test] Temporary cleanup skipped: ${error instanceof Error ? error.message : "unknown"}`);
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
  assert(response.headers.get("content-type")?.includes("application/json"), `${label}: expected JSON response`);
  assert(!/<!doctype html|<html[\s>]/i.test(text), `${label}: API response must not be HTML`);
  assert(!/\bat\s+.+:\d+:\d+/.test(text), `${label}: response leaked stack trace`);
  assert(!/password_hash|passwordHash|"password"|Bearer\s+[A-Za-z0-9._-]+|roomix_session=|set-cookie|session_hash|clientSecret|secretKey|apiKey/i.test(text), `${label}: response leaked sensitive markers`);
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
  const login = async (email: string, loginPassword = password) => {
    const response = await api("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password: loginPassword }),
    });
    const body = await expectJson<{ user: { email: string; securityRole: string; propertyIds: string[] } }>(
      response,
      200,
      `login ${email}`,
    );
    const setCookie = getSetCookie(response.headers);
    assert(setCookie, `login ${email} must set cookie`);
    return { cookie: setCookie.split(";")[0], user: body.user };
  };

  const superadmin = await login("superadmin@roomix.test");
  const ownerEmail = `owner.beta.${crypto.randomUUID().slice(0, 8)}@roomix.test`;
  const ownerName = "Owner Beta Smoke";
  const propertyId = "prop-qa-beta";

  const initial = await expectJson<{
    status: { status: string; email: string | null };
    emailProvider: { configured: boolean };
  }>(
    await api(`/api/properties/${propertyId}/owner-access`, { headers: { cookie: superadmin.cookie } }),
    200,
    "owner access initial status",
  );
  assert.equal(initial.status.status, "not_invited");
  assert.equal(initial.status.email, null);
  assert.equal(initial.emailProvider.configured, false);

  const alreadyBound = await expectJson<{ error: string }>(
    await api(`/api/properties/${propertyId}/owner-access/invite`, {
      method: "POST",
      headers: { cookie: superadmin.cookie, "content-type": "application/json" },
      body: JSON.stringify({ email: "owner@roomix.test", ownerName: "Existing Owner" }),
    }),
    409,
    "active owner already bound elsewhere is rejected",
  );
  assert.equal(alreadyBound.error, "OWNER_ACCESS_EMAIL_ALREADY_BOUND");

  const created = await expectJson<{
    status: { status: string; email: string; ownerName: string; expiresAt: string };
    inviteUrl: string;
  }>(
    await api(`/api/properties/${propertyId}/owner-access/invite`, {
      method: "POST",
      headers: { cookie: superadmin.cookie, "content-type": "application/json" },
      body: JSON.stringify({ email: ownerEmail, ownerName }),
    }),
    201,
    "owner access invite created",
  );
  assert.equal(created.status.status, "invitation_pending");
  assert.equal(created.status.email, ownerEmail);
  assert.equal(created.status.ownerName, ownerName);
  const createdToken = new URL(created.inviteUrl).searchParams.get("activation-token") || "";
  assert(createdToken.length >= 32, "owner activation link must include a strong one-time token");

  const dbAfterInvite = openRoomixDatabase();
  try {
    const inviteRow = dbAfterInvite
      .prepare(
        `SELECT i.token_hash, i.status, u.security_role, u.status AS user_status, a.property_id
           FROM customer_activation_invites i
           INNER JOIN users u ON u.id = i.user_id
           INNER JOIN user_property_access a ON a.user_id = u.id AND a.property_id = i.property_id
          WHERE lower(u.email) = lower(?)
          LIMIT 1`,
      )
      .get(ownerEmail) as
      | { token_hash: string; status: string; security_role: string; user_status: string; property_id: string }
      | undefined;
    assert(inviteRow, "owner invite row must exist");
    assert.notEqual(inviteRow!.token_hash, createdToken, "database must store only owner activation token hash");
    assert.equal(inviteRow!.status, "pending");
    assert.equal(inviteRow!.security_role, "TENANT_OWNER");
    assert.equal(inviteRow!.user_status, "invited");
    assert.equal(inviteRow!.property_id, propertyId);
  } finally {
    dbAfterInvite.close();
  }

  const whatsapp = await expectJson<{
    status: { status: string };
    inviteUrl: string;
    message: string;
    url: string;
  }>(
    await api(`/api/properties/${propertyId}/owner-access/whatsapp-message`, {
      method: "POST",
      headers: { cookie: superadmin.cookie, "content-type": "application/json" },
      body: JSON.stringify({ email: ownerEmail, ownerName }),
    }),
    201,
    "owner access WhatsApp prepared",
  );
  assert.equal(whatsapp.status.status, "invitation_pending");
  assert(whatsapp.message.includes(ownerName), "WhatsApp message must include owner name");
  assert(whatsapp.message.includes("Roomix"), "WhatsApp message must name Roomix");
  assert(whatsapp.url.startsWith("https://wa.me/?text="), "WhatsApp URL must open WhatsApp Web share flow");

  const emailAttempt = await expectJson<{
    status: { status: string };
    inviteUrl: string;
    emailProvider: { configured: boolean; mode: string };
  }>(
    await api(`/api/properties/${propertyId}/owner-access/send-email`, {
      method: "POST",
      headers: { cookie: superadmin.cookie, "content-type": "application/json" },
      body: JSON.stringify({ email: ownerEmail, ownerName }),
    }),
    201,
    "owner access email path creates invite even when provider disabled",
  );
  assert.equal(emailAttempt.status.status, "invitation_pending");
  assert.equal(emailAttempt.emailProvider.configured, false);
  assert.equal(emailAttempt.emailProvider.mode, "disabled");

  await expectJson(
    await api("/api/auth/customer-activation/confirm", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: createdToken, password: "OwnerSeguro12345!" }),
    }),
    400,
    "newer invite revokes previous owner activation token",
  );

  const activationToken = new URL(emailAttempt.inviteUrl).searchParams.get("activation-token") || "";
  const activated = await expectJson<{ ok: true; user: { email: string; securityRole: string; propertyIds: string[] } }>(
    await api("/api/auth/customer-activation/confirm", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: activationToken, password: "OwnerSeguro12345!" }),
    }),
    200,
    "owner activation confirm",
  );
  assert.equal(activated.user.email, ownerEmail);
  assert.equal(activated.user.securityRole, "TENANT_OWNER");
  assert.deepEqual(activated.user.propertyIds, [propertyId], "activated owner sees only the invited property");

  const owner = await login(ownerEmail, "OwnerSeguro12345!");
  assert.equal(owner.user.securityRole, "TENANT_OWNER");
  assert.deepEqual(owner.user.propertyIds, [propertyId], "owner login remains property-scoped");
  await expectJson(
    await api(`/api/properties/${propertyId}/rooms`, { headers: { cookie: owner.cookie } }),
    200,
    "owner can access own property inventory",
  );
  const forbidden = await expectJson<{ error: string }>(
    await api("/api/properties/prop-qa-alpha/rooms", { headers: { cookie: owner.cookie } }),
    403,
    "owner cannot access another property",
  );
  assert.equal(forbidden.error, "PROPERTY_FORBIDDEN");

  const finalStatus = await expectJson<{ status: { status: string; acceptedAt: string | null } }>(
    await api(`/api/properties/${propertyId}/owner-access`, { headers: { cookie: superadmin.cookie } }),
    200,
    "owner access final status",
  );
  assert.equal(finalStatus.status.status, "active");
  assert(finalStatus.status.acceptedAt, "active owner access must show acceptedAt");

  await expectJson(
    await api(`/api/properties/${propertyId}/owner-access`, { headers: { cookie: owner.cookie } }),
    403,
    "owner cannot read internal owner-access panel API",
  );

  console.log("owner-access-smoke: ok");
} finally {
  await stopChild(appProcess);
  await removeTempDir(tempDir);
}
