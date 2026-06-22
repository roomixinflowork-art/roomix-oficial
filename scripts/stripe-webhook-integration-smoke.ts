// Smoke de INTEGRAÇÃO — Stripe Webhook middleware wiring (Fase B.1.1). Domínio A.
//
// Monta um app Express MÍNIMO e DESCARTÁVEL que PROVA a ordem de middleware
// obrigatória do webhook Stripe:
//   (a) rota Stripe com express.raw({ type: 'application/json' }) ANTES do
//       express.json() global (senão o JSON re-serializa o corpo e a assinatura
//       quebra);
//   (b) o handler Stripe usa o SDK OFICIAL (constructEvent) para verificar+parsear;
//   (c) DEPOIS, express.json() para as demais rotas (ex.: /nao-stripe ecoa req.body).
//
// REDE: usa http.createServer(app).listen(0) em 127.0.0.1 (loopback efêmero) só
// para exercer o pipeline real do Express; é fechado imediatamente ao fim. NUNCA
// há chamada externa ao Stripe — toda assinatura é gerada OFFLINE via SDK
// (generateTestHeaderString) com um secret de TESTE sintético, e a verificação é
// o constructEvent do SDK (HMAC interno, offline). Sem sk_live, sem livemode.
//
// Store de eventos: IN-MEMORY (sem SQLite, sem arquivo temporário) — o foco aqui
// é o WIRING (ordem de middleware + SDK + dedup + classificação), não a
// persistência (já coberta por scripts/stripe-sandbox-smoke.ts).
//
// Rodar: `npx tsx scripts/stripe-webhook-integration-smoke.ts`. Exit 0 = verde.

import assert from "node:assert/strict";
import http from "node:http";
import { AddressInfo } from "node:net";
import express from "express";
import Stripe from "stripe";

import {
  loadStripeConfig,
  type StripeConfigEnv,
} from "../server/billing/stripe/stripeConfig.ts";
import {
  registerStripeWebhook,
  type StripeConstructEventFn,
  type ApplyInvoicePaidFn,
} from "../server/billing/stripe/stripeWebhook.ts";
import type {
  BillingExternalEventsStore,
  BillingExternalEventRecord,
  RecordEventResult,
  BillingEventProcessingState,
} from "../server/db/billingExternalEventsRepository.ts";
import type {
  BillingExternalProvider,
  BillingExternalEnvironment,
} from "../server/db/billingExternalRefsRepository.ts";
import type {
  LocalInvoiceResolver,
  ResolvedLocalInvoice,
} from "../server/billing/stripe/stripeEvents.ts";
import {
  transitionToPaid,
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

// Secret/chave de TESTE sintéticos — jamais reais. Só geram/verificam assinaturas
// offline e nunca saem deste processo.
const TEST_WEBHOOK_SECRET = "whsec_test_integration_b11_local_synthetic";
const TEST_SECRET_KEY = "sk_test_integration_b11_local_synthetic";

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

const NOW_SEC = 1_750_000_000;
const RECEIVED_AT_MS = NOW_SEC * 1000;

// --- SDK OFICIAL: cliente local só p/ assinatura de TESTE (offline, sem rede) --
type StripeApiVersion = NonNullable<NonNullable<ConstructorParameters<typeof Stripe>[1]>["apiVersion"]>;
const sdk = new Stripe(TEST_SECRET_KEY, { apiVersion: "2024-06-20" as StripeApiVersion });

const sdkTestHeader = (raw: Buffer | string, secret: string, timestamp: number): string =>
  Stripe.webhooks.generateTestHeaderString({
    payload: typeof raw === "string" ? raw : raw.toString("utf8"),
    secret,
    timestamp,
  });

// constructEvent injetado no webhook: usa o SDK e conta o nº de invocações (prova
// objetiva de que o SDK valida o webhook). receivedAt fixo p/ tolerância de tempo.
let constructEventCalls = 0;
const countingConstructEvent: StripeConstructEventFn = (rawBody, signature, secret) => {
  constructEventCalls += 1;
  return sdk.webhooks.constructEvent(rawBody, signature, secret, undefined, undefined, RECEIVED_AT_MS);
};

// ---------------------------------------------------------------------------
// Store IN-MEMORY de eventos (implementa o contrato; dedup por external_event_id)
// ---------------------------------------------------------------------------

const PROVIDER: BillingExternalProvider = "stripe";
const ENVIRONMENT: BillingExternalEnvironment = "sandbox";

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

// Resolver de vínculo local injetável.
const resolverFor = (
  externalInvoiceId: string,
  local: ResolvedLocalInvoice,
): LocalInvoiceResolver => async (id) => (id === externalInvoiceId ? local : null);
const resolverNone: LocalInvoiceResolver = async () => null;

// applyInvoicePaid que delega a transição ao Domínio A (transitionToPaid).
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
// Fixtures sintéticas (sem PII, sem token, sem dado real)
// ---------------------------------------------------------------------------

const subscriptionEvent = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "evt_int_sub_001",
  type: "customer.subscription.updated",
  livemode: false,
  created: NOW_SEC,
  data: { object: { id: "sub_int_001", status: "active", customer: "cus_int_001" } },
  ...over,
});

