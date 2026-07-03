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
process.env.ROOMIX_AUTH_SECRET = "customer-onboarding-smoke-secret";
process.env.ROOMIX_LOGIN_RATE_LIMIT_MAX = "100";
process.env.ROOMIX_SENSITIVE_RATE_LIMIT_MAX = "1000";
process.env.CHANNEL_MANAGER_MODE = "mock";
process.env.ROOMIX_CEP_PROVIDER_MOCK = "true";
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
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-customer-onboarding-"));
const databasePath = path.join(tempDir, "roomix.sqlite");
const password = "customer-onboarding-password";
const seedHashSalt = "customer-onboarding-salt";

process.env.DATABASE_URL = `file:${databasePath}`;
process.env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH = `scrypt:${seedHashSalt}:${crypto
  .scryptSync(password, seedHashSalt, 64)
  .toString("hex")}`;
process.env.APP_URL = "http://localhost:3000";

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
        console.warn(`[customer:onboarding:test] Temporary cleanup skipped: ${error instanceof Error ? error.message : "unknown"}`);
        return;
      }
      await delay(250 * (attempt + 1));
    }
  }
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
  assert(!/\bat\s+.+:\d+:\d+/.test(text), `${label}: response leaked stack trace`);
  assert(!/password_hash|passwordHash|"password"|Bearer\s+[A-Za-z0-9._-]+|roomix_session=|set-cookie|session_hash|clientSecret|secretKey|apiKey/i.test(text), `${label}: response leaked sensitive markers`);
  return text ? JSON.parse(text) : ({} as T);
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
      API_PORT: String(appPort),
      DATABASE_URL: `file:${databasePath}`,
      ROOMIX_DATABASE_PROVIDER: "sqlite",
      NODE_ENV: "test",
      CHANNEL_MANAGER_MODE: "mock",
      ROOMIX_CEP_PROVIDER_MOCK: "true",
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
  const idempotencyKey = `onboarding-${crypto.randomUUID()}`;
  const suffix = crypto.randomUUID().slice(0, 8);
  const adminEmail = `admin.${suffix}@example.com`;
  const documentNumber = `12.345.678/${suffix.slice(0, 4)}-90`;
  const payload = {
    organization: {
      legalName: "Pousada Fluxo Completo Ltda",
      tradeName: "Pousada Fluxo Completo",
      documentType: "CNPJ",
      documentNumber,
      email: "comercial@example.com",
      phone: "+55 11 3000-0000",
      whatsapp: "+55 11 99999-0000",
      country: "BR",
      city: "São Paulo",
      propertyType: "pousada",
      internalNotes: "Smoke de criacao comercial completa.",
    },
    admin: {
      name: "Admin Cliente Smoke",
      email: adminEmail,
      phone: "+55 11 99999-0000",
      whatsapp: "+55 11 99999-0000",
    },
    property: {
      name: "Pousada Fluxo Completo",
      code: `PFC${suffix}`.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 20),
      timezone: "America/Sao_Paulo",
      currency: "BRL",
      locale: "pt-BR",
      billableUnits: 35,
      city: "São Paulo",
      country: "BR",
    },
    commercial: {
      plan: "Grow",
      billingCycle: "monthly",
      startDate: "2026-07-01",
      unitPriceMonthly: 9,
      implementationFee: 1200,
      oneTimeItems: [{ label: "Treinamento inicial", amount: 300 }],
      recurringAddOns: [{ code: "roomix_direct", label: "Roomix Direct", amount: 79 }],
      contractedChannels: [
        { code: "booking" },
        { code: "decolar" },
      ],
      discounts: [
        {
          kind: "fixed",
          scope: "recurring_subtotal",
          amount: 50,
          reason: "Condição comercial de lançamento",
          approvedBy: "Diretoria Comercial",
          startsAt: "2026-07-01",
          internalNote: "Smoke test",
        },
      ],
    },
    activation: {
      deliveryMethod: "copy_link",
      expiresInHours: 72,
      revokePrevious: true,
    },
  };

  const { normalizeCustomerOnboardingInput } = await import(
    "../server/customerOnboarding/customerOnboardingContract.ts"
  );
  const percentageSnapshot = normalizeCustomerOnboardingInput({
    ...payload,
    commercial: {
      ...payload.commercial,
      discounts: [
        {
          kind: "percent",
          scope: "plan",
          percent: 10,
          reason: "Desconto percentual aprovado",
          approvedBy: "Diretoria Comercial",
          startsAt: "2026-07-01",
        },
        {
          kind: "fixed",
          scope: "recurring_subtotal",
          amount: 999,
          reason: "Condição encerrada antes do contrato",
          approvedBy: "Diretoria Comercial",
          startsAt: "2026-01-01",
          endsAt: "2026-06-30",
        },
      ],
    },
  });
  assert.equal(percentageSnapshot.billing.recurringDiscountTotal, 29.9);
  assert.equal(percentageSnapshot.billing.recurringTotal, 901.1);

  const createHeaders = {
    cookie: superadminCookie,
    "content-type": "application/json",
    "idempotency-key": idempotencyKey,
  };

  const created = await expectJson<{ ok: true; onboarding: any; channelManagerProvisioning: any }>(
    await api("/api/platform/customer-onboarding", {
      method: "POST",
      headers: createHeaders,
      body: JSON.stringify(payload),
    }),
    201,
    "customer onboarding creates account",
  );

  assert.equal(created.ok, true);
  assert(created.onboarding.tenant.id, "tenant id must be returned");
  assert(created.onboarding.property.id, "property id must be returned");
  assert(created.onboarding.adminUser.id, "admin user id must be returned");
  assert.equal(created.onboarding.billing.recurringSubtotal, 931);
  assert.equal(created.onboarding.billing.channelAddOnsTotal, 238);
  assert.deepEqual(
    created.onboarding.billing.contractedChannels.map((channel: any) => channel.code),
    ["booking", "decolar"],
  );
  assert.equal(created.channelManagerProvisioning.status, "synced");
  assert.deepEqual(created.channelManagerProvisioning.enabledChannels, ["BOOKING"]);
  assert.equal(created.onboarding.billing.recurringDiscountTotal, 50);
  assert.equal(created.onboarding.billing.recurringTotal, 881);
  assert.equal(created.onboarding.billing.firstInvoiceTotal, 2381);
  assert.equal(created.onboarding.billing.unitPriceMonthly, 9);
  assert.equal(created.onboarding.billing.status, "pending_external_provider");
  assert.equal(created.onboarding.invite.status, "pending");
  assert.equal(created.onboarding.invite.emailStatus, "not_configured");
  assert(created.onboarding.invite.activationLink.includes("activation-token="), "activation link must contain one-time token param");
  assert(!created.onboarding.invite.activationTokenHash, "token hash must not be returned");

  const retried = await expectJson<{ ok: true; onboarding: any; channelManagerProvisioning: any }>(
    await api("/api/platform/customer-onboarding", {
      method: "POST",
      headers: createHeaders,
      body: JSON.stringify(payload),
    }),
    200,
    "customer onboarding retry is idempotent",
  );
  assert.equal(retried.onboarding.tenant.id, created.onboarding.tenant.id, "same idempotency key must return same tenant");
  assert.equal(retried.onboarding.property.id, created.onboarding.property.id, "same idempotency key must return same property");
  assert.equal(retried.onboarding.invite.activationLink, created.onboarding.invite.activationLink, "same idempotency key must preserve activation link");
  assert.equal(retried.channelManagerProvisioning.status, "skipped", "idempotent replay must not reprovision Channel Manager");

  await expectJson(
    await api("/api/platform/customer-onboarding", {
      method: "POST",
      headers: createHeaders,
      body: JSON.stringify({
        ...payload,
        property: { ...payload.property, billableUnits: 36 },
      }),
    }),
    409,
    "same idempotency key with different payload is rejected",
  );

  await expectJson(
    await api("/api/platform/customer-onboarding", {
      method: "POST",
      headers: {
        cookie: superadminCookie,
        "content-type": "application/json",
        "idempotency-key": `onboarding-${crypto.randomUUID()}`,
      },
      body: JSON.stringify({
        ...payload,
        admin: { ...payload.admin, email: `other.${suffix}@example.com` },
      }),
    }),
    409,
    "duplicate document rejected",
  );

  await expectJson(
    await api(`/api/properties/${encodeURIComponent(created.onboarding.property.id)}/rooms`, {
      headers: { cookie: ownerCookie },
    }),
    404,
    "existing owner must not access newly created tenant",
  );

  const initialActivationUrl = new URL(created.onboarding.invite.activationLink);
  const initialActivationToken = initialActivationUrl.searchParams.get("activation-token") || "";
  assert(initialActivationToken.length >= 32, "activation token must be strong");

  const dbAfterCreate = openRoomixDatabase();
  try {
    const inviteRow = dbAfterCreate
      .prepare("SELECT token_hash, status, email_status FROM customer_activation_invites WHERE id = ?")
      .get(created.onboarding.invite.id) as { token_hash: string; status: string; email_status: string } | undefined;
    assert(inviteRow, "invite row must exist");
    assert.notEqual(inviteRow!.token_hash, initialActivationToken, "database must store only token hash");
    assert.equal(inviteRow!.status, "pending");
    assert.equal(inviteRow!.email_status, "not_configured");
    const channelContractItems = dbAfterCreate
      .prepare(
        `SELECT description, amount, metadata_json
           FROM customer_contract_items
          WHERE contract_id = ? AND kind = 'recurring_addon'
          ORDER BY description`,
      )
      .all(created.onboarding.contract.id) as Array<{ description: string; amount: number; metadata_json: string }>;
    const contractedChannelItems = channelContractItems
      .map((item) => ({ ...item, metadata: JSON.parse(item.metadata_json) as Record<string, unknown> }))
      .filter((item) => item.metadata.category === "channel");
    assert.deepEqual(
      contractedChannelItems.map((item) => [item.description, item.amount, item.metadata.externalIntegration]),
      [
        ["Canal Booking.com", 119, true],
        ["Canal Decolar", 119, false],
      ],
      "contract must persist contracted channels and integration availability",
    );
    const channelSubscriptionItems = dbAfterCreate
      .prepare(
        `SELECT metadata_json
           FROM subscription_items
          WHERE subscription_id = ?
            AND item_type = 'recurring_addon'`,
      )
      .all(created.onboarding.billing.subscriptionId) as Array<{ metadata_json: string }>;
    assert.equal(
      channelSubscriptionItems.filter((item) => JSON.parse(item.metadata_json).category === "channel").length,
      2,
      "subscription must persist contracted channel add-ons",
    );
    const channelInvoiceLines = dbAfterCreate
      .prepare(
        `SELECT metadata_json
           FROM invoice_lines
          WHERE invoice_id = ?
            AND kind = 'addon'`,
      )
      .all(created.onboarding.billing.invoiceId) as Array<{ metadata_json: string }>;
    assert.equal(
      channelInvoiceLines.filter((item) => JSON.parse(item.metadata_json).category === "channel").length,
      2,
      "first invoice must include contracted channel lines",
    );
  } finally {
    dbAfterCreate.close();
  }

  const resent = await expectJson<{ ok: true; invite: any }>(
    await api(`/api/platform/customer-onboarding/invites/${encodeURIComponent(created.onboarding.invite.id)}/resend`, {
      method: "POST",
      headers: { cookie: superadminCookie, "content-type": "application/json" },
      body: JSON.stringify({ expiresInHours: 48 }),
    }),
    201,
    "customer activation invite can be resent",
  );
  assert.notEqual(resent.invite.id, created.onboarding.invite.id);
  assert.notEqual(resent.invite.activationLink, created.onboarding.invite.activationLink);
  assert(resent.invite.whatsapp.url?.startsWith("https://wa.me/"), "WhatsApp delivery must be prepared");

  await expectJson(
    await api("/api/auth/customer-activation/confirm", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: initialActivationToken, password: "ClienteSeguro12345" }),
    }),
    400,
    "resent invite revokes previous activation token",
  );

  const revoked = await expectJson<{ ok: true; invite: any }>(
    await api(`/api/platform/customer-onboarding/invites/${encodeURIComponent(resent.invite.id)}/revoke`, {
      method: "POST",
      headers: { cookie: superadminCookie, "content-type": "application/json" },
      body: "{}",
    }),
    200,
    "customer activation invite can be revoked",
  );
  assert.equal(revoked.invite.status, "revoked");

  const revokedToken = new URL(resent.invite.activationLink).searchParams.get("activation-token") || "";
  await expectJson(
    await api("/api/auth/customer-activation/confirm", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: revokedToken, password: "ClienteSeguro12345" }),
    }),
    400,
    "revoked activation token cannot be used",
  );

  const finalInvite = await expectJson<{ ok: true; invite: any }>(
    await api(`/api/platform/customer-onboarding/invites/${encodeURIComponent(resent.invite.id)}/resend`, {
      method: "POST",
      headers: { cookie: superadminCookie, "content-type": "application/json" },
      body: JSON.stringify({ expiresInHours: 72 }),
    }),
    201,
    "revoked invite can be replaced",
  );
  const activationToken = new URL(finalInvite.invite.activationLink).searchParams.get("activation-token") || "";

  const activated = await expectJson<{ ok: true; user: any }>(
    await api("/api/auth/customer-activation/confirm", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: activationToken, password: "ClienteSeguro12345" }),
    }),
    200,
    "customer activation confirm",
  );
  assert.equal(activated.user.email, adminEmail);
  assert.equal(activated.user.securityRole, "PROPERTY_ADMIN");
  const customerCookie = getSetCookie((activated as any).headers || new Headers());
  assert.equal(customerCookie, "", "activation response body must not expose cookies");

  await expectJson(
    await api("/api/auth/customer-activation/confirm", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: activationToken, password: "ClienteSeguro12345" }),
    }),
    400,
    "activation token is single use",
  );

  const activatedLoginResponse = await api("/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: adminEmail, password: "ClienteSeguro12345" }),
  });
  await expectJson(activatedLoginResponse, 200, "activated customer can login");
  const activatedCookie = getSetCookie(activatedLoginResponse.headers).split(";")[0];
  const rooms = await expectJson<{ rooms: any[] }>(
    await api(`/api/properties/${encodeURIComponent(created.onboarding.property.id)}/rooms`, {
      headers: { cookie: activatedCookie },
    }),
    200,
    "activated admin can access own property",
  );
  assert.equal(rooms.rooms.length, 35, "billableUnits must provision initial private inventory");

  const replayAfterActivation = await expectJson<{ ok: true; onboarding: any }>(
    await api("/api/platform/customer-onboarding", {
      method: "POST",
      headers: createHeaders,
      body: JSON.stringify(payload),
    }),
    200,
    "idempotent replay reflects latest invite state",
  );
  assert.equal(replayAfterActivation.onboarding.invite.id, finalInvite.invite.id);
  assert.equal(replayAfterActivation.onboarding.invite.status, "used");
  assert.equal(replayAfterActivation.onboarding.invite.activationLink, finalInvite.invite.activationLink);

  await expectJson(
    await api(`/api/platform/customer-onboarding/invites/${encodeURIComponent(finalInvite.invite.id)}/resend`, {
      method: "POST",
      headers: { cookie: superadminCookie, "content-type": "application/json" },
      body: JSON.stringify({ expiresInHours: 72 }),
    }),
    409,
    "activated customer invite cannot be reissued",
  );

  const dbFinal = openRoomixDatabase();
  try {
    const counts = dbFinal
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM tenants WHERE id = ?) AS tenants,
           (SELECT COUNT(*) FROM users WHERE email = ?) AS users,
           (SELECT COUNT(*) FROM customer_contracts WHERE tenant_id = ?) AS contracts,
           (SELECT COUNT(*) FROM subscriptions WHERE tenant_id = ?) AS subscriptions,
           (SELECT COUNT(*) FROM billing_accounts WHERE tenant_id = ?) AS billing_accounts`,
      )
      .get(
        created.onboarding.tenant.id,
        adminEmail,
        created.onboarding.tenant.id,
        created.onboarding.tenant.id,
        created.onboarding.tenant.id,
      ) as Record<string, number>;
    assert.deepEqual({ ...counts }, {
      tenants: 1,
      users: 1,
      contracts: 1,
      subscriptions: 1,
      billing_accounts: 1,
    });
  } finally {
    dbFinal.close();
  }

  console.log("customer-onboarding-smoke: ok");
} finally {
  await stopChild(appProcess);
  await removeTempDir(tempDir);
}
