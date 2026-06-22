// Smoke OFFLINE — Stripe Production Delivery (006) I2 — Domínio A (assinatura Roomix).
//
// PROVA o REGISTRADOR DE ROTA de produção (registerStripeBillingRoutes) num app
// Express MÍNIMO e ISOLADO, exercendo o pipeline real do Express via loopback
// efêmero (127.0.0.1, porta 0). SEM REDE STRIPE, SEM CHAVE REAL, SEM SEGREDO.
//
// Defesa de rede: um GUARD GLOBAL substitui globalThis.fetch por uma função que
// FALHA se chamada. A verificação de assinatura do webhook usa um constructEvent
// STUB injetado (HMAC-free; offline). Os serviços (checkout/portal/reconcile)
// recebem fetch stub que TAMBÉM falha o teste se chamado quando os gates estão
// desligados — provando "0 chamada Stripe" sob ausência de flags/approval.
//
// Auth/RBAC sintéticos: um authMiddleware injetado lê um header de teste
// (x-smoke-role) e popula req.security com um AuthContext mínimo; o authorizer
// padrão (superadminAuthorizer) decide 403 vs. permitido a partir de req.security
// (NUNCA do body). Sem o header de superadmin => 403 EXECUTION_FORBIDDEN.
//
// Cada verificação é rotulada. Imprime X/N e sai 0 só se TODAS passarem.
//
// Rodar: `npx tsx scripts/stripe-prod-routes-smoke.ts`.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { fileURLToPath } from "node:url";
import { AddressInfo } from "node:net";
import express from "express";

// --- DB temporário ÚNICO por pid (configurado ANTES de qualquer import de DB) --
// O I2 não exige SQLite (stores são in-memory aqui), mas reservamos o caminho e
// limpamos no fim para higiene caso algum import transitivo toque o provider.
const ROOT = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const TMP_DB_REL = `./data/_006_i2_smoke_${process.pid}.sqlite`;
const TMP_DB_ABS = path.resolve(ROOT, "data", `_006_i2_smoke_${process.pid}.sqlite`);
const TMP_DB_SIDECARS = [TMP_DB_ABS, `${TMP_DB_ABS}-wal`, `${TMP_DB_ABS}-shm`, `${TMP_DB_ABS}-journal`];

