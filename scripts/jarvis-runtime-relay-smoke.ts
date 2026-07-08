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
process.env.ROOMIX_AUTH_SECRET = "roomix-jarvis-relay-smoke-secret";
process.env.ROOMIX_LOGIN_RATE_LIMIT_MAX = "100";
process.env.ROOMIX_SENSITIVE_RATE_LIMIT_MAX = "1000";
delete process.env.OPENAI_API_KEY;
delete process.env.ROOMIX_OPENAI_API_KEY;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-jarvis-relay-"));
const databasePath = path.join(tempDir, "roomix.sqlite");
const password = "roomix-jarvis-relay-password";
const seedHashSalt = "roomix-jarvis-relay-salt";
const gatewaySecret = "jarvis-relay-gateway-secret-0123456789";

process.env.DATABASE_URL = `file:${databasePath}`;
process.env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH = `scrypt:${seedHashSalt}:${crypto
  .scryptSync(password, seedHashSalt, 64)
  .toString("hex")}`;

type RuntimeRequest = {
  method: string;
  path: string;
  authorization: string | undefined;
  body: string;
};

const runtimeRequests: RuntimeRequest[] = [];

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const getFreePort = async () => {
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return address.port;
};

const sendJson = (res: http.ServerResponse, status: number, payload: unknown) => {
  const data = Buffer.from(JSON.stringify(payload));
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": String(data.length),
  });
  res.end(data);
};

const startMockRuntime = async () => {
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += String(chunk);
    });
    req.on("end", () => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      runtimeRequests.push({
        method: req.method || "GET",
        path: url.pathname,
        authorization: req.headers.authorization,
        body: raw,
      });

      if (url.pathname === "/status" && req.method === "GET") {
        sendJson(res, 200, {
          health: {
            status: "ok",
            service: "roomix-agents",
            agentId: "jarvis",
            env: "production",
            autonomousLoopEnabled: false,
            llmEnabled: true,
            llmProvider: "openai",
            llmModel: "meta/llama-3.3-70b-instruct",
            llmBaseUrl: "https://integrate.api.nvidia.com/v1",
            llmActive: true,
            llmReason: "ok",
            llmStatus: "active: openai meta/llama-3.3-70b-instruct",
            loopIntervalSeconds: 900,
            hasServiceToken: true,
            leakedSecret: gatewaySecret,
          },
          autopilot: {
            running: false,
            iterations: 7,
            last: {
              overallHealth: "attention",
              severity: "low",
              priority: "medium",
              recommendedFocus: "validar runtime NVIDIA",
              when: "2026-07-08T00:00:00.000Z",
              leakedToken: gatewaySecret,
            },
          },
          engine: { engine: "hermes", leakedToken: gatewaySecret },
        });
        return;
      }

      if (url.pathname === "/instruct" && req.method === "POST") {
        if (req.headers.authorization !== `Bearer ${gatewaySecret}`) {
          sendJson(res, 401, { error: "unauthorized" });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          classification: "read_only",
          intent: "recheck",
          response: "Ok. Vou reexecutar o diagnostico de leitura no proximo ciclo.",
          willExecute: false,
          forceBriefing: true,
          engine: "hermes",
          context: {
            overallHealth: "attention",
            severity: "low",
            priority: "medium",
            recommendedFocus: "validar runtime NVIDIA",
            leakedToken: gatewaySecret,
          },
          token: gatewaySecret,
          secret: gatewaySecret,
          hasServiceToken: true,
        });
        return;
      }

      sendJson(res, 404, { error: "not_found" });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as AddressInfo).port;
  return {
    server,
    baseUrl: `http://127.0.0.1:${port}`,
  };
};

const stopServer = async (server: http.Server | null) => {
  if (!server) return;
  await new Promise<void>((resolve) => server.close(() => resolve()));
};

const getSetCookie = (headers: Headers) => {
  const withGetSetCookie = headers as Headers & { getSetCookie?: () => string[] };
  const cookies = typeof withGetSetCookie.getSetCookie === "function" ? withGetSetCookie.getSetCookie() : [];
  return cookies[0] || headers.get("set-cookie") || "";
};

const assertNoSensitiveLeak = (text: string, label: string) => {
  assert(!/<!doctype html|<html[\s>]/i.test(text), `${label}: API response must not be HTML`);
  assert(!/\bat\s+.+:\d+:\d+/.test(text), `${label}: response leaked stack trace`);
  assert(!text.includes(gatewaySecret), `${label}: response leaked the gateway secret`);
  assert(
    !/Bearer\s+[A-Za-z0-9._-]+|roomix_session=[A-Za-z0-9._-]+|set-cookie:\s*[^;]+|passwordHash|accessTokenEncrypted|refreshTokenEncrypted|apiKeyEncrypted/i.test(text),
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
        console.warn(`[agent:jarvis-relay:test] Could not remove temp dir ${dir}: ${error instanceof Error ? error.message : "unknown"}`);
        return;
      }
      await delay(250 * (attempt + 1));
    }
  }
};