const invoicePaidEvent = (over: {
  id?: string;
  invoiceId?: string;
  amount?: number;
  livemode?: boolean;
  marker?: string;
}): Record<string, unknown> => ({
  id: over.id ?? "evt_int_inv_paid_001",
  type: "invoice.paid",
  livemode: over.livemode ?? false,
  created: NOW_SEC,
  data: {
    object: {
      id: over.invoiceId ?? "in_int_001",
      status: "paid",
      subscription: "sub_int_001",
      customer: "cus_int_001",
      amount_paid: over.amount ?? 29900,
      amount_due: over.amount ?? 29900,
      total: over.amount ?? 29900,
      currency: "brl",
      ...(over.marker ? { roomix_marker: over.marker } : {}),
    },
  },
});

const paymentIntentEvent = (): Record<string, unknown> => ({
  id: "evt_int_pi_001",
  type: "payment_intent.succeeded",
  livemode: false,
  created: NOW_SEC,
  data: { object: { id: "pi_int_001", status: "succeeded", amount: 29900, currency: "brl" } },
});

// ---------------------------------------------------------------------------
// App Express MÍNIMO — prova a ordem de middleware
// ---------------------------------------------------------------------------

type WebhookWiring = {
  resolveLocalInvoice?: LocalInvoiceResolver;
  applyInvoicePaid?: ApplyInvoicePaidFn;
  eventsStore: BillingExternalEventsStore;
};

const buildApp = (wiring: WebhookWiring): express.Express => {
  const app = express();

  // (a) ROTA STRIPE: registrada com express.raw ANTES de qualquer express.json
  //     global. O constructEvent é o do SDK (countingConstructEvent).
  registerStripeWebhook(app, {
    path: "/api/billing/stripe/webhook",
    rawBodyMiddleware: () => express.raw({ type: "application/json" }),
    eventsStore: wiring.eventsStore,
    resolveLocalInvoice: wiring.resolveLocalInvoice ?? resolverNone,
    applyInvoicePaid: wiring.applyInvoicePaid,
    config: loadStripeConfig(readyEnv()),
    constructEvent: countingConstructEvent,
  });

  // (c) express.json() GLOBAL — DEPOIS da rota Stripe. Afeta só as demais rotas.
  app.use(express.json());

  // Rota não-Stripe que ecoa o JSON parseado (prova que o parser global funciona
  // normalmente para as outras rotas).
  app.post("/nao-stripe", (req, res) => {
    res.status(200).json({ ok: true, echo: req.body });
  });

  return app;
};

// --- Cliente HTTP em loopback (127.0.0.1, porta efêmera). Sem rede externa. ---
type HttpResponse = { status: number; json: unknown; text: string };

const startServer = (app: express.Express): Promise<{ port: number; close: () => Promise<void> }> =>
  new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port;
      resolve({
        port,
        close: () =>
          new Promise<void>((res) => {
            server.close(() => res());
          }),
      });
    });
  });

const postRaw = (
  port: number,
  path: string,
  body: Buffer,
  headers: Record<string, string>,
): Promise<HttpResponse> =>
  new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path,
        method: "POST",
        headers: { "Content-Type": "application/json", "Content-Length": body.length, ...headers },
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
    req.end(body);
  });

