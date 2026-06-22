// Smoke OFFLINE — Stripe Sandbox Approval/Audit Boundary (Fase B.3). Domínio A.
//
// SEM REDE, SEM CHAVE REAL, SEM SEGREDO. Usa um SQLite TEMP com caminho ÚNICO por
// execução (process.pid), roda as migrations, semeia approval_requests via o
// store (proponente service-principal; aprovador superadmin DIFERENTE), e exercita
// a fronteira (executeApprovedStripeSandboxOperation) que PARA em
// 'ready_for_external_execution'. NUNCA toca a rede / Stripe / escrita gated.
//
// persistAudit REAL aponta ao temp SQLite (recordPersistentAuditLog). Uma variante
// LANÇA para provar fail-closed. Prova EXPLICITAMENTE 26 checks rotulados (inclui
// retry pós-falha de audit, estado terminal 'cancelled', invariante state===
// operation.state, PAYLOAD_TAMPERED e ACTOR_MISMATCH); imprime 'X/26 passaram' e
// sai 0 só se todos. Remove o DB temp (+ sidecars) no fim.
//
// Rodar: `npx tsx scripts/stripe-approval-boundary-smoke.ts`.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// --- DB temporário ÚNICO por execução: configurar ANTES de qualquer import ----
const ROOT = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const TMP_DB_REL = `./data/_b3_boundary_smoke_${process.pid}.sqlite`;
const TMP_DB_ABS = path.resolve(ROOT, "data", `_b3_boundary_smoke_${process.pid}.sqlite`);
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
import type { AuthContext } from "../server/security.ts";
import { recordPersistentAuditLog } from "../server/db/tenantRepository.ts";
import { createSqliteApprovalRequestStore } from "../server/db/approvalRequestsRepository.ts";
import { createSqliteBillingProvisioningOperationsStore } from "../server/db/billingProvisioningOperationsRepository.ts";
import {
  loadStripeConfig,
  type StripeConfigEnv,
} from "../server/billing/stripe/stripeConfig.ts";
import {
  buildCustomerCommand,
  buildSubscriptionCommand,
  expectedActionType,
  STRIPE_PROVISION_CUSTOMER_ACTION,
  type StripeSandboxProvisioningCommand,
} from "../server/billing/stripe/stripeProvisioningCommand.ts";
import { ApprovalValidationError } from "../server/billing/stripe/approvalResolver.ts";
import { OperationConflictError } from "../server/db/billingProvisioningOperationsRepository.ts";
import {
  executeApprovedStripeSandboxOperation,
  AuditPersistenceError,
  OperationNotReadyError,
  type BoundaryAuditEvent,
  type PersistAudit,
} from "../server/billing/stripe/stripeSandboxExecutionBoundary.ts";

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

const TEST_SECRET_KEY = "sk_test_b3_boundary_smoke_local_synthetic";
const TEST_WEBHOOK_SECRET = "whsec_test_b3_boundary_smoke_local";

const sandboxEnv = (over: Partial<StripeConfigEnv> = {}): StripeConfigEnv => ({
  STRIPE_ENABLED: "true",
  STRIPE_MODE: "sandbox",
  STRIPE_SECRET_KEY: TEST_SECRET_KEY,
  STRIPE_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
  STRIPE_API_VERSION: "2024-06-20",
  STRIPE_SANDBOX_WRITE_ENABLED: "false", // a fronteira NÃO exige write-enabled
  STRIPE_SANDBOX_SMOKE_ENABLED: "false",
  ...over,
});

const TENANT = "tenant-b3";
const ORG = "org-b3";

// Proponente: service principal (agente). Aprovador: superadmin DIFERENTE.
const proposerCtx: AuthContext = {
  user: { id: "agent:jarvis" } as never,
  actorUserId: "agent:jarvis",
  tenantId: TENANT,
  organizationId: ORG,
  workspaceId: "ws-b3",
  role: "SUPER_ADMIN_ROOMIX" as never,
  securityRole: "SUPER_ADMIN_ROOMIX" as never,
  permissions: [],
  allowedPropertyIds: [],
  canAccessAllProperties: true,
  isServicePrincipal: true,
  agentId: "jarvis",
};

const superadminCtx: AuthContext = {
  user: { id: "user:superadmin" } as never,
  actorUserId: "user:superadmin",
  tenantId: TENANT,
  organizationId: ORG,
  workspaceId: "ws-b3",
  role: "SUPER_ADMIN_ROOMIX" as never,
  securityRole: "SUPER_ADMIN_ROOMIX" as never,
  permissions: [],
  allowedPropertyIds: [],
  canAccessAllProperties: true,
};

const config = loadStripeConfig(sandboxEnv());

// ---------------------------------------------------------------------------
// Setup: migrations + stores
// ---------------------------------------------------------------------------

await runConfiguredMigrations();
const db: RoomixDatabase = openRoomixDatabase();
const approvalStore = createSqliteApprovalRequestStore(db);
const operationsStore = createSqliteBillingProvisioningOperationsStore(db);

