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
process.env.ROOMIX_AUTH_SECRET = "roomix-internal-users-smoke-secret";
process.env.ROOMIX_LOGIN_RATE_LIMIT_MAX = "100";
process.env.ROOMIX_SENSITIVE_RATE_LIMIT_MAX = "1000";
delete process.env.OPENAI_API_KEY;
delete process.env.ROOMIX_OPENAI_API_KEY;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-internal-users-"));
const databasePath = path.join(tempDir, "roomix.sqlite");
const seedPassword = "roomix-internal-users-password";
const employeePassword = "roomix-Employee-123!";
const seedHashSalt = "roomix-internal-users-salt";

process.env.DATABASE_URL = `file:${databasePath}`;
process.env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH = `scrypt:${seedHashSalt}:${crypto
  .scryptSync(seedPassword, seedHashSalt, 64)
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

const assertNoSensitiveLeak = (text: string, label: string) => {
  assert(!/<!doctype html|<html[\s>]/i.test(text), `${label}: API response must not be HTML`);
  assert(!/\bat\s+.+:\d+:\d+/.test(text), `${label}: response leaked stack trace`);
  assert(
    !/sk-[A-Za-z0-9._-]{10,}|Bearer\s+[A-Za-z0-9._-]+|roomix_session=[A-Za-z0-9._-]+|passwordHash|accessTokenEncrypted|refreshTokenEncrypted|apiKeyEncrypted|roomix-internal-users-password/i.test(text),
    `${label}: response leaked sensitive markers`,
  );
};

const expectJson = async <T = unknown>(response: Response, expectedStatus: number, label: string): Promise<T> => {
  const text = await response.text();
  assert.equal(response.status, expectedStatus, `${label}: expected ${expectedStatus}, got ${response.status}. Body: ${text}`);
  assert(response.headers.get("content-type")?.includes("application/json"), `${label}: expected JSON response`);
  assertNoSensitiveLeak(text, label);
  return text ? (JSON.parse(text) as T) : ({} as T);
};

const waitForApp = async (baseUrl: string, child: ChildProcessWithoutNullStreams, output: string[]) => {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`App exited early (${child.exitCode}): ${output.join("\n")}`);
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return;
    } catch {
      // keep waiting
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
  if (!exited && child.exitCode === null) {
    child.kill("SIGKILL");
    await Promise.race([waitForExit(), delay(2_000)]);
  }
  await delay(250);
};

const removeTempDir = async (dir: string) => {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      return;
    } catch (error) {
      if (attempt === 5) {
        console.warn(`[internal-users:test] Could not remove temp dir ${dir}: ${error instanceof Error ? error.message : "unknown"}`);
        return;
      }
      await delay(250 * (attempt + 1));
    }
  }
};

let appProcess: ChildProcessWithoutNullStreams | null = null;

try {
  const { openRoomixDatabase } = await import("../server/db/database.ts");
  const { seedQaFoundation } = await import("./db-seed.ts");
  const db = openRoomixDatabase();
  try {
    seedQaFoundation(db);
    db.prepare(
      `UPDATE users
       SET account_type = 'OWNER', security_role = 'SUPER_ADMIN_ROOMIX', status = 'active', updated_at = ?
       WHERE email = 'owner@roomix.test'`,
    ).run(new Date().toISOString());
    db.prepare(
      `UPDATE users
       SET account_type = 'SUPER_ADMIN', security_role = 'SUPER_ADMIN_ROOMIX', status = 'active', updated_at = ?
       WHERE email = 'superadmin@roomix.test'`,
    ).run(new Date().toISOString());
    db.prepare(
      `UPDATE users
       SET account_type = 'EMPLOYEE', security_role = 'VIEWER', status = 'active', updated_at = ?
       WHERE email = 'viewer.alpha@roomix.test'`,
    ).run(new Date().toISOString());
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
      DATABASE_URL: `file:${databasePath}`,
      ROOMIX_DATABASE_PROVIDER: "sqlite",
      NODE_ENV: "test",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  appProcess.stdout.on("data", (chunk) => output.push(String(chunk)));
  appProcess.stderr.on("data", (chunk) => output.push(String(chunk)));
  await waitForApp(appBaseUrl, appProcess, output);

  const api = (pathName: string, init: RequestInit = {}) => fetch(`${appBaseUrl}${pathName}`, init);

  const login = async (email: string, password = seedPassword) => {
    const response = await api("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const data = await expectJson<{ user: { id: string; email: string; securityRole: string; accountType?: string } }>(
      response,
      200,
      `login ${email}`,
    );
    const setCookie = getSetCookie(response.headers);
    assert(setCookie, `login ${email} must set cookie`);
    return { cookie: setCookie.split(";")[0], user: data.user };
  };

  const owner = await login("owner@roomix.test");
  const superadmin = await login("superadmin@roomix.test");
  const customer = await login("reception@roomix.test");

  const anonList = await api("/api/platform/internal-users");
  await expectJson<{ error: string }>(anonList, 401, "anon internal users list");

  const customerList = await api("/api/platform/internal-users", { headers: { cookie: customer.cookie } });
  const customerListBody = await expectJson<{ error: string }>(customerList, 403, "customer internal users list");
  assert.equal(customerListBody.error, "SUPERADMIN_REQUIRED", "customer must be blocked by backend authz");

  const superList = await expectJson<{ members: Array<{ accountType: string; isSelf: boolean }>; activeCount: number }>(
    await api("/api/platform/internal-users", { headers: { cookie: superadmin.cookie } }),
    200,
    "superadmin internal users list",
  );
  assert(superList.members.some((member) => member.accountType === "OWNER"), "list must include an OWNER");
  assert(superList.members.some((member) => member.isSelf), "list must identify the requester row");

  const superAdminInviteEmail = `super-denied-${Date.now()}@roomix.test`;
  const superCreatesSuper = await api("/api/platform/internal-users", {
    method: "POST",
    headers: { cookie: superadmin.cookie, "content-type": "application/json" },
    body: JSON.stringify({ email: superAdminInviteEmail, name: "Denied Admin", accountType: "SUPER_ADMIN" }),
  });
  const superCreatesSuperBody = await expectJson<{ error: string }>(
    superCreatesSuper,
    403,
    "superadmin cannot create another superadmin",
  );
  assert.equal(superCreatesSuperBody.error, "OWNER_REQUIRED", "only OWNER can create/promote SUPER_ADMIN");

  const employeeEmail = `employee-${Date.now()}@roomix.test`;
  const createEmployee = await expectJson<{
    user: { id: string; email: string; accountType: string; securityRole: string; status: string; propertyIds: string[] };
  }>(
    await api("/api/platform/internal-users", {
      method: "POST",
      headers: { cookie: owner.cookie, "content-type": "application/json" },
      body: JSON.stringify({
        email: employeeEmail,
        name: "Funcionario Interno QA",
        accountType: "EMPLOYEE",
        securityRole: "VIEWER",
        propertyIds: ["prop-qa-alpha"],
        reason: "smoke create employee",
      }),
    }),
    201,
    "owner creates employee invite",
  );
  assert.equal(createEmployee.user.accountType, "EMPLOYEE");
  assert.equal(createEmployee.user.securityRole, "VIEWER");
  assert.deepEqual(createEmployee.user.propertyIds, ["prop-qa-alpha"]);

  const invites = await expectJson<{ invites: Array<{ email: string; accountType: string; securityRole: string }> }>(
    await api("/api/platform/internal-users/invites", { headers: { cookie: owner.cookie } }),
    200,
    "owner lists internal invites",
  );
  assert(invites.invites.some((invite) => invite.email === employeeEmail && invite.accountType === "EMPLOYEE"));

  const firstAccess = await api("/api/platform/auth/first-access", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: employeeEmail, password: employeePassword, name: "Funcionario Interno QA" }),
  });
  const firstAccessBody = await expectJson<{
    user: {
      id: string;
      accountType: string;
      securityRole: string;
      isInternalAccount: boolean;
      commercialGatesApply: boolean;
      propertyIds: string[];
    };
  }>(firstAccess, 200, "employee first access");
  const employeeCookie = getSetCookie(firstAccess.headers).split(";")[0];
  assert(employeeCookie, "first access must set an employee session cookie");
  assert.equal(firstAccessBody.user.accountType, "EMPLOYEE");
  assert.equal(firstAccessBody.user.securityRole, "VIEWER");
  assert.equal(firstAccessBody.user.isInternalAccount, true);
  assert.equal(firstAccessBody.user.commercialGatesApply, false);
  assert.deepEqual(firstAccessBody.user.propertyIds, ["prop-qa-alpha"], "employee must not receive global property scope");

  const employeePrivilegeAttempt = await api("/api/platform/internal-users", { headers: { cookie: employeeCookie } });
  const employeePrivilegeBody = await expectJson<{ error: string }>(
    employeePrivilegeAttempt,
    403,
    "employee cannot manage internal users",
  );
  assert.equal(employeePrivilegeBody.error, "SUPERADMIN_REQUIRED");

  const suspendEmployee = await expectJson<{ user: { status: string }; sessionsRevoked: boolean }>(
    await api(`/api/platform/internal-users/${encodeURIComponent(firstAccessBody.user.id)}/suspend`, {
      method: "POST",
      headers: { cookie: superadmin.cookie, "content-type": "application/json" },
      body: JSON.stringify({ reason: "smoke suspension" }),
    }),
    200,
    "superadmin suspends employee",
  );
  assert.equal(suspendEmployee.user.status, "suspended");
  assert.equal(suspendEmployee.sessionsRevoked, true);

  await expectJson<{ error: string }>(
    await api("/api/auth/me", { headers: { cookie: employeeCookie } }),
    401,
    "suspended employee old session is rejected",
  );

  const reactivateEmployee = await expectJson<{ user: { status: string } }>(
    await api(`/api/platform/internal-users/${encodeURIComponent(firstAccessBody.user.id)}/reactivate`, {
      method: "POST",
      headers: { cookie: superadmin.cookie, "content-type": "application/json" },
      body: JSON.stringify({ reason: "smoke reactivation" }),
    }),
    200,
    "superadmin reactivates employee",
  );
  assert.equal(reactivateEmployee.user.status, "active");

  const employeeLogin = await login(employeeEmail, employeePassword);
  const roleChange = await expectJson<{ user: { securityRole: string; propertyIds: string[] }; sessionsRevoked: boolean }>(
    await api(`/api/platform/internal-users/${encodeURIComponent(firstAccessBody.user.id)}/role`, {
      method: "PATCH",
      headers: { cookie: superadmin.cookie, "content-type": "application/json" },
      body: JSON.stringify({
        accountType: "EMPLOYEE",
        securityRole: "MANAGER",
        propertyIds: ["prop-qa-alpha"],
        reason: "smoke role change",
      }),
    }),
    200,
    "superadmin changes employee role",
  );
  assert.equal(roleChange.user.securityRole, "MANAGER");
  assert.deepEqual(roleChange.user.propertyIds, ["prop-qa-alpha"]);
  assert.equal(roleChange.sessionsRevoked, true);

  await expectJson<{ error: string }>(
    await api("/api/auth/me", { headers: { cookie: employeeLogin.cookie } }),
    401,
    "employee old session after role change is rejected",
  );

  const employeeLoginAfterRole = await login(employeeEmail, employeePassword);
  const employeeMe = await expectJson<{
    user: { securityRole: string; accountType: string; commercialGatesApply: boolean; propertyIds: string[] };
  }>(
    await api("/api/auth/me", { headers: { cookie: employeeLoginAfterRole.cookie } }),
    200,
    "employee role reflected after re-login",
  );
  assert.equal(employeeMe.user.securityRole, "MANAGER");
  assert.equal(employeeMe.user.accountType, "EMPLOYEE");
  assert.equal(employeeMe.user.commercialGatesApply, false);
  assert.deepEqual(employeeMe.user.propertyIds, ["prop-qa-alpha"]);

  const revokeEmployee = await expectJson<{ user: { status: string }; sessionsRevoked: boolean }>(
    await api(`/api/platform/internal-users/${encodeURIComponent(firstAccessBody.user.id)}/revoke`, {
      method: "POST",
      headers: { cookie: superadmin.cookie, "content-type": "application/json" },
      body: JSON.stringify({ reason: "smoke revoke" }),
    }),
    200,
    "superadmin revokes employee",
  );
  assert.equal(revokeEmployee.user.status, "revoked");
  assert.equal(revokeEmployee.sessionsRevoked, true);

  await expectJson<{ error: string }>(
    await api("/api/auth/me", { headers: { cookie: employeeLoginAfterRole.cookie } }),
    401,
    "revoked employee old session is rejected",
  );
  await expectJson<{ error: string }>(
    await api("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: employeeEmail, password: employeePassword }),
    }),
    401,
    "revoked employee cannot log in",
  );

  const lastOwnerDemotion = await api(`/api/platform/internal-users/${encodeURIComponent(owner.user.id)}/role`, {
    method: "PATCH",
    headers: { cookie: owner.cookie, "content-type": "application/json" },
    body: JSON.stringify({ accountType: "SUPER_ADMIN", reason: "smoke last owner guard" }),
  });
  const lastOwnerDemotionBody = await expectJson<{ error: string }>(
    lastOwnerDemotion,
    400,
    "last owner cannot be demoted",
  );
  assert.equal(lastOwnerDemotionBody.error, "LAST_OWNER_GUARD");

  const ownerCreatesSuper = await expectJson<{ user: { accountType: string; securityRole: string } }>(
    await api("/api/platform/internal-users", {
      method: "POST",
      headers: { cookie: owner.cookie, "content-type": "application/json" },
      body: JSON.stringify({
        email: `super-allowed-${Date.now()}@roomix.test`,
        name: "Novo Superadmin",
        accountType: "SUPER_ADMIN",
        reason: "smoke owner creates superadmin",
      }),
    }),
    201,
    "owner creates superadmin invite",
  );
  assert.equal(ownerCreatesSuper.user.accountType, "SUPER_ADMIN");
  assert.equal(ownerCreatesSuper.user.securityRole, "SUPER_ADMIN_ROOMIX");

  const audit = await expectJson<{ events: Array<{ action: string; metadata: { authInvalidated?: boolean } }> }>(
    await api(`/api/platform/internal-users/${encodeURIComponent(firstAccessBody.user.id)}/audit`, {
      headers: { cookie: owner.cookie },
    }),
    200,
    "employee audit history",
  );
  const actions = audit.events.map((event) => event.action);
  assert(actions.includes("platform_internal_users.suspended"), "audit must contain suspension");
  assert(actions.includes("platform_internal_users.role_updated"), "audit must contain role change");
  assert(actions.includes("platform_internal_users.revoked"), "audit must contain revocation");
  assert(audit.events.some((event) => event.metadata.authInvalidated === true), "audit must record auth invalidation");

  await stopChild(appProcess);
  appProcess = null;

  console.log("[internal-users:test] ✓ internal user API authorization rules passed");
  console.log("[internal-users:test] ✓ first access preserves explicit employee property scope");
  console.log("[internal-users:test] ✓ suspension/role-change/revocation reject old sessions");
  console.log("[internal-users:test] ✓ last OWNER guard and audit trail passed");
} catch (error) {
  console.error("[internal-users:test] failed:", error);
  process.exitCode = 1;
} finally {
  await stopChild(appProcess);
  await removeTempDir(tempDir);
}
