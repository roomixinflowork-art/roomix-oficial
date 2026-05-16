import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";

process.env.NODE_ENV = "test";
process.env.ROOMIX_DATABASE_PROVIDER = "sqlite";
process.env.ROOMIX_AUTH_SECRET = "roomix-agent-users-permissions-smoke-secret";
process.env.ROOMIX_LOGIN_RATE_LIMIT_MAX = "100";
process.env.ROOMIX_SENSITIVE_RATE_LIMIT_MAX = "1000";
delete process.env.OPENAI_API_KEY;
delete process.env.ROOMIX_OPENAI_API_KEY;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-agent-users-permissions-"));
const databasePath = path.join(tempDir, "roomix.sqlite");
const password = "roomix-agent-users-permissions-password";
const seedHashSalt = "roomix-agent-users-permissions-salt";
const riskPropertyId = "prop-qa-no-users";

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

const assertNoSensitiveLeak = (text: string, label: string) => {
  assert(!/<!doctype html|<html[\s>]/i.test(text), `${label}: API response must not be HTML`);
  assert(!/\bat\s+.+:\d+:\d+/.test(text), `${label}: response leaked stack trace`);
  assert(
    !/password_hash|passwordHash|\"password\"|password:|Bearer\s+[A-Za-z0-9._-]+|roomix_session=[A-Za-z0-9._-]+|set-cookie:\s*[^;]+|session_hash|sessionToken|auth_sessions|accessToken|refreshToken|clientSecret|secretKey|apiKey|permissions_json|admin\.alpha@roomix\.test|roomix-agent-users-permissions-password/i.test(text),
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
        console.warn(`[agent:users-permissions:test] Could not remove temp dir ${dir}: ${error instanceof Error ? error.message : "unknown"}`);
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
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO properties (id, tenant_id, organization_id, workspace_id, name, code, status, timezone, currency, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'active', 'America/Sao_Paulo', 'BRL', ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, status = excluded.status, updated_at = excluded.updated_at, deleted_at = NULL`,
    ).run(
      riskPropertyId,
      "tenant-roomix-qa",
      "org-roomix-qa",
      `ws-${riskPropertyId}`,
      "Roomix QA Sem Usuarios",
      "QA-NO-USERS",
      now,
      now,
    );
    db.prepare("DELETE FROM user_property_access WHERE property_id = ?").run(riskPropertyId);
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

  const ownerCookie = await login("owner@roomix.test");
  const superadminCookie = await login("superadmin@roomix.test");

  const customerResponse = await expectJson<any>(
    await api("/api/agent/chat", {
      method: "POST",
      headers: { cookie: ownerCookie, "content-type": "application/json" },
      body: JSON.stringify({
        message: "Como esta essa operacao?",
        readOnly: false,
        context: { route: "/?view=property", propertyId: "prop-qa-alpha", readOnly: false },
      }),
    }),
    200,
    "customer property ops users permissions aggregate",
  );
  assert.equal(customerResponse.readOnly, true, "agent chat must force readOnly");
  assert(!JSON.stringify(customerResponse).includes("accessEntries"), "customer response must not expose nominal access entries");

  const forbidden = await expectJson<{ error: string }>(
    await api("/api/agent/chat", {
      method: "POST",
      headers: { cookie: ownerCookie, "content-type": "application/json" },
      body: JSON.stringify({
        message: "Como esta essa operacao?",
        context: { route: "/?view=property", propertyId: "prop-qa-beta" },
      }),
    }),
    403,
    "customer cross-property users permissions denied",
  );
  assert.equal(forbidden.error, "PROPERTY_FORBIDDEN");

  const superadminResponse = await expectJson<any>(
    await api("/api/agent/chat", {
      method: "POST",
      headers: { cookie: superadminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        message: "Audite usuarios e permissoes desta propriedade.",
        context: { route: "/?view=agent-center", propertyId: "prop-qa-alpha" },
      }),
    }),
    200,
    "superadmin users permissions agent chat",
  );
  const superadminText = JSON.stringify(superadminResponse);
  assert(superadminText.includes("Usuarios e permissoes"), "security auditor should include users permissions analysis");

  const propertiesHealth = await expectJson<any>(
    await api("/api/agents/center/properties-health", { headers: { cookie: superadminCookie } }),
    200,
    "agent center properties health users permissions",
  );
  const alphaHealth = propertiesHealth.properties.find((item: any) => item.propertyId === "prop-qa-alpha");
  assert(alphaHealth?.usersPermissions, "Agent Center property detail payload must include usersPermissions");
  assert(alphaHealth.usersPermissions.activeUsersCount >= 1, "usersPermissions should count active users");
  assert(Array.isArray(alphaHealth.usersPermissions.roles), "usersPermissions should include roles");

  const coverage = await expectJson<any>(
    await api("/api/agents/center/module-coverage", { headers: { cookie: superadminCookie } }),
    200,
    "module coverage users permissions",
  );
  const usersCoverage = coverage.coverage.modules.find((item: any) => item.module === "users_permissions");
  assert(usersCoverage, "module coverage must include users_permissions");
  assert.equal(usersCoverage.readOnlyTool, true);
  assert.equal(usersCoverage.realData, true);
  assert.equal(usersCoverage.tenantGuard, true);
  assert.equal(usersCoverage.tested, true);
  assert.equal(usersCoverage.coverage, "good");

  const riskyPayload = {
    message: "Audite usuarios e permissoes desta propriedade.",
    context: { route: "/?view=agent-center", propertyId: riskPropertyId },
  };
  await expectJson<any>(
    await api("/api/agent/chat", {
      method: "POST",
      headers: { cookie: superadminCookie, "content-type": "application/json" },
      body: JSON.stringify(riskyPayload),
    }),
    200,
    "superadmin risky users permissions first run",
  );
  await expectJson<any>(
    await api("/api/agent/chat", {
      method: "POST",
      headers: { cookie: superadminCookie, "content-type": "application/json" },
      body: JSON.stringify(riskyPayload),
    }),
    200,
    "superadmin risky users permissions second run",
  );
  const recommendations = await expectJson<any>(
    await api("/api/agents/recommendations?search=Revisar%20usuarios%20e%20permissoes&status=active", {
      headers: { cookie: superadminCookie },
    }),
    200,
    "users permissions recommendations",
  );
  const permissionRecommendations = recommendations.recommendations.filter(
    (item: any) => item.propertyId === riskPropertyId && item.title === "Revisar usuarios e permissoes da propriedade",
  );
  assert.equal(permissionRecommendations.length, 1, "users permissions recommendation must be deduplicated");

  const gate = spawnSync(process.execPath, [tsxCli, "scripts/agent-security-gate.ts"], {
    cwd: root,
    env: process.env,
    encoding: "utf8",
  });
  assert.equal(gate.status, 0, `security gate must pass. stdout=${gate.stdout} stderr=${gate.stderr}`);

  console.log("[agent:users-permissions:test] Roomix Agent users permissions smoke checks passed.");
} finally {
  await stopChild(appProcess);
  await removeTempDir(tempDir);
}