const removeTempDb = (): void => {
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

// --- GUARD GLOBAL de rede: nenhum fetch real pode ocorrer neste smoke ---------
const originalFetch = globalThis.fetch;
(globalThis as { fetch: typeof fetch }).fetch = (() => {
  throw new Error("GLOBAL FETCH FORBIDDEN IN SMOKE (use injected stub)");
}) as unknown as typeof fetch;

import {
  registerStripeBillingRoutes,
  type RegisterStripeBillingRoutesDeps,
} from "../server/billing/stripe/http/registerStripeBillingRoutes.ts";
import { createStripeReconciliationService } from "../server/billing/stripe/stripeReconciliationService.ts";
import { createStripeCheckoutService } from "../server/billing/stripe/stripeCheckoutService.ts";
import { createStripeCustomerPortalService } from "../server/billing/stripe/stripeCustomerPortalService.ts";
import {
  loadStripeConfig,
  type StripeConfigEnv,
} from "../server/billing/stripe/stripeConfig.ts";
import type { StripeConstructEventFn } from "../server/billing/stripe/stripeWebhook.ts";
import type {
  LocalInvoiceResolver,
  ResolvedLocalInvoice,
} from "../server/billing/stripe/stripeEvents.ts";
import {
  transitionToPaid,
  type InvoiceStatus,
  type PaymentEvidence,
} from "../server/billing/invoiceState.ts";
import type {
  BillingExternalEventsStore,
  BillingExternalEventRecord,
  RecordEventResult,
} from "../server/db/billingExternalEventsRepository.ts";
import type {
  BillingExternalProvider,
  BillingExternalEnvironment,
  BillingExternalRefsStore,
  BillingExternalRefRecord,
} from "../server/db/billingExternalRefsRepository.ts";
import type { AuthContext } from "../server/security.ts";
import type { ApplyInvoicePaidFn } from "../server/billing/stripe/stripeWebhook.ts";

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

// Segredos sintéticos — JAMAIS reais. Só rotulam a config; nunca saem do processo.
const TEST_SECRET_KEY = "sk_test_006_i2_routes_smoke_local_synthetic";
const TEST_WEBHOOK_SECRET = "whsec_test_006_i2_routes_smoke_local";

const PROVIDER: BillingExternalProvider = "stripe";
const ENVIRONMENT: BillingExternalEnvironment = "sandbox";

const NOW_SEC = 1_750_000_000;

// Env base: sandbox pronto, mas TODAS as flags de produção/escrita FALSE.
// Os gates dos serviços (checkout/portal/reconcile remoto) ficam fechados =>
// nenhuma chamada Stripe é possível.
const baseEnv = (over: Partial<StripeConfigEnv> = {}): StripeConfigEnv => ({
  STRIPE_ENABLED: "true",
  STRIPE_MODE: "sandbox",
  STRIPE_SECRET_KEY: TEST_SECRET_KEY,
  STRIPE_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
  STRIPE_API_VERSION: "2024-06-20",
  STRIPE_SANDBOX_WRITE_ENABLED: "false",
  STRIPE_SANDBOX_SMOKE_ENABLED: "false",
  STRIPE_CHECKOUT_ENABLED: "false",
  STRIPE_PORTAL_ENABLED: "false",
  STRIPE_LIVE_WRITES_ENABLED: "false",
  STRIPE_TEST_WRITES_ENABLED: "false",
  STRIPE_SUCCESS_URL: "https://app.roomix.test/billing/success",
  STRIPE_CANCEL_URL: "https://app.roomix.test/billing/cancel",
  STRIPE_PORTAL_RETURN_URL: "https://app.roomix.test/billing/portal-return",
  STRIPE_WEBHOOK_TOLERANCE_SECONDS: "300",
  ...over,
});

const CONFIG = loadStripeConfig(baseEnv());

// ---------------------------------------------------------------------------
// fetch STUB que FALHA: prova que NENHUM serviço atinge a rede sob os gates
// fechados. Se algum serviço chamar fetch, o smoke falha imediatamente.
// ---------------------------------------------------------------------------

let stubFetchCalls = 0;
const failingStubFetch = (() => {
  stubFetchCalls += 1;
  throw new Error("STUB FETCH CALLED — a Stripe estaria sendo chamada (gate falhou)");
}) as unknown as typeof fetch;

// ---------------------------------------------------------------------------
// constructEvent STUB (offline, HMAC-free): valida assinatura sintética e parseia
// o corpo BRUTO recebido. PROVA que o webhook recebe o raw intacto ANTES de
// qualquer express.json global: se o JSON global tivesse re-serializado o corpo,
// o JSON.parse abaixo ainda funcionaria, mas o MARCADOR de assinatura sintética
// (header = sha-like derivado do tamanho do corpo) só confere sobre os bytes
// exatos. Aqui a validação é puramente local — sem SDK, sem rede.
// ---------------------------------------------------------------------------

let constructEventCalls = 0;

/** Header de assinatura sintético determinístico a partir do corpo BRUTO. */
const syntheticSignature = (raw: Buffer | string): string => {
  const buf = typeof raw === "string" ? Buffer.from(raw, "utf8") : raw;
  // Marca dependente dos BYTES exatos: tamanho + primeiro/último byte. Se o corpo
  // for re-serializado (espaços/ordem mudados), a marca diverge => "inválida".
  return `t=${NOW_SEC},v1=len${buf.length}.b0_${buf[0] ?? 0}.bn_${buf[buf.length - 1] ?? 0}`;
};

const stubConstructEvent: StripeConstructEventFn = (rawBody, signature, secret) => {
  constructEventCalls += 1;
  if (secret !== TEST_WEBHOOK_SECRET) {
    throw new Error("STUB: webhook secret mismatch");
  }
  const expected = syntheticSignature(rawBody);
  if (signature !== expected) {
    // Espelha o comportamento do SDK: assinatura inválida LANÇA (handler -> 400).
    throw new Error("STUB: invalid signature over raw bytes");
  }
  const text = typeof rawBody === "string" ? rawBody : rawBody.toString("utf8");
  return JSON.parse(text) as ReturnType<StripeConstructEventFn>;
};

// ---------------------------------------------------------------------------
// Store IN-MEMORY de eventos (dedup por external_event_id) — sem SQLite.
// ---------------------------------------------------------------------------

const createInMemoryEventsStore = (): {
  store: BillingExternalEventsStore;
  rows: () => BillingExternalEventRecord[];
} => {
  const byId = new Map<string, BillingExternalEventRecord>();
  const key = (provider: string, environment: string, id: string) => `${provider}:${environment}:${id}`;

  const store: BillingExternalEventsStore = {
    async recordEvent(input): Promise<RecordEventResult> {
      const env = input.environment ?? ENVIRONMENT;
      const k = key(input.provider, env, input.externalEventId);
      const existing = byId.get(k);
      if (existing) return { record: existing, created: false };
      const record: BillingExternalEventRecord = {
        id: k,
        provider: input.provider,
        environment: env,
        externalEventId: input.externalEventId,
        type: input.type,
        receivedAt: new Date().toISOString(),
        processingState: input.processingState ?? "received",
        externalRefMin: input.externalRefMin ?? null,
        payloadHash: input.payloadHash,
        sanitizedError: input.sanitizedError ?? null,
        createdAt: new Date().toISOString(),
      };
      byId.set(k, record);
      return { record, created: true };
    },
    async updateProcessingState(input): Promise<BillingExternalEventRecord | null> {
      const env = input.environment ?? ENVIRONMENT;
      const k = key(input.provider, env, input.externalEventId);
      const existing = byId.get(k);
      if (!existing) return null;
      const updated: BillingExternalEventRecord = {
        ...existing,
        processingState: input.processingState,
        externalRefMin: input.externalRefMin ?? existing.externalRefMin,
        sanitizedError: input.sanitizedError ?? existing.sanitizedError,
      };
      byId.set(k, updated);
      return updated;
    },
    async listUnresolved(): Promise<BillingExternalEventRecord[]> {
      return [...byId.values()].filter(
        (r) => r.processingState === "unresolved" || r.processingState === "failed",
      );
    },
  };

  return { store, rows: () => [...byId.values()] };
};

// ---------------------------------------------------------------------------
// Refs store IN-MEMORY mínimo (só o necessário p/ a reconciliação read-only).
// ---------------------------------------------------------------------------

const createInMemoryRefsStore = (): BillingExternalRefsStore => ({
  async upsertRef(): Promise<BillingExternalRefRecord> {
    throw new Error("upsertRef não deve ser chamado no smoke I2 (read-only)");
  },
  async findByExternal(): Promise<BillingExternalRefRecord | null> {
    return null; // sem ref => divergência de existência (não toca rede)
  },
  async findByInternal(): Promise<BillingExternalRefRecord[]> {
    return [];
  },
  async mapPlanToPrice() {
    return null;
  },
});

// applyInvoicePaid: delega a transição ao Domínio A (transitionToPaid). Conta as
// chamadas para provar que checkout.session.completed NÃO marca paga.
type ApplyCall = { internalInvoiceId: string; amountCents: number; status: InvoiceStatus };
const makeApplier = (fromStatus: InvoiceStatus, sink: ApplyCall[]): ApplyInvoicePaidFn => {
  let current = fromStatus;
  return async (input) => {
    if (current === "paid") {
      sink.push({ internalInvoiceId: input.internalInvoiceId, amountCents: input.amountCents, status: "paid" });
      return { applied: false, status: "paid" };
    }
    const next = transitionToPaid(current, input.evidence as PaymentEvidence);
    current = next.status;
    sink.push({ internalInvoiceId: input.internalInvoiceId, amountCents: input.amountCents, status: current });
    return { applied: true, status: current };
  };
};

// ---------------------------------------------------------------------------
// Auth/RBAC sintéticos: authMiddleware lê x-smoke-role e popula req.security.
// O authorizer padrão (superadminAuthorizer) decide 403 vs. permitido.
// ---------------------------------------------------------------------------

const SUPERADMIN_HEADER = "x-smoke-role";

const syntheticAuthContext = (role: string): AuthContext | undefined => {
  if (role !== "SUPER_ADMIN_ROOMIX") return undefined;
  return {
    actorUserId: "smoke-superadmin",
    securityRole: "SUPER_ADMIN_ROOMIX",
    tenantId: "tenant-smoke",
    organizationId: "org-smoke",
    workspaceId: "ws-smoke",
    role: "SUPER_ADMIN_ROOMIX",
    permissions: [],
    allowedPropertyIds: [],
    canAccessAllProperties: true,
    user: {} as AuthContext["user"],
  } as AuthContext;
};

// Middleware injetado: traduz o header sintético em req.security. Em produção,
// este é o middleware real `buildAuthContext`. NUNCA lê role do body.
const syntheticAuthMiddleware = (req: unknown, _res: unknown, next: () => void): void => {
  const r = req as { headers: Record<string, unknown>; security?: AuthContext };
  const headerRole = String(r.headers[SUPERADMIN_HEADER] ?? "");
  const ctx = syntheticAuthContext(headerRole);
  if (ctx) r.security = ctx;
  next();
};

// ---------------------------------------------------------------------------
// Resolver de vínculo local: conhece a invoice "in_paid_ok" (valor 29900).
// ---------------------------------------------------------------------------

const resolveLocalInvoice: LocalInvoiceResolver = async (id) => {
  if (id === "in_paid_ok") {
    const r: ResolvedLocalInvoice = {
      internalInvoiceId: "binv-paid-ok",
      internalStatus: "open",
      expectedAmountCents: 29900,
    };
    return r;
  }
  return null;
};

// ---------------------------------------------------------------------------
// Monta o app Express ISOLADO com o registrador I2 + um express.json() GLOBAL
// DEPOIS (prova que o webhook raw chega intacto e que o JSON global não o afeta).
// ---------------------------------------------------------------------------

const eventsRows: Array<() => BillingExternalEventRecord[]> = [];
const paidSink: ApplyCall[] = [];

const buildApp = (): {
  app: express.Express;
  eventsStore: BillingExternalEventsStore;
  rows: () => BillingExternalEventRecord[];
} => {
  const app = express();
  const { store: eventsStore, rows } = createInMemoryEventsStore();
  eventsRows.push(rows);

  const checkoutService = createStripeCheckoutService({
    config: CONFIG,
    refsStore: createInMemoryRefsStore(),
    planPriceMapStore: {
      async getMapping() {
        return null;
      },
      async upsertMapping() {
        throw new Error("não usado no smoke I2");
      },
      async setValidationStatus() {
        throw new Error("não usado no smoke I2");
      },
    } as never,
    fetchImpl: failingStubFetch,
  });

  const customerPortalService = createStripeCustomerPortalService({
    config: CONFIG,
    fetchImpl: failingStubFetch,
  });

  const reconciliationService = createStripeReconciliationService({
    config: CONFIG,
    refsStore: createInMemoryRefsStore(),
    fetchImpl: failingStubFetch,
  });

  const deps: RegisterStripeBillingRoutesDeps = {
    rawBodyMiddleware: () => express.raw({ type: "application/json" }),
    jsonBodyMiddleware: () => express.json({ limit: "8kb" }),
    authMiddleware: syntheticAuthMiddleware,
    config: CONFIG,
    webhook: {
      eventsStore,
      resolveLocalInvoice,
      applyInvoicePaid: makeApplier("open", paidSink),
      constructEvent: stubConstructEvent,
    },
    checkoutService,
    customerPortalService,
    reconciliationService,
  };

  // (a) registra as rotas I2 (webhook raw + internas) ANTES do express.json global.
  registerStripeBillingRoutes(app, deps);

  // (b) express.json() GLOBAL — DEPOIS. Afeta SÓ as demais rotas, nunca o webhook.
  app.use(express.json());

  // Rota não-Stripe que ecoa o JSON parseado (prova parser global ativo).
  app.post("/nao-stripe", (req, res) => {
    res.status(200).json({ ok: true, echo: req.body });
  });

  return { app, eventsStore, rows };
};

// ---------------------------------------------------------------------------
// Cliente HTTP loopback (127.0.0.1, porta efêmera). Sem rede externa.
// ---------------------------------------------------------------------------

type HttpResponse = { status: number; json: unknown; text: string };

const startServer = (app: express.Express): Promise<{ port: number; close: () => Promise<void> }> =>
  new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port;
      resolve({
        port,
        close: () => new Promise<void>((res) => server.close(() => res())),
      });
    });
  });

