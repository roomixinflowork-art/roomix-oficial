// Smoke OFFLINE — Roomix Billing routes (SaaS + Console), Incremento I5. Domínio A.
//
// SEM REDE EXTERNA, SEM CHAVE REAL, SEM SEGREDO. Monta um app Express MÍNIMO e
// DESCARTÁVEL (loopback efêmero 127.0.0.1:0 + injeção) que PROVA:
//   • SaaS vê SÓ o PRÓPRIO tenant/own invoices (tentar fatura de outro tenant =>
//     404, NUNCA dados de outro);
//   • summary/invoices/subscription retornam dados reais SANITIZADOS;
//   • payments/checkout exige tenant dono da fatura + é gated (sem flags => erro
//     sanitizado, ZERO chamada à Stripe — fetch é guardado);
//   • payments/pix|link => awaiting_btg_enablement (capability-detection);
//   • Console (operations/divergences/reconcile) exige SUPER_ADMIN_ROOMIX;
//   • nenhum segredo/PII/payload no response; cliente NUNCA marca paid;
//   • zero Domínio B no código novo (grep dos arquivos do incremento).
//
// SQLite temp ÚNICO por pid (DATABASE_URL antes de qualquer import); semeia DOIS
// tenants (A e B) com faturas/assinaturas + operações (incl. divergência). Guard
// GLOBAL de fetch que FALHA se chamado. Imprime 'X/N passaram' e sai 0 só se todos.
// Remove o temp + sidecars no fim.
//
// Rodar: `npx tsx scripts/billing-routes-smoke.ts`.

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";

// --- DB temporário ÚNICO por execução: configurar ANTES de qualquer import ----
const ROOT = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const TMP_DB_REL = `./data/_i5_routes_smoke_${process.pid}.sqlite`;
const TMP_DB_ABS = path.resolve(ROOT, "data", `_i5_routes_smoke_${process.pid}.sqlite`);
const TMP_DB_SIDECARS = [TMP_DB_ABS, `${TMP_DB_ABS}-wal`, `${TMP_DB_ABS}-shm`, `${TMP_DB_ABS}-journal`];

const removeTempDb = () => {
  for (const f of TMP_DB_SIDECARS) {
    try {
      if (fs.existsSync(f)) fs.rmSync(f, { force: true });
    } catch {
      /* best-effort cleanup */
    }
  }
};

removeTempDb();
process.env.DATABASE_URL = `file:${TMP_DB_REL}`;
process.env.ROOMIX_DATABASE_PROVIDER = "sqlite";
delete process.env.NODE_ENV;

// --- Guard GLOBAL de fetch: nenhuma rota deste smoke pode tocar a rede. -------
const originalFetch = globalThis.fetch;
let fetchCalled = false;
globalThis.fetch = (async (...args: unknown[]) => {
  fetchCalled = true;
  throw new Error(`NETWORK FORBIDDEN IN SMOKE: fetch called with ${String(args[0])}`);
}) as unknown as typeof fetch;

import express from "express";

import { runConfiguredMigrations } from "../server/db/migrate.ts";
import { openRoomixDatabase, type RoomixDatabase } from "../server/db/database.ts";
import type { AuthContext } from "../server/security.ts";
import { createSqliteBillingReadModelsStore } from "../server/billing/billingReadModels.ts";
import {
  registerBillingRoutes,
  defaultTenantAuthorizer,
  type CheckoutResolution,
  type ConsoleReconcileResult,
} from "../server/billing/http/registerBillingRoutes.ts";
import { superadminAuthorizer } from "../server/billing/stripe/http/executionAuthorization.ts";
import type {
  CreateCheckoutSessionInput,
  CheckoutSessionResult,
} from "../server/billing/stripe/stripeCheckoutService.ts";
import { CheckoutError } from "../server/billing/stripe/stripeCheckoutService.ts";

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

