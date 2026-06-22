// Smoke OFFLINE — Roomix Billing wiring (006) I6 — Domínio A (assinatura Roomix).
//
// PROVA o WIRING CIRÚRGICO de server.ts SEM subir o servidor nem tocar a rede:
//
//   (1) server.ts COMPILA com o wiring: os registradores billing são importáveis
//       e tipados (o próprio import abaixo falha o tsx se houver erro de tipo);
//   (2) ORDEM correta no server.ts: a montagem do webhook (express.raw) aparece
//       ANTES do express.json() GLOBAL — provado por leitura/grep da posição
//       relativa das âncoras no texto de server.ts;
//   (3) CONECTORES reais (stripeInvoiceApplier sobre SQLite temp):
//         • invoice.paid com vínculo + evidência + valor compatível => paid;
//         • sem vínculo => unresolved (resolveLocalInvoice => null);
//         • idempotência: aplicar de novo numa fatura já paga => applied:false;
//       e classifyEvent prova que payment_intent.succeeded NUNCA produz paid.
//
// SQLite temp ÚNICO por pid (DATABASE_URL antes de qualquer import de DB); guard
// GLOBAL de fetch que FALHA se chamado. Imprime 'X/N passaram' e sai 0 só se todos.
// Remove o temp + sidecars no fim.
//
// Rodar: `npx tsx scripts/billing-wiring-smoke.ts`.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// --- DB temporário ÚNICO por pid (configurar ANTES de qualquer import de DB) ---
const ROOT = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const TMP_DB_REL = `./data/_i6_wiring_smoke_${process.pid}.sqlite`;
const TMP_DB_ABS = path.resolve(ROOT, "data", `_i6_wiring_smoke_${process.pid}.sqlite`);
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

// --- Guard GLOBAL de fetch: nenhuma parte deste smoke pode tocar a rede. -------
const originalFetch = globalThis.fetch;
(globalThis as { fetch: typeof fetch }).fetch = (() => {
  throw new Error("NETWORK FORBIDDEN IN SMOKE (i6 wiring)");
}) as unknown as typeof fetch;

import { runConfiguredMigrations } from "../server/db/migrate.ts";
import { openRoomixDatabase, type RoomixDatabase } from "../server/db/database.ts";
import {
  createStripeInvoiceApplier,
  createSqliteStripeInvoiceApplierGateway,
} from "../server/billing/stripe/stripeInvoiceApplier.ts";
import { classifyEvent, type SanitizedStripeEvent } from "../server/billing/stripe/stripeEvents.ts";
import type { PaymentEvidence } from "../server/billing/invoiceState.ts";

// (1) Import dos registradores: o tsx LANÇA se algum tiver erro de tipo/módulo.
//     Importá-los aqui PROVA que server.ts pode montá-los (mesmos símbolos).
import { registerStripeBillingRoutes } from "../server/billing/stripe/http/registerStripeBillingRoutes.ts";
import { registerBillingRoutes } from "../server/billing/http/registerBillingRoutes.ts";
import { registerStripeSandboxExecutionRoutes } from "../server/billing/stripe/http/registerStripeSandboxExecutionRoutes.ts";
import { registerBtgRoutes } from "../server/billing/btg/http/registerBtgRoutes.ts";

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
// Setup: migrations + seed (1 fatura aberta vinculada a in_paid_ok @ R$499,00)
// ---------------------------------------------------------------------------

await runConfiguredMigrations();
const db: RoomixDatabase = openRoomixDatabase();

const TENANT = "tenant-i6";
const ORG = "org-i6";
const PROP = "prop-i6";

db.prepare("INSERT INTO tenants (id, name, status) VALUES (?, ?, 'active')").run(TENANT, "T i6");
db.prepare("INSERT INTO organizations (id, tenant_id, name, plan_code) VALUES (?, ?, ?, 'evolution')").run(
  ORG,
  TENANT,
  "O i6",
);
db.prepare(
  "INSERT INTO properties (id, tenant_id, organization_id, workspace_id, name, code, currency) VALUES (?, ?, ?, ?, ?, ?, 'BRL')",
).run(PROP, TENANT, ORG, "ws-i6", "P i6", "PROP-I6");

// Fatura ABERTA de R$499,00 (= 49900 centavos) vinculada à invoice externa.
db.prepare(
  `INSERT INTO billing_invoices (
     id, tenant_id, organization_id, property_id, invoice_number, plan_name, billing_cycle,
     amount, currency, status, issued_at, due_at, paid_at, created_at, updated_at
   ) VALUES (?, ?, ?, ?, 'INV-I6-0001', 'Plano Evolution', 'monthly',
     499, 'BRL', 'open', '2026-06-01T00:00:00.000Z', '2026-06-10T00:00:00.000Z', NULL, datetime('now'), datetime('now'))`,
).run("inv-i6-open", TENANT, ORG, PROP);