// Seed FK roots para audit_logs (tenants/organizations/users). O audit persistente
// referencia tenant/org/actor — sem isto a FK do audit_logs falha.
db.prepare("INSERT INTO tenants (id, name, status) VALUES (?, ?, 'active')").run(TENANT, "B3 Tenant");
db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES (?, ?, ?)").run(ORG, TENANT, "B3 Org");
db.prepare(
  "INSERT INTO users (id, tenant_id, email, name, password_hash, security_role) VALUES (?, ?, ?, ?, ?, 'SUPER_ADMIN_ROOMIX')",
).run(superadminCtx.actorUserId, TENANT, "sa-b3@example.invalid", "B3 SA", "x");

// persistAudit REAL: delega ao helper persistente do projeto (sanitiza metadata).
const realPersistAudit: PersistAudit = (event: BoundaryAuditEvent) => {
  recordPersistentAuditLog(db, {
    tenantId: TENANT,
    organizationId: ORG,
    actorUserId: superadminCtx.actorUserId,
    actorRole: "SUPER_ADMIN_ROOMIX",
    action: event.action,
    eventType: event.action,
    entityType: event.entityType,
    entityId: event.entityId,
    metadata: { ...event.metadata, outcome: event.outcome },
  });
};

// Variante que LANÇA (fail-closed).
const throwingPersistAudit: PersistAudit = () => {
  throw new Error("AUDIT SINK FORCED FAILURE");
};

// Helper: cria + aprova um approval_request com payload canônico {provider,
// environment, operationType, billingAccountId, idempotencyKey} e target correto.
type SeedOpts = {
  operationType: "create_customer" | "create_subscription";
  billingAccountId: string;
  subscriptionId?: string;
  planCode?: string;
  idempotencyKey: string;
  approve?: boolean; // default true
  reject?: boolean;
  provider?: string;
  environment?: string;
  actionTypeOverride?: string;
};

const seedApproval = async (opts: SeedOpts): Promise<string> => {
  const targetEntityType = opts.operationType === "create_customer" ? "billing_account" : "subscription";
  const targetEntityId = opts.operationType === "create_customer" ? opts.billingAccountId : opts.subscriptionId!;
  const created = await approvalStore.create(proposerCtx, {
    agentId: "jarvis",
    actionType: opts.actionTypeOverride ?? expectedActionType(opts.operationType),
    targetEntityType,
    targetEntityId,
    payload: {
      provider: opts.provider ?? "stripe",
      environment: opts.environment ?? "sandbox",
      operationType: opts.operationType,
      billingAccountId: opts.billingAccountId,
      idempotencyKey: opts.idempotencyKey,
    },
    expiresInMinutes: 60,
  });
  if (opts.reject) {
    await approvalStore.reject(superadminCtx, created.id, { note: "rejected for smoke" });
  } else if (opts.approve !== false) {
    await approvalStore.approve(superadminCtx, created.id, { note: "approved for smoke" });
  }
  return created.id;
};

const customerCommand = (over: {
  billingAccountId: string;
  approvalRequestId: string;
  correlationId?: string;
  runId?: string;
  timestamp?: string;
}): StripeSandboxProvisioningCommand =>
  buildCustomerCommand({
    billingAccountId: over.billingAccountId,
    approvalRequestId: over.approvalRequestId,
    requestedBy: "agent:jarvis",
    correlationId: over.correlationId ?? "corr-b3",
    runId: over.runId ?? "run-b3",
    timestamp: over.timestamp ?? new Date(Date.now() + 1000).toISOString(),
  });

const runBoundary = (
  command: StripeSandboxProvisioningCommand,
  persistAudit: PersistAudit = realPersistAudit,
) =>
  executeApprovedStripeSandboxOperation(
    { config, approvalStore, operationsStore, persistAudit },
    superadminCtx,
    command,
  );

// ===========================================================================
// 1 — approval inexistente rejeitada (APPROVAL_NOT_FOUND)
// ===========================================================================
await check("01 · approval inexistente é rejeitada (APPROVAL_NOT_FOUND)", async () => {
  const cmd = customerCommand({ billingAccountId: "ba_nf01", approvalRequestId: "approval-does-not-exist" });
  await assert.rejects(
    () => runBoundary(cmd),
    (e: unknown) => e instanceof ApprovalValidationError && e.code === "APPROVAL_NOT_FOUND",
  );
});

// ===========================================================================
// 2 — pendente (não aprovada) rejeitada
// ===========================================================================
await check("02 · approval pendente é rejeitada (NOT_APPROVED)", async () => {
  const cmd0 = customerCommand({ billingAccountId: "ba_pend02", approvalRequestId: "x" });
  const id = await seedApproval({
    operationType: "create_customer",
    billingAccountId: "ba_pend02",
    idempotencyKey: cmd0.deterministicIdempotencyKey,
    approve: false,
  });
  const cmd = customerCommand({ billingAccountId: "ba_pend02", approvalRequestId: id });
  await assert.rejects(
    () => runBoundary(cmd),
    (e: unknown) => e instanceof ApprovalValidationError && e.code === "NOT_APPROVED",
  );
});

