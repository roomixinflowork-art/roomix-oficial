// Roomix Agent Operational Loops — runtime.
//
// Maker/checker discipline: executors do read-only work and RETURN a result;
// the runtime persists the run, advances the schedule, charges budget, audits,
// and escalates. Kill switches (global env + per-loop column) and budgets are
// enforced here. ENGINEERING_DRAFT_PR is never executed (no durable executor).

import type { AgentLoopStore } from "./loopRepository.ts";
import type {
  LoopDefinition,
  LoopExecutor,
  LoopRun,
  LoopStatus,
  LoopTrigger,
} from "./loopTypes.ts";

export const isGlobalLoopKillSwitchOn = (): boolean =>
  String(process.env.ROOMIX_AGENT_LOOPS_KILL_SWITCH || "").trim().toLowerCase() === "true";

const DEFAULT_TIMEOUT_MS = Number(process.env.ROOMIX_AGENT_LOOP_TIMEOUT_MS || 60_000);

// Executor registry: by loop id, falling back to agent id.
const registry = new Map<string, LoopExecutor>();
export const registerLoopExecutor = (key: string, exec: LoopExecutor) => {
  registry.set(key, exec);
};
export const getLoopExecutor = (def: LoopDefinition): LoopExecutor | undefined =>
  registry.get(def.id) || registry.get(def.agentId);

const withTimeout = async <T>(p: Promise<T>, ms: number): Promise<T> => {
  let t: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    t = setTimeout(() => reject(new Error("LOOP_TIMEOUT")), ms);
  });
  try {
    return await Promise.race([p, timeout]);
  } finally {
    if (t) clearTimeout(t);
  }
};

// Never leak secrets/PII into the persisted error.
const safeError = (e: unknown): string => {
  const msg = e instanceof Error ? e.message : String(e);
  return msg.replace(/(key|token|secret|password|authorization|bearer)[^,\s]*/gi, "[redacted]").slice(0, 240);
};

const computeNextRunAt = (def: LoopDefinition, now: Date): string | null => {
  if (!def.enabled) return null;
  if (def.mode === "MANUAL" || def.mode === "DISABLED") return null;
  if (def.scheduleIntervalMs && def.scheduleIntervalMs > 0) {
    return new Date(now.getTime() + def.scheduleIntervalMs).toISOString();
  }
  return null;
};

export type RunLoopOptions = { trigger: LoopTrigger; triggeredByUser?: string; now?: Date; timeoutMs?: number };

type RunBase = Pick<LoopRun, "loopId" | "agentId" | "mode" | "triggeredBy" | "triggeredByUser" | "tenantScope" | "workspaceScope" | "startedAt">;

