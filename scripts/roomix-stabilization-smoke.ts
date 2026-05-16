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
process.env.ROOMIX_AUTH_SECRET = "roomix-stabilization-smoke-secret";
process.env.ROOMIX_LOGIN_RATE_LIMIT_MAX = "100";
process.env.ROOMIX_SENSITIVE_RATE_LIMIT_MAX = "1000";
delete process.env.OPENAI_API_KEY;
delete process.env.ROOMIX_OPENAI_API_KEY;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-stabilization-"));
const databasePath = path.join(tempDir, "roomix.sqlite");
const password = "roomix-stabilization-password";
const seedHashSalt = "roomix-stabilization-salt";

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
    const data = await expectJson<any>(response, 200, `login ${email}`);
    const setCookie = getSetCookie(response.headers);
    assert(setCookie, `login ${email} must set cookie`);
    return { cookie: setCookie.split(";")[0], user: data.user };
  };

  const superadmin = await login("superadmin@roomix.test");
  const owner = await login("owner@roomix.test");
  const superHeaders = { cookie: superadmin.cookie, "content-type": "application/json" };
  const ownerHeaders = { cookie: owner.cookie, "content-type": "application/json" };

  const deniedCenter = await api("/api/agents/center/summary", { headers: { cookie: owner.cookie } });
  assert.equal((await expectJson<{ error: string }>(deniedCenter, 403, "owner center denied")).error, "SUPERADMIN_REQUIRED");

  const centerSummary = await expectJson<any>(
    await api("/api/agents/center/summary", { headers: { cookie: superadmin.cookie } }),
    200,
    "superadmin center summary",
  );
  assert(centerSummary.summary?.securityGate, "Agent Center summary must include Security Gate");
  assert(centerSummary.summary?.llmProvider, "Agent Center summary must include LLM provider metadata");

  const propertiesHealth = await expectJson<any>(
    await api("/api/agents/center/properties-health", { headers: { cookie: superadmin.cookie } }),
    200,
    "superadmin properties health",
  );
  assert(Array.isArray(propertiesHealth.properties), "Agent Center properties health must be an array");

  const alphaRooms = await expectJson<any>(
    await api("/api/properties/prop-qa-alpha/rooms", { headers: { cookie: superadmin.cookie } }),
    200,
    "alpha rooms",
  );
  const betaRooms = await expectJson<any>(
    await api("/api/properties/prop-qa-beta/rooms", { headers: { cookie: superadmin.cookie } }),
    200,
    "beta rooms",
  );
  assert(alphaRooms.rooms.every((room: any) => room.propertyId === "prop-qa-alpha"), "alpha rooms must stay scoped to alpha");
  assert(betaRooms.rooms.every((room: any) => room.propertyId === "prop-qa-beta"), "beta rooms must stay scoped to beta");
  assert(!betaRooms.rooms.some((room: any) => room.number === "101" && room.name?.includes("Alpha")), "beta must not include alpha room data");

  const ownerBetaRooms = await api("/api/properties/prop-qa-beta/rooms", { headers: { cookie: owner.cookie } });
  assert.equal((await expectJson<{ error: string }>(ownerBetaRooms, 403, "owner beta rooms denied")).error, "PROPERTY_FORBIDDEN");

  const betaRoomTypes = await expectJson<any>(
    await api("/api/properties/prop-qa-beta/room-types", { headers: { cookie: superadmin.cookie } }),
    200,
    "beta room types",
  );
  const roomTypeId = betaRoomTypes.roomTypes[0]?.id;
  assert(roomTypeId, "beta fixture must have a room type");
  const createRoom = await expectJson<any>(
    await api("/api/properties/prop-qa-beta/rooms", {
      method: "POST",
      headers: superHeaders,
      body: JSON.stringify({
        roomTypeId,
        number: "399",
        name: "Suite 399 Beta Smoke",
        floor: "3",
        status: "active",
        housekeepingStatus: "clean",
        maintenanceStatus: "ok",
        isActive: true,
      }),
    }),
    201,
    "create beta room",
  );
  assert.equal(createRoom.room.propertyId, "prop-qa-beta");
  assert.equal(createRoom.room.number, "399");

  const duplicateRoom = await api("/api/properties/prop-qa-beta/rooms", {
    method: "POST",
    headers: superHeaders,
    body: JSON.stringify({
      roomTypeId,
      number: "399",
      status: "active",
      housekeepingStatus: "clean",
      maintenanceStatus: "ok",
      isActive: true,
    }),
  });
  assert.equal((await expectJson<{ error: string }>(duplicateRoom, 409, "duplicate beta room rejected")).error, "ROOM_NUMBER_EXISTS");

  const reloadedBetaRooms = await expectJson<any>(
    await api("/api/properties/prop-qa-beta/rooms", { headers: { cookie: superadmin.cookie } }),
    200,
    "reloaded beta rooms",
  );
  assert(reloadedBetaRooms.rooms.some((room: any) => room.id === createRoom.room.id && room.number === "399"), "created room must persist after reload");
  assert(!reloadedBetaRooms.rooms.some((room: any) => room.propertyId !== "prop-qa-beta"), "reloaded beta rooms must not leak other properties");

  const appSource = fs.readFileSync(path.join(root, "src", "App.tsx"), "utf8");
  assert(appSource.includes("Ir para Tipos de quarto"), "rates CTA must route missing room types to room types");
  assert(appSource.includes("Ir para Quartos/Unidades"), "rates CTA must route missing units to rooms/units");
  assert(appSource.includes("Ir para Tarifas/Calendario"), "rates CTA must route missing rates to rates calendar");
  assert(!appSource.includes('showToast(t("common.inventoryFallback")'), "inventory writes must not show local fallback as a saved state");

  console.log("[roomix:stabilization:test] Roomix stabilization smoke checks passed.");
} finally {
  await stopChild(appProcess);
  await removeTempDir(tempDir);
}
