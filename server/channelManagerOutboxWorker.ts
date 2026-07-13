import crypto from "node:crypto";
import { directChannelOutbox } from "./directChannelOutbox.ts";
import {
  parseOutboxNumber,
  readChannelManagerOutboxMaxAttempts,
} from "./channelManagerOutboxConfig.ts";
import { isChannelManagerDisabled } from "./channelManagerMode.ts";

type ChannelManagerOutboxWorkerOptions = {
  enabled?: boolean;
  intervalMs?: number;
  batchSize?: number;
  maxAttempts?: number;
  lockTimeoutMs?: number;
  workerId?: string;
  disabledByMode?: boolean;
};

type ChannelManagerOutboxWorkerRuntimeStatus = {
  enabled: boolean;
  running: boolean;
  inProgress: boolean;
  workerId: string;
  intervalMs: number;
  batchSize: number;
  maxAttempts: number;
  lockTimeoutMs: number;
  lastRunStartedAt: string | null;
  lastRunFinishedAt: string | null;
  lastRunProcessed: number;
  lastRunDelivered: number;
  lastRunRetried: number;
  lastRunFailed: number;
  lastError: string | null;
  disabledByMode: boolean;
};

const parseBoolean = (value: unknown, fallback = false) => {
  if (value === undefined || value === null || value === "") return fallback;
  return ["1", "true", "yes", "on"].includes(String(value).trim().toLowerCase());
};

export const readChannelManagerOutboxWorkerOptions = (
  env: NodeJS.ProcessEnv = process.env,
): Required<ChannelManagerOutboxWorkerOptions> => {
  const disabledByMode = isChannelManagerDisabled(env);
  return {
    enabled: parseBoolean(env.CHANNEL_MANAGER_OUTBOX_WORKER_ENABLED, false) && !disabledByMode,
    intervalMs: parseOutboxNumber(env.CHANNEL_MANAGER_OUTBOX_WORKER_INTERVAL_MS, 30_000, 1_000, 60 * 60 * 1000),
    batchSize: parseOutboxNumber(env.CHANNEL_MANAGER_OUTBOX_WORKER_BATCH_SIZE, 25, 1, 250),
    maxAttempts: readChannelManagerOutboxMaxAttempts(env),
    lockTimeoutMs: parseOutboxNumber(env.CHANNEL_MANAGER_OUTBOX_LOCK_TIMEOUT_MS, 5 * 60 * 1000, 10_000, 60 * 60 * 1000),
    workerId: env.CHANNEL_MANAGER_OUTBOX_WORKER_ID || `roomix-saas-outbox-${process.pid}-${crypto.randomUUID()}`,
    disabledByMode,
  };
};

export const createChannelManagerOutboxWorker = (options = readChannelManagerOutboxWorkerOptions()) => {
  let timer: NodeJS.Timeout | null = null;
  let currentRun: Promise<void> | null = null;
  const status: ChannelManagerOutboxWorkerRuntimeStatus = {
    enabled: Boolean(options.enabled),
    running: false,
    inProgress: false,
    workerId: options.workerId,
    intervalMs: options.intervalMs,
    batchSize: options.batchSize,
    maxAttempts: options.maxAttempts,
    lockTimeoutMs: options.lockTimeoutMs,
    lastRunStartedAt: null,
    lastRunFinishedAt: null,
    lastRunProcessed: 0,
    lastRunDelivered: 0,
    lastRunRetried: 0,
    lastRunFailed: 0,
    lastError: null,
    disabledByMode: Boolean(options.disabledByMode),
  };

  const runOnce = async () => {
    if (status.disabledByMode) {
      return { skipped: true, reason: "channel_manager_disabled", status: { ...status } };
    }
    if (status.inProgress) return { skipped: true, reason: "already_running", status: { ...status } };
    status.inProgress = true;
    status.lastRunStartedAt = new Date().toISOString();
    status.lastError = null;
    try {
      const results = await directChannelOutbox.deliverPendingChannelManagerOutboxEvents({
        limit: status.batchSize,
        maxAttempts: status.maxAttempts,
        workerId: status.workerId,
        lockTimeoutMs: status.lockTimeoutMs,
      });
      status.lastRunProcessed = results.filter(Boolean).length;
      status.lastRunDelivered = results.filter((event) => event?.status === "delivered" || event?.status === "ignored").length;
      status.lastRunRetried = results.filter((event) => event?.status === "retrying").length;
      status.lastRunFailed = results.filter((event) => event?.status === "failed").length;
      return { skipped: false, status: { ...status }, results };
    } catch (error) {
      status.lastError = error instanceof Error ? error.message : "CHANNEL_MANAGER_OUTBOX_WORKER_ERROR";
      return { skipped: false, status: { ...status }, error: status.lastError };
    } finally {
      status.inProgress = false;
      status.lastRunFinishedAt = new Date().toISOString();
    }
  };

  const schedule = () => {
    if (!status.enabled || timer) return;
    timer = setInterval(() => {
      currentRun = runOnce().then(() => undefined);
    }, status.intervalMs);
    timer.unref?.();
  };

  return {
    start() {
      if (!status.enabled) return false;
      if (status.running) return true;
      status.running = true;
      schedule();
      currentRun = runOnce().then(() => undefined);
      return true;
    },
    async stop() {
      status.running = false;
      if (timer) clearInterval(timer);
      timer = null;
      if (currentRun) await currentRun.catch(() => undefined);
      return { ...status };
    },
    async runOnce() {
      return runOnce();
    },
    async getStatus() {
      return {
        ...status,
        outbox: await directChannelOutbox.getStats(),
      };
    },
  };
};

export const channelManagerOutboxWorker = createChannelManagerOutboxWorker();
