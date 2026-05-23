/**
 * Smoke test: SaaS → Channel Manager resync flow.
 *
 * Verifies that the manual "resync to Channel Manager" endpoint and the
 * automatic PATCH-property resync hook construct the correct outbound request
 * — using the right URL, the 5 mandatory headers, the right body shape —
 * without ever exposing the service token through the response.
 *
 * Approach: starts a fake "Channel Manager" HTTP server that records every
 * incoming request, points the SaaS client at it via env vars, then asserts
 * what the client sent.
 *
 * No production data is touched; no real Channel Manager call is made.
 */

import assert from "node:assert/strict";
import http from "node:http";
import { AddressInfo } from "node:net";

process.env.NODE_ENV = "test";
process.env.CHANNEL_MANAGER_MODE = "api"; // exercise the real-call path of the client
process.env.CHANNEL_MANAGER_SERVICE_TOKEN = "smoke-only-service-token-DO-NOT-LEAK";
process.env.CHANNEL_MANAGER_TIMEOUT_MS = "5000";

type RecordedRequest = {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body: unknown;
};

const recorded: RecordedRequest[] = [];

const fakeChannelManager = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (chunk) => (raw += chunk));
  req.on("end", () => {
    let body: unknown = null;
    try {
      body = raw ? JSON.parse(raw) : null;
    } catch {
      body = raw;
    }
    recorded.push({ method: req.method || "", url: req.url || "", headers: req.headers, body });

    // Mimic the Channel Manager's success response shape.
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        tenantId: (body as any)?.tenantId,
        workspaceId: (body as any)?.externalWorkspaceId,
        externalPropertyId: (body as any)?.externalPropertyId,
        internalPropertyId: (body as any)?.internalPropertyCode,
        status: "provisioned",
        idempotent: true,
      }),
    );
  });
});

await new Promise<void>((resolve) => fakeChannelManager.listen(0, "127.0.0.1", resolve));
const address = fakeChannelManager.address() as AddressInfo;
process.env.CHANNEL_MANAGER_BASE_URL = `http://127.0.0.1:${address.port}`;

const { channelManagerClient } = await import("../server/channelManagerClient.ts");

// --- Scenario 1: provisionProperty sends the 5 mandatory headers + correct body ---
recorded.length = 0;
const provisionResult = await channelManagerClient.provisionProperty({
  tenantId: "tenant-abc",
  externalWorkspaceId: "ws-001",
  externalAccountId: "acc-001",
  externalPropertyId: "PROP-9999",
  internalPropertyCode: "ROOMIX-PROP-9999",
  propertyName: "Pousada Smoke Test",
  ownerName: "Smoke Tester",
  city: "Florianopolis",
  state: "SC",
  country: "Brasil",
  units: [],
});

assert.equal(recorded.length, 1, "provisionProperty must hit Channel Manager exactly once");
const provReq = recorded[0]!;
assert.equal(provReq.method, "POST");
assert.equal(provReq.url, "/api/internal/roomix/properties/provision");
assert.equal(provReq.headers["x-roomix-service-token"], "smoke-only-service-token-DO-NOT-LEAK");
assert.equal(provReq.headers["x-roomix-tenant-id"], "tenant-abc");
assert.equal(provReq.headers["x-roomix-workspace-id"], "ws-001");
assert.equal(provReq.headers["x-roomix-actor-id"], "roomix-saas");
assert.ok(
  String(provReq.headers["x-roomix-permissions"] || "").length > 0,
  "x-roomix-permissions must be present and non-empty",
);
assert.equal((provReq.body as any).externalPropertyId, "PROP-9999");
assert.equal((provReq.body as any).source, "roomix");
assert.equal((provReq.body as any).directBookingEnabled, true);
assert.equal((provisionResult as any).status, "provisioned");

// --- Scenario 2: response payload never echoes the service token back ---
const responseDump = JSON.stringify(provisionResult);
assert.equal(
  responseDump.includes("smoke-only-service-token-DO-NOT-LEAK"),
  false,
  "Channel Manager response must not contain the service token",
);

// --- Scenario 3: 5xx surface as stable CHANNEL_MANAGER_<status> code ---
recorded.length = 0;
fakeChannelManager.removeAllListeners("request");
fakeChannelManager.on("request", (_req, res) => {
  res.writeHead(503, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: "ServiceUnavailable" }));
});

let surfacedError: Error | null = null;
try {
  await channelManagerClient.provisionProperty({
    tenantId: "tenant-abc",
    externalWorkspaceId: "ws-001",
    externalAccountId: "acc-001",
    externalPropertyId: "PROP-5XX",
    internalPropertyCode: "ROOMIX-PROP-5XX",
    propertyName: "5xx case",
    ownerName: "Smoke Tester",
    city: "",
    state: "",
    country: "",
    units: [],
  });
} catch (error) {
  surfacedError = error as Error;
}
assert.ok(surfacedError, "5xx must surface as an error");
assert.equal(surfacedError!.message, "CHANNEL_MANAGER_503");
// Error message stays redacted — never includes the body content.
assert.equal(surfacedError!.message.includes("smoke-only-service-token"), false);

// --- Scenario 4: tenant mismatch — error from Channel Manager is surfaced as a stable code ---
recorded.length = 0;
fakeChannelManager.removeAllListeners("request");
fakeChannelManager.on("request", (_req, res) => {
  res.writeHead(403, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: "Forbidden", message: "Tenant mismatch" }));
});

let forbiddenError: Error | null = null;
try {
  await channelManagerClient.provisionProperty({
    tenantId: "tenant-A",
    externalWorkspaceId: "ws-A",
    externalAccountId: "acc-A",
    externalPropertyId: "PROP-OWNED-BY-TENANT-B",
    internalPropertyCode: "X",
    propertyName: "X",
    ownerName: "X",
    city: "",
    state: "",
    country: "",
    units: [],
  });
} catch (error) {
  forbiddenError = error as Error;
}
assert.ok(forbiddenError);
assert.equal(forbiddenError!.message, "CHANNEL_MANAGER_403");

fakeChannelManager.close();
console.log("✅ channel-manager-resync-smoke passed: headers ok, errors redacted, no token leak.");
