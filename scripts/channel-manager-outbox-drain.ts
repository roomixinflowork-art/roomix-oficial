import { directChannelOutbox } from "../server/directChannelOutbox.ts";
import { readChannelManagerOutboxWorkerOptions } from "../server/channelManagerOutboxWorker.ts";

const options = readChannelManagerOutboxWorkerOptions();
const startedAt = new Date().toISOString();

console.log("[channel-manager:outbox:drain] Starting manual drain.");
console.log(
  JSON.stringify(
    {
      startedAt,
      channelManagerMode: process.env.CHANNEL_MANAGER_MODE || "mock",
      batchSize: options.batchSize,
      maxAttempts: options.maxAttempts,
      lockTimeoutMs: options.lockTimeoutMs,
      workerId: `${options.workerId}-manual-drain`,
    },
    null,
    2,
  ),
);

const before = await directChannelOutbox.getStats();
const results = await directChannelOutbox.deliverPendingChannelManagerOutboxEvents({
  limit: options.batchSize,
  maxAttempts: options.maxAttempts,
  workerId: `${options.workerId}-manual-drain`,
  lockTimeoutMs: options.lockTimeoutMs,
});
const after = await directChannelOutbox.getStats();

const summary = {
  processed: results.filter(Boolean).length,
  delivered: results.filter((event) => event?.status === "delivered" || event?.status === "ignored").length,
  retrying: results.filter((event) => event?.status === "retrying").length,
  failed: results.filter((event) => event?.status === "failed").length,
  before,
  after,
  finishedAt: new Date().toISOString(),
};

console.log("[channel-manager:outbox:drain] Finished.");
console.log(JSON.stringify(summary, null, 2));

if (summary.failed > 0) process.exitCode = 1;