const request = (
  port: number,
  method: "POST" | "GET",
  routePath: string,
  body: Buffer | null,
  headers: Record<string, string>,
): Promise<HttpResponse> =>
  new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: routePath,
        method,
        headers: {
          ...(body ? { "Content-Type": "application/json", "Content-Length": body.length } : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(Buffer.from(c)));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json: unknown = null;
          try {
            json = JSON.parse(text);
          } catch {
            /* corpo pode não ser JSON */
          }
          resolve({ status: res.statusCode ?? 0, json, text });
        });
      },
    );
    req.on("error", reject);
    if (body) req.end(body);
    else req.end();
  });

const postJson = (
  port: number,
  routePath: string,
  payload: unknown,
  headers: Record<string, string> = {},
): Promise<HttpResponse> =>
  request(port, "POST", routePath, Buffer.from(JSON.stringify(payload), "utf8"), headers);

const postRaw = (
  port: number,
  routePath: string,
  body: Buffer,
  headers: Record<string, string>,
): Promise<HttpResponse> => request(port, "POST", routePath, body, headers);

const getJson = (port: number, routePath: string, headers: Record<string, string> = {}): Promise<HttpResponse> =>
  request(port, "GET", routePath, null, headers);

const SUPERADMIN = { [SUPERADMIN_HEADER]: "SUPER_ADMIN_ROOMIX" };