let failures = 0;
let passed = 0;
const check = (label: string, fn: () => void | Promise<void>) =>
  Promise.resolve()
    .then(fn)
    .then(() => {
      passed += 1;
      console.log(`  ok  ${label}`);
    })
    .catch((e) => {
      failures += 1;
      console.error(`FAIL  ${label}: ${e instanceof Error ? e.message : String(e)}`);
    });

// ---------------------------------------------------------------------------
// Tenants/contextos sintéticos
// ---------------------------------------------------------------------------

const TENANT_A = "tenant-i5-a";
const ORG_A = "org-i5-a";
const PROP_A = "prop-i5-a";
const TENANT_B = "tenant-i5-b";
const ORG_B = "org-i5-b";
const PROP_B = "prop-i5-b";

const ctxFor = (over: Partial<AuthContext> & { tenantId: string }): AuthContext => ({
  user: { id: `user:${over.tenantId}` } as never,
  actorUserId: `user:${over.tenantId}`,
  organizationId: "org",
  workspaceId: "ws",
  role: "TENANT_OWNER" as never,
  securityRole: "TENANT_OWNER" as never,
  permissions: [],
  allowedPropertyIds: [],
  canAccessAllProperties: false,
  ...over,
});

const tenantACtx = ctxFor({ tenantId: TENANT_A, organizationId: ORG_A, actorUserId: "user:a" });
const tenantBCtx = ctxFor({ tenantId: TENANT_B, organizationId: ORG_B, actorUserId: "user:b" });
const superadminCtx: AuthContext = {
  ...ctxFor({ tenantId: TENANT_A, organizationId: ORG_A, actorUserId: "user:sa" }),
  role: "SUPER_ADMIN_ROOMIX" as never,
  securityRole: "SUPER_ADMIN_ROOMIX" as never,
  canAccessAllProperties: true,
};

// ---------------------------------------------------------------------------
// Setup: migrations + seed
// ---------------------------------------------------------------------------

await runConfiguredMigrations();
const db: RoomixDatabase = openRoomixDatabase();

const seedTenant = (tenantId: string, orgId: string, propId: string, code: string) => {
  db.prepare("INSERT INTO tenants (id, name, status) VALUES (?, ?, 'active')").run(tenantId, `T ${tenantId}`);
  db.prepare("INSERT INTO organizations (id, tenant_id, name, plan_code) VALUES (?, ?, ?, 'evolution')").run(
    orgId,
    tenantId,
    `O ${orgId}`,
  );
  db.prepare(
    "INSERT INTO properties (id, tenant_id, organization_id, workspace_id, name, code, currency) VALUES (?, ?, ?, ?, ?, ?, 'BRL')",
  ).run(propId, tenantId, orgId, `ws-${tenantId}`, `P ${propId}`, code);
};

seedTenant(TENANT_A, ORG_A, PROP_A, "PROP-A");
seedTenant(TENANT_B, ORG_B, PROP_B, "PROP-B");

// plano + assinatura (para MRR e subscription view)
db.prepare("INSERT INTO plans (id, code, name, limits_json) VALUES (?, ?, ?, ?)").run(
  "plan-evo",
  "evolution",
  "Plano Evolution",
  JSON.stringify({ monthlyAmount: 499, billingCycle: "monthly" }),
);
db.prepare(
  `INSERT INTO subscriptions (id, tenant_id, organization_id, property_id, plan_id, status, current_period_start, current_period_end)
   VALUES (?, ?, ?, ?, 'plan-evo', 'active', '2026-06-01T00:00:00.000Z', '2026-07-01T00:00:00.000Z')`,
).run("sub-a", TENANT_A, ORG_A, PROP_A);
db.prepare(
  `INSERT INTO subscriptions (id, tenant_id, organization_id, property_id, plan_id, status, current_period_start, current_period_end)
   VALUES (?, ?, ?, ?, 'plan-evo', 'past_due', '2026-06-01T00:00:00.000Z', '2026-07-01T00:00:00.000Z')`,
).run("sub-b", TENANT_B, ORG_B, PROP_B);

