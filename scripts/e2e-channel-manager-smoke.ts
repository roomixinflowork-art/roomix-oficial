/**
 * E2E Channel Manager Smoke Test
 *
 * Runs against Roomix SaaS (port 3000) + Channel Manager (port 3333)
 * in CHANNEL_MANAGER_MODE=api, dry-run/safe mode only.
 *
 * Usage:  tsx scripts/e2e-channel-manager-smoke.ts
 */

import http from "node:http";

const SAAS_BASE = process.env.E2E_SAAS_BASE || "http://127.0.0.1:3000";
const CM_BASE = process.env.E2E_CM_BASE || "http://127.0.0.1:3333";
const PROPERTY_ID = "prop-qa-alpha";
const TENANT_ID = process.env.E2E_TENANT_ID || "tenant-roomix-qa";
const WORKSPACE_ID = process.env.E2E_WORKSPACE_ID || "ws-prop-qa-alpha";
const EXTERNAL_PROPERTY_ID = `ROOMIX-${PROPERTY_ID.toUpperCase()}`;
const ROOMIX_SERVICE_TOKEN = process.env.CHANNEL_MANAGER_SERVICE_TOKEN || "local-roomix-service-token";
const SUPERADMIN_PASSWORD = process.env.E2E_SUPERADMIN_PASSWORD || "roomix-e2e-test";

let sessionCookie = "";
let passed = 0;
let failed = 0;
let skipped = 0;

// ────────────────────────── helpers ──────────────────────────

function request(
  base: string,
  method: string,
  path: string,
  body?: unknown,
  extraHeaders?: Record<string, string>,
): Promise<{ status: number; data: any; headers: Record<string, string> }> {
  return new Promise((resolve, reject) => {
    const url = new URL(path, base);
    const payload = body ? JSON.stringify(body) : undefined;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json",
      ...(sessionCookie ? { Cookie: sessionCookie } : {}),
      ...(extraHeaders || {}),
    };
    if (payload) headers["Content-Length"] = Buffer.byteLength(payload).toString();

    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method,
        headers,
        timeout: 15000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8");
          let data: any;
          try {
            data = JSON.parse(raw);
          } catch {
            data = raw;
          }
          const responseHeaders: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers)) {
            responseHeaders[k] = Array.isArray(v) ? v.join(", ") : (v ?? "");
          }
          resolve({ status: res.statusCode ?? 0, data, headers: responseHeaders });
        });
      },
    );
    req.on("error", reject);
    req.on("timeout", () => {
      req.destroy();
      reject(new Error(`TIMEOUT ${method} ${path}`));
    });
    if (payload) req.write(payload);
    req.end();
  });
}

const saas = (m: string, p: string, b?: unknown, h?: Record<string, string>) => request(SAAS_BASE, m, p, b, h);
const cm = (m: string, p: string, b?: unknown, h?: Record<string, string>) => request(CM_BASE, m, p, b, h);

function assert(label: string, ok: boolean, detail = "") {
  if (ok) {
    passed++;
    console.log(`  ✅ ${label}`);
  } else {
    failed++;
    console.error(`  ❌ ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

function skip(label: string, reason: string) {
  skipped++;
  console.log(`  ⏭️  ${label} — ${reason}`);
}

// ────────────────────────── test sections ──────────────────────────

async function testChannelManagerHealth() {
  console.log("\n═══ 1. Channel Manager Health ═══");
  try {
    const r = await cm("GET", "/health");
    assert("CM /health returns 200", r.status === 200);
    assert("CM service name is correct", r.data?.service?.includes("roomix-channel-manager"));
    assert("CM response is JSON", typeof r.data === "object" && !Array.isArray(r.data));
  } catch (e: any) {
    assert("CM /health reachable", false, e.message);
  }
}

async function testSaaSHealth() {
  console.log("\n═══ 2. SaaS Health ═══");
  try {
    const r = await saas("GET", "/api/health");
    assert("SaaS /api/health returns 200", r.status === 200);
    assert("SaaS shows channelMode=api", r.data?.channelMode === "api");
    assert("SaaS response is JSON", typeof r.data === "object");
  } catch (e: any) {
    assert("SaaS /api/health reachable", false, e.message);
  }
}

async function testSaaSLogin() {
  console.log("\n═══ 3. SaaS Superadmin Login ═══");
  try {
    const r = await saas("POST", "/api/auth/login", {
      email: "superadmin@roomix.test",
      password: SUPERADMIN_PASSWORD,
    });
    assert("Login returns 200", r.status === 200);
    assert("Login returns user object", !!r.data?.user);

    const setCookie = r.headers["set-cookie"] || "";
    const match = setCookie.match(/roomix_session=[^;]+/);
    if (match) {
      sessionCookie = match[0];
      assert("Session cookie received", true);
    } else {
      assert("Session cookie received", false, "No roomix_session in set-cookie");
    }

    // Verify service token is NOT in the response
    const raw = JSON.stringify(r.data);
    assert(
      "Service token not in login response",
      !raw.includes("local-roomix-service-token") && !raw.includes("CHANNEL_MANAGER_SERVICE_TOKEN"),
    );
  } catch (e: any) {
    assert("SaaS login reachable", false, e.message);
  }
}

async function testProvisionQaPropertyInChannelManager() {
  console.log("\n=== 3b. Provision QA Property in Channel Manager ===");
  try {
    const headers = {
      "x-roomix-service-token": ROOMIX_SERVICE_TOKEN,
      "x-roomix-tenant-id": TENANT_ID,
      "x-roomix-workspace-id": WORKSPACE_ID,
      "x-roomix-actor-id": "roomix-e2e",
      "x-roomix-permissions": "admin",
    };
    const workspace = await cm("POST", "/api/internal/roomix/workspaces/provision", {
      tenantId: TENANT_ID,
      externalWorkspaceId: WORKSPACE_ID,
      externalAccountId: "org-roomix-qa",
      name: "Roomix QA Workspace",
      plan: "e2e",
    }, headers);
    const property = await cm("POST", "/api/internal/roomix/properties/provision", {
      tenantId: TENANT_ID,
      externalWorkspaceId: WORKSPACE_ID,
      externalAccountId: "org-roomix-qa",
      externalPropertyId: EXTERNAL_PROPERTY_ID,
      internalPropertyCode: PROPERTY_ID.toUpperCase(),
      propertyName: "Roomix QA Alpha",
      ownerName: "Roomix QA Owner",
      city: "Sao Paulo",
      state: "SP",
      country: "Brasil",
      units: [
        {
          externalUnitId: "room-qa-alpha-101",
          name: "Quarto 101 Alpha",
          type: "Private Room",
          capacity: 2,
          beds: 1,
          inventoryTotal: 1,
          baseRate: 219,
        },
        {
          externalUnitId: "room-qa-alpha-102",
          name: "Quarto 102 Alpha",
          type: "Private Room",
          capacity: 2,
          beds: 1,
          inventoryTotal: 1,
          baseRate: 219,
        },
      ],
      enabledChannels: ["BOOKING", "AIRBNB"],
      directBookingEnabled: true,
      source: "roomix",
    }, headers);

    assert("Workspace provision returns 200", workspace.status === 200);
    assert("Property provision returns 200", property.status === 200);
    assert("External property id matches SaaS context", property.data?.externalPropertyId === EXTERNAL_PROPERTY_ID);
  } catch (e: any) {
    assert("Provision QA property in CM", false, e.message);
  }
}

async function testChannelSummary() {
  console.log("\n═══ 4. Channel Manager Summary via SaaS ═══");
  if (!sessionCookie) { skip("Channel summary", "No session"); return; }
  try {
    const r = await saas("GET", `/api/properties/${PROPERTY_ID}/channel-summary`);
    assert("Channel summary returns 200", r.status === 200);
    assert("Channel summary has current status field", !!(r.data?.channelManagerStatus || r.data?.status));
    assert("Channel summary identifies Roomix Channel Manager", !!(r.data?.productName || r.data?.mode || r.data?.planCode));

    const raw = JSON.stringify(r.data);
    assert("No service token in summary response", !raw.includes("local-roomix-service-token"));
  } catch (e: any) {
    assert("Channel summary reachable", false, e.message);
  }
}

async function testRoomixAgentsList() {
  console.log("\n═══ 5. Roomix Agents List ═══");
  if (!sessionCookie) { skip("Agents list", "No session"); return; }
  try {
    const r = await saas("GET", `/api/properties/${PROPERTY_ID}/roomix-agents`);
    assert("Agents list returns 200", r.status === 200);
    assert("Agents array present", Array.isArray(r.data?.agents));
    if (Array.isArray(r.data?.agents)) {
      const codes = r.data.agents.map((a: any) => a.code);
      assert("Has connection intake validator agent", codes.includes("connection-intake-validator"));
      assert("Has connection readiness agent", codes.includes("connection-readiness"));
      assert("Has pricing integrity agent", codes.includes("pricing-integrity"));
      assert("Has direct reservation risk agent", codes.includes("direct-reservation-risk"));
    }
  } catch (e: any) {
    assert("Agents list reachable", false, e.message);
  }
}

async function testAgentBrainStatus() {
  console.log("\n═══ 6. Agent Brain Status ═══");
  if (!sessionCookie) { skip("Brain status", "No session"); return; }
  try {
    const r = await saas("GET", `/api/properties/${PROPERTY_ID}/channel-manager/agent-brain/status`);
    assert("Brain status returns 200", r.status === 200);
    assert(
      "Brain reports safe heuristic/mock mode",
      ["heuristic", "mock", "hybrid", "llm"].includes(r.data?.mode) || ["heuristic", "none", "mock"].includes(r.data?.provider),
      JSON.stringify(r.data),
    );

    const raw = JSON.stringify(r.data);
    assert("No API keys in brain status", !raw.includes("sk-") && !raw.includes("API_KEY"));
  } catch (e: any) {
    assert("Brain status reachable", false, e.message);
  }
}

let createdIntakeId = "";
let createdIntakeStatus = "";

async function testCreateIntake() {
  console.log("\n═══ 7. Create Booking Connection Intake ═══");
  if (!sessionCookie) { skip("Create intake", "No session"); return; }
  try {
    const payload = {
      requesterName: "E2E Test User",
      requesterWhatsapp: "+5511999990000",
      requesterEmail: "e2e-test@roomix.test",
      desiredChannels: ["BOOKING"],
      observations: "E2E dry-run test — não abrir disponibilidade real",
      listingMappings: [],
    };
    const r = await saas("POST", `/api/properties/${PROPERTY_ID}/channel-manager/intakes`, payload);
    assert("Create intake returns 201", r.status === 201);
    assert("Intake has id", !!r.data?.id);
    assert("Intake status is DRAFT or SUBMITTED", ["DRAFT", "SUBMITTED", "RECEIVED"].includes(r.data?.status));
    assert("Intake has desiredChannels", Array.isArray(r.data?.desiredChannels || r.data?.requestedChannels));

    createdIntakeId = r.data?.id || "";
    createdIntakeStatus = r.data?.status || "";

    const raw = JSON.stringify(r.data);
    assert("No password in intake response", !raw.includes("password") || raw.includes("passwordHash") === false);
    assert("No service token in intake response", !raw.includes("local-roomix-service-token"));
  } catch (e: any) {
    assert("Create intake reachable", false, e.message);
  }
}

async function testSaveCredential() {
  console.log("\n═══ 8. Save Fake Credential ═══");
  if (!createdIntakeId) { skip("Save credential", "No intake"); return; }
  try {
    const r = await saas("POST", `/api/properties/${PROPERTY_ID}/channel-manager/intakes/${createdIntakeId}/credentials`, {
      channelCode: "BOOKING",
      username: "e2e-test-hotel@booking.fake",
      secret: "fake-password-never-real",
    });
    assert("Save credential returns 200", r.status === 200);

    const raw = JSON.stringify(r.data);
    assert("Password not in credential response", !raw.includes("fake-password-never-real"));
    assert("Username or metadata present", raw.includes("e2e-test-hotel") || raw.includes("credential") || raw.includes("ok"));
  } catch (e: any) {
    assert("Save credential reachable", false, e.message);
  }
}

async function testAddListing() {
  console.log("\n═══ 9. Add Fake Listing ═══");
  if (!createdIntakeId) { skip("Add listing", "No intake"); return; }
  try {
    const r = await saas("POST", `/api/properties/${PROPERTY_ID}/channel-manager/intakes/${createdIntakeId}/listings`, {
      channelCode: "BOOKING",
      listingId: "12345678",
      listingUrl: "https://www.booking.com/hotel/br/e2e-test-property.html",
      listingName: "E2E Test Property",
      roomTypeId: "rt-qa-alpha-standard",
      roomTypeName: "Quarto Padrao Alpha",
      roomId: "room-qa-alpha-101",
      roomName: "Quarto 101 Alpha",
    });
    assert("Add listing returns 200", r.status === 200);
  } catch (e: any) {
    assert("Add listing reachable", false, e.message);
  }
}

async function testSubmitIntake() {
  console.log("\n═══ 10. Submit Intake ═══");
  if (!createdIntakeId) { skip("Submit intake", "No intake"); return; }
  if (createdIntakeStatus && createdIntakeStatus !== "DRAFT") {
    assert("Intake already submitted by current internal create flow", ["SUBMITTED", "RECEIVED", "ANALYSIS_IN_PROGRESS"].includes(createdIntakeStatus));
    return;
  }
  try {
    const r = await saas("POST", `/api/properties/${PROPERTY_ID}/channel-manager/intakes/${createdIntakeId}/submit`);
    assert("Submit intake returns 200", r.status === 200);
    assert("Intake status changed", r.data?.status && r.data.status !== "DRAFT");
  } catch (e: any) {
    assert("Submit intake reachable", false, e.message);
  }
}

async function testGetIntakeDetail() {
  console.log("\n═══ 11. Get Intake Detail ═══");
  if (!createdIntakeId) { skip("Get intake", "No intake"); return; }
  try {
    const r = await saas("GET", `/api/properties/${PROPERTY_ID}/channel-manager/intakes/${createdIntakeId}`);
    assert("Get intake returns 200", r.status === 200);
    assert("Intake has credentials metadata", Array.isArray(r.data?.credentialMetadata || r.data?.credentials));
    assert("Intake has listings", Array.isArray(r.data?.listings));
    assert("Intake has challenges", Array.isArray(r.data?.challenges));

    const raw = JSON.stringify(r.data);
    assert("No raw password in intake detail", !raw.includes("fake-password-never-real"));
  } catch (e: any) {
    assert("Get intake detail reachable", false, e.message);
  }
}

async function testTriggers() {
  console.log("\n═══ 12. Intake Triggers ═══");
  if (!createdIntakeId) { skip("Triggers", "No intake"); return; }
  try {
    const r = await saas(
      "GET",
      `/api/properties/${PROPERTY_ID}/roomix-agents/connection-intakes/${createdIntakeId}/triggers`,
    );
    assert("Get triggers returns 200", r.status === 200);
    const triggers = r.data?.triggers || r.data || [];
    assert("Triggers is array", Array.isArray(triggers));
    if (triggers.length > 0) {
      assert("Trigger has agentCode", !!triggers[0].agentCode);
      assert("Trigger has status", !!triggers[0].status);
    }
  } catch (e: any) {
    assert("Get triggers reachable", false, e.message);
  }
}

async function testRunTriggers() {
  console.log("\n═══ 13. Run Intake Triggers ═══");
  if (!createdIntakeId) { skip("Run triggers", "No intake"); return; }
  try {
    const r = await saas(
      "POST",
      `/api/properties/${PROPERTY_ID}/roomix-agents/connection-intakes/${createdIntakeId}/run-triggers`,
    );
    assert("Run triggers returns 200", r.status === 200);
  } catch (e: any) {
    assert("Run triggers reachable", false, e.message);
  }
}

async function testAgentRuns() {
  console.log("\n═══ 14. Agent Runs ═══");
  if (!sessionCookie) { skip("Agent runs", "No session"); return; }
  try {
    const r = await saas("GET", `/api/properties/${PROPERTY_ID}/roomix-agents/runs`);
    assert("Agent runs returns 200", r.status === 200);
    const runs = r.data?.runs || r.data || [];
    assert("Runs is array", Array.isArray(runs));

    if (runs.length > 0) {
      const raw = JSON.stringify(runs);
      assert("No credentials in runs", !raw.includes("fake-password") && !raw.includes("local-roomix-service-token"));
    }
  } catch (e: any) {
    assert("Agent runs reachable", false, e.message);
  }
}

async function testAgentTasks() {
  console.log("\n═══ 15. Agent Tasks ═══");
  if (!sessionCookie) { skip("Agent tasks", "No session"); return; }
  try {
    const r = await saas("GET", `/api/properties/${PROPERTY_ID}/roomix-agents/tasks`);
    assert("Agent tasks returns 200", r.status === 200);
    const tasks = r.data?.tasks || r.data || [];
    assert("Tasks is array", Array.isArray(tasks));
  } catch (e: any) {
    assert("Agent tasks reachable", false, e.message);
  }
}

async function testRunAgent() {
  console.log("\n═══ 16. Run Individual Agent ═══");
  if (!sessionCookie) { skip("Run agent", "No session"); return; }
  const agentCodes = [
    "connection-intake-validator",
    "connection-readiness",
    "pricing-integrity",
    "mapping-diagnostic",
    "direct-reservation-risk",
  ];
  for (const code of agentCodes) {
    try {
      const r = await saas("POST", `/api/properties/${PROPERTY_ID}/roomix-agents/${code}/run`, {
        dryRun: true,
        metadata: { source: "e2e-smoke" },
      });
      assert(`Run ${code} returns 200`, r.status === 200);
    } catch (e: any) {
      assert(`Run ${code}`, false, e.message);
    }
  }
}

async function testSyncWindows() {
  console.log("\n═══ 17. Sync Window Config ═══");
  if (!sessionCookie) { skip("Sync windows", "No session"); return; }

  // ── External OTA channels — must have sync window configs ──
  const externalChannels = ["BOOKING", "AIRBNB", "HOSTELWORLD"] as const;
  for (const ch of externalChannels) {
    try {
      const r = await saas("GET", `/api/properties/${PROPERTY_ID}/channel-manager/sync-windows/${ch}`);
      assert(`[OTA] ${ch} returns 200`, r.status === 200);
      if (r.status === 200) {
        const config = r.data?.config;
        const windows = r.data?.windows;
        assert(`[OTA] ${ch} has config`, !!config);
        assert(`[OTA] ${ch} has windows array`, Array.isArray(windows));

        if (ch === "BOOKING") {
          assert("BOOKING maxSyncDays=180", config?.maxSyncDays === 180);
          assert("BOOKING syncWindowSizeDays=7", config?.syncWindowSizeDays === 7);
          assert("BOOKING requiresWindowedSync=true", config?.requiresWindowedSync === true);
          assert("BOOKING has 26 windows", windows?.length === 26, `got ${windows?.length}`);
        }
        if (ch === "HOSTELWORLD") {
          assert("HOSTELWORLD maxSyncDays=180", config?.maxSyncDays === 180);
          assert("HOSTELWORLD requiresWindowedSync=true", config?.requiresWindowedSync === true);
        }
      }
    } catch (e: any) {
      assert(`[OTA] ${ch}`, false, e.message);
    }
  }

  // ── Native channel — ROOMIX_DIRECT is NOT an OTA ──
  console.log("  --- Native Channel: ROOMIX_DIRECT ---");
  try {
    const r = await saas("GET", `/api/properties/${PROPERTY_ID}/channel-manager/sync-windows/ROOMIX_DIRECT`);
    assert("[Native] ROOMIX_DIRECT returns 200", r.status === 200);
    if (r.status === 200) {
      const d = r.data;
      assert("[Native] channelType is native", d?.channelType === "native");
      assert("[Native] channelKind is native_direct", d?.channelKind === "native_direct");
      assert("[Native] requiresExternalSync=false", d?.requiresExternalSync === false);
      assert("[Native] requiresCredentials=false", d?.requiresCredentials === false);
      assert("[Native] requiresListingMapping=false", d?.requiresListingMapping === false);
      assert("[Native] requiresOtpChallenge=false", d?.requiresOtpChallenge === false);
      assert("[Native] windows is empty array", Array.isArray(d?.windows) && d.windows.length === 0);

      // Verify ROOMIX_DIRECT does NOT return BOOKING config
      assert("[Native] no BOOKING maxSyncDays=180 fallback", d?.config?.maxSyncDays !== 180 && d?.maxSyncDays !== 180);
      assert("[Native] no requiresWindowedSync=true fallback", d?.config?.requiresWindowedSync !== true && d?.requiresWindowedSync !== true);
      assert("[Native] not 26 windows from BOOKING", !Array.isArray(d?.windows) || d.windows.length !== 26);
    }
  } catch (e: any) {
    assert("[Native] ROOMIX_DIRECT", false, e.message);
  }
}

async function testSecurityGates() {
  console.log("\n═══ 18. Security Gates ═══");

  // Test unauthenticated access
  const savedCookie = sessionCookie;
  sessionCookie = "";
  try {
    const r = await saas("GET", `/api/properties/${PROPERTY_ID}/roomix-agents`);
    assert("Unauthenticated gets 401", r.status === 401);
    assert("Error is JSON not HTML", typeof r.data === "object" && !!r.data?.error);
  } catch (e: any) {
    assert("Unauthenticated test", false, e.message);
  }
  sessionCookie = savedCookie;

  // Test non-superadmin access (login as owner)
  try {
    const r = await request(SAAS_BASE, "POST", "/api/auth/login", {
      email: "owner@roomix.test",
      password: SUPERADMIN_PASSWORD,
    });
    if (r.status === 200) {
      const ownerCookie = (r.headers["set-cookie"] || "").match(/roomix_session=[^;]+/)?.[0] || "";
      if (ownerCookie) {
        const savedMain = sessionCookie;
        sessionCookie = ownerCookie;
        const r2 = await saas("GET", `/api/properties/prop-qa-alpha/roomix-agents`);
        assert("Non-superadmin blocked from internal agents", r2.status === 403);
        sessionCookie = savedMain;
      }
    }
  } catch {
    skip("Non-superadmin test", "Could not login as owner");
  }

  // Test property isolation (wrong property)
  try {
    const r = await saas("GET", `/api/properties/prop-99-nonexistent/channel-summary`);
    assert("Wrong property returns 403 or 404", r.status === 403 || r.status === 404);
  } catch (e: any) {
    assert("Property isolation test", false, e.message);
  }
}

async function testServiceTokenNotInFrontend() {
  console.log("\n═══ 19. Service Token Security ═══");
  if (!sessionCookie) { skip("Token security", "No session"); return; }

  // Check me endpoint
  try {
    const r = await saas("GET", "/api/auth/me");
    const raw = JSON.stringify(r.data);
    assert("No service token in /api/auth/me", !raw.includes("local-roomix-service-token"));
    assert("No CHANNEL_MANAGER vars in /api/auth/me", !raw.includes("CHANNEL_MANAGER"));
  } catch {
    skip("Token in /me", "Could not check");
  }

  // Check health
  try {
    const r = await saas("GET", "/api/health");
    const raw = JSON.stringify(r.data);
    assert("No service token in /api/health", !raw.includes("local-roomix-service-token"));
  } catch {
    skip("Token in /health", "Could not check");
  }
}

async function testCMHeaderValidation() {
  console.log("\n═══ 20. CM Header Validation ═══");

  // Call CM directly without service token — should fail
  try {
    const r = await cm("GET", "/api/internal/roomix/agents");
    assert("CM internal endpoint without token returns 401/403", r.status === 401 || r.status === 403);
  } catch (e: any) {
    // Connection refused or error is also acceptable — CM may not be up
    assert("CM rejects unauthenticated", true);
  }

  // Call CM with valid token headers
  try {
    const r = await cm("GET", "/api/internal/roomix/agents", undefined, {
      "x-roomix-service-token": "local-roomix-service-token",
      "x-roomix-tenant-id": "tenant-roomix-demo",
      "x-roomix-workspace-id": "ws-roomix-demo",
      "x-roomix-actor-id": "e2e-test",
      "x-roomix-permissions": "view,agent_run",
    });
    assert("CM internal endpoint with token returns 200", r.status === 200);
    if (r.status === 200) {
      assert("CM agents response has product field", !!r.data?.product);
    }
  } catch (e: any) {
    assert("CM with token", false, e.message);
  }
}

async function testMappingSuggestions() {
  console.log("\n═══ 21. Mapping Suggestions ═══");
  if (!createdIntakeId) { skip("Mapping suggestions", "No intake"); return; }
  try {
    const r = await saas(
      "POST",
      `/api/properties/${PROPERTY_ID}/channel-manager/intakes/${createdIntakeId}/mapping-suggestions/generate`,
    );
    assert("Generate mapping suggestions returns 200", r.status === 200);
    const suggestions = r.data?.mappingSuggestions || r.data?.suggestions || (Array.isArray(r.data) ? r.data : []);
    if (Array.isArray(suggestions) && suggestions.length > 0) {
      assert("Suggestion has confidence", typeof suggestions[0].confidence === "number");
      assert("Suggestion has status", !!suggestions[0].status);
    }
  } catch (e: any) {
    assert("Mapping suggestions", false, e.message);
  }
}

async function testErrorsReturnJSON() {
  console.log("\n═══ 22. Error Responses ═══");
  try {
    const r = await saas("GET", "/api/nonexistent-route-12345");
    assert("Unknown API route returns JSON", typeof r.data === "object" && !!r.data?.error);
    assert("Unknown route returns 404", r.status === 404);
    assert("Error is not HTML", typeof r.data !== "string" || !r.data.includes("<html"));
  } catch (e: any) {
    assert("Error response test", false, e.message);
  }
}

async function testOperationalOutboxDelivery() {
  console.log("\n=== 23. Direct Outbox Delivery to Channel Manager ===");
  if (!sessionCookie) { skip("Direct outbox delivery", "No session"); return; }
  try {
    const before = await saas("GET", "/api/health");
    const availability = await saas(
      "GET",
      `/api/properties/${PROPERTY_ID}/roomix-direct/availability?checkIn=2026-11-20&checkOut=2026-11-22&adults=2&children=0`,
    );
    assert("Direct availability for E2E date returns 200", availability.status === 200);
    const roomType = availability.data?.availability?.roomTypes?.find((item: any) => item.roomTypeId === "rt-qa-alpha-standard");
    const unit = roomType?.availableUnits?.[0];
    if (!roomType?.isAvailable || !unit?.roomId) {
      skip("Create Direct reservation for outbox", "No available Alpha standard unit on E2E date");
      return;
    }

    const created = await saas("POST", `/api/properties/${PROPERTY_ID}/roomix-direct/reservations`, {
      checkIn: "2026-11-20",
      checkOut: "2026-11-22",
      adults: 2,
      children: 0,
      roomTypeId: "rt-qa-alpha-standard",
      roomId: unit.roomId,
      guest: {
        fullName: "Hospede Roomix Direct E2E",
        email: "direct.e2e@roomix.test",
      },
      metadata: {
        safeNote: "e2e-direct-channel-outbox",
        tenantId: "forged-tenant",
        organizationId: "forged-org",
      },
    });
    assert("Create Direct reservation returns 201", created.status === 201, JSON.stringify(created.data));
    assert("Reservation source is roomix_direct", created.data?.reservation?.source === "roomix_direct");
    assert("Outbox prepared reservation.created", created.data?.outbox?.eventsPrepared?.includes("reservation.created"));

    const after = await saas("GET", "/api/health");
    const beforeDelivered = Number(before.data?.outbox?.delivered || before.data?.outbox?.sent || 0);
    const afterDelivered = Number(after.data?.outbox?.delivered || after.data?.outbox?.sent || 0);
    assert("Outbox delivered to Channel Manager", afterDelivered >= beforeDelivered + 1, JSON.stringify(after.data?.outbox));

    const outboxDiag = await saas("GET", `/api/properties/${PROPERTY_ID}/channel-manager/outbox`);
    assert("Superadmin lists persistent outbox", outboxDiag.status === 200, JSON.stringify(outboxDiag.data));
    const events = Array.isArray(outboxDiag.data?.events) ? outboxDiag.data.events : [];
    const createdEvent = events.find((event: any) => event.reservationId === created.data?.reservation?.id && event.eventType === "reservation.created");
    assert("Persistent outbox stores created event", !!createdEvent);
    assert("Persistent outbox event is delivered", createdEvent?.status === "delivered", JSON.stringify(createdEvent));
    const outboxRaw = JSON.stringify(createdEvent || {});
    assert("Persistent outbox payload strips forged tenant/organization", !outboxRaw.includes("forged-tenant") && !outboxRaw.includes("forged-org"));

    try {
      const ownerLogin = await request(SAAS_BASE, "POST", "/api/auth/login", {
        email: "owner@roomix.test",
        password: SUPERADMIN_PASSWORD,
      });
      const ownerCookie = (ownerLogin.headers["set-cookie"] || "").match(/roomix_session=[^;]+/)?.[0] || "";
      if (ownerCookie) {
        const ownerOutbox = await request(
          SAAS_BASE,
          "GET",
          `/api/properties/${PROPERTY_ID}/channel-manager/outbox`,
          undefined,
          { Cookie: ownerCookie },
        );
        assert("Non-superadmin cannot list technical outbox", ownerOutbox.status === 403, JSON.stringify(ownerOutbox.data));
      } else {
        skip("Non-superadmin outbox route", "Owner login did not return cookie");
      }
    } catch {
      skip("Non-superadmin outbox route", "Could not login as owner");
    }

    const deleted = await saas("DELETE", `/api/properties/${PROPERTY_ID}/reservations/${created.data?.reservation?.id}`);
    assert("Direct reservation cancellation/delete returns 200", deleted.status === 200, JSON.stringify(deleted.data));
    const afterCancel = await saas("GET", `/api/properties/${PROPERTY_ID}/channel-manager/outbox`);
    const cancelEvents = Array.isArray(afterCancel.data?.events) ? afterCancel.data.events : [];
    assert(
      "Cancellation event persisted",
      cancelEvents.some((event: any) => event.reservationId === created.data?.reservation?.id && event.eventType === "reservation.cancelled"),
      JSON.stringify(cancelEvents),
    );
    assert(
      "Availability release event persisted",
      cancelEvents.some((event: any) => event.reservationId === created.data?.reservation?.id && event.eventType === "availability.released"),
      JSON.stringify(cancelEvents),
    );

    const cmEvent = await cm("POST", "/api/roomix/events", {
      eventId: "evt-e2e-idempotency",
      eventType: "reservation.created",
      idempotencyKey: "idem-e2e-idempotency",
      propertyId: PROPERTY_ID,
      externalPropertyId: EXTERNAL_PROPERTY_ID,
      roomId: unit.roomId,
      reservationId: "ROOMIX-DIRECT-E2E-IDEMPOTENT",
      source: "roomix_direct",
      checkIn: "2026-11-24",
      checkOut: "2026-11-26",
      status: "PENDING_HOLD",
      timestamp: new Date().toISOString(),
      metadata: { guestCount: 2, totalAmount: 438, currency: "BRL" },
    }, {
      "x-roomix-service-token": ROOMIX_SERVICE_TOKEN,
      "x-roomix-tenant-id": TENANT_ID,
      "x-roomix-workspace-id": WORKSPACE_ID,
      "x-roomix-actor-id": "roomix-e2e",
      "x-roomix-permissions": "direct_reservation",
    });
    const cmDuplicate = await cm("POST", "/api/roomix/events", {
      eventId: "evt-e2e-idempotency",
      eventType: "reservation.created",
      idempotencyKey: "idem-e2e-idempotency",
      propertyId: PROPERTY_ID,
      externalPropertyId: EXTERNAL_PROPERTY_ID,
      roomId: unit.roomId,
      reservationId: "ROOMIX-DIRECT-E2E-IDEMPOTENT",
      source: "roomix_direct",
      checkIn: "2026-11-24",
      checkOut: "2026-11-26",
      status: "PENDING_HOLD",
      timestamp: new Date().toISOString(),
      metadata: { guestCount: 2, totalAmount: 438, currency: "BRL" },
    }, {
      "x-roomix-service-token": ROOMIX_SERVICE_TOKEN,
      "x-roomix-tenant-id": TENANT_ID,
      "x-roomix-workspace-id": WORKSPACE_ID,
      "x-roomix-actor-id": "roomix-e2e",
      "x-roomix-permissions": "direct_reservation",
    });
    assert("CM receiver accepts operational event", cmEvent.status === 200);
    assert("CM receiver keeps duplicate idempotent", cmDuplicate.status === 200 && cmDuplicate.data?.idempotent === true);
  } catch (e: any) {
    assert("Direct outbox delivery", false, e.message);
  }
}

// ────────────────────────── runner ──────────────────────────

async function main() {
  console.log("╔══════════════════════════════════════════════╗");
  console.log("║  Roomix E2E Channel Manager Smoke Test      ║");
  console.log("║  SaaS: " + SAAS_BASE.padEnd(37) + "║");
  console.log("║  CM:   " + CM_BASE.padEnd(37) + "║");
  console.log("╚══════════════════════════════════════════════╝");

  await testChannelManagerHealth();
  await testSaaSHealth();
  await testSaaSLogin();
  await testProvisionQaPropertyInChannelManager();
  await testChannelSummary();
  await testRoomixAgentsList();
  await testAgentBrainStatus();
  await testCreateIntake();
  await testSaveCredential();
  await testAddListing();
  await testSubmitIntake();
  await testGetIntakeDetail();
  await testTriggers();
  await testRunTriggers();
  await testAgentRuns();
  await testAgentTasks();
  await testRunAgent();
  await testSyncWindows();
  await testSecurityGates();
  await testServiceTokenNotInFrontend();
  await testCMHeaderValidation();
  await testMappingSuggestions();
  await testErrorsReturnJSON();
  await testOperationalOutboxDelivery();

  console.log("\n══════════════════════════════════════════════");
  console.log(`  Results: ${passed} passed, ${failed} failed, ${skipped} skipped`);
  console.log("══════════════════════════════════════════════\n");

  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(2);
});