const WEBHOOK_PATH = "/webhooks/stripe";
const CHECKOUT_PATH = "/internal/billing/stripe/checkout-session";
const PORTAL_PATH = "/internal/billing/stripe/customer-portal";
const RECONCILE_PATH = "/internal/billing/stripe/reconcile";
const STATUS_PATH = "/internal/billing/stripe/status";

// Fixtures sintéticas (sem PII, sem token).
const subscriptionEvent = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "evt_routes_sub_001",
  type: "customer.subscription.updated",
  livemode: false,
  created: NOW_SEC,
  data: { object: { id: "sub_routes_001", status: "active", customer: "cus_routes_001" } },
  ...over,
});

const checkoutCompletedEvent = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "evt_routes_checkout_001",
  type: "checkout.session.completed",
  livemode: false,
  created: NOW_SEC,
  data: {
    object: {
      id: "cs_routes_001",
      mode: "subscription",
      status: "complete",
      subscription: "sub_routes_001",
      customer: "cus_routes_001",
      // valores presentes de propósito: o handler NÃO pode marcar paga por isto.
      amount_total: 29900,
      currency: "brl",
    },
  },
  ...over,
});

const signedRaw = (payloadObject: Record<string, unknown>): { body: Buffer; headers: Record<string, string> } => {
  const body = Buffer.from(JSON.stringify(payloadObject), "utf8");
  return { body, headers: { "Stripe-Signature": syntheticSignature(body) } };
};