let invSeq = 0;
const seedInvoice = (
  tenantId: string,
  orgId: string,
  propId: string,
  over: {
    id: string;
    status: string;
    amount: number;
    dueAt?: string | null;
    paidAt?: string | null;
    provider?: string | null;
    subscriptionId?: string | null;
  },
) => {
  invSeq += 1;
  db.prepare(
    `INSERT INTO billing_invoices (
       id, tenant_id, organization_id, property_id, invoice_number, plan_name, billing_cycle,
       amount, currency, status, issued_at, due_at, paid_at, gateway_provider, subscription_id,
       created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, 'Plano Evolution', 'monthly', ?, 'BRL', ?, '2026-06-01T00:00:00.000Z', ?, ?, ?, ?, datetime('now'), datetime('now'))`,
  ).run(
    over.id,
    tenantId,
    orgId,
    propId,
    `INV-${String(invSeq).padStart(4, "0")}`,
    over.amount,
    over.status,
    over.dueAt ?? null,
    over.paidAt ?? null,
    over.provider ?? null,
    over.subscriptionId ?? null,
  );
};

// Tenant A: paga (recebido), aberta futura, vencida.
seedInvoice(TENANT_A, ORG_A, PROP_A, {
  id: "inv-a-paid",
  status: "paid",
  amount: 499,
  dueAt: "2026-06-05T00:00:00.000Z",
  paidAt: "2026-06-04T00:00:00.000Z",
  provider: "stripe",
  subscriptionId: "sub-a",
});
seedInvoice(TENANT_A, ORG_A, PROP_A, {
  id: "inv-a-open",
  status: "open",
  amount: 499,
  dueAt: "2026-07-30T00:00:00.000Z",
  subscriptionId: "sub-a",
});
seedInvoice(TENANT_A, ORG_A, PROP_A, {
  id: "inv-a-overdue",
  status: "overdue",
  amount: 100,
  dueAt: "2026-06-01T00:00:00.000Z",
  subscriptionId: "sub-a",
});
// Tenant B: uma fatura (não deve aparecer p/ A).
seedInvoice(TENANT_B, ORG_B, PROP_B, {
  id: "inv-b-open",
  status: "open",
  amount: 999,
  dueAt: "2026-07-30T00:00:00.000Z",
  subscriptionId: "sub-b",
});

// Linha de fatura + ref externa (para detail).
db.prepare(
  `INSERT INTO invoice_lines (id, invoice_id, tenant_id, organization_id, property_id, kind, description, quantity, unit_amount, amount, currency)
   VALUES ('il-a-1', 'inv-a-paid', ?, ?, ?, 'plan', 'Assinatura Evolution', 1, 499, 499, 'BRL')`,
).run(TENANT_A, ORG_A, PROP_A);
db.prepare(
  `INSERT INTO billing_external_refs (id, provider, environment, internal_type, internal_id, external_object_type, external_object_id, created_at)
   VALUES ('bxref-a-1', 'stripe', 'sandbox', 'billing_invoice', 'inv-a-paid', 'invoice', 'in_SECRET1234567890ABCDEF', datetime('now'))`,
).run();

// Operações de provisionamento: uma OK + uma divergência (failed).
db.prepare(
  `INSERT INTO billing_provisioning_operations (
     id, idempotency_key, provider, environment, operation_type, approval_request_id,
     billing_account_id, subscription_id, plan_code, state, attempt, correlation_id, requested_by, created_at, updated_at
   ) VALUES ('bpop-ok', 'k-ok', 'stripe', 'sandbox', 'create_customer', 'appr-1', 'ba-a', NULL, NULL, 'external_succeeded', 1, 'corr-ok', 'agent:jarvis', datetime('now'), datetime('now'))`,
).run();
db.prepare(
  `INSERT INTO billing_provisioning_operations (
     id, idempotency_key, provider, environment, operation_type, approval_request_id,
     billing_account_id, subscription_id, plan_code, state, attempt, correlation_id, requested_by, created_at, updated_at
   ) VALUES ('bpop-div', 'k-div', 'stripe', 'sandbox', 'create_subscription', 'appr-2', 'ba-a', 'sub-a', 'evolution', 'external_failed_final', 2, 'corr-div', 'agent:jarvis', datetime('now'), datetime('now'))`,
).run();