// ===========================================================================
// 3 — negada (rejected) rejeitada (REVOKED)
// ===========================================================================
await check("03 · approval negada é rejeitada (REVOKED)", async () => {
  const cmd0 = customerCommand({ billingAccountId: "ba_rej03", approvalRequestId: "x" });
  const id = await seedApproval({
    operationType: "create_customer",
    billingAccountId: "ba_rej03",
    idempotencyKey: cmd0.deterministicIdempotencyKey,
    reject: true,
  });
  const cmd = customerCommand({ billingAccountId: "ba_rej03", approvalRequestId: id });
  await assert.rejects(
    () => runBoundary(cmd),
    (e: unknown) => e instanceof ApprovalValidationError && e.code === "REVOKED",
  );
});

// ===========================================================================
// 4 — expirada rejeitada (EXPIRED) — mesmo se fosse approved
// ===========================================================================
await check("04 · approval expirada é rejeitada (EXPIRED)", async () => {
  const cmd0 = customerCommand({ billingAccountId: "ba_exp04", approvalRequestId: "x" });
  // Aprova normalmente, depois força expires_at no passado direto no DB.
  const id = await seedApproval({
    operationType: "create_customer",
    billingAccountId: "ba_exp04",
    idempotencyKey: cmd0.deterministicIdempotencyKey,
  });
  db.prepare("UPDATE approval_requests SET expires_at = ? WHERE id = ?").run(
    new Date(Date.now() - 60_000).toISOString(),
    id,
  );
  const cmd = customerCommand({
    billingAccountId: "ba_exp04",
    approvalRequestId: id,
    timestamp: new Date().toISOString(),
  });
  await assert.rejects(
    () => runBoundary(cmd),
    (e: unknown) => e instanceof ApprovalValidationError && e.code === "EXPIRED",
  );
});

// ===========================================================================
// 5 — revogada (operação cancelada / status != approved) tratada como revogada
// ===========================================================================
await check("05 · revogação (status!='approved') é tratada como REVOKED/EXPIRED", async () => {
  // status 'expired' setado manualmente sem ser approved => EXPIRED (revogação).
  const cmd0 = customerCommand({ billingAccountId: "ba_rev05", approvalRequestId: "x" });
  const id = await seedApproval({
    operationType: "create_customer",
    billingAccountId: "ba_rev05",
    idempotencyKey: cmd0.deterministicIdempotencyKey,
  });
  db.prepare("UPDATE approval_requests SET status = 'expired' WHERE id = ?").run(id);
  const cmd = customerCommand({ billingAccountId: "ba_rev05", approvalRequestId: id });
  await assert.rejects(
    () => runBoundary(cmd),
    (e: unknown) => e instanceof ApprovalValidationError && (e.code === "EXPIRED" || e.code === "REVOKED"),
  );
});

// ===========================================================================
// 6 — ação diferente (ACTION_MISMATCH)
// ===========================================================================
await check("06 · actionType divergente é rejeitado (ACTION_MISMATCH)", async () => {
  const cmd0 = customerCommand({ billingAccountId: "ba_act06", approvalRequestId: "x" });
  const id = await seedApproval({
    operationType: "create_customer",
    billingAccountId: "ba_act06",
    idempotencyKey: cmd0.deterministicIdempotencyKey,
    actionTypeOverride: "billing.stripe.subscription.provision", // ação errada p/ customer
  });
  const cmd = customerCommand({ billingAccountId: "ba_act06", approvalRequestId: id });
  await assert.rejects(
    () => runBoundary(cmd),
    (e: unknown) => e instanceof ApprovalValidationError && e.code === "ACTION_MISMATCH",
  );
});

// ===========================================================================
// 7 — billing account diferente (ENTITY_MISMATCH)
// ===========================================================================
await check("07 · billing account divergente é rejeitado (ENTITY_MISMATCH)", async () => {
  // Aprovação amarra ba_real07; o comando usa ba_other07 (key diferente também,
  // mas o entity mismatch é o primeiro a falhar pois a aprovação não existe p/ a key
  // do comando). Para isolar ENTITY_MISMATCH, semeamos com a MESMA key do comando
  // mas target apontando p/ outra entidade.
  const cmd = customerCommand({ billingAccountId: "ba_real07", approvalRequestId: "x" });
  const created = await approvalStore.create(proposerCtx, {
    agentId: "jarvis",
    actionType: STRIPE_PROVISION_CUSTOMER_ACTION,
    targetEntityType: "billing_account",
    targetEntityId: "ba_OTHER07", // entidade divergente
    payload: {
      provider: "stripe",
      environment: "sandbox",
      operationType: "create_customer",
      billingAccountId: "ba_real07",
      idempotencyKey: cmd.deterministicIdempotencyKey,
    },
    expiresInMinutes: 60,
  });
  await approvalStore.approve(superadminCtx, created.id);
  const finalCmd = customerCommand({ billingAccountId: "ba_real07", approvalRequestId: created.id });
  await assert.rejects(
    () => runBoundary(finalCmd),
    (e: unknown) => e instanceof ApprovalValidationError && e.code === "ENTITY_MISMATCH",
  );
});

