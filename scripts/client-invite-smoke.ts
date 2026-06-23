// Roomix — client-account invite flow smoke (#12).
//
// Exercises the token-based create-password invite end to end against a real
// server + temp SQLite DB:
//   1. superadmin logs in and ISSUES an invite (POST /api/platform/clients/accounts)
//      → asserts the returned link uses the SAME query param the frontend reads
//        (?token=...  ==  APP_INVITE_QUERY_PARAM in src/App.tsx).
//   2. reduced roles (e.g. FRONT_DESK) are REJECTED at emission
//      (400 INVITE_ROLE_NOT_SUPPORTED) — least-privilege guard until per-property
//      scoping lands; only TENANT_OWNER is provisionable for now.
//   3. GET /api/auth/invite/:token validates the issued token.
//   4. POST /api/auth/accept-invite enforces the STRONG password policy
//      (no-symbol password → 422) and, with a strong password, activates the
//      account and returns a session cookie (200 + Set-Cookie).
//
// Mirrors the harness shape of auth-hardening-smoke.ts (temp DB, real server).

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
process.env.ROOMIX_AUTH_SECRET = "client-invite-smoke-secret-with-adequate-length";
process.env.ROOMIX_LOGIN_RATE_LIMIT_MAX = "100";
process.env.ROOMIX_SENSITIVE_RATE_LIMIT_MAX = "1000";
process.env.ROOMIX_MFA_REQUIRED = "false";
process.env.CHANNEL_MANAGER_MODE = "mock";
process.env.PAYMENT_GATEWAY_REAL_CONNECT_ENABLED = "false";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-client-invite-"));
const databasePath = path.join(tempDir, "roomix.sqlite");
const superadminPassword = "client-invite-superadmin-pass";
const seedHashSalt = "client-invite-salt";

// The frontend (src/App.tsx) reads the invite token from this query param.
// The issued link MUST use the same name or AcceptInviteScreen never opens.
const APP_INVITE_QUERY_PARAM = "token";
const APP_BASE_URL = "https://roomix.test";

process.env.DATABASE_URL = `file:${databasePath}`;
process.env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH = `scrypt:${seedHashSalt}:${crypto
  .scryptSync(superadminPassword, seedHashSalt, 64)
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
        console.warn(`[client-invite:test] Temporary cleanup skipped: ${message}`);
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
      APP_URL: APP_BASE_URL,
      // Drives the invite link the issuer builds; the smoke asserts the param.
      VITE_APP_URL: APP_BASE_URL,
      ROOMIX_AUTH_SECRET: process.env.ROOMIX_AUTH_SECRET || "",
      ROOMIX_AUTH_DEFAULT_PASSWORD_HASH: process.env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH || "",
      ROOMIX_LOGIN_RATE_LIMIT_MAX: "100",
      ROOMIX_SENSITIVE_RATE_LIMIT_MAX: "1000",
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
    fetch(`${appBaseUrl}${pathName}`, { ...init, headers: { ...(init.headers || {}) } });

  // --- 1. superadmin login -----------------------------------------------
  const loginResponse = await api("/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.10" },
    body: JSON.stringify({ email: "superadmin@roomix.test", password: superadminPassword }),
  });
  await expectJson(loginResponse, 200, "superadmin login");
  const superadminCookie = getSetCookie(loginResponse.headers).split(";")[0];
  assert(superadminCookie, "superadmin login must set a session cookie");

  const authedJson = (pathName: string, body: unknown) =>
    api(pathName, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: superadminCookie },
      body: JSON.stringify(body),
    });

  // --- 2. reduced role rejected at emission (least privilege) --------------
  const reducedRoleResponse = await authedJson("/api/platform/clients/accounts", {
    email: "frontdesk.invitee@roomix.test",
    name: "Front Desk Invitee",
    role: "FRONT_DESK",
  });
  const reducedRoleBody = await expectJson<{ error?: string }>(
    reducedRoleResponse,
    400,
    "reduced role rejected",
  );
  assert.equal(
    reducedRoleBody.error,
    "INVITE_ROLE_NOT_SUPPORTED",
    "reduced roles (FRONT_DESK) must be rejected with INVITE_ROLE_NOT_SUPPORTED until per-property scoping lands",
  );

  // --- 3. issue a TENANT_OWNER invite + assert link param -----------------
  const inviteeEmail = "owner.invitee@roomix.test";
  const issueResponse = await authedJson("/api/platform/clients/accounts", {
    email: inviteeEmail,
    name: "Owner Invitee",
    role: "TENANT_OWNER",
  });
  const issued = await expectJson<{
    account?: { role?: string; status?: string };
    invite?: { token?: string; link?: string };
  }>(issueResponse, 200, "issue owner invite");

  assert.equal(issued.account?.role, "TENANT_OWNER", "issued account role must be TENANT_OWNER");
  assert.equal(issued.account?.status, "invited", "issued account must start as invited");
  const issuedToken = issued.invite?.token || "";
  const issuedLink = issued.invite?.link || "";
  assert(issuedToken, "issue response must return the plaintext token (manual delivery)");

  // The link the server builds MUST use the same query param the frontend reads.
  const linkUrl = new URL(issuedLink);
  assert.equal(
    linkUrl.searchParams.get(APP_INVITE_QUERY_PARAM),
    issuedToken,
    `invite link must carry the token under ?${APP_INVITE_QUERY_PARAM}= (frontend APP_INVITE_QUERY_PARAM). Got: ${issuedLink}`,
  );
  assert(
    !issuedLink.includes("invite-token="),
    `invite link must NOT use the stale ?invite-token= param. Got: ${issuedLink}`,
  );

  // --- 4. GET /invite/:token validates ------------------------------------
  const validateResponse = await api(`/api/auth/invite/${encodeURIComponent(issuedToken)}`);
  const validateBody = await expectJson<{ email?: string; valid?: boolean }>(
    validateResponse,
    200,
    "validate invite token",
  );
  assert.equal(validateBody.valid, true, "issued token must validate");
  assert.equal(validateBody.email, inviteeEmail, "validate must echo the invitee email");

  // --- 5. accept-invite enforces the STRONG password policy ---------------
  // No-symbol password: passes the old weak policy but fails the strong one.
  const weakAcceptResponse = await api("/api/auth/accept-invite", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: issuedToken, password: "Abcdefgh1234" }),
  });
  const weakAcceptBody = await expectJson<{ error?: string; failures?: string[] }>(
    weakAcceptResponse,
    422,
    "weak (no-symbol) password rejected",
  );
  assert.equal(weakAcceptBody.error, "PASSWORD_WEAK", "no-symbol password must be 422 PASSWORD_WEAK");
  assert(
    Array.isArray(weakAcceptBody.failures) && weakAcceptBody.failures.includes("symbol"),
    "422 response must report the 'symbol' failure from the strong policy",
  );

  // Strong password: activates the account + establishes a session.
  const strongAcceptResponse = await api("/api/auth/accept-invite", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: issuedToken, password: "Str0ng!Invite#2026" }),
  });
  const strongAcceptBody = await expectJson<{ user?: { email?: string } }>(
    strongAcceptResponse,
    200,
    "strong password accepted",
  );
  const sessionCookie = getSetCookie(strongAcceptResponse.headers);
  assert(sessionCookie.includes("roomix_session="), "accept-invite must set a session cookie");
  assert(sessionCookie.includes("HttpOnly"), "session cookie must be HttpOnly");

  // The new client is logged straight in.
  const meResponse = await api("/api/auth/me", { headers: { cookie: sessionCookie.split(";")[0] } });
  await expectJson(meResponse, 200, "new client session is live");

  // Single-use: the consumed token must no longer validate.
  const replayResponse = await api(`/api/auth/invite/${encodeURIComponent(issuedToken)}`);
  await expectJson(replayResponse, 400, "consumed token must no longer validate");

  console.log("[client-invite:test] Client-account invite flow smoke passed");
} finally {
  await stopChild(appProcess);
  await removeTempDir(tempDir);
}