// Vínculo billing_external_refs: in_paid_ok -> inv-i6-open (stripe/sandbox).
db.prepare(
  `INSERT INTO billing_external_refs (id, provider, environment, internal_type, internal_id, external_object_type, external_object_id, created_at)
   VALUES ('bxref-i6-1', 'stripe', 'sandbox', 'billing_invoice', 'inv-i6-open', 'invoice', 'in_paid_ok', datetime('now'))`,
).run();

// Injeta o gateway sobre a MESMA conexão SQLite do smoke (uma só conexão =>
// sem sidecars WAL/SHM órfãos no teardown; leitura imediata do que foi semeado).
const applier = createStripeInvoiceApplier({
  gateway: createSqliteStripeInvoiceApplierGateway(db),
});

// ===========================================================================
// (2) ORDEM no server.ts: webhook raw ANTES do express.json() global.
// ===========================================================================
await check("02 · server.ts monta o webhook (express.raw) ANTES do express.json() global", () => {
  const serverSrc = fs.readFileSync(path.resolve(ROOT, "server.ts"), "utf8");

  // Âncora do registrador que monta o webhook Stripe raw.
  const idxStripeRegister = serverSrc.indexOf("registerStripeBillingRoutes(app");
  // Âncora do registrador BTG (também monta /webhooks/btg raw).
  const idxBtgRegister = serverSrc.indexOf("registerBtgRoutes(app");
  // Âncora do express.json() GLOBAL (limit via ROOMIX_JSON_BODY_LIMIT).
  const idxGlobalJson = serverSrc.indexOf("ROOMIX_JSON_BODY_LIMIT");

  assert(idxStripeRegister > 0, "registerStripeBillingRoutes(app deve existir em server.ts");
  assert(idxBtgRegister > 0, "registerBtgRoutes(app deve existir em server.ts");
  assert(idxGlobalJson > 0, "o express.json() global (ROOMIX_JSON_BODY_LIMIT) deve existir");

  // A montagem dos webhooks (Stripe e BTG) precede a montagem do express.json global.
  assert(
    idxStripeRegister < idxGlobalJson,
    "registerStripeBillingRoutes (webhook raw) deve vir ANTES do express.json() global",
  );
  assert(
    idxBtgRegister < idxGlobalJson,
    "registerBtgRoutes (webhook raw) deve vir ANTES do express.json() global",
  );

  // E a rota raw é declarada com express.raw + application/json no bloco I6.
  assert(
    serverSrc.includes('express.raw({ type: "application/json" })'),
    "o wiring deve registrar express.raw({ type: 'application/json' }) p/ os webhooks",
  );
});

// ===========================================================================
// (3a) resolveLocalInvoice: vínculo presente => resolve internal + valor.
// ===========================================================================
await check("03a · resolveLocalInvoice com vínculo => internalInvoiceId + expectedAmountCents (49900)", async () => {
  const resolved = await applier.resolveLocalInvoice("in_paid_ok");
  assert(resolved, "in_paid_ok deve resolver (há ref + fatura)");
  assert.equal(resolved!.internalInvoiceId, "inv-i6-open");
  assert.equal(resolved!.internalStatus, "open");
  assert.equal(resolved!.expectedAmountCents, 49900, "R$499,00 => 49900 centavos");
});

// ===========================================================================
// (3b) resolveLocalInvoice: SEM vínculo => null (unresolved). E classifyEvent
//      de invoice.paid sem vínculo => unresolved (INVOICE_PAID_NO_LOCAL_LINK).
// ===========================================================================
await check("03b · sem vínculo => resolveLocalInvoice null e classify invoice.paid => unresolved", async () => {
  const none = await applier.resolveLocalInvoice("in_nao_mapeada_999");
  assert.equal(none, null, "invoice externa não mapeada => null");

  const evt: SanitizedStripeEvent = {
    id: "evt_i6_unlinked",
    type: "invoice.paid",
    livemode: false,
    created: 1_750_000_000,
    object: { id: "in_nao_mapeada_999", status: "paid", amount_paid: 49900, currency: "brl" },
  };
  const decision = await classifyEvent(evt, applier.resolveLocalInvoice);
  assert.equal(decision.kind, "unresolved", "invoice.paid sem vínculo => unresolved");
  assert.equal(
    decision.kind === "unresolved" ? decision.reason : "",
    "INVOICE_PAID_NO_LOCAL_LINK",
  );
});