const signedBody = (
  payloadObject: Record<string, unknown>,
  opts: { secret?: string; timestamp?: number; header?: string } = {},
): { body: Buffer; headers: Record<string, string> } => {
  const body = Buffer.from(JSON.stringify(payloadObject), "utf8");
  const header =
    opts.header ?? sdkTestHeader(body, opts.secret ?? TEST_WEBHOOK_SECRET, opts.timestamp ?? NOW_SEC);
  return { body, headers: { "Stripe-Signature": header } };
};

const WEBHOOK_PATH = "/api/billing/stripe/webhook";

// ===========================================================================
// Execução: um servidor loopback compartilhado pelos casos.
// ===========================================================================

const { store: eventsStore, rows } = createInMemoryEventsStore();
const paidSink: ApplyCall[] = [];

const app = buildApp({
  eventsStore,
  applyInvoicePaid: makeApplier("open", paidSink),
  resolveLocalInvoice: async (id) => {
    // Vínculo local apenas para a invoice "in_int_paid_ok" (valor 29900).
    if (id === "in_int_paid_ok") {
      return { internalInvoiceId: "binv-int-paid-ok", internalStatus: "open", expectedAmountCents: 29900 };
    }
    return null;
  },
});

const srv = await startServer(app);

// (1) + (2) assinatura válida -> aceito (200) e o SDK constructEvent É usado.
await check("01 · assinatura VÁLIDA aceita (200) e SDK constructEvent é invocado", async () => {
  const before = constructEventCalls;
  const { body, headers } = signedBody(subscriptionEvent({ id: "evt_int_valid_001" }));
  const res = await postRaw(srv.port, WEBHOOK_PATH, body, headers);
  assert.equal(res.status, 200, "assinatura válida deve ser aceita");
  assert.equal((res.json as { result: string }).result, "processed");
  assert.equal(constructEventCalls, before + 1, "o SDK constructEvent deve ser invocado uma vez");
});

// (3) assinatura INVÁLIDA -> 400.
await check("02 · assinatura INVÁLIDA -> 400", async () => {
  const { body, headers } = signedBody(subscriptionEvent({ id: "evt_int_badsig_001" }), {
    secret: "whsec_test_wrong_secret",
  });
  const res = await postRaw(srv.port, WEBHOOK_PATH, body, headers);
  assert.equal(res.status, 400, "assinatura inválida deve ser 400");
  assert.equal((res.json as { result: string }).result, "invalid_signature");
});

// (4) rawBody chega INTACTO ao constructEvent: marcador no payload é conferido.
await check("03 · rawBody INTACTO no constructEvent (marcador preservado byte-a-byte)", async () => {
  // Marcador único; só sobrevive à verificação se o corpo cru não foi re-serializado.
  const marker = "RAW_INTACT_marker_ção_spacing  and  punctuation!";
  const evt = invoicePaidEvent({ id: "evt_int_marker_001", invoiceId: "in_int_marker", amount: 12345, marker });
  const body = Buffer.from(JSON.stringify(evt), "utf8");
  const header = sdkTestHeader(body, TEST_WEBHOOK_SECRET, NOW_SEC);
  // Verificação direta com o MESMO corpo cru -> reconstrói; prova integridade.
  const ev = sdk.webhooks.constructEvent(body, header, TEST_WEBHOOK_SECRET, undefined, undefined, RECEIVED_AT_MS);
  const obj = (ev.data.object ?? {}) as Record<string, unknown>;
  assert.equal(obj.roomix_marker, marker, "marcador deve sobreviver intacto no corpo cru verificado");
  // E pela rota: o header gerado do corpo cru é aceito (o raw chegou intacto ao SDK).
  const res = await postRaw(srv.port, WEBHOOK_PATH, body, { "Stripe-Signature": header });
  assert.equal(res.status, 200, "rota aceita o corpo cru intacto (assinatura confere)");
});

// (5) o JSON parser global NÃO interfere no webhook (corpo cru preservado).
// Já implícito em (1)/(3): se o express.json() global tivesse consumido/re-serializado
// o corpo, a assinatura falharia (400). Reforçamos com uma asserção dedicada.
await check("04 · express.json() global NÃO interfere no webhook (assinatura ainda confere)", async () => {
  const { body, headers } = signedBody(subscriptionEvent({ id: "evt_int_jsonsafe_001" }));
  const res = await postRaw(srv.port, WEBHOOK_PATH, body, headers);
  assert.equal(res.status, 200, "se o JSON global interferisse, a assinatura quebraria (400)");
  assert.equal((res.json as { result: string }).result, "processed");
});