const readModels = createSqliteBillingReadModelsStore(db);

// ---------------------------------------------------------------------------
// Checkout context FAKE: resolve target SÓ para faturas do tenant; o serviço de
// checkout é gated (lança CHECKOUT_DISABLED sem flags). Prova: tenant dono + gated
// + zero rede.
// ---------------------------------------------------------------------------

const resolveCheckoutTarget = async (
  actor: { tenantId: string },
  invoiceId: string,
): Promise<CheckoutResolution | undefined> => {
  // Reusa o read-model tenant-scoped: se a fatura não for do tenant, getInvoice
  // lança 404 e o handler responde BILLING_INVOICE_NOT_FOUND.
  await readModels.getInvoice(
    actor.tenantId === TENANT_A ? tenantACtx : actor.tenantId === TENANT_B ? tenantBCtx : superadminCtx,
    invoiceId,
  );
  return { billingAccountId: "ba-a", externalCustomerId: "cus_ABC123", planCode: "evolution" };
};

// Serviço de checkout que SIMULA o gating real: sem flags habilitadas => lança
// CheckoutError('CHECKOUT_DISABLED') ANTES de qualquer fetch. NUNCA chama a rede.
const gatedCheckout = {
  createCheckoutSession: async (_input: CreateCheckoutSessionInput): Promise<CheckoutSessionResult> => {
    throw new CheckoutError("CHECKOUT_DISABLED", "checkout disabled (no flags) — gated");
  },
};

// Reconcile context FAKE (read-only/detect-only; sem rede).
const runReconcile = async (input: {
  targets: ReadonlyArray<unknown>;
  allowRemoteFetch: boolean;
}): Promise<ConsoleReconcileResult> => ({
  provider: "stripe",
  environment: "sandbox",
  comparedInternal: input.targets.length,
  comparedExternal: 0,
  inSync: input.targets.length === 0,
  divergences: [],
  generatedAt: "2026-06-21T00:00:00.000Z",
});

// ---------------------------------------------------------------------------
// App Express isolado: auth sintético (header) + RBAC real (authorizers).
// ---------------------------------------------------------------------------

// Auth sintético: anexa req.security a partir de um header de teste (NUNCA do body).
const syntheticAuth = (req: express.Request, _res: express.Response, next: express.NextFunction) => {
  const who = String(req.headers["x-i5-test-actor"] ?? "");
  if (who === "a") req.security = tenantACtx;
  else if (who === "b") req.security = tenantBCtx;
  else if (who === "sa") req.security = superadminCtx;
  // ausente => req.security indefinido (authorizer rejeita).
  next();
};

const buildApp = (): express.Express => {
  const app = express();
  registerBillingRoutes(app, {
    jsonBodyMiddleware: () => express.json({ limit: "8kb" }),
    saasAuthMiddleware: syntheticAuth,
    consoleAuthMiddleware: syntheticAuth,
    readModels,
    tenantAuthorizer: defaultTenantAuthorizer,
    consoleAuthorizer: superadminAuthorizer,
    checkoutContext: {
      resolveCheckoutTarget,
      createCheckoutSession: gatedCheckout.createCheckoutSession,
      // sem resolveApproval => approval vazia => o serviço gated lança antes de rede.
    },
    reconcile: { runReconcile },
  });
  // express.json GLOBAL DEPOIS (prova coexistência sem afetar o JSON escopado).
  app.use(express.json());
  return app;
};

// ---------------------------------------------------------------------------
// Cliente HTTP loopback efêmero (127.0.0.1:0). Sem rede externa.
// ---------------------------------------------------------------------------

