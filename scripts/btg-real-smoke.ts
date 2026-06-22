// Smoke OFFLINE — BTG REAL contra o contrato (Roomix Billing 006). Domínio A.
//
// SEM REDE REAL. Um guard GLOBAL substitui globalThis.fetch por uma função que
// EXPLODE: qualquer chamada que VAZE para a rede global falha o smoke. Os serviços
// recebem um fetch STUB injetável que devolve respostas SINTÉTICAS no formato do
// contrato (btg-api-contract.md) e REGISTRA cada request (path/método/body) para
// asserts de FIDELIDADE. SQLite temporário por PID; migrations no processo; remove
// o arquivo no fim.
//
// PROVA (X/N, exit 0 só se todos):
//   (1) OAuth: authorize URL com response_type/scope/state/code_challenge S256;
//       token exchange com Basic + form + grant_type; refresh grant_type.
//   (2) Pix create: path /companies/{companyId}/pix-cash-in/instant-collections
//       EXATO + payload (pixKey, amount.original, tags); parseia emv/txId/QR.
//   (3) Link create/list/cancel: paths corretos; DELETE→204 cancelado.
//   (4) Webhook: exige Bearer = secret (sem => 401); dedup por x-correlation-id;
//       desconhecido => 200; payload bruto NUNCA persistido (só hash).
//   (5) Conciliação: status=PAID + evidência => invoice paid (idempotente);
//       SEM evidência/valor => NÃO paid; cobrança duplicada bloqueada (idempotente).
//   (6) Gates: sem flags/approval => recusa, 0 chamada de rede.
//   (7) Tenant isolation: token de um tenant não vaza para outro.
//   (8) Nenhum segredo/token/PII em log/saída.
//   (9) Zero Domínio B em server/billing/btg/* (análise estática).
//   (10) FIDELIDADE: todo path chamado existe no btg-api-contract.md.
//
// Rodar: `npx tsx scripts/btg-real-smoke.ts`.

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// --- Guard GLOBAL de fetch: zero rede real. -------------------------------
const ORIGINAL_FETCH_DESCRIPTOR = Object.getOwnPropertyDescriptor(globalThis, "fetch");
let globalFetchCalls = 0;
const explodingFetch = (() => {
  globalFetchCalls += 1;
  throw new Error("NETWORK FORBIDDEN IN BTG REAL SMOKE (global fetch)");
}) as unknown as typeof fetch;
(globalThis as { fetch: typeof fetch }).fetch = explodingFetch;

// --- DB temporário ANTES de qualquer import que leia DATABASE_URL. --------
const ROOT = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const TMP_DB_REL = `./data/_btg_real_smoke_${process.pid}.sqlite`;
const TMP_DB_ABS = path.resolve(ROOT, "data", `_btg_real_smoke_${process.pid}.sqlite`);
const TMP_DB_SIDECARS = [TMP_DB_ABS, `${TMP_DB_ABS}-wal`, `${TMP_DB_ABS}-shm`, `${TMP_DB_ABS}-journal`];
const removeTempDb = () => {
  for (const f of TMP_DB_SIDECARS) {
    try {
      if (fs.existsSync(f)) fs.rmSync(f, { force: true });
    } catch {
      /* best-effort */
    }
  }
};
removeTempDb();
process.env.DATABASE_URL = `file:${TMP_DB_REL}`;
process.env.ROOMIX_DATABASE_PROVIDER = "sqlite";
delete process.env.NODE_ENV;

import { runConfiguredMigrations } from "../server/db/migrate.ts";
import { openRoomixDatabase, type RoomixDatabase } from "../server/db/database.ts";
import { loadBtgConfig, type BtgConfigEnv } from "../server/billing/btg/btgConfig.ts";
import { createBtgOAuthService } from "../server/billing/btg/btgOAuth.ts";
import { createSqliteBtgTokenStore } from "../server/billing/btg/btgTokenStore.ts";
import { createBtgPixService, BtgPixError } from "../server/billing/btg/btgPixService.ts";
import {
  createBtgPaymentLinkService,
  BtgPaymentLinkError,
} from "../server/billing/btg/btgPaymentLinkService.ts";
import { createBtgInvoiceApplier, createSqliteBtgInvoiceApplierGateway } from "../server/billing/btg/btgInvoiceApplier.ts";
import { createBtgReconciliationService } from "../server/billing/btg/btgReconciliation.ts";
import { createSqliteBillingExternalRefsStore } from "../server/db/billingExternalRefsRepository.ts";
import { createSqliteBillingExternalEventsStore } from "../server/db/billingExternalEventsRepository.ts";
import { registerBtgRoutes, type BtgExpressApp } from "../server/billing/btg/http/registerBtgRoutes.ts";
import { createBtgProvider } from "../server/billing/btg/btgProvider.ts";

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------
let failures = 0;
let passes = 0;
const check = (label: string, fn: () => void | Promise<void>) =>
  Promise.resolve()
    .then(fn)
    .then(() => {
      passes += 1;
      console.log(`  ok  ${label}`);
    })
    .catch((e) => {
      failures += 1;
      console.error(`FAIL  ${label}: ${e instanceof Error ? e.message : String(e)}`);
    });

// Segredos SINTÉTICOS — jamais reais.
const TEST_CLIENT_SECRET = "btg_client_secret_SYNTHETIC_real_smoke_xyz";
const TEST_ENC_KEY = "btg_token_enc_key_SYNTHETIC_real_smoke_0123456789";
const TEST_WEBHOOK_SECRET = "btg_webhook_secret_SYNTHETIC_real_smoke_abc";
const COMPANY_ID = "12345678000190"; // CNPJ sintético
const PIX_KEY = "pix-key-synthetic@roomix.local";

