// Smoke OFFLINE — Stripe Sandbox Subscription Sync (Fase B.1 / B.1.1). Domínio A.
//
// SEM REDE, SEM CHAVE REAL, SEM SEGREDO. Toda assinatura de webhook é gerada
// localmente via `Stripe.webhooks.generateTestHeaderString` (SDK OFICIAL,
// OFFLINE) com um secret de TESTE sintético (whsec_test_*). A verificação usa
// `stripe.webhooks.constructEvent` (SDK), nunca o HMAC manual. NUNCA chama a API
// Stripe. NUNCA usa sk_live.
//
// Cobre os 20 casos da spec/tasks (CA-B1..CA-B7). Usa um SQLite TEMPORÁRIO
// (DATABASE_URL=file:./data/_b1_smoke.sqlite) só quando precisa de dedup real;
// roda as migrations no próprio processo e REMOVE o arquivo (+ WAL/SHM) no fim.
//
// Rodar: `npx tsx scripts/stripe-sandbox-smoke.ts`. Exit 0 = tudo verde.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// --- DB temporário: configurar ANTES de qualquer import que leia DATABASE_URL --
const ROOT = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const TMP_DB_REL = "./data/_b1_smoke.sqlite";
const TMP_DB_ABS = path.resolve(ROOT, "data", "_b1_smoke.sqlite");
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

// Limpa qualquer resto de execução anterior antes de migrar.
removeTempDb();
process.env.DATABASE_URL = `file:${TMP_DB_REL}`;
process.env.ROOMIX_DATABASE_PROVIDER = "sqlite";
delete process.env.NODE_ENV; // garante caminho não-produção no openRoomixDatabase

import { runConfiguredMigrations } from "../server/db/migrate.ts";
import { openRoomixDatabase, type RoomixDatabase } from "../server/db/database.ts";

import {
  loadStripeConfig,
  isStripeSandboxReady,
  isStripeExternalWriteAllowed,
  StripeConfigError,
  type StripeConfigEnv,
} from "../server/billing/stripe/stripeConfig.ts";
import Stripe from "stripe";
import {
  classifyEvent,
  mapToExternalState,
  isSupportedStripeEvent,
  type SanitizedStripeEvent,
  type ResolvedLocalInvoice,
  type LocalInvoiceResolver,
} from "../server/billing/stripe/stripeEvents.ts";
import {
  handleStripeWebhook,
  type StripeWebhookDeps,
  type ApplyInvoicePaidFn,
} from "../server/billing/stripe/stripeWebhook.ts";
import {
  createStripeProvider,
  buildIdempotencyKey,
  StripeWriteDisabledError,
  StripeApprovalRequiredError,
  type HumanApprovalProof,
} from "../server/billing/stripe/stripeProvider.ts";
import { reconcileSandbox } from "../server/billing/stripe/stripeReconciliation.ts";
import { createSqliteBillingExternalEventsStore } from "../server/db/billingExternalEventsRepository.ts";
import { createSqliteBillingExternalRefsStore } from "../server/db/billingExternalRefsRepository.ts";
import {
  transitionToPaid,
  InvalidInvoiceTransitionError,
  type InvoiceStatus,
  type PaymentEvidence,
} from "../server/billing/invoiceState.ts";

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

let failures = 0;
const check = (label: string, fn: () => void | Promise<void>) =>
  Promise.resolve()
    .then(fn)
    .then(() => console.log(`  ok  ${label}`))
    .catch((e) => {
      failures += 1;
      console.error(`FAIL  ${label}: ${e instanceof Error ? e.message : String(e)}`);
    });

// Secret de TESTE sintético — jamais um whsec_ real. Usado só para gerar/validar
// assinaturas offline e nunca sai deste processo.
const TEST_WEBHOOK_SECRET = "whsec_test_smoke_b1_only_local_synthetic";
const TEST_SECRET_KEY = "sk_test_smoke_b1_only_local_synthetic";

// Env sandbox-pronto SINTÉTICO (sem segredo real) para exercitar a config/webhook.
const readyEnv = (over: Partial<StripeConfigEnv> = {}): StripeConfigEnv => ({
  STRIPE_ENABLED: "true",
  STRIPE_MODE: "sandbox",
  STRIPE_SECRET_KEY: TEST_SECRET_KEY,
  STRIPE_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
  STRIPE_API_VERSION: "2024-06-20",
  STRIPE_SANDBOX_WRITE_ENABLED: "false",
  STRIPE_SANDBOX_SMOKE_ENABLED: "false",
  ...over,
});

const NOW_SEC = 1_750_000_000; // determinístico p/ tolerância de assinatura
const RECEIVED_AT_MS = NOW_SEC * 1000; // "agora" (ms) p/ o SDK alinhar a tolerância

// --- Primitivas de assinatura via SDK OFICIAL (offline, sem rede) -----------
// Cliente Stripe local SÓ para gerar/verificar headers de TESTE; usa a sk_test
// sintética e NUNCA chama a API. generateTestHeaderString e constructEvent são
// 100% offline (HMAC interno do SDK).
const sdk = new Stripe(TEST_SECRET_KEY, {
  apiVersion: "2024-06-20" as NonNullable<NonNullable<ConstructorParameters<typeof Stripe>[1]>["apiVersion"]>,
});

