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
process.env.ROOMIX_AUTH_SECRET = "roomix-agent-availability-smoke-secret";
process.env.ROOMIX_LOGIN_RATE_LIMIT_MAX = "100";
process.env.ROOMIX_SENSITIVE_RATE_LIMIT_MAX = "1000";
delete process.env.OPENAI_API_KEY;
delete process.env.ROOMIX_OPENAI_API_KEY;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-agent-availability-"));
const databasePath = path.join(tempDir, "roomix.sqlite");
const password = "roomix-agent-availability-password";
const seedHashSalt = "roomix-agent-availability-salt";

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
    !/password_hash|passwordHash|"password"|password:|Bearer\s+[A-Za-z0-9._-]+|roomix_session=[A-Za-z0-9._-]+|set-cookie:\s*[^;]+|session_hash|sessionToken|auth_sessions|accessToken|refreshToken|clientSecret|secretKey|apiKey|cookie|paymentConfig|documentNumber|document_number|passport|cpf|roomix-agent-availability-password|joao|maria/i.test(text),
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
        console.warn(`[agent:availability:test] Could not remove temp dir ${dir}: ${error instanceof Error ? error.message : "unknown"}`);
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
      `INSERT INTO booking_engine_settings (property_id, settings_json, created_at, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(property_id) DO UPDATE SET settings_json = excluded.settings_json, updated_at = excluded.updated_at`,
    ).run(
      "prop-qa-alpha",
      JSON.stringify({
        appearance: { selectedTemplate: "motor-1-classico", primaryColor: "#111827" },
        linkIntegration: { slug: "alpha-direct-availability", widgetEnabled: true },
        content: {
          commercialName: "Hotel QA Alpha Availability",
          shortDescription: "Motor de reservas QA com disponibilidade monitorada.",
          displayLocation: "Sao Paulo, SP",
        },
        roomsDisplay: [
          {
            roomTypeId: "rt-qa-alpha-standard",
            publicName: "Standard Alpha",
            enabled: true,
            photos: [],
          },
        ],
        gallery: [],
        paymentConfig: { payAtProperty: true },
        policies: {
          cancellationPolicy: "Cancelamento flexivel ate 24h antes do check-in.",
          checkInTime: "14:00",
          checkOutTime: "12:00",
          houseRules: ["Nao fumar nas unidades."],
        },
        languages: [{ code: "pt-BR", label: "Portugues (Brasil)", enabled: true, isDefault: true, contentComplete: true }],
        publicationStatus: "ready_to_publish",
        publicationBlockedReason: "Publicacao real segue bloqueada no smoke.",
        previewEnabled: true,
      }),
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

  const ownerAvailability = await expectJson<any>(
    await api("/api/agent/chat", {
      method: "POST",
      headers: { cookie: ownerCookie, "content-type": "application/json" },
      body: JSON.stringify({
        message: "Analise disponibilidade e calendario desta propriedade.",
        readOnly: false,
        context: { route: "/?view=reservation-map", propertyId: "prop-qa-alpha", readOnly: false },
      }),
    }),
    200,
    "owner availability aggregate",
  );
  assert.equal(ownerAvailability.readOnly, true, "agent chat must force readOnly");
  assert(/disponibilidade|calendario|vendavel/i.test(JSON.stringify(ownerAvailability)), "owner response should include availability analysis");

  const forbidden = await expectJson<{ error: string }>(
    await api("/api/agent/chat", {
      method: "POST",
      headers: { cookie: ownerCookie, "content-type": "application/json" },
      body: JSON.stringify({
        message: "Analise disponibilidade da outra propriedade.",
        context: { route: "/?view=reservation-map", propertyId: "prop-qa-beta" },
      }),
    }),
    403,
    "owner cross-property availability denied",
  );
  assert.equal(forbidden.error, "PROPERTY_FORBIDDEN");

  const superadminResponse = await expectJson<any>(
    await api("/api/agent/chat", {
      method: "POST",
      headers: { cookie: superadminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        message: "Analise disponibilidade, calendario e risco de overbooking desta propriedade.",
        context: { route: "/?view=agent-center", propertyId: "prop-qa-alpha" },
      }),
    }),
    200,
    "superadmin availability agent chat",
  );
  const superadminText = JSON.stringify(superadminResponse);
  assert(/Disponibilidade|calendario|vendavel/i.test(superadminText), "agent response should include availability/calendar analysis");

  const propertiesHealth = await expectJson<any>(
    await api("/api/agents/center/properties-health", { headers: { cookie: superadminCookie } }),
    200,
    "agent center properties health availability",
  );
  const alphaHealth = propertiesHealth.properties.find((item: any) => item.propertyId === "prop-qa-alpha");
  assert(alphaHealth?.availability, "Agent Center property detail payload must include availability");
  assert(alphaHealth.availability.coverage && typeof alphaHealth.availability.coverage.next90Days === "number", "availability must include coverage");
  assert(Array.isArray(alphaHealth.availability.rateGapsImpact), "availability must include rate gap impact");
  assert.equal(alphaHealth.availability.status, "healthy", "seeded local data should expose healthy sellable availability");
  assert.equal(alphaHealth.availability.rateGapsImpact.length, 0, "complete rate coverage should not create sellable availability rate gaps");
  assert(alphaHealth?.bookingEngine, "Agent Center property detail payload must include bookingEngine");
  const availabilityRequirement = alphaHealth.bookingEngine.requirements.find((item: any) => item.key === "availability");
  assert(availabilityRequirement, "bookingEngine requirements must include dedicated availability");
  assert.equal(availabilityRequirement.status, "complete", "healthy availability must satisfy booking engine availability readiness");

  await expectJson<any>(
    await api("/api/agents/center/properties/prop-qa-alpha/analyze", {
      method: "POST",
      headers: { cookie: superadminCookie },
    }),
    200,
    "agent center property analysis availability",
  );

  const coverage = await expectJson<any>(
    await api("/api/agents/center/module-coverage", { headers: { cookie: superadminCookie } }),
    200,
    "module coverage availability",
  );
  const availabilityCoverage = coverage.coverage.modules.find((item: any) => item.module === "availability");
  const calendarCoverage = coverage.coverage.modules.find((item: any) => item.module === "reservation_calendar");
  for (const item of [availabilityCoverage, calendarCoverage]) {
    assert(item, "module coverage must include availability and reservation_calendar");
    assert.equal(item.readOnlyTool, true);
    assert.equal(item.realData, true);
    assert.equal(item.tenantGuard, true);
    assert.equal(item.tested, true);
    assert.equal(item.coverage, "good");
    assert(item.tools.includes("getAvailabilityCoverageHealth"), "module coverage must list dedicated availability tool");
  }

  await expectJson<any>(
    await api("/api/agent/chat", {
      method: "POST",
      headers: { cookie: superadminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        message: "Analise disponibilidade e calendario desta propriedade novamente.",
        context: { route: "/?view=agent-center", propertyId: "prop-qa-alpha" },
      }),
    }),
    200,
    "superadmin availability second run",
  );
  const recommendations = await expectJson<any>(
    await api("/api/agents/recommendations?status=active", { headers: { cookie: superadminCookie } }),
    200,
    "availability recommendations",
  );
  const availabilityRecommendations = recommendations.recommendations.filter(
    (item: any) => item.propertyId === "prop-qa-alpha" && item.sourceTool === "getAvailabilityCoverageHealth",
  );
  assert.equal(availabilityRecommendations.length, 0, "healthy availability should not create corrective availability recommendations");

  const gate = spawnSync(process.execPath, [tsxCli, "scripts/agent-security-gate.ts"], {
    cwd: root,
    env: process.env,
    encoding: "utf8",
  });
  assert.equal(gate.status, 0, `security gate must pass. stdout=${gate.stdout} stderr=${gate.stderr}`);

  console.log("[agent:availability:test] Roomix Agent availability smoke checks passed.");
} finally {
  await stopChild(appProcess);
  await removeTempDir(tempDir);
}
