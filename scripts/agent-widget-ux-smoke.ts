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
process.env.ROOMIX_AUTH_SECRET = "roomix-agent-widget-ux-smoke-secret";
process.env.ROOMIX_LOGIN_RATE_LIMIT_MAX = "100";
process.env.ROOMIX_SENSITIVE_RATE_LIMIT_MAX = "1000";
process.env.ROOMIX_AGENT_LLM_PROVIDER = "openai";
delete process.env.OPENAI_API_KEY;
delete process.env.ROOMIX_OPENAI_API_KEY;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-agent-widget-ux-"));
const databasePath = path.join(tempDir, "roomix.sqlite");
const password = "roomix-agent-widget-ux-password";
const seedHashSalt = "roomix-agent-widget-ux-salt";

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
  assert(response.headers.get("content-type")?.includes("application/json"), `${label}: expected JSON response`);
  assert(!/sk-[A-Za-z0-9._-]{10,}|passwordHash|accessToken|refreshToken|apiKey|roomix-agent-widget-ux-password/i.test(text), `${label}: leaked sensitive marker`);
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
};

const removeTempDir = async (dir: string) => {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      return;
    } catch (error) {
      if (attempt === 5) {
        console.warn(`[agent:widget-ux:test] Could not remove temp dir ${dir}: ${error instanceof Error ? error.message : "unknown"}`);
        return;
      }
      await delay(250 * (attempt + 1));
    }
  }
};

let appProcess: ChildProcessWithoutNullStreams | null = null;

try {
  const indexHtml = fs.readFileSync(path.join(root, "index.html"), "utf8");
  assert(indexHtml.includes("<title>Roomix</title>"), "browser title must be Roomix");
  assert(indexHtml.includes('rel="icon"'), "index.html must configure a favicon");

  const widgetSource = fs.readFileSync(path.join(root, "src", "components", "RoomixAgentWidget.tsx"), "utf8");
  assert(widgetSource.includes("maxHeight: \"calc(100dvh - 96px)\""), "widget must clamp desktop max height");
  assert(widgetSource.includes("window.sessionStorage"), "widget conversation must persist within the browser session");
  assert(widgetSource.includes("handleHeaderDragStart"), "widget must allow header drag on desktop");
  assert(widgetSource.includes("sendQuickMessage(chip.message)"), "suggestion chip click must send the prompt");
  assert(widgetSource.includes("actionProposals"), "widget must render future action proposals");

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
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  appProcess.stdout.on("data", (chunk) => output.push(String(chunk)));
  appProcess.stderr.on("data", (chunk) => output.push(String(chunk)));
  await waitForApp(appBaseUrl, appProcess, output);

  const loginResponse = await fetch(`${appBaseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "superadmin@roomix.test", password }),
  });
  await expectJson(loginResponse, 200, "superadmin login");
  const cookie = getSetCookie(loginResponse.headers).split(";")[0];
  assert(cookie, "login must return cookie");

  const summary = await expectJson<any>(
    await fetch(`${appBaseUrl}/api/agents/center/summary`, { headers: { cookie } }),
    200,
    "agent center summary",
  );
  assert.equal(summary.summary?.llmProvider?.provider, "mock", "missing OpenAI key must use mock provider safely");
  assert.equal(summary.summary?.llmProvider?.status, "missing_key", "provider metadata should explain missing key");
  assert(!JSON.stringify(summary).includes("OPENAI_API_KEY"), "provider metadata must not expose env key names as secrets");

  const chat = await expectJson<any>(
    await fetch(`${appBaseUrl}/api/agent/chat`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        message: "O que falta configurar nesta conta?",
        readOnly: false,
        context: {
          route: "/?view=dashboard&propertyId=prop-qa-alpha",
          propertyId: "prop-qa-alpha",
          accountId: "org-roomix-qa",
        },
      }),
    }),
    200,
    "agent chat widget payload",
  );
  assert.equal(chat.readOnly, true, "backend must force readOnly");
  assert(Array.isArray(chat.suggestedPrompts) && chat.suggestedPrompts.length > 0, "chat must return suggested prompts");
  assert(Array.isArray(chat.actionSuggestions) && chat.actionSuggestions.length > 0, "chat must return action suggestions");
  assert(chat.llmProvider?.provider === "mock", "chat must expose safe provider metadata");
  assert(!JSON.stringify(chat).match(/sk-[A-Za-z0-9._-]{10,}|passwordHash|accessToken|refreshToken|apiKey/), "chat payload must not leak secrets");

  console.log("[agent:widget-ux:test] Roomix Agent Widget UX smoke checks passed.");
} finally {
  await stopChild(appProcess);
  await removeTempDir(tempDir);
}