// ===========================================================================
// Execução
// ===========================================================================

const { app, rows } = buildApp();
const srv = await startServer(app);

// (1) POST /webhooks/stripe recebe RAW body intacto e valida assinatura (stub)
//     ANTES do express.json global.
await check("01 · webhook recebe RAW body intacto e valida assinatura ANTES do express.json global", async () => {
  const before = constructEventCalls;
  const { body, headers } = signedRaw(subscriptionEvent({ id: "evt_routes_raw_001" }));
  const res = await postRaw(srv.port, WEBHOOK_PATH, body, headers);
  assert.equal(res.status, 200, "assinatura válida sobre bytes exatos deve ser aceita (200)");
  assert.equal((res.json as { result: string }).result, "processed");
  assert.equal(constructEventCalls, before + 1, "constructEvent (stub) é invocado sobre o raw");
});

// (2) o express.json NÃO afeta o /webhooks/stripe (assinatura ainda confere).
await check("02 · express.json global NÃO afeta o webhook (assinatura sobre raw ainda confere)", async () => {
  const { body, headers } = signedRaw(subscriptionEvent({ id: "evt_routes_jsonsafe_001" }));
  const res = await postRaw(srv.port, WEBHOOK_PATH, body, headers);
  assert.equal(res.status, 200, "se o JSON global re-serializasse o corpo, a assinatura quebraria");
  assert.equal((res.json as { result: string }).result, "processed");
  // E a rota /nao-stripe continua parseando JSON (parser global ativo p/ outras rotas).
  const echo = await postJson(srv.port, "/nao-stripe", { order: "ok" });
  assert.deepEqual((echo.json as { echo: unknown }).echo, { order: "ok" }, "parser global ativo p/ demais rotas");
});

