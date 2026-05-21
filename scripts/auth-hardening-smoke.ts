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
process.env.ROOMIX_AUTH_SECRET = "auth-hardening-smoke-secret-with-adequate-length";
process.env.ROOMIX_LOGIN_RATE_LIMIT_MAX = "100";
process.env.ROOMIX_SENSITIVE_RATE_LIMIT_MAX = "1000";
process.env.ROOMIX_AUTH_LOCKOUT_MAX_FAILURES = "3";
process.env.ROOMIX_AUTH_LOCKOUT_WINDOW_MS = "60000";
process.env.ROOMIX_AUTH_LOCKOUT_MS = "900000";
process.env.ROOMIX_MFA_REQUIRED = "false";
process.env.CHANNEL_MANAGER_MODE = "mock";
process.env.PAYMENT_GATEWAY_REAL_CONNECT_ENABLED = "false";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-auth-hardening-"));
const databasePath = path.join(tempDir, "roomix.sqlite");
const password = "auth-hardening-password";
const seedHashSalt = "auth-hardening-salt";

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

const removeTempDir = async (target: string) => {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      fs.rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      return;
    } catch (error) {
      if (attempt === 4) {
        const message = error instanceof Error ? error.message : String(error);
        console.warn(`[auth:hardening:test] Temporary cleanup skipped: ${message}`);
        return;
      }
      await delay(250 * (attempt + 1));
    }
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

const assertNoSensitiveAuthMaterial = (value: unknown, label: string) => {
  const serialized = JSON.stringify(value);
  for (const forbidden of [
    password,
    "wrong-password",
    "intruder@roomix.test",
    "owner@roomix.test",
    "roomix_session=",
    "auth-hardening-password",
  ]) {
    assert(!serialized.includes(forbidden), `${label}: leaked auth material ${forbidden}`);
  }
};

let appProcess: ChildProcessWithoutNullStreams | null = null;