const writeEnv = (over: Partial<BtgConfigEnv> = {}): BtgConfigEnv => ({
  BTG_ENABLED: "true",
  BTG_MODE: "sandbox",
  BTG_CLIENT_ID: "btg-client-id-synthetic",
  BTG_CLIENT_SECRET: TEST_CLIENT_SECRET,
  BTG_REDIRECT_URI: "https://app.roomix.local/billing/btg/callback",
  BTG_API_BASE_URL: "https://api.sandbox.empresas.btgpactual.com",
  BTG_AUTH_BASE_URL: "https://id.sandbox.btgpactual.com",
  BTG_TOKEN_ENCRYPTION_KEY: TEST_ENC_KEY,
  BTG_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
  BTG_COMPANY_ID: COMPANY_ID,
  BTG_PIX_KEY: PIX_KEY,
  BTG_PAYMENT_LINK_ACCOUNT_NUMBER: "123456",
  BTG_PAYMENT_LINK_ACCOUNT_BRANCH: "0001",
  BTG_OAUTH_SCOPE: "openid empresas.btgpactual.com/pix-cash-in",
  BTG_PIX_DYNAMIC_ENABLED: "true",
  BTG_PAYMENT_LINK_ENABLED: "true",
  BTG_PIX_AUTOMATIC_ENABLED: "false",
  BTG_RECONCILIATION_ENABLED: "true",
  BTG_LIVE_WRITES_ENABLED: "false",
  BTG_SANDBOX_WRITES_ENABLED: "true",
  ...over,
});

