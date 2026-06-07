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
process.env.ROOMIX_AUTH_SECRET = "lgpd-smoke-secret-with-adequate-length";
process.env.ROOMIX_LOGIN_RATE_LIMIT_MAX = "100";
process.env.ROOMIX_SENSITIVE_RATE_LIMIT_MAX = "1000";
process.env.CHANNEL_MANAGER_MODE = "mock";
process.env.PAYMENT_GATEWAY_REAL_CONNECT_ENABLED = "false";
process.env.COMMUNICATION_AUTOMATION_WORKER_ENABLED = "false";

const usePostgres = process.env.ROOMIX_LGPD_SMOKE_PROVIDER === "postgres";
process.env.ROOMIX_DATABASE_PROVIDER = usePostgres ? "postgres" : "sqlite";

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

process.env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH = `scrypt:${seedHashSalt}:${crypto
  .scryptSync(password, seedHashSalt, 64)
  .toString("hex")}`;
if (!usePostgres) {
  process.env[databaseUrlEnvKey] = `file:${databasePath}`;
}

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

const assertNoExportSecretLeak = (value: unknown, label: string) => {
  const serialized = JSON.stringify(value);
  const databaseUrlMarker = databaseUrlEnvKey.replace("_", "[-_]");
  const secretMarkerPattern = new RegExp(
    `password_hash|passwordHash|session_hash|sessionHash|access_token|refresh_token|api_key|cookie|authorization|${databaseUrlMarker}|postgresql:\\/\\/`,
    "i",
  );
  assert(
    !secretMarkerPattern.test(serialized),
    `${label}: leaked secret marker`,
  );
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

type LgpdExportPreviewPayload = {
  preview: {
    request: {
      id: string;
      propertyId: string;
      requestType: string;
      status: string;
    };
    guestProfile: { id: string; documentNumberMasked?: string; documentPresent?: boolean } | null;
    reservations: Array<{ id: string; guestId?: string; status?: string }>;
    communications: {
      events: unknown[];
      notifications: unknown[];
      outbox: Array<{ recipientEmailMasked?: string | null; recipientPhoneMasked?: string | null }>;
    };
    fnrh: {
      reservationStatuses: unknown[];
      submissionLogs: unknown[];
    };
    billing: {
      invoices: unknown[];
      paymentRecords: unknown[];
    };
    audit: {
      requestEvents: Array<{ eventType: string }>;
      auditLogs: unknown[];
    };
    summary: {
      reservationCount: number;
      communicationCount: number;
      fnrhCount: number;
      billingCount: number;
      warningCount: number;
    };
    warnings: string[];
  };
};

type LgpdAnonymizationDryRunPayload = {
  dryRun: {
    request: {
      id: string;
      propertyId: string;
      requestType: string;
      status: string;
    };
    subject: {
      directIdentifiers: {
        guestId?: string | null;
        userId?: string | null;
        reservationId?: string | null;
      };
      hashOnly: boolean;
    };
    proposedActions: Array<{
      table: string;
      field: string;
      action: "mask" | "redact" | "retain" | "skip";
      reason: string;
      count: number;
      risk: "low" | "medium" | "high";
    }>;
    blockedActions: Array<{
      area: string;
      reason: string;
      legalOrOperationalNeed: string;
    }>;
    impactedRecords: {
      guests: number;
      reservations: number;
      communications: number;
      fnrh: number;
      billing: number;
      payments: number;
      auditLogs: number;
    };
    audit: {
      requestEvents: Array<{ eventType: string }>;
      auditLogs: unknown[];
    };
    summary: {
      proposedActionCount: number;
      blockedActionCount: number;
      impactedRecordCount: number;
      warningCount: number;
    };
    warnings: string[];
  };
};

type LgpdRetentionReportPayload = {
  report: {
    propertyId: string | null;
    policyVersion: string;
    summary: {
      totalRecords: number;
      candidatesForFutureReview: number;
      blockedFromAutoDeletion: number;
      categoryCount: number;
      warningCount: number;
      actionMode: "report_only";
    };
    categories: Array<{
      area: string;
      table: string;
      totalRecords: number;
      candidatesForFutureReview: number;
      blockedFromAutoDeletion: number;
      actionMode: "report_only";
    }>;
    warnings: string[];
  };
};

type LgpdConsentPayload = {
  consent: {
    id: string;
    propertyId: string;
    subjectType: string;
    subjectGuestId?: string | null;
    subjectEmailHashPresent: boolean;
    subjectDocumentHashPresent: boolean;
    consentPurpose: string;
    status: string;
    source: string;
    policyVersion: string;
  };
  events: Array<{ eventType: string; fromStatus?: string | null; toStatus?: string | null }>;
};

let appProcess: ChildProcessWithoutNullStreams | null = null;

try {
  const { closePostgresPool, openOwnedPostgresPool, openRoomixDatabase } = await import("../server/db/database.ts");
  const { runMigrations, runPostgresMigrations } = await import("../server/db/migrate.ts");
  const { seedPostgresQaFoundation, seedQaFoundation } = await import("./db-seed.ts");

  if (usePostgres) {
    const pool = openOwnedPostgresPool();
    try {
      await runPostgresMigrations(pool);
      await seedPostgresQaFoundation(pool);
    } finally {
      await closePostgresPool(pool);
    }
  } else {
    const db = openRoomixDatabase();
    try {
      runMigrations(db);
      seedQaFoundation(db);
    } finally {
      db.close();
    }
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
      ROOMIX_DATABASE_PROVIDER: usePostgres ? "postgres" : "sqlite",
      [databaseUrlEnvKey]: process.env[databaseUrlEnvKey] || `file:${databasePath}`,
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

  const getAlphaGuestSnapshot = async (): Promise<{
    document_number: string;
    full_name: string;
    email: string;
    phone: string | null;
    notes: string | null;
  }> => {
    if (usePostgres) {
      const pool = openOwnedPostgresPool();
      try {
        const result = await pool.query<{
          document_number: string;
          full_name: string;
          email: string;
          phone: string | null;
          notes: string | null;
        }>(
          "SELECT document_number, full_name, email, phone, notes FROM guests WHERE id = $1",
          ["guest-qa-alpha-ana"],
        );
        assert(result.rows[0], "Alpha guest fixture should exist in PostgreSQL.");
        return result.rows[0];
      } finally {
        await closePostgresPool(pool);
      }
    }

    const checkDb = openRoomixDatabase();
    try {
      const row = checkDb
        .prepare("SELECT document_number, full_name, email, phone, notes FROM guests WHERE id = ?")
        .get("guest-qa-alpha-ana") as {
        document_number: string;
        full_name: string;
        email: string;
        phone: string | null;
        notes: string | null;
      };
      assert(row, "Alpha guest fixture should exist in SQLite.");
      return row;
    } finally {
      checkDb.close();
    }
  };

  const getLgpdAuditRows = async () => {
    if (usePostgres) {
      const pool = openOwnedPostgresPool();
      try {
        const result = await pool.query<{ action: string; metadata_json: string | Record<string, unknown> | null }>(
          `SELECT action, metadata_json
           FROM audit_logs
           WHERE action LIKE 'lgpd_request.%'
              OR action LIKE 'lgpd_consent.%'
              OR action = 'lgpd.retention_report_generated'
           ORDER BY created_at ASC`,
        );
        return result.rows;
      } finally {
        await closePostgresPool(pool);
      }
    }

    const auditDb = openRoomixDatabase();
    try {
      return auditDb
        .prepare(
          `SELECT action, metadata_json
           FROM audit_logs
           WHERE action LIKE 'lgpd_request.%'
              OR action LIKE 'lgpd_consent.%'
              OR action = 'lgpd.retention_report_generated'
           ORDER BY created_at ASC`,
        )
        .all() as Array<{ action: string; metadata_json: string | null }>;
    } finally {
      auditDb.close();
    }
  };

  const owner = await login("owner@roomix.test");
  const viewer = await login("viewer.alpha@roomix.test");
  const superadmin = await login("superadmin@roomix.test");
  assert.equal(owner.data.user.securityRole, "TENANT_OWNER");
  assert.equal(viewer.data.user.securityRole, "VIEWER");
  assert.equal(superadmin.data.user.securityRole, "SUPER_ADMIN_ROOMIX");

  const alphaGuestBefore = await getAlphaGuestSnapshot();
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
  sensitiveLeakValues.add("LGPD-SMOKE-DOC-B");
  sensitiveLeakValues.add("beta.subject@example.invalid");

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

  const ownerRetentionReport = await expectJson<LgpdRetentionReportPayload>(
    await api("/api/properties/prop-qa-alpha/lgpd/retention-report", {
      headers: { cookie: owner.cookie },
    }),
    200,
    "owner generates LGPD retention report",
  );
  assert.equal(ownerRetentionReport.report.propertyId, "prop-qa-alpha");
  assert.equal(ownerRetentionReport.report.summary.actionMode, "report_only");
  assert(
    ownerRetentionReport.report.categories.every((category) => category.actionMode === "report_only"),
    "Retention report categories must remain report-only",
  );
  assert(
    ownerRetentionReport.report.categories.some((category) => category.table === "guests"),
    "Retention report should include guests",
  );
  assert(
    ownerRetentionReport.report.categories.some((category) => category.table === "reservations"),
    "Retention report should include reservations",
  );
  assert(
    ownerRetentionReport.report.categories.some((category) => category.table === "audit_logs"),
    "Retention report should include audit logs",
  );
  assertNoSensitiveSubjectLeak(ownerRetentionReport, "owner retention report");
  assertNoExportSecretLeak(ownerRetentionReport, "owner retention report");

  await expectJson(
    await api("/api/properties/prop-qa-alpha/lgpd/retention-report", {
      headers: { cookie: viewer.cookie },
    }),
    403,
    "viewer cannot generate LGPD retention report",
  );

  await expectJson(
    await api("/api/properties/prop-qa-beta/lgpd/retention-report", {
      headers: { cookie: owner.cookie },
    }),
    403,
    "property A owner cannot generate property B retention report",
  );

  const platformRetentionReport = await expectJson<LgpdRetentionReportPayload>(
    await api("/api/platform/lgpd/retention-report", {
      headers: { cookie: superadmin.cookie },
    }),
    200,
    "superadmin generates platform LGPD retention report",
  );
  assert.equal(platformRetentionReport.report.propertyId, null);
  assert.equal(platformRetentionReport.report.summary.actionMode, "report_only");
  assertNoSensitiveSubjectLeak(platformRetentionReport, "platform retention report");
  assertNoExportSecretLeak(platformRetentionReport, "platform retention report");

  const rawConsentDocument = "LGPD-CONSENT-DOC-A";
  const rawConsentEmail = "consent.subject@example.invalid";
  sensitiveLeakValues.add(rawConsentDocument);
  sensitiveLeakValues.add(rawConsentEmail);
  const consentBody = {
    subjectType: "guest",
    subjectGuestId: "guest-qa-alpha-ana",
    subjectEmail: rawConsentEmail,
    subjectDocument: rawConsentDocument,
    consentPurpose: "pre_checkin",
    source: "admin",
    policyVersion: "privacy-2026-05",
    metadata: {
      source: "lgpd-smoke",
      documentNumber: rawConsentDocument,
      token: "consent-token-must-not-leak",
    },
  };

  const alphaConsent = await expectJson<LgpdConsentPayload>(
    await api("/api/properties/prop-qa-alpha/lgpd/consents", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: JSON.stringify(consentBody),
    }),
    201,
    "owner creates LGPD consent",
  );
  assert.equal(alphaConsent.consent.propertyId, "prop-qa-alpha");
  assert.equal(alphaConsent.consent.status, "granted");
  assert.equal(alphaConsent.consent.consentPurpose, "pre_checkin");
  assert(alphaConsent.consent.subjectEmailHashPresent, "Consent email must be stored as hash only");
  assert(alphaConsent.consent.subjectDocumentHashPresent, "Consent document must be stored as hash only");
  assert(alphaConsent.events.some((event) => event.eventType === "consent.granted"), "Consent grant event should be recorded");
  assertNoSensitiveSubjectLeak(alphaConsent, "alpha consent create response");
  assertNoExportSecretLeak(alphaConsent, "alpha consent create response");
  assert(!JSON.stringify(alphaConsent).includes("consent-token-must-not-leak"), "Consent response must not leak metadata token");

  await expectJson(
    await api("/api/properties/prop-qa-alpha/lgpd/consents", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: viewer.cookie },
      body: JSON.stringify(consentBody),
    }),
    403,
    "viewer cannot create LGPD consent",
  );

  const alphaConsentList = await expectJson<{ consents: Array<{ id: string; propertyId: string; status: string }> }>(
    await api("/api/properties/prop-qa-alpha/lgpd/consents", {
      headers: { cookie: owner.cookie },
    }),
    200,
    "owner lists LGPD consents",
  );
  assert(alphaConsentList.consents.some((consent) => consent.id === alphaConsent.consent.id), "Alpha consent list should include consent");
  assertNoSensitiveSubjectLeak(alphaConsentList, "alpha consent list");
  assertNoExportSecretLeak(alphaConsentList, "alpha consent list");

  const alphaConsentDetail = await expectJson<LgpdConsentPayload>(
    await api(`/api/properties/prop-qa-alpha/lgpd/consents/${alphaConsent.consent.id}`, {
      headers: { cookie: owner.cookie },
    }),
    200,
    "owner reads LGPD consent",
  );
  assert.equal(alphaConsentDetail.consent.id, alphaConsent.consent.id);
  assert(alphaConsentDetail.events.some((event) => event.eventType === "consent.granted"), "Consent detail should include grant event");

  await expectJson(
    await api(`/api/properties/prop-qa-alpha/lgpd/consents/${alphaConsent.consent.id}/revoke`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: viewer.cookie },
      body: JSON.stringify({ note: "viewer blocked" }),
    }),
    403,
    "viewer cannot revoke LGPD consent",
  );

  const revokedConsent = await expectJson<LgpdConsentPayload>(
    await api(`/api/properties/prop-qa-alpha/lgpd/consents/${alphaConsent.consent.id}/revoke`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: JSON.stringify({ note: "revoked by smoke", metadata: { token: "revoke-token-must-not-leak" } }),
    }),
    200,
    "owner revokes LGPD consent",
  );
  assert.equal(revokedConsent.consent.status, "revoked");
  assert(
    revokedConsent.events.some((event) => event.eventType === "consent.revoked"),
    "Consent revoke event should be recorded",
  );
  assertNoSensitiveSubjectLeak(revokedConsent, "revoked consent response");
  assertNoExportSecretLeak(revokedConsent, "revoked consent response");
  assert(!JSON.stringify(revokedConsent).includes("revoke-token-must-not-leak"), "Revoke response must not leak metadata token");

  sensitiveLeakValues.add("LGPD-CONSENT-DOC-B");
  sensitiveLeakValues.add("beta.consent.subject@example.invalid");
  const betaConsent = await expectJson<LgpdConsentPayload>(
    await api("/api/properties/prop-qa-beta/lgpd/consents", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: superadmin.cookie },
      body: JSON.stringify({
        ...consentBody,
        subjectGuestId: "guest-qa-beta-carla",
        subjectEmail: "beta.consent.subject@example.invalid",
        subjectDocument: "LGPD-CONSENT-DOC-B",
      }),
    }),
    201,
    "superadmin creates beta LGPD consent",
  );
  assertNoSensitiveSubjectLeak(betaConsent, "beta consent create response");
  assertNoExportSecretLeak(betaConsent, "beta consent create response");

  await expectJson(
    await api("/api/properties/prop-qa-beta/lgpd/consents", {
      headers: { cookie: owner.cookie },
    }),
    403,
    "property A owner cannot list property B LGPD consents",
  );

  const platformConsents = await expectJson<{ consents: Array<{ id: string; propertyId: string; status: string }> }>(
    await api("/api/platform/lgpd/consents", {
      headers: { cookie: superadmin.cookie },
    }),
    200,
    "superadmin lists platform LGPD consents",
  );
  assert(platformConsents.consents.some((consent) => consent.id === alphaConsent.consent.id), "Platform consents should include alpha consent");
  assert(platformConsents.consents.some((consent) => consent.id === betaConsent.consent.id), "Platform consents should include beta consent");
  assertNoSensitiveSubjectLeak(platformConsents, "platform consents list");
  assertNoExportSecretLeak(platformConsents, "platform consents list");

  const ownerExportPreview = await expectJson<LgpdExportPreviewPayload>(
    await api(`/api/properties/prop-qa-alpha/lgpd/requests/${alphaDetail.request.id}/export-preview`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
    }),
    200,
    "owner generates LGPD export preview",
  );
  assert.equal(ownerExportPreview.preview.request.id, alphaDetail.request.id);
  assert.equal(ownerExportPreview.preview.request.propertyId, "prop-qa-alpha");
  assert.equal(ownerExportPreview.preview.guestProfile?.id, "guest-qa-alpha-ana");
  assert(ownerExportPreview.preview.guestProfile?.documentPresent, "Export preview should signal document presence");
  assert.notEqual(
    ownerExportPreview.preview.guestProfile?.documentNumberMasked,
    alphaGuestBefore.document_number,
    "Export preview must not include the full document number",
  );
  assert(ownerExportPreview.preview.reservations.length >= 1, "Export preview should include scoped subject reservations");
  assert(
    ownerExportPreview.preview.reservations.every((reservation) => reservation.guestId === "guest-qa-alpha-ana"),
    "Export preview reservations must stay scoped to the subject guest",
  );
  assert(
    ownerExportPreview.preview.audit.requestEvents.some((event) => event.eventType === "export_preview_generated"),
    "Export preview must append a request event",
  );
  assertNoSensitiveSubjectLeak(ownerExportPreview, "owner export preview");
  assertNoExportSecretLeak(ownerExportPreview, "owner export preview");
  assert(
    !JSON.stringify(ownerExportPreview).includes("bodyRendered"),
    "Export preview must not expose rendered communication body content",
  );

  await expectJson(
    await api(`/api/properties/prop-qa-alpha/lgpd/requests/${alphaDetail.request.id}/export-preview`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: viewer.cookie },
    }),
    403,
    "viewer cannot generate LGPD export preview",
  );

  await expectJson(
    await api(`/api/properties/prop-qa-beta/lgpd/requests/${betaDetail.request.id}/export-preview`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
    }),
    403,
    "property A owner cannot export property B LGPD request",
  );

  const platformExportPreview = await expectJson<LgpdExportPreviewPayload>(
    await api(`/api/platform/lgpd/requests/${betaDetail.request.id}/export-preview`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: superadmin.cookie },
    }),
    200,
    "superadmin generates platform LGPD export preview",
  );
  assert.equal(platformExportPreview.preview.request.id, betaDetail.request.id);
  assert.equal(platformExportPreview.preview.request.propertyId, "prop-qa-beta");
  assert(
    platformExportPreview.preview.audit.requestEvents.some((event) => event.eventType === "export_preview_generated"),
    "Platform export preview must append a request event",
  );
  assertNoSensitiveSubjectLeak(platformExportPreview, "platform export preview");
  assertNoExportSecretLeak(platformExportPreview, "platform export preview");
  assert(
    !JSON.stringify(platformExportPreview).includes("bodyRendered"),
    "Platform export preview must not expose rendered communication body content",
  );

  await expectJson(
    await api(`/api/properties/prop-qa-alpha/lgpd/requests/${alphaDetail.request.id}/anonymization-dry-run`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
    }),
    409,
    "access_export requests cannot generate anonymization dry-run",
  );

  const anonymizationDetail = await expectJson<LgpdRequestPayload>(
    await api("/api/properties/prop-qa-alpha/lgpd/requests", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: JSON.stringify({
        ...createBody,
        requestType: "anonymization",
        requesterEmail: "anon.requester@example.invalid",
        subjectEmail: "anon.subject@example.invalid",
        subjectDocument: "LGPD-SMOKE-DOC-D",
      }),
    }),
    201,
    "owner registers anonymization request without changing data",
  );
  sensitiveLeakValues.add("LGPD-SMOKE-DOC-D");
  sensitiveLeakValues.add("anon.subject@example.invalid");

  const ownerAnonymizationDryRun = await expectJson<LgpdAnonymizationDryRunPayload>(
    await api(`/api/properties/prop-qa-alpha/lgpd/requests/${anonymizationDetail.request.id}/anonymization-dry-run`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
    }),
    200,
    "owner generates anonymization dry-run",
  );
  assert.equal(ownerAnonymizationDryRun.dryRun.request.id, anonymizationDetail.request.id);
  assert.equal(ownerAnonymizationDryRun.dryRun.request.requestType, "anonymization");
  assert.equal(ownerAnonymizationDryRun.dryRun.request.propertyId, "prop-qa-alpha");
  assert.equal(ownerAnonymizationDryRun.dryRun.subject.directIdentifiers.guestId, "guest-qa-alpha-ana");
  assert(ownerAnonymizationDryRun.dryRun.proposedActions.length > 0, "Dry-run should include proposed actions");
  assert(ownerAnonymizationDryRun.dryRun.blockedActions.length > 0, "Dry-run should include blocked/retained areas");
  assert(
    ownerAnonymizationDryRun.dryRun.proposedActions.some(
      (action) => action.table === "guests" && action.field === "document_number" && action.action === "redact",
    ),
    "Dry-run should propose guest document redaction",
  );
  assert(
    ownerAnonymizationDryRun.dryRun.blockedActions.some((action) => action.area === "audit_logs"),
    "Dry-run should retain audit logs",
  );
  assert(
    ownerAnonymizationDryRun.dryRun.audit.requestEvents.some(
      (event) => event.eventType === "anonymization_dry_run_generated",
    ),
    "Anonymization dry-run must append a request event",
  );
  assertNoSensitiveSubjectLeak(ownerAnonymizationDryRun, "owner anonymization dry-run");
  assertNoExportSecretLeak(ownerAnonymizationDryRun, "owner anonymization dry-run");
  assert(
    !JSON.stringify(ownerAnonymizationDryRun).includes("bodyRendered"),
    "Dry-run must not expose rendered communication body content",
  );

  const alphaGuestAfterAnonymizationDryRun = await getAlphaGuestSnapshot();
  assert.deepEqual(
    alphaGuestAfterAnonymizationDryRun,
    alphaGuestBefore,
    "Anonymization dry-run must not modify guest data",
  );

  await expectJson(
    await api(`/api/properties/prop-qa-alpha/lgpd/requests/${anonymizationDetail.request.id}/anonymization-dry-run`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: viewer.cookie },
    }),
    403,
    "viewer cannot generate anonymization dry-run",
  );

  await expectJson(
    await api(`/api/properties/prop-qa-beta/lgpd/requests/${betaDetail.request.id}/anonymization-dry-run`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
    }),
    403,
    "property A owner cannot dry-run property B LGPD request",
  );

  const betaDeletionDetail = await expectJson<LgpdRequestPayload>(
    await api("/api/properties/prop-qa-beta/lgpd/requests", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: superadmin.cookie },
      body: JSON.stringify({
        ...createBody,
        requestType: "deletion",
        subjectGuestId: "guest-qa-beta-carla",
        requesterEmail: "delete.beta.requester@example.invalid",
        subjectEmail: "delete.beta.subject@example.invalid",
        subjectDocument: "LGPD-SMOKE-DOC-E",
      }),
    }),
    201,
    "superadmin registers beta deletion request",
  );
  sensitiveLeakValues.add("LGPD-SMOKE-DOC-E");
  sensitiveLeakValues.add("delete.beta.subject@example.invalid");

  const platformAnonymizationDryRun = await expectJson<LgpdAnonymizationDryRunPayload>(
    await api(`/api/platform/lgpd/requests/${betaDeletionDetail.request.id}/anonymization-dry-run`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: superadmin.cookie },
    }),
    200,
    "superadmin generates platform anonymization dry-run",
  );
  assert.equal(platformAnonymizationDryRun.dryRun.request.id, betaDeletionDetail.request.id);
  assert.equal(platformAnonymizationDryRun.dryRun.request.propertyId, "prop-qa-beta");
  assert.equal(platformAnonymizationDryRun.dryRun.request.requestType, "deletion");
  assert(
    platformAnonymizationDryRun.dryRun.audit.requestEvents.some(
      (event) => event.eventType === "anonymization_dry_run_generated",
    ),
    "Platform dry-run must append a request event",
  );
  assertNoSensitiveSubjectLeak(platformAnonymizationDryRun, "platform anonymization dry-run");
  assertNoExportSecretLeak(platformAnonymizationDryRun, "platform anonymization dry-run");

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
  sensitiveLeakValues.add("LGPD-SMOKE-DOC-C");
  sensitiveLeakValues.add("delete.subject@example.invalid");

  const ownerDeletionDryRun = await expectJson<LgpdAnonymizationDryRunPayload>(
    await api(`/api/properties/prop-qa-alpha/lgpd/requests/${deletionDetail.request.id}/anonymization-dry-run`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
    }),
    200,
    "owner generates deletion dry-run without deleting data",
  );
  assert.equal(ownerDeletionDryRun.dryRun.request.requestType, "deletion");
  assert(ownerDeletionDryRun.dryRun.proposedActions.length > 0, "Deletion dry-run should include proposed actions");
  assert(ownerDeletionDryRun.dryRun.blockedActions.length > 0, "Deletion dry-run should include blocked actions");
  assert(
    ownerDeletionDryRun.dryRun.audit.requestEvents.some(
      (event) => event.eventType === "anonymization_dry_run_generated",
    ),
    "Deletion dry-run must append a request event",
  );
  assertNoSensitiveSubjectLeak(ownerDeletionDryRun, "owner deletion dry-run");
  assertNoExportSecretLeak(ownerDeletionDryRun, "owner deletion dry-run");

  await expectJson(
    await api(`/api/properties/prop-qa-alpha/lgpd/requests/${deletionDetail.request.id}/export-preview`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
    }),
    409,
    "deletion requests cannot generate export preview",
  );
  await expectJson<LgpdRequestPayload>(
    await api(`/api/platform/lgpd/requests/${deletionDetail.request.id}/status`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: superadmin.cookie },
      body: JSON.stringify({ status: "rejected", rejectionReason: "Retencao legal em analise." }),
    }),
    200,
    "superadmin rejects LGPD request",
  );

  const alphaGuestAfter = await getAlphaGuestSnapshot();
  assert.deepEqual(alphaGuestAfter, alphaGuestBefore, "LGPD Fase 1 must not delete or anonymize guest data");

  const auditRows = await getLgpdAuditRows();
  for (const action of [
    "lgpd_request.created",
    "lgpd_request.status_changed",
    "lgpd_request.completed",
    "lgpd_request.rejected",
    "lgpd_request.export_preview_generated",
    "lgpd_request.anonymization_dry_run_generated",
    "lgpd.retention_report_generated",
    "lgpd_consent.granted",
    "lgpd_consent.revoked",
  ]) {
    assert(auditRows.some((row) => row.action === action), `Audit log should include ${action}`);
  }
  assertNoSensitiveSubjectLeak(auditRows, "audit logs");
  assertNoExportSecretLeak(auditRows, "audit logs");
  assert(!output.join("").includes(rawSubjectDocument), "Server output must not include raw document");
  assert(!output.join("").includes(rawSubjectEmail), "Server output must not include raw subject email");
  assert(!output.join("").includes(rawConsentDocument), "Server output must not include raw consent document");
  assert(!output.join("").includes(rawConsentEmail), "Server output must not include raw consent email");
} finally {
  await stopChild(appProcess);
  await removeTempDir(tempDir);
}
