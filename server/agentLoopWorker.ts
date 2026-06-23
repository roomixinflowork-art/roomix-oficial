// Roomix Agent Operational Loops — durable scheduler worker.
//
// Clones the channelManagerOutboxWorker pattern: env-gated (OFF by default),
// single-flight, setInterval + timer.unref, start/stop/runOnce/getStatus.
// Durability is in the DB (next_run_at + locked_at/locked_by) so a restart
// simply re-picks due/stale loops — no in-memory source of truth.

import { getAgentLoopStore } from "./agents/loops/loopRepository.ts";
import { runDueLoops } from "./agents/loops/loopRuntime.ts";

export type AgentLoopWorkerOptions = {
  enabled: boolean;
  intervalMs: number;
  batchSize: number;
  lockTimeoutMs: number;
};

export const readAgentLoopWorkerOptions = (): AgentLoopWorkerOptions => ({
  enabled: String(process.env.ROOMIX_AGENT_LOOP_WORKER_ENABLED || "").trim().toLowerCase() === "true",
  intervalMs: Math.max(5_000, Number(process.env.ROOMIX_AGENT_LOOP_WORKER_INTERVAL_MS || 60_000)),
  batchSize: Math.max(1, Number(process.env.ROOMIX_AGENT_LOOP_WORKER_BATCH_SIZE || 10)),
  lockTimeoutMs: Math.max(30_000, Number(process.env.ROOMIX_AGENT_LOOP_LOCK_TIMEOUT_MS || 300_000)),
});

export const createAgentLoopWorker = (options: AgentLoopWorkerOptions = readAgentLoopWorkerOptions()) => {
  let timer: ReturnType<typeof setInterval> | undefined;
  let inProgress = false;
  let lastRunStartedAt: string | null = null;
  let lastRunFinishedAt: string | null = null;
  let lastError: string | null = null;
  let lastRan = 0;

  const runOnce = async (): Promise<{ ran?: number; skipped?: boolean; error?: string }> => {
    if (inProgress) return { skipped: true };
    inProgress = true;
    lastRunStartedAt = new Date().toISOString();
    try {
      const { ran } = await runDueLoops(getAgentLoopStore(), {
        batchSize: options.batchSize,
        lockTimeoutMs: options.lockTimeoutMs,
      });
      lastRan = ran;
      lastError = null;
      return { ran };
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      return { error: lastError };
    } finally {
      inProgress = false;
      lastRunFinishedAt = new Date().toISOString();
    }
  };

  return {
    options,
    start(): boolean {
      if (!options.enabled) return false;
      if (timer) return true;
      timer = setInterval(() => {
        void runOnce();
      }, options.intervalMs);
      timer.unref?.();
      return true;
    },
    async stop(): Promise<void> {
      if (timer) {
        clearInterval(timer);
        timer = undefined;
      }
      for (let i = 0; i < 50 && inProgress; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    },
    runOnce,
    getStatus() {
      return {
        enabled: options.enabled,
        intervalMs: options.intervalMs,
        inProgress,
        lastRunStartedAt,
        lastRunFinishedAt,
        lastError,
        lastRan,
      };
    },
  };
};

export const agentLoopWorker = createAgentLoopWorker();
