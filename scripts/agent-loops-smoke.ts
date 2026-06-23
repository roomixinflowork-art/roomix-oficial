// Agent Operational Loops — durable runtime smoke (SQLite temp DB, no server boot,
// no external call, no API key). Verifies: persistence/restart, run-now, scheduler
// claim, schedule advance, budget, max-attempts + escalation, per-loop kill switch,
// global kill switch, ENGINEERING_DRAFT_PR blocked (no durable executor).

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.NODE_ENV = "test";
process.env.ROOMIX_DATABASE_PROVIDER = "sqlite";
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-agent-loops-"));
process.env.DATABASE_URL = `file:${path.join(tempDir, "roomix.sqlite")}`;
delete process.env.OPENAI_API_KEY;
delete process.env.ROOMIX_OPENAI_API_KEY;
delete process.env.ROOMIX_AGENT_LOOPS_KILL_SWITCH;

const { runConfiguredMigrations } = await import("../server/db/migrate.ts");
const { createConfiguredAgentLoopStore } = await import("../server/agents/loops/loopRepository.ts");
const { runLoopNow, runDueLoops, registerLoopExecutor } = await import("../server/agents/loops/loopRuntime.ts");
const loopTypes = await import("../server/agents/loops/loopTypes.ts");
const {
  registerAllLoopExecutors,
  SYSTEM_READINESS_LOOP_ID,
  SECURITY_COMPLIANCE_LOOP_ID,
  PROPERTY_OPS_LOOP_ID,
  ENGINEERING_REPORT_LOOP_ID,
} = await import("../server/agents/loops/loopExecutors.ts");
const { OPERATIONAL_LOOP_SEEDS } = await import("../server/agents/loops/loopSeeds.ts");
const { verifyLlm } = await import("../server/agents/llm/verify.ts");
void loopTypes;

type LoopExecutionResult = Awaited<ReturnType<Parameters<typeof registerLoopExecutor>[1]>>;

let passed = 0;
const ok = (name: string, cond: boolean) => {
  assert.ok(cond, name);
  passed += 1;
};