type HttpResponse = { status: number; json: unknown; text: string };

const startServer = (app: express.Express): Promise<{ port: number; close: () => Promise<void> }> =>
  new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port;
      resolve({ port, close: () => new Promise<void>((res) => server.close(() => res())) });
    });
  });

const request = (
  port: number,
  method: "GET" | "POST",
  routePath: string,
  bodyObj: unknown,
  headers: Record<string, string> = {},
): Promise<HttpResponse> =>
  new Promise((resolve, reject) => {
    const hasBody = bodyObj !== undefined;
    const body = Buffer.from(hasBody ? JSON.stringify(bodyObj) : "", "utf8");
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: routePath,
        method,
        headers: {
          ...(hasBody ? { "Content-Type": "application/json", "Content-Length": body.length } : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c as Buffer));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json: unknown = null;
          try {
            json = text ? JSON.parse(text) : null;
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode ?? 0, json, text });
        });
      },
    );
    req.on("error", reject);
    if (hasBody) req.write(body);
    req.end();
  });

const app = buildApp();
const { port, close } = await startServer(app);
const get = (p: string, actor?: string) => request(port, "GET", p, undefined, actor ? { "x-i5-test-actor": actor } : {});
const post = (p: string, body: unknown, actor?: string) =>
  request(port, "POST", p, body ?? {}, actor ? { "x-i5-test-actor": actor } : {});

// Detector de vazamento de segredo/PII no corpo de resposta.
const FORBIDDEN_LEAKS = [
  "SECRET1234567890ABCDEF", // id externo cru semeado (deve sair mascarado)
  "password",
  "sk_test",
  "sk_live",
  "Bearer ",
  "stack",
  "    at ", // frame de stack trace
];
const assertNoLeak = (resp: HttpResponse, ctx: string) => {
  for (const token of FORBIDDEN_LEAKS) {
    assert(!resp.text.includes(token), `${ctx}: resposta vazou '${token}'`);
  }
};

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

// 1) summary do tenant A: métricas reais sanitizadas + MRR (active=499).
await check("1 · SaaS summary do tenant A: métricas reais + MRR (atraso não remove)", async () => {
  const r = await get("/billing/summary", "a");
  assert.equal(r.status, 200, `status=${r.status}`);
  const summary = (r.json as { summary: { tenantId: string; metrics: { recebido: number; vencidos: number }; mrr: number; invoiceCounts: { total: number } } }).summary;
  assert.equal(summary.tenantId, TENANT_A);
  assert.equal(summary.metrics.recebido, 499, "recebido só com evidência (inv-a-paid)");
  assert.equal(summary.metrics.vencidos, 100, "vencidos = overdue 100");
  assert.equal(summary.mrr, 499, "MRR active = 499");
  assert.equal(summary.invoiceCounts.total, 3, "A tem 3 faturas");
  assertNoLeak(r, "summary A");
});

// 2) summary do tenant B é DIFERENTE (MRR past_due ainda conta).
await check("2 · SaaS summary do tenant B isolado (MRR past_due conta; 1 fatura)", async () => {
  const r = await get("/billing/summary", "b");
  assert.equal(r.status, 200);
  const summary = (r.json as { summary: { tenantId: string; mrr: number; invoiceCounts: { total: number } } }).summary;
  assert.equal(summary.tenantId, TENANT_B);
  assert.equal(summary.invoiceCounts.total, 1, "B só vê a própria fatura");
  assert.equal(summary.mrr, 499, "past_due ainda conta para MRR");
});

// 3) invoices do tenant A: só faturas de A (3), nunca de B.
await check("3 · SaaS invoices: tenant A vê só as próprias (3), nenhuma de B", async () => {
  const r = await get("/billing/invoices", "a");
  assert.equal(r.status, 200);
  const body = r.json as { invoices: Array<{ id: string }>; total: number };
  const ids = body.invoices.map((i) => i.id);
  assert.equal(body.invoices.length, 3, `A deve ter 3 faturas, teve ${body.invoices.length}`);
  assert(!ids.includes("inv-b-open"), "A NUNCA pode ver fatura de B");
  assertNoLeak(r, "invoices A");
});

// 4) filtro de status + paginação.
await check("4 · SaaS invoices filtro status=paid + paginação", async () => {
  const r = await get("/billing/invoices?status=paid&limit=1&offset=0", "a");
  assert.equal(r.status, 200);
  const body = r.json as { invoices: Array<{ id: string; status: string; hasSettlementEvidence: boolean }>; total: number };
  assert.equal(body.invoices.length, 1);
  assert.equal(body.invoices[0].status, "paid");
  assert.equal(body.invoices[0].hasSettlementEvidence, true);
  assert.equal(body.total, 1, "total filtrado = 1 paga");
});

// 5) getInvoice da PRÓPRIA fatura: detalhe sanitizado (ref externa mascarada).
await check("5 · SaaS getInvoice própria: detalhe + ref externa MASCARADA", async () => {
  const r = await get("/billing/invoices/inv-a-paid", "a");
  assert.equal(r.status, 200);
  const invoice = (r.json as { invoice: { id: string; lines: unknown[]; externalRefs: Array<{ externalObjectId: string }> } }).invoice;
  assert.equal(invoice.id, "inv-a-paid");
  assert.equal(invoice.lines.length, 1, "tem 1 linha");
  assert(invoice.externalRefs.length === 1, "tem 1 ref externa");
  assert(!invoice.externalRefs[0].externalObjectId.includes("SECRET"), "id externo deve sair mascarado");
  assertNoLeak(r, "getInvoice A");
});

// 6) ISOLAMENTO: tenant A tentando ler fatura de B => 404 (nunca dados de B).
await check("6 · ISOLAMENTO: A lê fatura de B => 404, nunca dados de B", async () => {
  const r = await get("/billing/invoices/inv-b-open", "a");
  assert.equal(r.status, 404, `status=${r.status}`);
  assert.equal((r.json as { error: string }).error, "BILLING_INVOICE_NOT_FOUND");
  assert(!r.text.includes("999"), "NUNCA vaza o valor da fatura de B");
  assert(!r.text.includes(TENANT_B), "NUNCA vaza o tenant de B");
});

// 7) subscription do tenant A.
await check("7 · SaaS subscription do tenant A (active, conta p/ MRR)", async () => {
  const r = await get("/billing/subscription", "a");
  assert.equal(r.status, 200);
  const sub = (r.json as { subscription: { id: string; status: string; countsForMrr: boolean } }).subscription;
  assert.equal(sub.id, "sub-a");
  assert.equal(sub.status, "active");
  assert.equal(sub.countsForMrr, true);
});

// 8) sem auth => rejeitado (401), nunca dados.
await check("8 · SaaS sem auth => 401, sem dados", async () => {
  const r = await get("/billing/summary");
  assert.equal(r.status, 401, `status=${r.status}`);
  assert.equal((r.json as { ok: boolean }).ok, false);
});

// 9) checkout: tenant dono + GATED (CHECKOUT_DISABLED) + ZERO rede.
await check("9 · checkout: tenant dono + gated (CHECKOUT_DISABLED) + zero rede", async () => {
  const r = await post("/billing/invoices/inv-a-paid/payments/checkout", {}, "a");
  assert.equal(r.status, 400, `status=${r.status}`);
  assert.equal((r.json as { error: string }).error, "CHECKOUT_DISABLED");
  assert.equal(fetchCalled, false, "checkout gated NUNCA pode chamar fetch");
  assertNoLeak(r, "checkout gated");
});

// 10) checkout em fatura de OUTRO tenant => 404 (resolveCheckoutTarget usa read-model).
await check("10 · checkout em fatura de outro tenant => 404", async () => {
  const r = await post("/billing/invoices/inv-b-open/payments/checkout", {}, "a");
  assert.equal(r.status, 404, `status=${r.status}`);
  assert.equal((r.json as { error: string }).error, "BILLING_INVOICE_NOT_FOUND");
  assert.equal(fetchCalled, false);
});

// 11) checkout rejeita campo proibido no body (REQUEST_FIELD_FORBIDDEN).
await check("11 · checkout rejeita body com campo proibido (sem approval/actor do body)", async () => {
  const r = await post("/billing/invoices/inv-a-paid/payments/checkout", { approvalId: "x", billingAccountId: "y" }, "a");
  assert.equal(r.status, 400);
  assert.equal((r.json as { error: string }).error, "REQUEST_FIELD_FORBIDDEN");
});

// 12) pix => awaiting_btg_enablement, fatura própria validada.
await check("12 · pix => awaiting_btg_enablement (capability-detection)", async () => {
  const r = await post("/billing/invoices/inv-a-paid/payments/pix", {}, "a");
  assert.equal(r.status, 409, `status=${r.status}`);
  assert.equal((r.json as { error: string }).error, "awaiting_btg_enablement");
  assert.equal((r.json as { capability: string }).capability, "pix_dynamic");
  assert.equal(fetchCalled, false, "BTG capability NUNCA chama fetch");
});

// 13) link => awaiting_btg_enablement.
await check("13 · link => awaiting_btg_enablement (capability-detection)", async () => {
  const r = await post("/billing/invoices/inv-a-paid/payments/link", {}, "a");
  assert.equal(r.status, 409);
  assert.equal((r.json as { error: string }).error, "awaiting_btg_enablement");
  assert.equal((r.json as { capability: string }).capability, "payment_link");
});

// 14) pix em fatura de OUTRO tenant => 404 (ownership via read-model).
await check("14 · pix em fatura de outro tenant => 404", async () => {
  const r = await post("/billing/invoices/inv-b-open/payments/pix", {}, "a");
  assert.equal(r.status, 404);
  assert.equal((r.json as { error: string }).error, "BILLING_INVOICE_NOT_FOUND");
});

// 15) Console operations exige SUPER_ADMIN_ROOMIX: tenant comum => 403.
await check("15 · Console operations: tenant comum => 403 (EXECUTION_FORBIDDEN)", async () => {
  const r = await get("/internal/billing/operations", "a");
  assert.equal(r.status, 403, `status=${r.status}`);
  assert.equal((r.json as { error: string }).error, "EXECUTION_FORBIDDEN");
});

// 16) Console operations com superadmin => lista (2 operações).
await check("16 · Console operations com superadmin => lista sanitizada", async () => {
  const r = await get("/internal/billing/operations", "sa");
  assert.equal(r.status, 200, `status=${r.status}`);
  const ops = (r.json as { operations: Array<{ id: string; state: string }> }).operations;
  assert(ops.length >= 2, `deve listar >= 2 operações, listou ${ops.length}`);
  assertNoLeak(r, "operations");
});

// 17) Console divergences com superadmin => só a divergência (failed_final).
await check("17 · Console divergences => só estados de falha/recovery", async () => {
  const r = await get("/internal/billing/divergences", "sa");
  assert.equal(r.status, 200);
  const divs = (r.json as { divergences: Array<{ operationId: string; state: string }> }).divergences;
  assert.equal(divs.length, 1, `deve haver 1 divergência, houve ${divs.length}`);
  assert.equal(divs[0].operationId, "bpop-div");
  assert.equal(divs[0].state, "external_failed_final");
});

// 18) Console divergences exige superadmin: tenant comum => 403.
await check("18 · Console divergences: tenant comum => 403", async () => {
  const r = await get("/internal/billing/divergences", "a");
  assert.equal(r.status, 403);
});

