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
process.env.ROOMIX_AUTH_SECRET = "roomix-rates-data-integrity-smoke-secret";
process.env.ROOMIX_LOGIN_RATE_LIMIT_MAX = "100";
process.env.ROOMIX_SENSITIVE_RATE_LIMIT_MAX = "80";
delete process.env.OPENAI_API_KEY;
delete process.env.ROOMIX_OPENAI_API_KEY;
delete process.env.ROOMIX_ALLOW_RATES_MOCK_FALLBACK;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-rates-data-integrity-"));
const databasePath = path.join(tempDir, "roomix.sqlite");
const password = "roomix-rates-data-integrity-password";
const seedHashSalt = "roomix-rates-data-integrity-salt";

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

const assertMeta = (payload: any, propertyId: string, label: string) => {
  assert.equal(payload.meta?.propertyId, propertyId, `${label}: meta.propertyId must match route property`);
  assert.equal(payload.meta?.source, "real", `${label}: meta.source must be real`);
  assert(payload.meta?.tenantId, `${label}: meta.tenantId is required`);
  assert(payload.meta?.generatedAt, `${label}: meta.generatedAt is required`);
};

const assertItemsScoped = (items: any[], propertyId: string, label: string) => {
  assert(Array.isArray(items), `${label}: expected array payload`);
  for (const item of items) {
    assert.equal(item.propertyId, propertyId, `${label}: item leaked outside ${propertyId}`);
  }
};