const run = async () => {
  await runConfiguredMigrations();
  const store = createConfiguredAgentLoopStore();

  const mk = (suffix: string) => `loop-${suffix}-${crypto.randomUUID().slice(0, 8)}`;
  const A = mk("a");
  const B = mk("b");
  const C = mk("c");
  const D = mk("d");
  const E = mk("e");

  await store.ensureSeeds([
    { id: A, agentId: "roomix_system_mapper", name: "Readiness A", kind: "operational", mode: "SCHEDULED_REPORT", scheduleIntervalMs: 1000 },
    { id: B, agentId: "agentB", name: "Global kill B", kind: "operational", mode: "MANUAL", scheduleIntervalMs: null },
    { id: C, agentId: "agentC", name: "Budget C", kind: "operational", mode: "MANUAL", scheduleIntervalMs: null, budgetLimit: 2 },
    { id: D, agentId: "agentD", name: "Failing D", kind: "operational", mode: "MANUAL", scheduleIntervalMs: null, maxAttempts: 2 },
    { id: E, agentId: "agentE", name: "Engineering E", kind: "engineering", mode: "ENGINEERING_DRAFT_PR", scheduleIntervalMs: null },
  ]);

  // ensureSeeds is idempotent (ON CONFLICT DO NOTHING)
  await store.ensureSeeds([{ id: A, agentId: "x", name: "x", kind: "operational", mode: "MANUAL", scheduleIntervalMs: 1 }]);
  ok("seeds idempotent", (await store.listDefinitions()).length === 5);

  const healthy = async (): Promise<LoopExecutionResult> => ({
    status: "healthy",
    summary: "Tudo saudável.",
    modules: [{ module: "properties", readiness: "healthy", evidence: "ok", origin: "test", impact: "none", recommendedAction: "none" }],
  });
  registerLoopExecutor(A, healthy);
  registerLoopExecutor(B, healthy);
  registerLoopExecutor(C, healthy);
  registerLoopExecutor(D, async () => {
    throw new Error("boom secret=should-be-redacted");
  });

  // Enable A as a scheduled loop and make it due now.
  await store.updateControl(A, { enabled: true, mode: "SCHEDULED_REPORT", updatedBy: "tester" });
  await store.finishRun(A, { status: "idle", lastOutcome: "seed", lastSummary: "", lastErrorSafe: null, nextRunAt: new Date(Date.now() - 1000).toISOString(), consecutiveFailures: 0, budgetConsumed: 0 });

  // 1) Run-now executes and records a run; schedule advances.
  const r1 = await runLoopNow(store, A, { triggeredByUser: "tester" });
  ok("run-now returns a run", "run" in r1 && r1.run.status === "healthy");
  const defA1 = await store.getDefinition(A);
  ok("run-now sets last outcome healthy", defA1?.lastOutcome === "healthy");
  ok("run-now advanced next_run_at (scheduled+enabled)", Boolean(defA1?.nextRunAt));
  ok("run-now cleared lock", defA1?.lockedBy == null);
  ok("run recorded with module result", (await store.listRuns(A, 10)).some((x) => x.modules.length > 0));

  // 2) Scheduler claims due loop and runs it. Make it due again first.
  await store.finishRun(A, { status: "healthy", lastOutcome: "healthy", lastSummary: "", lastErrorSafe: null, nextRunAt: new Date(Date.now() - 1000).toISOString(), consecutiveFailures: 0, budgetConsumed: 0 });
  const tick = await runDueLoops(store, { batchSize: 10, lockTimeoutMs: 300000 });
  ok("scheduler ran the due loop", tick.ran >= 1);
  ok("scheduler produced a second run", (await store.listRuns(A, 10)).length >= 2);

  // 3) Persistence survives a "restart" (fresh store instance, same DB file).
  const store2 = createConfiguredAgentLoopStore();
  const defA2 = await store2.getDefinition(A);
  ok("state persisted across new store instance", defA2?.lastOutcome === "healthy" && (await store2.listRuns(A, 10)).length >= 2);

  // 4) Per-loop kill switch blocks new execution (cannot claim).
  await store.updateControl(D, { killed: true, updatedBy: "tester" });
  const killed = await runLoopNow(store, D, { triggeredByUser: "tester" });
  ok("killed loop cannot be run", "error" in killed);
  await store.updateControl(D, { killed: false, updatedBy: "tester" });

  // 5) Global kill switch blocks execution at runtime.
  process.env.ROOMIX_AGENT_LOOPS_KILL_SWITCH = "true";
  const globalKill = await runLoopNow(store, B, { triggeredByUser: "tester" });
  ok("global kill blocks run", "run" in globalKill && globalKill.run.status === "blocked" && globalKill.run.escalationReason === "global_kill_switch");
  delete process.env.ROOMIX_AGENT_LOOPS_KILL_SWITCH;

  // 6) Budget: C has budgetLimit 2; third run is blocked.
  await runLoopNow(store, C, { triggeredByUser: "t" });
  await runLoopNow(store, C, { triggeredByUser: "t" });
  const budgetBlocked = await runLoopNow(store, C, { triggeredByUser: "t" });
  ok("budget exhausted blocks run", "run" in budgetBlocked && budgetBlocked.run.status === "blocked" && budgetBlocked.run.escalationReason === "budget_exhausted");

  // 7) Max-attempts: D fails; after maxAttempts(2) it is blocked + escalated; error is redacted.
  const f1 = await runLoopNow(store, D, { triggeredByUser: "t" });
  ok("first failure is failed", "run" in f1 && f1.run.status === "failed");
  ok("error is safe-redacted", "run" in f1 && Boolean(f1.run.errorSafe) && !String(f1.run.errorSafe).includes("should-be-redacted"));
  const f2 = await runLoopNow(store, D, { triggeredByUser: "t" });
  ok("max attempts blocks + escalates", "run" in f2 && f2.run.status === "blocked" && f2.run.escalationRequired === true);

  // 8) ENGINEERING_DRAFT_PR is never executed (no durable executor).
  const eng = await runLoopNow(store, E, { triggeredByUser: "t" });
  ok("engineering draft-PR blocked (executor not configured)", "run" in eng && eng.run.status === "blocked" && eng.run.outcome === "executor_not_configured" && eng.run.escalationRequired === true);

  // 9) pauseAll disables enabled loops.
  await store.updateControl(B, { enabled: true, mode: "SCHEDULED_REPORT", updatedBy: "t" });
  const paused = await store.pauseAll("t");
  ok("pauseAll disabled enabled loops", paused >= 1 && (await store.getDefinition(B))?.enabled === false);

  // ---- Real executors (Workstream A) + LLM verify (Workstream B) ----
  registerAllLoopExecutors();
  await store.ensureSeeds(OPERATIONAL_LOOP_SEEDS);

  const TAXONOMY = ["healthy", "degraded", "no_configuration", "incomplete", "unavailable", "insufficient_data", "not_confirmed"];
  const sysRun = await runLoopNow(store, SYSTEM_READINESS_LOOP_ID, { triggeredByUser: "tester" });
  ok("system readiness produced module results", "run" in sysRun && sysRun.run.modules.length >= 16);
  ok("system readiness has a valid status", "run" in sysRun && ["healthy", "findings", "degraded"].includes(sysRun.run.status));
  ok("readiness uses the official taxonomy", "run" in sysRun && sysRun.run.modules.every((m) => TAXONOMY.includes(m.readiness)));

  const secRun = await runLoopNow(store, SECURITY_COMPLIANCE_LOOP_ID, { triggeredByUser: "tester" });
  ok("security compliance ran with a summary", "run" in secRun && Boolean(secRun.run.summary));

  const propRun = await runLoopNow(store, PROPERTY_OPS_LOOP_ID, { triggeredByUser: "tester" });
  ok("property ops ran with internal findings", "run" in propRun && propRun.run.findings.length >= 1);

  const engRun = await runLoopNow(store, ENGINEERING_REPORT_LOOP_ID, { triggeredByUser: "tester" });
  ok("engineering report is honest (executor not configured)", "run" in engRun && String(engRun.run.summary).includes("Executor de engenharia não configurado"));

  const llm = await verifyLlm();
  ok("llm verify uses safe fallback (no key)", llm.provider === "mock" && llm.willCallUpstream === false && llm.mode === "fallback" && llm.ok === true);
  ok("llm verify exposes no secret", !/sk-|api_key|secret|bearer|token/i.test(JSON.stringify(llm)));

  // eslint-disable-next-line no-console
  console.log(`[agent:loops:test] ${passed} durable-loop checks passed.`);
};

run()
  .catch((error) => {
    // eslint-disable-next-line no-console
    console.error("[agent:loops:test] FAILED:", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });
