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
process.env.ROOMIX_AUTH_SECRET = "language-preference-smoke-secret";
process.env.ROOMIX_LOGIN_RATE_LIMIT_MAX = "100";
process.env.ROOMIX_SENSITIVE_RATE_LIMIT_MAX = "1000";
process.env.ROOMIX_MFA_REQUIRED = "false";
process.env.CHANNEL_MANAGER_MODE = "mock";
process.env.PAYMENT_GATEWAY_REAL_CONNECT_ENABLED = "false";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-language-pref-"));
const databasePath = path.join(tempDir, "roomix.sqlite");
const password = "language-preference-password";
const seedHashSalt = "language-preference-salt";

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
    if (child.exitCode !== null) throw new Error(`App exited early (${child.exitCode}):\n${output.join("")}`);
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return;
    } catch {
      // Wait until the temporary server is ready.
    }
    await delay(250);
  }
  throw new Error(`Timed out waiting for app:\n${output.join("")}`);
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
        console.warn(`[auth:language:test] Temporary cleanup skipped: ${error instanceof Error ? error.message : "unknown"}`);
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
  assert(!/password_hash|passwordHash|"password"|roomix_session=|set-cookie|session_hash/i.test(text), `${label}: response leaked sensitive markers`);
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
      ROOMIX_MFA_REQUIRED: "false",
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
    const body = await expectJson<{ user: { id: string; email: string; preferredLanguage: string } }>(
      response,
      200,
      `login ${email}`,
    );
    const setCookie = getSetCookie(response.headers);
    assert(setCookie, `login ${email} must set session cookie`);
    return { cookie: setCookie.split(";")[0], user: body.user };
  };

  const admin = await login("admin.alpha@roomix.test");
  assert.equal(admin.user.preferredLanguage, "pt-BR", "seeded user must default to pt-BR");

  await expectJson(
    await api("/api/auth/preferences", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ preferredLanguage: "es" }),
    }),
    401,
    "anonymous cannot update language preference",
  );

  const updated = await expectJson<{ user: { id: string; preferredLanguage: string } }>(
    await api("/api/auth/preferences", {
      method: "PATCH",
      headers: { cookie: admin.cookie, "content-type": "application/json" },
      body: JSON.stringify({
        userId: "user-roomix-alpha-viewer",
        preferredLanguage: "es",
      }),
    }),
    200,
    "authenticated user updates own language preference",
  );
  assert.equal(updated.user.id, admin.user.id, "language endpoint must ignore client-supplied userId");
  assert.equal(updated.user.preferredLanguage, "es", "updated user must return persisted language");

  const me = await expectJson<{ user: { id: string; preferredLanguage: string } }>(
    await api("/api/auth/me", { headers: { cookie: admin.cookie } }),
    200,
    "auth me after language update",
  );
  assert.equal(me.user.id, admin.user.id, "auth me must still resolve same session user");
  assert.equal(me.user.preferredLanguage, "es", "auth me must expose persisted language");

  const viewer = await login("viewer.alpha@roomix.test");
  assert.equal(viewer.user.preferredLanguage, "pt-BR", "client body userId must not update another user's language");

  const verifyDb = openRoomixDatabase();
  try {
    const rows = verifyDb
      .prepare("SELECT id, preferred_language FROM users WHERE id IN (?, ?) ORDER BY id ASC")
      .all(admin.user.id, "user-roomix-alpha-viewer") as Array<{ id: string; preferred_language: string }>;
    const byId = new Map(rows.map((row) => [row.id, row.preferred_language]));
    assert.equal(byId.get(admin.user.id), "es", "admin language must persist in users.preferred_language");
    assert.equal(byId.get("user-roomix-alpha-viewer"), "pt-BR", "viewer language must remain unchanged");
  } finally {
    verifyDb.close();
  }

  console.log("[auth:language:test] User language preference checks passed.");
} finally {
  await stopChild(appProcess);
  await removeTempDir(tempDir);
}

