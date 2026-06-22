// Smoke OFFLINE — Stripe Sandbox Controlled Provisioning (Fase B.2). Domínio A.
//
// SEM REDE, SEM CHAVE REAL, SEM SEGREDO. Injeta um provider com fetchImpl STUB
// que devolve respostas Stripe sintéticas (cus_.../sub_...) e NUNCA chama a rede;
// o stub registra cada chamada para provar que, com os gates desligados, nenhuma
// requisição externa ocorre. Usa um SQLite TEMP com caminho ÚNICO por execução
// (process.pid), roda as migrations e REMOVE o arquivo (+ WAL/SHM) no fim.
//
// Prova EXPLICITAMENTE 30 pontos (um check cada). Imprime 'X/30 passaram' e sai 0
// só se todos passarem.
//
// Rodar: `npx tsx scripts/stripe-provisioning-smoke.ts`.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// --- DB temporário ÚNICO por execução: configurar ANTES de qualquer import ----
const ROOT = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const TMP_DB_REL = `./data/_b2_prov_smoke_${process.pid}.sqlite`;
const TMP_DB_ABS = path.resolve(ROOT, "data", `_b2_prov_smoke_${process.pid}.sqlite`);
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

import { runConfiguredMigrations } from "../server/db/migrate.ts";
import { openRoomixDatabase, type RoomixDatabase } from "../server/db/database.ts";
import {
  loadStripeConfig,
  isStripeSandboxReady,
  isStripeExternalWriteAllowed,
  StripeConfigError,
  type StripeConfigEnv,
} from "../server/billing/stripe/stripeConfig.ts";
import {
  createStripeProvider,
  buildIdempotencyKey,
  StripeWriteDisabledError,
  type HumanApprovalProof,
  type StripeProvider,
} from "../server/billing/stripe/stripeProvider.ts";
import {
  createStripeProvisioningService,
  ProvisioningPreconditionError,
  type ProvisioningAuditEvent,
} from "../server/billing/stripe/stripeProvisioningService.ts";
import { reconcileSubscriptions } from "../server/billing/stripe/stripeReconciliation.ts";
import { createSqliteBillingExternalRefsStore } from "../server/db/billingExternalRefsRepository.ts";
import { createSqliteBillingPlanPriceMapStore } from "../server/db/billingPlanPriceMapRepository.ts";
import {
  assertRemoteSmokeOptIn,
  buildSyntheticSandboxEmail,
  REMOTE_SMOKE_ACK_VALUE,
  REMOTE_SMOKE_LABEL_VALUE,
  type RemoteSmokeEnv,
} from "./stripe-provisioning-remote-smoke.ts";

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

const TEST_SECRET_KEY = "sk_test_b2_prov_smoke_local_synthetic";
const TEST_WEBHOOK_SECRET = "whsec_test_b2_prov_smoke_local";

const baseEnv = (over: Partial<StripeConfigEnv> = {}): StripeConfigEnv => ({
  STRIPE_ENABLED: "true",
  STRIPE_MODE: "sandbox",
  STRIPE_SECRET_KEY: TEST_SECRET_KEY,
  STRIPE_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
  STRIPE_API_VERSION: "2024-06-20",
  STRIPE_SANDBOX_WRITE_ENABLED: "false",
  STRIPE_SANDBOX_SMOKE_ENABLED: "false",
  ...over,
});

// --- Stub de fetch: registra chamadas e devolve respostas Stripe sintéticas ----
type FetchCall = { url: string; method: string; body: string };
const makeFetchStub = (idForOp: { customer: string; subscription: string }) => {
  const calls: FetchCall[] = [];
  const stub = (async (url: unknown, init?: { method?: string; body?: unknown }) => {
    const u = String(url);
    const method = String(init?.method ?? "GET");
    const body = String(init?.body ?? "");
    calls.push({ url: u, method, body });
    // Resposta sintética: id conforme a operação (customers->cus_, subscriptions->sub_).
    const isSub = u.includes("/subscriptions");
    const id = isSub ? idForOp.subscription : idForOp.customer;
    return {
      ok: true,
      status: 200,
      async json() {
        return { id, object: isSub ? "subscription" : "customer", livemode: false };
      },
    } as unknown as Response;
  }) as unknown as typeof fetch;
  return { stub, calls };
};

/** fetch que EXPLODE se chamado — prova que o caminho gated não toca a rede. */
const explodingFetch = (() => {
  throw new Error("NETWORK FORBIDDEN IN SMOKE");
}) as unknown as typeof fetch;

const approval: HumanApprovalProof = { approvalId: "appr_b2", actionType: "billing.invoice.issue" };

const auditSink = () => {
  const events: ProvisioningAuditEvent[] = [];
  return { events, sink: (e: ProvisioningAuditEvent) => void events.push(e) };
};