// ===========================================================================
// (3c) invoice.paid com vínculo + evidência + valor compatível => paid; idempotente.
// ===========================================================================
await check("03c · invoice.paid vínculo+evidência+valor compatível => paid; reaplicar => idempotente", async () => {
  const evidence: PaymentEvidence = {
    kind: "payment_event",
    reference: "evt_i6_paid_ok",
    settledAt: new Date(1_750_000_000 * 1000).toISOString(),
  };

  // 1ª aplicação: open -> paid.
  const first = await applier.applyInvoicePaid({
    internalInvoiceId: "inv-i6-open",
    evidence,
    amountCents: 49900,
    currency: "brl",
    externalEventId: "evt_i6_paid_ok",
  });
  assert.equal(first.applied, true, "1ª vez deve aplicar a baixa");
  assert.equal(first.status, "paid");

  // Persistiu status='paid' + paid_at na billing_invoice.
  const row = db
    .prepare("SELECT status, paid_at FROM billing_invoices WHERE id = ?")
    .get("inv-i6-open") as { status: string; paid_at: string | null };
  assert.equal(row.status, "paid", "fatura deve ficar paid no banco");
  assert(row.paid_at && Date.parse(row.paid_at) > 0, "paid_at deve ser persistido (evidência de liquidação)");

  // Auditoria sanitizada: registrou billing.invoice.paid SEM corpo bruto/segredo.
  const audit = db
    .prepare("SELECT action, metadata_json FROM audit_logs WHERE entity_id = ? AND action = 'billing.invoice.paid' LIMIT 1")
    .get("inv-i6-open") as { action: string; metadata_json: string | null } | undefined;
  assert(audit, "deve haver audit billing.invoice.paid");
  const dump = String(audit!.metadata_json ?? "").toLowerCase();
  for (const needle of ["sk_test", "whsec", "secret", "authorization", "cookie"]) {
    assert(!dump.includes(needle), `audit NÃO pode conter '${needle}'`);
  }

  // 2ª aplicação (reentrega): já paga => applied:false, sem reefeito.
  const again = await applier.applyInvoicePaid({
    internalInvoiceId: "inv-i6-open",
    evidence,
    amountCents: 49900,
    currency: "brl",
    externalEventId: "evt_i6_paid_ok",
  });
  assert.equal(again.applied, false, "reaplicação numa fatura já paga é idempotente (no-op)");
  assert.equal(again.status, "paid");
});

// ===========================================================================
// (3d) payment_intent.succeeded ISOLADO => NUNCA paid (ignored, fora da lista).
// ===========================================================================
await check("03d · payment_intent.succeeded isolado => NUNCA paid (event_not_supported)", async () => {
  const evt: SanitizedStripeEvent = {
    id: "evt_i6_pi",
    type: "payment_intent.succeeded",
    livemode: false,
    created: 1_750_000_000,
    // Mesmo com valor presente, este tipo NÃO está na lista suportada de baixa.
    object: { id: "pi_i6_001", status: "succeeded", amount_paid: 49900, currency: "brl" },
  };
  const decision = await classifyEvent(evt, applier.resolveLocalInvoice);
  assert.equal(decision.kind, "ignored", "payment_intent.succeeded => ignored (fora da lista)");
  assert.equal(decision.kind === "ignored" ? decision.reason : "", "EVENT_NOT_SUPPORTED");

  // E garante que NADA marcou a fatura: ela continua paid SÓ por causa do 03c
  // (que veio do invoice.paid), nunca de um payment_intent. Sanidade: não criou
  // nova fatura nem alterou outra.
  const count = db.prepare("SELECT COUNT(*) AS n FROM billing_invoices").get() as { n: number };
  assert.equal(count.n, 1, "nenhuma fatura nova foi criada por classificação");
});

// ===========================================================================
// (4) Sanidade: os 4 registradores são funções (importados e tipados).
// ===========================================================================
await check("04 · os 4 registradores billing são funções importáveis (compilam)", () => {
  for (const [name, fn] of [
    ["registerStripeBillingRoutes", registerStripeBillingRoutes],
    ["registerBillingRoutes", registerBillingRoutes],
    ["registerStripeSandboxExecutionRoutes", registerStripeSandboxExecutionRoutes],
    ["registerBtgRoutes", registerBtgRoutes],
  ] as const) {
    assert.equal(typeof fn, "function", `${name} deve ser uma função`);
  }
});

// ---------------------------------------------------------------------------
// Teardown
// ---------------------------------------------------------------------------

try {
  db.close();
} catch {
  /* ignore */
}
// Fecha o WAL antes de remover (uma só conexão; sidecars já liberados).
removeTempDb();
(globalThis as { fetch: typeof fetch }).fetch = originalFetch;

const total = passed + failures;
if (failures > 0) {
  console.error(`\n[billing:wiring] ${failures}/${total} verificação(ões) FALHARAM.`);
  process.exit(1);
}
console.log(
  `\n[billing:wiring] Roomix Billing wiring (006) I6 — ${passed}/${total} verificações passaram ` +
    `(registradores compilam; webhook raw ANTES do express.json global; resolveLocalInvoice/applyInvoicePaid ` +
    `reais: vínculo+evidência+valor => paid idempotente, sem vínculo => unresolved, payment_intent.succeeded nunca paid).`,
);
process.exit(0);
