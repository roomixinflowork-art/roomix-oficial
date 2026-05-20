import assert from "node:assert/strict";
import http from "node:http";
import { readFile } from "node:fs/promises";

process.env.NODE_ENV = "test";
process.env.CHANNEL_MANAGER_MODE = "api";
process.env.CHANNEL_MANAGER_SERVICE_TOKEN = "server-only-test-token";
process.env.CHANNEL_MANAGER_TIMEOUT_MS = "5000";

const sourceClient = await readFile(new URL("../server/channelManagerClient.ts", import.meta.url), "utf8");
const sourceFrontend = await readFile(new URL("../src/services/romixChannelService.ts", import.meta.url), "utf8");
const sourceServer = await readFile(new URL("../server.ts", import.meta.url), "utf8");

assert(!sourceClient.includes("Authorization"), "Channel Manager client must not use Authorization bearer auth");
assert(sourceClient.includes("CHANNEL_MANAGER_MODE"), "Client must support CHANNEL_MANAGER_MODE");
assert(sourceClient.includes("MODE === \"mock\""), "Client must keep mock mode behavior");
assert(!sourceFrontend.includes("CHANNEL_MANAGER_SERVICE_TOKEN"), "Frontend service must not reference the service token");
assert(!sourceFrontend.includes("x-roomix-service-token"), "Frontend service must not send server-only headers");
assert(!sourceFrontend.includes("x-tenant-id"), "Frontend service must not send tenant context headers");
assert(!sourceFrontend.includes("x-workspace-id"), "Frontend service must not send workspace context headers");
assert(sourceServer.includes("submitOtpCode"), "SaaS backend must route OTP through submit-code");
assert(sourceServer.includes("requireChannelManagerIncluded"), "SaaS backend must enforce Channel Manager plan gates");
assert(sourceServer.includes("CHANNEL_MANAGER_NOT_INCLUDED"), "SaaS backend must return a safe plan-gate error");
assert(
  sourceServer.includes('requireSuperadmin("channel_health_check_run")') &&
    sourceServer.includes('requireSuperadmin("channel_connection_listing_ids_extract")') &&
    sourceServer.includes('requireSuperadmin("channel_mapping_suggestions_generate")') &&
    sourceServer.includes('requireSuperadmin("channel_manager_advanced_session_requested")'),
  "SaaS backend must protect advanced Channel Manager actions with superadmin guards",
);
assert(sourceServer.includes("validateRoomixMappingTargets"), "SaaS backend must validate Roomix room/room type mapping targets");
assert(
  sourceServer.includes("buildUnavailableChannelSummary") &&
    sourceServer.includes("channel_summary_unavailable") &&
    sourceServer.includes("pricing_rules_unavailable"),
  "SaaS backend must degrade Channel Manager summary/pricing reads without a generic 500.",
);
assert(
  sourceServer.includes("channel_connection_intakes_unavailable") &&
    sourceServer.includes("unavailable: true") &&
    sourceServer.includes("diagnostic: { code }"),
  "SaaS backend must return an explicit unavailable intake state with diagnostics only for superadmin.",
);
assert(
  sourceServer.includes("channel_pending_agent_actions_unavailable") &&
    sourceServer.includes("channel_agent_brain_status_unavailable") &&
    sourceServer.includes('mode: "unavailable"'),
  "SaaS backend must degrade optional internal Channel Manager reads without frontend 5xx noise.",
);
assert(sourceClient.includes("listingMappings"), "Channel Manager client/mock must preserve multi-listing mapping payloads");
assert(sourceClient.includes("/agents/runs"), "Client must use corrected /agents/runs path (not /agent-runs)");
assert(sourceClient.includes("/agents/tasks"), "Client must use corrected /agents/tasks path (not /agent-tasks)");
assert(sourceClient.includes("/agents/actions/pending"), "Client must use corrected /agents/actions/pending path");
assert(sourceClient.includes("/listings/extract-ids"), "Client must use corrected /listings/extract-ids path (not /listings/extract)");
assert(sourceClient.includes("getSyncWindowConfig"), "Client must expose sync window configuration method");
for (const channelCode of ["BOOKING", "AIRBNB", "EXPEDIA", "HOSTELWORLD"]) {
  assert(sourceClient.includes(channelCode), `Client contract should include ${channelCode}`);
}

const seenRequests: Array<{ method?: string; url?: string; headers: http.IncomingHttpHeaders; body: string }> = [];