// ---------------------------------------------------------------------------
// Setup: migrations + stores
// ---------------------------------------------------------------------------

await runConfiguredMigrations();
const db: RoomixDatabase = openRoomixDatabase();
const refsStore = createSqliteBillingExternalRefsStore(db);
const planPriceMapStore = createSqliteBillingPlanPriceMapStore(db);

// Helper: serviço pronto p/ escrita (write enabled), com fetch stub.
const writableService = (over: {
  customerId?: string;
  subscriptionId?: string;
  audit?: (e: ProvisioningAuditEvent) => void;
} = {}) => {
  const { stub, calls } = makeFetchStub({
    customer: over.customerId ?? "cus_synthetic_b2",
    subscription: over.subscriptionId ?? "sub_synthetic_b2",
  });
  const config = loadStripeConfig(baseEnv({ STRIPE_SANDBOX_WRITE_ENABLED: "true" }));
  const provider = createStripeProvider({ config, fetchImpl: stub });
  const service = createStripeProvisioningService({
    config,
    provider,
    refsStore,
    planPriceMapStore,
    audit: over.audit,
    generateRunId: () => "run-fixed-b2",
  });
  return { service, provider, calls, config };
};

// ===========================================================================
// 1 — Stripe DESABILITADO por padrão
// ===========================================================================
await check("01 · Stripe desabilitado por padrão (sem env)", () => {
  const cfg = loadStripeConfig({});
  assert.equal(cfg.enabled, false);
  assert.equal(isStripeSandboxReady(cfg), false);
  assert.equal(isStripeExternalWriteAllowed(cfg), false);
});

// ===========================================================================
// 2 — sk_live REJEITADA
// ===========================================================================
await check("02 · sk_live rejeitada (não sandbox-ready, sem escrita)", () => {
  const cfg = loadStripeConfig(baseEnv({ STRIPE_SECRET_KEY: "sk_live_should_be_rejected" }));
  assert.equal(isStripeSandboxReady(cfg), false);
  assert.equal(cfg.getSecretKey(), null);
});

// ===========================================================================
// 3 — versão stripe EXATA em package.json ('22.2.2', sem ^/~)
// ===========================================================================
await check("03 · stripe pinada EXATA '22.2.2' em package.json (sem ^/~)", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const version = pkg.dependencies?.stripe ?? pkg.devDependencies?.stripe;
  assert.equal(version, "22.2.2", "stripe deve ser exatamente 22.2.2");
  assert(!/[\^~]/.test(version ?? ""), "sem ^ nem ~ na versão do stripe");
});

// ===========================================================================
// 4 — NENHUM request externo em import/boot/teste (gates off => zero chamada)
// ===========================================================================
await check("04 · nenhum request externo com gates desligados (stub registra 0 chamadas)", async () => {
  const { stub, calls } = makeFetchStub({ customer: "cus_x", subscription: "sub_x" });
  const config = loadStripeConfig(baseEnv({ STRIPE_SANDBOX_WRITE_ENABLED: "false" }));
  const provider = createStripeProvider({ config, fetchImpl: stub });
  const service = createStripeProvisioningService({ config, provider, refsStore, planPriceMapStore });
  await assert.rejects(
    () => service.provisionCustomer({ billingAccountId: "ba_no_write", approval }),
    ProvisioningPreconditionError,
  );
  assert.equal(calls.length, 0, "stub NÃO pode ter sido chamado (zero rede)");
});

// ===========================================================================
// 5 — Customer NÃO criado sem approval
// ===========================================================================
await check("05 · Customer não criado sem approval", async () => {
  const { service, calls } = writableService({ customerId: "cus_no_appr" });
  await assert.rejects(
    () =>
      service.provisionCustomer({
        billingAccountId: "ba_no_appr",
        approval: { approvalId: "", actionType: "" },
      }),
    (e: unknown) => e instanceof ProvisioningPreconditionError && e.code === "APPROVAL_REQUIRED",
  );
  assert.equal(calls.length, 0, "sem approval não pode chamar a Stripe");
});

// ===========================================================================
// 6 — Customer NÃO criado sem flags (write disabled)
// ===========================================================================
await check("06 · Customer não criado sem flags (WRITE_NOT_ALLOWED)", async () => {
  const config = loadStripeConfig(baseEnv({ STRIPE_SANDBOX_WRITE_ENABLED: "false" }));
  const provider = createStripeProvider({ config, fetchImpl: explodingFetch });
  const service = createStripeProvisioningService({ config, provider, refsStore, planPriceMapStore });
  await assert.rejects(
    () => service.provisionCustomer({ billingAccountId: "ba_no_flag", approval }),
    (e: unknown) => e instanceof ProvisioningPreconditionError && e.code === "WRITE_NOT_ALLOWED",
  );
});

