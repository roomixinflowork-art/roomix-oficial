// Smoke OFFLINE — Stripe Sandbox Controlled Execution Wiring (Fase B.4). Domínio A.
//
// SEM REDE EXTERNA, SEM CHAVE REAL, SEM SEGREDO. Monta um app Express MÍNIMO e
// DESCARTÁVEL (loopback efêmero 127.0.0.1:0) que PROVA o pipeline real:
//   auth sintético (anexa req.security) -> RBAC injetado (ExecutionAuthorizer) ->
//   parseExecutionRequest (contrato estrito) -> loadAndValidateOperation (fonte de
//   verdade persistida em SQLite temp) -> auditoria de intenção fail-closed
//   (persistAudit REAL no temp) -> dryRun (sem Stripe/SDK/fetch) -> resposta
//   sanitizada.
//
// SQLite temp ÚNICO por pid; semeia uma operação 'ready' + casos negativos
// (provider diferente, ambiente diferente, cancelled, terminal external_failed_final,
// inconsistente). Provider FAKE sem rede. Guard GLOBAL de fetch que FALHA o teste se
// chamado. PROVA os 28 checks rotulados (spec testes 1..28). Imprime 'X/28 passaram'
// e sai 0 só se todos. Remove o temp + sidecars no fim.
//
// Rodar: `npx tsx scripts/stripe-execution-wiring-smoke.ts`.

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";

// --- DB temporário ÚNICO por execução: configurar ANTES de qualquer import ----
const ROOT = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const TMP_DB_REL = `./data/_b4_wiring_smoke_${process.pid}.sqlite`;
const TMP_DB_ABS = path.resolve(ROOT, "data", `_b4_wiring_smoke_${process.pid}.sqlite`);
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

import express from "express";

import { runConfiguredMigrations } from "../server/db/migrate.ts";
import { openRoomixDatabase, type RoomixDatabase } from "../server/db/database.ts";
import type { AuthContext } from "../server/security.ts";
import { recordPersistentAuditLog } from "../server/db/tenantRepository.ts";
import { createSqliteBillingProvisioningOperationsStore } from "../server/db/billingProvisioningOperationsRepository.ts";
import {
  registerStripeSandboxExecutionRoutes,
  DEFAULT_EXECUTION_ROUTE,
} from "../server/billing/stripe/http/registerStripeSandboxExecutionRoutes.ts";
import type { ExecutionAuthorizer } from "../server/billing/stripe/http/executionAuthorization.ts";
import { superadminAuthorizer } from "../server/billing/stripe/http/executionAuthorization.ts";
import type {
  PersistExecutionAudit,
  ExecutionIntentAuditEvent,
} from "../server/billing/stripe/stripeSandboxExecutionService.ts";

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

const TENANT = "tenant-b4";
const ORG = "org-b4";

// Actor confiável (superadmin) — anexado a req.security pelo auth sintético.
const superadminCtx: AuthContext = {
  user: { id: "user:superadmin-b4" } as never,
  actorUserId: "user:superadmin-b4",
  tenantId: TENANT,
  organizationId: ORG,
  workspaceId: "ws-b4",
  role: "SUPER_ADMIN_ROOMIX" as never,
  securityRole: "SUPER_ADMIN_ROOMIX" as never,
  permissions: [],
  allowedPropertyIds: [],
  canAccessAllProperties: true,
};

// Actor SEM permissão (papel não-superadmin) — prova rejeição de RBAC.
const viewerCtx: AuthContext = {
  ...superadminCtx,
  user: { id: "user:viewer-b4" } as never,
  actorUserId: "user:viewer-b4",
  role: "VIEWER" as never,
  securityRole: "VIEWER" as never,
  canAccessAllProperties: false,
};

// ---------------------------------------------------------------------------
// Setup: migrations + stores + seed FK roots
// ---------------------------------------------------------------------------

await runConfiguredMigrations();
const db: RoomixDatabase = openRoomixDatabase();
const operationsStore = createSqliteBillingProvisioningOperationsStore(db);