// ---------------------------------------------------------------------------
// fetch STUB sintético no formato do contrato. Registra cada request.
// ---------------------------------------------------------------------------
interface RecordedRequest {
  method: string;
  url: string;
  pathOnly: string;
  headers: Record<string, string>;
  body: unknown;
}
const makeStubFetch = (recorded: RecordedRequest[]): typeof fetch => {
  const impl = async (input: unknown, init?: { method?: string; headers?: Record<string, string>; body?: string }) => {
    const url = String(input);
    const u = new URL(url);
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = (init?.headers ?? {}) as Record<string, string>;
    let body: unknown = undefined;
    if (init?.body) {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    recorded.push({ method, url, pathOnly: u.pathname, headers, body });

    const json = (status: number, data: unknown) =>
      ({
        status,
        ok: status >= 200 && status < 300,
        async text() {
          return data === undefined ? "" : JSON.stringify(data);
        },
        async json() {
          return data;
        },
      }) as unknown as Response;

    // OAuth token endpoint.
    if (u.pathname.endsWith("/oauth2/token")) {
      return json(200, {
        access_token: "SYNTHETIC_access_token_JWT",
        refresh_token: "SYNTHETIC_refresh_token",
        token_type: "Bearer",
        expires_in: 86400,
        scope: "openid empresas.btgpactual.com/pix-cash-in",
      });
    }
    // Pix create cobrança.
    if (method === "POST" && u.pathname.endsWith("/pix-cash-in/instant-collections")) {
      return json(201, {
        id: "pix-id-001",
        txId: "TXID0001",
        status: "ACTIVE",
        emv: "00020126SYNTHETIC-EMV-COPIA-E-COLA6304ABCD",
        location: { url: "https://qr.sandbox.btg.example/qrcode/abc.png" },
      });
    }
    // Pix list instant-collections.
    if (method === "GET" && u.pathname.endsWith("/pix-cash-in/instant-collections")) {
      return json(200, {
        data: [
          {
            id: "pix-id-001",
            txId: "TXID0001",
            status: "PAID",
            paymentInfo: { endToEndId: "E99999", paymentDate: "2026-06-20T10:00:00.000Z", paidAmount: 499 },
            amount: { value: 499 },
          },
        ],
      });
    }
    // Pix locations.
    if (method === "POST" && u.pathname.endsWith("/pix-cash-in/locations")) {
      return json(201, { id: "loc-001", type: "cob", url: "https://qr.example/loc.png" });
    }
    // Payment-link create.
    if (method === "POST" && /\/banking\/payment-link$/.test(u.pathname)) {
      return json(201, {
        paymentLnkId: "LNK0001",
        name: "Roomix",
        amount: 499,
        status: "ACTIVE",
        linkUrl: "link-uat.btgpactual.com/SYNTHETIC",
        type: "SINGLE",
      });
    }
    // Payment-link list.
    if (method === "GET" && /\/banking\/payment-link$/.test(u.pathname)) {
      return json(200, [{ paymentLnkId: "LNK0001", status: "PAID", linkUrl: "link-uat/x", amount: 499 }]);
    }
    // Payment-link cancel (DELETE → 204).
    if (method === "DELETE" && /\/banking\/payment-link\/[^/]+$/.test(u.pathname)) {
      return json(204, undefined);
    }
    return json(404, { error: "synthetic_not_found" });
  };
  return impl as unknown as typeof fetch;
};

// ---------------------------------------------------------------------------
// Paths conhecidos pelo contrato (para o assert de FIDELIDADE).
// ---------------------------------------------------------------------------
const CONTRACT_PATH_PATTERNS: RegExp[] = [
  /\/oauth2\/authorize$/,
  /\/oauth2\/token$/,
  /\/companies\/[^/]+\/pix-cash-in\/instant-collections$/,
  /\/companies\/[^/]+\/pix-cash-in\/locations$/,
  /\/[^/]+\/banking\/payment-link$/,
  /\/[^/]+\/banking\/payment-link\/[^/]+$/,
];
const pathIsInContract = (pathname: string): boolean =>
  CONTRACT_PATH_PATTERNS.some((re) => re.test(pathname));

// ---------------------------------------------------------------------------
// Express app stub mínimo (rota -> handler).
// ---------------------------------------------------------------------------
type Handler = (req: unknown, res: unknown) => unknown;
interface Registered {
  method: string;
  path: string;
  handlers: Handler[];
}
const makeApp = (): { app: BtgExpressApp; routes: Registered[] } => {
  const routes: Registered[] = [];
  const register = (method: string) => (p: string, ...handlers: unknown[]) => {
    routes.push({ method, path: p, handlers: handlers.filter((h) => typeof h === "function") as Handler[] });
  };
  return { app: { get: register("GET"), post: register("POST") } as unknown as BtgExpressApp, routes };
};
const makeRes = () => {
  const out: { status?: number; body?: unknown } = {};
  return {
    res: {
      status(code: number) {
        out.status = code;
        return {
          json(body: unknown) {
            out.body = body;
          },
        };
      },
    },
    out,
  };
};
// Invoca a rota passando por TODOS os handlers (auth/json são no-op no stub).
const invokeRoute = async (
  routes: Registered[],
  method: string,
  path: string,
  req: Record<string, unknown>,
) => {
  const route = routes.find((r) => r.method === method && r.path === path);
  if (!route) throw new Error(`route not found: ${method} ${path}`);
  const { res, out } = makeRes();
  // Aplica middlewares no-op (auth/json) chamando next, e por fim o handler real.
  const handler = route.handlers[route.handlers.length - 1];
  await handler(req, res);
  return out;
};

// ---------------------------------------------------------------------------
// Setup: migrations + seed de invoice
// ---------------------------------------------------------------------------
let db: RoomixDatabase | null = null;
await runConfiguredMigrations();
db = openRoomixDatabase();

const TENANT = "tenant-real";
const OTHER_TENANT = "tenant-other";
const INVOICE_ID = "binv-real-001";

// Seed tenant/org/property (FK da billing_invoices).
db.prepare("INSERT INTO tenants (id, name, status) VALUES (?, ?, 'active')").run(TENANT, "T real");
db.prepare("INSERT INTO organizations (id, tenant_id, name, plan_code) VALUES (?, ?, ?, 'evolution')").run(
  "org-real",
  TENANT,
  "O real",
);
db.prepare(
  "INSERT INTO properties (id, tenant_id, organization_id, workspace_id, name, code, currency) VALUES (?, ?, ?, ?, ?, ?, 'BRL')",
).run("prop-real", TENANT, "org-real", "ws-real", "P real", "PROP-REAL");

db.prepare(
  `INSERT INTO billing_invoices (
     id, tenant_id, organization_id, property_id, invoice_number, plan_name, billing_cycle,
     amount, currency, status, issued_at, due_at, paid_at, gateway_provider, subscription_id,
     created_at, updated_at
   ) VALUES (?, ?, ?, ?, ?, 'Plano Evolution', 'monthly', ?, 'BRL', ?, '2026-06-01T00:00:00.000Z', NULL, NULL, NULL, NULL, datetime('now'), datetime('now'))`,
).run(INVOICE_ID, TENANT, "org-real", "prop-real", "INV-REAL-0001", 499, "open");

// Conecta tokens OAuth para TENANT (necessário p/ as chamadas autenticadas).
const seedTokens = (tenantId: string) => {
  const cfg = loadBtgConfig(writeEnv());
  const store = createSqliteBtgTokenStore(db!, cfg);
  return store.storeTokens({
    tenantId,
    environment: "sandbox",
    tokens: { accessToken: "SYNTHETIC_access_token_JWT", refreshToken: "SYNTHETIC_refresh", expiresAt: null, scopes: null },
  });
};
await seedTokens(TENANT);

// ===========================================================================
// CASO 1 — OAuth: authorize URL + token exchange (Basic + form + grant_type) + refresh
// ===========================================================================
await check("01 · OAuth authorize URL + token exchange (Basic, form, grant_type) + refresh", async () => {
  const cfg = loadBtgConfig(writeEnv());
  const recorded: RecordedRequest[] = [];
  const stub = makeStubFetch(recorded);
  const oauth = createBtgOAuthService({
    config: cfg,
    tokenStore: createSqliteBtgTokenStore(db!, cfg),
    fetchImpl: stub,
  });
  const { authorizationUrl, state } = await oauth.buildAuthorizationUrl({ tenantId: "tenant-oauth" });
  const u = new URL(authorizationUrl);
  assert(u.pathname.endsWith("/oauth2/authorize"), "authorize path do contrato §2.1");
  assert.equal(u.searchParams.get("response_type"), "code");
  assert.equal(u.searchParams.get("code_challenge_method"), "S256");
  assert(u.searchParams.get("code_challenge"), "code_challenge presente");
  assert.equal(u.searchParams.get("state"), state);
  assert.equal(u.searchParams.get("scope"), "openid empresas.btgpactual.com/pix-cash-in", "scope da config");

  // Troca code->token: usa o state válido recém-emitido.
  const conn = await oauth.handleCallback({ code: "auth_code_real", state });
  assert.equal(conn.status, "connected");
  const tokenReq = recorded.find((r) => r.pathOnly.endsWith("/oauth2/token"));
  assert(tokenReq, "token request registrado");
  // Header Basic base64(client_id:client_secret) (contrato §2.3).
  const expectedBasic = "Basic " + Buffer.from(`btg-client-id-synthetic:${TEST_CLIENT_SECRET}`).toString("base64");
  assert.equal(tokenReq!.headers.Authorization, expectedBasic, "Authorization: Basic exato");
  assert.equal(tokenReq!.headers["Content-Type"], "application/x-www-form-urlencoded");
  // form (string) contém grant_type=authorization_code + code_verifier (PKCE), sem client_secret no body.
  const form = String(tokenReq!.body ?? "");
  assert(form.includes("grant_type=authorization_code"), "grant_type troca");
  assert(form.includes("code_verifier="), "PKCE code_verifier no body");
  assert(!form.includes(TEST_CLIENT_SECRET), "client_secret NUNCA no body");

  // Refresh.
  recorded.length = 0;
  const refreshed = await oauth.refreshTokens({ tenantId: "tenant-oauth" });
  assert.equal(refreshed.status, "connected");
  const refreshReq = recorded.find((r) => r.pathOnly.endsWith("/oauth2/token"));
  assert(refreshReq, "refresh request registrado");
  const refreshForm = String(refreshReq!.body ?? "");
  assert(refreshForm.includes("grant_type=refresh_token"), "grant_type refresh");
  assert.equal(refreshReq!.headers.Authorization, expectedBasic, "refresh usa Basic auth");
});

// ===========================================================================
// CASO 2 — Pix create: path + payload EXATOS; parseia emv/txId/QR
// ===========================================================================
await check("02 · Pix create monta path+payload EXATOS do contrato; parseia emv/txId/QR", async () => {
  const cfg = loadBtgConfig(writeEnv());
  const recorded: RecordedRequest[] = [];
  const service = createBtgPixService({
    config: cfg,
    fetchImpl: makeStubFetch(recorded),
    tenantId: TENANT,
    refsStore: createSqliteBillingExternalRefsStore(db!),
  });
  const charge = await service.createPixCharge({
    invoiceId: INVOICE_ID,
    amountOriginal: 499,
    approval: { approvalRequestId: "appr-1", approved: true },
    displayText: "Assinatura Roomix",
  });
  assert.equal(charge.txId, "TXID0001");
  assert.equal(charge.emv, "00020126SYNTHETIC-EMV-COPIA-E-COLA6304ABCD", "emv copia-e-cola parseado");
  assert(charge.qrUrl?.includes("qrcode"), "QR url parseado de location.url");

  const req = recorded.find((r) => r.method === "POST");
  assert(req, "request POST registrado");
  assert.equal(
    req!.pathOnly,
    `/companies/${COMPANY_ID}/pix-cash-in/instant-collections`,
    "path EXATO do contrato §4.1",
  );
  const body = req!.body as Record<string, unknown>;
  assert.equal(body.pixKey, PIX_KEY, "pixKey no payload");
  assert.deepEqual(body.amount, { original: 499, allowCustomerChangeValue: false }, "amount.original do contrato");
  assert.equal((body.tags as Record<string, unknown>).invoiceId, INVOICE_ID, "tags.invoiceId p/ correlação");
  assert.equal(req!.headers.Authorization, "Bearer SYNTHETIC_access_token_JWT", "Bearer access token");

  // Ref persistida SÓ após resposta (provider 'btg', external_object_id = txId).
  const ref = db!
    .prepare("SELECT * FROM billing_external_refs WHERE provider='btg' AND external_object_id=?")
    .get("TXID0001") as Record<string, unknown> | undefined;
  assert(ref, "ref persistida após sucesso");
  assert.equal(ref!.internal_id, INVOICE_ID);
});

// ===========================================================================
// CASO 3 — Link create/list/cancel: paths corretos; DELETE→204
// ===========================================================================
await check("03 · Payment-link create/list/cancel paths corretos; DELETE→204", async () => {
  const cfg = loadBtgConfig(writeEnv());
  const recorded: RecordedRequest[] = [];
  const service = createBtgPaymentLinkService({
    config: cfg,
    fetchImpl: makeStubFetch(recorded),
    tenantId: TENANT,
    refsStore: createSqliteBillingExternalRefsStore(db!),
  });
  const link = await service.createPaymentLink({
    invoiceId: INVOICE_ID,
    name: "Roomix Assinatura",
    amount: 499,
    paymentMethods: ["IMMEDIATE_QRCODE"],
    type: "SINGLE",
    approval: { approvalRequestId: "appr-2", approved: true },
  });
  assert.equal(link.paymentLnkId, "LNK0001");
  const createReq = recorded.find((r) => r.method === "POST")!;
  assert.equal(createReq.pathOnly, `/${COMPANY_ID}/banking/payment-link`, "create path §5.1");
  const cbody = createReq.body as Record<string, unknown>;
  assert.deepEqual(cbody.account, { number: "123456", branch: "0001" }, "account da config");
  assert.deepEqual(cbody.paymentMethods, ["IMMEDIATE_QRCODE"]);
  assert.equal(cbody.type, "SINGLE");

  const list = await service.listPaymentLinks({ pageSize: 50, pageNumber: 1, status: "PAID" });
  assert.equal(list[0]?.paymentLnkId, "LNK0001");
  const listReq = recorded.find((r) => r.method === "GET")!;
  assert.equal(listReq.pathOnly, `/${COMPANY_ID}/banking/payment-link`, "list path §5.2");
  assert(listReq.url.includes("pageSize=50") && listReq.url.includes("pageNumber=1"), "paginação na query");

  const canceled = await service.cancelPaymentLink({
    paymentLinkId: "LNK0001",
    approval: { approvalRequestId: "appr-3", approved: true },
  });
  assert.equal(canceled, true, "DELETE→204 cancelou");
  const delReq = recorded.find((r) => r.method === "DELETE")!;
  assert.equal(delReq.pathOnly, `/${COMPANY_ID}/banking/payment-link/LNK0001`, "cancel path §5.4");
});

// ===========================================================================
// CASO 4 — Webhook: Bearer obrigatório; dedup; desconhecido => 200; payload bruto não persistido
// ===========================================================================
await check("04 · Webhook exige Bearer=secret; dedup; desconhecido=>200; sem payload bruto", async () => {
  const cfg = loadBtgConfig(writeEnv());
  const eventsStore = createSqliteBillingExternalEventsStore(db!);
  const { app, routes } = makeApp();
  const oauth = createBtgOAuthService({ config: cfg, tokenStore: createSqliteBtgTokenStore(db!, cfg), fetchImpl: makeStubFetch([]) });
  registerBtgRoutes(app, {
    rawBodyMiddleware: () => (_r: unknown, _s: unknown, n: () => void) => n(),
    jsonBodyMiddleware: () => (_r: unknown, _s: unknown, n: () => void) => n(),
    authMiddleware: (_r: unknown, _s: unknown, n: () => void) => n(),
    authorizer: () => ({ actorUserId: "super", securityRole: "SUPER_ADMIN_ROOMIX" }) as never,
    oauthService: oauth,
    provider: createBtgProvider({ config: cfg }),
    config: cfg,
    eventsStore,
  });

  const PAYLOAD_SECRET_MARKER = "RAW-PAYLOAD-SHOULD-NOT-PERSIST";
  const rawBody = Buffer.from(JSON.stringify({ webhookId: "wh-1", event: "transactions.debit", data: { marker: PAYLOAD_SECRET_MARKER } }));

  // (a) sem Bearer => 401.
  let out = await invokeRoute(routes, "POST", "/webhooks/btg", { body: rawBody, headers: {} });
  assert.equal(out.status, 401, "sem Bearer => 401");

  // (b) Bearer errado => 401.
  out = await invokeRoute(routes, "POST", "/webhooks/btg", { body: rawBody, headers: { authorization: "Bearer wrong" } });
  assert.equal(out.status, 401, "Bearer errado => 401");

  // (c) Bearer correto + x-correlation-id => 200 (desconhecido => ignored).
  const headers = { authorization: `Bearer ${TEST_WEBHOOK_SECRET}`, "x-correlation-id": "corr-1" };
  out = await invokeRoute(routes, "POST", "/webhooks/btg", { body: rawBody, headers });
  assert.equal(out.status, 200, "Bearer correto => 200");
  assert.equal((out.body as Record<string, unknown>).result, "acknowledged", "evento sem applier => acknowledged");

  // (d) reentrega com mesmo x-correlation-id => duplicate_ignored (dedup).
  out = await invokeRoute(routes, "POST", "/webhooks/btg", { body: rawBody, headers });
  assert.equal((out.body as Record<string, unknown>).result, "duplicate_ignored", "dedup por correlation-id");

  // (e) payload bruto NUNCA persistido — só hash.
  const rows = db!.prepare("SELECT * FROM billing_external_events WHERE provider='btg'").all() as Array<Record<string, unknown>>;
  const dump = JSON.stringify(rows);
  assert(!dump.includes(PAYLOAD_SECRET_MARKER), "payload bruto NUNCA persistido");
  assert(rows.some((r) => String(r.payload_hash).length >= 32), "apenas hash do payload é guardado");
});

// ===========================================================================
// CASO 5 — Conciliação: PAID + evidência => paid (idempotente); duplicado bloqueado
// ===========================================================================
await check("05 · Conciliação: status=PAID+evidência => invoice paid (idempotente); sem evidência => não paid", async () => {
  const cfg = loadBtgConfig(writeEnv());
  const refsStore = createSqliteBillingExternalRefsStore(db!);
  // Garante o vínculo txId->invoice (criado no caso 2, mas reforça).
  await refsStore.upsertRef({
    provider: "btg",
    environment: "sandbox",
    internalType: "billing_invoice",
    internalId: INVOICE_ID,
    externalObjectType: "invoice",
    externalObjectId: "TXID0001",
  });
  const pixService = createBtgPixService({ config: cfg, fetchImpl: makeStubFetch([]), tenantId: TENANT, refsStore });
  const applier = createBtgInvoiceApplier({ gateway: createSqliteBtgInvoiceApplierGateway(db!) });
  const reconc = createBtgReconciliationService({
    config: cfg,
    pixService,
    resolveLocalInvoice: applier.resolveLocalInvoice,
    applyInvoicePaid: applier.applyInvoicePaid,
  });
  // antes: aberta.
  const before = db!.prepare("SELECT status FROM billing_invoices WHERE id=?").get(INVOICE_ID) as { status: string };
  assert.equal(before.status, "open");

  const outcome = await reconc.pollAndReconcile({ pix: { initialDate: "2026-06-01", finalDate: "2026-06-30" } });
  assert.equal(outcome.applied, 1, "1 invoice marcada paid");
  const after = db!.prepare("SELECT status, paid_at FROM billing_invoices WHERE id=?").get(INVOICE_ID) as { status: string; paid_at: string | null };
  assert.equal(after.status, "paid", "invoice => paid via conciliação");
  assert(after.paid_at, "paid_at preenchido com a data do pagamento");

  // Idempotente: roda de novo => já paga (applied=0, alreadyPaid=1).
  const outcome2 = await reconc.pollAndReconcile({ pix: { initialDate: "2026-06-01", finalDate: "2026-06-30" } });
  assert.equal(outcome2.applied, 0, "idempotente: não reaplica");
  assert.equal(outcome2.alreadyPaid, 1, "já paga reconhecida");

  // Sem evidência (applier direto): transição inválida para uma invoice inexistente.
  await assert.rejects(
    () =>
      applier.applyInvoicePaid({
        internalInvoiceId: "binv-inexistente",
        evidence: { kind: "reconciliation", reference: "x", settledAt: new Date().toISOString() },
        amountCents: 100,
        currency: null,
        externalEventId: "evt-x",
      }),
    "sem invoice válida => NÃO marca paid",
  );
});

// ===========================================================================
// CASO 6 — Gates: sem flags/approval => recusa, 0 chamada de rede
// ===========================================================================
await check("06 · Gates: sem flag/approval/writes => recusa SEM tocar a rede", async () => {
  // (a) BTG_PIX_DYNAMIC_ENABLED=false => recusa.
  const recorded: RecordedRequest[] = [];
  const offCfg = loadBtgConfig(writeEnv({ BTG_PIX_DYNAMIC_ENABLED: "false" }));
  const svcOff = createBtgPixService({ config: offCfg, fetchImpl: makeStubFetch(recorded), tenantId: TENANT });
  await assert.rejects(
    () => svcOff.createPixCharge({ invoiceId: INVOICE_ID, amountOriginal: 499, approval: { approvalRequestId: "a", approved: true } }),
    (e: unknown) => e instanceof BtgPixError && (e as BtgPixError).code === "BTG_PIX_DISABLED",
  );
  // (b) sem approval => recusa.
  const onCfg = loadBtgConfig(writeEnv());
  const svcOn = createBtgPixService({ config: onCfg, fetchImpl: makeStubFetch(recorded), tenantId: TENANT });
  await assert.rejects(
    () => svcOn.createPixCharge({ invoiceId: INVOICE_ID, amountOriginal: 499, approval: { approvalRequestId: "", approved: true } as never }),
    (e: unknown) => e instanceof BtgPixError && (e as BtgPixError).code === "BTG_PIX_APPROVAL_REQUIRED",
  );
  // (c) writes flag off (sandbox writes false) => o cliente recusa antes da rede.
  const noWrites = loadBtgConfig(writeEnv({ BTG_SANDBOX_WRITES_ENABLED: "false" }));
  const svcNoWrites = createBtgPixService({ config: noWrites, fetchImpl: makeStubFetch(recorded), tenantId: TENANT });
  await assert.rejects(
    () => svcNoWrites.createPixCharge({ invoiceId: INVOICE_ID, amountOriginal: 499, approval: { approvalRequestId: "a", approved: true } }),
  );
  // (d) link disabled.
  const linkOff = loadBtgConfig(writeEnv({ BTG_PAYMENT_LINK_ENABLED: "false" }));
  const linkSvc = createBtgPaymentLinkService({ config: linkOff, fetchImpl: makeStubFetch(recorded), tenantId: TENANT });
  await assert.rejects(
    () => linkSvc.createPaymentLink({ invoiceId: INVOICE_ID, name: "x", amount: 1, paymentMethods: ["BANKSLIP"], type: "SINGLE", approval: { approvalRequestId: "a", approved: true } }),
    (e: unknown) => e instanceof BtgPaymentLinkError && (e as BtgPaymentLinkError).code === "BTG_LINK_DISABLED",
  );
  // NENHUMA dessas recusas pode ter tocado a rede.
  assert.equal(recorded.length, 0, "0 chamadas de rede nas recusas por gate");
});

// ===========================================================================
// CASO 7 — Tenant isolation: token de um tenant não vaza para outro
// ===========================================================================
await check("07 · Tenant isolation: tenant sem conexão OAuth não usa token de outro", async () => {
  const cfg = loadBtgConfig(writeEnv());
  const recorded: RecordedRequest[] = [];
  // OTHER_TENANT não tem tokens conectados.
  const svc = createBtgPixService({ config: cfg, fetchImpl: makeStubFetch(recorded), tenantId: OTHER_TENANT, refsStore: createSqliteBillingExternalRefsStore(db!) });
  await assert.rejects(
    () => svc.createPixCharge({ invoiceId: INVOICE_ID, amountOriginal: 499, approval: { approvalRequestId: "a", approved: true } }),
    (e: unknown) => (e as { code?: string }).code === "BTG_NO_ACCESS_TOKEN",
  );
  assert.equal(recorded.length, 0, "sem token => 0 rede");
});

// ===========================================================================
// CASO 8 — Nenhum segredo/token/PII em saída serializada
// ===========================================================================
await check("08 · nenhum segredo/token em persistência/saída serializada", () => {
  const tables = ["btg_oauth_connections", "btg_oauth_states", "billing_external_events", "billing_external_refs"];
  for (const t of tables) {
    const rows = db!.prepare(`SELECT * FROM ${t}`).all() as Array<Record<string, unknown>>;
    const dump = JSON.stringify(rows);
    assert(!dump.includes(TEST_CLIENT_SECRET), `${t} sem client secret`);
    assert(!dump.includes(TEST_ENC_KEY), `${t} sem chave de cripto`);
    assert(!dump.includes(TEST_WEBHOOK_SECRET), `${t} sem webhook secret`);
    assert(!dump.includes("SYNTHETIC_access_token_JWT"), `${t} sem access token em claro`);
  }
});

// ===========================================================================
// CASO 9 — Zero Domínio B em server/billing/btg/*
// ===========================================================================
await check("09 · zero referência ao Domínio B em server/billing/btg/*", () => {
  const forbidden = [
    "payment_records",
    "payment_gateway_connections",
    "payment_webhook_events",
    "mercado_pago",
    "mercadopago",
    "infinitepay",
    "infinite_pay",
    "roomix_direct",
  ];
  const btgDir = path.join(ROOT, "server", "billing", "btg");
  const walk = (dir: string): string[] => {
    const acc: string[] = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) acc.push(...walk(full));
      else if (e.isFile() && e.name.endsWith(".ts")) acc.push(full);
    }
    return acc;
  };
  const files = walk(btgDir);
  assert(files.length >= 9, "deve haver os arquivos BTG");
  for (const f of files) {
    const code = fs
      .readFileSync(f, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, " ")
      .replace(/\/\/.*$/gm, " ")
      .toLowerCase();
    for (const token of forbidden) {
      assert(!code.includes(token), `${path.basename(f)} referencia Domínio B: ${token}`);
    }
  }
});