try {
  const { openRoomixDatabase } = await import("../server/db/database.ts");
  const { runMigrations } = await import("../server/db/migrate.ts");
  const { hashSessionToken } = await import("../server/db/authRepository.ts");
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
      APP_URL: "https://roomix.test",
      ROOMIX_AUTH_SECRET: process.env.ROOMIX_AUTH_SECRET || "",
      ROOMIX_AUTH_DEFAULT_PASSWORD_HASH: process.env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH || "",
      ROOMIX_LOGIN_RATE_LIMIT_MAX: "100",
      ROOMIX_SENSITIVE_RATE_LIMIT_MAX: "1000",
      ROOMIX_AUTH_LOCKOUT_MAX_FAILURES: "3",
      ROOMIX_AUTH_LOCKOUT_WINDOW_MS: "60000",
      ROOMIX_AUTH_LOCKOUT_MS: "900000",
      ROOMIX_MFA_REQUIRED: "false",
      CHANNEL_MANAGER_MODE: "mock",
      PAYMENT_GATEWAY_REAL_CONNECT_ENABLED: "false",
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

  const login = async (email: string, forwardedFor: string, expectedStatus = 200, loginPassword = password) => {
    const response = await api("/api/auth/login", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": forwardedFor,
      },
      body: JSON.stringify({ email, password: loginPassword }),
    });
    const data = await expectJson<{ error?: string; user?: { securityRole?: string; mfaEnabled?: boolean } }>(
      response,
      expectedStatus,
      `login ${email} ${expectedStatus}`,
    );
    return { response, data, setCookie: getSetCookie(response.headers) };
  };

  const invalidExisting = await login("owner@roomix.test", "198.51.100.11", 401, "wrong-password");
  const invalidMissing = await login("intruder@roomix.test", "198.51.100.12", 401, "wrong-password");
  assert.deepEqual(invalidExisting.data, invalidMissing.data, "Invalid login errors must not reveal whether an email exists.");
  assert.equal(invalidExisting.data.error, "INVALID_CREDENTIALS");

  await login("intruder@roomix.test", "198.51.100.13", 401, "wrong-password");
  const locked = await login("intruder@roomix.test", "198.51.100.13", 429, "wrong-password");
  assert.equal(locked.data.error, "RATE_LIMITED", "Failed attempts should create a temporary lockout.");
  const lockedByEmail = await login("intruder@roomix.test", "198.51.100.14", 429, "wrong-password");
  assert.equal(lockedByEmail.data.error, "RATE_LIMITED", "Lockout must apply by email as well as by IP.");

  const superadmin = await login("superadmin@roomix.test", "198.51.100.20");
  assert(superadmin.setCookie.includes("HttpOnly"), "Session cookie must be HttpOnly.");
  assert(superadmin.setCookie.includes("SameSite=Lax"), "Session cookie must use SameSite=Lax.");
  assert(superadmin.setCookie.includes("Secure"), "Session cookie must be Secure when APP_URL is HTTPS.");
  assert(superadmin.setCookie.includes("Max-Age="), "Session cookie must have a TTL.");
  assert.equal(superadmin.data.user?.securityRole, "SUPER_ADMIN_ROOMIX");
  assert.equal(superadmin.data.user?.mfaEnabled, false, "MFA flag disabled must not break current login.");
  assert(superadmin.setCookie, "Valid login must set a session cookie.");

  const superadminCookie = superadmin.setCookie.split(";")[0];
  await expectJson(await api("/api/auth/me", { headers: { cookie: superadminCookie } }), 200, "superadmin me");
  await expectJson(
    await api("/api/properties/prop-qa-alpha/audit-logs", { headers: { cookie: superadminCookie } }),
    200,
    "superadmin audit logs",
  );

  const owner = await login("owner@roomix.test", "198.51.100.21");
  const ownerCookie = owner.setCookie.split(";")[0];
  await expectJson(
    await api("/api/properties/prop-qa-beta/booking-engine/settings", { headers: { cookie: ownerCookie } }),
    403,
    "owner cannot access another property",
  );

  const viewer = await login("viewer.alpha@roomix.test", "198.51.100.22");
  const viewerCookie = viewer.setCookie.split(";")[0];
  await expectJson(
    await api("/api/properties/prop-qa-alpha/finance", { headers: { cookie: viewerCookie } }),
    403,
    "viewer cannot access finance",
  );

  await expectJson(
    await api("/api/auth/me", { headers: { cookie: "roomix_session=invalid" } }),
    401,
    "invalid session returns 401",
  );

  await expectJson(
    await api("/api/auth/logout", {
      method: "POST",
      headers: { cookie: ownerCookie },
    }),
    200,
    "logout",
  );
  await expectJson(await api("/api/auth/me", { headers: { cookie: ownerCookie } }), 401, "revoked session returns 401");

  const expiredToken = "expired-auth-hardening-session-token";
  const dbForExpiry = openRoomixDatabase();
  try {
    dbForExpiry
      .prepare(
        `INSERT INTO auth_sessions (id, tenant_id, user_id, session_hash, expires_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
      )
      .run(
        "session-auth-hardening-expired",
        "tenant-roomix-qa",
        "user-roomix-owner",
        hashSessionToken(expiredToken),
        new Date(Date.now() - 60_000).toISOString(),
      );
  } finally {
    dbForExpiry.close();
  }
  await expectJson(
    await api("/api/auth/me", { headers: { cookie: `roomix_session=${expiredToken}` } }),
    401,
    "expired session returns 401",
  );

  const auditDb = openRoomixDatabase();
  try {
    const rows = auditDb
      .prepare(
        `SELECT action, entity_id, metadata_json
         FROM audit_logs
         WHERE action IN ('login_failed', 'login_lockout', 'login_rate_limited', 'login_success', 'logout', 'session_revoked', 'session_expired')
         ORDER BY created_at ASC`,
      )
      .all() as Array<{ action: string; entity_id?: string | null; metadata_json?: string | null }>;
    const actions = rows.map((row) => row.action);
    for (const expected of ["login_failed", "login_lockout", "login_success", "logout", "session_revoked", "session_expired"]) {
      assert(actions.includes(expected), `audit_logs must include ${expected}`);
    }
    assertNoSensitiveAuthMaterial(rows, "auth audit logs");
  } finally {
    auditDb.close();
  }

  console.log("[auth:hardening:test] Authentication hardening smoke passed");
} finally {
  await stopChild(appProcess);
  await removeTempDir(tempDir);
}