db.prepare("INSERT INTO tenants (id, name, status) VALUES (?, ?, 'active')").run(TENANT, "B4 Tenant");
db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES (?, ?, ?)").run(ORG, TENANT, "B4 Org");
db.prepare(
  "INSERT INTO users (id, tenant_id, email, name, password_hash, security_role) VALUES (?, ?, ?, ?, ?, 'SUPER_ADMIN_ROOMIX')",
).run(superadminCtx.actorUserId, TENANT, "sa-b4@example.invalid", "B4 SA", "x");

// persistAudit REAL: delega ao helper persistente (sanitiza metadata). Conta as
// chamadas para provar "auditoria criada ANTES do resultado".
let auditCalls = 0;
const realPersistAudit: PersistExecutionAudit = (event: ExecutionIntentAuditEvent) => {
  auditCalls += 1;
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
const throwingPersistAudit: PersistExecutionAudit = () => {
  throw new Error("AUDIT SINK FORCED FAILURE");
};

// ---------------------------------------------------------------------------
// Seed de operações diretamente na tabela (controle total de estado).
// ---------------------------------------------------------------------------

type SeedOp = {
  id: string;
  idempotencyKey: string;
  provider?: string;
  environment?: string;
  operationType?: "create_customer" | "create_subscription";
  approvalRequestId?: string | null;
  billingAccountId?: string | null;
  subscriptionId?: string | null;
  planCode?: string | null;
  state?: string;
  correlationId?: string | null;
};

const seedOp = (op: SeedOp): string => {
  db.prepare(
    `INSERT INTO billing_provisioning_operations (
      id, idempotency_key, provider, environment, operation_type, approval_request_id,
      billing_account_id, subscription_id, plan_code, state, attempt, correlation_id,
      requested_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, datetime('now'), datetime('now'))`,
  ).run(
    op.id,
    op.idempotencyKey,
    op.provider ?? "stripe",
    op.environment ?? "sandbox",
    op.operationType ?? "create_customer",
    op.approvalRequestId === undefined ? "appr-b4" : op.approvalRequestId,
    op.billingAccountId === undefined ? "ba-b4" : op.billingAccountId,
    op.subscriptionId ?? null,
    op.planCode ?? null,
    op.state ?? "ready_for_external_execution",
    op.correlationId === undefined ? "corr-b4" : op.correlationId,
    "agent:jarvis",
  );
  return op.id;
};

const READY_ID = seedOp({ id: "bpop-ready", idempotencyKey: "k-ready" });
const READY_SUB_ID = seedOp({
  id: "bpop-ready-sub",
  idempotencyKey: "k-ready-sub",
  operationType: "create_subscription",
  subscriptionId: "sub-b4",
  planCode: "starter",
});
const PROVIDER_DIFF_ID = seedOp({ id: "bpop-prov", idempotencyKey: "k-prov", provider: "btg" });
const ENV_DIFF_ID = seedOp({ id: "bpop-env", idempotencyKey: "k-env", environment: "production" });
const NOT_READY_ID = seedOp({ id: "bpop-notready", idempotencyKey: "k-notready", state: "requested" });
const CANCELLED_ID = seedOp({ id: "bpop-cancelled", idempotencyKey: "k-cancelled", state: "cancelled" });
const TERMINAL_ID = seedOp({ id: "bpop-terminal", idempotencyKey: "k-terminal", state: "external_failed_final" });
const INCONSISTENT_ID = seedOp({
  id: "bpop-inconsistent",
  idempotencyKey: "k-inconsistent",
  operationType: "create_subscription",
  subscriptionId: null, // subscription sem subscriptionId/planCode => inconsistente
  planCode: null,
});

// ---------------------------------------------------------------------------
// App Express isolado: auth sintético injetado + RBAC injetado + registrador.
// ---------------------------------------------------------------------------

// Middleware de auth sintético: anexa req.security a partir de um header de teste
// (NUNCA do body). 'sa' => superadmin; 'viewer' => sem permissão; ausente => nenhum.
const syntheticAuth = (req: express.Request, _res: express.Response, next: express.NextFunction) => {
  const who = String(req.headers["x-b4-test-actor"] ?? "");
  if (who === "sa") req.security = superadminCtx;
  else if (who === "viewer") req.security = viewerCtx;
  // ausente => req.security indefinido (authorizer rejeita).
  next();
};

// RBAC sintético: reusa o superadminAuthorizer real (prova reuso do RBAC existente).
const authorizer: ExecutionAuthorizer = superadminAuthorizer;

const buildApp = (persistAudit: PersistExecutionAudit): express.Express => {
  const app = express();

  // O registrador escopa o express.json à rota; aqui NÃO há express.json global
  // antes da rota (prova que o JSON é escopado). Uma rota /echo ABAIXO usa o JSON
  // global para provar coexistência sem conflito.
  registerStripeSandboxExecutionRoutes(app, {
    jsonBodyMiddleware: () => express.json({ limit: "1kb" }),
    authMiddleware: syntheticAuth,
    operationsStore,
    persistAudit,
    authorizer,
  });

  // express.json GLOBAL DEPOIS da rota (afeta só as demais rotas).
  app.use(express.json());
  app.post("/echo", (req, res) => res.status(200).json({ ok: true, echo: req.body }));

  return app;
};

// --- Cliente HTTP loopback efêmero (127.0.0.1:0). Sem rede externa. ---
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

const postJson = (
  port: number,
  routePath: string,
  bodyObj: unknown,
  headers: Record<string, string> = {},
): Promise<HttpResponse> =>
  new Promise((resolve, reject) => {
    const body = Buffer.from(bodyObj === undefined ? "" : JSON.stringify(bodyObj), "utf8");
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: routePath,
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

/** Envia um corpo BRUTO (não-JSON) para exercitar erros do body-parser. */
const postRaw = (
  port: number,
  routePath: string,
  rawBody: string,
  headers: Record<string, string> = {},
  attemptsLeft = 5,
): Promise<HttpResponse> =>
  new Promise((resolve, reject) => {
    const body = Buffer.from(rawBody, "utf8");
    const chunks: Buffer[] = [];
    let resStatus = 0;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      const text = Buffer.concat(chunks).toString("utf8");
      let json: unknown = null;
      try {
        json = JSON.parse(text);
      } catch {
        /* corpo pode não ser JSON */
      }
      resolve({ status: resStatus, json, text });
    };
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: routePath,
        method: "POST",
        headers: { "Content-Type": "application/json", "Content-Length": body.length, ...headers },
      },
      (res) => {
        resStatus = res.statusCode ?? 0;
        res.on("data", (c) => chunks.push(Buffer.from(c)));
        res.on("end", finish);
        // O servidor pode responder (ex.: 400 ao body malformado) e RESETAR o socket
        // antes de drenar o request; se a resposta já chegou, o reset é benigno.
        res.on("error", () => { if (resStatus) finish(); });
      },
    );
    req.on("error", (err) => {
      if (settled) return;
      // ECONNRESET após resposta recebida é benigno: resolve com o que chegou.
      if (resStatus) {
        finish();
        return;
      }
      // Sem resposta: reset de transporte (respond-before-drain do body-parser ao
      // corpo malformado) — benigno e raro. Re-tenta; quando a resposta chega, o
      // check valida o contrato sanitizado normalmente (asserção inalterada).
      settled = true;
      if (attemptsLeft > 1) {
        postRaw(port, routePath, rawBody, headers, attemptsLeft - 1).then(resolve, reject);
      } else {
        reject(err);
      }
    });
    req.end(body);
  });

const execPath = (operationId: string) =>
  DEFAULT_EXECUTION_ROUTE.replace(":operationId", operationId);

const SA = { "x-b4-test-actor": "sa" };
const VIEWER = { "x-b4-test-actor": "viewer" };

const app = buildApp(realPersistAudit);
const srv = await startServer(app);

// ===========================================================================
// 1..4 — body-locked: rejeita approvalRequestId / idempotencyKey / actor / provider|environment
// ===========================================================================
await check("01 · body com approvalRequestId é rejeitado (REQUEST_FIELD_FORBIDDEN)", async () => {
  const res = await postJson(srv.port, execPath(READY_ID), { approvalRequestId: "x" }, SA);
  assert.equal(res.status, 400);
  assert.equal((res.json as { error: string }).error, "REQUEST_FIELD_FORBIDDEN");
});

await check("02 · body com idempotencyKey é rejeitado (REQUEST_FIELD_FORBIDDEN)", async () => {
  const res = await postJson(srv.port, execPath(READY_ID), { idempotencyKey: "k-ready" }, SA);
  assert.equal(res.status, 400);
  assert.equal((res.json as { error: string }).error, "REQUEST_FIELD_FORBIDDEN");
});

await check("03 · body com actor é rejeitado (REQUEST_FIELD_FORBIDDEN)", async () => {
  const res = await postJson(srv.port, execPath(READY_ID), { actor: "user:hacker" }, SA);
  assert.equal(res.status, 400);
  assert.equal((res.json as { error: string }).error, "REQUEST_FIELD_FORBIDDEN");
});

await check("04 · body com provider/environment é rejeitado (REQUEST_FIELD_FORBIDDEN)", async () => {
  const res = await postJson(srv.port, execPath(READY_ID), { provider: "stripe", environment: "sandbox" }, SA);
  assert.equal(res.status, 400);
  assert.equal((res.json as { error: string }).error, "REQUEST_FIELD_FORBIDDEN");
});

// ===========================================================================
// 5 — actor autenticado (req.security) é usado; body não fornece autoridade
// ===========================================================================
await check("05 · actor autenticado (req.security) é usado, não o body", async () => {
  // Mesmo com 'actor' falso no header de body? -> body só tem mode; req.security=sa.
  const res = await postJson(srv.port, execPath(READY_ID), { mode: "dry_run" }, SA);
  assert.equal(res.status, 200);
  assert.equal((res.json as { ok: boolean }).ok, true);
  // O audit gravado carrega o actor autenticado (superadmin), nunca um do body.
  const row = db
    .prepare(
      "SELECT metadata_json FROM audit_logs WHERE entity_id = ? AND action = 'billing.stripe.sandbox.execution.intent' ORDER BY id DESC LIMIT 1",
    )
    .get(READY_ID) as { metadata_json: string } | undefined;
  assert(row, "audit de intenção persistido");
  const md = JSON.parse(row!.metadata_json) as Record<string, string>;
  assert.equal(md.actor_user_id, superadminCtx.actorUserId, "audit usa o actor autenticado");
});

// ===========================================================================
// 6 — sem permissão é rejeitado (EXECUTION_FORBIDDEN)
// ===========================================================================
await check("06 · actor sem permissão é rejeitado (EXECUTION_FORBIDDEN 403)", async () => {
  const res = await postJson(srv.port, execPath(READY_ID), { mode: "dry_run" }, VIEWER);
  assert.equal(res.status, 403);
  assert.equal((res.json as { error: string }).error, "EXECUTION_FORBIDDEN");
  // Sem req.security também é 403.
  const res2 = await postJson(srv.port, execPath(READY_ID), { mode: "dry_run" }, {});
  assert.equal(res2.status, 403);
  assert.equal((res2.json as { error: string }).error, "EXECUTION_FORBIDDEN");
});

// ===========================================================================
// 7..12 — carga por id + validação de estado/provider/ambiente
// ===========================================================================
await check("07 · operação inexistente é rejeitada (OPERATION_NOT_FOUND 404)", async () => {
  const res = await postJson(srv.port, execPath("bpop-does-not-exist"), { mode: "dry_run" }, SA);
  assert.equal(res.status, 404);
  assert.equal((res.json as { error: string }).error, "OPERATION_NOT_FOUND");
});

await check("08 · provider diferente é rejeitado (PROVIDER_NOT_SUPPORTED)", async () => {
  const res = await postJson(srv.port, execPath(PROVIDER_DIFF_ID), { mode: "dry_run" }, SA);
  assert.equal(res.status, 422);
  assert.equal((res.json as { error: string }).error, "PROVIDER_NOT_SUPPORTED");
});