let appProcess: ChildProcessWithoutNullStreams | null = null;
let mockRuntime: Awaited<ReturnType<typeof startMockRuntime>> | null = null;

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

  mockRuntime = await startMockRuntime();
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
      JARVIS_RUNTIME_BASE_URL: mockRuntime.baseUrl,
      ROOMIX_AGENT_GATEWAY_SECRET: gatewaySecret,
      JARVIS_OPERATOR_TOKEN: "",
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
    const data = await expectJson<{ user: { id: string; securityRole: string } }>(response, 200, `login ${email}`);
    const setCookie = getSetCookie(response.headers);
    assert(setCookie, `login ${email} must set cookie`);
    return { cookie: setCookie.split(";")[0], user: data.user };
  };

  const owner = await login("owner@roomix.test");
  const superadmin = await login("superadmin@roomix.test");
  assert.equal(superadmin.user.securityRole, "SUPER_ADMIN_ROOMIX");

  await expectJson<{ error: string }>(
    await api("/api/platform/agents/jarvis/status"),
    401,
    "unauthenticated jarvis runtime status",
  );
  const ownerStatus = await expectJson<{ error: string }>(
    await api("/api/platform/agents/jarvis/status", { headers: { cookie: owner.cookie } }),
    403,
    "owner jarvis runtime status denied",
  );
  assert.equal(ownerStatus.error, "SUPERADMIN_REQUIRED");

  const status = await expectJson<{
    configured: boolean;
    online: boolean;
    error: string | null;
    llm: { enabled: boolean; active: boolean; provider: string; model: string; status: string };
    loop: { enabled: boolean; running: boolean; iterations: number; intervalSeconds: number };
    lastRun: { recommendedFocus: string; severity: string; priority: string; when: string };
  }>(
    await api("/api/platform/agents/jarvis/status", { headers: { cookie: superadmin.cookie } }),
    200,
    "superadmin jarvis runtime status",
  );
  assert.equal(status.configured, true);
  assert.equal(status.online, true);
  assert.equal(status.error, null);
  assert.equal(status.llm.active, true);
  assert.equal(status.llm.provider, "openai");
  assert.equal(status.llm.model, "meta/llama-3.3-70b-instruct");
  assert.equal(status.loop.iterations, 7);
  assert.equal(status.lastRun.recommendedFocus, "validar runtime NVIDIA");
  assert.equal(Object.prototype.hasOwnProperty.call(status, "hasServiceToken"), false);

  const statusRuntimeCall = runtimeRequests.find((request) => request.method === "GET" && request.path === "/status");
  assert(statusRuntimeCall, "status endpoint must call the Jarvis runtime");
  assert.equal(statusRuntimeCall.authorization, `Bearer ${gatewaySecret}`, "status relay must send backend-only Bearer token");

  await expectJson<{ error: string }>(
    await api("/api/platform/agents/jarvis/instruct", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ instruction: "verifique novamente agora" }),
    }),
    401,
    "unauthenticated jarvis instruct",
  );
  const ownerInstruct = await expectJson<{ error: string }>(
    await api("/api/platform/agents/jarvis/instruct", {
      method: "POST",
      headers: { cookie: owner.cookie, "content-type": "application/json" },
      body: JSON.stringify({ instruction: "verifique novamente agora" }),
    }),
    403,
    "owner jarvis instruct denied",
  );
  assert.equal(ownerInstruct.error, "SUPERADMIN_REQUIRED");

  const instruct = await expectJson<{
    ok: boolean;
    classification: string;
    intent: string;
    response: string;
    willExecute: boolean;
    forceBriefing: boolean;
    engine: string;
    context: { recommendedFocus: string };
  }>(
    await api("/api/platform/agents/jarvis/instruct", {
      method: "POST",
      headers: { cookie: superadmin.cookie, "content-type": "application/json" },
      body: JSON.stringify({ instruction: "verifique novamente agora" }),
    }),
    200,
    "superadmin jarvis instruct",
  );
  assert.equal(instruct.ok, true);
  assert.equal(instruct.classification, "read_only");
  assert.equal(instruct.intent, "recheck");
  assert.equal(instruct.willExecute, false);
  assert.equal(instruct.forceBriefing, true);
  assert.equal(instruct.engine, "hermes");
  assert.equal(instruct.context.recommendedFocus, "validar runtime NVIDIA");
  assert.equal(Object.prototype.hasOwnProperty.call(instruct, "token"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(instruct, "secret"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(instruct, "hasServiceToken"), false);

  const instructRuntimeCall = runtimeRequests.find((request) => request.method === "POST" && request.path === "/instruct");
  assert(instructRuntimeCall, "instruct endpoint must call the Jarvis runtime");
  assert.equal(instructRuntimeCall.authorization, `Bearer ${gatewaySecret}`, "instruct relay must send backend-only Bearer token");
  assert.deepEqual(JSON.parse(instructRuntimeCall.body), { instruction: "verifique novamente agora" });

  await stopChild(appProcess);
  appProcess = null;

  console.log("[agent:jarvis-relay:test] Jarvis runtime relay smoke checks passed.");
} finally {
  await stopChild(appProcess);
  await stopServer(mockRuntime?.server || null);
  await removeTempDir(tempDir);
}