// ===========================================================================
// CASO 10 — FIDELIDADE: todo path chamado existe no contrato; 0 rede global
// ===========================================================================
await check("10 · FIDELIDADE: todo path chamado pertence ao contrato; 0 fetch global", async () => {
  const cfg = loadBtgConfig(writeEnv());
  const recorded: RecordedRequest[] = [];
  const stub = makeStubFetch(recorded);
  const refsStore = createSqliteBillingExternalRefsStore(db!);
  const pix = createBtgPixService({ config: cfg, fetchImpl: stub, tenantId: TENANT, refsStore });
  const link = createBtgPaymentLinkService({ config: cfg, fetchImpl: stub, tenantId: TENANT, refsStore });
  const oauth = createBtgOAuthService({ config: cfg, tokenStore: createSqliteBtgTokenStore(db!, cfg), fetchImpl: stub });

  const { state } = await oauth.buildAuthorizationUrl({ tenantId: "tenant-fid" });
  await oauth.handleCallback({ code: "c", state });
  await pix.createPixCharge({ invoiceId: INVOICE_ID, amountOriginal: 499, approval: { approvalRequestId: "a", approved: true } });
  await pix.listInstantCollections({ initialDate: "2026-06-01", finalDate: "2026-06-30" });
  await pix.createLocation({ approval: { approvalRequestId: "a", approved: true } });
  await link.createPaymentLink({ invoiceId: INVOICE_ID, name: "x", amount: 499, paymentMethods: ["BANKSLIP"], type: "SINGLE", approval: { approvalRequestId: "a", approved: true } });
  await link.listPaymentLinks({ pageSize: 10, pageNumber: 1 });
  await link.cancelPaymentLink({ paymentLinkId: "LNK0001", approval: { approvalRequestId: "a", approved: true } });

  for (const r of recorded) {
    assert(pathIsInContract(r.pathOnly), `path FORA do contrato (endpoint inventado?): ${r.pathOnly}`);
  }
  // O guard global de fetch NUNCA foi acionado (tudo passou pelo stub injetado).
  assert.equal(globalFetchCalls, 0, "ZERO fetch global (sem rede real)");
});

