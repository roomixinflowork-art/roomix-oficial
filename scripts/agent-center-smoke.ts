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
process.env.ROOMIX_AUTH_SECRET = "roomix-agent-center-smoke-secret";
process.env.ROOMIX_LOGIN_RATE_LIMIT_MAX = "100";
process.env.ROOMIX_SENSITIVE_RATE_LIMIT_MAX = "1000";
delete process.env.OPENAI_API_KEY;
delete process.env.ROOMIX_OPENAI_API_KEY;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-agent-center-"));
const databasePath = path.join(tempDir, "roomix.sqlite");
const password = "roomix-agent-center-password";
const seedHashSalt = "roomix-agent-center-salt";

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
    !/sk-[A-Za-z0-9._-]{10,}|Bearer\s+[A-Za-z0-9._-]+|roomix_session=[A-Za-z0-9._-]+|set-cookie:\s*[^;]+|passwordHash|accessTokenEncrypted|refreshTokenEncrypted|apiKeyEncrypted|roomix-agent-center-password/i.test(text),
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
        console.warn(`[agent:center:test] Could not remove temp dir ${dir}: ${error instanceof Error ? error.message : "unknown"}`);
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
    const data = await expectJson<any>(response, 200, `login ${email}`);
    const setCookie = getSetCookie(response.headers);
    assert(setCookie, `login ${email} must set cookie`);
    return { cookie: setCookie.split(";")[0], user: data.user };
  };

  const owner = await login("owner@roomix.test");
  const superadmin = await login("superadmin@roomix.test");

  const ownerSummary = await api("/api/agents/center/summary", {
    headers: { cookie: owner.cookie },
  });
  const ownerSummaryBody = await expectJson<{ error: string }>(ownerSummary, 403, "customer center summary denied");
  assert.equal(ownerSummaryBody.error, "SUPERADMIN_REQUIRED");

  const ownerAuditRun = await api("/api/agents/center/security-audit/run", {
    method: "POST",
    headers: { cookie: owner.cookie, "content-type": "application/json" },
    body: JSON.stringify({ readOnly: false }),
  });
  const ownerAuditBody = await expectJson<{ error: string }>(ownerAuditRun, 403, "customer center audit denied");
  assert.equal(ownerAuditBody.error, "SUPERADMIN_REQUIRED");

  const ownerAnalyze = await api("/api/agents/center/properties/prop-qa-alpha/analyze", {
    method: "POST",
    headers: { cookie: owner.cookie, "content-type": "application/json" },
    body: JSON.stringify({ readOnly: false }),
  });
  const ownerAnalyzeBody = await expectJson<{ error: string }>(ownerAnalyze, 403, "customer center property analysis denied");
  assert.equal(ownerAnalyzeBody.error, "SUPERADMIN_REQUIRED");

  const summary = await expectJson<any>(
    await api("/api/agents/center/summary", { headers: { cookie: superadmin.cookie } }),
    200,
    "superadmin center summary",
  );
  assert(summary.summary?.operationalHealth, "summary must include operational health");
  assert(summary.summary?.security, "summary must include security card data");
  assert(summary.summary?.securityGate, "summary must include security gate card data");
  assert(summary.summary?.llmProvider, "summary must include safe LLM provider metadata");
  assert.equal(summary.summary.llmProvider.provider, "mock", "missing provider key must use fallback provider");
  assert(["PASS", "FAIL", "missing"].includes(summary.summary.securityGate.status), "security gate status must be normalized");
  assert(summary.summary?.agentUsage, "summary must include agent usage");

  const properties = await expectJson<any>(
    await api("/api/agents/center/properties-health", { headers: { cookie: superadmin.cookie } }),
    200,
    "superadmin properties health",
  );
  assert(Array.isArray(properties.properties), "properties health must be an array");
  assert(properties.properties.some((item: any) => item.propertyId === "prop-qa-alpha"), "properties health must include seeded alpha property");

  const securityAudit = await expectJson<any>(
    await api("/api/agents/center/security-audit/run", {
      method: "POST",
      headers: { cookie: superadmin.cookie, "content-type": "application/json" },
      body: JSON.stringify({ readOnly: false }),
    }),
    200,
    "superadmin center security audit run",
  );
  assert.equal(securityAudit.agent, "roomix_security_auditor");
  assert.equal(securityAudit.readOnly, true);
  assert.equal(Array.isArray(securityAudit.actions) && securityAudit.actions.length, 0);

  const propertyAnalysis = await expectJson<any>(
    await api("/api/agents/center/properties/prop-qa-alpha/analyze", {
      method: "POST",
      headers: { cookie: superadmin.cookie, "content-type": "application/json" },
      body: JSON.stringify({ readOnly: false }),
    }),
    200,
    "superadmin center property analysis",
  );
  assert.equal(propertyAnalysis.agent, "roomix_property_ops_analyst");
  assert.equal(propertyAnalysis.readOnly, true);

  const runs = await expectJson<any>(
    await api("/api/agents/center/runs?limit=20", { headers: { cookie: superadmin.cookie } }),
    200,
    "superadmin center runs",
  );
  assert(Array.isArray(runs.runs), "runs must be an array");
  assert(runs.runs.some((run: any) => run.agent === "roomix_security_auditor"), "runs must include security audit");
  assertNoSensitiveLeak(JSON.stringify(runs), "agent center runs payload");

  const audits = await expectJson<any>(
    await api("/api/agents/center/audits", { headers: { cookie: superadmin.cookie } }),
    200,
    "superadmin center audits",
  );
  assert(audits.report?.overallRisk, "audits must include overall risk");
  assert(Array.isArray(audits.report?.findings), "audits must include findings");

  const recommendations = await expectJson<any>(
    await api("/api/agents/center/recommendations", { headers: { cookie: superadmin.cookie } }),
    200,
    "superadmin center recommendations",
  );
  assert(Array.isArray(recommendations.recommendations), "recommendations must be an array");
  assertNoSensitiveLeak(JSON.stringify(recommendations), "agent center recommendations payload");

  await stopChild(appProcess);
  appProcess = null;

  const verifyDb = openRoomixDatabase();
  try {
    const auditCount = (
      verifyDb
        .prepare("SELECT COUNT(*) AS count FROM agent_audit_logs WHERE action = ?")
        .get("agent_chat_started") as { count: number }
    ).count;
    assert(auditCount >= 2, "manual center runs must create agent_audit_logs");

    const toolCallCount = (
      verifyDb
        .prepare("SELECT COUNT(*) AS count FROM agent_tool_calls WHERE tool_name IN (?, ?)")
        .get("getTenantIsolationReport", "getPropertyOverview") as { count: number }
    ).count;
    assert(toolCallCount >= 2, "manual center runs must create safe tool call logs");
  } finally {
    verifyDb.close();
  }

  console.log("[agent:center:test] Roomix Agent Center smoke checks passed.");
} finally {
  await stopChild(appProcess);
  await removeTempDir(tempDir);
}
