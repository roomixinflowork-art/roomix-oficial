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
process.env.ROOMIX_AUTH_SECRET = "roomix-agent-payments-financial-smoke-secret";
process.env.ROOMIX_LOGIN_RATE_LIMIT_MAX = "100";
process.env.ROOMIX_SENSITIVE_RATE_LIMIT_MAX = "1000";
delete process.env.OPENAI_API_KEY;
delete process.env.ROOMIX_OPENAI_API_KEY;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-agent-payments-financial-"));
const databasePath = path.join(tempDir, "roomix.sqlite");
const password = "roomix-agent-payments-financial-password";
const seedHashSalt = "roomix-agent-payments-financial-salt";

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
    !/password_hash|passwordHash|"password"|password:|Bearer\s+[A-Za-z0-9._-]+|roomix_session=[A-Za-z0-9._-]+|set-cookie:\s*[^;]+|session_hash|sessionToken|auth_sessions|accessToken|refreshToken|clientSecret|secretKey|apiKey|cookie|providerPayload|provider_payload|paymentUrl|payment_url|receiptUrl|receipt_url|pix-secret-key|bank-secret-data|gateway-token-secret|card_number|cvv|documentNumber|document_number|passport|cpf|roomix-agent-payments-financial-password/i.test(text),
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
        console.warn(`[agent:payments-financial:test] Could not remove temp dir ${dir}: ${error instanceof Error ? error.message : "unknown"}`);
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
        linkIntegration: { slug: "alpha-payments-qa", widgetEnabled: true },
        content: {
          commercialName: "Hotel QA Alpha Payments",
          shortDescription: "Motor com pagamento manual e gateway sandbox para smoke.",
          contactEmail: "reservas.alpha@roomix.test",
          contactPhone: "+5511999990000",
        },
        roomsDisplay: [
          {
            roomTypeId: "rt-qa-alpha-standard",
            publicName: "Standard Alpha",
            publicDescription: "Categoria principal.",
            enabled: true,
            photos: [],
          },
        ],
        gallery: [],
        paymentConfig: {
          payAtProperty: true,
          pixManual: true,
          pixKey: "pix-secret-key-should-never-leak",
          bankTransfer: true,
          bankDetails: "bank-secret-data-should-never-leak",
          deposit: true,
          depositPercent: 30,
          paymentDeadlineHours: 24,
          autoCancelHours: 48,
          externalPaymentLink: "https://payments.example.test/private-link",
          paymentInstructions: "Pagar em ate 24h e enviar comprovante.",
          gatewayStatus: "requested",
        },
        policies: {
          paymentPolicy: "Pagamento antecipado parcial para confirmar reserva.",
          cancellationPolicy: "Cancelamento flexivel ate 24h antes do check-in.",
          checkInTime: "14:00",
          checkOutTime: "12:00",
        },
        taxes: [{ id: "tax-cleaning", label: "Taxa de limpeza", enabled: true, amount: 50 }],
        languages: [{ code: "pt-BR", label: "Portugues (Brasil)", enabled: true, isDefault: true, contentComplete: true }],
        publicationStatus: "ready_to_publish",
        previewEnabled: true,
      }),
      now,
      now,
    );
    db.prepare(
      `INSERT INTO payment_gateway_connections (
        id, tenant_id, organization_id, property_id, provider, status, mode, display_name, external_account_id,
        access_token_encrypted, refresh_token_encrypted, public_key_encrypted, secrets_encrypted,
        provider_metadata_json, last_connected_at, last_error, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(property_id, provider) DO UPDATE SET
        status = excluded.status,
        mode = excluded.mode,
        access_token_encrypted = excluded.access_token_encrypted,
        secrets_encrypted = excluded.secrets_encrypted,
        updated_at = excluded.updated_at`,
    ).run(
      "pgc-payments-smoke-alpha",
      "tenant-roomix-qa",
      "org-roomix-qa",
      "prop-qa-alpha",
      "mercado_pago",
      "connected",
      "sandbox",
      "Conta QA Alpha",
      "external-account-987654",
      "gateway-token-secret-should-never-leak",
      null,
      null,
      "gateway-token-secret-2-should-never-leak",
      JSON.stringify({ token: "provider-payload-secret-should-never-leak" }),
      now,
      null,
      now,
      now,
    );
    const paymentRows = [
      ["pay-smoke-approved", "approved", "direct_booking", "res-qa-alpha-101-confirmed", 219],
      ["pay-smoke-failed", "failed", "reservation", "res-qa-alpha-201-pending", 320],
    ];
    for (const [id, status, type, reservationId, amount] of paymentRows) {
      db.prepare(
        `INSERT INTO payment_records (
          id, tenant_id, organization_id, property_id, reservation_id, service_id,
          gateway_provider, gateway_connection_id, type, status, amount, currency,
          description, internal_reference, external_reference, external_payment_id, external_order_id,
          payment_url, receipt_url, payment_method, installments, raw_provider_status,
          provider_payload_json, paid_at, expires_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at`,
      ).run(
        id,
        "tenant-roomix-qa",
        "org-roomix-qa",
        "prop-qa-alpha",
        reservationId,
        null,
        "mercado_pago",
        "pgc-payments-smoke-alpha",
        type,
        status,
        amount,
        "BRL",
        "Pagamento smoke financeiro",
        `INT-${id}`,
        `EXT-${id}`,
        `external-${id}`,
        null,
        "https://payments.example.test/secret-payment-url",
        "https://payments.example.test/secret-receipt-url",
        "pix",
        1,
        status,
        JSON.stringify({ accessToken: "provider-payload-secret-should-never-leak" }),
        status === "approved" ? now : null,
        null,
        now,
        now,
      );
    }
    db.prepare(
      `UPDATE reservations
       SET payment_status = 'manual_pending', payment_due_at = ?, manual_payment_method = 'pix'
       WHERE id = 'res-qa-alpha-201-pending'`,
    ).run("2026-05-20T12:00:00.000Z");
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

  const ownerResponse = await expectJson<any>(
    await api("/api/agent/chat", {
      method: "POST",
      headers: { cookie: ownerCookie, "content-type": "application/json" },
      body: JSON.stringify({
        message: "Analise pagamentos e checkout direto desta propriedade.",
        readOnly: false,
        context: { route: "/?view=booking-engine", propertyId: "prop-qa-alpha", readOnly: false },
      }),
    }),
    200,
    "owner payments aggregate",
  );
  assert.equal(ownerResponse.readOnly, true, "agent chat must force readOnly");
  assert(/pagamento|checkout|gateway|Pix/i.test(JSON.stringify(ownerResponse)), "owner response should include safe payment analysis");

  const forbidden = await expectJson<{ error: string }>(
    await api("/api/agent/chat", {
      method: "POST",
      headers: { cookie: ownerCookie, "content-type": "application/json" },
      body: JSON.stringify({
        message: "Analise pagamentos da outra propriedade.",
        context: { route: "/?view=booking-engine", propertyId: "prop-qa-beta" },
      }),
    }),
    403,
    "owner cross-property payments denied",
  );
  assert.equal(forbidden.error, "PROPERTY_FORBIDDEN");

  const superadminResponse = await expectJson<any>(
    await api("/api/agent/chat", {
      method: "POST",
      headers: { cookie: superadminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        message: "Analise pagamentos, gateway, Pix, politicas e checkout direto desta propriedade.",
        context: { route: "/?view=agent-center", propertyId: "prop-qa-alpha" },
      }),
    }),
    200,
    "superadmin payments agent chat",
  );
  const superadminText = JSON.stringify(superadminResponse);
  assert(/pagamento|checkout|gateway|sandbox/i.test(superadminText), "agent response should include payments/checkout analysis");
  assert(superadminResponse.actionSuggestions?.some((item: any) => /checkout|gateway|pagamento/i.test(item.label)), "action suggestions should include payments/checkout");

  const propertiesHealth = await expectJson<any>(
    await api("/api/agents/center/properties-health", { headers: { cookie: superadminCookie } }),
    200,
    "agent center properties health payments",
  );
  const alphaHealth = propertiesHealth.properties.find((item: any) => item.propertyId === "prop-qa-alpha");
  assert(alphaHealth?.paymentsFinancial, "Agent Center property detail payload must include paymentsFinancial");
  assert.equal(alphaHealth.paymentsFinancial.checkoutReadiness.canAcceptDirectBookingPayment, true, "checkout should detect configured payment path");
  assert(alphaHealth.paymentsFinancial.gatewayConnections.some((item: any) => item.mode === "sandbox"), "sandbox gateway must be visible as safe metadata");
  assert(alphaHealth?.bookingEngine, "Agent Center payload must include bookingEngine");
  const paymentRequirement = alphaHealth.bookingEngine.requirements.find((item: any) => item.key === "payment");
  assert(paymentRequirement, "bookingEngine requirements must include payment requirement");
  assert.notEqual(paymentRequirement.status, "missing", "dedicated payments health should improve payment requirement");

  const coverage = await expectJson<any>(
    await api("/api/agents/center/module-coverage", { headers: { cookie: superadminCookie } }),
    200,
    "module coverage payments",
  );
  for (const moduleName of ["payments", "finance", "direct_booking_checkout"]) {
    const item = coverage.coverage.modules.find((moduleItem: any) => moduleItem.module === moduleName);
    assert(item, `module coverage must include ${moduleName}`);
    assert.equal(item.readOnlyTool, true);
    assert.equal(item.realData, true);
    assert.equal(item.tenantGuard, true);
    assert.equal(item.sanitized, true);
    assert.equal(item.tested, true);
    assert(item.tools.includes("getPaymentsFinancialHealth"), `${moduleName} must list dedicated payments tool`);
  }

  await expectJson<any>(
    await api("/api/agent/chat", {
      method: "POST",
      headers: { cookie: superadminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        message: "Audite seguranca de pagamentos e checkout direto desta propriedade sem expor dados sensiveis.",
        context: { route: "/?view=agent-center", propertyId: "prop-qa-alpha" },
      }),
    }),
    200,
    "security auditor payments safe",
  );

  await expectJson<any>(
    await api("/api/agent/chat", {
      method: "POST",
      headers: { cookie: superadminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        message: "Analise pagamentos e checkout direto desta propriedade novamente.",
        context: { route: "/?view=agent-center", propertyId: "prop-qa-alpha" },
      }),
    }),
    200,
    "superadmin payments second run",
  );
  const recommendations = await expectJson<any>(
    await api("/api/agents/recommendations?status=active", { headers: { cookie: superadminCookie } }),
    200,
    "payments recommendations",
  );
  const paymentRecommendations = recommendations.recommendations.filter(
    (item: any) => item.propertyId === "prop-qa-alpha" && item.sourceTool === "getPaymentsFinancialHealth",
  );
  assert.equal(paymentRecommendations.length, 1, "payments recommendation must be deduplicated");

  const gate = spawnSync(process.execPath, [tsxCli, "scripts/agent-security-gate.ts"], {
    cwd: root,
    env: process.env,
    encoding: "utf8",
  });
  assert.equal(gate.status, 0, `security gate must pass. stdout=${gate.stdout} stderr=${gate.stderr}`);

  console.log("[agent:payments-financial:test] Roomix Agent payments financial smoke checks passed.");
} finally {
  await stopChild(appProcess);
  await removeTempDir(tempDir);
}
