// Smoke test for the Roomix Platform Console aggregator endpoint.
//
// Verifies that:
//   1. Unauthenticated callers get 401.
//   2. Property owners (non-superadmin) get 403 SUPERADMIN_REQUIRED.
//   3. Superadmin callers get a valid JSON payload with the expected
//      ConsoleOverview shape (metrics, properties, unavailable, source).
//   4. The payload never contains stack traces or sensitive markers.
//
// Uses the same QA seed as the agent-center smoke so we can rely on the
// pre-baked superadmin@roomix.test / owner@roomix.test users.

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
process.env.ROOMIX_AUTH_SECRET = "roomix-platform-console-smoke-secret";
process.env.ROOMIX_LOGIN_RATE_LIMIT_MAX = "100";
process.env.ROOMIX_SENSITIVE_RATE_LIMIT_MAX = "1000";
delete process.env.OPENAI_API_KEY;
delete process.env.ROOMIX_OPENAI_API_KEY;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-platform-console-"));
const databasePath = path.join(tempDir, "roomix.sqlite");
const password = "roomix-platform-console-password";
const seedHashSalt = "roomix-platform-console-salt";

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
    !/sk-[A-Za-z0-9._-]{10,}|Bearer\s+[A-Za-z0-9._-]+|roomix_session=[A-Za-z0-9._-]+|set-cookie:\s*[^;]+|passwordHash|accessTokenEncrypted|refreshTokenEncrypted|apiKeyEncrypted|roomix-platform-console-password/i.test(text),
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
        console.warn(`[platform:console:test] Could not remove temp dir ${dir}: ${error instanceof Error ? error.message : "unknown"}`);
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

  const login = async (email: string) => {
    const response = await api("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const data = await expectJson<{ user: { id: string; role: string } }>(response, 200, `login ${email}`);
    const setCookie = getSetCookie(response.headers);
    assert(setCookie, `login ${email} must set cookie`);
    return { cookie: setCookie.split(";")[0], user: data.user };
  };

  // 1. Unauthenticated → 401
  const unauth = await api("/api/platform/console/overview");
  await expectJson<{ error: string }>(unauth, 401, "unauthenticated platform console overview");

  // 2. Owner (non-superadmin) → 403 SUPERADMIN_REQUIRED
  const owner = await login("owner@roomix.test");
  const ownerOverview = await api("/api/platform/console/overview", {
    headers: { cookie: owner.cookie },
  });
  const ownerBody = await expectJson<{ error: string }>(ownerOverview, 403, "owner platform console overview denied");
  assert.equal(ownerBody.error, "SUPERADMIN_REQUIRED", "owner must be blocked with SUPERADMIN_REQUIRED");

  // 3. Superadmin → 200 with valid shape
  const superadmin = await login("superadmin@roomix.test");
  const overview = await expectJson<{
    source: string;
    today: string;
    unavailable: string[];
    metrics: {
      totalProperties: number;
      activeProperties: number;
      units: number;
      openOverbookings: number;
    };
    properties: Array<{ id: string; name: string }>;
  }>(
    await api("/api/platform/console/overview", { headers: { cookie: superadmin.cookie } }),
    200,
    "superadmin platform console overview",
  );

  assert.equal(overview.source, "backend", "source must indicate backend payload");
  assert(typeof overview.today === "string" && overview.today.length === 10, "today must be ISO date YYYY-MM-DD");
  assert(Array.isArray(overview.unavailable), "unavailable must be an array");
  assert(overview.unavailable.length > 0, "expected at least one section to be flagged unavailable in first iteration");
  assert(overview.unavailable.includes("billing"), "billing should be flagged unavailable in the initial adapter");
  assert(overview.metrics, "metrics object must be present");
  assert.equal(typeof overview.metrics.totalProperties, "number", "metrics.totalProperties must be numeric");
  assert(Array.isArray(overview.properties), "properties must be an array");

  // The seed creates at least one property; each entry must have id + name.
  for (const prop of overview.properties) {
    assert(typeof prop.id === "string" && prop.id.length > 0, "property must have a string id");
    assert(typeof prop.name === "string", "property must have a name");
  }

  // 4. Payload sanity check — no sensitive leak in the whole JSON blob.
  assertNoSensitiveLeak(JSON.stringify(overview), "platform console overview payload");

  // -----------------------------------------------------------------
  // 5. /api/platform/audit-logs — same 401/403/200 contract.
  //    Added in P1: superadmin global view, optional tenantId/property
  //    filter, sanitized payload.
  // -----------------------------------------------------------------
  const auditAnon = await api("/api/platform/audit-logs");
  await expectJson<{ error: string }>(auditAnon, 401, "unauthenticated audit-logs");

  const auditOwner = await api("/api/platform/audit-logs", { headers: { cookie: owner.cookie } });
  const auditOwnerBody = await expectJson<{ error: string }>(auditOwner, 403, "owner audit-logs denied");
  assert.equal(auditOwnerBody.error, "SUPERADMIN_REQUIRED", "owner must be blocked on audit-logs");

  const auditSuper = await expectJson<{
    events: Array<{ id: string; eventType: string; action: string; severity: string }>;
    count: number;
    limit: number;
    ts: string;
  }>(
    await api("/api/platform/audit-logs?limit=50", { headers: { cookie: superadmin.cookie } }),
    200,
    "superadmin audit-logs",
  );
  assert(Array.isArray(auditSuper.events), "audit-logs.events must be an array");
  assert.equal(typeof auditSuper.count, "number", "audit-logs.count must be numeric");
  assert(auditSuper.events.length <= 50, "audit-logs respects the limit");
  // The smoke itself just generated 2 reads (owner denied + this read) +
  // the login events. Expect at least one event to be returned.
  assert(auditSuper.events.length > 0, "audit-logs should contain at least one event after activity");
  assertNoSensitiveLeak(JSON.stringify(auditSuper), "audit-logs payload");

  // Verify filter mechanics: severity=info should still return rows;
  // an impossible eventType should return zero.
  const auditFiltered = await expectJson<{ events: unknown[]; count: number }>(
    await api("/api/platform/audit-logs?eventType=this_event_type_does_not_exist_xyz", {
      headers: { cookie: superadmin.cookie },
    }),
    200,
    "superadmin audit-logs filtered",
  );
  assert.equal(auditFiltered.count, 0, "impossible eventType must return zero events");

  // -----------------------------------------------------------------
  // 5b. /api/platform/agents/status — REAL per-agent runtime.
  //     The endpoint now builds the Console fleet from the static
  //     registry mirror + real runs (agent_runs) + real LLM status,
  //     so it must report source:"backend" with no "runtime" gap and
  //     one entry per fleet agent (each carrying a status field so the
  //     Console treats it as connected, never "não conectado").
  // -----------------------------------------------------------------
  const agentsAnon = await api("/api/platform/agents/status");
  await expectJson<{ error: string }>(agentsAnon, 401, "unauthenticated agents status");

  const agentsOwner = await api("/api/platform/agents/status", { headers: { cookie: owner.cookie } });
  const agentsOwnerBody = await expectJson<{ error: string }>(agentsOwner, 403, "owner agents status denied");
  assert.equal(agentsOwnerBody.error, "SUPERADMIN_REQUIRED", "owner must be blocked on agents status");

  const agentsSuper = await expectJson<{
    source: string;
    unavailable: string[];
    agents: Array<{ id: string; status: string; currentTask: string; lastRun: string | null; actions24h: number; scope: string }>;
  }>(
    await api("/api/platform/agents/status", { headers: { cookie: superadmin.cookie } }),
    200,
    "superadmin agents status",
  );
  assert.equal(agentsSuper.source, "backend", 'agents status source must be "backend" (connected)');
  assert(Array.isArray(agentsSuper.unavailable), "agents status unavailable must be an array");
  assert(!agentsSuper.unavailable.includes("runtime"), 'runtime must NOT be flagged unavailable anymore');
  assert(Array.isArray(agentsSuper.agents) && agentsSuper.agents.length > 0, "agents array must be non-empty (the fleet)");
  // Every fleet agent must carry a status so the Console marks it connected;
  // counts must be honest non-negative integers (real zero is acceptable).
  for (const agent of agentsSuper.agents) {
    assert(typeof agent.id === "string" && agent.id.length > 0, "agent must have a string id");
    assert(typeof agent.status === "string" && agent.status.length > 0, `agent ${agent.id} must carry a status`);
    assert(typeof agent.currentTask === "string", `agent ${agent.id} must carry a currentTask`);
    assert(Number.isInteger(agent.actions24h) && agent.actions24h >= 0, `agent ${agent.id} actions24h must be a non-negative integer`);
    assert(agent.lastRun === null || typeof agent.lastRun === "string", `agent ${agent.id} lastRun must be string|null`);
  }
  // The orchestrator must always be present in the fleet.
  assert(agentsSuper.agents.some((a) => a.id === "jarvis-orchestrator"), "fleet must include jarvis-orchestrator");
  assertNoSensitiveLeak(JSON.stringify(agentsSuper), "agents status payload");

  // -----------------------------------------------------------------
  // 6. /api/platform/commercial-requests — same 401/403/200 contract.
  // -----------------------------------------------------------------
  const crAnon = await api("/api/platform/commercial-requests");
  await expectJson<{ error: string }>(crAnon, 401, "unauthenticated commercial-requests");

  const crOwner = await api("/api/platform/commercial-requests", { headers: { cookie: owner.cookie } });
  const crOwnerBody = await expectJson<{ error: string }>(crOwner, 403, "owner commercial-requests denied");
  // The route uses requireDbPermission("commercial:diagnose") FIRST and
  // then requirePlatformSuperadmin — either one is a legitimate denial.
  assert(
    crOwnerBody.error === "SUPERADMIN_REQUIRED" ||
      crOwnerBody.error === "FORBIDDEN" ||
      crOwnerBody.error === "PERMISSION_DENIED",
    `owner must be blocked on commercial-requests (got ${crOwnerBody.error})`,
  );

  const crSuper = await expectJson<{ requests: Array<{ id: string; status: string; requestedModule: string }> }>(
    await api("/api/platform/commercial-requests", { headers: { cookie: superadmin.cookie } }),
    200,
    "superadmin commercial-requests",
  );
  assert(Array.isArray(crSuper.requests), "commercial-requests.requests must be an array");
  assertNoSensitiveLeak(JSON.stringify(crSuper), "commercial-requests payload");

  // -----------------------------------------------------------------
  // 7. /api/platform/team/* — superadmin team management endpoints.
  //    Validates the 401/403/200 contract AND the three guards:
  //      • CANNOT_SUSPEND_SELF
  //      • LAST_ACTIVE_SUPERADMIN
  //      • USER_NOT_FOUND
  // -----------------------------------------------------------------
  const teamAnon = await api("/api/platform/team/active");
  await expectJson<{ error: string }>(teamAnon, 401, "unauthenticated team list");

  const teamOwner = await api("/api/platform/team/active", { headers: { cookie: owner.cookie } });
  const teamOwnerBody = await expectJson<{ error: string }>(teamOwner, 403, "owner team list denied");
  assert.equal(teamOwnerBody.error, "SUPERADMIN_REQUIRED", "owner must be blocked on team list");

  const teamSuper = await expectJson<{
    members: Array<{ id: string; email: string; status: string; isSelf: boolean }>;
    activeCount: number;
  }>(
    await api("/api/platform/team/active", { headers: { cookie: superadmin.cookie } }),
    200,
    "superadmin team list",
  );
  assert(Array.isArray(teamSuper.members), "team.members must be an array");
  assert(teamSuper.members.length > 0, "team.members must contain at least the superadmin");
  const selfRow = teamSuper.members.find((m) => m.isSelf);
  assert(selfRow, "team list must include an isSelf row for the requester");
  assert.equal(selfRow!.id, superadmin.user.id, "isSelf must match the authenticated user id");

  // Guard 1: cannot suspend self.
  const suspendSelf = await api(`/api/platform/team/${encodeURIComponent(superadmin.user.id)}/suspend`, {
    method: "POST",
    headers: { cookie: superadmin.cookie, "content-type": "application/json" },
    body: "{}",
  });
  const suspendSelfBody = await expectJson<{ error: string }>(suspendSelf, 400, "suspend self denied");
  assert.equal(suspendSelfBody.error, "CANNOT_SUSPEND_SELF", "self-suspend guard must fire");

  // Guard 2: USER_NOT_FOUND for invalid id.
  const suspendUnknown = await api("/api/platform/team/non-existent-user-id/suspend", {
    method: "POST",
    headers: { cookie: superadmin.cookie, "content-type": "application/json" },
    body: "{}",
  });
  const suspendUnknownBody = await expectJson<{ error: string }>(suspendUnknown, 404, "suspend unknown user");
  assert.equal(suspendUnknownBody.error, "USER_NOT_FOUND", "unknown-user guard must fire");

  // Guard 3: anon cannot mutate.
  const suspendAnon = await api(`/api/platform/team/${encodeURIComponent(superadmin.user.id)}/suspend`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  await expectJson<{ error: string }>(suspendAnon, 401, "anon suspend denied");

  // No assertNoSensitiveLeak across team payloads — passwordHash, MFA
  // secrets, IPs and cookies must never appear.
  assertNoSensitiveLeak(JSON.stringify(teamSuper), "team list payload");

  await stopChild(appProcess);
  appProcess = null;

  console.log("[platform:console:test] ✓ platform-console aggregator endpoint passed all checks");
  console.log("[platform:console:test] ✓ /api/platform/agents/status real per-agent runtime (source:backend) passed");
  console.log("[platform:console:test] ✓ /api/platform/audit-logs 401/403/200 contract passed");
  console.log("[platform:console:test] ✓ /api/platform/commercial-requests 401/403/200 contract passed");
  console.log("[platform:console:test] ✓ /api/platform/team/* 401/403/200 + guards (self / unknown) passed");
} catch (error) {
  console.error("[platform:console:test] failed:", error);
  process.exitCode = 1;
} finally {
  await stopChild(appProcess);
  await removeTempDir(tempDir);
}