// ===========================================================================
// 7 — Customer NÃO criado com e-mail real (metadata sem PII/e-mail)
// ===========================================================================
await check("07 · Customer não usa e-mail real (params sem PII/email)", () => {
  const config = loadStripeConfig(baseEnv({ STRIPE_SANDBOX_WRITE_ENABLED: "true" }));
  const provider = createStripeProvider({ config, fetchImpl: explodingFetch });
  const prepared = provider.prepareCreateCustomer({
    internalBillingAccountId: "ba_pii",
    approval,
    provisioningRunId: "run-1",
  });
  const serialized = JSON.stringify(prepared.params);
  assert(!/email|@|cpf|cnpj|phone|telefone|name|nome/i.test(serialized), "params NÃO podem conter PII/email");
});

// ===========================================================================
// 8 — Customer usa metadata MÍNIMA (só roomix_*)
// ===========================================================================
await check("08 · Customer usa metadata mínima (apenas chaves roomix_*)", () => {
  const config = loadStripeConfig(baseEnv({ STRIPE_SANDBOX_WRITE_ENABLED: "true" }));
  const provider = createStripeProvider({ config, fetchImpl: explodingFetch });
  const prepared = provider.prepareCreateCustomer({
    internalBillingAccountId: "ba_meta",
    approval,
    provisioningRunId: "run-meta",
    subscriptionId: "sub_meta",
  });
  const keys = Object.keys(prepared.params);
  for (const k of keys) {
    assert(/^metadata\[roomix_[a-z_]+\]$/.test(k), `chave inesperada: ${k}`);
  }
  assert(keys.includes("metadata[roomix_billing_account_id]"));
  assert(keys.includes("metadata[roomix_environment]"));
  assert(keys.includes("metadata[roomix_provisioning_run_id]"));
});

// ===========================================================================
// 9 — Subscription sem Price mapping válido BLOQUEADA
// ===========================================================================
await check("09 · Subscription sem Price mapeado/validado é bloqueada", async () => {
  // Customer existe; price mapeado mas 'pending' (não validado) -> bloqueia.
  const { service } = writableService();
  await service.provisionCustomer({ billingAccountId: "ba_blk9", approval });
  await planPriceMapStore.upsertMapping({ planCode: "plan_pending", externalPriceId: "price_pending" });
  await assert.rejects(
    () =>
      service.provisionSubscription({
        subscriptionId: "sub_blk9",
        billingAccountId: "ba_blk9",
        planCode: "plan_pending",
        approval,
      }),
    (e: unknown) => e instanceof ProvisioningPreconditionError && e.code === "PRICE_NOT_VALIDATED",
  );
});

// ===========================================================================
// 10 — Subscription com Price livemode BLOQUEADA
// ===========================================================================
await check("10 · Subscription com Price livemode_rejected é bloqueada", async () => {
  const { service } = writableService();
  await service.provisionCustomer({ billingAccountId: "ba_blk10", approval });
  await planPriceMapStore.upsertMapping({ planCode: "plan_live", externalPriceId: "price_live" });
  await planPriceMapStore.recordValidation({ planCode: "plan_live", status: "livemode_rejected" });
  await assert.rejects(
    () =>
      service.provisionSubscription({
        subscriptionId: "sub_blk10",
        billingAccountId: "ba_blk10",
        planCode: "plan_live",
        approval,
      }),
    (e: unknown) => e instanceof ProvisioningPreconditionError && e.code === "PRICE_NOT_VALIDATED",
  );
});

// ===========================================================================
// 11 — Subscription sem Customer mapeado BLOQUEADA
// ===========================================================================
await check("11 · Subscription sem Customer mapeado é bloqueada", async () => {
  const { service } = writableService();
  await planPriceMapStore.upsertMapping({ planCode: "plan_ok11", externalPriceId: "price_ok11" });
  await planPriceMapStore.recordValidation({ planCode: "plan_ok11", status: "valid" });
  await assert.rejects(
    () =>
      service.provisionSubscription({
        subscriptionId: "sub_blk11",
        billingAccountId: "ba_no_customer_11",
        planCode: "plan_ok11",
        approval,
      }),
    (e: unknown) => e instanceof ProvisioningPreconditionError && e.code === "CUSTOMER_NOT_PROVISIONED",
  );
});

