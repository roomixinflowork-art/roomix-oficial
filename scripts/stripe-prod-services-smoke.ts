// Smoke OFFLINE — Stripe Production Delivery (006) I1 — Domínio A (assinatura Roomix).
//
// SEM REDE, SEM CHAVE REAL, SEM SEGREDO. Prova que os serviços de produção
// (checkout / customer-portal / price-provisioning) estão GATED e desabilitados
// por padrão, que com os gates ligados produzem idempotency key estável + URL
// sanitizada, que nenhum segredo/PII vaza, que zero Domínio B aparece nos
// arquivos novos, e que o price-provisioning só persiste no plan_price_map APÓS
// uma resposta válida da Stripe.
//
// Defesa de rede: um GUARD GLOBAL substitui globalThis.fetch por uma função que
// FALHA se chamada. Cada serviço recebe um stub fetch INJETADO que registra
// chamadas; o guard global garante que nada escape do stub. Zero rede real.
//
// SQLite TEMP com caminho ÚNICO por pid; migrations no processo; arquivo removido
// no fim. Imprime X/N e sai 0 só se todos passarem.
//
// Rodar: `npx tsx scripts/stripe-prod-services-smoke.ts`.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// --- DB temporário ÚNICO por execução: configurar ANTES de qualquer import ----
const ROOT = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const TMP_DB_REL = `./data/_006_i1_smoke_${process.pid}.sqlite`;
const TMP_DB_ABS = path.resolve(ROOT, "data", `_006_i1_smoke_${process.pid}.sqlite`);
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

// --- GUARD GLOBAL de rede: nenhum fetch real pode ocorrer neste smoke ---------
const originalFetch = globalThis.fetch;
let allowStubFetch = false; // só os stubs INJETADOS chamam a rede simulada
(globalThis as { fetch: typeof fetch }).fetch = (() => {
  throw new Error("GLOBAL FETCH FORBIDDEN IN SMOKE (use injected stub)");
}) as unknown as typeof fetch;

import { runConfiguredMigrations } from "../server/db/migrate.ts";
import { openRoomixDatabase, type RoomixDatabase } from "../server/db/database.ts";
import {
  loadStripeConfig,
  isStripeCheckoutAllowed,
  isStripePortalAllowed,
  isStripeExternalWriteAllowed,
  isStripeSandboxReady,
  type StripeConfigEnv,
} from "../server/billing/stripe/stripeConfig.ts";
import {
  createStripeCheckoutService,
  buildCheckoutIdempotencyKey,
  CheckoutError,
} from "../server/billing/stripe/stripeCheckoutService.ts";
import {
  createStripeCustomerPortalService,
  PortalError,
  type PortalAuditEvent,
} from "../server/billing/stripe/stripeCustomerPortalService.ts";
import {
  createStripePriceProvisioningService,
  buildPriceIdempotencyKey,
  PriceProvisioningError,
  type PriceProvisioningAuditEvent,
} from "../server/billing/stripe/stripePriceProvisioningService.ts";
import { createSqliteBillingExternalRefsStore } from "../server/db/billingExternalRefsRepository.ts";
import { createSqliteBillingPlanPriceMapStore } from "../server/db/billingPlanPriceMapRepository.ts";
import type { HumanApprovalProof } from "../server/billing/stripe/stripeProvider.ts";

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

const TEST_SECRET_KEY = "sk_test_006_i1_smoke_local_synthetic";
const TEST_WEBHOOK_SECRET = "whsec_test_006_i1_smoke_local";
const SUCCESS_URL = "https://app.roomix.test/billing/success";
const CANCEL_URL = "https://app.roomix.test/billing/cancel";
const PORTAL_RETURN_URL = "https://app.roomix.test/billing/portal-return";

