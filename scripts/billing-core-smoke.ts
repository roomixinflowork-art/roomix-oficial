// Smoke — Billing & Payments Core Foundation (Fase A). Cobre os critérios de
// aceitação CA-1..CA-9 da spec sobre as regras financeiras críticas do Domínio A
// (assinatura Roomix), usando os módulos puros + o catálogo de aprovação. Rápido,
// sem rede, sem provedor real. Rodar: `npx tsx scripts/billing-core-smoke.ts`.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  computeInvoiceMetrics,
  computeMrr,
  hasSettlementEvidence,
  type InvoiceMetricInput,
} from "../server/billing/billingMetrics.ts";
import {
  assertTransition,
  canTransition,
  transitionToPaid,
  InvalidInvoiceTransitionError,
  MissingPaymentEvidenceError,
  type PaymentEvidence,
} from "../server/billing/invoiceState.ts";
import { manualBillingProvider } from "../server/billing/providers/manual.ts";
import {
  getApprovalActionDefinition,
  dispatchApprovedAction,
  listApprovalActionCatalog,
} from "../server/approvalDispatcher.ts";

let failures = 0;
const check = (label: string, fn: () => void | Promise<void>) =>
  Promise.resolve()
    .then(fn)
    .then(() => console.log(`  ok  ${label}`))
    .catch((e) => {
      failures += 1;
      console.error(`FAIL  ${label}: ${e instanceof Error ? e.message : String(e)}`);
    });

const NOW = Date.parse("2026-06-20T12:00:00.000Z");
const inv = (over: Partial<InvoiceMetricInput>): InvoiceMetricInput => ({
  status: "open",
  amount: 100,
  dueAt: "2026-07-01T00:00:00.000Z",
  paidAt: null,
  ...over,
});

await check("CA-2 · Recebido SÓ com evidência (paid + paidAt)", () => {
  // 'paid' sem paidAt NÃO conta como recebido (não há evidência de liquidação).
  assert.equal(hasSettlementEvidence(inv({ status: "paid", paidAt: null })), false);
  assert.equal(hasSettlementEvidence(inv({ status: "paid", paidAt: "2026-06-10T00:00:00Z" })), true);
  const m = computeInvoiceMetrics([inv({ status: "paid", amount: 500, paidAt: null })], NOW);
  assert.equal(m.recebido, 0, "paid sem paidAt nao pode ser recebido");
});

await check("CA-3 · métricas Faturado/Recebido/Em aberto/Vencidos corretas", () => {
  const invoices: InvoiceMetricInput[] = [
    inv({ status: "paid", amount: 200, paidAt: "2026-06-05T00:00:00Z" }), // recebido
    inv({ status: "open", amount: 100, dueAt: "2026-07-10T00:00:00Z" }), // em aberto (futuro)
    inv({ status: "open", amount: 50, dueAt: "2026-06-01T00:00:00Z" }), // vencido (open + passado)
    inv({ status: "overdue", amount: 30, dueAt: "2026-06-01T00:00:00Z" }), // vencido
    inv({ status: "draft", amount: 999, dueAt: null }), // NAO emitida -> nao entra em faturado
    inv({ status: "cancelled", amount: 999 }), // nao entra
  ];
  const m = computeInvoiceMetrics(invoices, NOW);
  assert.equal(m.faturado, 380, `faturado=${m.faturado} (emitidas: 200+100+50+30)`);
  assert.equal(m.recebido, 200, `recebido=${m.recebido}`);
  assert.equal(m.emAberto, 100, `emAberto=${m.emAberto}`);
  assert.equal(m.vencidos, 80, `vencidos=${m.vencidos} (50+30)`);
});

await check("regra 5 · MRR inclui active+past_due, exclui suspended/cancelled/trial", () => {
  const mrr = computeMrr([
    { status: "active", monthlyAmount: 299 },
    { status: "past_due", monthlyAmount: 199 }, // inadimplencia NAO sai do MRR
    { status: "suspended", monthlyAmount: 999 },
    { status: "cancelled", monthlyAmount: 999 },
    { status: "trial", monthlyAmount: 999 },
  ]);
  assert.equal(mrr, 498, `mrr=${mrr} (299+199)`);
});