/** Gera um header `Stripe-Signature` VÁLIDO via SDK (offline). */
const sdkTestHeader = (raw: Buffer | string, secret: string, timestamp: number): string =>
  Stripe.webhooks.generateTestHeaderString({
    payload: typeof raw === "string" ? raw : raw.toString("utf8"),
    secret,
    timestamp,
  });

/**
 * Verifica+parseia via SDK. `receivedAt` (ms) injeta o "agora" da tolerância,
 * permitindo testes determinísticos com timestamps fixos (NOW_SEC). Lança
 * Stripe.errors.StripeSignatureVerificationError em assinatura inválida/replay.
 */
const sdkConstructEvent = (
  raw: Buffer | string,
  header: string,
  secret: string,
  receivedAtMs: number = RECEIVED_AT_MS,
): Stripe.Event => sdk.webhooks.constructEvent(raw, header, secret, undefined, undefined, receivedAtMs);

/** Variante booleana (true/false em vez de lançar) — fronteira de teste. */
const sdkIsValid = (
  raw: Buffer | string,
  header: string,
  secret: string,
  receivedAtMs: number = RECEIVED_AT_MS,
): boolean => {
  try {
    sdkConstructEvent(raw, header, secret, receivedAtMs);
    return true;
  } catch {
    return false;
  }
};

/** Adapta o constructEvent do SDK ao contrato injetável do webhook (receivedAt fixo). */
const webhookConstructEvent = (raw: Buffer | string, signature: string, secret: string): Stripe.Event =>
  sdkConstructEvent(raw, signature, secret, RECEIVED_AT_MS);

// Fixtures sintéticas (sem PII, sem token, sem dado real).
const subscriptionEvent = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "evt_sub_synthetic_001",
  type: "customer.subscription.updated",
  livemode: false,
  created: NOW_SEC,
  data: { object: { id: "sub_synthetic_001", status: "active", customer: "cus_synthetic_001" } },
  ...over,
});

const invoicePaidEvent = (over: {
  id?: string;
  invoiceId?: string;
  amount?: number;
  livemode?: boolean;
}): Record<string, unknown> => ({
  id: over.id ?? "evt_inv_paid_synthetic_001",
  type: "invoice.paid",
  livemode: over.livemode ?? false,
  created: NOW_SEC,
  data: {
    object: {
      id: over.invoiceId ?? "in_synthetic_001",
      status: "paid",
      subscription: "sub_synthetic_001",
      customer: "cus_synthetic_001",
      amount_paid: over.amount ?? 29900,
      amount_due: over.amount ?? 29900,
      total: over.amount ?? 29900,
      currency: "brl",
    },
  },
});

const signedRequest = (
  payloadObject: Record<string, unknown>,
  opts: { secret?: string; header?: string; timestamp?: number } = {},
): { body: Buffer; headers: Record<string, unknown> } => {
  const raw = Buffer.from(JSON.stringify(payloadObject), "utf8");
  const header =
    opts.header ?? sdkTestHeader(raw, opts.secret ?? TEST_WEBHOOK_SECRET, opts.timestamp ?? NOW_SEC);
  return { body: raw, headers: { "Stripe-Signature": header } };
};

// Resolver que conhece exatamente uma invoice (vínculo local inequívoco).
const resolverFor = (
  externalInvoiceId: string,
  local: ResolvedLocalInvoice,
): LocalInvoiceResolver => async (id) => (id === externalInvoiceId ? local : null);

const resolverNone: LocalInvoiceResolver = async () => null;

// applyInvoicePaid que delega a transição final ao Domínio A (transitionToPaid).
// Captura efeitos para asserção; é idempotente (não re-aplica se já paga).
type ApplyCall = { internalInvoiceId: string; amountCents: number; status: InvoiceStatus };
const makeApplier = (
  fromStatus: InvoiceStatus,
  sink: ApplyCall[],
): ApplyInvoicePaidFn => {
  let current = fromStatus;
  return async (input) => {
    if (current === "paid") {
      // Idempotente: já paga, não re-transiciona.
      sink.push({ internalInvoiceId: input.internalInvoiceId, amountCents: input.amountCents, status: "paid" });
      return { applied: false, status: "paid" };
    }
    // transitionToPaid (Fase A) é a autoridade: revalida transição + evidência.
    const next = transitionToPaid(current, input.evidence as PaymentEvidence);
    current = next.status;
    sink.push({ internalInvoiceId: input.internalInvoiceId, amountCents: input.amountCents, status: current });
    return { applied: true, status: current };
  };
};

// Captura de auditoria sanitizada para inspeção (sem PII / sem corpo bruto).
const makeAuditSink = (): { calls: Array<{ action: string; metadata: Record<string, unknown> }> } => {
  const calls: Array<{ action: string; metadata: Record<string, unknown> }> = [];
  return { calls };
};

// ---------------------------------------------------------------------------
// Setup: migrations no DB temporário + stores SQLite
// ---------------------------------------------------------------------------

let db: RoomixDatabase | null = null;
const migration = await runConfiguredMigrations();
assert(
  migration.applied.some((m) => m.includes("stripe_billing_sync")) ||
    migration.skipped.some((m) => m.includes("stripe_billing_sync")),
  "migration de stripe_billing_sync deve estar disponível",
);
db = openRoomixDatabase();
const eventsStore = createSqliteBillingExternalEventsStore(db);
const refsStore = createSqliteBillingExternalRefsStore(db);

