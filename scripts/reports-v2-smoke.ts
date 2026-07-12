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
process.env.ROOMIX_AUTH_SECRET = "reports-v2-smoke-secret-with-adequate-length";
process.env.ROOMIX_FIELD_ENCRYPTION_KEY = "reports-v2-smoke-field-encryption-key";
process.env.ROOMIX_LOGIN_RATE_LIMIT_MAX = "100";
process.env.ROOMIX_SENSITIVE_RATE_LIMIT_MAX = "1000";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-reports-v2-smoke-"));
const databasePath = path.join(tempDir, "roomix.sqlite");
const password = "reports-v2-smoke-password";
const seedHashSalt = "reports-v2-smoke-salt";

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

const waitForApp = async (baseUrl: string, child: ChildProcessWithoutNullStreams, output: string[]) => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode !== null) {
      throw new Error(`Roomix server exited early with ${child.exitCode}:\n${output.join("")}`);
    }
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return;
    } catch {
      // Keep polling until the test server is ready.
    }
    await delay(250);
  }
  throw new Error(`Timed out waiting for Roomix server:\n${output.join("")}`);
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

const removeTempDir = async (dir: string) => {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      return;
    } catch (error) {
      if (attempt === 4) throw error;
      await delay(250 * (attempt + 1));
    }
  }
};

const getSetCookie = (headers: Headers) => {
  const cookies = (headers as any).getSetCookie ? (headers as any).getSetCookie() : [];
  return cookies[0] || headers.get("set-cookie") || "";
};

const expectJson = async <T = any>(response: Response, expectedStatus: number, label: string): Promise<T> => {
  const text = await response.text();
  assert.equal(response.status, expectedStatus, `${label}: expected ${expectedStatus}, got ${response.status}. Body: ${text}`);
  assert(
    response.headers.get("content-type")?.includes("application/json"),
    `${label}: expected application/json, got ${response.headers.get("content-type") || "missing"}`
  );
  assert(!text.includes("<!doctype html"), `${label}: API must not return SPA HTML`);
  return text ? JSON.parse(text) : ({} as T);
};

let appProcess: ChildProcessWithoutNullStreams | null = null;
let output: string[] = [];

