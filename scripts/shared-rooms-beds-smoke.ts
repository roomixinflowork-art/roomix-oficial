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
process.env.ROOMIX_AUTH_SECRET = "shared-rooms-beds-smoke-secret";
process.env.ROOMIX_LOGIN_RATE_LIMIT_MAX = "100";
process.env.ROOMIX_SENSITIVE_RATE_LIMIT_MAX = "1000";
process.env.CHANNEL_MANAGER_MODE = "mock";
process.env.PAYMENT_GATEWAY_REAL_CONNECT_ENABLED = "false";
process.env.COMMUNICATION_AUTOMATION_WORKER_ENABLED = "false";
delete process.env.MERCADO_PAGO_CLIENT_ID;
delete process.env.MERCADO_PAGO_REDIRECT_URI;
delete process.env.INFINITEPAY_ACCESS_TOKEN;
delete process.env.OPENAI_API_KEY;
delete process.env.ROOMIX_OPENAI_API_KEY;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-shared-beds-"));
const databasePath = path.join(tempDir, "roomix.sqlite");
const password = "shared-rooms-beds-password";
const seedHashSalt = "shared-rooms-beds-salt";

process.env.DATABASE_URL = `file:${databasePath}`;
process.env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH = `scrypt:${seedHashSalt}:${crypto
  .scryptSync(password, seedHashSalt, 64)
  .toString("hex")}`;

type ApiRoomType = {
  id: string;
  isShared: boolean;
  defaultSalesBase: "per-room" | "per-bed";
  maxOccupancy: number;
  baseOccupancy: number;
  bedCount: number;
};

type ApiBed = {
  id: string;
  label: string;
  status: string;
  isActive?: boolean;
  active?: boolean;
  position?: number;
  order?: number;
};

type ApiRoom = {
  id: string;
  roomTypeId: string;
  isShared: boolean;
  capacity: number;
  defaultSalesBase: "per-room" | "per-bed";
  beds: ApiBed[];
};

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
    !/password_hash|passwordHash|"password"|password:|Bearer\s+[A-Za-z0-9._-]+|roomix_session=[A-Za-z0-9._-]+|set-cookie:\s*[^;]+|session_hash|sessionToken|auth_sessions|accessToken|refreshToken|clientSecret|secretKey|apiKey|cookie|cpf|passport|document_number/i.test(text),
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
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`App exited early (${child.exitCode}): ${output.join("\n")}`);
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return;
    } catch {
      // Wait until the temporary server is ready.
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
  if (!exited && child.exitCode === null) child.kill("SIGKILL");
  await delay(250);
};

const removeTempDir = async (dir: string) => {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      return;
    } catch (error) {
      if (attempt === 5) {
        console.warn(`[shared-rooms:test] Temporary cleanup skipped: ${error instanceof Error ? error.message : "unknown"}`);
        return;
      }
      await delay(250 * (attempt + 1));
    }
  }
};

let appProcess: ChildProcessWithoutNullStreams | null = null;

