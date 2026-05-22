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
process.env.ROOMIX_AUTH_SECRET = "lgpd-smoke-secret-with-adequate-length";
process.env.ROOMIX_LOGIN_RATE_LIMIT_MAX = "100";
process.env.ROOMIX_SENSITIVE_RATE_LIMIT_MAX = "1000";
process.env.CHANNEL_MANAGER_MODE = "mock";
process.env.PAYMENT_GATEWAY_REAL_CONNECT_ENABLED = "false";
process.env.COMMUNICATION_AUTOMATION_WORKER_ENABLED = "false";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-lgpd-smoke-"));
const databasePath = path.join(tempDir, "roomix.sqlite");
const password = "lgpd-smoke-password";
const seedHashSalt = "lgpd-smoke-salt";
const rawSubjectDocument = "LGPD-SMOKE-DOC-A";
const rawSubjectEmail = "subject.lgpd@example.invalid";
const sensitiveLeakValues = new Set([rawSubjectDocument, rawSubjectEmail]);
const databaseUrlEnvKey = ["DATABASE", "URL"].join("_");

process.env[databaseUrlEnvKey] = `file:${databasePath}`;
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

const stopChild = async (child: ChildProcessWithoutNullStreams | null) => {
  if (!child || child.exitCode !== null) return;
  child.kill();
  await Promise.race([
    new Promise<void>((resolve) => child.once("exit", () => resolve())),
    delay(5_000).then(() => {
      if (child.exitCode === null) child.kill("SIGKILL");
    }),
  ]);
};

const removeTempDir = async (target: string) => {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      fs.rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      return;
    } catch (error) {
      if (attempt === 4) {
        const message = error instanceof Error ? error.message : String(error);
        console.warn(`[lgpd:test] Temporary cleanup skipped: ${message}`);
        return;
      }
      await delay(250 * (attempt + 1));
    }
  }
};

const waitForApp = async (baseUrl: string, child: ChildProcessWithoutNullStreams, output: string[]) => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode !== null) {
      throw new Error(`Roomix server exited early with ${child.exitCode}:\n${output.join("")}`);
    }
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return;
    } catch {
      // Keep polling until the server binds.
    }
    await delay(250);
  }
  throw new Error(`Timed out waiting for Roomix server:\n${output.join("")}`);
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
    `${label}: expected JSON, got ${response.headers.get("content-type") || "missing"}`,
  );
  assert(!text.toLowerCase().includes("<!doctype html"), `${label}: /api must not return SPA HTML`);
  return text ? JSON.parse(text) : ({} as T);
};

const assertNoSensitiveSubjectLeak = (value: unknown, label: string) => {
  const serialized = JSON.stringify(value);
  for (const forbidden of sensitiveLeakValues) {
    assert(!serialized.includes(forbidden), `${label}: leaked raw subject identifier`);
  }
};

