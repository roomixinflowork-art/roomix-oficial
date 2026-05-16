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
process.env.ROOMIX_AUTH_SECRET = "roomix-data-integrity-smoke-secret";
process.env.ROOMIX_LOGIN_RATE_LIMIT_MAX = "100";
process.env.ROOMIX_SENSITIVE_RATE_LIMIT_MAX = "80";
delete process.env.OPENAI_API_KEY;
delete process.env.ROOMIX_OPENAI_API_KEY;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-data-integrity-"));
const databasePath = path.join(tempDir, "roomix.sqlite");
const password = "roomix-data-integrity-password";
const seedHashSalt = "roomix-data-integrity-salt";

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
  assert(!/sk-[A-Za-z0-9._-]{10,}|passwordHash|accessToken|refreshToken|apiKey/i.test(text), `${label}: leaked secret marker`);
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

const assertItemsScoped = (items: any[], propertyId: string, label: string) => {
  assert(Array.isArray(items), `${label}: expected array payload`);
  for (const item of items) {
    assert.equal(item.propertyId, propertyId, `${label}: item leaked outside ${propertyId}`);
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

  const superadminCookie = await login("superadmin@roomix.test");
  const ownerCookie = await login("owner@roomix.test");
  const superHeaders = { cookie: superadminCookie };

  const ownerBetaRooms = await api("/api/properties/prop-qa-beta/rooms", { headers: { cookie: ownerCookie } });
  assert.equal((await expectJson<{ error: string }>(ownerBetaRooms, 403, "owner beta rooms denied")).error, "PROPERTY_FORBIDDEN");

  const alphaRooms = await expectJson<{ rooms: any[] }>(
    await api("/api/properties/prop-qa-alpha/rooms", { headers: superHeaders }),
    200,
    "alpha rooms scoped",
  );
  const betaRooms = await expectJson<{ rooms: any[] }>(
    await api("/api/properties/prop-qa-beta/rooms", { headers: superHeaders }),
    200,
    "beta rooms scoped",
  );
  assertItemsScoped(alphaRooms.rooms, "prop-qa-alpha", "alpha rooms");
  assertItemsScoped(betaRooms.rooms, "prop-qa-beta", "beta rooms");
  assert.notDeepEqual(
    alphaRooms.rooms.map((room) => room.id).sort(),
    betaRooms.rooms.map((room) => room.id).sort(),
    "property room lists must not be interchangeable",
  );

  const rateEndpoints = [
    ["rate templates", "/api/properties/prop-qa-alpha/rate-templates", "rateTemplates"],
    ["seasons", "/api/properties/prop-qa-alpha/seasons", "seasons"],
    ["restrictions", "/api/properties/prop-qa-alpha/rate-restrictions", "rateRestrictions"],
    ["exceptions", "/api/properties/prop-qa-alpha/rate-exceptions", "rateExceptions"],
    [
      "calendar",
      "/api/properties/prop-qa-alpha/rate-calendar?startDate=2026-04-30&endDate=2027-01-01&scopeType=room_type",
      "cells",
    ],
    ["history", "/api/properties/prop-qa-alpha/rate-history", "history"],
  ] as const;
  for (const [label, endpoint, key] of rateEndpoints) {
    const response = await api(endpoint, { headers: superHeaders });
    assert.notEqual(response.status, 429, `${label}: normal rate flow must not be rate limited`);
    const payload = await expectJson<Record<string, any[]> & { meta?: { propertyId?: string; source?: string } }>(
      response,
      200,
      label,
    );
    assert.equal(payload.meta?.propertyId, "prop-qa-alpha", `${label}: response metadata must match property`);
    assert.equal(payload.meta?.source, "real", `${label}: response metadata must confirm real source`);
    assertItemsScoped(payload[key] || [], "prop-qa-alpha", label);
  }

  const ratesServiceSource = fs.readFileSync(path.join(root, "src", "services", "ratesApiService.ts"), "utf8");
  assert(ratesServiceSource.includes("signal?: AbortSignal"), "rates service must accept AbortSignal");
  assert(ratesServiceSource.includes("RATES_REQUEST_ABORTED"), "rates service must report aborted requests safely");
  assert(ratesServiceSource.includes('options.fallback !== "mock"'), "rates workspace must not fall back to mock data");
  assert(ratesServiceSource.includes("signal: options.signal"), "rates workspace must pass abort signals to scoped requests");

  const appSource = fs.readFileSync(path.join(root, "src", "App.tsx"), "utf8");
  const setupStart = appSource.indexOf("const PropertySetup =");
  const setupEnd = appSource.indexOf("const RateAutomationWorkspace =", setupStart);
  const setupSource = appSource.slice(setupStart, setupEnd);
  assert(setupSource.includes('useState("general")'), "Property Setup must default to general/location tab");
  assert(setupSource.includes("onInitialInventoryTabConsumed"), "explicit inventory CTA must be consumed after use");
  assert(!setupSource.includes("[initialInventoryTab, property.id]"), "property object changes must not reset setup tabs");
  assert(!setupSource.includes("const loadInventory = async (targetProperty"), "Property Setup must not duplicate inventory loading");
  assert(appSource.includes("ratesRequestSequenceRef"), "rates UI must track request sequence");
  assert(appSource.includes("new AbortController()"), "rates UI must abort obsolete requests");
  assert(appSource.includes("workspace.propertyId !== requestPropertyId"), "rates UI must ignore cross-property responses");
  assert(appSource.includes("Sem dados suficientes"), "Operational Pulse must expose an empty state for insufficient data");
  assert(!appSource.includes("formatPropertyCurrency(345.5)"), "Operational Pulse must not hardcode ADR");
  assert(!appSource.includes("formatPropertyCurrency(289.1)"), "Operational Pulse must not hardcode RevPAR");

  const securitySource = fs.readFileSync(path.join(root, "server", "security.ts"), "utf8");
  assert(securitySource.includes("req.security?.actorUserId"), "API rate limiter must key authenticated users separately");
  assert(securitySource.includes("keySubject"), "API rate limiter must not collapse authenticated GETs into an empty email bucket");

  console.log("[roomix:data-integrity:test] Roomix data integrity smoke checks passed.");
} finally {
  await stopChild(appProcess);
  await removeTempDir(tempDir);
}
