import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";

type SmokeResult = {
  passed: number;
  failed: number;
};

const result: SmokeResult = { passed: 0, failed: 0 };

const assert = (label: string, condition: boolean, detail?: string) => {
  if (condition) {
    result.passed += 1;
    console.log(`  OK ${label}`);
    return;
  }
  result.failed += 1;
  console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ""}`);
};

const getFreePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });

const removeSqliteFileSet = (filename: string) => {
  for (const suffix of ["", "-wal", "-shm"]) {
    fs.rmSync(`${filename}${suffix}`, { force: true });
  }
};

const startFakeChannelManager = (port: number, requests: unknown[]) =>
  new Promise<http.Server>((resolve) => {
    const server = http.createServer((req, res) => {
      if (req.method !== "POST" || req.url !== "/api/roomix/events") {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "NOT_FOUND" }));
        return;
      }
      if (req.headers["x-roomix-service-token"] !== "local-roomix-service-token") {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "UNAUTHENTICATED" }));
        return;
      }

      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        const payload = body ? JSON.parse(body) : {};
        requests.push(payload);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            accepted: true,
            eventId: payload.eventId,
            idempotent: requests.filter((item: any) => item.eventId === payload.eventId).length > 1,
            deliveryMode: "dry_run",
          }),
        );
      });
    });
    server.listen(port, "127.0.0.1", () => resolve(server));
  });

const dbPath = path.resolve("data", "roomix-outbox-smoke.sqlite");
const port = await getFreePort();
removeSqliteFileSet(dbPath);

process.env.NODE_ENV = "test";
process.env.ROOMIX_DATABASE_PROVIDER = "sqlite";
process.env.DATABASE_URL = `file:${dbPath}`;
process.env.CHANNEL_MANAGER_MODE = "api";
process.env.CHANNEL_MANAGER_BASE_URL = `http://127.0.0.1:${port}`;
process.env.CHANNEL_MANAGER_SERVICE_TOKEN = "local-roomix-service-token";
process.env.CHANNEL_MANAGER_OUTBOX_MAX_ATTEMPTS = "7";

const { openRoomixDatabase } = await import("../server/db/database.ts");
const { seedQaFoundation } = await import("./db-seed.ts");
const {
  readChannelManagerOutboxMaxAttempts,
} = await import("../server/channelManagerOutboxConfig.ts");
const {
  readChannelManagerOutboxWorkerOptions,
} = await import("../server/channelManagerOutboxWorker.ts");
const {
  directChannelOutbox,
  deliverOutboxEvent,
  deliverPendingChannelManagerOutboxEvents,
} = await import("../server/directChannelOutbox.ts");

const db = openRoomixDatabase();
try {
  seedQaFoundation(db);
} finally {
  db.close();
}

console.log("\n=== Channel Manager persistent outbox smoke ===");

assert("Outbox direct config reads env max attempts", readChannelManagerOutboxMaxAttempts() === 7);
assert("Outbox worker config reads the same max attempts", readChannelManagerOutboxWorkerOptions().maxAttempts === 7);

const baseEvent = {
  tenantId: "tenant-roomix-qa",
  propertyId: "prop-qa-alpha",
  workspaceId: "ws-prop-qa-alpha",
  externalPropertyId: "ROOMIX-PROP-QA-ALPHA",
  eventType: "reservation.created" as const,
  eventId: "evt-outbox-smoke-created",
  idempotencyKey: "prop-qa-alpha:reservation.created:res-outbox-smoke:2026-12-10:2026-12-12",
  payload: {
    reservationId: "res-outbox-smoke",
    roomId: "room-qa-alpha-101",
    roomTypeId: "rt-qa-alpha-standard",
    checkIn: "2026-12-10",
    checkOut: "2026-12-12",
    status: "PENDING",
    source: "roomix_direct",
    tenantId: "forged-tenant",
    organizationId: "forged-org",
    metadata: {
      safeNote: "outbox-smoke",
      accessToken: "must-not-be-stored",
      organizationId: "forged-org",
    },
  },
};

