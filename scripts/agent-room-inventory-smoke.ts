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
process.env.ROOMIX_AUTH_SECRET = "roomix-agent-room-inventory-smoke-secret";
process.env.ROOMIX_LOGIN_RATE_LIMIT_MAX = "100";
process.env.ROOMIX_SENSITIVE_RATE_LIMIT_MAX = "1000";
delete process.env.OPENAI_API_KEY;
delete process.env.ROOMIX_OPENAI_API_KEY;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-agent-room-inventory-"));
const databasePath = path.join(tempDir, "roomix.sqlite");
const password = "roomix-agent-room-inventory-password";
const seedHashSalt = "roomix-agent-room-inventory-salt";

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
    !/password_hash|passwordHash|"password"|password:|Bearer\s+[A-Za-z0-9._-]+|roomix_session=[A-Za-z0-9._-]+|set-cookie:\s*[^;]+|session_hash|sessionToken|auth_sessions|accessToken|refreshToken|clientSecret|secretKey|apiKey|cookie|documentNumber|document_number|passport|cpf|guestName|guest_name|Ana QA Alpha|Bruno QA Alpha|roomix-agent-room-inventory-password/i.test(text),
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
        console.warn(`[agent:room-inventory:test] Could not remove temp dir ${dir}: ${error instanceof Error ? error.message : "unknown"}`);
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
      `UPDATE rooms
       SET status = 'blocked', housekeeping_status = 'dirty', maintenance_status = 'out_of_order', updated_at = ?
       WHERE id = 'room-qa-alpha-102' AND property_id = 'prop-qa-alpha'`,
    ).run(now);
    db.prepare(
      `INSERT INTO housekeeping_tasks (
        id, tenant_id, organization_id, property_id, room_id, reservation_id, type, status, priority,
        title, description, guest_name, created_from, assigned_to_user_id, due_at, metadata, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "hk-room-inventory-smoke-alpha-102",
      "tenant-roomix-qa",
      "org-roomix-qa",
      "prop-qa-alpha",
      "room-qa-alpha-102",
      null,
      "housekeeping_cleaning",
      "pending",
      "urgent",
      "Revisar unidade fora de servico",
      "Smoke read-only para validar agregacao de housekeeping.",
      "Nome sensivel nao deve sair",
      "agent_room_inventory_smoke",
      null,
      "2026-05-01T10:00:00.000Z",
      "{}",
      now,
      now,
    );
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

  const ownerInventory = await expectJson<any>(
    await api("/api/agent/chat", {
      method: "POST",
      headers: { cookie: ownerCookie, "content-type": "application/json" },
      body: JSON.stringify({
        message: "Analise inventario, quartos e housekeeping desta propriedade.",
        readOnly: false,
        context: { route: "/?view=reservation-map", propertyId: "prop-qa-alpha", readOnly: false },
      }),
    }),
    200,
    "owner room inventory aggregate",
  );
  assert.equal(ownerInventory.readOnly, true, "agent chat must force readOnly");
  assert(/inventario|housekeeping|unidade|quarto/i.test(JSON.stringify(ownerInventory)), "owner response should include inventory analysis");

  const forbidden = await expectJson<{ error: string }>(
    await api("/api/agent/chat", {
      method: "POST",
      headers: { cookie: ownerCookie, "content-type": "application/json" },
      body: JSON.stringify({
        message: "Analise inventario da outra propriedade.",
        context: { route: "/?view=reservation-map", propertyId: "prop-qa-beta" },
      }),
    }),
    403,
    "owner cross-property room inventory denied",
  );
  assert.equal(forbidden.error, "PROPERTY_FORBIDDEN");

  const superadminResponse = await expectJson<any>(
    await api("/api/agent/chat", {
      method: "POST",
      headers: { cookie: superadminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        message: "Analise inventario, housekeeping, manutencao e impacto na disponibilidade desta propriedade.",
        context: { route: "/?view=agent-center", propertyId: "prop-qa-alpha" },
      }),
    }),
    200,
    "superadmin room inventory agent chat",
  );
  const superadminText = JSON.stringify(superadminResponse);
  assert(/Inventario|housekeeping|manutencao|unidade/i.test(superadminText), "agent response should include inventory/housekeeping analysis");

  const propertiesHealth = await expectJson<any>(
    await api("/api/agents/center/properties-health", { headers: { cookie: superadminCookie } }),
    200,
    "agent center properties health room inventory",
  );
  const alphaHealth = propertiesHealth.properties.find((item: any) => item.propertyId === "prop-qa-alpha");
  assert(alphaHealth?.roomInventory, "Agent Center property detail payload must include roomInventory");
  assert.equal(alphaHealth.roomInventory.housekeeping.outOfServiceCount > 0, true, "seeded room should be out of service");
  assert.equal(alphaHealth.roomInventory.housekeeping.openTasksCount > 0, true, "seeded housekeeping task should be counted");
  assert(alphaHealth?.availability, "Agent Center payload must include availability");
  assert(
    alphaHealth.availability.availabilitySignals.some((signal: string) => /Inventario dedicado/i.test(signal)),
    "availability must include dedicated inventory signal",
  );
  assert(alphaHealth?.bookingEngine, "Agent Center payload must include bookingEngine");
  const roomsRequirement = alphaHealth.bookingEngine.requirements.find((item: any) => item.key === "rooms_or_units");
  assert(roomsRequirement, "bookingEngine requirements must include rooms_or_units");
  assert.notEqual(roomsRequirement.status, "complete", "inventory issues must affect booking engine readiness");

  await expectJson<any>(
    await api("/api/agents/center/properties/prop-qa-alpha/analyze", {
      method: "POST",
      headers: { cookie: superadminCookie },
    }),
    200,
    "agent center property analysis room inventory",
  );

  const coverage = await expectJson<any>(
    await api("/api/agents/center/module-coverage", { headers: { cookie: superadminCookie } }),
    200,
    "module coverage room inventory",
  );
  for (const moduleName of ["rooms_units", "room_types", "housekeeping"]) {
    const item = coverage.coverage.modules.find((moduleItem: any) => moduleItem.module === moduleName);
    assert(item, `module coverage must include ${moduleName}`);
    assert.equal(item.readOnlyTool, true);
    assert.equal(item.realData, true);
    assert.equal(item.tenantGuard, true);
    assert.equal(item.tested, true);
    assert.equal(item.coverage, "good");
    assert(item.tools.includes("getRoomInventoryHealth"), `${moduleName} must list dedicated inventory tool`);
  }

  await expectJson<any>(
    await api("/api/agent/chat", {
      method: "POST",
      headers: { cookie: superadminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        message: "Analise inventario e housekeeping desta propriedade novamente.",
        context: { route: "/?view=agent-center", propertyId: "prop-qa-alpha" },
      }),
    }),
    200,
    "superadmin room inventory second run",
  );
  const recommendations = await expectJson<any>(
    await api("/api/agents/recommendations?status=active", { headers: { cookie: superadminCookie } }),
    200,
    "room inventory recommendations",
  );
  const inventoryRecommendations = recommendations.recommendations.filter(
    (item: any) => item.propertyId === "prop-qa-alpha" && item.sourceTool === "getRoomInventoryHealth",
  );
  assert.equal(inventoryRecommendations.length, 1, "room inventory recommendation must be deduplicated");

  const gate = spawnSync(process.execPath, [tsxCli, "scripts/agent-security-gate.ts"], {
    cwd: root,
    env: process.env,
    encoding: "utf8",
  });
  assert.equal(gate.status, 0, `security gate must pass. stdout=${gate.stdout} stderr=${gate.stderr}`);

  console.log("[agent:room-inventory:test] Roomix Agent room inventory smoke checks passed.");
} finally {
  await stopChild(appProcess);
  await removeTempDir(tempDir);
}