try {
  const appSource = fs.readFileSync(path.join(root, "src", "App.tsx"), "utf8");
  assert(
    appSource.includes("const effectiveSkipUnits = skipUnits && !isSharedRoomType"),
    "UI must not allow shared room types to skip the physical shared unit",
  );
  assert(
    appSource.includes("bedCount: editingRoomTypeIsPrivate ? 0 : nextCapacity"),
    "UI capacity editing must keep shared bedCount aligned with total capacity",
  );
  assert(
    appSource.includes("const refreshedRooms = await inventoryApiService.listRooms(inventoryProperty.id)"),
    "UI must refresh backend rooms after saving a shared room type so Camas and Mapa see generated beds",
  );
  assert(
    appSource.includes("Number(bed.position ?? bed.order ?? index + 1)"),
    "UI must understand the backend bed sort_order/order contract",
  );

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
  const viewerCookie = await login("viewer.alpha@roomix.test");
  const alphaHeaders = { cookie: ownerCookie, "content-type": "application/json" };
  const viewerHeaders = { cookie: viewerCookie, "content-type": "application/json" };

  const roomTypePayload = {
    name: "Dormitorio Compartilhado Smoke",
    description: "Smoke de PMS para venda por cama",
    capacityAdults: 10,
    capacityChildren: 0,
    maxOccupancy: 10,
    baseOccupancy: 1,
    isShared: true,
    isPrivateRoom: false,
    defaultSalesBase: "per-bed",
    pricingUnit: "bed",
    bedCount: 10,
    status: "active",
  };

  const createdType = await expectJson<{ roomType: ApiRoomType }>(
    await api("/api/properties/prop-qa-alpha/room-types", {
      method: "POST",
      headers: alphaHeaders,
      body: JSON.stringify(roomTypePayload),
    }),
    201,
    "create shared room type",
  );
  assert.equal(createdType.roomType.isShared, true, "shared room type must persist shared flag");
  assert.equal(createdType.roomType.defaultSalesBase, "per-bed", "shared room type must sell per bed");
  assert.equal(createdType.roomType.maxOccupancy, 10, "shared room type must persist capacity");
  assert.equal(createdType.roomType.baseOccupancy, 1, "shared room type base sale must be 1");
  assert.equal(createdType.roomType.bedCount, 10, "shared room type must persist bed count");

  const createdRoom = await expectJson<{ room: ApiRoom }>(
    await api("/api/properties/prop-qa-alpha/rooms", {
      method: "POST",
      headers: alphaHeaders,
      body: JSON.stringify({
        roomTypeId: createdType.roomType.id,
        number: "D10",
        name: "Dormitorio D10",
        floor: "1",
        status: "active",
        housekeepingStatus: "clean",
        maintenanceStatus: "ok",
        isActive: true,
      }),
    }),
    201,
    "create shared physical room",
  );
  assert.equal(createdRoom.room.isShared, true, "shared physical room must expose shared flag");
  assert.equal(createdRoom.room.defaultSalesBase, "per-bed", "shared physical room must expose per-bed sales");
  assert.equal(createdRoom.room.capacity, 10, "shared physical room must expose bed capacity");
  assert.equal(createdRoom.room.beds.length, 10, "shared physical room must generate 10 beds");
  assert.deepEqual(
    createdRoom.room.beds.map((bed) => bed.label),
    Array.from({ length: 10 }, (_, index) => `Cama ${index + 1}`),
    "default bed labels must be sequential",
  );

  const renamedBed = { ...createdRoom.room.beds[0], label: "Cama Azul", name: "Cama Azul" };
  const renamedRoom = await expectJson<{ room: ApiRoom }>(
    await api(`/api/properties/prop-qa-alpha/rooms/${createdRoom.room.id}`, {
      method: "PATCH",
      headers: alphaHeaders,
      body: JSON.stringify({
        roomTypeId: createdRoom.room.roomTypeId,
        number: "D10",
        name: "Dormitorio D10",
        floor: "1",
        status: "active",
        housekeepingStatus: "clean",
        maintenanceStatus: "ok",
        isActive: true,
        beds: [renamedBed, ...createdRoom.room.beds.slice(1)],
      }),
    }),
    200,
    "rename bed",
  );
  assert.equal(renamedRoom.room.beds[0].label, "Cama Azul", "bed rename must persist");
  assert.equal(renamedRoom.room.beds.length, 10, "bed rename must not duplicate beds");

  await expectJson(
    await api("/api/properties/prop-qa-beta/rooms", {
      method: "GET",
      headers: { cookie: ownerCookie },
    }),
    403,
    "owner must not list beds from another property",
  );

  await expectJson(
    await api(`/api/properties/prop-qa-alpha/rooms/${createdRoom.room.id}`, {
      method: "PATCH",
      headers: viewerHeaders,
      body: JSON.stringify({
        ...renamedRoom.room,
        beds: renamedRoom.room.beds.map((bed, index) => ({
          ...bed,
          label: index === 0 ? "Viewer nao pode editar" : bed.label,
        })),
      }),
    }),
    403,
    "viewer must not alter shared room beds",
  );

  const firstBed = renamedRoom.room.beds[0];
  const secondBed = renamedRoom.room.beds[1];
  const baseReservationPayload = {
    roomId: renamedRoom.room.id,
    roomTypeId: renamedRoom.room.roomTypeId,
    checkInDate: "2027-04-01",
    checkOutDate: "2027-04-04",
    status: "confirmed",
    source: "direct",
    adults: 1,
    children: 0,
    totalAmount: 300,
    paidAmount: 0,
    notes: "Smoke compartilhado",
  };

  const bedReservation = await expectJson<{ reservation: { id: string; bedId: string | null } }>(
    await api("/api/properties/prop-qa-alpha/reservations", {
      method: "POST",
      headers: alphaHeaders,
      body: JSON.stringify({
        ...baseReservationPayload,
        guestId: "guest-qa-alpha-ana",
        bedId: firstBed.id,
        reservationCode: "QA-SHARED-BED-1",
      }),
    }),
    201,
    "create reservation by bed",
  );
  assert.equal(bedReservation.reservation.bedId, firstBed.id, "reservation must persist bedId");

  await expectJson(
    await api("/api/properties/prop-qa-alpha/reservations", {
      method: "POST",
      headers: alphaHeaders,
      body: JSON.stringify({
        ...baseReservationPayload,
        guestId: "guest-qa-alpha-bruno",
        bedId: secondBed.id,
        reservationCode: "QA-SHARED-BED-2",
      }),
    }),
    201,
    "same shared room can sell another bed in the same period",
  );

  await expectJson(
    await api("/api/properties/prop-qa-alpha/reservations", {
      method: "POST",
      headers: alphaHeaders,
      body: JSON.stringify({
        ...baseReservationPayload,
        guestId: "guest-qa-alpha-bruno",
        bedId: firstBed.id,
        reservationCode: "QA-SHARED-BED-CONFLICT",
      }),
    }),
    409,
    "same bed must remain conflict-protected",
  );

  await expectJson(
    await api("/api/properties/prop-qa-alpha/reservations", {
      method: "POST",
      headers: alphaHeaders,
      body: JSON.stringify({
        ...baseReservationPayload,
        guestId: "guest-qa-alpha-bruno",
        bedId: null,
        reservationCode: "QA-SHARED-BED-MISSING",
      }),
    }),
    400,
    "shared room reservation must require bedId",
  );

  await expectJson(
    await api("/api/properties/prop-qa-alpha/reservations", {
      method: "POST",
      headers: alphaHeaders,
      body: JSON.stringify({
        ...baseReservationPayload,
        roomId: "room-qa-alpha-101",
        roomTypeId: "rt-qa-alpha-standard",
        guestId: "guest-qa-alpha-bruno",
        bedId: firstBed.id,
        reservationCode: "QA-PRIVATE-BED-BLOCK",
        checkInDate: "2027-05-01",
        checkOutDate: "2027-05-03",
      }),
    }),
    400,
    "private room reservation must reject bedId",
  );

  const finalRooms = await expectJson<{ rooms: ApiRoom[] }>(
    await api("/api/properties/prop-qa-alpha/rooms", { headers: { cookie: ownerCookie } }),
    200,
    "list alpha rooms after shared setup",
  );
  const persistedRoom = finalRooms.rooms.find((room) => room.id === renamedRoom.room.id);
  assert(persistedRoom, "shared room must be returned by inventory listing");
  assert.equal(persistedRoom?.beds.length, 10, "inventory listing must keep 10 beds");
  assert.equal(persistedRoom?.beds[0].label, "Cama Azul", "inventory listing must keep renamed bed");

  console.log("[shared-rooms:test] shared room types, bed generation, bed reservations and isolation passed");
} finally {
  await stopChild(appProcess);
  await removeTempDir(tempDir);
}