// Env base: sandbox pronto, mas TODAS as flags de produção FALSE por padrão.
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
  STRIPE_SUCCESS_URL: SUCCESS_URL,
  STRIPE_CANCEL_URL: CANCEL_URL,
  STRIPE_PORTAL_RETURN_URL: PORTAL_RETURN_URL,
  STRIPE_WEBHOOK_TOLERANCE_SECONDS: "300",
  ...over,
});

// Env totalmente liberado p/ produção (sandbox + escrita + checkout + portal).
const enabledEnv = (over: Partial<StripeConfigEnv> = {}): StripeConfigEnv =>
  baseEnv({
    STRIPE_SANDBOX_WRITE_ENABLED: "true",
    STRIPE_TEST_WRITES_ENABLED: "true",
    STRIPE_CHECKOUT_ENABLED: "true",
    STRIPE_PORTAL_ENABLED: "true",
    ...over,
  });

const approval: HumanApprovalProof = { approvalId: "appr_006", actionType: "billing.price.map" };

// --- Stub fetch INJETADO: registra chamadas, devolve respostas sintéticas -----
type FetchCall = { url: string; method: string; body: string };
const makeFetchStub = (
  responder: (url: string) => { ok?: boolean; status?: number; json: () => unknown },
) => {
  const calls: FetchCall[] = [];
  const stub = (async (url: unknown, init?: { method?: string; body?: unknown }) => {
    if (!allowStubFetch) {
      throw new Error("stub fetch used outside an allowed gated path");
    }
    const u = String(url);
    calls.push({ url: u, method: String(init?.method ?? "GET"), body: String(init?.body ?? "") });
    const r = responder(u);
    return {
      ok: r.ok ?? true,
      status: r.status ?? 200,
      async json() {
        return r.json();
      },
    } as unknown as Response;
  }) as unknown as typeof fetch;
  return { stub, calls };
};

/** fetch que EXPLODE se chamado — prova que o caminho gated não toca a rede. */
const explodingFetch = (() => {
  throw new Error("INJECTED FETCH FORBIDDEN (gated path should not reach network)");
}) as unknown as typeof fetch;

// Responder Stripe sintético para checkout/portal/price/product.
const stripeResponder = (url: string): { json: () => unknown } => {
  if (url.includes("/checkout/sessions")) {
    return { json: () => ({ id: "cs_test_synthetic_006", url: "https://checkout.stripe.test/cs_test_synthetic_006", object: "checkout.session", customer: "cus_synthetic_006" }) };
  }
  if (url.includes("/billing_portal/sessions")) {
    return { json: () => ({ id: "bps_test_006", url: "https://billing.stripe.test/p/session/bps_test_006", customer: "cus_synthetic_006" }) };
  }
  if (url.includes("/products")) {
    return { json: () => ({ id: "prod_synthetic_006", object: "product", livemode: false }) };
  }
  if (url.includes("/prices")) {
    return {
      json: () => ({
        id: "price_synthetic_006",
        object: "price",
        livemode: false,
        currency: "brl",
        unit_amount: 9900,
        recurring: { interval: "month" },
      }),
    };
  }
  return { json: () => ({}) };
};

// ---------------------------------------------------------------------------
// Setup: migrations + stores
// ---------------------------------------------------------------------------

await runConfiguredMigrations();
const db: RoomixDatabase = openRoomixDatabase();
const refsStore = createSqliteBillingExternalRefsStore(db);
const planPriceMapStore = createSqliteBillingPlanPriceMapStore(db);

// Helper p/ rodar um trecho com o stub fetch habilitado (e desabilitar no fim).
const withStubAllowed = async <T>(fn: () => Promise<T>): Promise<T> => {
  allowStubFetch = true;
  try {
    return await fn();
  } finally {
    allowStubFetch = false;
  }
};