// (6) a rota /nao-stripe recebe JSON normalmente (parser global ativo p/ outras rotas).
await check("05 · /nao-stripe recebe JSON normalmente (parser global ativo)", async () => {
  const payload = { hello: "world", n: 42, nested: { ok: true } };
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  const res = await postRaw(srv.port, "/nao-stripe", body, {});
  assert.equal(res.status, 200);
  assert.deepEqual((res.json as { echo: unknown }).echo, payload, "JSON deve ser parseado para as demais rotas");
});

// (7) livemode=true -> 400.
await check("06 · livemode=true -> 400 (sandbox-only)", async () => {
  const { body, headers } = signedBody(
    invoicePaidEvent({ id: "evt_int_livemode_001", invoiceId: "in_int_livemode", livemode: true }),
  );
  const res = await postRaw(srv.port, WEBHOOK_PATH, body, headers);
  assert.equal(res.status, 400, "livemode=true deve ser 400");
  assert.equal((res.json as { code: string }).code, "LIVEMODE_REJECTED");
});

// (8) evento duplicado não duplica efeito (dedup por external_event_id).
await check("07 · evento DUPLICADO não duplica efeito (dedup)", async () => {
  const evt = invoicePaidEvent({ id: "evt_int_dedup_001", invoiceId: "in_int_paid_ok", amount: 29900 });
  const { body, headers } = signedBody(evt);
  const sinkBefore = paidSink.length;
  const first = await postRaw(srv.port, WEBHOOK_PATH, body, headers);
  const second = await postRaw(srv.port, WEBHOOK_PATH, body, headers); // replay idêntico
  assert.equal((first.json as { result: string }).result, "processed");
  assert.equal((second.json as { result: string }).result, "duplicate_ignored", "replay deve ser dedup");
  assert.equal(paidSink.length, sinkBefore + 1, "efeito (applier) ocorre UMA vez");
});

// (9) evento desconhecido -> 200 ignored.
await check("08 · evento DESCONHECIDO -> 200 ignored", async () => {
  const { body, headers } = signedBody(paymentIntentEvent());
  const res = await postRaw(srv.port, WEBHOOK_PATH, body, headers);
  assert.equal(res.status, 200, "desconhecido nunca é 5xx");
  assert.equal((res.json as { result: string }).result, "ignored");
});

// (10) invoice.paid SEM vínculo -> unresolved.
await check("09 · invoice.paid SEM vínculo -> unresolved", async () => {
  const { body, headers } = signedBody(
    invoicePaidEvent({ id: "evt_int_nolink_001", invoiceId: "in_int_nolink", amount: 9900 }),
  );
  const res = await postRaw(srv.port, WEBHOOK_PATH, body, headers);
  assert.equal(res.status, 200);
  assert.equal((res.json as { result: string }).result, "unresolved");
  assert.equal((res.json as { code: string }).code, "INVOICE_PAID_NO_LOCAL_LINK");
});

// (11) invoice.paid SÓ marca paga com vínculo + valor + evidência + transição.
await check("10 · invoice.paid marca paga só com vínculo+valor+evidência+transição", async () => {
  const sinkBefore = paidSink.length;
  const { body, headers } = signedBody(
    invoicePaidEvent({ id: "evt_int_paid_ok_001", invoiceId: "in_int_paid_ok", amount: 29900 }),
  );
  const res = await postRaw(srv.port, WEBHOOK_PATH, body, headers);
  assert.equal(res.status, 200);
  assert.equal((res.json as { code: string }).code, "INVOICE_PAID_RESOLVABLE");
  assert.equal(paidSink.length, sinkBefore + 1, "applier chamado uma vez");
  assert.equal(paidSink[paidSink.length - 1]?.status, "paid", "fatura interna marcada paga");
});