// ===========================================================================
// 8 — subscription diferente (ENTITY_MISMATCH p/ subscription)
// ===========================================================================
await check("08 · subscription divergente é rejeitada (ENTITY_MISMATCH)", async () => {
  const realCmd = buildSubscriptionCommand({
    billingAccountId: "ba_sub08",
    subscriptionId: "sub_real08",
    planCode: "starter",
    approvalRequestId: "x",
    requestedBy: "agent:jarvis",
    correlationId: "corr-b3",
    runId: "run-b3",
    timestamp: new Date(Date.now() + 1000).toISOString(),
  });
  const created = await approvalStore.create(proposerCtx, {
    agentId: "jarvis",
    actionType: expectedActionType("create_subscription"),
    targetEntityType: "subscription",
    targetEntityId: "sub_OTHER08", // subscription divergente
    payload: {
      provider: "stripe",
      environment: "sandbox",
      operationType: "create_subscription",
      billingAccountId: "ba_sub08",
      idempotencyKey: realCmd.deterministicIdempotencyKey,
    },
    expiresInMinutes: 60,
  });
  await approvalStore.approve(superadminCtx, created.id);
  const finalCmd = buildSubscriptionCommand({
    billingAccountId: "ba_sub08",
    subscriptionId: "sub_real08",
    planCode: "starter",
    approvalRequestId: created.id,
    requestedBy: "agent:jarvis",
    correlationId: "corr-b3",
    runId: "run-b3",
    timestamp: new Date(Date.now() + 1000).toISOString(),
  });
  await assert.rejects(
    () => runBoundary(finalCmd),
    (e: unknown) => e instanceof ApprovalValidationError && e.code === "ENTITY_MISMATCH",
  );
});

// ===========================================================================
// 9 — ambiente diferente (ENVIRONMENT_MISMATCH)
// ===========================================================================
await check("09 · environment divergente é rejeitado (ENVIRONMENT_MISMATCH)", async () => {
  const cmd0 = customerCommand({ billingAccountId: "ba_env09", approvalRequestId: "x" });
  const id = await seedApproval({
    operationType: "create_customer",
    billingAccountId: "ba_env09",
    idempotencyKey: cmd0.deterministicIdempotencyKey,
    environment: "production", // payload diz production; comando é sandbox
  });
  const cmd = customerCommand({ billingAccountId: "ba_env09", approvalRequestId: id });
  await assert.rejects(
    () => runBoundary(cmd),
    (e: unknown) => e instanceof ApprovalValidationError && e.code === "ENVIRONMENT_MISMATCH",
  );
});

// ===========================================================================
// 10 — provider diferente (PROVIDER_MISMATCH)
// ===========================================================================
await check("10 · provider divergente é rejeitado (PROVIDER_MISMATCH)", async () => {
  const cmd0 = customerCommand({ billingAccountId: "ba_prov10", approvalRequestId: "x" });
  const id = await seedApproval({
    operationType: "create_customer",
    billingAccountId: "ba_prov10",
    idempotencyKey: cmd0.deterministicIdempotencyKey,
    provider: "btg", // payload diz btg; comando é stripe
  });
  const cmd = customerCommand({ billingAccountId: "ba_prov10", approvalRequestId: id });
  await assert.rejects(
    () => runBoundary(cmd),
    (e: unknown) => e instanceof ApprovalValidationError && e.code === "PROVIDER_MISMATCH",
  );
});

// ===========================================================================
// 11 — idempotency key diferente (IDEMPOTENCY_MISMATCH)
// ===========================================================================
await check("11 · idempotency key divergente é rejeitada (IDEMPOTENCY_MISMATCH)", async () => {
  const id = await seedApproval({
    operationType: "create_customer",
    billingAccountId: "ba_idem11",
    idempotencyKey: "roomix:stripe:sandbox:create_customer:WRONG_KEY",
  });
  const cmd = customerCommand({ billingAccountId: "ba_idem11", approvalRequestId: id });
  await assert.rejects(
    () => runBoundary(cmd),
    (e: unknown) => e instanceof ApprovalValidationError && e.code === "IDEMPOTENCY_MISMATCH",
  );
});

// ===========================================================================
// 12 — MESMA approval+comando+key => retry idempotente (1 operação, mesma row)
// ===========================================================================
await check("12 · retry idempotente (mesma approval+comando+key => 1 row)", async () => {
  const cmd0 = customerCommand({ billingAccountId: "ba_idem12", approvalRequestId: "x" });
  const id = await seedApproval({
    operationType: "create_customer",
    billingAccountId: "ba_idem12",
    idempotencyKey: cmd0.deterministicIdempotencyKey,
  });
  const cmd = customerCommand({ billingAccountId: "ba_idem12", approvalRequestId: id });
  const r1 = await runBoundary(cmd);
  const r2 = await runBoundary(cmd);
  assert.equal(r1.state, "ready_for_external_execution");
  assert.equal(r2.state, "ready_for_external_execution");
  assert.equal(r1.operation.id, r2.operation.id, "mesma row em retry");
  const rows = db
    .prepare("SELECT COUNT(*) AS n FROM billing_provisioning_operations WHERE idempotency_key = ?")
    .get(cmd.deterministicIdempotencyKey) as { n: number };
  assert.equal(rows.n, 1, "exatamente 1 operação por idempotency key");
});

