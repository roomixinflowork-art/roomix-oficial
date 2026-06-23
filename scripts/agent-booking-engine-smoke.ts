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
process.env.ROOMIX_AUTH_SECRET = "roomix-agent-booking-engine-smoke-secret";
process.env.ROOMIX_LOGIN_RATE_LIMIT_MAX = "100";
process.env.ROOMIX_SENSITIVE_RATE_LIMIT_MAX = "1000";
delete process.env.OPENAI_API_KEY;
delete process.env.ROOMIX_OPENAI_API_KEY;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-agent-booking-engine-"));
const databasePath = path.join(tempDir, "roomix.sqlite");
const password = "roomix-agent-booking-engine-password";
const seedHashSalt = "roomix-agent-booking-engine-salt";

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
    !/password_hash|passwordHash|\"password\"|password:|Bearer\s+[A-Za-z0-9._-]+|roomix_session=[A-Za-z0-9._-]+|set-cookie:\s*[^;]+|session_hash|sessionToken|auth_sessions|accessToken|refreshToken|clientSecret|secretKey|apiKey|paymentConfig|pixKey|bankDetails|externalPaymentLink|customScripts|gtmId|metaPixelId|googleAdsId|roomix-agent-booking-engine-password/i.test(text),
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
        console.warn(`[agent:booking-engine:test] Could not remove temp dir ${dir}: ${error instanceof Error ? error.message : "unknown"}`);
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
        linkIntegration: { slug: "alpha-direct-qa", widgetEnabled: true },
        content: {
          commercialName: "Hotel QA Alpha Direct",
          shortDescription: "Motor de reservas QA com configuracao quase pronta.",
          contactEmail: "reservas.alpha@roomix.test",
          contactPhone: "+5511999990000",
          displayLocation: "Sao Paulo, SP",
        },
        roomsDisplay: [
          {
            roomTypeId: "rt-qa-alpha-standard",
            publicName: "Standard Alpha",
            publicDescription: "Categoria principal para venda direta.",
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

  const customerResponse = await expectJson<any>(
    await api("/api/agent/chat", {
      method: "POST",
      headers: { cookie: ownerCookie, "content-type": "application/json" },
      body: JSON.stringify({
        message: "A Booking Engine esta pronta para venda direta?",
        readOnly: false,
        context: { route: "/?view=booking-engine", propertyId: "prop-qa-alpha", readOnly: false },
      }),
    }),
    200,
    "customer booking engine aggregate",
  );
  assert.equal(customerResponse.readOnly, true, "agent chat must force readOnly");

  const forbidden = await expectJson<{ error: string }>(
    await api("/api/agent/chat", {
      method: "POST",
      headers: { cookie: ownerCookie, "content-type": "application/json" },
      body: JSON.stringify({
        message: "Analise a Booking Engine da outra propriedade.",
        context: { route: "/?view=booking-engine", propertyId: "prop-qa-beta" },
      }),
    }),
    403,
    "customer cross-property booking engine denied",
  );
  assert.equal(forbidden.error, "PROPERTY_FORBIDDEN");

  const superadminResponse = await expectJson<any>(
    await api("/api/agent/chat", {
      method: "POST",
      headers: { cookie: superadminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        message: "Analise a prontidao da Booking Engine desta propriedade.",
        context: { route: "/?view=agent-center", propertyId: "prop-qa-alpha" },
      }),
    }),
    200,
    "superadmin booking engine agent chat",
  );
  const superadminText = JSON.stringify(superadminResponse);
  assert(/Booking Engine|venda direta|motor/i.test(superadminText), "agent response should include booking engine analysis");

  const propertiesHealth = await expectJson<any>(
    await api("/api/agents/center/properties-health", { headers: { cookie: superadminCookie } }),
    200,
    "agent center properties health booking engine",
  );
  const alphaHealth = propertiesHealth.properties.find((item: any) => item.propertyId === "prop-qa-alpha");
  assert(alphaHealth?.bookingEngine, "Agent Center property detail payload must include bookingEngine");
  assert(["partially_ready", "not_ready"].includes(alphaHealth.bookingEngine.status), "rate gaps/publication should keep readiness below ready");
  const rateRequirement = alphaHealth.bookingEngine.requirements.find((item: any) => item.key === "rate_coverage");
  assert(rateRequirement, "bookingEngine requirements must include rate_coverage");
  assert.equal(rateRequirement.status, "complete", "complete rate coverage must satisfy the rate requirement");
  assert(
    alphaHealth.bookingEngine.requirements.some((item: any) =>
      ["public_content", "payment", "public_link", "publication"].includes(item.key) && item.status !== "complete",
    ),
    "non-rate booking engine blockers must keep readiness below ready",
  );

  await expectJson<any>(
    await api("/api/agents/center/properties/prop-qa-alpha/analyze", {
      method: "POST",
      headers: { cookie: superadminCookie },
    }),
    200,
    "agent center property analysis booking engine",
  );

  const coverage = await expectJson<any>(
    await api("/api/agents/center/module-coverage", { headers: { cookie: superadminCookie } }),
    200,
    "module coverage booking engine",
  );
  const bookingCoverage = coverage.coverage.modules.find((item: any) => item.module === "booking_engine");
  assert(bookingCoverage, "module coverage must include booking_engine");
  assert.equal(bookingCoverage.readOnlyTool, true);
  assert.equal(bookingCoverage.realData, true);
  assert.equal(bookingCoverage.tenantGuard, true);
  assert.equal(bookingCoverage.tested, true);
  assert.equal(bookingCoverage.coverage, "good");
  assert(bookingCoverage.tools.includes("getBookingEngineReadinessHealth"), "booking coverage must list dedicated tool");

  await expectJson<any>(
    await api("/api/agent/chat", {
      method: "POST",
      headers: { cookie: superadminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        message: "Analise a prontidao da Booking Engine desta propriedade.",
        context: { route: "/?view=agent-center", propertyId: "prop-qa-alpha" },
      }),
    }),
    200,
    "superadmin booking engine second run",
  );
  const recommendations = await expectJson<any>(
    await api("/api/agents/recommendations?search=Completar%20Booking%20Engine&status=active", {
      headers: { cookie: superadminCookie },
    }),
    200,
    "booking engine recommendations",
  );
  const bookingRecommendations = recommendations.recommendations.filter(
    (item: any) => item.propertyId === "prop-qa-alpha" && item.title === "Completar Booking Engine antes de vender direto",
  );
  assert.equal(bookingRecommendations.length, 1, "booking engine recommendation must be deduplicated");

  const gate = spawnSync(process.execPath, [tsxCli, "scripts/agent-security-gate.ts"], {
    cwd: root,
    env: process.env,
    encoding: "utf8",
  });
  assert.equal(gate.status, 0, `security gate must pass. stdout=${gate.stdout} stderr=${gate.stderr}`);

  console.log("[agent:booking-engine:test] Roomix Agent Booking Engine smoke checks passed.");
} finally {
  await stopChild(appProcess);
  await removeTempDir(tempDir);
}