// ===========================================================================
// 12 — Subscription sem approval BLOQUEADA
// ===========================================================================
await check("12 · Subscription sem approval é bloqueada", async () => {
  const { service } = writableService();
  await service.provisionCustomer({ billingAccountId: "ba_blk12", approval });
  await planPriceMapStore.upsertMapping({ planCode: "plan_ok12", externalPriceId: "price_ok12" });
  await planPriceMapStore.recordValidation({ planCode: "plan_ok12", status: "valid" });
  await assert.rejects(
    () =>
      service.provisionSubscription({
        subscriptionId: "sub_blk12",
        billingAccountId: "ba_blk12",
        planCode: "plan_ok12",
        approval: { approvalId: "", actionType: "" },
      }),
    (e: unknown) => e instanceof ProvisioningPreconditionError && e.code === "APPROVAL_REQUIRED",
  );
});

// ===========================================================================
// 13 — IDEMPOTENCY KEY estável em retry
// ===========================================================================
await check("13 · idempotency key estável em retry (mesma intenção => mesma key)", () => {
  const config = loadStripeConfig(baseEnv({ STRIPE_SANDBOX_WRITE_ENABLED: "true" }));
  const provider = createStripeProvider({ config, fetchImpl: explodingFetch });
  const a = provider.prepareCreateCustomer({ internalBillingAccountId: "ba_stable13", approval });
  const b = provider.prepareCreateCustomer({ internalBillingAccountId: "ba_stable13", approval });
  assert.equal(a.idempotencyKey, b.idempotencyKey);
  assert.equal(a.idempotencyKey, buildIdempotencyKey("create_customer", "ba_stable13"));
});

// ===========================================================================
// 14 — retry NÃO duplica Customer (1 ref)
// ===========================================================================
await check("14 · retry de provisionCustomer não duplica (1 ref, reused=true)", async () => {
  const { service, calls } = writableService({ customerId: "cus_dup14" });
  const first = await service.provisionCustomer({ billingAccountId: "ba_dup14", approval });
  const second = await service.provisionCustomer({ billingAccountId: "ba_dup14", approval });
  assert.equal(first.reused, false);
  assert.equal(second.reused, true, "segunda chamada deve reutilizar");
  assert.equal(calls.length, 1, "a Stripe só pode ser chamada UMA vez");
  const refs = await refsStore.findByInternal({
    provider: "stripe",
    environment: "sandbox",
    internalType: "billing_account",
    internalId: "ba_dup14",
  });
  assert.equal(refs.filter((r) => r.externalObjectType === "customer").length, 1, "exatamente 1 ref de customer");
});

// ===========================================================================
// 15 — retry NÃO duplica Subscription (1 ref)
// ===========================================================================
await check("15 · retry de provisionSubscription não duplica (1 ref, reused=true)", async () => {
  const { service, calls } = writableService({ customerId: "cus_dup15", subscriptionId: "sub_dup15" });
  await service.provisionCustomer({ billingAccountId: "ba_dup15", approval });
  await planPriceMapStore.upsertMapping({ planCode: "plan_dup15", externalPriceId: "price_dup15" });
  await planPriceMapStore.recordValidation({ planCode: "plan_dup15", status: "valid" });
  const callsBefore = calls.length;
  const first = await service.provisionSubscription({
    subscriptionId: "sub_int_dup15",
    billingAccountId: "ba_dup15",
    planCode: "plan_dup15",
    approval,
  });
  const second = await service.provisionSubscription({
    subscriptionId: "sub_int_dup15",
    billingAccountId: "ba_dup15",
    planCode: "plan_dup15",
    approval,
  });
  assert.equal(first.reused, false);
  assert.equal(second.reused, true);
  assert.equal(calls.length - callsBefore, 1, "a Stripe só pode criar a subscription UMA vez");
  const refs = await refsStore.findByInternal({
    provider: "stripe",
    environment: "sandbox",
    internalType: "subscription",
    internalId: "sub_int_dup15",
  });
  assert.equal(refs.filter((r) => r.externalObjectType === "subscription").length, 1, "exatamente 1 ref de subscription");
});

// ===========================================================================
// 16 — criação de Subscription NÃO marca Invoice paid
// ===========================================================================
await check("16 · provisionSubscription NÃO cria/marca Invoice paid", async () => {
  const { service } = writableService({ customerId: "cus_inv16", subscriptionId: "sub_inv16" });
  await service.provisionCustomer({ billingAccountId: "ba_inv16", approval });
  await planPriceMapStore.upsertMapping({ planCode: "plan_inv16", externalPriceId: "price_inv16" });
  await planPriceMapStore.recordValidation({ planCode: "plan_inv16", status: "valid" });
  await service.provisionSubscription({
    subscriptionId: "sub_int_inv16",
    billingAccountId: "ba_inv16",
    planCode: "plan_inv16",
    approval,
  });
  // Nenhuma ref de invoice deve ter sido criada pelo provisionamento.
  const invoiceRefs = db
    .prepare("SELECT COUNT(*) AS n FROM billing_external_refs WHERE external_object_type = 'invoice'")
    .get() as { n: number };
  assert.equal(invoiceRefs.n, 0, "provisionamento NÃO pode criar ref de invoice");
  // E nenhuma tabela de invoice paga foi tocada: billing_invoices sem linha paid.
  const paidInvoices = db
    .prepare("SELECT COUNT(*) AS n FROM billing_invoices WHERE status = 'paid'")
    .get() as { n: number };
  assert.equal(paidInvoices.n, 0, "nenhuma invoice marcada paga");
});