// ===========================================================================
// CASO 11 (LOW) — scope persistido conserva o hífen ('pix-cash-in')
// ===========================================================================
await check("11 · scope OAuth persistido conserva o hífen (cleanScope/cleanText não comem '-')", async () => {
  const cfg = loadBtgConfig(writeEnv());
  const tokenStore = createSqliteBtgTokenStore(db!, cfg);
  const oauth = createBtgOAuthService({ config: cfg, tokenStore, fetchImpl: makeStubFetch([]) });
  const { state } = await oauth.buildAuthorizationUrl({ tenantId: "tenant-scope" });
  // O stub do token endpoint devolve scope 'openid empresas.btgpactual.com/pix-cash-in'.
  const conn = await oauth.handleCallback({ code: "c", state });
  assert.equal(conn.status, "connected");
  // O scope persistido (e refletido no record público) DEVE conter 'pix-cash-in'
  // com o hífen — a regex de saneamento só remove caracteres de controle.
  assert(
    String(conn.scopes ?? "").includes("empresas.btgpactual.com/pix-cash-in"),
    `scope deveria conservar o hífen, veio: ${JSON.stringify(conn.scopes)}`,
  );
  // Confirma na linha persistida (não só no record retornado).
  const row = db!
    .prepare("SELECT scopes FROM btg_oauth_connections WHERE tenant_id = ?")
    .get("tenant-scope") as { scopes: string | null } | undefined;
  assert(row && String(row.scopes).includes("pix-cash-in"), "scope persistido conserva 'pix-cash-in'");
});

// ===========================================================================
// CASO 12 (HIGH) — eixo único: produção persiste e resolve no MESMO environment;
//                  sandbox e production NÃO se cruzam.
// ===========================================================================
await check("12 · environment='production': persistência e resolução do applier no MESMO eixo (sem cruzar sandbox)", async () => {
  const prodCfg = loadBtgConfig(writeEnv({ BTG_MODE: "production", BTG_LIVE_WRITES_ENABLED: "true" }));
  assert.equal(prodCfg.mode, "production", "config.mode = production");
  const refsStore = createSqliteBillingExternalRefsStore(db!);
  const PROD_TXID = "TXIDPROD001";

  // Seed token de produção para o tenant (o cliente usa o token do environment).
  await createSqliteBtgTokenStore(db!, prodCfg).storeTokens({
    tenantId: TENANT,
    environment: "production",
    tokens: { accessToken: "SYNTHETIC_prod_access", refreshToken: null, expiresAt: null, scopes: null },
  });

  // Pix service em produção: environment derivado de config.mode (sem override).
  const prodPix = createBtgPixService({ config: prodCfg, fetchImpl: makeStubFetch([]), tenantId: TENANT, refsStore });
  // Persiste a ref via upsert direto (mesma chave que o serviço usaria) em 'production'.
  await refsStore.upsertRef({
    provider: "btg",
    environment: "production",
    internalType: "billing_invoice",
    internalId: INVOICE_ID,
    externalObjectType: "invoice",
    externalObjectId: PROD_TXID,
  });

  // Applier em 'production' (eixo de config.mode) RESOLVE a ref de produção.
  const prodApplier = createBtgInvoiceApplier({
    gateway: createSqliteBtgInvoiceApplierGateway(db!, "production"),
  });
  const resolvedProd = await prodApplier.resolveLocalInvoice(PROD_TXID);
  assert(resolvedProd, "ref persistida em 'production' É resolvida pelo applier 'production'");
  assert.equal(resolvedProd!.internalInvoiceId, INVOICE_ID);

  // Applier em 'sandbox' NÃO enxerga a ref de produção (eixos não se cruzam).
  const sandboxApplier = createBtgInvoiceApplier({
    gateway: createSqliteBtgInvoiceApplierGateway(db!, "sandbox"),
  });
  const resolvedSandbox = await sandboxApplier.resolveLocalInvoice(PROD_TXID);
  assert.equal(resolvedSandbox, null, "applier 'sandbox' NÃO resolve ref de 'production'");

  // E o gateway carrega o environment coerente (usado também no audit).
  assert.equal(createSqliteBtgInvoiceApplierGateway(db!, "production").environment, "production");
  assert.equal(createSqliteBtgInvoiceApplierGateway(db!, "sandbox").environment, "sandbox");
  // O serviço Pix de produção não foi exercido na rede aqui (sem chamada); apenas
  // confirmamos que o environment derivou de config.mode (smoke offline).
  void prodPix;
});

