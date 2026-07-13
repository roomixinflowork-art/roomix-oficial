import assert from "node:assert/strict";
import fs from "node:fs";
import { readChannelManagerMode } from "../server/channelManagerMode.ts";

assert.equal(
  readChannelManagerMode({ NODE_ENV: "production" }),
  "disabled",
  "Production must fail closed when CHANNEL_MANAGER_MODE is missing",
);
assert.equal(readChannelManagerMode({ NODE_ENV: "production", CHANNEL_MANAGER_MODE: "disabled" }), "disabled");
assert.equal(readChannelManagerMode({ NODE_ENV: "production", CHANNEL_MANAGER_MODE: "mock" }), "mock");
assert.equal(readChannelManagerMode({ NODE_ENV: "production", CHANNEL_MANAGER_MODE: "api" }), "api");
assert.equal(
  readChannelManagerMode({ NODE_ENV: "production", CHANNEL_MANAGER_MODE: "production" }),
  "disabled",
  "Unsupported mode labels must not activate network calls",
);
assert.equal(readChannelManagerMode({ NODE_ENV: "test" }), "mock", "Tests keep the explicit mock fallback");

process.env.NODE_ENV = "test";
process.env.CHANNEL_MANAGER_MODE = "disabled";
process.env.CHANNEL_MANAGER_BASE_URL = "http://127.0.0.1:1";
process.env.CHANNEL_MANAGER_OUTBOX_WORKER_ENABLED = "true";

const {
  createChannelManagerOutboxWorker,
  readChannelManagerOutboxWorkerOptions,
} = await import("../server/channelManagerOutboxWorker.ts");
const options = readChannelManagerOutboxWorkerOptions();
assert.equal(options.disabledByMode, true);
assert.equal(options.enabled, false, "Disabled mode must override the worker flag");

const worker = createChannelManagerOutboxWorker(options);
const workerResult = await worker.runOnce();
assert.equal(workerResult.skipped, true);
assert.equal(workerResult.reason, "channel_manager_disabled");

const { channelManagerClient } = await import("../server/channelManagerClient.ts");
await assert.rejects(
  channelManagerClient.getSummary("tenant-a", "workspace-a", "ROOMIX-PROP-A"),
  (error: unknown) =>
    error instanceof Error &&
    "code" in error &&
    (error as Error & { code: string }).code === "CHANNEL_MANAGER_DISABLED",
  "Disabled mode must return an explicit unavailable error before any network call",
);

await assert.rejects(
  channelManagerClient.provisionProperty({
    tenantId: "tenant-a",
    externalWorkspaceId: "workspace-a",
    externalAccountId: "account-a",
    externalPropertyId: "ROOMIX-PROP-A",
    internalPropertyCode: "PROP-A",
    propertyName: "Propriedade interna",
    ownerName: "Operador interno",
    city: "São Paulo",
    state: "SP",
    country: "BR",
    units: [],
  }),
  (error: unknown) =>
    error instanceof Error &&
    "code" in error &&
    (error as Error & { code: string }).code === "CHANNEL_MANAGER_DISABLED",
  "Disabled mode must reject provisioning before any network call",
);

await assert.rejects(
  channelManagerClient.sendOperationalEvent("tenant-a", "workspace-a", {
    eventId: "evt-disabled",
    eventType: "reservation.created",
    idempotencyKey: "disabled:evt-disabled",
    propertyId: "prop-a",
    externalPropertyId: "ROOMIX-PROP-A",
    reservationId: "res-a",
    source: "direct",
    checkIn: "2026-07-13",
    checkOut: "2026-07-14",
    status: "confirmed",
    timestamp: "2026-07-13T00:00:00.000Z",
  }),
  (error: unknown) =>
    error instanceof Error &&
    "code" in error &&
    (error as Error & { code: string }).code === "CHANNEL_MANAGER_DISABLED",
  "Disabled mode must reject outbox delivery before any network call",
);

const serverSource = fs.readFileSync(new URL("../server.ts", import.meta.url), "utf8");
assert(serverSource.includes("channelMode: readChannelManagerMode()"));
assert(serverSource.includes('reason: "channel_manager_disabled"'));
assert(serverSource.includes('sendError(res, 503, "CHANNEL_MANAGER_DISABLED")'));

const reportsSource = fs.readFileSync(
  new URL("../server/db/reportsRepositoryV2.ts", import.meta.url),
  "utf8",
);
assert(reportsSource.includes("r.source"));
assert(!reportsSource.includes("channelManagerClient"));

console.log("channel-manager-mode-safety-smoke: disabled mode is fail-closed and mock-free");