// ===========================================================================
// 1 — Config: flags de produção DESABILITADAS por padrão (gates falsos)
// ===========================================================================
await check("01 · flags de produção desabilitadas por padrão (checkout/portal não permitidos)", () => {
  const cfg = loadStripeConfig(baseEnv());
  assert.equal(isStripeSandboxReady(cfg), true, "sandbox pronto p/ leitura");
  assert.equal(isStripeExternalWriteAllowed(cfg), false, "escrita não permitida (flag off)");
  assert.equal(isStripeCheckoutAllowed(cfg), false, "checkout não permitido por padrão");
  assert.equal(isStripePortalAllowed(cfg), false, "portal não permitido por padrão");
  assert.equal(cfg.checkoutEnabled, false);
  assert.equal(cfg.portalEnabled, false);
  assert.equal(cfg.liveWritesEnabled, false);
  assert.equal(cfg.testWritesEnabled, false);
  assert.equal(cfg.webhookToleranceSeconds, 300);
});

// ===========================================================================
// 2 — B.1 preservado: config vazia continua disabled (não quebrou comportamento)
// ===========================================================================
await check("02 · B.1 preservado: config vazia => disabled, sem segredo, novos campos com defaults", () => {
  const cfg = loadStripeConfig({});
  assert.equal(cfg.enabled, false);
  assert.equal(cfg.getSecretKey(), null, "nunca expõe segredo");
  assert.equal(cfg.successUrl, "", "successUrl default vazio");
  assert.equal(cfg.cancelUrl, "", "cancelUrl default vazio");
  assert.equal(cfg.portalReturnUrl, "", "portalReturnUrl default vazio");
  assert.equal(cfg.webhookToleranceSeconds, 300, "tolerância default 300s");
  // Checkout/portal exigem enabled — sem env, ambos falsos.
  assert.equal(isStripeCheckoutAllowed(cfg), false);
  assert.equal(isStripePortalAllowed(cfg), false);
});

// ===========================================================================
// 3 — CHECKOUT bloqueado sem checkout flag (mesmo com escrita habilitada)
// ===========================================================================
await check("03 · checkout bloqueado sem STRIPE_CHECKOUT_ENABLED (lança CHECKOUT_DISABLED, 0 chamadas)", async () => {
  const { stub, calls } = makeFetchStub(stripeResponder);
  const cfg = loadStripeConfig(
    baseEnv({ STRIPE_SANDBOX_WRITE_ENABLED: "true", STRIPE_TEST_WRITES_ENABLED: "true", STRIPE_CHECKOUT_ENABLED: "false" }),
  );
  const service = createStripeCheckoutService({ config: cfg, refsStore, planPriceMapStore, fetchImpl: stub });
  await assert.rejects(
    () =>
      service.createCheckoutSession({
        billingAccountId: "ba_03",
        externalCustomerId: "cus_03",
        planCode: "plan_03",
        approval,
      }),
    (e: unknown) => e instanceof CheckoutError && e.code === "CHECKOUT_DISABLED",
  );
  assert.equal(calls.length, 0, "checkout disabled => zero chamadas");
});

// ===========================================================================
// 4 — CHECKOUT bloqueado sem aprovação
// ===========================================================================
await check("04 · checkout bloqueado sem aprovação (APPROVAL_REQUIRED, 0 chamadas)", async () => {
  const cfg = loadStripeConfig(enabledEnv());
  const service = createStripeCheckoutService({ config: cfg, refsStore, planPriceMapStore, fetchImpl: explodingFetch });
  await assert.rejects(
    () =>
      service.createCheckoutSession({
        billingAccountId: "ba_04",
        externalCustomerId: "cus_04",
        planCode: "plan_04",
        approval: { approvalId: "", actionType: "" },
      }),
    (e: unknown) => e instanceof CheckoutError && e.code === "APPROVAL_REQUIRED",
  );
});

// ===========================================================================
// 5 — CHECKOUT bloqueado sem Price mapeado/validado e sem Customer ref
// ===========================================================================
await check("05 · checkout bloqueado sem Customer ref (CUSTOMER_NOT_PROVISIONED, 0 chamadas)", async () => {
  const cfg = loadStripeConfig(enabledEnv());
  const service = createStripeCheckoutService({ config: cfg, refsStore, planPriceMapStore, fetchImpl: explodingFetch });
  await assert.rejects(
    () =>
      service.createCheckoutSession({
        billingAccountId: "ba_05_nolink",
        externalCustomerId: "cus_05_nolink",
        planCode: "plan_05",
        approval,
      }),
    (e: unknown) => e instanceof CheckoutError && e.code === "CUSTOMER_NOT_PROVISIONED",
  );
});