// (3) checkout-session exige SUPER_ADMIN_ROOMIX (sem header => 403).
await check("03 · checkout-session sem SUPER_ADMIN_ROOMIX -> 403", async () => {
  const res = await postJson(srv.port, CHECKOUT_PATH, {
    billingAccountId: "ba_1",
    externalCustomerId: "cus_1",
    planCode: "pro",
  });
  assert.equal(res.status, 403, "sem superadmin deve ser 403");
  assert.equal((res.json as { error: string }).error, "EXECUTION_FORBIDDEN");
});

// (4) customer-portal exige SUPER_ADMIN_ROOMIX (sem header => 403).
await check("04 · customer-portal sem SUPER_ADMIN_ROOMIX -> 403", async () => {
  const res = await postJson(srv.port, PORTAL_PATH, { externalCustomerId: "cus_1", tenantId: "t_1" });
  assert.equal(res.status, 403, "sem superadmin deve ser 403");
  assert.equal((res.json as { error: string }).error, "EXECUTION_FORBIDDEN");
});

// (5) reconcile exige SUPER_ADMIN_ROOMIX (sem header => 403).
await check("05 · reconcile sem SUPER_ADMIN_ROOMIX -> 403", async () => {
  const res = await postJson(srv.port, RECONCILE_PATH, { targets: [] });
  assert.equal(res.status, 403, "sem superadmin deve ser 403");
  assert.equal((res.json as { error: string }).error, "EXECUTION_FORBIDDEN");
});

