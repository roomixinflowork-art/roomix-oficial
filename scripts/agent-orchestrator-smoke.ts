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
process.env.ROOMIX_AUTH_SECRET = "roomix-agent-orchestrator-smoke-secret";
process.env.ROOMIX_LOGIN_RATE_LIMIT_MAX = "100";
process.env.ROOMIX_SENSITIVE_RATE_LIMIT_MAX = "1000";
delete process.env.OPENAI_API_KEY;
delete process.env.ROOMIX_OPENAI_API_KEY;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-agent-orchestrator-"));
const databasePath = path.join(tempDir, "roomix.sqlite");
const password = "roomix-agent-orchestrator-password";
const seedHashSalt = "roomix-agent-orchestrator-salt";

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

const expectJson = async <T = any>(response: Response, expectedStatus: number, label: string): Promise<T> => {
  const text = await response.text();
  assert.equal(response.status, expectedStatus, `${label}: expected ${expectedStatus}, got ${response.status}. Body: ${text}`);
  assert(
    response.headers.get("content-type")?.includes("application/json"),
    `${label}: expected JSON response`,
  );
  assert(!/<!doctype html|<html[\s>]/i.test(text), `${label}: API response must not be HTML`);
  assert(
    !/sk-[A-Za-z0-9._-]{10,}|Bearer\s+[A-Za-z0-9._-]+|roomix_session=[A-Za-z0-9._-]+|set-cookie:\s*[^;]+|tok_live_sensitive|secret-value/i.test(text),
    `${label}: response leaked sensitive markers`,
  );
  return text ? JSON.parse(text) : ({} as T);
};

const waitForApp = async (baseUrl: string, child: ChildProcessWithoutNullStreams, output: string[]) => {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (child.exitCode !== null) {
      throw new Error(`App exited early (${child.exitCode}): ${output.join("\n")}`);
    }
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
        console.warn(`[agent:chat:test] Could not remove temp dir ${dir}: ${error instanceof Error ? error.message : "unknown"}`);
        return;
      }
      await delay(250 * (attempt + 1));
    }
  }
};

const verifySkillFiles = () => {
  const requiredSkills = [
    "using-agent-skills",
    "spec-driven-development",
    "planning-and-task-breakdown",
    "incremental-implementation",
    "test-driven-development",
    "context-engineering",
    "frontend-ui-engineering",
    "api-and-interface-design",
    "security-and-hardening",
    "code-review-and-quality",
    "performance-optimization",
    "documentation-and-adrs",
    "roomix-product-context",
    "roomix-multitenant-security",
    "roomix-property-operations",
    "roomix-agent-orchestration",
    "roomix-agent-ui",
    "roomix-fnrh-compliance",
  ];
  for (const skill of requiredSkills) {
    const skillPath = path.join(root, ".agents", "skills", skill, "SKILL.md");
    const body = fs.readFileSync(skillPath, "utf8");
    assert(body.includes(`name: ${skill}`), `${skill} must declare name`);
    assert(body.includes("description:"), `${skill} must declare description`);
    assert(body.includes("## Quando usar"), `${skill} must describe when to use`);
    assert(body.includes("## Checklist"), `${skill} must include checklist`);
    assert(body.includes("## Exemplos Roomix"), `${skill} must include Roomix examples`);
  }
  const agentsMd = fs.readFileSync(path.join(root, "AGENTS.md"), "utf8");
  assert(agentsMd.includes("tenant isolation"), "AGENTS.md must mention tenant isolation");
  assert(agentsMd.includes("roomix-multitenant-security"), "AGENTS.md must mention Roomix security skill");
};

let appProcess: ChildProcessWithoutNullStreams | null = null;