// Execute an ALREADY-CLAIMED loop definition (status=running, locked).
export const runLoop = async (
  store: AgentLoopStore,
  def: LoopDefinition,
  opts: RunLoopOptions,
): Promise<LoopRun> => {
  const now = opts.now ?? new Date();
  const base: RunBase = {
    loopId: def.id,
    agentId: def.agentId,
    mode: def.mode,
    triggeredBy: opts.trigger,
    triggeredByUser: opts.triggeredByUser ?? null,
    tenantScope: def.tenantScope,
    workspaceScope: def.workspaceScope,
    startedAt: now.toISOString(),
  };

  const persist = async (
    run: Omit<LoopRun, "id">,
    defStatus: LoopStatus,
    nextRunAt: string | null,
    consecutiveFailures: number,
    budgetConsumed: number,
  ): Promise<LoopRun> => {
    const id = await store.recordRun(run);
    await store.finishRun(def.id, {
      status: defStatus,
      lastOutcome: run.outcome || run.status,
      lastSummary: run.summary || "",
      lastErrorSafe: run.errorSafe,
      nextRunAt,
      consecutiveFailures,
      budgetConsumed,
    });
    return { id, ...run };
  };

  const block = (outcome: string, summary: string, reason: string | null, escalate: boolean, nextRunAt: string | null) =>
    persist(
      { ...base, status: "blocked", outcome, summary, errorSafe: null, findings: [], modules: [], tokens: 0, budgetCharged: 0, escalationRequired: escalate, escalationReason: reason, completedAt: new Date().toISOString() },
      "blocked",
      nextRunAt,
      def.consecutiveFailures,
      def.budgetConsumed,
    );

  // Kill switches
  if (isGlobalLoopKillSwitchOn()) return block("blocked", "Loop bloqueado pelo kill switch global.", "global_kill_switch", false, computeNextRunAt(def, now));
  if (def.killed) return block("blocked", "Loop bloqueado pelo kill switch do agente.", "loop_kill_switch", false, computeNextRunAt(def, now));

  // ENGINEERING_DRAFT_PR is never executed durably (no executor).
  if (def.mode === "ENGINEERING_DRAFT_PR") {
    return block("executor_not_configured", "ENGINEERING_DRAFT_PR desativado: executor de engenharia não configurado.", "no_durable_executor", true, null);
  }

  // Budget
  if (def.budgetLimit != null && def.budgetConsumed >= def.budgetLimit) {
    return block("budget_exhausted", "Orçamento do loop esgotado — execução bloqueada.", "budget_exhausted", true, computeNextRunAt(def, now));
  }

  const executor = getLoopExecutor(def);
  if (!executor) {
    return persist(
      { ...base, status: "failed", outcome: "no_executor", summary: "Nenhum executor registrado para este loop.", errorSafe: null, findings: [], modules: [], tokens: 0, budgetCharged: 0, escalationRequired: false, escalationReason: null, completedAt: new Date().toISOString() },
      "failed",
      computeNextRunAt(def, now),
      def.consecutiveFailures + 1,
      def.budgetConsumed,
    );
  }

  try {
    const result = await withTimeout(executor({ definition: def, trigger: opts.trigger, now }), opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const charged = Math.max(1, result.tokens ?? 0);
    const defStatus: LoopStatus = result.status === "running" ? "healthy" : result.status;
    return persist(
      { ...base, status: result.status, outcome: result.status, summary: result.summary, errorSafe: null, findings: result.findings ?? [], modules: result.modules ?? [], tokens: result.tokens ?? 0, budgetCharged: charged, escalationRequired: Boolean(result.escalationRequired), escalationReason: result.escalationReason ?? null, completedAt: new Date().toISOString() },
      defStatus,
      computeNextRunAt(def, now),
      result.status === "failed" ? def.consecutiveFailures + 1 : 0,
      def.budgetConsumed + charged,
    );
  } catch (e) {
    const errorSafe = safeError(e);
    const failures = def.consecutiveFailures + 1;
    const exhausted = failures >= def.maxAttempts;
    return persist(
      { ...base, status: exhausted ? "blocked" : "failed", outcome: exhausted ? "max_attempts" : "error", summary: exhausted ? `Loop bloqueado após ${failures} falhas consecutivas.` : "Loop falhou nesta execução.", errorSafe, findings: [], modules: [], tokens: 0, budgetCharged: 1, escalationRequired: exhausted, escalationReason: exhausted ? "max_attempts_exceeded" : null, completedAt: new Date().toISOString() },
      exhausted ? "blocked" : "failed",
      exhausted ? null : computeNextRunAt(def, now),
      failures,
      def.budgetConsumed + 1,
    );
  }
};

// Run-now: claim a specific loop (even MANUAL/disabled) and execute once.
export const runLoopNow = async (
  store: AgentLoopStore,
  loopId: string,
  opts: { triggeredByUser?: string; lockTimeoutMs?: number },
): Promise<{ run: LoopRun } | { error: string }> => {
  const now = new Date();
  const lockedBy = `runnow-${process.pid}`;
  const claimed = await store.claimById(loopId, now, opts.lockTimeoutMs ?? 300_000, lockedBy);
  if (!claimed) return { error: "LOOP_BUSY_OR_MISSING" };
  const run = await runLoop(store, claimed, { trigger: opts.triggeredByUser ? "manual" : "api", triggeredByUser: opts.triggeredByUser, now });
  return { run };
};

// Scheduler tick: claim due loops and run each.
export const runDueLoops = async (
  store: AgentLoopStore,
  opts: { batchSize: number; lockTimeoutMs: number },
): Promise<{ ran: number }> => {
  if (isGlobalLoopKillSwitchOn()) return { ran: 0 };
  const now = new Date();
  const lockedBy = `loopworker-${process.env.ROOMIX_AGENT_LOOP_WORKER_ID || process.pid}`;
  const due = await store.claimDue(now, opts.lockTimeoutMs, opts.batchSize, lockedBy);
  let ran = 0;
  for (const def of due) {
    await runLoop(store, def, { trigger: "schedule", now });
    ran += 1;
  }
  return { ran };
};