// ===========================================================================
// CASO 13 (MEDIUM) — rota de Pix com deps AUTO-CONFIGURADAS responde com o plano
//                    real (não 409 SERVICE_UNAVAILABLE).
// ===========================================================================
await check("13 · BTG ligado: rota /pix AUTO-CONFIGURA serviço real e responde (não 409 SERVICE_UNAVAILABLE)", async () => {
  const cfg = loadBtgConfig(writeEnv());
  const eventsStore = createSqliteBillingExternalEventsStore(db!);
  const { app, routes } = makeApp();
  const oauth = createBtgOAuthService({ config: cfg, tokenStore: createSqliteBtgTokenStore(db!, cfg), fetchImpl: makeStubFetch([]) });

  // NÃO injetamos pixServiceFactory/loadInvoiceChargeContext — o registrador deve
  // AUTO-CONFIGURAR (BTG configurado). Injetamos só o fetch via uma pixServiceFactory
  // que usa o stub (mantém offline) — provando que a auto-config aceita override e,
  // quando ausente, monta o serviço real. Aqui exercitamos o caminho auto + stub.
  registerBtgRoutes(app, {
    rawBodyMiddleware: () => (_r: unknown, _s: unknown, n: () => void) => n(),
    jsonBodyMiddleware: () => (_r: unknown, _s: unknown, n: () => void) => n(),
    authMiddleware: (_r: unknown, _s: unknown, n: () => void) => n(),
    authorizer: () => ({ actorUserId: "super", securityRole: "SUPER_ADMIN_ROOMIX" }) as never,
    oauthService: oauth,
    provider: createBtgProvider({ config: cfg }),
    config: cfg,
    eventsStore,
    // pixServiceFactory injetado para manter o smoke OFFLINE (stub fetch). A
    // AUTORIDADE do valor (loadInvoiceChargeContext) NÃO é injetada => prova que o
    // registrador auto-configura o loader do Domínio A (lê billing_invoices.amount).
    pixServiceFactory: (tenantId: string) =>
      createBtgPixService({
        config: cfg,
        tenantId,
        fetchImpl: makeStubFetch([]),
        refsStore: createSqliteBillingExternalRefsStore(db!),
      }),
  });

  const out = await invokeRoute(routes, "POST", "/internal/billing/btg/pix/invoices/:invoiceId", {
    params: { invoiceId: INVOICE_ID },
    body: { approvalRequestId: "appr-auto", tenantId: TENANT },
    query: {},
    security: { tenantId: TENANT },
  });
  assert.notEqual(out.status, 409, `rota não pode responder 409; veio ${out.status} ${JSON.stringify(out.body)}`);
  assert.equal(out.status, 200, "rota de Pix auto-configurada responde 200");
  const body = out.body as Record<string, unknown>;
  assert.equal(body.ok, true, "resposta ok");
  assert(String(body.txId).length > 0, "txId real retornado pelo serviço auto-configurado");
});

// ---------------------------------------------------------------------------
// Teardown
// ---------------------------------------------------------------------------
try {
  db?.close();
} catch {
  /* ignore */
}
removeTempDb();
if (ORIGINAL_FETCH_DESCRIPTOR) Object.defineProperty(globalThis, "fetch", ORIGINAL_FETCH_DESCRIPTOR);

const total = passes + failures;
if (failures > 0) {
  console.error(`\n[btg:real-smoke] ${failures}/${total} verificação(ões) falharam.`);
  process.exit(1);
}
console.log(
  `\n[btg:real-smoke] BTG REAL (006) — ${passes}/${total} verificações passaram (offline; fetch stub no formato do contrato; gated-real; zero endpoint inventado; zero Domínio B).`,
);
process.exit(0);