// Deps base do webhook (config sandbox-pronto sintético + constructEvent via SDK
// com receivedAt determinístico p/ alinhar a tolerância de tempo do SDK).
const baseWebhookDeps = (over: Partial<StripeWebhookDeps> = {}): StripeWebhookDeps => ({
  eventsStore,
  refsStore,
  resolveLocalInvoice: resolverNone,
  config: loadStripeConfig(readyEnv()),
  constructEvent: webhookConstructEvent,
  nowSec: NOW_SEC,
  ...over,
});

// ===========================================================================
// CASO 1 — config DESABILITADA POR PADRÃO (CA-B1)
// ===========================================================================
await check("01 · config desabilitada por padrão (sem env Stripe) — falha segura", () => {
  const cfg = loadStripeConfig({}); // nenhuma var STRIPE_* definida
  assert.equal(cfg.enabled, false, "enabled deve ser false por padrão");
  assert.equal(isStripeSandboxReady(cfg), false, "não pode estar sandbox-ready sem config");
  assert.equal(isStripeExternalWriteAllowed(cfg), false, "escrita não pode estar permitida");
  assert.equal(cfg.getSecretKey(), null, "nunca expõe segredo quando desabilitado");
  assert.equal(cfg.getWebhookSecret(), null, "nunca expõe webhook secret quando desabilitado");
  assert.throws(() => cfg.assertSandboxReady(), StripeConfigError);
  // Com STRIPE_ENABLED!=='true' o código dedicado é STRIPE_DISABLED.
  try {
    cfg.assertSandboxReady();
  } catch (e) {
    assert.equal((e as StripeConfigError).code, "STRIPE_DISABLED");
  }
});

// ===========================================================================
// CASO 2 — REJEITA sk_live (CA-B1)
// ===========================================================================
await check("02 · rejeita sk_live com código dedicado (sandbox-only)", () => {
  const cfg = loadStripeConfig(readyEnv({ STRIPE_SECRET_KEY: "sk_live_should_be_rejected" }));
  assert.equal(cfg.secretKeyPresent, false, "sk_live não conta como chave de teste presente");
  assert.equal(isStripeSandboxReady(cfg), false);
  assert.equal(cfg.getSecretKey(), null, "nunca devolve uma chave live");
  try {
    cfg.assertSandboxReady();
    assert.fail("deveria ter lançado");
  } catch (e) {
    assert.equal((e as StripeConfigError).code, "STRIPE_LIVE_KEY_REJECTED");
  }
  // pk_live também é rejeitado.
  const cfgPk = loadStripeConfig(readyEnv({ STRIPE_SECRET_KEY: "pk_live_should_be_rejected" }));
  assert.equal(isStripeSandboxReady(cfgPk), false);
});

// ===========================================================================
// CASO 3 — REJEITA livemode=true (CA-B1)
// ===========================================================================
await check("03 · webhook rejeita evento livemode=true (400, não persiste)", async () => {
  const evt = invoicePaidEvent({ id: "evt_livemode_001", invoiceId: "in_livemode_001", livemode: true });
  const req = signedRequest(evt);
  const audit = makeAuditSink();
  const before = await eventsStore.recordEvent({
    provider: "stripe",
    environment: "sandbox",
    externalEventId: "in_livemode_probe",
    type: "probe",
    payloadHash: "probe",
  });
  assert(before.created); // sanity do store
  const out = await handleStripeWebhook(req, baseWebhookDeps({
    recordAudit: (action, metadata) => {
      audit.calls.push({ action, metadata });
    },
  }));
  assert.equal(out.status, 400, "livemode=true deve ser 400");
  assert.equal(out.body.code, "LIVEMODE_REJECTED");
  // Não deve ter registrado o evento livemode (só o probe acima existe).
  const recorded = db!
    .prepare("SELECT external_event_id FROM billing_external_events WHERE external_event_id = ?")
    .get("evt_livemode_001");
  assert.equal(recorded, undefined, "evento livemode NÃO pode ser persistido");
  assert(
    audit.calls.some((c) => c.action === "billing.stripe.webhook.livemode_rejected"),
    "auditoria de livemode_rejected esperada",
  );
});

// ===========================================================================
// CASO 4 — webhook com ASSINATURA VÁLIDA processa (CA-B2)
// ===========================================================================
await check("04 · assinatura válida processa (subscription.updated -> processed)", async () => {
  const evt = subscriptionEvent({ id: "evt_sub_valid_001" });
  const req = signedRequest(evt);
  const out = await handleStripeWebhook(req, baseWebhookDeps());
  assert.equal(out.status, 200);
  assert.equal(out.body.ok, true);
  assert.equal(out.body.result, "processed");
  const row = db!
    .prepare("SELECT processing_state FROM billing_external_events WHERE external_event_id = ?")
    .get("evt_sub_valid_001") as { processing_state: string } | undefined;
  assert.equal(row?.processing_state, "processed");
  // Sanity direto na primitiva do SDK (constructEvent): assinatura válida ->
  // reconstrói o evento (verifica E parseia num passo).
  const raw = Buffer.from(JSON.stringify(evt), "utf8");
  const header = sdkTestHeader(raw, TEST_WEBHOOK_SECRET, NOW_SEC);
  const reconstructed = sdkConstructEvent(raw, header, TEST_WEBHOOK_SECRET);
  assert.equal(reconstructed.id, "evt_sub_valid_001", "SDK reconstrói o evento da assinatura válida");
  assert.equal(reconstructed.type, "customer.subscription.updated");
});