await check("CA-8 · transições de fatura válidas e inválidas", () => {
  assert.equal(canTransition("draft", "open"), true);
  assert.equal(canTransition("open", "paid"), true);
  assert.equal(canTransition("open", "overdue"), true);
  assert.equal(canTransition("paid", "open"), false); // terminal
  assert.equal(canTransition("draft", "paid"), false); // precisa emitir antes
  assert.throws(() => assertTransition("paid", "open"), InvalidInvoiceTransitionError);
});

await check("CA-2/regra 7 · 'paid' exige transição válida E evidência", () => {
  const good: PaymentEvidence = { kind: "payment_event", reference: "evt_123", settledAt: "2026-06-10T00:00:00Z" };
  assert.deepEqual(transitionToPaid("open", good), { status: "paid", paidAt: "2026-06-10T00:00:00Z" });
  // sem evidência:
  assert.throws(() => transitionToPaid("open", null as unknown as PaymentEvidence), MissingPaymentEvidenceError);
  // tipo de evidência inválido (tentativa/checkout não é aceito):
  assert.throws(
    () => transitionToPaid("open", { kind: "checkout_started" as never, reference: "x", settledAt: "2026-06-10T00:00:00Z" }),
    MissingPaymentEvidenceError,
  );
  // transição inválida (de draft direto pra paid):
  assert.throws(() => transitionToPaid("draft", good), InvalidInvoiceTransitionError);
});

await check("CA-7 · ações de billing são DEFERRED (ACTION_NOT_WIRED) + audit gated", async () => {
  const def = getApprovalActionDefinition("billing.invoice.mark_paid");
  assert(def, "billing.invoice.mark_paid deve estar no catalogo");
  assert.equal(def.wired, false, "deve ser deferred na Fase A");
  assert.equal(typeof (def as { execute?: unknown }).execute, "undefined", "sem executor na Fase A");
  // catalogo exposto a UI lista as acoes de billing
  const catalog = listApprovalActionCatalog().map((d) => d.actionType);
  for (const a of ["billing.invoice.issue", "billing.plan.change", "billing.refund", "billing.writeoff"]) {
    assert(catalog.includes(a), `catalogo deve conter ${a}`);
  }
  // tentar executar uma acao aprovada porem deferred -> ACTION_NOT_WIRED
  const record = { status: "approved", actionType: "billing.invoice.mark_paid" } as never;
  const outcome = await dispatchApprovedAction(record, { recordAgentAudit: async () => {} });
  assert.equal(outcome.status, "failed");
  assert.equal((outcome as { error: string }).error, "ACTION_NOT_WIRED");
});

await check("CA-6 · provider manual NÃO finge processamento nem confirma pagamento", async () => {
  const status = await manualBillingProvider.status();
  assert.equal(status.connected, false);
  assert.equal(await manualBillingProvider.getInvoice(), null);
  assert.equal(await manualBillingProvider.getSubscription(), null);
  assert.equal(await manualBillingProvider.ingest(), null, "nunca produz evidencia automaticamente");
});

await check("CA-1 · segregação A×B — código de billing NÃO referencia o Domínio B", () => {
  const root = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
  const forbidden = ["payment_records", "payment_gateway_connections", "payment_webhook_events", "mercado_pago", "infinitepay"];
  const billingFiles: string[] = [];
  const billingDir = path.join(root, "server", "billing");
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".ts")) billingFiles.push(p);
    }
  };
  walk(billingDir);
  billingFiles.push(
    path.join(root, "server", "db", "migrations", "postgres", "036_billing_account_foundation.sql"),
    path.join(root, "server", "db", "migrations", "postgres", "037_billing_invoice_subscription_and_lines.sql"),
  );
  assert(billingFiles.length >= 6, "deve haver arquivos de billing");
  for (const f of billingFiles) {
    const isSql = f.endsWith(".sql");
    // Verifica CÓDIGO/SQL real, não comentários de documentação (que podem citar
    // o Domínio B justamente para explicar a separação).
    const code = readFileSync(f, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, " ")
      .replace(isSql ? /--.*$/gm : /\/\/.*$/gm, " ")
      .toLowerCase();
    for (const token of forbidden) {
      assert(!code.includes(token), `${path.basename(f)} referencia (em codigo) o Dominio B: ${token}`);
    }
  }
});

if (failures > 0) {
  console.error(`\n[billing:core] ${failures} verificação(ões) falharam.`);
  process.exit(1);
}
console.log("\n[billing:core] Billing & Payments Core Foundation (Fase A) — todas as verificações passaram.");