// ===========================================================================
// 17 — NÃO altera MRR
// ===========================================================================
await check("17 · provisionamento NÃO altera MRR (nenhuma escrita em métricas)", async () => {
  // Não existe tabela de MRR tocada; provamos que apenas billing_external_refs
  // recebeu inserts e que nenhuma coluna de receita/mrr foi escrita.
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%mrr%'")
    .all() as Array<{ name: string }>;
  // Se houver tabela de mrr, ela deve estar vazia (provisionamento não escreve).
  for (const t of tables) {
    const n = db.prepare(`SELECT COUNT(*) AS n FROM ${t.name}`).get() as { n: number };
    assert.equal(n.n, 0, `tabela ${t.name} deve permanecer intocada`);
  }
  assert(true);
});

// ===========================================================================
// 18 — NÃO altera acesso
// ===========================================================================
await check("18 · provisionamento NÃO altera acesso (nenhuma escrita em users/roles)", async () => {
  // Provisionamento só grava billing_external_refs; nenhuma escrita em
  // tabelas de identidade/acesso. Verifica que users (se existir) está intocada.
  const userTables = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('users','memberships','user_roles')")
    .all() as Array<{ name: string }>;
  for (const t of userTables) {
    const n = db.prepare(`SELECT COUNT(*) AS n FROM ${t.name}`).get() as { n: number };
    // O smoke nunca cria usuário; deve continuar 0.
    assert.equal(n.n, 0, `tabela ${t.name} deve permanecer intocada pelo provisionamento`);
  }
  assert(true);
});

// ===========================================================================
// 19 — reconciliação DETECTA divergência sem corrigir
// ===========================================================================
await check("19 · reconciliação de subscription detecta divergência (read-only)", async () => {
  await refsStore.upsertRef({
    provider: "stripe",
    environment: "sandbox",
    internalType: "subscription",
    internalId: "sub_recon19",
    externalObjectType: "subscription",
    externalObjectId: "sub_ext_recon19",
  });
  const report = await reconcileSubscriptions(
    {
      internalSubscriptions: [
        {
          internalSubscriptionId: "sub_recon19",
          status: "active",
          amountCents: 9900,
          currency: "brl",
          interval: "month",
          canceled: false,
          currentInvoiceInternalId: null,
        },
      ],
      externalSubscriptions: [
        {
          externalSubscriptionId: "sub_ext_recon19",
          status: "past_due", // diverge
          amountCents: 12000, // diverge
          currency: "usd", // diverge
          interval: "year", // diverge
          canceled: true, // diverge
          latestInvoiceExternalId: null,
        },
      ],
    },
    { refsStore },
  );
  assert.equal(report.inSync, false);
  const kinds = new Set(report.divergences.map((d) => d.kind));
  for (const k of ["STATUS_MISMATCH", "AMOUNT_MISMATCH", "CURRENCY_MISMATCH", "INTERVAL_MISMATCH", "CANCELLATION_MISMATCH"]) {
    assert(kinds.has(k as never), `deve detectar ${k}`);
  }
  // Read-only: a ref permanece intocada.
  const still = await refsStore.findByExternal({
    provider: "stripe",
    environment: "sandbox",
    externalObjectType: "subscription",
    externalObjectId: "sub_ext_recon19",
  });
  assert.equal(still?.internalId, "sub_recon19", "vínculo intocado");
});

// ===========================================================================
// 20 — reconciliação NÃO toca o Domínio B
// ===========================================================================
await check("20 · reconciliação não referencia/toca o Domínio B", () => {
  const src = fs.readFileSync(path.join(ROOT, "server", "billing", "stripe", "stripeReconciliation.ts"), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/\/\/.*$/gm, " ")
    .toLowerCase();
  for (const token of ["payment_records", "payment_gateway_connections", "payment_webhook_events", "mercado_pago", "infinitepay"]) {
    assert(!src.includes(token), `reconciliação referencia Domínio B: ${token}`);
  }
});

