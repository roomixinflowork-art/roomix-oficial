// Smoke OFFLINE — Billing Monthly Invoice Scheduler (Incremento I4). Domínio A.
//
// SEM REDE, SEM SEGREDO, SEM PROVIDER REAL. Usa um SQLite TEMP com caminho ÚNICO
// por execução (process.pid), roda as migrations reais e REMOVE o arquivo
// (+ WAL/SHM/journal) no fim. Insere fixtures mínimas (tenant/org/property/plans/
// subscriptions) e exercita o generateMonthlyInvoices contra o store concreto.
//
// PROVA EXPLICITAMENTE (um check cada):
//   • idempotência: rodar 2x não duplica a fatura do período;
//   • não cria para assinatura CANCELADA/SUSPENSA;
//   • snapshot de valor/moeda na fatura emitida;
//   • outbox + audit registrados (sinks injetáveis) só quando cria;
//   • provider selecionado pelo método (stripe/btg/manual);
//   • zero Domínio B (grep no fonte do scheduler/store);
//   • zero rede (não há import/uso de fetch nos módulos do scheduler).
//
// Imprime 'X/N passaram' e sai 0 só se todos passarem.
// Rodar: `npx tsx scripts/billing-scheduler-smoke.ts`.

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// --- DB temporário ÚNICO por execução: configurar ANTES de qualquer import -----
const ROOT = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const TMP_DB_REL = `./data/_i4_scheduler_smoke_${process.pid}.sqlite`;
const TMP_DB_ABS = path.resolve(ROOT, "data", `_i4_scheduler_smoke_${process.pid}.sqlite`);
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
fs.mkdirSync(path.dirname(TMP_DB_ABS), { recursive: true });
process.env.DATABASE_URL = `file:${TMP_DB_REL}`;
process.env.ROOMIX_DATABASE_PROVIDER = "sqlite";
delete process.env.NODE_ENV;

import { runMigrations } from "../server/db/migrate.ts";
import { openRoomixDatabase, type RoomixDatabase } from "../server/db/database.ts";
import {
  generateMonthlyInvoices,
  periodKeyForDate,
  selectProviderForMethod,
  type SchedulerAuditEvent,
  type SchedulerOutboxEvent,
} from "../server/billing/scheduler/billingInvoiceScheduler.ts";
import { createSqliteBillingInvoiceSchedulerDeps } from "../server/billing/scheduler/billingInvoiceSchedulerStore.ts";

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

// --- Fixtures: tenant/org/property/plans/subscriptions ------------------------
const TENANT = "tenant-i4";
const ORG = "org-i4";
const PROP = "prop-i4";
const WS = "ws-i4";
const NOW = Date.parse("2026-06-21T12:00:00.000Z");
const PERIOD = periodKeyForDate(NOW);