// ===========================================================================
// 13 — MESMA approval em operação diferente => rejeitada (REPLAY_INCOMPATIBLE)
// ===========================================================================
await check("13 · mesma approval em operação diferente é rejeitada (anti-replay)", async () => {
  // A operação 12 já gravou uma row com a key de ba_idem12 vinculada à approval do
  // check 12. Tentamos REUSAR a MESMA idempotency key amarrada a OUTRA approval.
  const cmd0 = customerCommand({ billingAccountId: "ba_idem12", approvalRequestId: "x" });
  const otherApprovalId = await seedApproval({
    operationType: "create_customer",
    billingAccountId: "ba_idem12",
    idempotencyKey: cmd0.deterministicIdempotencyKey,
  });
  const replayCmd = customerCommand({ billingAccountId: "ba_idem12", approvalRequestId: otherApprovalId });
  await assert.rejects(
    () => runBoundary(replayCmd),
    (e: unknown) =>
      (e instanceof OperationConflictError && e.code === "REPLAY_INCOMPATIBLE") ||
      (e instanceof ApprovalValidationError && e.code === "REPLAY_INCOMPATIBLE"),
  );
});

// ===========================================================================
// 14 — falha da auditoria inicial BLOQUEIA (operação não chega a ready)
// ===========================================================================
await check("14 · falha da auditoria inicial bloqueia (fail-closed)", async () => {
  const cmd0 = customerCommand({ billingAccountId: "ba_fail14", approvalRequestId: "x" });
  const id = await seedApproval({
    operationType: "create_customer",
    billingAccountId: "ba_fail14",
    idempotencyKey: cmd0.deterministicIdempotencyKey,
  });
  const cmd = customerCommand({ billingAccountId: "ba_fail14", approvalRequestId: id });
  await assert.rejects(
    () => runBoundary(cmd, throwingPersistAudit),
    (e: unknown) => e instanceof AuditPersistenceError,
  );
  // A operação NÃO pode ter alcançado ready_for_external_execution.
  const row = db
    .prepare("SELECT state FROM billing_provisioning_operations WHERE idempotency_key = ?")
    .get(cmd.deterministicIdempotencyKey) as { state: string } | undefined;
  assert(row, "a operação foi criada (state 'requested')");
  assert.notEqual(row!.state, "ready_for_external_execution", "NÃO pode ficar pronta");
  assert.notEqual(row!.state, "audit_recorded");
});

// ===========================================================================
// 15 — operação pronta registra audit trail (consulta audit_logs)
// ===========================================================================
await check("15 · operação pronta registra audit trail (audit_logs)", async () => {
  const cmd0 = customerCommand({ billingAccountId: "ba_ok15", approvalRequestId: "x" });
  const id = await seedApproval({
    operationType: "create_customer",
    billingAccountId: "ba_ok15",
    idempotencyKey: cmd0.deterministicIdempotencyKey,
  });
  const cmd = customerCommand({ billingAccountId: "ba_ok15", approvalRequestId: id });
  const res = await runBoundary(cmd);
  assert.equal(res.state, "ready_for_external_execution");
  assert(res.validatedApproval, "ValidatedApproval presente");
  const intent = db
    .prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'billing.stripe.provisioning.intent' AND entity_id = ?")
    .get(res.operation.id) as { n: number };
  const validated = db
    .prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'billing.stripe.provisioning.approval.validated' AND entity_id = ?")
    .get(res.operation.id) as { n: number };
  assert.equal(intent.n, 1, "audita intenção");
  assert.equal(validated.n, 1, "audita approval.validated");
});

// ===========================================================================
// 16 — nenhum segredo/PII no audit_logs nem na operação
// ===========================================================================
await check("16 · sem segredo/PII no audit_logs nem nas operações", () => {
  const auditDump = JSON.stringify(db.prepare("SELECT * FROM audit_logs").all());
  const opsDump = JSON.stringify(db.prepare("SELECT * FROM billing_provisioning_operations").all());
  for (const dump of [auditDump, opsDump]) {
    assert(!dump.includes(TEST_SECRET_KEY), "não pode conter secret key");
    assert(!dump.includes(TEST_WEBHOOK_SECRET), "não pode conter webhook secret");
    assert(!/@gmail|@example\.com|cpf|cnpj|telefone|\bphone\b/i.test(dump), "não pode conter PII");
  }
});