await check("09 · ambiente diferente é rejeitado (ENVIRONMENT_NOT_SANDBOX)", async () => {
  const res = await postJson(srv.port, execPath(ENV_DIFF_ID), { mode: "dry_run" }, SA);
  assert.equal(res.status, 422);
  assert.equal((res.json as { error: string }).error, "ENVIRONMENT_NOT_SANDBOX");
});

await check("10 · operação não pronta é rejeitada (OPERATION_NOT_READY 409)", async () => {
  const res = await postJson(srv.port, execPath(NOT_READY_ID), { mode: "dry_run" }, SA);
  assert.equal(res.status, 409);
  assert.equal((res.json as { error: string }).error, "OPERATION_NOT_READY");
});

await check("11 · operação cancelada é rejeitada (OPERATION_NOT_READY)", async () => {
  const res = await postJson(srv.port, execPath(CANCELLED_ID), { mode: "dry_run" }, SA);
  assert.equal(res.status, 409);
  assert.equal((res.json as { error: string }).error, "OPERATION_NOT_READY");
});

await check("12 · operação terminal (external_failed_final) é rejeitada (OPERATION_NOT_READY)", async () => {
  const res = await postJson(srv.port, execPath(TERMINAL_ID), { mode: "dry_run" }, SA);
  assert.equal(res.status, 409);
  assert.equal((res.json as { error: string }).error, "OPERATION_NOT_READY");
  // Cobertura extra (mesmo check): operação inconsistente também é rejeitada.
  const inc = await postJson(srv.port, execPath(INCONSISTENT_ID), { mode: "dry_run" }, SA);
  assert.equal(inc.status, 422);
  assert.equal((inc.json as { error: string }).error, "OPERATION_INCONSISTENT");
});

// ===========================================================================
// 13 — operação pronta só faz dry-run (executed:false, state inalterado)
// ===========================================================================
await check("13 · operação pronta só faz dry-run (executed:false, plano, estado inalterado)", async () => {
  const res = await postJson(srv.port, execPath(READY_SUB_ID), { mode: "dry_run" }, SA);
  assert.equal(res.status, 200);
  const body = res.json as {
    ok: boolean; executed: boolean; mode: string; state: string;
    provider: string; environment: string; plan: { operationType: string };
  };
  assert.equal(body.ok, true);
  assert.equal(body.executed, false, "NUNCA executa");
  assert.equal(body.mode, "dry_run");
  assert.equal(body.state, "ready_for_external_execution", "estado persistido inalterado");
  assert.equal(body.provider, "stripe");
  assert.equal(body.environment, "sandbox");
  assert.equal(body.plan.operationType, "create_subscription", "plano derivado do registro local");
  // O estado no banco NÃO avançou para external_*.
  const row = db
    .prepare("SELECT state FROM billing_provisioning_operations WHERE id = ?")
    .get(READY_SUB_ID) as { state: string };
  assert.equal(row.state, "ready_for_external_execution", "DB: estado permanece ready (não external_*)");
});

// ===========================================================================
// 14 — auditoria criada ANTES do resultado
// ===========================================================================
await check("14 · auditoria de intenção criada ANTES do resultado", async () => {
  const before = db
    .prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE entity_id = ? AND action = 'billing.stripe.sandbox.execution.intent'")
    .get(READY_ID) as { n: number };
  const res = await postJson(srv.port, execPath(READY_ID), { mode: "dry_run" }, SA);
  assert.equal(res.status, 200);
  const after = db
    .prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE entity_id = ? AND action = 'billing.stripe.sandbox.execution.intent'")
    .get(READY_ID) as { n: number };
  assert.equal(after.n, before.n + 1, "exatamente uma auditoria de intenção por dry-run bem-sucedido");
});

// ===========================================================================
// 15 — falha de auditoria BLOQUEIA (fail-closed) — app com sink que lança
// ===========================================================================
await check("15 · falha de auditoria bloqueia o dry-run (fail-closed)", async () => {
  const failApp = buildApp(throwingPersistAudit);
  const failSrv = await startServer(failApp);
  try {
    const res = await postJson(failSrv.port, execPath(READY_ID), { mode: "dry_run" }, SA);
    assert.equal(res.status, 500);
    assert.equal((res.json as { error: string }).error, "AUDIT_PERSISTENCE_FAILED");
  } finally {
    await failSrv.close();
  }
});