// (6) gates: COM superadmin mas SEM flags/approval -> erro sanitizado e 0 chamada Stripe.
await check("06 · gates: superadmin sem flags/approval -> erro sanitizado e ZERO chamada Stripe", async () => {
  const stubBefore = stubFetchCalls;
  // checkout: gate CHECKOUT_DISABLED (flags off) OU APPROVAL_REQUIRED (sem resolver).
  const checkout = await postJson(
    srv.port,
    CHECKOUT_PATH,
    { billingAccountId: "ba_1", externalCustomerId: "cus_1", planCode: "pro" },
    SUPERADMIN,
  );
  assert.equal(checkout.status, 400, "gate fechado deve ser 400");
  const checkoutBody = checkout.json as { ok: boolean; error: string };
  assert.equal(checkoutBody.ok, false);
  assert.match(checkoutBody.error, /^(CHECKOUT_DISABLED|APPROVAL_REQUIRED)$/, "código de gate sanitizado");

  // portal: gate PORTAL_DISABLED (flags off).
  const portal = await postJson(
    srv.port,
    PORTAL_PATH,
    { externalCustomerId: "cus_1", tenantId: "t_1" },
    SUPERADMIN,
  );
  assert.equal(portal.status, 400, "gate fechado deve ser 400");
  assert.equal((portal.json as { error: string }).error, "PORTAL_DISABLED");

  // reconcile remoto pedido mas sandbox-write/remote não atravessa rede: sem
  // snapshot externo e allowRemoteFetch=true exige sandbox pronto (está) mas o
  // provider read-only nunca é alcançado sem ref; aqui usamos allowRemoteFetch
  // FALSE (default do parser quando ausente) => 0 rede, relatório de divergência.
  const reconcile = await postJson(
    srv.port,
    RECONCILE_PATH,
    { targets: [] },
    SUPERADMIN,
  );
  assert.equal(reconcile.status, 200, "reconcile vazio é read-only e não toca rede");
  assert.equal((reconcile.json as { ok: boolean }).ok, true);

  assert.equal(stubFetchCalls, stubBefore, "NENHUMA chamada Stripe (fetch stub) sob gates fechados");
});

// (7) GET status retorna JSON SEM segredo (sem secret/whsec/sk_).
await check("07 · GET status retorna JSON SEM segredo (sem sk_/whsec/secret)", async () => {
  const res = await getJson(srv.port, STATUS_PATH, SUPERADMIN);
  assert.equal(res.status, 200);
  const body = res.json as Record<string, unknown>;
  assert.equal(body.ok, true);
  assert.equal(body.provider, "stripe");
  assert.equal(typeof body.connected, "boolean");
  // O dump textual da resposta não pode conter NENHUM segredo.
  const dump = res.text.toLowerCase();
  for (const needle of ["sk_test", "sk_live", "whsec", TEST_SECRET_KEY.toLowerCase(), TEST_WEBHOOK_SECRET.toLowerCase(), "secret"]) {
    assert(!dump.includes(needle), `status NÃO pode conter '${needle}'`);
  }
});

// (8) body malformado -> contrato sanitizado {ok:false,error} sem stack.
await check("08 · body malformado -> {ok:false,error} sanitizado, sem stack", async () => {
  // JSON inválido para a rota interna (express.json escopado falha -> bodyParserErrorHandler).
  const broken = Buffer.from("{ not valid json ", "utf8");
  const res = await postRaw(srv.port, CHECKOUT_PATH, broken, SUPERADMIN);
  assert.equal(res.status, 400, "JSON malformado deve ser 400");
  const body = res.json as { ok: boolean; error: string };
  assert.equal(body.ok, false);
  assert.equal(body.error, "REQUEST_BODY_INVALID", "contrato sanitizado");
  assert(!/stack|at Object|node_modules|\.ts:|\.js:/i.test(res.text), "NUNCA vaza stack/caminho");

  // Campo proibido no body -> REQUEST_FIELD_FORBIDDEN (actor/approval nunca do body).
  const forbidden = await postJson(
    srv.port,
    CHECKOUT_PATH,
    { billingAccountId: "ba_1", externalCustomerId: "cus_1", planCode: "pro", approvalId: "evil" },
    SUPERADMIN,
  );
  assert.equal(forbidden.status, 400);
  assert.equal((forbidden.json as { error: string }).error, "REQUEST_FIELD_FORBIDDEN");
});