// ===========================================================================
// 17 — nenhuma chamada Stripe (ausência + guard global que explodiria)
// ===========================================================================
await check("17 · nenhuma chamada Stripe (fetch global guard nunca dispara)", async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    throw new Error("NETWORK FORBIDDEN IN B3 BOUNDARY");
  }) as unknown as typeof fetch;
  try {
    const cmd0 = customerCommand({ billingAccountId: "ba_nofetch17", approvalRequestId: "x" });
    const id = await seedApproval({
      operationType: "create_customer",
      billingAccountId: "ba_nofetch17",
      idempotencyKey: cmd0.deterministicIdempotencyKey,
    });
    const cmd = customerCommand({ billingAccountId: "ba_nofetch17", approvalRequestId: id });
    const res = await runBoundary(cmd);
    assert.equal(res.state, "ready_for_external_execution");
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(fetchCalls, 0, "a fronteira NUNCA toca a rede");
  // E o código-fonte da fronteira não chama prepareCreate*/executeGatedWrite/fetch.
  const src = fs.readFileSync(
    path.join(ROOT, "server", "billing", "stripe", "stripeSandboxExecutionBoundary.ts"),
    "utf8",
  )
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/\/\/.*$/gm, " ");
  assert(!/prepareCreate|executeGatedWrite|\bfetch\b/.test(src), "fronteira não invoca escrita/fetch");
});

// ===========================================================================
// 18 — nenhuma alteração de plano/MRR/acesso/invoice paid
// ===========================================================================
await check("18 · não altera plano/MRR/acesso/invoice paid", () => {
  // A fronteira só toca billing_provisioning_operations + audit_logs. Prova que
  // nenhuma invoice foi marcada paga e que tabelas de mrr/acesso seguem vazias.
  const paid = db.prepare("SELECT COUNT(*) AS n FROM billing_invoices WHERE status = 'paid'").get() as { n: number };
  assert.equal(paid.n, 0, "nenhuma invoice marcada paga");
  // mrr/membership tables permanecem vazias; users mantém apenas o seed inicial
  // de FK (1 superadmin), provando que a fronteira não cria/altera acesso.
  const mrrTables = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND (name LIKE '%mrr%' OR name IN ('memberships','user_roles','user_property_access'))")
    .all() as Array<{ name: string }>;
  for (const t of mrrTables) {
    const n = db.prepare(`SELECT COUNT(*) AS n FROM ${t.name}`).get() as { n: number };
    assert.equal(n.n, 0, `tabela ${t.name} intocada`);
  }
  const users = db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number };
  assert.equal(users.n, 1, "users mantém só o seed de FK (fronteira não cria acesso)");
});

// ===========================================================================
// 19 — zero referência a Domínio B nos arquivos server/billing/stripe/* novos
// ===========================================================================
await check("19 · zero referência ao Domínio B nos arquivos B.3", () => {
  const forbidden = ["payment_records", "payment_gateway_connections", "payment_webhook_events", "mercado_pago", "infinitepay"];
  const files = [
    path.join(ROOT, "server", "billing", "stripe", "stripeProvisioningCommand.ts"),
    path.join(ROOT, "server", "billing", "stripe", "approvalResolver.ts"),
    path.join(ROOT, "server", "billing", "stripe", "stripeSandboxExecutionBoundary.ts"),
    path.join(ROOT, "server", "db", "billingProvisioningOperationsRepository.ts"),
  ];
  for (const f of files) {
    const code = fs.readFileSync(f, "utf8").toLowerCase();
    for (const token of forbidden) {
      assert(!code.includes(token), `${path.basename(f)} referencia Domínio B: ${token}`);
    }
  }
});

// ===========================================================================
// 20 — recovery state registrado idempotente (markRecoveryRequired + retry reconcilia)
// ===========================================================================
await check("20 · recovery idempotente (markRecoveryRequired reconcilia pela key)", async () => {
  const cmd0 = customerCommand({ billingAccountId: "ba_rec20", approvalRequestId: "x" });
  const id = await seedApproval({
    operationType: "create_customer",
    billingAccountId: "ba_rec20",
    idempotencyKey: cmd0.deterministicIdempotencyKey,
  });
  const cmd = customerCommand({ billingAccountId: "ba_rec20", approvalRequestId: id });
  const res = await runBoundary(cmd);
  const r1 = await operationsStore.markRecoveryRequired(res.operation.id);
  const r2 = await operationsStore.markRecoveryRequired(res.operation.id);
  assert.equal(r1.state, "persistence_recovery_required");
  assert.equal(r2.state, "persistence_recovery_required", "idempotente");
  // Reconcilia pela key: getByIdempotencyKey devolve a mesma row.
  const reconciled = await operationsStore.getByIdempotencyKey("stripe", "sandbox", cmd.deterministicIdempotencyKey);
  assert.equal(reconciled?.id, res.operation.id, "reconcilia pela idempotency key");
  const rows = db
    .prepare("SELECT COUNT(*) AS n FROM billing_provisioning_operations WHERE idempotency_key = ?")
    .get(cmd.deterministicIdempotencyKey) as { n: number };
  assert.equal(rows.n, 1, "ainda 1 row");
});