// ===========================================================================
// 16..23 — dry-run não chama Stripe/fetch/cria objetos/muda comercial
// ===========================================================================
await check("16 · dry-run NÃO chama Stripe (sem SDK no código novo)", () => {
  // O código-fonte dos arquivos novos não importa o SDK Stripe nem o stripeProvider
  // (que faria escrita). Prova estática de "não chama Stripe".
  const newFiles = [
    "server/billing/stripe/http/executionRequestContract.ts",
    "server/billing/stripe/http/executionAuthorization.ts",
    "server/billing/stripe/http/registerStripeSandboxExecutionRoutes.ts",
    "server/billing/stripe/stripeSandboxExecutionService.ts",
    "server/billing/stripe/stripeSandboxDryRunExecutor.ts",
  ];
  for (const rel of newFiles) {
    const src = stripComments(fs.readFileSync(path.join(ROOT, rel), "utf8"));
    assert(!/from\s+["']stripe["']/.test(src), `${rel} não importa o SDK stripe`);
    assert(!/prepareCreate|executeGatedWrite|stripeProvider|stripeClient/.test(src), `${rel} não invoca escrita Stripe`);
  }
});

await check("17 · dry-run NÃO chama fetch (guard global nunca dispara)", async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    throw new Error("NETWORK FORBIDDEN IN B4 WIRING");
  }) as unknown as typeof fetch;
  try {
    const res = await postJson(srv.port, execPath(READY_ID), { mode: "dry_run" }, SA);
    assert.equal(res.status, 200);
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(fetchCalls, 0, "o dry-run NUNCA toca a rede");
});

await check("18 · dry-run NÃO cria Customer (nenhum external_object_type/id gravado)", () => {
  const rows = db
    .prepare("SELECT COUNT(*) AS n FROM billing_provisioning_operations WHERE external_object_type IS NOT NULL OR external_object_id IS NOT NULL")
    .get() as { n: number };
  assert.equal(rows.n, 0, "nenhuma operação ganhou objeto externo (nada criado)");
});

await check("19 · dry-run NÃO cria Subscription (nenhuma op em external_succeeded)", () => {
  const rows = db
    .prepare("SELECT COUNT(*) AS n FROM billing_provisioning_operations WHERE state = 'external_succeeded'")
    .get() as { n: number };
  assert.equal(rows.n, 0, "nenhuma operação avançou para external_succeeded");
});

await check("20 · dry-run NÃO muda invoice paid (nenhuma invoice paga)", () => {
  const paid = db.prepare("SELECT COUNT(*) AS n FROM billing_invoices WHERE status = 'paid'").get() as { n: number };
  assert.equal(paid.n, 0, "nenhuma invoice marcada paga");
});

await check("21 · dry-run NÃO altera plano (planCode persistido intacto)", () => {
  const row = db.prepare("SELECT plan_code FROM billing_provisioning_operations WHERE id = ?").get(READY_SUB_ID) as { plan_code: string };
  assert.equal(row.plan_code, "starter", "planCode inalterado pelo dry-run");
});

await check("22 · dry-run NÃO altera MRR (tabelas de mrr vazias)", () => {
  const mrrTables = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%mrr%'")
    .all() as Array<{ name: string }>;
  for (const t of mrrTables) {
    const n = db.prepare(`SELECT COUNT(*) AS n FROM ${t.name}`).get() as { n: number };
    assert.equal(n.n, 0, `tabela ${t.name} intocada`);
  }
});

await check("23 · dry-run NÃO altera acesso (users mantém só o seed de FK)", () => {
  const users = db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number };
  assert.equal(users.n, 1, "users inalterado (dry-run não cria/altera acesso)");
});