// ===========================================================================
// CASO 5 — ASSINATURA INVÁLIDA rejeitada (CA-B2)
// ===========================================================================
await check("05 · assinatura inválida rejeitada (400, sem registro)", async () => {
  const evt = subscriptionEvent({ id: "evt_sub_badsig_001" });
  // Assina com OUTRO secret -> mismatch.
  const req = signedRequest(evt, { secret: "whsec_test_wrong_secret" });
  const out = await handleStripeWebhook(req, baseWebhookDeps());
  assert.equal(out.status, 400);
  assert.equal(out.body.ok, false);
  assert.equal(out.body.result, "invalid_signature");
  const row = db!
    .prepare("SELECT external_event_id FROM billing_external_events WHERE external_event_id = ?")
    .get("evt_sub_badsig_001");
  assert.equal(row, undefined, "assinatura inválida NÃO pode registrar o evento");
  // Variantes de assinatura na primitiva do SDK: tamper de corpo, secret errado,
  // replay fora da tolerância — todas rejeitadas por constructEvent.
  const raw = Buffer.from(JSON.stringify(evt), "utf8");
  const goodHeader = sdkTestHeader(raw, TEST_WEBHOOK_SECRET, NOW_SEC);
  // (a) corpo adulterado contra um header válido do corpo original -> inválido.
  const tampered = Buffer.from(JSON.stringify({ ...evt, id: "evt_tampered" }), "utf8");
  assert.equal(sdkIsValid(tampered, goodHeader, TEST_WEBHOOK_SECRET), false, "tamper de corpo é rejeitado");
  // (b) secret errado na verificação -> inválido.
  assert.equal(sdkIsValid(raw, goodHeader, "whsec_test_wrong_secret"), false, "secret errado é rejeitado");
  // (c) header inválido (string vazia) -> lança StripeSignatureVerificationError.
  assert.throws(
    () => sdkConstructEvent(raw, "", TEST_WEBHOOK_SECRET),
    Stripe.errors.StripeSignatureVerificationError,
  );
  // (d) replay fora da tolerância: header antigo verificado com "agora" atual.
  const oldHeader = sdkTestHeader(raw, TEST_WEBHOOK_SECRET, NOW_SEC - 10_000);
  assert.equal(
    sdkIsValid(raw, oldHeader, TEST_WEBHOOK_SECRET, RECEIVED_AT_MS),
    false,
    "replay fora da tolerância é rejeitado",
  );
});

// ===========================================================================
// CASO 6 — corpo bruto NÃO aparece no envelope persistido nem em log (CA-B2 / ADR-002)
// ===========================================================================
await check("06 · corpo bruto NUNCA persistido (só payload_hash) nem logado", async () => {
  // Marcador único embutido no payload; ele NÃO pode aparecer em nenhuma coluna.
  const marker = "RAW_BODY_MARKER_pii_email_test@example.com_secret_token_ABC123";
  const evt = subscriptionEvent({ id: "evt_rawcheck_001" });
  (evt.data as { object: Record<string, unknown> }).object.marker = marker;
  const req = signedRequest(evt);
  const out = await handleStripeWebhook(req, baseWebhookDeps());
  assert.equal(out.status, 200);
  // Dump COMPLETO da linha persistida e verificação de que o marcador sumiu.
  const row = db!
    .prepare("SELECT * FROM billing_external_events WHERE external_event_id = ?")
    .get("evt_rawcheck_001") as Record<string, unknown>;
  assert(row, "evento deve existir");
  const serialized = JSON.stringify(row);
  assert(!serialized.includes(marker), "marcador do corpo bruto NÃO pode estar persistido");
  assert(!serialized.includes("example.com"), "PII do corpo NÃO pode estar persistido");
  // payload_hash é sha256 (64 hex) do corpo bruto — presente, mas não reversível.
  assert.match(String(row.payload_hash), /^[0-9a-f]{64}$/, "payload_hash deve ser sha256 hex");
  // O resultado HTTP (que pode ir a log) também não contém o corpo bruto.
  assert(!JSON.stringify(out.body).includes(marker), "resposta NÃO pode conter corpo bruto");
  assert(!JSON.stringify(out.body).includes("example.com"));
});

// ===========================================================================
// CASO 7 — DEDUP de evento (replay -> efeito único) (CA-B3)
// ===========================================================================
await check("07 · dedup por external_event_id (replay -> efeito único)", async () => {
  const invoiceId = "in_dedup_001";
  const evt = invoicePaidEvent({ id: "evt_dedup_paid_001", invoiceId, amount: 15000 });
  await refsStore.upsertRef({
    provider: "stripe",
    environment: "sandbox",
    internalType: "billing_invoice",
    internalId: "binv-dedup-001",
    externalObjectType: "invoice",
    externalObjectId: invoiceId,
  });
  const sink: ApplyCall[] = [];
  const deps = baseWebhookDeps({
    resolveLocalInvoice: resolverFor(invoiceId, {
      internalInvoiceId: "binv-dedup-001",
      internalStatus: "open",
      expectedAmountCents: 15000,
    }),
    applyInvoicePaid: makeApplier("open", sink),
  });
  const req = signedRequest(evt);
  const first = await handleStripeWebhook(req, deps);
  const second = await handleStripeWebhook(req, deps); // replay idêntico
  assert.equal(first.body.result, "processed");
  assert.equal(second.body.result, "duplicate_ignored", "replay deve ser dedup");
  assert.equal(sink.length, 1, "applier só pode ser chamado UMA vez (efeito único)");
  assert.equal(sink[0]?.status, "paid");
  // Uma única linha persistida para o event id.
  const count = db!
    .prepare("SELECT COUNT(*) AS n FROM billing_external_events WHERE external_event_id = ?")
    .get("evt_dedup_paid_001") as { n: number };
  assert.equal(count.n, 1, "dedup: exatamente uma linha para o event id");
});