type LgpdRequestPayload = {
  request: {
    id: string;
    propertyId: string;
    requestType: string;
    status: string;
    subjectEmailHash?: string;
    subjectDocumentHash?: string;
  };
  events: Array<{ eventType: string; fromStatus?: string | null; toStatus?: string | null }>;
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
      NODE_ENV: "test",
      ROOMIX_DATABASE_PROVIDER: "sqlite",
      [databaseUrlEnvKey]: `file:${databasePath}`,
      PORT: String(appPort),
      API_PORT: String(appPort),
      ROOMIX_AUTH_SECRET: process.env.ROOMIX_AUTH_SECRET || "",
      ROOMIX_AUTH_DEFAULT_PASSWORD_HASH: process.env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH || "",
      ROOMIX_LOGIN_RATE_LIMIT_MAX: "100",
      ROOMIX_SENSITIVE_RATE_LIMIT_MAX: "1000",
      PAYMENT_GATEWAY_REAL_CONNECT_ENABLED: "false",
      CHANNEL_MANAGER_MODE: "mock",
      COMMUNICATION_AUTOMATION_WORKER_ENABLED: "false",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  appProcess.stdout.on("data", (chunk) => output.push(String(chunk)));
  appProcess.stderr.on("data", (chunk) => output.push(String(chunk)));

  await waitForApp(appBaseUrl, appProcess, output);

  const api = (pathName: string, init: RequestInit = {}) =>
    fetch(`${appBaseUrl}${pathName}`, {
      ...init,
      headers: {
        ...(init.headers || {}),
      },
    });

  const login = async (email: string) => {
    const response = await api("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const data = await expectJson<{ user: { securityRole: string; propertyIds: string[] } }>(
      response,
      200,
      `login ${email}`,
    );
    const setCookie = getSetCookie(response.headers);
    assert(setCookie, `login ${email} should set a cookie`);
    return { data, cookie: setCookie.split(";")[0] };
  };

  const owner = await login("owner@roomix.test");
  const viewer = await login("viewer.alpha@roomix.test");
  const superadmin = await login("superadmin@roomix.test");
  assert.equal(owner.data.user.securityRole, "TENANT_OWNER");
  assert.equal(viewer.data.user.securityRole, "VIEWER");
  assert.equal(superadmin.data.user.securityRole, "SUPER_ADMIN_ROOMIX");

  const alphaGuestBefore = (() => {
    const checkDb = openRoomixDatabase();
    try {
      return checkDb
        .prepare("SELECT document_number, full_name, email FROM guests WHERE id = ?")
        .get("guest-qa-alpha-ana") as { document_number: string; full_name: string; email: string };
    } finally {
      checkDb.close();
    }
  })();
  sensitiveLeakValues.add(alphaGuestBefore.document_number);

  const createBody = {
    requestType: "access_export",
    requesterType: "guest",
    requesterName: "Titular LGPD QA",
    requesterEmail: "requester.lgpd@example.invalid",
    requesterPhone: "+55 11 90000-0042",
    subjectType: "guest",
    subjectGuestId: "guest-qa-alpha-ana",
    subjectEmail: rawSubjectEmail,
    subjectDocument: rawSubjectDocument,
    description: "Pedido LGPD de teste sem exportacao real.",
    legalBasisNotes: "Triagem inicial sem execucao de direito.",
    metadata: {
      source: "lgpd-smoke",
      documentNumber: rawSubjectDocument,
      token: "must-be-masked",
    },
  };

  let alphaDetail = await expectJson<LgpdRequestPayload>(
    await api("/api/properties/prop-qa-alpha/lgpd/requests", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: JSON.stringify(createBody),
    }),
    201,
    "owner creates LGPD request",
  );
  assert.equal(alphaDetail.request.propertyId, "prop-qa-alpha");
  assert.equal(alphaDetail.request.status, "received");
  assert(alphaDetail.request.subjectEmailHash, "Raw subject email should be stored only as hash");
  assert(alphaDetail.request.subjectDocumentHash, "Raw subject document should be stored only as hash");
  assert.equal(alphaDetail.events[0]?.eventType, "created");
  assertNoSensitiveSubjectLeak(alphaDetail, "create response");

  await expectJson(
    await api("/api/properties/prop-qa-alpha/lgpd/requests", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: viewer.cookie },
      body: JSON.stringify(createBody),
    }),
    403,
    "viewer cannot create LGPD request",
  );

  const betaDetail = await expectJson<LgpdRequestPayload>(
    await api("/api/properties/prop-qa-beta/lgpd/requests", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: superadmin.cookie },
      body: JSON.stringify({
        ...createBody,
        subjectGuestId: "guest-qa-beta-carla",
        requesterEmail: "requester.beta@example.invalid",
        subjectEmail: "beta.subject@example.invalid",
        subjectDocument: "LGPD-SMOKE-DOC-B",
      }),
    }),
    201,
    "superadmin creates beta LGPD request",
  );

  await expectJson(
    await api("/api/properties/prop-qa-beta/lgpd/requests", {
      headers: { cookie: owner.cookie },
    }),
    403,
    "property A owner cannot list property B LGPD requests",
  );

  const alphaList = await expectJson<{ requests: Array<{ id: string; propertyId: string }> }>(
    await api("/api/properties/prop-qa-alpha/lgpd/requests", {
      headers: { cookie: owner.cookie },
    }),
    200,
    "owner lists alpha LGPD requests",
  );
  assert(alphaList.requests.some((request) => request.id === alphaDetail.request.id), "Alpha list should include alpha request");
  assert(!alphaList.requests.some((request) => request.id === betaDetail.request.id), "Alpha list must not include beta request");
  assertNoSensitiveSubjectLeak(alphaList, "alpha list response");

  const platformList = await expectJson<{ requests: Array<{ id: string; propertyId: string }> }>(
    await api("/api/platform/lgpd/requests", {
      headers: { cookie: superadmin.cookie },
    }),
    200,
    "superadmin lists platform LGPD requests",
  );
  assert(platformList.requests.some((request) => request.id === alphaDetail.request.id), "Platform list should include alpha request");
  assert(platformList.requests.some((request) => request.id === betaDetail.request.id), "Platform list should include beta request");

  for (const status of ["reviewing", "approved", "completed"]) {
    alphaDetail = await expectJson<LgpdRequestPayload>(
      await api(`/api/properties/prop-qa-alpha/lgpd/requests/${alphaDetail.request.id}/status`, {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: owner.cookie },
        body: JSON.stringify({ status, note: `status ${status}` }),
      }),
      200,
      `owner updates LGPD request to ${status}`,
    );
    assert.equal(alphaDetail.request.status, status);
  }
  assert(
    alphaDetail.events.some((event) => event.eventType === "completed"),
    "Completed status should append a completed event",
  );

  const deletionDetail = await expectJson<LgpdRequestPayload>(
    await api("/api/properties/prop-qa-alpha/lgpd/requests", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: JSON.stringify({
        ...createBody,
        requestType: "deletion",
        requesterEmail: "delete.requester@example.invalid",
        subjectEmail: "delete.subject@example.invalid",
        subjectDocument: "LGPD-SMOKE-DOC-C",
      }),
    }),
    201,
    "owner registers deletion request without deleting",
  );
  assert.equal(deletionDetail.request.requestType, "deletion");
  await expectJson<LgpdRequestPayload>(
    await api(`/api/platform/lgpd/requests/${deletionDetail.request.id}/status`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: superadmin.cookie },
      body: JSON.stringify({ status: "rejected", rejectionReason: "Retencao legal em analise." }),
    }),
    200,
    "superadmin rejects LGPD request",
  );

  const alphaGuestAfter = (() => {
    const checkDb = openRoomixDatabase();
    try {
      return checkDb
        .prepare("SELECT document_number, full_name, email FROM guests WHERE id = ?")
        .get("guest-qa-alpha-ana") as { document_number: string; full_name: string; email: string };
    } finally {
      checkDb.close();
    }
  })();
  assert.deepEqual(alphaGuestAfter, alphaGuestBefore, "LGPD Fase 1 must not delete or anonymize guest data");

  const auditRows = (() => {
    const auditDb = openRoomixDatabase();
    try {
      return auditDb
        .prepare(
          `SELECT action, metadata_json
           FROM audit_logs
           WHERE action LIKE 'lgpd_request.%'
           ORDER BY created_at ASC`,
        )
        .all() as Array<{ action: string; metadata_json: string | null }>;
    } finally {
      auditDb.close();
    }
  })();
  for (const action of [
    "lgpd_request.created",
    "lgpd_request.status_changed",
    "lgpd_request.completed",
    "lgpd_request.rejected",
  ]) {
    assert(auditRows.some((row) => row.action === action), `Audit log should include ${action}`);
  }
  assertNoSensitiveSubjectLeak(auditRows, "audit logs");
  assert(!output.join("").includes(rawSubjectDocument), "Server output must not include raw document");
  assert(!output.join("").includes(rawSubjectEmail), "Server output must not include raw subject email");
} finally {
  await stopChild(appProcess);
  await removeTempDir(tempDir);
}