const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => {
    body += chunk;
  });
  req.on("end", () => {
    seenRequests.push({ method: req.method, url: req.url, headers: req.headers, body });
    assert.equal(req.headers["x-roomix-service-token"], "server-only-test-token");
    assert.equal(req.headers["x-roomix-tenant-id"], "tenant-a");
    assert.equal(req.headers["x-roomix-workspace-id"], "workspace-a");
    assert.equal(req.headers["x-roomix-actor-id"], "roomix-saas");
    assert.equal(
      req.headers["x-roomix-permissions"],
      "view,request_channel,direct_reservation,sync_event,pricing_rules,preflight,test_connection,agent_run",
    );
    assert(!req.headers.authorization, "Authorization bearer header must not be sent");

    res.setHeader("Content-Type", "application/json");
    if (req.url?.endsWith("/connection-intakes") && req.method === "POST") {
      const parsed = JSON.parse(body || "{}");
      assert.deepEqual(parsed.desiredChannels, ["BOOKING", "AIRBNB"]);
      assert.equal(parsed.listingMappings.length, 2, "Intake payload must support multiple listings");
      assert.equal(parsed.listingMappings[0].roomTypeId, "rt-a", "Listing mapping must carry Roomix room type ids");
      assert.equal(parsed.listingMappings[1].roomId, "room-2", "Listing mapping must carry Roomix room ids");
      res.end(JSON.stringify({ id: "intake-api-1", status: "DRAFT", desiredChannels: parsed.desiredChannels }));
      return;
    }
    if (req.url?.endsWith("/submit") && req.method === "POST") {
      res.end(JSON.stringify({ id: "intake-api-1", status: "ANALYSIS_IN_PROGRESS" }));
      return;
    }
    if (req.url?.endsWith("/submit-code") && req.method === "POST") {
      const parsed = JSON.parse(body || "{}");
      assert.equal(parsed.code, "123456");
      res.end(JSON.stringify({ id: "intake-api-1", status: "OTP_SUBMITTED" }));
      return;
    }
    if (req.url?.includes("/agents/runs") && req.method === "GET") {
      res.end(JSON.stringify([{ id: "run-1", status: "completed" }]));
      return;
    }
    if (req.url?.includes("/sync-windows/") && req.method === "GET") {
      res.end(JSON.stringify({
        channelCode: "BOOKING",
        config: { maxSyncDays: 180, syncWindowSizeDays: 7, supportsFullYearSync: false, requiresWindowedSync: true },
        windows: [{ startDay: 0, endDay: 7 }, { startDay: 7, endDay: 14 }],
      }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: "not_found" }));
  });
});

await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
assert(address && typeof address === "object", "Server should expose a test address");
process.env.CHANNEL_MANAGER_BASE_URL = `http://127.0.0.1:${address.port}`;

try {
  const { channelManagerClient } = await import("../server/channelManagerClient.ts");
  const created = await channelManagerClient.createConnectionIntake(
    "tenant-a",
    "workspace-a",
    "ROOMIX-PROP-A",
    {
      requesterName: "Client",
      requesterEmail: "client@example.test",
      requesterWhatsapp: "+5500000000000",
      desiredChannels: ["BOOKING", "AIRBNB"],
      listingMappings: [
        {
          channelCode: "BOOKING",
          listingName: "Quarto Standard Booking",
          externalListingId: "bk-101",
          roomTypeId: "rt-a",
        },
        {
          channelCode: "AIRBNB",
          listingName: "Suite Airbnb",
          listingUrl: "https://www.airbnb.com/rooms/202",
          roomId: "room-2",
        },
      ],
    },
  );
  assert.equal(created.id, "intake-api-1", "SaaS client should create intake through Channel Manager API mode");

  const submitted = await channelManagerClient.submitConnectionIntake("tenant-a", "workspace-a", "intake-api-1");
  assert.equal(submitted.status, "ANALYSIS_IN_PROGRESS", "Submit intake should use the submit endpoint");

  const otp = await channelManagerClient.submitOtpCode("tenant-a", "workspace-a", "intake-api-1", "otp-1", "123456");
  assert.equal(otp.status, "OTP_SUBMITTED", "OTP must be submitted through submit-code");

  const runs = await channelManagerClient.getAgentRuns("tenant-a", "workspace-a", "ROOMIX-PROP-A");
  assert.equal(runs[0].id, "run-1", "Agent runs should be proxied from Channel Manager");

  assert(
    seenRequests.some((request) => request.url?.includes("ROOMIX-PROP-A")),
    "Local property should be mapped to the external ROOMIX property id before API calls",
  );

  assert(
    seenRequests.some((request) => request.url?.includes("/agents/runs")),
    "Agent runs endpoint must use /agents/runs path (aligned with Channel Manager)",
  );

  const syncConfig = await channelManagerClient.getSyncWindowConfig("tenant-a", "workspace-a", "BOOKING");
  assert.equal(syncConfig.channelCode, "BOOKING", "Sync window config must return the requested channel");
  assert.equal(syncConfig.config.maxSyncDays, 180, "Booking max sync days should be 180");
  assert.equal(syncConfig.config.requiresWindowedSync, true, "Booking should require windowed sync");
  assert(syncConfig.windows.length > 1, "Booking should produce multiple sync windows");
  assert(
    seenRequests.some((request) => request.url?.includes("/sync-windows/BOOKING")),
    "Sync window endpoint must be called with channel code",
  );

  console.log("[channel-manager:intake:test] All intake integration checks passed.");
} finally {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}