const buildMockRatesFetch = (
  mode:
    | "ok"
    | "empty-property"
    | "no-template-restriction"
    | "missing-meta"
    | "mismatch-meta"
    | "mismatch-item"
    | "restrictions-fail"
    | "forbidden-calendar",
) => {
  const meta = {
    propertyId: mode === "mismatch-meta" ? "prop-qa-beta" : "prop-qa-alpha",
    tenantId: "tenant-roomix-qa",
    generatedAt: "2026-05-15T00:00:00.000Z",
    source: "real",
  };
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    const payloadMeta = mode === "missing-meta" ? undefined : meta;
    const itemPropertyId = mode === "mismatch-item" ? "prop-qa-beta" : "prop-qa-alpha";
    if (url.includes("rate-templates")) {
      if (mode === "empty-property" || mode === "no-template-restriction") {
        return Response.json({ meta: payloadMeta, rateTemplates: [] });
      }
      return Response.json({
        meta: payloadMeta,
        rateTemplates: [
          {
            id: "rt-alpha",
            propertyId: itemPropertyId,
            name: "Alpha real",
            description: "",
            baseAmount: 225,
            currency: "BRL",
            status: "active",
            lastUsedAt: null,
            createdAt: "2026-05-15T00:00:00.000Z",
            updatedAt: "2026-05-15T00:00:00.000Z",
          },
        ],
      });
    }
    if (url.includes("seasons")) return Response.json({ meta: payloadMeta, seasons: [] });
    if (url.includes("rate-restrictions")) {
      if (mode === "restrictions-fail") return Response.json({ error: "RATE_RESTRICTIONS_UNAVAILABLE" }, { status: 500 });
      if (mode === "no-template-restriction") {
        return Response.json({
          meta: payloadMeta,
          rateRestrictions: [
            {
              id: "rr-no-template",
              propertyId: itemPropertyId,
              startDate: "2026-12-20",
              endDate: "2026-12-24",
              minNights: 3,
              closedToArrival: false,
              closedToDeparture: true,
              stopSell: false,
              packageName: "Smoke minimo operacional",
              scopeType: "property",
              roomTypeIds: [],
              roomIds: [],
            },
          ],
        });
      }
      return Response.json({ meta: payloadMeta, rateRestrictions: [] });
    }
    if (url.includes("rate-exceptions")) return Response.json({ meta: payloadMeta, rateExceptions: [] });
    if (url.includes("rate-calendar")) {
      if (mode === "forbidden-calendar") return Response.json({ error: "PROPERTY_FORBIDDEN" }, { status: 403 });
      if (mode === "no-template-restriction") {
        return Response.json({
          meta: payloadMeta,
          cells: [
            {
              date: "2026-12-20",
              propertyId: itemPropertyId,
              finalAmount: null,
              sourceType: "missing",
              sourceLabel: "Sem tarifa",
              minNights: 3,
              restrictions: {
                labels: ["Smoke minimo operacional"],
                closedToDeparture: true,
              },
              hasException: false,
              hasConflict: false,
              isMissingRate: true,
            },
          ],
        });
      }
      return Response.json({ meta: payloadMeta, cells: [] });
    }
    if (url.includes("rate-history")) {
      if (mode === "no-template-restriction") {
        return Response.json({
          meta: payloadMeta,
          history: [
            {
              id: "hist-null-safe",
              propertyId: itemPropertyId,
              actionType: "create_restriction",
              actorName: "Operador QA",
              actorRole: "SUPER_ADMIN_ROOMIX",
              createdAt: "2026-12-20T10:00:00.000Z",
              period: {
                startDate: "2026-12-20",
                endDate: "2026-12-24",
              },
              scope: {
                scopeType: "property",
                roomTypeIds: [],
                roomIds: [],
              },
              summary: "Restricao criada",
              metadata: null,
            },
          ],
        });
      }
      return Response.json({ meta: payloadMeta, history: [] });
    }
    return Response.json({ meta: payloadMeta });
  }) as typeof fetch;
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

  const ownerBetaRateTemplates = await api("/api/properties/prop-qa-beta/rate-templates", {
    headers: { cookie: ownerCookie },
  });
  assert.equal(
    (await expectJson<{ error: string }>(ownerBetaRateTemplates, 403, "owner beta rate templates denied")).error,
    "PROPERTY_FORBIDDEN",
  );

  const endpointChecks = [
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

  for (const [label, endpoint, key] of endpointChecks) {
    const response = await api(endpoint, { headers: superHeaders });
    assert.notEqual(response.status, 429, `${label}: normal rate flow must not hit 429`);
    const payload = await expectJson<any>(response, 200, label);
    assertMeta(payload, "prop-qa-alpha", label);
    assertItemsScoped(payload[key] || [], "prop-qa-alpha", label);
  }

  const createdRestrictionResponse = await api("/api/properties/prop-qa-alpha/rate-restrictions", {
    method: "POST",
    headers: { ...superHeaders, "content-type": "application/json" },
    body: JSON.stringify({
      startDate: "2026-12-20",
      endDate: "2026-12-24",
      minNights: 3,
      closedToArrival: false,
      closedToDeparture: true,
      stopSell: false,
      packageName: "Smoke mínimo operacional",
      holidayName: "Smoke",
      scopeType: "property",
      roomTypeIds: [],
      roomIds: [],
    }),
  });
  const createdRestriction = await expectJson<any>(createdRestrictionResponse, 201, "create minimum restriction");
  assertMeta(createdRestriction, "prop-qa-alpha", "create minimum restriction");
  assert.equal(createdRestriction.rateRestriction.minNights, 3, "created restriction must preserve min nights");

  const updatedRestrictionResponse = await api(
    `/api/properties/prop-qa-alpha/rate-restrictions/${encodeURIComponent(createdRestriction.rateRestriction.id)}`,
    {
      method: "PATCH",
      headers: { ...superHeaders, "content-type": "application/json" },
      body: JSON.stringify({
        startDate: "2026-12-20",
        endDate: "2026-12-24",
        minNights: 4,
        closedToDeparture: false,
        scopeType: "property",
        roomTypeIds: [],
        roomIds: [],
      }),
    },
  );
  const updatedRestriction = await expectJson<any>(updatedRestrictionResponse, 200, "update minimum restriction");
  assertMeta(updatedRestriction, "prop-qa-alpha", "update minimum restriction");
  assert.equal(updatedRestriction.rateRestriction.minNights, 4, "updated restriction must preserve min nights");

  const calendarAfterRestriction = await api(
    "/api/properties/prop-qa-alpha/rate-calendar?startDate=2026-12-20&endDate=2026-12-24&scopeType=room_type",
    { headers: superHeaders },
  );
  const calendarAfterRestrictionPayload = await expectJson<any>(calendarAfterRestriction, 200, "calendar after restriction");
  assertMeta(calendarAfterRestrictionPayload, "prop-qa-alpha", "calendar after restriction");
  assertItemsScoped(calendarAfterRestrictionPayload.cells || [], "prop-qa-alpha", "calendar after restriction");

  const { ratesApiService, RatesApiError } = await import("../src/services/ratesApiService.ts");
  const originalFetch = globalThis.fetch;
  try {
    const applyPayload = {
      propertyId: "prop-qa-alpha",
      actionType: "apply_rate",
      sourceType: "manual",
      startDate: "2026-12-26",
      endDate: "2026-12-27",
      scopeType: "property",
      roomTypeIds: [],
      roomIds: [],
      weekdays: [0, 1, 2, 3, 4, 5, 6],
      weekdayPrices: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, amount: 255, enabled: true })),
      defaultPrice: 255,
      preserveExceptions: true,
      replaceExisting: false,
      applyOnlyEmptyDates: false,
      includeMinNights: false,
      includeRestrictions: false,
    };
    const previewResponse = await api("/api/properties/prop-qa-alpha/rate-preview", {
      method: "POST",
      headers: { ...superHeaders, "content-type": "application/json" },
      body: JSON.stringify(applyPayload),
    });
    const previewPayload = await expectJson<any>(previewResponse, 201, "generate apply rate preview");
    assertMeta(previewPayload, "prop-qa-alpha", "generate apply rate preview");
    assert.equal(previewPayload.preview?.propertyId, "prop-qa-alpha", "preview must remain property-scoped");

    const applyResponse = await api("/api/properties/prop-qa-alpha/rate-applications", {
      method: "POST",
      headers: { ...superHeaders, "content-type": "application/json" },
      body: JSON.stringify({ ...applyPayload, previewId: previewPayload.preview.id }),
    });
    const applicationPayload = await expectJson<any>(applyResponse, 201, "apply manual rate");
    assertMeta(applicationPayload, "prop-qa-alpha", "apply manual rate");
    assert.equal(applicationPayload.application?.propertyId, "prop-qa-alpha", "application must remain property-scoped");

    const calendarAfterRate = await api(
      "/api/properties/prop-qa-alpha/rate-calendar?startDate=2026-12-26&endDate=2026-12-27&scopeType=room_type",
      { headers: superHeaders },
    );
    const calendarAfterRatePayload = await expectJson<any>(calendarAfterRate, 200, "calendar after apply rate");
    assertMeta(calendarAfterRatePayload, "prop-qa-alpha", "calendar after apply rate");
    assertItemsScoped(calendarAfterRatePayload.cells || [], "prop-qa-alpha", "calendar after apply rate");
    assert(
      (calendarAfterRatePayload.cells || []).some((cell: any) => cell.finalAmount === 255 && cell.isMissingRate === false),
      "calendar must expose the applied manual tariff",
    );

    globalThis.fetch = ((input: RequestInfo | URL, init: RequestInit = {}) => {
      const rawUrl = String(input);
      const headers = new Headers(init.headers);
      headers.set("cookie", superadminCookie);
      return originalFetch(rawUrl.startsWith("/api/") ? `${appBaseUrl}${rawUrl}` : rawUrl, { ...init, headers });
    }) as typeof fetch;
    const liveWorkspace = await ratesApiService.loadRatesWorkspace("prop-qa-alpha", {
      fallback: "none",
      calendarFilters: {
        startDate: "2026-12-26",
        endDate: "2026-12-27",
        scopeType: "room_type",
      },
    });
    assert.equal(liveWorkspace.source, "real", "workspace after manual rate must stay real");
    assert(
      liveWorkspace.calendarCells.some((cell) => cell.finalAmount === 255 && cell.isMissingRate === false),
      "workspace must expose the applied manual tariff",
    );
    globalThis.fetch = originalFetch;

    globalThis.fetch = buildMockRatesFetch("ok");
    const workspace = await ratesApiService.loadRatesWorkspace("prop-qa-alpha", { fallback: "none" });
    assert.equal(workspace.source, "real", "trusted workspace must use real source");
    assert.equal(workspace.meta?.propertyId, "prop-qa-alpha", "trusted workspace must carry response propertyId");

    globalThis.fetch = buildMockRatesFetch("empty-property");
    const emptyWorkspace = await ratesApiService.loadRatesWorkspace("prop-qa-alpha", { fallback: "none" });
    assert.equal(emptyWorkspace.source, "real", "new properties without rates must still use trusted real source");
    assert.equal(emptyWorkspace.status, "empty", "new properties without rates must render an operational empty state");
    assert.equal(emptyWorkspace.accessError, undefined, "new properties without rates must not be treated as unavailable");

    globalThis.fetch = buildMockRatesFetch("no-template-restriction");
    const noTemplateWorkspace = await ratesApiService.loadRatesWorkspace("prop-qa-alpha", { fallback: "none" });
    assert.equal(noTemplateWorkspace.source, "real", "workspace with restrictions but no templates must still load real data");
    assert.equal(noTemplateWorkspace.status, "loaded", "workspace with minimum restrictions must not be considered unavailable");
    assert.equal(noTemplateWorkspace.specialPeriods.length, 1, "minimum restrictions must remain visible without rate templates");
    assert.equal(
      noTemplateWorkspace.specialPeriods[0]?.tariff,
      "Tarifa nao configurada",
      "minimum restrictions without templates must use an explicit non-mock tariff label",
    );
    assert.equal(noTemplateWorkspace.calendarCells.length, 1, "workspace must keep the real calendar after restriction load");
    const mapCalendarCells = await ratesApiService.getRateCalendar(
      "prop-qa-alpha",
      { startDate: "2026-12-20", endDate: "2026-12-24", scopeType: "room_type" },
      { fallback: "none" },
    );
    assert.equal(
      noTemplateWorkspace.calendarCells[0]?.minNights,
      mapCalendarCells[0]?.minNights,
      "Rates workspace and reservation map calendar must agree on min nights",
    );

    for (const [mode, code] of [
      ["missing-meta", "RATES_RESPONSE_SCOPE_MISSING"],
      ["mismatch-meta", "RATES_RESPONSE_SCOPE_MISMATCH"],
      ["mismatch-item", "RATES_RESPONSE_ITEM_SCOPE_MISMATCH"],
    ] as const) {
      globalThis.fetch = buildMockRatesFetch(mode);
      await assert.rejects(
        () => ratesApiService.loadRatesWorkspace("prop-qa-alpha", { fallback: "none" }),
        (error) => error instanceof RatesApiError && error.code === code,
        `rates service must reject ${mode}`,
      );
    }
    globalThis.fetch = buildMockRatesFetch("restrictions-fail");
    const partialWorkspace = await ratesApiService.loadRatesWorkspace("prop-qa-alpha", { fallback: "none" });
    assert.equal(partialWorkspace.source, "real", "partial workspace must still use real calendar/template data");
    assert.equal(partialWorkspace.meta?.propertyId, "prop-qa-alpha", "partial workspace must remain property-scoped");
    assert(
      partialWorkspace.partialErrors?.some((item) => item.endpoint === "rate-restrictions" && item.status === 500),
      "restriction endpoint failure must be represented as a partial error",
    );

    globalThis.fetch = buildMockRatesFetch("forbidden-calendar");
    await assert.rejects(
      () => ratesApiService.loadRatesWorkspace("prop-qa-alpha", { fallback: "none" }),
      (error) => error instanceof RatesApiError && error.status === 403 && error.code === "PROPERTY_FORBIDDEN",
      "403 calendar failures must remain fatal instead of becoming partial data",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }

  const appSource = fs.readFileSync(path.join(root, "src", "App.tsx"), "utf8");
  assert(appSource.includes("canRenderRatesData"), "Rates UI must have an explicit trusted-render gate");
  assert(appSource.includes("!canRenderRatesData"), "Rates UI must block untrusted payloads");
  assert(appSource.includes("Confirmando tarifas da propriedade ativa"), "Rates UI must show safe loading state");
  assert(!appSource.includes("getMockCalendarCell"), "Rates UI must not render mock calendar cells");
  assert(!appSource.includes("Dados locais de teste"), "Rates UI must not label mock/local rates as usable data");
  assert(!appSource.includes("Usar dados locais de teste"), "Rates UI must not expose manual mock rates");
  assert(!appSource.includes("Dados locais de teste atualizados"), "Rates UI must not fake successful local rates updates");

  const serviceSource = fs.readFileSync(path.join(root, "src", "services", "ratesApiService.ts"), "utf8");
  assert(serviceSource.includes("Promise.allSettled"), "rates workspace load must tolerate non-critical partial failures");
  assert(serviceSource.includes("partialErrors"), "rates workspace must expose partial errors without replacing the calendar");
  assert(serviceSource.includes("RATES_RESPONSE_SCOPE_MISSING"), "rates service must reject responses without property metadata");
  assert(serviceSource.includes("RATES_RESPONSE_SCOPE_MISMATCH"), "rates service must reject mismatched response metadata");
  assert(serviceSource.includes("RATES_RESPONSE_ITEM_SCOPE_MISMATCH"), "rates service must reject cross-property items");
  assert(!serviceSource.includes("isLocalBrowserHost"), "rates mock fallback must not be enabled implicitly on localhost");
  assert(serviceSource.includes('options.fallback !== "mock"'), "rates mock fallback must require explicit mock mode");

  console.log("[roomix:rates-data-integrity:test] Roomix rates data integrity smoke checks passed.");
} finally {
  await stopChild(appProcess);
  await removeTempDir(tempDir);
}