const superadminContext: any = {
  user: { id: "user-roomix-superadmin" },
  actorUserId: "user-roomix-superadmin",
  tenantId: "tenant-roomix-qa",
  organizationId: "org-roomix-qa",
  workspaceId: "ws-roomix-qa",
  role: "SUPER_ADMIN_ROOMIX",
  securityRole: "SUPER_ADMIN_ROOMIX",
  permissions: [],
  allowedPropertyIds: ["prop-qa-alpha", "prop-qa-beta", "prop-qa-starter"],
  activePropertyId: "prop-qa-alpha",
  canAccessAllProperties: true,
};

await directChannelOutbox.addEvent(baseEvent);
const offlineStats = await directChannelOutbox.getStats();
assert("Offline Channel Manager does not lose event", offlineStats.total >= 1, JSON.stringify(offlineStats));
assert("Offline delivery schedules retry", offlineStats.retrying >= 1 || offlineStats.failed >= 1, JSON.stringify(offlineStats));
const offlineEvents = await directChannelOutbox.listEventsForProperty(superadminContext, "prop-qa-alpha", 10);
const offlinePersisted = offlineEvents.find((event) => event.eventId === baseEvent.eventId);
assert("Persisted outbox metadata stores unified max attempts", (offlinePersisted?.metadata as any)?.maxAttempts === 7);

const deadLetterEvent = {
  ...baseEvent,
  eventId: "evt-outbox-smoke-dead-letter",
  idempotencyKey: "prop-qa-alpha:reservation.created:res-outbox-dead-letter:2026-12-14:2026-12-16",
  payload: {
    ...baseEvent.payload,
    reservationId: "res-outbox-dead-letter",
    checkIn: "2026-12-14",
    checkOut: "2026-12-16",
    metadata: {
      safeNote: "dead-letter-smoke",
      secretToken: "must-not-be-stored-in-dead-letter",
    },
  },
};

await directChannelOutbox.addEvent({ ...deadLetterEvent, maxAttempts: 1 });
const deadLetterEvents = await directChannelOutbox.listEventsForProperty(superadminContext, "prop-qa-alpha", 20);
const deadLetterPersisted = deadLetterEvents.find((event) => event.eventId === deadLetterEvent.eventId);
assert("Event exceeding max attempts becomes failed", deadLetterPersisted?.status === "failed", JSON.stringify(deadLetterPersisted));
assert("Failed event is marked for manual review", deadLetterPersisted?.requiresManualReview === true, JSON.stringify(deadLetterPersisted));
assert("Failed event has dead-letter timestamp", Boolean(deadLetterPersisted?.deadLetteredAt), JSON.stringify(deadLetterPersisted));
assert("Dead-letter failure summary is sanitized", !JSON.stringify(deadLetterPersisted).includes("must-not-be-stored-in-dead-letter"));