// ===========================================================================
// CASO 8 — evento DESCONHECIDO -> ignored sem 5xx (CA-B... regra 6)
// ===========================================================================
await check("08 · evento desconhecido -> ignored (200, sem 5xx)", async () => {
  const evt = {
    id: "evt_unknown_001",
    type: "payment_intent.succeeded", // fora da lista fechada
    livemode: false,
    created: NOW_SEC,
    data: { object: { id: "pi_synthetic_001", status: "succeeded" } },
  };
  assert.equal(isSupportedStripeEvent("payment_intent.succeeded"), false);
  const req = signedRequest(evt);
  const out = await handleStripeWebhook(req, baseWebhookDeps());
  assert.equal(out.status, 200, "desconhecido nunca é 5xx");
  assert.equal(out.body.result, "ignored");
  assert.equal(out.body.code, "EVENT_NOT_SUPPORTED");
  const row = db!
    .prepare("SELECT processing_state FROM billing_external_events WHERE external_event_id = ?")
    .get("evt_unknown_001") as { processing_state: string };
  assert.equal(row.processing_state, "ignored");
});

// ===========================================================================
// CASO 9 — evento SEM VÍNCULO -> unresolved SEM CRIAR ENTIDADE (CA-B4 / regra 8)
// ===========================================================================
await check("09 · invoice.paid sem vínculo -> unresolved (não cria entidade)", async () => {
  const sink: ApplyCall[] = [];
  const evt = invoicePaidEvent({ id: "evt_nolink_001", invoiceId: "in_nolink_001", amount: 9900 });
  const req = signedRequest(evt);
  const out = await handleStripeWebhook(req, baseWebhookDeps({
    resolveLocalInvoice: resolverNone, // nenhum vínculo
    applyInvoicePaid: makeApplier("open", sink),
  }));
  assert.equal(out.status, 200);
  assert.equal(out.body.result, "unresolved");
  assert.equal(out.body.code, "INVOICE_PAID_NO_LOCAL_LINK");
  assert.equal(sink.length, 0, "applier NUNCA chamado sem vínculo (não marca paid)");
  const row = db!
    .prepare("SELECT processing_state FROM billing_external_events WHERE external_event_id = ?")
    .get("evt_nolink_001") as { processing_state: string };
  assert.equal(row.processing_state, "unresolved");
  // Não cria ref nova automaticamente.
  const ref = await refsStore.findByExternal({
    provider: "stripe",
    environment: "sandbox",
    externalObjectType: "invoice",
    externalObjectId: "in_nolink_001",
  });
  assert.equal(ref, null, "evento sem vínculo NÃO pode criar billing_external_refs");
});

// ===========================================================================
// CASO 10 — invoice.paid com VÍNCULO + EVIDÊNCIA -> paid (CA-B4)
// ===========================================================================
await check("10 · invoice.paid com vínculo+valor compatível -> paid (via invoiceState)", async () => {
  const invoiceId = "in_paid_ok_001";
  await refsStore.upsertRef({
    provider: "stripe",
    environment: "sandbox",
    internalType: "billing_invoice",
    internalId: "binv-paid-ok-001",
    externalObjectType: "invoice",
    externalObjectId: invoiceId,
  });
  const sink: ApplyCall[] = [];
  const audit = makeAuditSink();
  const evt = invoicePaidEvent({ id: "evt_paid_ok_001", invoiceId, amount: 29900 });
  const req = signedRequest(evt);
  const out = await handleStripeWebhook(req, baseWebhookDeps({
    resolveLocalInvoice: resolverFor(invoiceId, {
      internalInvoiceId: "binv-paid-ok-001",
      internalStatus: "open",
      expectedAmountCents: 29900,
    }),
    applyInvoicePaid: makeApplier("open", sink),
    recordAudit: (action, metadata) => {
      audit.calls.push({ action, metadata });
    },
  }));
  assert.equal(out.status, 200);
  assert.equal(out.body.result, "processed");
  assert.equal(out.body.code, "INVOICE_PAID_RESOLVABLE");
  assert.equal(sink.length, 1);
  assert.equal(sink[0]?.status, "paid", "fatura interna marcada paga");
  assert.equal(sink[0]?.amountCents, 29900);
  // evidência é payment_event com reference = id do evento.
  assert(
    audit.calls.some((c) => c.action === "billing.stripe.webhook.invoice_paid"),
    "audit de invoice_paid esperada",
  );
});