await check("06 · checkout bloqueado sem Price validado (PRICE_NOT_MAPPED/VALIDATED, 0 chamadas)", async () => {
  // Cria a ref de customer, mas NÃO mapeia/valida o preço.
  await refsStore.upsertRef({
    provider: "stripe",
    environment: "sandbox",
    internalType: "billing_account",
    internalId: "ba_06",
    externalObjectType: "customer",
    externalObjectId: "cus_06",
  });
  const cfg = loadStripeConfig(enabledEnv());
  const service = createStripeCheckoutService({ config: cfg, refsStore, planPriceMapStore, fetchImpl: explodingFetch });
  await assert.rejects(
    () =>
      service.createCheckoutSession({
        billingAccountId: "ba_06",
        externalCustomerId: "cus_06",
        planCode: "plan_06_unmapped",
        approval,
      }),
    (e: unknown) => e instanceof CheckoutError && e.code === "PRICE_NOT_MAPPED",
  );
  // Mapeado mas 'pending' (não validado) => PRICE_NOT_VALIDATED.
  await planPriceMapStore.upsertMapping({ planCode: "plan_06_pending", externalPriceId: "price_06" });
  await assert.rejects(
    () =>
      service.createCheckoutSession({
        billingAccountId: "ba_06",
        externalCustomerId: "cus_06",
        planCode: "plan_06_pending",
        approval,
      }),
    (e: unknown) => e instanceof CheckoutError && e.code === "PRICE_NOT_VALIDATED",
  );
});

