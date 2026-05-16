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
process.env.ROOMIX_AUTH_SECRET = "roomix-agent-recommendations-smoke-secret";
process.env.ROOMIX_LOGIN_RATE_LIMIT_MAX = "100";
process.env.ROOMIX_SENSITIVE_RATE_LIMIT_MAX = "1000";
delete process.env.OPENAI_API_KEY;
delete process.env.ROOMIX_OPENAI_API_KEY;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-agent-recommendations-"));
const databasePath = path.join(tempDir, "roomix.sqlite");
const password = "roomix-agent-recommendations-password";
const seedHashSalt = "roomix-agent-recommendations-salt";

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
    !/sk-[A-Za-z0-9._-]{10,}|Bearer\s+[A-Za-z0-9._-]+|roomix_session=[A-Za-z0-9._-]+|set-cookie:\s*[^;]+|passwordHash|accessTokenEncrypted|refreshTokenEncrypted|apiKeyEncrypted|roomix-agent-recommendations-password/i.test(text),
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
      // wait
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
        console.warn(`[agent:recommendations:test] Could not remove temp dir ${dir}: ${error instanceof Error ? error.message : "unknown"}`);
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

  const denied = await expectJson<{ error: string }>(
    await api("/api/agents/recommendations", { headers: { cookie: owner.cookie } }),
    403,
    "customer recommendations list denied",
  );
  assert.equal(denied.error, "SUPERADMIN_REQUIRED");

  const listRecommendations = async (query = "") =>
    expectJson<{ recommendations: any[] }>(
      await api(`/api/agents/recommendations${query}`, { headers: { cookie: superadmin.cookie } }),
      200,
      `superadmin recommendations ${query || "list"}`,
    );

  const initialList = await listRecommendations("?status=all");
  assert(Array.isArray(initialList.recommendations), "superadmin must list recommendations");

  const runPropertyOps = async () =>
    expectJson<any>(
      await api("/api/agent/chat", {
        method: "POST",
        headers: { cookie: superadmin.cookie, "content-type": "application/json" },
        body: JSON.stringify({
          message: "Como esta essa operacao? Gere follow-up para CS.",
          readOnly: false,
          context: {
            route: "/?view=agent-center",
            userRole: "fake-client-role",
            accountId: "org-roomix-qa",
            propertyId: "prop-qa-alpha",
            selectedEntity: { type: "property", id: "prop-qa-alpha" },
            readOnly: false,
          },
        }),
      }),
      200,
      "superadmin property ops recommendation run",
    );

  const firstRun = await runPropertyOps();
  assert.equal(firstRun.readOnly, true, "agent chat must force readOnly");
  assert.equal(firstRun.agent, "roomix_property_ops_analyst");

  const afterFirst = await listRecommendations("?propertyId=prop-qa-alpha&status=active");
  const followUps = afterFirst.recommendations.filter((item) => item.sourceTool === "createFollowUpRecommendation");
  assert.equal(followUps.length, 1, "createFollowUpRecommendation must persist one active recommendation");
  assert(followUps[0].id, "persisted recommendation must include id");

  await runPropertyOps();
  const afterRepeat = await listRecommendations("?propertyId=prop-qa-alpha&status=active");
  const repeatedFollowUps = afterRepeat.recommendations.filter((item) => item.sourceTool === "createFollowUpRecommendation");
  assert.equal(repeatedFollowUps.length, 1, "repeated follow-up run must not duplicate active recommendation");

  const recommendationId = repeatedFollowUps[0].id;
  const detail = await expectJson<{ recommendation: any }>(
    await api(`/api/agents/recommendations/${encodeURIComponent(recommendationId)}`, {
      headers: { cookie: superadmin.cookie },
    }),
    200,
    "superadmin recommendation detail",
  );
  assert.equal(detail.recommendation.id, recommendationId);
  assertNoSensitiveLeak(JSON.stringify(detail), "recommendation detail payload");

  const summary = await expectJson<any>(
    await api("/api/agents/center/summary", { headers: { cookie: superadmin.cookie } }),
    200,
    "agent center summary with recommendations",
  );
  assert(summary.summary?.recommendations?.total >= 1, "Agent Center summary must count persisted recommendations");

  const inReview = await expectJson<{ recommendation: any }>(
    await api(`/api/agents/recommendations/${encodeURIComponent(recommendationId)}/status`, {
      method: "PATCH",
      headers: { cookie: superadmin.cookie, "content-type": "application/json" },
      body: JSON.stringify({ status: "in_review" }),
    }),
    200,
    "recommendation status in_review",
  );
  assert.equal(inReview.recommendation.status, "in_review");

  const resolved = await expectJson<{ recommendation: any }>(
    await api(`/api/agents/recommendations/${encodeURIComponent(recommendationId)}/resolve`, {
      method: "POST",
      headers: { cookie: superadmin.cookie, "content-type": "application/json" },
      body: JSON.stringify({}),
    }),
    200,
    "recommendation resolve",
  );
  assert.equal(resolved.recommendation.status, "resolved");

  const dismissed = await expectJson<{ recommendation: any }>(
    await api(`/api/agents/recommendations/${encodeURIComponent(recommendationId)}/dismiss`, {
      method: "POST",
      headers: { cookie: superadmin.cookie, "content-type": "application/json" },
      body: JSON.stringify({}),
    }),
    200,
    "recommendation dismiss",
  );
  assert.equal(dismissed.recommendation.status, "dismissed");

  const beforeSecurity = await listRecommendations("?type=security&status=all");
  const securityAudit = await expectJson<any>(
    await api("/api/agents/center/security-audit/run", {
      method: "POST",
      headers: { cookie: superadmin.cookie, "content-type": "application/json" },
      body: JSON.stringify({ readOnly: false }),
    }),
    200,
    "security auditor run creates recommendations when applicable",
  );
  assert.equal(securityAudit.agent, "roomix_security_auditor");
  assert.equal(securityAudit.readOnly, true);
  const afterSecurity = await listRecommendations("?type=security&status=all");
  assert(
    afterSecurity.recommendations.length >= beforeSecurity.recommendations.length,
    "security auditor must not remove security recommendations",
  );

  await stopChild(appProcess);
  appProcess = null;

  const verifyDb = openRoomixDatabase();
  try {
    const recommendationCount = (
      verifyDb
        .prepare("SELECT COUNT(*) AS count FROM agent_recommendations WHERE source_tool = ?")
        .get("createFollowUpRecommendation") as { count: number }
    ).count;
    assert(recommendationCount >= 1, "agent_recommendations must store follow-up recommendation");

    const auditCount = (
      verifyDb
        .prepare("SELECT COUNT(*) AS count FROM agent_audit_logs WHERE action IN (?, ?, ?, ?)")
        .get(
          "agent_recommendation_created",
          "agent_recommendation_status_updated",
          "agent_recommendation_resolved",
          "agent_recommendation_dismissed",
        ) as { count: number }
    ).count;
    assert(auditCount >= 4, "recommendation lifecycle must create agent_audit_logs");
  } finally {
    verifyDb.close();
  }

  console.log("[agent:recommendations:test] Roomix Agent recommendations smoke checks passed.");
} finally {
  await stopChild(appProcess);
  await removeTempDir(tempDir);
}