// ===========================================================================
// CASO 11 — invoice.paid SEM VÍNCULO não cria fatura (CA-B4) — classificação pura
// ===========================================================================
await check("11 · invoice.paid sem vínculo NÃO cria fatura (classifyEvent)", async () => {
  const evt: SanitizedStripeEvent = {
    id: "evt_classify_nolink",
    type: "invoice.paid",
    livemode: false,
    created: NOW_SEC,
    object: { id: "in_classify_nolink", status: "paid", amount_paid: 1000, currency: "brl" },
  };
  const decision = await classifyEvent(evt, resolverNone);
  assert.equal(decision.kind, "unresolved");
  assert.equal(decision.reason, "INVOICE_PAID_NO_LOCAL_LINK");
  // Valor incompatível também -> unresolved, nunca process.
  const mism = await classifyEvent(evt, resolverFor("in_classify_nolink", {
    internalInvoiceId: "x",
    internalStatus: "open",
    expectedAmountCents: 9999, // != 1000
  }));
  assert.equal(mism.kind, "unresolved");
  assert.equal(mism.reason, "INVOICE_PAID_AMOUNT_MISMATCH");
});

// ===========================================================================
// CASO 12 — payment_intent.succeeded NÃO marca paid (CA-B4 / regra 5)
// ===========================================================================
await check("12 · payment_intent.succeeded NUNCA marca paid (ignored)", async () => {
  const sink: ApplyCall[] = [];
  const evt = {
    id: "evt_pi_succeeded_001",
    type: "payment_intent.succeeded",
    livemode: false,
    created: NOW_SEC,
    data: { object: { id: "pi_synthetic_002", status: "succeeded", amount: 29900, currency: "brl" } },
  };
  const req = signedRequest(evt);
  const out = await handleStripeWebhook(req, baseWebhookDeps({
    resolveLocalInvoice: resolverFor("pi_synthetic_002", {
      internalInvoiceId: "binv-should-not-pay",
      internalStatus: "open",
      expectedAmountCents: 29900,
    }),
    applyInvoicePaid: makeApplier("open", sink),
  }));
  assert.equal(out.body.result, "ignored", "payment_intent.succeeded é ignored (fora da lista)");
  assert.equal(sink.length, 0, "applier NUNCA chamado por payment_intent.succeeded");
});

// ===========================================================================
// CASO 13 — invoice.payment_failed NÃO marca paid (CA-B4)
// ===========================================================================
await check("13 · invoice.payment_failed NUNCA marca paid (processed, nunca paid)", async () => {
  const invoiceId = "in_failed_001";
  await refsStore.upsertRef({
    provider: "stripe",
    environment: "sandbox",
    internalType: "billing_invoice",
    internalId: "binv-failed-001",
    externalObjectType: "invoice",
    externalObjectId: invoiceId,
  });
  const sink: ApplyCall[] = [];
  const evt = {
    id: "evt_inv_failed_001",
    type: "invoice.payment_failed",
    livemode: false,
    created: NOW_SEC,
    data: {
      object: { id: invoiceId, status: "open", subscription: "sub_synthetic_001", amount_due: 29900, currency: "brl" },
    },
  };
  const req = signedRequest(evt);
  const out = await handleStripeWebhook(req, baseWebhookDeps({
    resolveLocalInvoice: resolverFor(invoiceId, {
      internalInvoiceId: "binv-failed-001",
      internalStatus: "open",
      expectedAmountCents: 29900,
    }),
    applyInvoicePaid: makeApplier("open", sink),
  }));
  assert.equal(out.body.result, "processed");
  assert.equal(out.body.code, "PAYMENT_FAILED_NEVER_PAID");
  assert.equal(sink.length, 0, "payment_failed NUNCA chama o applier (nunca paid)");
  // Classificação pura confirma paidIntent null.
  const decision = await classifyEvent(
    {
      id: evt.id,
      type: evt.type,
      livemode: false,
      created: NOW_SEC,
      object: { id: invoiceId, status: "open", amount_due: 29900, currency: "brl" },
    },
    resolverFor(invoiceId, { internalInvoiceId: "binv-failed-001", internalStatus: "open", expectedAmountCents: 29900 }),
  );
  assert.equal(decision.kind, "process");
  assert.equal(decision.kind === "process" ? decision.paidIntent : "n/a", null);
});

// ===========================================================================
// CASO 14 — transições INVÁLIDAS bloqueadas (invoiceState) (CA-B5)
// ===========================================================================
await check("14 · transições inválidas bloqueadas (invoiceState revalida)", async () => {
  // draft -> paid é inválido mesmo com evidência: o applier (via transitionToPaid)
  // lança e o webhook responde apply_failed, sem marcar paid.
  const invoiceId = "in_badtrans_001";
  await refsStore.upsertRef({
    provider: "stripe",
    environment: "sandbox",
    internalType: "billing_invoice",
    internalId: "binv-badtrans-001",
    externalObjectType: "invoice",
    externalObjectId: invoiceId,
  });
  const sink: ApplyCall[] = [];
  const evt = invoicePaidEvent({ id: "evt_badtrans_001", invoiceId, amount: 12000 });
  const req = signedRequest(evt);
  const out = await handleStripeWebhook(req, baseWebhookDeps({
    resolveLocalInvoice: resolverFor(invoiceId, {
      internalInvoiceId: "binv-badtrans-001",
      internalStatus: "draft", // draft -> paid é proibido
      expectedAmountCents: 12000,
    }),
    applyInvoicePaid: makeApplier("draft", sink),
  }));
  assert.equal(out.body.result, "apply_failed", "transição inválida -> apply_failed");
  const row = db!
    .prepare("SELECT processing_state FROM billing_external_events WHERE external_event_id = ?")
    .get("evt_badtrans_001") as { processing_state: string };
  assert.equal(row.processing_state, "failed", "evento fica 'failed' (auditável)");
  // Prova direta na máquina de estados.
  assert.throws(
    () => transitionToPaid("draft", { kind: "payment_event", reference: "evt_x", settledAt: new Date().toISOString() }),
    InvalidInvoiceTransitionError,
  );
});