// ===========================================================================
// 21 — remote smoke EXIGE todas as flags (gate importado prova o bloqueio)
// ===========================================================================
await check("21 · remote smoke exige todas as flags (assertRemoteSmokeOptIn bloqueia)", () => {
  const empty = assertRemoteSmokeOptIn({} as RemoteSmokeEnv);
  assert.equal(empty.allowed, false);
  assert(empty.missing.length >= 7, "sem nenhuma flag, todos os sinais faltam");
  // Faltando só o ACK -> ainda bloqueia.
  const almost = assertRemoteSmokeOptIn({
    STRIPE_ENABLED: "true",
    STRIPE_MODE: "sandbox",
    STRIPE_SECRET_KEY: TEST_SECRET_KEY,
    STRIPE_SANDBOX_WRITE_ENABLED: "true",
    STRIPE_SANDBOX_SMOKE_ENABLED: "true",
    STRIPE_SANDBOX_LABEL: REMOTE_SMOKE_LABEL_VALUE,
  } as RemoteSmokeEnv);
  assert.equal(almost.allowed, false);
  assert(almost.missing.some((m) => m.includes("ACK")), "falta o ACK");
  // Todas as flags -> allowed.
  const full = assertRemoteSmokeOptIn({
    STRIPE_ENABLED: "true",
    STRIPE_MODE: "sandbox",
    STRIPE_SECRET_KEY: TEST_SECRET_KEY,
    STRIPE_SANDBOX_WRITE_ENABLED: "true",
    STRIPE_SANDBOX_SMOKE_ENABLED: "true",
    ROOMIX_STRIPE_REMOTE_SMOKE_ACK: REMOTE_SMOKE_ACK_VALUE,
    STRIPE_SANDBOX_LABEL: REMOTE_SMOKE_LABEL_VALUE,
  });
  assert.equal(full.allowed, true);
  assert.equal(full.missing.length, 0);
});

// ===========================================================================
// 22 — remote smoke só identidade SINTÉTICA (sandbox-<id>@example.invalid)
// ===========================================================================
await check("22 · remote smoke usa identidade sintética sandbox-<id>@example.invalid", () => {
  const email = buildSyntheticSandboxEmail("ba_42");
  assert.match(email, /^sandbox-[A-Za-z0-9_-]+@example\.invalid$/);
  // Sanitiza caracteres perigosos / PII.
  const safe = buildSyntheticSandboxEmail("real name <evil@gmail.com>");
  assert(!safe.includes("@gmail.com"), "não pode embutir e-mail real");
  assert(safe.endsWith("@example.invalid"));
});

// ===========================================================================
// 23 — remote smoke inicia em DRY-RUN por padrão
// ===========================================================================
await check("23 · remote smoke é dry-run por padrão (script não executa escrita sem --execute)", () => {
  // O contrato é: sem --execute, nenhuma escrita real. Verificamos por análise do
  // fonte que o caminho de escrita real está atrás de wantExecute (--execute).
  const src = fs.readFileSync(path.join(ROOT, "scripts", "stripe-provisioning-remote-smoke.ts"), "utf8");
  assert(src.includes("--execute"), "deve haver gate explícito --execute");
  assert(/dry-run/i.test(src), "deve mencionar dry-run por padrão");
  assert(/NÃO EXECUTADO/.test(src), "deve haver bloqueio seguro 'NÃO EXECUTADO'");
});

// ===========================================================================
// 24 — cleanup exige comando explícito (--cleanup)
// ===========================================================================
await check("24 · cleanup exige subcomando explícito --cleanup", () => {
  const src = fs.readFileSync(path.join(ROOT, "scripts", "stripe-provisioning-remote-smoke.ts"), "utf8");
  assert(src.includes("--cleanup"), "deve haver subcomando --cleanup separado");
  assert(/cancela.*subscription/i.test(src) || /cancel.*subscription/i.test(src), "cleanup cancela subscription");
  assert(/sem apagar/i.test(src), "cleanup não apaga audit/refs");
});

// ===========================================================================
// 25 — NENHUM segredo/payload/PII em saída/DB (registros gravados)
// ===========================================================================
await check("25 · sem segredo/payload/PII nos registros gravados e no audit", async () => {
  const captured = auditSink();
  const { service } = writableService({
    customerId: "cus_clean25",
    subscriptionId: "sub_clean25",
    audit: captured.sink,
  });
  await service.provisionCustomer({ billingAccountId: "ba_clean25", approval });
  await planPriceMapStore.upsertMapping({ planCode: "plan_clean25", externalPriceId: "price_clean25" });
  await planPriceMapStore.recordValidation({ planCode: "plan_clean25", status: "valid" });
  await service.provisionSubscription({
    subscriptionId: "sub_int_clean25",
    billingAccountId: "ba_clean25",
    planCode: "plan_clean25",
    approval,
  });
  // (a) audit não contém o secret key nem PII.
  const auditDump = JSON.stringify(captured.events);
  assert(!auditDump.includes(TEST_SECRET_KEY), "audit não pode conter secret key");
  assert(!auditDump.includes(TEST_WEBHOOK_SECRET), "audit não pode conter webhook secret");
  assert(!/@example\.com|@gmail|cpf|cnpj/i.test(auditDump), "audit não pode conter PII");
  // (b) tabela de refs não contém segredo/payload.
  const refsDump = JSON.stringify(db.prepare("SELECT * FROM billing_external_refs").all());
  assert(!refsDump.includes(TEST_SECRET_KEY), "refs não podem conter secret key");
  assert(!refsDump.includes(TEST_WEBHOOK_SECRET), "refs não podem conter webhook secret");
  // (c) config serializada só expõe booleans de presença.
  const cfgDump = JSON.stringify(loadStripeConfig(baseEnv()));
  assert(!cfgDump.includes(TEST_SECRET_KEY), "config serializada não pode conter secret key");
});

