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
process.env.ROOMIX_AUTH_SECRET = "roomix-ui-stabilization-smoke-secret";
process.env.ROOMIX_LOGIN_RATE_LIMIT_MAX = "100";
process.env.ROOMIX_SENSITIVE_RATE_LIMIT_MAX = "1000";
delete process.env.OPENAI_API_KEY;
delete process.env.ROOMIX_OPENAI_API_KEY;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-ui-stabilization-"));
const databasePath = path.join(tempDir, "roomix.sqlite");
const password = "roomix-ui-stabilization-password";
const seedHashSalt = "roomix-ui-stabilization-salt";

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
  assert(!/<!doctype html|<html[\s>]/i.test(text), `${label}: API response must not be HTML`);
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
    } catch {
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
    await expectJson(response, 200, `login ${email}`);
    const setCookie = getSetCookie(response.headers);
    assert(setCookie, `login ${email} must set cookie`);
    return setCookie.split(";")[0];
  };

  const ownerCookie = await login("owner@roomix.test");
  const superadminCookie = await login("superadmin@roomix.test");

  const denied = await expectJson<{ error: string }>(
    await api("/api/agents/center/module-coverage", { headers: { cookie: ownerCookie } }),
    403,
    "customer module coverage denied",
  );
  assert.equal(denied.error, "SUPERADMIN_REQUIRED");

  const coverageResponse = await expectJson<any>(
    await api("/api/agents/center/module-coverage", { headers: { cookie: superadminCookie } }),
    200,
    "superadmin module coverage",
  );
  assert(coverageResponse.coverage?.modules?.length >= 20, "module coverage must return real rows");
  const financeRow = coverageResponse.coverage.modules.find((item: any) => item.module === "finance");
  assert(financeRow, "coverage must keep internal finance row for permission coverage");
  assert.equal(financeRow.label, "Saude de pagamentos", "finance coverage label must avoid promising a visual finance module");

  const summary = await expectJson<any>(
    await api("/api/agents/center/summary", { headers: { cookie: superadminCookie } }),
    200,
    "agent center summary",
  );
  assert(summary.summary?.securityGate, "Agent Center summary must still include Security Gate");

  const agentCenterSource = fs.readFileSync(path.join(root, "src", "components", "RoomixAgentCenter.tsx"), "utf8");
  assert(agentCenterSource.includes("moduleCoverageLoadError"), "Agent Center must isolate module coverage loading failures");
  assert(agentCenterSource.includes("coreLoadErrors"), "Agent Center top alert must only describe core endpoint failures");
  assert(!agentCenterSource.includes("loadErrors.join"), "Agent Center must not show module coverage as a global partial-load failure");
  assert(agentCenterSource.includes("Pagamentos/checkout"), "Agent Center recommendation filter should use payments/checkout naming");
  assert(!agentCenterSource.includes("Nenhum bloqueio financeiro destacado"), "Agent Center must avoid finance-module wording in payments detail");

  const widgetSource = fs.readFileSync(path.join(root, "src", "components", "RoomixAgentWidget.tsx"), "utf8");
  assert(widgetSource.includes("createPortal"), "Roomix Agent Widget must render through a portal");
  assert(widgetSource.includes("z-[1600]"), "Roomix Agent Widget must sit above common overlays");
  assert(widgetSource.includes('data-roomix-agent-widget="panel"'), "Roomix Agent Widget panel needs a stable runtime marker");
  assert(widgetSource.includes("!bg-transparent"), "Agent input must override global dark textarea background");
  assert(!/text-stone-|bg-orange-50|border-orange-200/.test(widgetSource), "Agent Widget dark mode must avoid light-only stone/orange action styles");

  const appSource = fs.readFileSync(path.join(root, "src", "App.tsx"), "utf8");
  assert(appSource.includes("max-h-[calc(100dvh-2rem)]"), "Automation modal must respect viewport height");
  assert(appSource.includes("overflow-y-auto overscroll-contain"), "Automation modal must have internal scroll");
  assert(appSource.includes("grid-cols-1 sm:grid-cols-2"), "Automation trigger grid must be responsive");
  assert(appSource.includes("flex-col-reverse"), "Automation modal actions must remain reachable on small screens");

  const moduleCoverageSource = fs.readFileSync(path.join(root, "server", "agents", "moduleCoverage.ts"), "utf8");
  assert(!moduleCoverageSource.includes('label: "Financeiro"'), "Module coverage must avoid Financeiro as a visual module label");
  assert(moduleCoverageSource.includes('label: "Saude de pagamentos"'), "Module coverage must use precise payments health naming");

  console.log("[roomix:ui-stabilization:test] Roomix UI stabilization smoke checks passed.");
} finally {
  await stopChild(appProcess);
  await removeTempDir(tempDir);
}