// (9) checkout.session.completed via webhook NÃO marca invoice paid (só correlaciona).
await check("09 · checkout.session.completed NÃO marca invoice paid (só correlaciona)", async () => {
  const sinkBefore = paidSink.length;
  const { body, headers } = signedRaw(checkoutCompletedEvent());
  const res = await postRaw(srv.port, WEBHOOK_PATH, body, headers);
  assert.equal(res.status, 200);
  assert.equal((res.json as { result: string }).result, "processed");
  assert.equal((res.json as { code: string }).code, "CHECKOUT_SESSION_CORRELATED", "apenas correlação");
  assert.equal(paidSink.length, sinkBefore, "applyInvoicePaid NUNCA chamado por checkout.session.completed");
});

// (10) nenhum segredo/PII/payload em resposta/store (e assinatura inválida -> 400).
await check("10 · nenhum segredo/PII/payload em resposta/store; assinatura inválida -> 400", async () => {
  // (a) assinatura inválida (corpo adulterado após assinar) -> 400 sanitizado.
  const evt = subscriptionEvent({ id: "evt_routes_badsig_001" });
  const body = Buffer.from(JSON.stringify(evt), "utf8");
  const tampered = Buffer.concat([body, Buffer.from(" ", "utf8")]); // muda os bytes
  const res = await postRaw(srv.port, WEBHOOK_PATH, tampered, {
    "Stripe-Signature": syntheticSignature(body), // assinatura do corpo ORIGINAL
  });
  assert.equal(res.status, 400, "assinatura sobre bytes diferentes deve ser 400");
  assert.equal((res.json as { result: string }).result, "invalid_signature");

  // (b) o store de eventos não contém segredo/corpo bruto/marcador.
  const dump = JSON.stringify(rows());
  assert(!dump.includes(TEST_SECRET_KEY), "store NÃO pode conter a secret key");
  assert(!dump.includes(TEST_WEBHOOK_SECRET), "store NÃO pode conter o webhook secret");
  assert(!dump.toLowerCase().includes("authorization"), "store NÃO pode conter header de auth");
  for (const r of rows()) {
    assert.match(r.payloadHash, /^[0-9a-f]{64}$/, "payload_hash deve ser sha256 hex (não o corpo)");
  }
});

// (11) zero Domínio B nos arquivos NOVOS do I2 (grep estático dos fontes).
await check("11 · zero Domínio B nos arquivos novos do I2 (grep estático)", () => {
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
  const i2Files = [
    path.resolve(ROOT, "server/billing/stripe/http/registerStripeBillingRoutes.ts"),
    path.resolve(ROOT, "server/billing/stripe/stripeReconciliationService.ts"),
  ];
  for (const file of i2Files) {
    const src = fs.readFileSync(file, "utf8").toLowerCase();
    for (const token of forbidden) {
      assert(!src.includes(token), `${path.basename(file)} referencia Domínio B: ${token}`);
    }
  }
});

// ---------------------------------------------------------------------------
// Teardown
// ---------------------------------------------------------------------------

await srv.close();
removeTempDb();
(globalThis as { fetch: typeof fetch }).fetch = originalFetch;

const total = passed + failures;
if (failures > 0) {
  console.error(`\n[stripe:prod-routes] ${failures}/${total} verificação(ões) FALHARAM.`);
  process.exit(1);
}
console.log(
  `\n[stripe:prod-routes] Stripe Production Delivery (006) I2 — ${passed}/${total} verificações passaram ` +
    `(registrador de rota: webhook raw antes do JSON global, RBAC SUPER_ADMIN_ROOMIX, gates fechados sem rede, ` +
    `status sem segredo, body sanitizado, checkout.session.completed não marca paga, zero Domínio B).`,
);
process.exit(0);