const requests: unknown[] = [];
const fakeServer = await startFakeChannelManager(port, requests);
try {
  await deliverPendingChannelManagerOutboxEvents({ maxAttempts: 7 });
  assert("Dead-letter event is not reprocessed automatically", requests.length === 0, JSON.stringify(requests));

  await deliverOutboxEvent(baseEvent.eventId);
  const deliveredStats = await directChannelOutbox.getStats();
  assert("Retry delivers persisted event", deliveredStats.delivered >= 1, JSON.stringify(deliveredStats));
  assert("Fake Channel Manager received one event", requests.length === 1, JSON.stringify(requests));

  await deliverOutboxEvent(baseEvent.eventId);
  assert("Delivered event is not sent twice", requests.length === 1, JSON.stringify(requests));

  await directChannelOutbox.addEvent(baseEvent);
  const duplicateStats = await directChannelOutbox.getStats();
  assert("Duplicate idempotency key does not create new row", duplicateStats.total === deliveredStats.total, JSON.stringify(duplicateStats));

  const events = await directChannelOutbox.listEventsForProperty(superadminContext, "prop-qa-alpha", 10);
  const persisted = events.find((event) => event.eventId === baseEvent.eventId);
  const serialized = JSON.stringify(persisted?.payload || {});
  assert("Payload keeps property scope", persisted?.propertyId === "prop-qa-alpha");
  assert("Payload does not store forged tenant/organization", !serialized.includes("forged-tenant") && !serialized.includes("forged-org"), serialized);
  assert("Payload does not store secrets", !serialized.includes("must-not-be-stored"), serialized);

  const retriedDeadLetter = await directChannelOutbox.retryEventForProperty(
    superadminContext,
    "prop-qa-alpha",
    deadLetterEvent.eventId,
  );
  assert("Superadmin manual retry delivers dead-letter event", retriedDeadLetter?.status === "delivered", JSON.stringify(retriedDeadLetter));
  assert("Manual retry clears manual review flag", retriedDeadLetter?.requiresManualReview === false, JSON.stringify(retriedDeadLetter));
  assert("Manual retry records reviewer", retriedDeadLetter?.reviewedByUserId === superadminContext.actorUserId, JSON.stringify(retriedDeadLetter));

  const auditDb = openRoomixDatabase();
  try {
    const auditRows = auditDb
      .prepare(
        `SELECT action, property_id, actor_user_id, metadata_json
         FROM audit_logs
         WHERE property_id = ?
           AND action IN ('channel_manager_outbox_dead_lettered', 'channel_manager_outbox_manual_retry')
         ORDER BY created_at ASC`,
      )
      .all("prop-qa-alpha") as Array<{
      action: string;
      property_id: string;
      actor_user_id: string;
      metadata_json: string;
    }>;
    const auditSerialized = JSON.stringify(auditRows);
    assert("Outbox dead-letter is persisted to audit_logs", auditRows.some((row) => row.action === "channel_manager_outbox_dead_lettered"));
    assert("Outbox manual retry is persisted to audit_logs", auditRows.some((row) => row.action === "channel_manager_outbox_manual_retry"));
    assert(
      "Outbox audit stays property-scoped",
      auditRows.every((row) => row.property_id === "prop-qa-alpha"),
      auditSerialized,
    );
    assert("Outbox audit does not store secrets", !auditSerialized.includes("must-not-be-stored"), auditSerialized);
    assert(
      "Outbox retry audit records actor",
      auditRows.some(
        (row) =>
          row.action === "channel_manager_outbox_manual_retry" &&
          row.actor_user_id === superadminContext.actorUserId,
      ),
      auditSerialized,
    );
  } finally {
    auditDb.close();
  }

  const ownerContext = {
    ...superadminContext,
    actorUserId: "user-roomix-owner-alpha",
    tenantId: "tenant-roomix-qa",
    organizationId: "org-forbidden",
    role: "TENANT_OWNER",
    securityRole: "TENANT_OWNER",
    canAccessAllProperties: false,
    allowedPropertyIds: ["prop-qa-alpha"],
  };
  const betaAsOwner = await directChannelOutbox
    .listEventsForProperty(ownerContext, "prop-qa-beta", 10)
    .then(() => "allowed")
    .catch((error) => error?.code || error?.message || "blocked");
  assert("Property-scoped outbox blocks owner from another property", betaAsOwner === "PROPERTY_FORBIDDEN", String(betaAsOwner));

  await directChannelOutbox.addEvent({
    ...baseEvent,
    eventType: "reservation.cancelled",
    eventId: "evt-outbox-smoke-cancelled",
    idempotencyKey: "prop-qa-alpha:reservation.cancelled:res-outbox-smoke:2026-12-10:2026-12-12",
    payload: {
      ...baseEvent.payload,
      status: "CANCELLED",
      source: "roomix_direct",
    },
  });
  await directChannelOutbox.addEvent({
    ...baseEvent,
    eventType: "availability.released",
    eventId: "evt-outbox-smoke-released",
    idempotencyKey: "prop-qa-alpha:availability.released:res-outbox-smoke:2026-12-10:2026-12-12",
    payload: {
      ...baseEvent.payload,
      status: "CANCELLED",
      source: "roomix_direct",
    },
  });
  const finalStats = await directChannelOutbox.getStats();
  assert("Cancellation/release events persisted and delivered", finalStats.delivered >= 3, JSON.stringify(finalStats));
} finally {
  await new Promise<void>((resolve) => fakeServer.close(() => resolve()));
}

console.log(`\nResults: ${result.passed} passed, ${result.failed} failed`);
if (result.failed > 0) process.exit(1);