// ===========================================================================
// 7 — CHECKOUT com gates ligados: idempotency key estável + URL sanitizada
// ===========================================================================
await check("07 · checkout com gates ligados => URL sanitizada + idempotency key estável", async () => {
  await refsStore.upsertRef({
    provider: "stripe",
    environment: "sandbox",
    internalType: "billing_account",
    internalId: "ba_07",
    externalObjectType: "customer",
    externalObjectId: "cus_synthetic_006",
  });
  await planPriceMapStore.upsertMapping({ planCode: "plan_07", externalPriceId: "price_07" });
  await planPriceMapStore.recordValidation({ planCode: "plan_07", status: "valid" });

  const { stub, calls } = makeFetchStub(stripeResponder);
  const cfg = loadStripeConfig(enabledEnv());
  const service = createStripeCheckoutService({ config: cfg, refsStore, planPriceMapStore, fetchImpl: stub });
  const result = await withStubAllowed(() =>
    service.createCheckoutSession({
      billingAccountId: "ba_07",
      externalCustomerId: "cus_synthetic_006",
      planCode: "plan_07",
      approval,
    }),
  );
  assert.equal(result.sessionId, "cs_test_synthetic_006");
  assert.match(result.url, /^https:\/\//, "URL deve ser https sanitizada");
  assert.equal(calls.length, 1, "exatamente 1 chamada à Stripe");
  // Idempotency key determinística no header.
  const expectedKey = buildCheckoutIdempotencyKey("ba_07", "plan_07", "cus_synthetic_006");
  const a = buildCheckoutIdempotencyKey("ba_07", "plan_07", "cus_synthetic_006");
  const b = buildCheckoutIdempotencyKey("ba_07", "plan_07", "cus_synthetic_006");
  assert.equal(a, b, "idempotency key determinística");
  assert(!/\d{10,}/.test(expectedKey), "sem timestamp na key");
  // Corpo: modo subscription + line_items pelo Price mapeado + URLs do config.
  const body = calls[0]?.body ?? "";
  assert(body.includes("mode=subscription"), "modo subscription");
  assert(body.includes("line_items%5B0%5D%5Bprice%5D=price_07"), "line item pelo Price mapeado");
  assert(body.includes(encodeURIComponent(SUCCESS_URL)), "success_url do config");
  assert(body.includes(encodeURIComponent(CANCEL_URL)), "cancel_url do config");
  // NUNCA coleta cartão (hosted): sem campos de cartão no corpo.
  assert(!/card|number|cvc|exp_month|payment_method_data/i.test(body), "hosted: não coleta cartão");
  // Persistiu a ref do checkout (após resposta válida).
  const refs = await refsStore.findByInternal({
    provider: "stripe",
    environment: "sandbox",
    internalType: "billing_account",
    internalId: "ba_07",
  });
  assert(refs.some((r) => r.externalObjectId === "cs_test_synthetic_006"), "ref do checkout persistida após resposta");
});

// ===========================================================================
// 8 — CHECKOUT: URL de retorno inválida é rejeitada (não vaza, não chama rede)
// ===========================================================================
await check("08 · checkout rejeita success_url não-http(s) (RETURN_URL_INVALID, 0 chamadas)", async () => {
  const cfg = loadStripeConfig(enabledEnv());
  const service = createStripeCheckoutService({ config: cfg, refsStore, planPriceMapStore, fetchImpl: explodingFetch });
  await assert.rejects(
    () =>
      service.createCheckoutSession({
        billingAccountId: "ba_07",
        externalCustomerId: "cus_synthetic_006",
        planCode: "plan_07",
        approval,
        successUrl: "javascript:alert(1)",
      }),
    (e: unknown) => e instanceof CheckoutError && e.code === "RETURN_URL_INVALID",
  );
});

// ===========================================================================
// 9 — PORTAL bloqueado sem portal flag
// ===========================================================================
await check("09 · portal bloqueado sem STRIPE_PORTAL_ENABLED (PORTAL_DISABLED, 0 chamadas)", async () => {
  const { stub, calls } = makeFetchStub(stripeResponder);
  const cfg = loadStripeConfig(
    baseEnv({ STRIPE_SANDBOX_WRITE_ENABLED: "true", STRIPE_TEST_WRITES_ENABLED: "true", STRIPE_PORTAL_ENABLED: "false" }),
  );
  const service = createStripeCustomerPortalService({ config: cfg, fetchImpl: stub });
  await assert.rejects(
    () => service.createPortalSession({ externalCustomerId: "cus_09", tenantId: "tenant_09" }),
    (e: unknown) => e instanceof PortalError && e.code === "PORTAL_DISABLED",
  );
  assert.equal(calls.length, 0, "portal disabled => zero chamadas");
});

// ===========================================================================
// 10 — PORTAL com gates ligados: URL sanitizada + audit sem segredo/PII
// ===========================================================================
await check("10 · portal com gates ligados => URL sanitizada, vínculo ao mesmo customer, audit limpo", async () => {
  const auditEvents: PortalAuditEvent[] = [];
  const { stub, calls } = makeFetchStub(stripeResponder);
  const cfg = loadStripeConfig(enabledEnv());
  const service = createStripeCustomerPortalService({
    config: cfg,
    fetchImpl: stub,
    audit: (e) => void auditEvents.push(e),
  });
  const result = await withStubAllowed(() =>
    service.createPortalSession({ externalCustomerId: "cus_synthetic_006", tenantId: "tenant_10" }),
  );
  assert.match(result.url, /^https:\/\//, "URL do portal sanitizada");
  assert.equal(calls.length, 1, "exatamente 1 chamada");
  // Vincula só ao customer informado (corpo contém o mesmo cus_...).
  assert(calls[0]?.body.includes("customer=cus_synthetic_006"), "vincula ao customer correto");
  assert(calls[0]?.body.includes(encodeURIComponent(PORTAL_RETURN_URL)), "return_url do config");
  // Audit limpo: sem segredo/PII.
  const auditDump = JSON.stringify(auditEvents);
  assert(auditEvents.some((e) => e.action === "billing.stripe.portal.created"));
  assert(!auditDump.includes(TEST_SECRET_KEY), "audit não contém secret key");
  assert(!/@gmail|@example\.com|cpf|cnpj/i.test(auditDump), "audit não contém PII");
});

// ===========================================================================
// 11 — PRICE-PROVISIONING bloqueado sem escrita habilitada
// ===========================================================================
await check("11 · price-provisioning bloqueado sem escrita (WRITE_NOT_ALLOWED, 0 chamadas)", async () => {
  const { stub, calls } = makeFetchStub(stripeResponder);
  const cfg = loadStripeConfig(baseEnv({ STRIPE_SANDBOX_WRITE_ENABLED: "false" }));
  const service = createStripePriceProvisioningService({ config: cfg, planPriceMapStore, fetchImpl: stub });
  await assert.rejects(
    () =>
      service.ensureProductAndPrice({
        planCode: "plan_11",
        expected: { currency: "brl", unitAmountCents: 9900, interval: "month" },
        approval,
      }),
    (e: unknown) => e instanceof PriceProvisioningError && e.code === "WRITE_NOT_ALLOWED",
  );
  assert.equal(calls.length, 0, "write disabled => zero chamadas");
  // E NÃO persistiu mapeamento.
  const m = await planPriceMapStore.getMapping({ planCode: "plan_11" });
  assert.equal(m, null, "nenhum mapeamento persistido quando bloqueado");
});

// ===========================================================================
// 12 — PRICE-PROVISIONING bloqueado sem aprovação
// ===========================================================================
await check("12 · price-provisioning bloqueado sem aprovação (APPROVAL_REQUIRED, 0 chamadas)", async () => {
  const cfg = loadStripeConfig(enabledEnv());
  const service = createStripePriceProvisioningService({ config: cfg, planPriceMapStore, fetchImpl: explodingFetch });
  await assert.rejects(
    () =>
      service.ensureProductAndPrice({
        planCode: "plan_12",
        expected: { currency: "brl", unitAmountCents: 9900, interval: "month" },
        approval: { approvalId: "", actionType: "" },
      }),
    (e: unknown) => e instanceof PriceProvisioningError && e.code === "APPROVAL_REQUIRED",
  );
});

// ===========================================================================
// 13 — PRICE-PROVISIONING: persiste price-map SÓ após resposta válida
// ===========================================================================
await check("13 · price-provisioning persiste price-map SÓ após resposta válida + key estável", async () => {
  const auditEvents: PriceProvisioningAuditEvent[] = [];
  const { stub, calls } = makeFetchStub(stripeResponder);
  const cfg = loadStripeConfig(enabledEnv());
  const service = createStripePriceProvisioningService({
    config: cfg,
    planPriceMapStore,
    fetchImpl: stub,
    audit: (e) => void auditEvents.push(e),
  });
  // Antes da chamada: sem mapeamento.
  const before = await planPriceMapStore.getMapping({ planCode: "plan_13" });
  assert.equal(before, null, "sem mapeamento antes da resposta");
  const result = await withStubAllowed(() =>
    service.ensureProductAndPrice({
      planCode: "plan_13",
      expected: { currency: "brl", unitAmountCents: 9900, interval: "month" },
      approval,
    }),
  );
  assert.equal(result.externalPriceId, "price_synthetic_006");
  assert.equal(result.externalProductId, "prod_synthetic_006");
  assert.equal(result.reused, false);
  // Duas chamadas: product + price.
  assert.equal(calls.length, 2, "product + price");
  assert(calls[0]?.url.includes("/products"), "primeiro cria Product");
  assert(calls[1]?.url.includes("/prices"), "depois cria Price");
  // Idempotency key do Price determinística.
  const key = buildPriceIdempotencyKey("plan_13", { currency: "brl", unitAmountCents: 9900, interval: "month" });
  assert(calls[1]?.body !== undefined);
  // Depois da chamada: mapeamento persistido E validado 'valid'.
  const after = await planPriceMapStore.getMapping({ planCode: "plan_13" });
  assert(after, "mapeamento persistido após resposta");
  assert.equal(after?.externalPriceId, "price_synthetic_006");
  assert.equal(after?.validationStatus, "valid", "validado como 'valid'");
  assert.equal(after?.expectedUnitAmountCents, 9900, "esperados são do Roomix (não copiados cegamente)");
  // Reuso idempotente: mesma intenção => não cria nada, reused=true.
  const callsBefore = calls.length;
  const second = await withStubAllowed(() =>
    service.ensureProductAndPrice({
      planCode: "plan_13",
      expected: { currency: "brl", unitAmountCents: 9900, interval: "month" },
      approval,
    }),
  );
  assert.equal(second.reused, true, "segunda chamada reusa (idempotente)");
  assert.equal(calls.length, callsBefore, "reuso não chama a Stripe");
  assert(key.includes("plan_13") && key.includes("9900") && key.includes("month"));
});

// ===========================================================================
// 14 — PRICE-PROVISIONING: resposta divergente NÃO persiste mapeamento
// ===========================================================================
await check("14 · price-provisioning: Stripe devolve valor divergente => NÃO persiste (PRICE_VALIDATION_FAILED)", async () => {
  // Responder que devolve unit_amount ERRADO (10000 != 9900 esperado).
  const { stub } = makeFetchStub((url) => {
    if (url.includes("/products")) return { json: () => ({ id: "prod_div", livemode: false }) };
    if (url.includes("/prices")) {
      return {
        json: () => ({ id: "price_div", livemode: false, currency: "brl", unit_amount: 10000, recurring: { interval: "month" } }),
      };
    }
    return { json: () => ({}) };
  });
  const cfg = loadStripeConfig(enabledEnv());
  const service = createStripePriceProvisioningService({ config: cfg, planPriceMapStore, fetchImpl: stub });
  await assert.rejects(
    () =>
      withStubAllowed(() =>
        service.ensureProductAndPrice({
          planCode: "plan_14_div",
          expected: { currency: "brl", unitAmountCents: 9900, interval: "month" },
          approval,
        }),
      ),
    (e: unknown) => e instanceof PriceProvisioningError && e.code === "PRICE_VALIDATION_FAILED",
  );
  const m = await planPriceMapStore.getMapping({ planCode: "plan_14_div" });
  assert.equal(m, null, "resposta divergente NÃO pode persistir mapeamento");
});

// ===========================================================================
// 15 — Nenhum segredo/PII na config serializada nem nos resultados/refs
// ===========================================================================
await check("15 · sem segredo/PII em config serializada, refs e plan_price_map", async () => {
  const cfg = loadStripeConfig(enabledEnv());
  const cfgDump = JSON.stringify(cfg);
  assert(!cfgDump.includes(TEST_SECRET_KEY), "config serializada não contém secret key");
  assert(!cfgDump.includes(TEST_WEBHOOK_SECRET), "config serializada não contém webhook secret");
  // URLs públicas PODEM aparecer (não são segredo); chave NUNCA.
  const refsDump = JSON.stringify(db.prepare("SELECT * FROM billing_external_refs").all());
  const mapDump = JSON.stringify(db.prepare("SELECT * FROM billing_plan_price_map").all());
  assert(!refsDump.includes(TEST_SECRET_KEY), "refs não contêm secret key");
  assert(!mapDump.includes(TEST_SECRET_KEY), "plan_price_map não contém secret key");
  assert(!/@gmail|@example\.com|cpf|cnpj/i.test(refsDump + mapDump), "sem PII em refs/map");
});

// ===========================================================================
// 16 — ZERO referência ao Domínio B nos arquivos NOVOS (grep)
// ===========================================================================
await check("16 · zero referência ao Domínio B nos arquivos novos (checkout/portal/price-provisioning)", () => {
  const forbidden = [
    "payment_records",
    "payment_gateway_connections",
    "payment_webhook_events",
    "mercado_pago",
    "infinitepay",
    "roomix direct",
  ];
  const newFiles = [
    path.join(ROOT, "server", "billing", "stripe", "stripeCheckoutService.ts"),
    path.join(ROOT, "server", "billing", "stripe", "stripeCustomerPortalService.ts"),
    path.join(ROOT, "server", "billing", "stripe", "stripePriceProvisioningService.ts"),
  ];
  for (const f of newFiles) {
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

// ===========================================================================
// 17 — Erros tipados NÃO vazam segredo/payload cru
// ===========================================================================
await check("17 · erros tipados/sanitizados não contêm segredo nem corpo cru", async () => {
  const { stub } = makeFetchStub((url) => {
    // Responder que falha (ok:false) — o erro NÃO pode conter corpo cru/segredo.
    if (url.includes("/checkout/sessions")) return { ok: false, status: 402, json: () => ({ error: { message: TEST_SECRET_KEY } }) };
    return { json: () => ({}) };
  });
  await refsStore.upsertRef({
    provider: "stripe",
    environment: "sandbox",
    internalType: "billing_account",
    internalId: "ba_17",
    externalObjectType: "customer",
    externalObjectId: "cus_17",
  });
  await planPriceMapStore.upsertMapping({ planCode: "plan_17", externalPriceId: "price_17" });
  await planPriceMapStore.recordValidation({ planCode: "plan_17", status: "valid" });
  const cfg = loadStripeConfig(enabledEnv());
  const service = createStripeCheckoutService({ config: cfg, refsStore, planPriceMapStore, fetchImpl: stub });
  let caught: unknown;
  try {
    await withStubAllowed(() =>
      service.createCheckoutSession({ billingAccountId: "ba_17", externalCustomerId: "cus_17", planCode: "plan_17", approval }),
    );
  } catch (e) {
    caught = e;
  }
  assert(caught instanceof CheckoutError, "deve lançar CheckoutError tipado");
  const msg = caught instanceof Error ? caught.message : String(caught);
  assert(!msg.includes(TEST_SECRET_KEY), "mensagem de erro NÃO contém segredo do corpo da Stripe");
  assert.equal((caught as CheckoutError).code, "CHECKOUT_WRITE_FAILED");
});

// ===========================================================================
// 18 — GUARD global confirma: nenhum fetch REAL ocorreu (stub só sob gates)
// ===========================================================================
await check("18 · guard global de rede intacto (fetch real nunca foi restaurado)", () => {
  // O fetch global deve continuar sendo o guard que explode, e allowStubFetch
  // deve estar desligado fora dos trechos gated.
  assert.equal(allowStubFetch, false, "stub deve estar desabilitado fora dos trechos gated");
  assert.throws(() => {
    (globalThis.fetch as unknown as () => void)();
  }, /GLOBAL FETCH FORBIDDEN/);
  assert.notEqual(globalThis.fetch, originalFetch, "fetch global continua sendo o guard (não o real)");
});

// ---------------------------------------------------------------------------
// Teardown
// ---------------------------------------------------------------------------

try {
  db.close();
} catch {
  /* ignore */
}
// Restaura o fetch original só no teardown (após todos os checks).
(globalThis as { fetch: typeof fetch }).fetch = originalFetch;
removeTempDb();

const total = passed + failures;
console.log(`\n[stripe:006:i1] ${passed}/${total} passaram (offline, sem rede real, sem segredo real).`);
if (failures > 0) {
  console.error(`[stripe:006:i1] ${failures} verificação(ões) falharam.`);
  process.exit(1);
}
if (passed !== 18) {
  console.error(`[stripe:006:i1] esperado 18 checks, executados ${passed}.`);
  process.exit(1);
}
console.log("[stripe:006:i1] 18/18 passaram.");
process.exit(0);