try {
  verifySkillFiles();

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
      CHANNEL_MANAGER_MODE: "mock",
      ROOMIX_AUTH_SECRET: process.env.ROOMIX_AUTH_SECRET || "",
      ROOMIX_AUTH_DEFAULT_PASSWORD_HASH: process.env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH || "",
      ROOMIX_LOGIN_RATE_LIMIT_MAX: "100",
      ROOMIX_SENSITIVE_RATE_LIMIT_MAX: "1000",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  appProcess.stdout.on("data", (chunk) => output.push(String(chunk)));
  appProcess.stderr.on("data", (chunk) => output.push(String(chunk)));

  await waitForApp(appBaseUrl, appProcess, output);

  const api = (pathName: string, init: RequestInit = {}) =>
    fetch(`${appBaseUrl}${pathName}`, init);

  const login = async (email: string) => {
    const response = await api("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const data = await expectJson<{ user: { securityRole: string } }>(response, 200, `login ${email}`);
    const setCookie = getSetCookie(response.headers);
    assert(setCookie, `login ${email} must set cookie`);
    return { cookie: setCookie.split(";")[0], user: data.user };
  };

  const owner = await login("owner@roomix.test");
  assert.equal(owner.user.securityRole, "TENANT_OWNER");

  const ownerChat = await api("/api/agent/chat", {
    method: "POST",
    headers: { cookie: owner.cookie, "content-type": "application/json" },
    body: JSON.stringify({
      message: "Analise a configuracao e as pendencias desta propriedade.",
      readOnly: false,
      context: {
        route: "/?view=dashboard&propertyId=prop-qa-alpha",
        role: "SUPER_ADMIN_ROOMIX",
        userRole: "SUPER_ADMIN_ROOMIX",
        accountId: "org-roomix-qa",
        propertyId: "prop-qa-alpha",
      },
    }),
  });
  const ownerBody = await expectJson<any>(ownerChat, 200, "owner agent chat");
  assert.equal(ownerBody.readOnly, true, "backend must force readOnly");
  assert.equal(ownerBody.provider, "mock", "missing OpenAI key must use mock provider");
  assert.equal(ownerBody.llmProvider?.provider, "mock", "missing OpenAI key must expose safe fallback metadata");
  assert.equal(ownerBody.llmProvider?.status, "missing_key", "missing provider key must be reported without exposing secrets");
  assert.equal(ownerBody.agent, "roomix_property_ops_analyst", "operational property questions should use property ops analyst");
  assert(Array.isArray(ownerBody.blocks) && ownerBody.blocks.length >= 3, "agent response must be structured");
  assert.deepEqual(ownerBody.actions, [], "read-only phase must not expose actions");
  assert(
    Array.isArray(ownerBody.suggestedPrompts) && ownerBody.suggestedPrompts.length >= 3,
    "agent response should expose suggested prompts for the widget",
  );
  assert(
    Array.isArray(ownerBody.actionSuggestions) && ownerBody.actionSuggestions.length > 0,
    "agent response should expose action suggestions for the widget",
  );
  assert(
    JSON.stringify(ownerBody.blocks).includes("Score operacional") ||
      JSON.stringify(ownerBody.blocks).includes("/100"),
    "property ops response should include score evidence",
  );
  assert(
    JSON.stringify(ownerBody.blocks).includes("Pendencias") ||
      JSON.stringify(ownerBody.blocks).includes("pendencia") ||
      ownerBody.status === "warning" ||
      ownerBody.status === "ok",
    "missing/partial modules should degrade into structured status instead of breaking the response",
  );

  const blockedProperty = await api("/api/agent/chat", {
    method: "POST",
    headers: { cookie: owner.cookie, "content-type": "application/json" },
    body: JSON.stringify({
      message: "Analise outra propriedade.",
      context: { route: "/", propertyId: "prop-qa-beta", accountId: "org-roomix-qa" },
    }),
  });
  const blockedBody = await expectJson<{ error: string }>(
    blockedProperty,
    403,
    "owner blocked from other property",
  );
  assert.equal(blockedBody.error, "PROPERTY_FORBIDDEN");

  const superadmin = await login("superadmin@roomix.test");
  assert.equal(superadmin.user.securityRole, "SUPER_ADMIN_ROOMIX");

  const superOpsChat = await api("/api/agent/chat", {
    method: "POST",
    headers: { cookie: superadmin.cookie, "content-type": "application/json" },
    body: JSON.stringify({
      message: "Como esta essa operacao e o que eu deveria recomendar para este cliente?",
      context: {
        route: "/?view=dashboard&propertyId=prop-qa-alpha",
        propertyId: "prop-qa-alpha",
        accountId: "org-roomix-qa",
      },
    }),
  });
  const superOpsBody = await expectJson<any>(superOpsChat, 200, "superadmin property ops agent chat");
  assert.equal(superOpsBody.agent, "roomix_property_ops_analyst");
  assert.equal(superOpsBody.readOnly, true);
  assert(
    JSON.stringify(superOpsBody.blocks).includes("Proximo melhor passo") ||
      JSON.stringify(superOpsBody.blocks).includes("next_best_step"),
    "property ops response should include next best step",
  );

  // GUIDE PATH: a how-to question must select the lightweight roomix_guide and
  // run ZERO heavy property tools (no ~14s property snapshot). We assert the
  // selected agent AND, after the run, that the DB recorded no tool calls for it.
  const guideChat = await api("/api/agent/chat", {
    method: "POST",
    headers: { cookie: owner.cookie, "content-type": "application/json" },
    body: JSON.stringify({
      message: "Como faco para publicar minhas tarifas no Roomix?",
      context: {
        route: "/?view=rates&propertyId=prop-qa-alpha",
        propertyId: "prop-qa-alpha",
        accountId: "org-roomix-qa",
        language: "pt-BR",
      },
    }),
  });
  const guideBody = await expectJson<any>(guideChat, 200, "owner guide how-to chat");
  assert.equal(guideBody.agent, "roomix_guide", "how-to questions must select the lightweight guide");
  assert.equal(guideBody.readOnly, true, "guide must stay read-only");
  assert(
    Array.isArray(guideBody.blocks) && guideBody.blocks.length >= 2,
    "guide response must be structured (summary + steps)",
  );
  assert.deepEqual(guideBody.actions, [], "guide must not expose actions");
  assert(
    JSON.stringify(guideBody.blocks).toLowerCase().includes("tarifa"),
    "guide should answer the rates how-to from product knowledge",
  );

  // DATA PATH: an operational/data question still selects the heavy property
  // path (analyst/client assistant) — never the light guide.
  const dataChat = await api("/api/agent/chat", {
    method: "POST",
    headers: { cookie: owner.cookie, "content-type": "application/json" },
    body: JSON.stringify({
      message: "Quais pendencias da minha propriedade devo resolver hoje?",
      context: {
        route: "/?view=dashboard&propertyId=prop-qa-alpha",
        propertyId: "prop-qa-alpha",
        accountId: "org-roomix-qa",
      },
    }),
  });
  const dataBody = await expectJson<any>(dataChat, 200, "owner data question chat");
  assert.notEqual(dataBody.agent, "roomix_guide", "data questions must not fall into the light guide");
  assert(
    ["roomix_property_ops_analyst", "roomix_client_assistant"].includes(dataBody.agent),
    `data questions must use a heavy-tool agent, got ${dataBody.agent}`,
  );

  const securityChat = await api("/api/agent/chat", {
    method: "POST",
    headers: { cookie: superadmin.cookie, "content-type": "application/json" },
    body: JSON.stringify({
      message: "Audite isolamento multi-tenant e riscos de authorization.",
      context: {
        route: "/?view=platform-admin",
        propertyId: "prop-qa-alpha",
        accountId: "org-roomix-qa",
      },
    }),
  });
  const securityBody = await expectJson<any>(securityChat, 200, "superadmin security agent chat");
  assert.equal(securityBody.agent, "roomix_security_auditor");
  assert.equal(securityBody.readOnly, true);
  assert(
    JSON.stringify(securityBody.blocks).includes("tenant") ||
      JSON.stringify(securityBody.blocks).includes("isolamento"),
    "security response should include tenant isolation analysis",
  );

  await stopChild(appProcess);
  appProcess = null;

  const verifyDb = openRoomixDatabase();
  try {
    const runCount = (verifyDb.prepare("SELECT COUNT(*) AS count FROM agent_runs").get() as { count: number }).count;
    const toolCall = verifyDb
      .prepare("SELECT tool_name FROM agent_tool_calls WHERE tool_name = ? LIMIT 1")
      .get("getTenantIsolationReport") as { tool_name: string } | undefined;
    const ownerFollowUpCount = (
      verifyDb
        .prepare("SELECT COUNT(*) AS count FROM agent_tool_calls WHERE run_id = ? AND tool_name = ?")
        .get(ownerBody.runId, "createFollowUpRecommendation") as { count: number }
    ).count;
    const superFollowUpCount = (
      verifyDb
        .prepare("SELECT COUNT(*) AS count FROM agent_tool_calls WHERE run_id = ? AND tool_name = ?")
        .get(superOpsBody.runId, "createFollowUpRecommendation") as { count: number }
    ).count;
    const usageScoreCall = verifyDb
      .prepare("SELECT tool_name FROM agent_tool_calls WHERE run_id = ? AND tool_name = ? LIMIT 1")
      .get(superOpsBody.runId, "getPropertyUsageScore") as { tool_name: string } | undefined;
    // GUIDE: the how-to run must have executed ZERO heavy property tools.
    const guideToolCallCount = (
      verifyDb
        .prepare("SELECT COUNT(*) AS count FROM agent_tool_calls WHERE run_id = ?")
        .get(guideBody.runId) as { count: number }
    ).count;
    // DATA: the data question run must have executed property tools (heavy path).
    const dataToolCallCount = (
      verifyDb
        .prepare("SELECT COUNT(*) AS count FROM agent_tool_calls WHERE run_id = ?")
        .get(dataBody.runId) as { count: number }
    ).count;
    assert.equal(guideToolCallCount, 0, "guide how-to run must execute zero heavy tools");
    assert(dataToolCallCount >= 1, "data question run must execute heavy property tools");
    assert(runCount >= 3, "agent_runs must record chat executions");
    assert(toolCall, "agent_tool_calls must record tenant isolation tool");
    assert.equal(ownerFollowUpCount, 0, "customer user must not run internal CS follow-up tool");
    assert(superFollowUpCount >= 1, "superadmin property ops analysis should run CS follow-up tool");
    assert(usageScoreCall, "property ops analysis should run usage score tool");
  } finally {
    verifyDb.close();
  }

  console.log("[agent:chat:test] Roomix Agent Orchestrator smoke checks passed.");
} finally {
  await stopChild(appProcess);
  await removeTempDir(tempDir);
}