const seed = (db: RoomixDatabase) => {
  const iso = new Date(NOW).toISOString();
  db.prepare("INSERT INTO tenants (id, name, created_at, updated_at) VALUES (?, 'I4 Tenant', ?, ?)").run(TENANT, iso, iso);
  db.prepare(
    "INSERT INTO organizations (id, tenant_id, name, plan_code, created_at, updated_at) VALUES (?, ?, 'I4 Org', 'growth', ?, ?)",
  ).run(ORG, TENANT, iso, iso);
  db.prepare(
    `INSERT INTO properties (id, tenant_id, organization_id, workspace_id, name, code, currency, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'I4 Property', 'I4-PROP', 'BRL', ?, ?)`,
  ).run(PROP, TENANT, ORG, WS, iso, iso);

  // Planos com snapshot de valor/moeda em limits_json.
  const plans: Array<[string, string, string, number, string]> = [
    ["plan-growth-i4", "growth-i4", "Plano Growth I4", 299, "BRL"],
    ["plan-evolution-i4", "evolution-i4", "Plano Evolution I4", 499, "BRL"],
    ["plan-usd-i4", "usd-i4", "Plano USD I4", 80, "USD"],
  ];
  for (const [id, code, name, amount, currency] of plans) {
    db.prepare(
      "INSERT INTO plans (id, code, name, limits_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).run(id, code, name, JSON.stringify({ monthlyAmount: amount, currency }), iso, iso);
  }

  // Assinaturas: 3 ATIVAS (active/past_due/trial), 1 cancelada, 1 suspensa.
  const subs: Array<[string, string, string]> = [
    ["sub-active-i4", "plan-growth-i4", "active"],
    ["sub-pastdue-i4", "plan-evolution-i4", "past_due"],
    ["sub-trial-i4", "plan-usd-i4", "trial"],
    ["sub-cancelled-i4", "plan-growth-i4", "cancelled"],
    ["sub-suspended-i4", "plan-evolution-i4", "suspended"],
  ];
  for (const [id, planId, status] of subs) {
    db.prepare(
      `INSERT INTO subscriptions (id, tenant_id, organization_id, property_id, plan_id, status, current_period_start, current_period_end, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, TENANT, ORG, PROP, planId, status, iso, iso, iso, iso);
  }

  // Sinal de provider: a assinatura past_due tem um vínculo externo 'stripe'.
  db.prepare(
    `INSERT INTO billing_external_refs
       (id, provider, environment, internal_type, internal_id, external_object_type, external_object_id, created_at)
     VALUES (?, 'stripe', 'sandbox', 'subscription', 'sub-pastdue-i4', 'subscription', 'sub_ext_i4', ?)`,
  ).run(`bxref-${crypto.randomUUID()}`, iso);
};

// --- Setup --------------------------------------------------------------------
const db: RoomixDatabase = openRoomixDatabase();
runMigrations(db);
seed(db);

type Captured = { outbox: SchedulerOutboxEvent[]; audit: SchedulerAuditEvent[] };
const makeDeps = (capture: Captured) =>
  createSqliteBillingInvoiceSchedulerDeps(db, {
    enqueueOutbox: (e) => void capture.outbox.push(e),
    recordAudit: (e) => void capture.audit.push(e),
  });

const countInvoices = () =>
  (db.prepare("SELECT COUNT(*) AS n FROM billing_invoices").get() as { n: number }).n;
const countPeriods = () =>
  (db.prepare("SELECT COUNT(*) AS n FROM billing_invoice_periods").get() as { n: number }).n;

// ===========================================================================
// 01 — provider selection pelo método (puro)
// ===========================================================================
await check("01 · seleção de provider por método (stripe/btg/manual)", () => {
  assert.equal(selectProviderForMethod("stripe"), "stripe");
  assert.equal(selectProviderForMethod("card"), "stripe");
  assert.equal(selectProviderForMethod("btg"), "btg");
  assert.equal(selectProviderForMethod("pix"), "btg");
  assert.equal(selectProviderForMethod("boleto"), "btg");
  assert.equal(selectProviderForMethod(null), "manual");
  assert.equal(selectProviderForMethod("desconhecido"), "manual");
});

// ===========================================================================
// 02 — primeira rodada cria faturas só para ATIVAS (3), pula 2
// ===========================================================================
const firstCapture: Captured = { outbox: [], audit: [] };
await check("02 · 1ª rodada cria faturas só para ATIVAS (3 criadas, 2 puladas)", async () => {
  const summary = await generateMonthlyInvoices(makeDeps(firstCapture), { nowMs: NOW });
  assert.equal(summary.scanned, 5, `escaneou 5 assinaturas, viu ${summary.scanned}`);
  assert.equal(summary.created, 3, `criou 3 (active/past_due/trial), viu ${summary.created}`);
  assert.equal(summary.skipped, 2, `pulou 2 (cancelled/suspended), viu ${summary.skipped}`);
  assert.equal(summary.errors, 0, `zero erros, viu ${summary.errors}`);
  assert.equal(countInvoices(), 3, "3 faturas persistidas");
  assert.equal(countPeriods(), 3, "3 vínculos de período persistidos");
});

// ===========================================================================
// 03 — NÃO cria para assinatura cancelada/suspensa
// ===========================================================================
await check("03 · não cria fatura para assinatura cancelada/suspensa", () => {
  const cancelled = db
    .prepare("SELECT COUNT(*) AS n FROM billing_invoice_periods WHERE subscription_id IN ('sub-cancelled-i4','sub-suspended-i4')")
    .get() as { n: number };
  assert.equal(cancelled.n, 0, "nenhum período para cancelled/suspended");
  const skippedReasons = firstCapture.audit
    .filter((e) => e.action === "billing.scheduler.invoice_skipped")
    .map((e) => e.reason);
  assert(skippedReasons.includes("SUBSCRIPTION_NOT_BILLABLE"), "audit deve registrar SUBSCRIPTION_NOT_BILLABLE");
});

// ===========================================================================
// 04 — snapshot de valor + moeda na fatura emitida
// ===========================================================================
await check("04 · snapshot de valor/moeda por plano na fatura", () => {
  const active = db
    .prepare("SELECT amount, currency FROM billing_invoices WHERE id = (SELECT invoice_id FROM billing_invoice_periods WHERE subscription_id = 'sub-active-i4')")
    .get() as { amount: number; currency: string };
  assert.equal(Number(active.amount), 299, "valor do plano growth");
  assert.equal(active.currency, "BRL", "moeda do plano growth");

  const usd = db
    .prepare("SELECT amount, currency FROM billing_invoices WHERE id = (SELECT invoice_id FROM billing_invoice_periods WHERE subscription_id = 'sub-trial-i4')")
    .get() as { amount: number; currency: string };
  assert.equal(Number(usd.amount), 80, "valor do plano USD");
  assert.equal(usd.currency, "USD", "moeda do plano USD (snapshot, não default)");
});

// ===========================================================================
// 05 — provider selection persistido (past_due => stripe via ref externa)
// ===========================================================================
await check("05 · provider selecionado pelo método persistido (stripe via ref)", () => {
  const period = db
    .prepare("SELECT provider FROM billing_invoice_periods WHERE subscription_id = 'sub-pastdue-i4'")
    .get() as { provider: string };
  assert.equal(period.provider, "stripe", "past_due com ref stripe => provider stripe");

  const manual = db
    .prepare("SELECT provider FROM billing_invoice_periods WHERE subscription_id = 'sub-active-i4'")
    .get() as { provider: string };
  assert.equal(manual.provider, "manual", "sem método/ref => manual");
});

// ===========================================================================
// 06 — outbox + audit registrados na criação
// ===========================================================================
await check("06 · outbox + audit registrados (3 criações)", () => {
  assert.equal(firstCapture.outbox.length, 3, "3 eventos de outbox (1 por fatura criada)");
  for (const e of firstCapture.outbox) {
    assert.equal(e.kind, "billing.invoice.generated");
    assert(e.invoiceId && e.subscriptionId && e.periodKey, "outbox deve conter ids/período");
  }
  const created = firstCapture.audit.filter((e) => e.action === "billing.scheduler.invoice_created");
  assert.equal(created.length, 3, "3 audits de criação");
});

// ===========================================================================
// 07 — IDEMPOTÊNCIA: rodar de novo NÃO duplica
// ===========================================================================
const secondCapture: Captured = { outbox: [], audit: [] };
await check("07 · idempotência — 2ª rodada não duplica fatura do período", async () => {
  const invoicesBefore = countInvoices();
  const periodsBefore = countPeriods();
  const summary = await generateMonthlyInvoices(makeDeps(secondCapture), { nowMs: NOW });
  assert.equal(summary.created, 0, `2ª rodada não cria nada, viu ${summary.created}`);
  assert.equal(summary.skipped, 5, `pula todas as 5 (3 já existem + 2 não faturáveis), viu ${summary.skipped}`);
  assert.equal(countInvoices(), invoicesBefore, "total de faturas inalterado");
  assert.equal(countPeriods(), periodsBefore, "total de períodos inalterado");
  assert.equal(secondCapture.outbox.length, 0, "2ª rodada não enfileira outbox (nada criado)");
  const already = secondCapture.audit.filter((e) => e.reason === "ALREADY_EXISTS");
  assert.equal(already.length, 3, "3 audits ALREADY_EXISTS para as ativas");
});

// ===========================================================================
// 08 — execução concorrente simulada não duplica (Promise.all)
// ===========================================================================
await check("08 · execução concorrente (Promise.all) não duplica", async () => {
  const cap1: Captured = { outbox: [], audit: [] };
  const cap2: Captured = { outbox: [], audit: [] };
  const before = countPeriods();
  await Promise.all([
    generateMonthlyInvoices(makeDeps(cap1), { nowMs: NOW }),
    generateMonthlyInvoices(makeDeps(cap2), { nowMs: NOW }),
  ]);
  assert.equal(countPeriods(), before, "concorrência não cria novos períodos");
  assert.equal(cap1.outbox.length + cap2.outbox.length, 0, "nenhuma criação sob concorrência (já existem)");
});

// ===========================================================================
// 09 — novo período (mês seguinte) cria novas faturas (idempotência é POR período)
// ===========================================================================
await check("09 · novo período cria novas faturas (idempotência é por período)", async () => {
  const NEXT = Date.parse("2026-07-21T12:00:00.000Z");
  assert.notEqual(periodKeyForDate(NEXT), PERIOD, "período de julho difere de junho");
  const cap: Captured = { outbox: [], audit: [] };
  const summary = await generateMonthlyInvoices(makeDeps(cap), { nowMs: NEXT });
  assert.equal(summary.created, 3, "3 novas faturas no novo período");
  assert.equal(countPeriods(), 6, "agora 6 períodos no total (3 jun + 3 jul)");
});

// ===========================================================================
// 10 — nenhuma fatura marcada 'paid' pelo scheduler
// ===========================================================================
await check("10 · scheduler NUNCA marca fatura como paid", () => {
  const paid = db.prepare("SELECT COUNT(*) AS n FROM billing_invoices WHERE status = 'paid'").get() as { n: number };
  assert.equal(paid.n, 0, "nenhuma fatura paid (exige evidência, não é papel do scheduler)");
  const allOpen = db.prepare("SELECT COUNT(*) AS n FROM billing_invoices WHERE status = 'open'").get() as { n: number };
  assert.equal(allOpen.n, 6, "todas as 6 faturas em 'open'");
});

// ===========================================================================
// 11 — resumo é sanitizado (sem PII/segredo; campos esperados)
// ===========================================================================
await check("11 · resumo sanitizado (estrutura esperada, sem PII)", async () => {
  const cap: Captured = { outbox: [], audit: [] };
  const summary = await generateMonthlyInvoices(makeDeps(cap), { nowMs: NOW });
  const dump = JSON.stringify(summary).toLowerCase();
  for (const forbidden of ["password", "secret", "token", "@", "cpf", "cnpj"]) {
    assert(!dump.includes(forbidden), `resumo não pode conter ${forbidden}`);
  }
  assert(Array.isArray(summary.results), "resumo expõe results[]");
  assert(typeof summary.created === "number" && typeof summary.skipped === "number" && typeof summary.errors === "number");
});

// ===========================================================================
// 12 — ZERO Domínio B no fonte do scheduler/store (grep)
// ===========================================================================
await check("12 · zero referência ao Domínio B no fonte do scheduler", () => {
  const forbidden = ["payment_records", "payment_gateway_connections", "payment_webhook_events", "mercado_pago", "infinitepay"];
  const files = [
    path.join(ROOT, "server", "billing", "scheduler", "billingInvoiceScheduler.ts"),
    path.join(ROOT, "server", "billing", "scheduler", "billingInvoiceSchedulerStore.ts"),
    path.join(ROOT, "server", "db", "migrations", "sqlite", "043_billing_invoice_periods.sql"),
    path.join(ROOT, "server", "db", "migrations", "postgres", "042_billing_invoice_periods.sql"),
  ];
  for (const f of files) {
    const isSql = f.endsWith(".sql");
    const code = fs
      .readFileSync(f, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, " ")
      .replace(isSql ? /--.*$/gm : /\/\/.*$/gm, " ")
      .toLowerCase();
    for (const token of forbidden) {
      assert(!code.includes(token), `${path.basename(f)} referencia Domínio B: ${token}`);
    }
  }
});

// ===========================================================================
// 13 — ZERO rede: nenhum uso de fetch/http nos módulos do scheduler
// ===========================================================================
await check("13 · zero rede no scheduler (sem fetch/http/https/net)", () => {
  for (const name of ["billingInvoiceScheduler.ts", "billingInvoiceSchedulerStore.ts"]) {
    const code = fs.readFileSync(path.join(ROOT, "server", "billing", "scheduler", name), "utf8");
    assert(!/\bfetch\s*\(/.test(code), `${name} não pode chamar fetch`);
    assert(!/from\s+["']node:(http|https|net|dns|tls)["']/.test(code), `${name} não pode importar rede`);
    assert(!/require\(\s*["'](http|https|net|node:http|node:https)["']\s*\)/.test(code), `${name} não pode require rede`);
  }
});

// --- Teardown -----------------------------------------------------------------
try {
  db.close();
} catch {
  /* ignore */
}
removeTempDb();

const total = passed + failures;
console.log(`\n[billing:i4:scheduler] ${passed}/${total} passaram (offline, sem rede, sem segredo).`);
if (failures > 0) {
  console.error(`[billing:i4:scheduler] ${failures} verificação(ões) falharam.`);
  process.exit(1);
}
console.log("[billing:i4:scheduler] todas as verificações passaram.");
process.exit(0);