try {
  // 1. Initialize and Seed SQLite DB
  const { openRoomixDatabase } = await import("../server/db/database.ts");
  const { runMigrations } = await import("../server/db/migrate.ts");
  const { seedQaFoundation } = await import("./db-seed.ts");
  const db = openRoomixDatabase();
  try {
    runMigrations(db);
    seedQaFoundation(db);
    db.prepare("UPDATE organizations SET plan_code = 'enterprise' WHERE id = 'org-roomix-qa'").run();

    // Explicitly add beta properties access for beta admin so we can test tenant isolation
    db.prepare(
      `INSERT INTO users (id, tenant_id, email, name, password_hash, security_role, status, session_version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'active', 1, datetime('now'), datetime('now'))
       ON CONFLICT(tenant_id, email) DO NOTHING`
    ).run(
      "user-roomix-beta-admin",
      "tenant-roomix-qa",
      "admin.beta@roomix.test",
      "Admin Propriedade Beta",
      process.env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH || "",
      "PROPERTY_ADMIN"
    );
    db.prepare(
      `INSERT INTO user_property_access (id, tenant_id, organization_id, property_id, user_id, role, permissions_json, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
       ON CONFLICT(user_id, property_id) DO UPDATE SET status = 'active'`
    ).run(
      "access-beta-admin-reports-v2-smoke",
      "tenant-roomix-qa",
      "org-roomix-qa",
      "prop-qa-beta",
      "user-roomix-beta-admin",
      "PROPERTY_ADMIN",
      JSON.stringify(["reports:view", "reports:view_financial", "reports:export"]),
      "active"
    );
  } finally {
    db.close();
  }

  // 2. Start Roomix Express Server
  const appPort = await getFreePort();
  const appBaseUrl = `http://127.0.0.1:${appPort}`;
  const tsxCli = path.join(root, "node_modules", "tsx", "dist", "cli.mjs");
  appProcess = spawn(process.execPath, [tsxCli, "server.ts"], {
    cwd: root,
    env: {
      ...process.env,
      NODE_ENV: "test",
      ROOMIX_DATABASE_PROVIDER: "sqlite",
      DATABASE_URL: `file:${databasePath}`,
      PORT: String(appPort),
      API_PORT: String(appPort),
      ROOMIX_AUTH_SECRET: process.env.ROOMIX_AUTH_SECRET || "",
      ROOMIX_AUTH_DEFAULT_PASSWORD_HASH: process.env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH || "",
      ROOMIX_FIELD_ENCRYPTION_KEY: process.env.ROOMIX_FIELD_ENCRYPTION_KEY || "",
      ROOMIX_LOGIN_RATE_LIMIT_MAX: "100",
      ROOMIX_SENSITIVE_RATE_LIMIT_MAX: "1000",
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
    const setCookie = getSetCookie(response.headers);
    const data = await expectJson<{ user: { securityRole: string } }>(response, 200, `login ${email}`);
    assert(setCookie, `login ${email} must set a session cookie`);
    return { cookie: setCookie.split(";")[0], user: data.user };
  };

  // Login users with distinct roles/permissions
  const admin = await login("admin.alpha@roomix.test"); // PROPERTY_ADMIN (reports:view, reports:view_financial, reports:export)
  const viewer = await login("viewer.alpha@roomix.test"); // VIEWER (reports:view only, NO reports:view_financial, NO reports:export)
  const housekeeper = await login("housekeeping@roomix.test"); // HOUSEKEEPING (NO report permissions)
  const betaAdmin = await login("admin.beta@roomix.test"); // PROPERTY_ADMIN on prop-qa-beta
  const starterOwner = await login("owner.starter@roomix.test"); // TENANT_OWNER on Starter property

  const todayStr = new Date().toISOString().slice(0, 10);
  const futureDate = new Date();
  futureDate.setUTCDate(futureDate.getUTCDate() + 14);
  const futureStr = futureDate.toISOString().slice(0, 10);

  // --- Reports V2 Smoke Assertions ---

  // 1. Authorization & Permission Gates
  console.log("Testing Reports V2 Permission Gates...");

  // Unauthenticated caller is blocked
  const unauthRes = await api(`/api/properties/prop-qa-alpha/reports/v2/overview?from=${todayStr}&to=${futureStr}`);
  assert.equal(unauthRes.status, 401, "Unauthenticated request must be blocked (401)");

  const starterOverview = await api(`/api/properties/prop-qa-starter/reports/v2/overview?from=${todayStr}&to=${futureStr}`, {
    headers: { cookie: starterOwner.cookie },
  });
  assert.equal(starterOverview.status, 200, "Starter must retain access to the overview report");

  for (const endpoint of ["occupancy", "reservations"]) {
    const lockedResponse = await api(`/api/properties/prop-qa-starter/reports/v2/${endpoint}?from=${todayStr}&to=${futureStr}`, {
      headers: { cookie: starterOwner.cookie },
    });
    assert.equal(lockedResponse.status, 403, `Starter must not access the ${endpoint} report`);
    const lockedBody = await lockedResponse.json() as { error?: string };
    assert.equal(lockedBody.error, "REPORT_NOT_INCLUDED_IN_PLAN");
  }

  const lockedExport = await api(`/api/properties/prop-qa-starter/reports/v2/export?from=${todayStr}&to=${futureStr}&format=csv`, {
    headers: { cookie: starterOwner.cookie },
  });
  assert.equal(lockedExport.status, 403, "Starter must not export the locked reservations report");

  // Report endpoints require the dedicated report permission. Reservation
  // access alone must not unlock analytical or export surfaces.
  const hkRes = await api(`/api/properties/prop-qa-alpha/reports/v2/overview?from=${todayStr}&to=${futureStr}`, {
    headers: { cookie: housekeeper.cookie },
  });
  assert.equal(hkRes.status, 403, "Housekeeper without reports:view must be denied (403)");

  const hkLegacyRes = await api(`/api/properties/prop-qa-alpha/reports/summary?from=${todayStr}&to=${futureStr}`, {
    headers: { cookie: housekeeper.cookie },
  });
  assert.equal(hkLegacyRes.status, 403, "Legacy reports must enforce reports:view too");

  const hkEntitlements = await api(`/api/properties/prop-qa-alpha/reports-entitlements`, {
    headers: { cookie: housekeeper.cookie },
  });
  assert.equal(hkEntitlements.status, 403, "Report entitlement metadata must not bypass reports:view");

  // Viewer has view permission, must pass
  const viewerRes = await api(`/api/properties/prop-qa-alpha/reports/v2/overview?from=${todayStr}&to=${futureStr}`, {
    headers: { cookie: viewer.cookie },
  });
  assert.equal(viewerRes.status, 200, "Viewer must be allowed to read reports (200)");

  // Admin has full permissions, must pass
  const adminRes = await api(`/api/properties/prop-qa-alpha/reports/v2/overview?from=${todayStr}&to=${futureStr}`, {
    headers: { cookie: admin.cookie },
  });
  assert.equal(adminRes.status, 200, "Admin must be allowed to read reports (200)");

  // 2. Tenant Isolation Check
  console.log("Testing Reports V2 Tenant Isolation...");
  const crossRes = await api(`/api/properties/prop-qa-beta/reports/v2/overview?from=${todayStr}&to=${futureStr}`, {
    headers: { cookie: admin.cookie }, // admin from prop-qa-alpha trying to access prop-qa-beta
  });
  assert.equal(crossRes.status, 403, "Cross-property access must be forbidden (403)");

  // 3. Financial Permission Redaction Check
  console.log("Testing Financial Redaction...");
  // Overview redaction check
  const viewerOverview = await expectJson<{ report: { totals: Record<string, any> } }>(
    await api(`/api/properties/prop-qa-alpha/reports/v2/overview?from=${todayStr}&to=${futureStr}`, {
      headers: { cookie: viewer.cookie },
    }),
    200,
    "Viewer overview"
  );
  assert.equal(viewerOverview.report.totals.expectedRevenue, 0, "Revenue must be redacted to 0 for viewer");
  assert.equal(viewerOverview.report.totals.adr, 0, "ADR must be redacted to 0 for viewer");
  assert.equal(viewerOverview.report.totals.revpar, 0, "RevPAR must be redacted to 0 for viewer");

  const adminOverview = await expectJson<{ report: { totals: Record<string, any> } }>(
    await api(`/api/properties/prop-qa-alpha/reports/v2/overview?from=${todayStr}&to=${futureStr}`, {
      headers: { cookie: admin.cookie },
    }),
    200,
    "Admin overview"
  );
  assert.ok(adminOverview.report.totals.expectedRevenue > 0, "Revenue must be populated for admin");
  assert.ok(adminOverview.report.totals.adr > 0, "ADR must be populated for admin");
  assert.ok(adminOverview.report.totals.revpar > 0, "RevPAR must be populated for admin");

  // Reservations Redaction Check
  const viewerReservations = await expectJson<{ report: { rows: any[] } }>(
    await api(`/api/properties/prop-qa-alpha/reports/v2/reservations?from=${todayStr}&to=${futureStr}`, {
      headers: { cookie: viewer.cookie },
    }),
    200,
    "Viewer reservations"
  );
  assert.ok(viewerReservations.report.rows.length > 0);
  assert.equal(viewerReservations.report.rows[0].totalAmount, 0, "Individual totalAmount must be redacted to 0 for viewer");
  assert.equal(viewerReservations.report.rows[0].paidAmount, 0, "Individual paidAmount must be redacted to 0 for viewer");

  const adminReservations = await expectJson<{ report: { rows: any[] } }>(
    await api(`/api/properties/prop-qa-alpha/reports/v2/reservations?from=${todayStr}&to=${futureStr}`, {
      headers: { cookie: admin.cookie },
    }),
    200,
    "Admin reservations"
  );
  assert.ok(adminReservations.report.rows[0].totalAmount > 0, "Individual totalAmount must be populated for admin");

  // 4. Verification of Core Math / Calculations
  console.log("Testing Reports V2 Core Aggregations & Calculations...");
  assert.equal(adminOverview.report.totals.totalReservations, 2, "Alpha property must have 2 reservations");
  assert.equal(adminOverview.report.totals.expectedRevenue, 2130, "Alpha revenue aggregation must equal 2130");

  // Occupancy rate calculation verification:
  const occupancyData = await expectJson<{ report: { totals: any; categoryOccupancy: any[] } }>(
    await api(`/api/properties/prop-qa-alpha/reports/v2/occupancy?from=${todayStr}&to=${futureStr}`, {
      headers: { cookie: admin.cookie },
    }),
    200,
    "Admin occupancy"
  );
  assert.ok(occupancyData.report.totals.roomNightsAvailable > 0);
  assert.ok(occupancyData.report.totals.roomNightsSold > 0);
  const actualRate = Math.round(adminOverview.report.totals.occupancyRate * 100) / 100;
  const expectedRate = Math.round((occupancyData.report.totals.roomNightsSold / occupancyData.report.totals.roomNightsAvailable) * 10000) / 100;
  assert.equal(actualRate, expectedRate, "Occupancy rate calculation must match formula");
  const categoryNights = occupancyData.report.categoryOccupancy.reduce(
    (sum, row) => sum + Number(row.roomNightsSold || 0),
    0,
  );
  assert.equal(
    categoryNights,
    occupancyData.report.totals.roomNightsSold,
    "Category occupancy must use the same filtered room-night dataset as the report totals",
  );

  const filteredOccupancy = await expectJson<{ report: { totals: any; categoryOccupancy: any[] } }>(
    await api(`/api/properties/prop-qa-alpha/reports/v2/occupancy?from=${todayStr}&to=${futureStr}&roomTypeId=rt-qa-alpha-standard`, {
      headers: { cookie: admin.cookie },
    }),
    200,
    "Filtered occupancy",
  );
  assert.deepEqual(
    filteredOccupancy.report.categoryOccupancy.map((row) => row.roomTypeId),
    ["rt-qa-alpha-standard"],
    "Category breakdown must respect the roomTypeId filter",
  );
  assert.equal(
    filteredOccupancy.report.totals.roomNightsAvailable,
    30,
    "Room-type occupancy must use only the two matching active rooms across the 15-day range",
  );

  const filteredRoomOccupancy = await expectJson<{ report: { totals: any } }>(
    await api(`/api/properties/prop-qa-alpha/reports/v2/occupancy?from=${todayStr}&to=${futureStr}&roomId=room-qa-alpha-101`, {
      headers: { cookie: admin.cookie },
    }),
    200,
    "Filtered room occupancy",
  );
  assert.equal(
    filteredRoomOccupancy.report.totals.roomNightsAvailable,
    15,
    "Room occupancy must use only the selected active unit across the 15-day range",
  );

  // RevPAR validation: RevPAR = expectedRevenue / roomNightsAvailable
  const actualRevpar = Math.round(adminOverview.report.totals.revpar * 100) / 100;
  const expectedRevpar = Math.round((adminOverview.report.totals.expectedRevenue / occupancyData.report.totals.roomNightsAvailable) * 100) / 100;
  assert.equal(actualRevpar, expectedRevpar, "RevPAR calculation must match formula");

  // 5. Date Basis & Timezone/Span validation
  console.log("Testing Date Basis and Span filter parameterizations...");
  for (const dateBasis of ["stay", "created", "checkin", "checkout"]) {
    const basisRes = await api(`/api/properties/prop-qa-alpha/reports/v2/overview?from=${todayStr}&to=${futureStr}&dateBasis=${dateBasis}`, {
      headers: { cookie: admin.cookie },
    });
    assert.equal(basisRes.status, 200, `Should successfully process dateBasis=${dateBasis}`);
  }

  const createdOverview = await expectJson<{ report: { totals: any; timeSeries: any[] } }>(
    await api(`/api/properties/prop-qa-alpha/reports/v2/overview?from=${todayStr}&to=${todayStr}&dateBasis=created&grouping=daily`, {
      headers: { cookie: admin.cookie },
    }),
    200,
    "Created-date overview",
  );
  assert.equal(createdOverview.report.totals.totalReservations, 2);
  assert.equal(createdOverview.report.timeSeries.length, 1);
  assert.equal(
    createdOverview.report.timeSeries[0].value,
    createdOverview.report.totals.expectedRevenue,
    "Chart series must use the same created-date dataset as the visible totals",
  );

  // 6. CSV & Excel Export Authorization Checks
  console.log("Testing Export permissions and formats...");
  const viewerCsv = await api(`/api/properties/prop-qa-alpha/reports/v2/export?from=${todayStr}&to=${futureStr}&format=csv`, {
    headers: { cookie: viewer.cookie },
  });
  assert.equal(viewerCsv.status, 403, "Viewer without reports:export must be denied (403)");

  const crossPropertyCsv = await api(`/api/properties/prop-qa-beta/reports/v2/export?from=${todayStr}&to=${futureStr}&format=csv`, {
    headers: { cookie: admin.cookie },
  });
  assert.equal(crossPropertyCsv.status, 403, "Export must preserve property isolation");

  const adminCsv = await api(`/api/properties/prop-qa-alpha/reports/v2/export?from=${todayStr}&to=${futureStr}&format=csv`, {
    headers: { cookie: admin.cookie },
  });
  assert.equal(adminCsv.status, 200, "Admin (has reports:export) must be allowed to export csv");
  const csvText = await adminCsv.text();
  assert(csvText.includes("Código"), "CSV output must contain header fields");

  const adminXlsx = await api(`/api/properties/prop-qa-alpha/reports/v2/export?from=${todayStr}&to=${futureStr}&format=xlsx`, {
    headers: { cookie: admin.cookie },
  });
  assert.equal(adminXlsx.status, 200, "Admin must be allowed to export xlsx");
  const xlsxBuffer = await adminXlsx.arrayBuffer();
  assert(xlsxBuffer.byteLength > 0, "XLSX payload must not be empty");

  console.log("\n[reports-v2-smoke] All validation criteria and smoke assertions passed successfully!");
} finally {
  console.log("SERVER LOGS:\n", output.join(""));
  await stopChild(appProcess);
  await removeTempDir(tempDir);
}