// ===========================================================================
// 21 — migrations 040/041 aplicaram (tabela + índices existem)
// ===========================================================================
await check("21 · migrations 040/041 aplicaram (tabela + índices)", () => {
  const tbl = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = 'billing_provisioning_operations'")
    .get() as { name: string } | undefined;
  assert(tbl, "tabela billing_provisioning_operations existe");
  const idxs = db
    .prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name = 'billing_provisioning_operations'")
    .all() as Array<{ name: string }>;
  const names = idxs.map((i) => i.name);
  assert(names.includes("ux_billing_provisioning_operations_idem"), "índice único da idempotency key");
  assert(names.includes("idx_billing_provisioning_operations_approval"), "índice por approval");
  assert(names.includes("idx_billing_provisioning_operations_state"), "índice por estado");
  const applied = db
    .prepare("SELECT COUNT(*) AS n FROM schema_migrations WHERE version = '041_billing_provisioning_operations.sql'")
    .get() as { n: number };
  assert.equal(applied.n, 1, "migration 041 registrada");
});

// ===========================================================================
// 22 — retry após FALHA do intent-audit: 1ª tentativa lança AuditPersistenceError
//      e a row NÃO chega a ready/audit_recorded (fica 'requested'); o RETRY com
//      persistAudit funcional faz a row chegar a 'ready_for_external_execution'
//      E o audit_logs passa a ter intent + approval.validated (count>0). Prova
//      do FIX 2 (fail-closed real no checkpoint + retry re-tenta o audit).
// ===========================================================================
await check("22 · retry após falha do intent-audit re-tenta e só então fica ready", async () => {
  const cmd0 = customerCommand({ billingAccountId: "ba_retry22", approvalRequestId: "x" });
  const id = await seedApproval({
    operationType: "create_customer",
    billingAccountId: "ba_retry22",
    idempotencyKey: cmd0.deterministicIdempotencyKey,
  });
  const cmd = customerCommand({ billingAccountId: "ba_retry22", approvalRequestId: id });

  // 1ª tentativa: intent-audit LANÇA => AuditPersistenceError, row fica 'requested'.
  await assert.rejects(
    () => runBoundary(cmd, throwingPersistAudit),
    (e: unknown) => e instanceof AuditPersistenceError,
  );
  const afterFail = db
    .prepare("SELECT state FROM billing_provisioning_operations WHERE idempotency_key = ?")
    .get(cmd.deterministicIdempotencyKey) as { state: string } | undefined;
  assert(afterFail, "operação criada na 1ª tentativa");
  assert.equal(afterFail!.state, "requested", "FAIL-CLOSED: fica 'requested' (NÃO marca recovery)");
  assert.notEqual(afterFail!.state, "persistence_recovery_required", "NÃO usa recovery em falha de audit pré-ready");

  // Antes do retry: nenhum audit persistido para esta operação.
  const opId = (db
    .prepare("SELECT id FROM billing_provisioning_operations WHERE idempotency_key = ?")
    .get(cmd.deterministicIdempotencyKey) as { id: string }).id;
  const auditsBefore = db
    .prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE entity_id = ? AND action LIKE 'billing.stripe.provisioning.%'")
    .get(opId) as { n: number };
  assert.equal(auditsBefore.n, 0, "nenhum audit persistido enquanto o sink falhava");

  // RETRY com persistAudit funcional: reentra no checkpoint, re-tenta os audits
  // mandatórios e SÓ ENTÃO chega a ready.
  const res = await runBoundary(cmd, realPersistAudit);
  assert.equal(res.state, "ready_for_external_execution", "retry chega a ready");
  assert.equal(res.operation.id, opId, "mesma row (idempotente)");

  const intent = db
    .prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'billing.stripe.provisioning.intent' AND entity_id = ?")
    .get(opId) as { n: number };
  const validated = db
    .prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'billing.stripe.provisioning.approval.validated' AND entity_id = ?")
    .get(opId) as { n: number };
  assert(intent.n > 0, "retry persiste o audit de intenção");
  assert(validated.n > 0, "retry persiste o audit de approval.validated");
});

// ===========================================================================
// 23 — operação 'cancelled' re-submetida => OperationNotReadyError (não ready).
//      Prova do FIX 1 (estado terminal não retorna ready; lança tipado).
// ===========================================================================
await check("23 · operação 'cancelled' re-submetida lança OperationNotReadyError", async () => {
  const cmd0 = customerCommand({ billingAccountId: "ba_cancel23", approvalRequestId: "x" });
  const id = await seedApproval({
    operationType: "create_customer",
    billingAccountId: "ba_cancel23",
    idempotencyKey: cmd0.deterministicIdempotencyKey,
  });
  const cmd = customerCommand({ billingAccountId: "ba_cancel23", approvalRequestId: id });
  const res = await runBoundary(cmd);
  assert.equal(res.state, "ready_for_external_execution");
  // Cancela a operação fora de banda (modela revogação/abandono).
  await operationsStore.cancel(res.operation.id);
  // Re-submeter o MESMO comando agora deve LANÇAR (não retornar ready).
  await assert.rejects(
    () => runBoundary(cmd),
    (e: unknown) => e instanceof OperationNotReadyError && e.code === "OPERATION_NOT_READY" && e.state === "cancelled",
  );
  const after = db
    .prepare("SELECT state FROM billing_provisioning_operations WHERE idempotency_key = ?")
    .get(cmd.deterministicIdempotencyKey) as { state: string };
  assert.equal(after.state, "cancelled", "operação permanece cancelada (fronteira não a ressuscita)");
});