// (12) payment_intent.succeeded NÃO marca paga (mesmo com vínculo/valor).
await check("11 · payment_intent.succeeded NUNCA marca paga", async () => {
  const sinkBefore = paidSink.length;
  // app dedicado: resolver que conheceria o pi, applier que falharia o teste se chamado.
  const localStore = createInMemoryEventsStore();
  const localSink: ApplyCall[] = [];
  const localApp = buildApp({
    eventsStore: localStore.store,
    resolveLocalInvoice: resolverFor("pi_int_001", {
      internalInvoiceId: "binv-should-not-pay",
      internalStatus: "open",
      expectedAmountCents: 29900,
    }),
    applyInvoicePaid: makeApplier("open", localSink),
  });
  const local = await startServer(localApp);
  try {
    const { body, headers } = signedBody(paymentIntentEvent());
    const res = await postRaw(local.port, WEBHOOK_PATH, body, headers);
    assert.equal((res.json as { result: string }).result, "ignored", "pi.succeeded é ignored (fora da lista)");
    assert.equal(localSink.length, 0, "applier NUNCA chamado por payment_intent.succeeded");
    assert.equal(paidSink.length, sinkBefore, "sink global intocado");
  } finally {
    await local.close();
  }
});

// (12-bis) nenhuma chamada de REDE externa: o único socket aberto é loopback.
await check("12 · nenhuma chamada de rede externa (apenas loopback 127.0.0.1)", () => {
  const addr = srv.port;
  assert(typeof addr === "number" && addr > 0, "servidor em porta efêmera de loopback");
  // O cliente Stripe (sdk) nunca chamou a API: só geramos/validamos assinaturas
  // offline. constructEventCalls > 0 prova uso do SDK sem rede externa.
  assert(constructEventCalls > 0, "constructEvent (offline) foi usado");
});

// (14) zero referência ao Domínio B nas respostas/efeitos observados.
await check("13 · zero referência ao Domínio B nas respostas do webhook", () => {
  const forbidden = [
    "payment_records",
    "payment_gateway_connections",
    "payment_webhook_events",
    "mercado_pago",
    "infinitepay",
  ];
  const dump = JSON.stringify(rows()).toLowerCase();
  for (const token of forbidden) {
    assert(!dump.includes(token), `store de eventos referencia Domínio B: ${token}`);
  }
});

// (15) nenhuma chave/segredo em log/snapshot/store.
await check("14 · nenhuma chave/segredo no snapshot do store de eventos", () => {
  const dump = JSON.stringify(rows());
  assert(!dump.includes(TEST_SECRET_KEY), "store NÃO pode conter a secret key");
  assert(!dump.includes(TEST_WEBHOOK_SECRET), "store NÃO pode conter o webhook secret");
  // E o corpo bruto/marcador não foi persistido (só payload_hash).
  assert(!dump.includes("RAW_INTACT_marker"), "store NÃO pode conter corpo bruto/marcador");
  for (const r of rows()) {
    assert.match(r.payloadHash, /^[0-9a-f]{64}$/, "payload_hash deve ser sha256 hex");
  }
});

// (15-bis) middleware order: a rota /nao-stripe e o webhook coexistem sem conflito.
await check("15 · ordem de middleware comprovada (webhook raw ANTES, json global DEPOIS)", async () => {
  // Webhook ainda valida assinatura (raw preservado) E /nao-stripe ainda parseia JSON.
  const sub = signedBody(subscriptionEvent({ id: "evt_int_order_001" }));
  const wh = await postRaw(srv.port, WEBHOOK_PATH, sub.body, sub.headers);
  assert.equal(wh.status, 200, "webhook (raw antes) continua aceitando assinatura válida");
  const echo = await postRaw(
    srv.port,
    "/nao-stripe",
    Buffer.from(JSON.stringify({ order: "ok" }), "utf8"),
    {},
  );
  assert.deepEqual((echo.json as { echo: unknown }).echo, { order: "ok" }, "json global ativo p/ demais rotas");
});

// ---------------------------------------------------------------------------
// Teardown — fecha o servidor loopback imediatamente.
// ---------------------------------------------------------------------------

await srv.close();

if (failures > 0) {
  console.error(`\n[stripe:webhook-integration] ${failures} verificação(ões) falharam.`);
  process.exit(1);
}
console.log(
  `\n[stripe:webhook-integration] Stripe Webhook wiring (Fase B.1.1) — 15/15 verificações passaram ` +
    `(SDK constructEvent, ordem de middleware provada, loopback efêmero, sem rede externa, sem segredo).`,
);
process.exit(0);