// ===========================================================================
// CASO 15 — NENHUMA referência ao Domínio B (análise estática) (CA-B7)
// ===========================================================================
await check("15 · zero referência ao Domínio B em server/billing/stripe/* + migrations", () => {
  const forbidden = ["payment_records", "payment_gateway_connections", "payment_webhook_events", "mercado_pago", "infinitepay"];
  const files: string[] = [];
  const stripeDir = path.join(ROOT, "server", "billing", "stripe");
  for (const e of fs.readdirSync(stripeDir, { withFileTypes: true })) {
    if (e.isFile() && e.name.endsWith(".ts")) files.push(path.join(stripeDir, e.name));
  }
  files.push(
    path.join(ROOT, "server", "db", "billingExternalRefsRepository.ts"),
    path.join(ROOT, "server", "db", "billingExternalEventsRepository.ts"),
    path.join(ROOT, "server", "db", "migrations", "postgres", "038_stripe_billing_sync.sql"),
    path.join(ROOT, "server", "db", "migrations", "sqlite", "039_stripe_billing_sync.sql"),
  );
  assert(files.length >= 8, "deve haver os arquivos Stripe + repos + migrations");
  for (const f of files) {
    const isSql = f.endsWith(".sql");
    // Ignora comentários (docs podem citar o Domínio B para explicar a SEPARAÇÃO).
    const code = fs
      .readFileSync(f, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, " ")
      .replace(isSql ? /--.*$/gm : /\/\/.*$/gm, " ")
      .toLowerCase();
    for (const token of forbidden) {
      assert(!code.includes(token), `${path.basename(f)} referencia (em código) o Domínio B: ${token}`);
    }
  }
});

// ===========================================================================
// CASO 16 — ESCRITA EXTERNA bloqueada sem flags (CA-B6)
// ===========================================================================
await check("16 · escrita externa bloqueada sem flag (prepareCreate* LANÇA)", () => {
  // Sandbox pronto, MAS STRIPE_SANDBOX_WRITE_ENABLED=false.
  const cfg = loadStripeConfig(readyEnv({ STRIPE_SANDBOX_WRITE_ENABLED: "false" }));
  assert.equal(isStripeSandboxReady(cfg), true, "sandbox pronto p/ leitura");
  assert.equal(isStripeExternalWriteAllowed(cfg), false, "mas escrita NÃO permitida");
  const provider = createStripeProvider({
    config: cfg,
    // fetch que EXPLODE se chamado — prova que nenhuma rede ocorre no caminho gated.
    fetchImpl: (() => {
      throw new Error("NETWORK FORBIDDEN IN SMOKE");
    }) as unknown as typeof fetch,
  });
  const approval: HumanApprovalProof = { approvalId: "appr_1", actionType: "billing.invoice.issue" };
  assert.throws(
    () => provider.prepareCreateCustomer({ internalBillingAccountId: "ba_1", approval }),
    StripeWriteDisabledError,
  );
  assert.throws(
    () =>
      provider.prepareCreateSubscription({
        internalSubscriptionId: "sub_1",
        externalCustomerId: "cus_1",
        externalPriceId: "price_1",
        approval,
      }),
    StripeWriteDisabledError,
  );
});

// ===========================================================================
// CASO 17 — escrita sandbox EXIGE APROVAÇÃO (CA-B6)
// ===========================================================================
await check("17 · escrita sandbox exige aprovação humana (sem approval -> LANÇA)", () => {
  // Escrita habilitada (flag on) mas SEM aprovação -> StripeApprovalRequiredError.
  const cfg = loadStripeConfig(readyEnv({ STRIPE_SANDBOX_WRITE_ENABLED: "true" }));
  assert.equal(isStripeExternalWriteAllowed(cfg), true, "escrita permitida pela flag");
  const provider = createStripeProvider({
    config: cfg,
    fetchImpl: (() => {
      throw new Error("NETWORK FORBIDDEN IN SMOKE");
    }) as unknown as typeof fetch,
  });
  // approval vazio/ inválido -> exige aprovação.
  assert.throws(
    () =>
      provider.prepareCreateCustomer({
        internalBillingAccountId: "ba_2",
        approval: { approvalId: "", actionType: "" },
      }),
    StripeApprovalRequiredError,
  );
  // Com aprovação válida, PREPARA (não executa) sem tocar a rede.
  const prepared = provider.prepareCreateCustomer({
    internalBillingAccountId: "ba_2",
    approval: { approvalId: "appr_42", actionType: "billing.invoice.issue" },
  });
  assert.equal(prepared.operation, "create_customer");
  assert.equal(prepared.approval.approvalId, "appr_42");
  assert(prepared.idempotencyKey.length > 0);
});