// 19) Console reconcile com superadmin => relatório sanitizado, sem rede.
await check("19 · Console reconcile (superadmin): relatório detect-only sem rede", async () => {
  const r = await post("/internal/billing/reconcile", { targets: [], allowRemoteFetch: false }, "sa");
  assert.equal(r.status, 200, `status=${r.status}`);
  const body = r.json as { ok: boolean; inSync: boolean; provider: string };
  assert.equal(body.ok, true);
  assert.equal(body.provider, "stripe");
  assert.equal(fetchCalled, false, "reconcile sem rede");
});

// 20) Console reconcile exige superadmin: tenant comum => 403.
await check("20 · Console reconcile: tenant comum => 403", async () => {
  const r = await post("/internal/billing/reconcile", { targets: [] }, "a");
  assert.equal(r.status, 403);
});

// 21) Console reconcile rejeita campo proibido (REQUEST_FIELD_FORBIDDEN).
await check("21 · Console reconcile rejeita campo proibido no body", async () => {
  const r = await post("/internal/billing/reconcile", { targets: [], secretKey: "x" }, "sa");
  assert.equal(r.status, 400);
  assert.equal((r.json as { error: string }).error, "REQUEST_FIELD_FORBIDDEN");
});

// 22) cliente NUNCA marca paid: não existe rota que mude status; getInvoice de A
// continua 'open' nas faturas abertas (read-only confirmado por ausência de mutação).
await check("22 · cliente NUNCA marca paid (read-only; estado inalterado)", async () => {
  const before = await get("/billing/invoices/inv-a-open", "a");
  assert.equal((before.json as { invoice: { status: string } }).invoice.status, "open");
  // bate em todas as rotas de pagamento; nenhuma pode liquidar.
  await post("/billing/invoices/inv-a-open/payments/checkout", {}, "a");
  await post("/billing/invoices/inv-a-open/payments/pix", {}, "a");
  await post("/billing/invoices/inv-a-open/payments/link", {}, "a");
  const after = await get("/billing/invoices/inv-a-open", "a");
  assert.equal((after.json as { invoice: { status: string } }).invoice.status, "open", "status NÃO pode mudar");
});

// 23) zero Domínio B no código de PRODUÇÃO novo do incremento (grep de código real).
// Escaneia só os arquivos que SHIPam (read-models + registrador). O próprio smoke é
// teste, não código de produção, e cita os tokens proibidos como DADO (lista do
// detector). Os tokens são montados por join para não auto-casarem nem aqui.
await check("23 · zero Domínio B no código de produção novo do incremento I5", () => {
  const forbidden = [
    ["payment", "records"].join("_"),
    ["payment", "gateway", "connections"].join("_"),
    ["payment", "webhook", "events"].join("_"),
    ["mercado", "pago"].join("_"),
    ["mercado", "pago"].join(""),
    "infinitepay",
    ["roomix", "direct"].join("_"),
  ];
  const productionFiles = [
    path.join(ROOT, "server", "billing", "billingReadModels.ts"),
    path.join(ROOT, "server", "billing", "http", "registerBillingRoutes.ts"),
  ];
  for (const f of productionFiles) {
    const code = fs
      .readFileSync(f, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, " ")
      .replace(/\/\/.*$/gm, " ")
      .toLowerCase();
    for (const token of forbidden) {
      assert(!code.includes(token), `${path.basename(f)} referencia (em código) o Domínio B: ${token}`);
    }
  }
});

// 24) guard global de fetch nunca foi disparado em NENHUM check.
await check("24 · guard de rede: fetch NUNCA foi chamado em todo o smoke", () => {
  assert.equal(fetchCalled, false, "nenhuma rota pode tocar a rede neste incremento");
});

// ---------------------------------------------------------------------------
// Encerramento
// ---------------------------------------------------------------------------

await close();
globalThis.fetch = originalFetch;
try {
  db.close();
} catch {
  /* ignore */
}
removeTempDb();

const total = passed + failures;
if (failures > 0) {
  console.error(`\n[billing:routes] ${failures}/${total} falharam.`);
  process.exit(1);
}
console.log(`\n[billing:routes] ${passed}/${total} passaram — Incremento I5 (read-models + rotas) verde.`);