// ===========================================================================
// 24 — o state retornado é SEMPRE === operation.state (fluxo normal E reentrada
//      idempotente de uma op já ready). Prova do FIX 1 (sem hardcode).
// ===========================================================================
await check("24 · state retornado é sempre === operation.state (incl. reentrada idempotente)", async () => {
  const cmd0 = customerCommand({ billingAccountId: "ba_state24", approvalRequestId: "x" });
  const id = await seedApproval({
    operationType: "create_customer",
    billingAccountId: "ba_state24",
    idempotencyKey: cmd0.deterministicIdempotencyKey,
  });
  const cmd = customerCommand({ billingAccountId: "ba_state24", approvalRequestId: id });
  const r1 = await runBoundary(cmd);
  assert.equal(r1.state, r1.operation.state, "fluxo normal: state === operation.state");
  assert.equal(r1.state, "ready_for_external_execution");
  // Reentrada idempotente de uma op já ready: re-resolve a aprovação (read-only)
  // e devolve o ValidatedApproval; o state retornado segue === operation.state.
  const r2 = await runBoundary(cmd);
  assert.equal(r2.state, r2.operation.state, "reentrada: state === operation.state");
  assert.equal(r2.operation.id, r1.operation.id, "mesma row");
  assert(r2.validatedApproval, "reentrada idempotente devolve o ValidatedApproval");
});

// ===========================================================================
// 25 — payload adulterado pós-aprovação => PAYLOAD_TAMPERED (FIX 3a). O resolver
//      recomputa o hash canônico e detecta divergência com o payload_hash gravado.
// ===========================================================================
await check("25 · payload adulterado é rejeitado (PAYLOAD_TAMPERED)", async () => {
  const cmd0 = customerCommand({ billingAccountId: "ba_tamper25", approvalRequestId: "x" });
  const id = await seedApproval({
    operationType: "create_customer",
    billingAccountId: "ba_tamper25",
    idempotencyKey: cmd0.deterministicIdempotencyKey,
  });
  // Adultera o payload_json no DB SEM recomputar o payload_hash (mantém a key
  // canônica para passar o binding de idempotência, mas injeta um campo extra).
  const row = db
    .prepare("SELECT payload_json FROM approval_requests WHERE id = ?")
    .get(id) as { payload_json: string };
  const tampered = { ...JSON.parse(row.payload_json), injected: "tampered_field" };
  db.prepare("UPDATE approval_requests SET payload_json = ? WHERE id = ?").run(JSON.stringify(tampered), id);
  const cmd = customerCommand({ billingAccountId: "ba_tamper25", approvalRequestId: id });
  await assert.rejects(
    () => runBoundary(cmd),
    (e: unknown) => e instanceof ApprovalValidationError && e.code === "PAYLOAD_TAMPERED",
  );
});

// ===========================================================================
// 26 — comando com requestedBy != proposedByActor => ACTOR_MISMATCH (FIX 3b).
// ===========================================================================
await check("26 · requestedBy divergente do proponente é rejeitado (ACTOR_MISMATCH)", async () => {
  const cmd0 = customerCommand({ billingAccountId: "ba_actor26", approvalRequestId: "x" });
  const id = await seedApproval({
    operationType: "create_customer",
    billingAccountId: "ba_actor26",
    idempotencyKey: cmd0.deterministicIdempotencyKey,
  });
  // O proponente das aprovações no seed é 'agent:jarvis'. Forjamos um comando cujo
  // requestedBy diverge (outro ator) — deve falhar ACTOR_MISMATCH.
  const cmd = buildCustomerCommand({
    billingAccountId: "ba_actor26",
    approvalRequestId: id,
    requestedBy: "agent:impostor",
    correlationId: "corr-b3",
    runId: "run-b3",
    timestamp: new Date(Date.now() + 1000).toISOString(),
  });
  await assert.rejects(
    () => runBoundary(cmd),
    (e: unknown) => e instanceof ApprovalValidationError && e.code === "ACTOR_MISMATCH",
  );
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

const EXPECTED_CHECKS = 26;
const total = passed + failures;
console.log(
  `\n[stripe:b3:boundary] ${passed}/${total === EXPECTED_CHECKS ? EXPECTED_CHECKS : total} passaram (offline, sem rede, sem segredo real).`,
);
if (failures > 0) {
  console.error(`[stripe:b3:boundary] ${failures} verificação(ões) falharam.`);
  process.exit(1);
}
if (passed !== EXPECTED_CHECKS) {
  console.error(`[stripe:b3:boundary] esperado ${EXPECTED_CHECKS} checks, executados ${passed}.`);
  process.exit(1);
}
console.log(`[stripe:b3:boundary] ${EXPECTED_CHECKS}/${EXPECTED_CHECKS} passaram.`);
process.exit(0);