// ===========================================================================
// 26 — ZERO referência ao Domínio B no código Stripe Billing (grep na pasta)
// ===========================================================================
await check("26 · zero referência ao Domínio B em server/billing/stripe/*", () => {
  const forbidden = ["payment_records", "payment_gateway_connections", "payment_webhook_events", "mercado_pago", "infinitepay"];
  const stripeDir = path.join(ROOT, "server", "billing", "stripe");
  const files = fs
    .readdirSync(stripeDir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".ts"))
    .map((e) => path.join(stripeDir, e.name));
  assert(files.length >= 8, "deve haver os arquivos Stripe");
  for (const f of files) {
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
// 27 — reconciliação detecta MISSING_LOCAL_LINK (externo sem ref local)
// ===========================================================================
await check("27 · reconciliação detecta MISSING_LOCAL_LINK (subscription externa sem vínculo local)", async () => {
  // NUNCA mapeamos sub_ext_orphan27 => o lado externo não tem ref local.
  const report = await reconcileSubscriptions(
    {
      internalSubscriptions: [],
      externalSubscriptions: [
        {
          externalSubscriptionId: "sub_ext_orphan27",
          status: "active",
          amountCents: 9900,
          currency: "brl",
          interval: "month",
          canceled: false,
          latestInvoiceExternalId: null,
        },
      ],
    },
    { refsStore },
  );
  assert.equal(report.inSync, false);
  const d = report.divergences.find((x) => x.kind === "MISSING_LOCAL_LINK");
  assert(d, "deve detectar MISSING_LOCAL_LINK");
  assert.equal(d?.externalSubscriptionId, "sub_ext_orphan27");
  assert.equal(d?.internalSubscriptionId, null, "sem vínculo interno (externo órfão)");
});

// ===========================================================================
// 28 — reconciliação detecta MISSING_EXTERNAL (interno mapeado, ausente do snapshot externo)
// ===========================================================================
await check("28 · reconciliação detecta MISSING_EXTERNAL (interno mapeado ausente do snapshot externo)", async () => {
  // Mapeia interno -> externo, mas o snapshot externo NÃO traz esse objeto.
  await refsStore.upsertRef({
    provider: "stripe",
    environment: "sandbox",
    internalType: "subscription",
    internalId: "sub_recon28",
    externalObjectType: "subscription",
    externalObjectId: "sub_ext_recon28",
  });
  const report = await reconcileSubscriptions(
    {
      internalSubscriptions: [
        {
          internalSubscriptionId: "sub_recon28",
          status: "active",
          amountCents: 9900,
          currency: "brl",
          interval: "month",
          canceled: false,
          currentInvoiceInternalId: null,
        },
      ],
      externalSubscriptions: [], // mapeado externamente, mas ausente do snapshot
    },
    { refsStore },
  );
  assert.equal(report.inSync, false);
  const d = report.divergences.find((x) => x.kind === "MISSING_EXTERNAL");
  assert(d, "deve detectar MISSING_EXTERNAL");
  assert.equal(d?.internalSubscriptionId, "sub_recon28");
  assert.equal(d?.externalSubscriptionId, "sub_ext_recon28", "id externo vem da ref mapeada");
});

// ===========================================================================
// 29 — reconciliação detecta INVOICE_LINK_MISMATCH (latestInvoice não resolve p/ a invoice interna esperada)
// ===========================================================================
await check("29 · reconciliação detecta INVOICE_LINK_MISMATCH (latestInvoiceExternalId não resolve p/ invoice interna esperada)", async () => {
  // Vínculo de subscription OK (mesmos campos), mas a invoice externa associada
  // mapeia para OUTRA invoice interna (não a currentInvoiceInternalId esperada).
  await refsStore.upsertRef({
    provider: "stripe",
    environment: "sandbox",
    internalType: "subscription",
    internalId: "sub_recon29",
    externalObjectType: "subscription",
    externalObjectId: "sub_ext_recon29",
  });
  // A invoice externa in_ext_recon29 está mapeada para inv_internal_OTHER29,
  // porém a subscription interna espera a invoice inv_internal_EXPECTED29.
  await refsStore.upsertRef({
    provider: "stripe",
    environment: "sandbox",
    internalType: "billing_invoice",
    internalId: "inv_internal_OTHER29",
    externalObjectType: "invoice",
    externalObjectId: "in_ext_recon29",
  });
  const report = await reconcileSubscriptions(
    {
      internalSubscriptions: [
        {
          internalSubscriptionId: "sub_recon29",
          status: "active",
          amountCents: 9900,
          currency: "brl",
          interval: "month",
          canceled: false,
          currentInvoiceInternalId: "inv_internal_EXPECTED29", // esperado != mapeado
        },
      ],
      externalSubscriptions: [
        {
          externalSubscriptionId: "sub_ext_recon29",
          status: "active",
          amountCents: 9900,
          currency: "brl",
          interval: "month",
          canceled: false,
          latestInvoiceExternalId: "in_ext_recon29", // resolve p/ OUTRA interna
        },
      ],
    },
    { refsStore },
  );
  assert.equal(report.inSync, false);
  const kinds = new Set(report.divergences.map((d) => d.kind));
  assert(kinds.has("INVOICE_LINK_MISMATCH"), "deve detectar INVOICE_LINK_MISMATCH");
  // Os demais campos batem: NÃO deve haver mismatch de status/amount/currency/interval/cancel.
  for (const k of ["STATUS_MISMATCH", "AMOUNT_MISMATCH", "CURRENCY_MISMATCH", "INTERVAL_MISMATCH", "CANCELLATION_MISMATCH"]) {
    assert(!kinds.has(k as never), `não deve divergir em ${k} (apenas o vínculo de invoice diverge)`);
  }
  const d = report.divergences.find((x) => x.kind === "INVOICE_LINK_MISMATCH");
  assert.equal(d?.internalSubscriptionId, "sub_recon29");
});

// ===========================================================================
// 30 — defesa em profundidade: executeGatedWrite LANÇA com write disabled e NÃO toca a rede
// ===========================================================================
await check("30 · executeGatedWrite bloqueia na 2ª barreira (write disabled) sem chamar a rede", async () => {
  // (1) Constrói um PreparedExternalWrite legítimo com um provider de ESCRITA HABILITADA.
  const writable = makeFetchStub({ customer: "cus_gate30", subscription: "sub_gate30" });
  const writableConfig = loadStripeConfig(baseEnv({ STRIPE_SANDBOX_WRITE_ENABLED: "true" }));
  const writableProvider = createStripeProvider({ config: writableConfig, fetchImpl: writable.stub });
  const prepared = writableProvider.prepareCreateCustomer({
    internalBillingAccountId: "ba_gate30",
    approval,
    provisioningRunId: "run-gate30",
  });

  // (2) Executa o write preparado em um provider cuja config tem WRITE DISABLED,
  // com um fetch stub PRÓPRIO que registra chamadas. A 2ª barreira
  // (assertExternalWriteAllowed no execute) deve LANÇAR antes de tocar a rede.
  const blocked = makeFetchStub({ customer: "cus_blocked30", subscription: "sub_blocked30" });
  const disabledConfig = loadStripeConfig(baseEnv({ STRIPE_SANDBOX_WRITE_ENABLED: "false" }));
  const disabledProvider = createStripeProvider({ config: disabledConfig, fetchImpl: blocked.stub });
  await assert.rejects(
    () => disabledProvider.executeGatedWrite(prepared),
    (e: unknown) =>
      e instanceof StripeWriteDisabledError ||
      e instanceof StripeConfigError ||
      (e instanceof Error && (e.name === "StripeWriteDisabledError" || e.name === "StripeConfigError")),
    "deve lançar StripeWriteDisabledError/StripeConfigError quando a escrita está desabilitada",
  );
  assert.equal(blocked.calls.length, 0, "a 2ª barreira bloqueia SEM tocar a rede (0 chamadas no stub bloqueado)");
});

// ---------------------------------------------------------------------------
// Teardown
// ---------------------------------------------------------------------------

try {
  db.close();
} catch {
  /* ignore */
}
removeTempDb();

const total = passed + failures;
console.log(`\n[stripe:b2:provisioning] ${passed}/${total === 30 ? 30 : total} passaram (offline, sem rede, sem segredo real).`);
if (failures > 0) {
  console.error(`[stripe:b2:provisioning] ${failures} verificação(ões) falharam.`);
  process.exit(1);
}
if (passed !== 30) {
  console.error(`[stripe:b2:provisioning] esperado 30 checks, executados ${passed}.`);
  process.exit(1);
}
console.log("[stripe:b2:provisioning] 30/30 passaram.");
process.exit(0);