// ===========================================================================
// CASO 18 — IDEMPOTENCY KEY estável em tentativas repetidas (idempotência externa)
// ===========================================================================
await check("18 · idempotency key determinística (mesma intenção -> mesma key)", () => {
  const cfg = loadStripeConfig(readyEnv({ STRIPE_SANDBOX_WRITE_ENABLED: "true" }));
  const provider = createStripeProvider({
    config: cfg,
    fetchImpl: (() => {
      throw new Error("NETWORK FORBIDDEN IN SMOKE");
    }) as unknown as typeof fetch,
  });
  const approval: HumanApprovalProof = { approvalId: "appr_99", actionType: "billing.invoice.issue" };
  const a = provider.prepareCreateCustomer({ internalBillingAccountId: "ba_stable", approval });
  const b = provider.prepareCreateCustomer({ internalBillingAccountId: "ba_stable", approval });
  assert.equal(a.idempotencyKey, b.idempotencyKey, "mesma intenção => mesma key");
  assert.equal(a.idempotencyKey, buildIdempotencyKey("create_customer", "ba_stable"));
  // Sem timestamp/random na key (determinística).
  assert(!/\d{10,}/.test(a.idempotencyKey) || a.idempotencyKey.includes("ba_stable"));
  const sub = provider.prepareCreateSubscription({
    internalSubscriptionId: "sub_stable",
    externalCustomerId: "cus_1",
    externalPriceId: "price_1",
    approval,
  });
  assert.equal(sub.idempotencyKey, buildIdempotencyKey("create_subscription", "sub_stable"));
  assert.notEqual(a.idempotencyKey, sub.idempotencyKey, "operações diferentes => keys diferentes");
});

// ===========================================================================
// CASO 19 — RECONCILIAÇÃO não altera preço/plano/acesso (CA-B7)
// ===========================================================================
await check("19 · reconciliação só reporta divergências (não altera nada)", async () => {
  const invoiceId = "in_recon_001";
  await refsStore.upsertRef({
    provider: "stripe",
    environment: "sandbox",
    internalType: "billing_invoice",
    internalId: "binv-recon-001",
    externalObjectType: "invoice",
    externalObjectId: invoiceId,
  });
  // Snapshot externo 'paid' mas interno ainda 'open' + valor divergente.
  const report = await reconcileSandbox(
    {
      internalInvoices: [{ internalInvoiceId: "binv-recon-001", status: "open", amountCents: 10000 }],
      externalInvoices: [{ externalInvoiceId: invoiceId, status: "paid", amountCents: 12000 }],
    },
    { refsStore },
  );
  assert.equal(report.inSync, false);
  assert(report.divergences.some((d) => d.kind === "STATUS_MISMATCH"), "deve detectar status mismatch");
  assert(report.divergences.some((d) => d.kind === "AMOUNT_MISMATCH"), "deve detectar amount mismatch");
  // O estado interno NÃO mudou: a fatura mapeada continua 'open' (reconciliação é read-only).
  const refStill = await refsStore.findByExternal({
    provider: "stripe",
    environment: "sandbox",
    externalObjectType: "invoice",
    externalObjectId: invoiceId,
  });
  assert.equal(refStill?.internalId, "binv-recon-001", "vínculo intocado");
  // Em sync quando tudo bate.
  const ok = await reconcileSandbox(
    {
      internalInvoices: [{ internalInvoiceId: "binv-recon-001", status: "paid", amountCents: 12000 }],
      externalInvoices: [{ externalInvoiceId: invoiceId, status: "paid", amountCents: 12000 }],
    },
    { refsStore },
  );
  assert.equal(ok.inSync, true);
});

// ===========================================================================
// CASO 20 — persistência/log NÃO contém segredo nem corpo bruto (CA-B2 + Art. II)
// ===========================================================================
await check("20 · nem segredo nem corpo bruto em persistência/config serializada", async () => {
  // (a) Config serializada NUNCA contém o valor da chave/segredo.
  const cfg = loadStripeConfig(readyEnv());
  const serializedCfg = JSON.stringify(cfg);
  assert(!serializedCfg.includes(TEST_SECRET_KEY), "JSON da config NÃO pode conter a secret key");
  assert(!serializedCfg.includes(TEST_WEBHOOK_SECRET), "JSON da config NÃO pode conter o webhook secret");
  assert(serializedCfg.includes("\"secretKeyPresent\":true"), "só booleans de presença são expostos");
  // (b) Varredura GERAL de toda a tabela de eventos: nenhum segredo/marcador.
  const allRows = db!.prepare("SELECT * FROM billing_external_events").all() as Array<Record<string, unknown>>;
  const dump = JSON.stringify(allRows);
  assert(!dump.includes(TEST_SECRET_KEY), "tabela de eventos NÃO pode conter secret key");
  assert(!dump.includes(TEST_WEBHOOK_SECRET), "tabela de eventos NÃO pode conter webhook secret");
  assert(!dump.includes("RAW_BODY_MARKER"), "tabela de eventos NÃO pode conter corpo bruto/marcador");
  assert(!dump.includes("example.com"), "tabela de eventos NÃO pode conter PII de corpo bruto");
  // (c) Nenhuma coluna de payload bruto existe no schema (só payload_hash).
  const cols = db!.prepare("PRAGMA table_info(billing_external_events)").all() as Array<{ name: string }>;
  const colNames = cols.map((c) => c.name);
  assert(colNames.includes("payload_hash"), "deve existir payload_hash");
  assert(!colNames.some((n) => /payload(_body|_raw|_json)?$/.test(n) && n !== "payload_hash"), "sem coluna de corpo bruto");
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

if (failures > 0) {
  console.error(`\n[stripe:sandbox] ${failures} verificação(ões) falharam.`);
  process.exit(1);
}
console.log(`\n[stripe:sandbox] Stripe Sandbox Subscription Sync (Fase B.1) — 20/20 verificações passaram (offline, sem rede, sem segredo real).`);
process.exit(0);