// ===========================================================================
// 24 — response sem segredo/PII/payload
// ===========================================================================
await check("24 · response sem segredo/PII/payload/IDs desnecessários", async () => {
  const res = await postJson(srv.port, execPath(READY_ID), { mode: "dry_run" }, SA);
  assert.equal(res.status, 200);
  const dump = res.text;
  // Não vaza approvalRequestId, idempotencyKey, billingAccountId, requestedBy.
  for (const forbidden of ["k-ready", "appr-b4", "ba-b4", "agent:jarvis", "password", "secret", "token"]) {
    assert(!dump.includes(forbidden), `response NÃO pode conter '${forbidden}'`);
  }
  assert(!/@gmail|@example\.com|cpf|cnpj|telefone|\bphone\b/i.test(dump), "response sem PII");
  // E carrega só os campos esperados (sem stack).
  const keys = Object.keys(res.json as Record<string, unknown>).sort();
  assert.deepEqual(
    keys,
    ["correlationId", "environment", "executed", "mode", "ok", "operationId", "operationType", "plan", "provider", "state"],
    "response carrega só os campos sanitizados esperados",
  );
});

// ===========================================================================
// 25 — zero Domínio B nos arquivos novos (grep)
// ===========================================================================
await check("25 · zero referência ao Domínio B nos arquivos novos", () => {
  const forbidden = ["payment_records", "payment_gateway_connections", "payment_webhook_events", "mercado_pago", "infinitepay", "roomix direct"];
  // Garantia real: os MÓDULOS DE PRODUÇÃO da B.4 não referenciam o Domínio B.
  const productionFiles = [
    "server/billing/stripe/http/executionRequestContract.ts",
    "server/billing/stripe/http/executionAuthorization.ts",
    "server/billing/stripe/http/registerStripeSandboxExecutionRoutes.ts",
    "server/billing/stripe/stripeSandboxExecutionService.ts",
    "server/billing/stripe/stripeSandboxDryRunExecutor.ts",
  ];
  for (const rel of productionFiles) {
    const code = fs.readFileSync(path.join(ROOT, rel), "utf8").toLowerCase();
    for (const token of forbidden) {
      assert(!code.includes(token), `${rel} referencia Domínio B: ${token}`);
    }
  }
  // Este smoke NOMEIA os tokens proibidos apenas na linha `const forbidden = [...]`
  // acima (para poder procurá-los). Provamos que ele não USA Domínio B em nenhum
  // outro lugar: removemos essa única linha declarativa e exigimos zero ocorrências.
  const smokeStripped = fs
    .readFileSync(path.join(ROOT, "scripts/stripe-execution-wiring-smoke.ts"), "utf8")
    .split(/\r?\n/)
    .filter((line) => !line.includes("const forbidden ="))
    .join("\n")
    .toLowerCase();
  for (const token of forbidden) {
    assert(!smokeStripped.includes(token), `smoke referencia Domínio B fora da lista declarativa: ${token}`);
  }
});

// ===========================================================================
// 26 — app Express isolado prova middleware + rota (e JSON escopado coexiste)
// ===========================================================================
await check("26 · app Express isolado prova middleware + rota (JSON escopado coexiste)", async () => {
  // A rota de execução funciona (raw -> auth -> json escopado -> handler).
  const exec = await postJson(srv.port, execPath(READY_ID), { mode: "dry_run" }, SA);
  assert.equal(exec.status, 200, "rota de execução montada e funcional");
  // E /echo (JSON global) coexiste sem conflito.
  const echo = await postJson(srv.port, "/echo", { hello: "world" }, {});
  assert.equal(echo.status, 200);
  assert.deepEqual((echo.json as { echo: unknown }).echo, { hello: "world" }, "JSON global ativo p/ demais rotas");
});

// ===========================================================================
// 27 — smokes anteriores verdes (roda-os)
// ===========================================================================
await check("27 · smokes anteriores verdes", async () => {
  const { execFileSync } = await import("node:child_process");
  const priorSmokes = [
    "scripts/billing-core-smoke.ts",
    "scripts/stripe-sandbox-smoke.ts",
    "scripts/stripe-webhook-integration-smoke.ts",
    "scripts/stripe-provisioning-smoke.ts",
    "scripts/stripe-approval-boundary-smoke.ts",
  ];
  for (const smoke of priorSmokes) {
    try {
      execFileSync(process.execPath, ["--import", "tsx", path.join(ROOT, smoke)], {
        cwd: ROOT,
        stdio: "pipe",
        env: { ...process.env, DATABASE_URL: undefined, ROOMIX_DATABASE_PROVIDER: undefined },
      });
    } catch (e) {
      const err = e as { stdout?: Buffer; stderr?: Buffer };
      throw new Error(
        `smoke anterior FALHOU: ${smoke}\n${err.stdout?.toString() ?? ""}\n${err.stderr?.toString() ?? ""}`,
      );
    }
  }
});

// ===========================================================================
// 28 — server.ts MONTA a rota de execução (Billing I6 wiring): express.json
//      ESCOPADO à rota (NÃO o global) + após o auth middleware confiável.
//      (Substitui o guard de ausência da fase B.4, agora obsoleto-por-design:
//       o I6 montou esta rota cirurgicamente acima do express.json() global.)
// ===========================================================================
await check("28 · server.ts monta registerStripeSandboxExecutionRoutes com express.json escopado + auth", () => {
  const serverSrc = fs.readFileSync(path.join(ROOT, "server.ts"), "utf8");
  // (a) a rota é MONTADA (chamada com `app`), não apenas importada.
  const callIdx = serverSrc.indexOf("registerStripeSandboxExecutionRoutes(app, {");
  assert(callIdx >= 0, "server.ts deve MONTAR registerStripeSandboxExecutionRoutes(app, { ... })");
  // Janela das opções da montagem (cobre jsonBodyMiddleware/authMiddleware/operationsStore).
  const opts = serverSrc.slice(callIdx, callIdx + 800);
  // (b) usa express.json ESCOPADO à rota (factory própria) — NÃO o express.json() global.
  assert(
    /jsonBodyMiddleware:\s*\(\)\s*=>\s*express\.json\(/.test(opts),
    "a rota de execução deve receber um express.json ESCOPADO (() => express.json(...)), não o global",
  );
  // (c) montada com o auth middleware confiável (popula req.security), nunca algo do body.
  assert(
    /authMiddleware:\s*authenticatePersistentRequired/.test(opts),
    "a rota de execução deve usar authMiddleware: authenticatePersistentRequired",
  );
});

// ===========================================================================
// 29 — body malformado / payload inválido retorna contrato sanitizado (sem stack)
// ===========================================================================
await check("29 · body malformado retorna { ok:false, error } sanitizado (sem stack/HTML)", async () => {
  const res = await postRaw(srv.port, execPath(READY_ID), "{not valid json", SA);
  assert.equal(res.status, 400, "JSON malformado -> 400");
  assert.deepEqual(res.json, { ok: false, error: "REQUEST_BODY_INVALID" }, "contrato sanitizado");
  // NÃO vaza stack/paths/libs do body-parser (vale em QUALQUER NODE_ENV).
  assert(
    !/body-parser|node_modules|SyntaxError|\bat .+\(.+:\d+:\d+\)|\.js:\d+/i.test(res.text),
    "resposta não pode conter stack/paths",
  );
});

// ---------------------------------------------------------------------------
// Util: remove comentários para prova estática
// ---------------------------------------------------------------------------

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/.*$/gm, " ");
}

// ---------------------------------------------------------------------------
// Teardown
// ---------------------------------------------------------------------------

await srv.close();
try {
  db.close();
} catch {
  /* ignore */
}
removeTempDb();

const EXPECTED_CHECKS = 29;
const total = passed + failures;
console.log(
  `\n[stripe:b4:wiring] ${passed}/${total === EXPECTED_CHECKS ? EXPECTED_CHECKS : total} passaram (offline, sem rede, sem segredo real). auditCalls=${auditCalls}`,
);
if (failures > 0) {
  console.error(`[stripe:b4:wiring] ${failures} verificação(ões) falharam.`);
  process.exit(1);
}
if (passed !== EXPECTED_CHECKS) {
  console.error(`[stripe:b4:wiring] esperado ${EXPECTED_CHECKS} checks, executados ${passed}.`);
  process.exit(1);
}
console.log(`[stripe:b4:wiring] ${EXPECTED_CHECKS}/${EXPECTED_CHECKS} passaram.`);
process.exit(0);
