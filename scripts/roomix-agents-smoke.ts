import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";

type CapturedChannelManagerRequest = {
  method?: string;
  url?: string;
  headers: http.IncomingHttpHeaders;
  body: string;
};

type RoomixAgentFixture = {
  code: string;
  name: string;
  description: string;
  category: string;
  riskLevel: "LOW" | "MEDIUM" | "HIGH";
  enabled: boolean;
  visibility: "internal" | "plan_gated" | "draft" | "disabled";
  requiresHumanApproval: boolean;
  allowedActions: string[];
};

process.env.NODE_ENV = "test";
process.env.ROOMIX_DATABASE_PROVIDER = "sqlite";
process.env.ROOMIX_AUTH_SECRET = "roomix-agents-smoke-secret-with-adequate-length";
process.env.ROOMIX_LOGIN_RATE_LIMIT_MAX = "100";
process.env.ROOMIX_SENSITIVE_RATE_LIMIT_MAX = "1000";
process.env.ROOMIX_CHANNEL_MANAGER_CONFIGURED_PROPERTY_IDS = "prop-qa-alpha";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-agents-smoke-"));
const databasePath = path.join(tempDir, "roomix.sqlite");
const serviceToken = "roomix-agents-server-only-token";
const password = "roomix-agents-smoke-password";
const seedHashSalt = "roomix-agents-smoke-salt";

process.env.DATABASE_URL = `file:${databasePath}`;
process.env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH = `scrypt:${seedHashSalt}:${crypto
  .scryptSync(password, seedHashSalt, 64)
  .toString("hex")}`;

const internalAgentCodes = [
  "channel-intake",
  "channel-mapping",
  "preflight-readiness",
  "rates-availability",
  "holiday-events",
  "inventory-health",
  "reservation-map-monitor",
  "payment-status",
  "property-setup",
  "security-isolation",
];

const futureAgentCodes = [
  "pricing-assistant",
  "property-setup-assistant",
  "availability-assistant",
  "channel-assistant",
  "reservation-assistant",
];

const allowedReadOnlyActions = [
  "read",
  "analyze",
  "recommend",
  "create_task",
  "prepare_message",
  "run_diagnostic",
];

const destructiveActionPattern = /(delete|charge|cancel|modify_rates)/i;

const makeAgent = (
  code: string,
  overrides: Partial<RoomixAgentFixture> = {},
): RoomixAgentFixture => ({
  code,
  name: code
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" "),
  description: `Smoke fixture for ${code}.`,
  category: futureAgentCodes.includes(code) ? "customer-assistive" : "channel-manager",
  riskLevel: code === "security-isolation" || code === "reservation-assistant" ? "HIGH" : "LOW",
  enabled: !futureAgentCodes.includes(code),
  visibility: futureAgentCodes.includes(code) ? "plan_gated" : "internal",
  requiresHumanApproval: true,
  allowedActions: allowedReadOnlyActions,
  ...overrides,
});

const agentRegistry: RoomixAgentFixture[] = [
  ...internalAgentCodes.map((code) =>
    makeAgent(code, {
      category:
        code === "rates-availability" || code === "holiday-events"
          ? "rates-availability"
          : code === "inventory-health"
            ? "inventory"
            : code === "reservation-map-monitor"
              ? "reservations"
              : code === "security-isolation"
                ? "security"
                : code === "payment-status" || code === "property-setup" || code === "preflight-readiness"
                  ? "property-operations"
                  : "channel-manager",
    }),
  ),
  ...futureAgentCodes.map((code) => makeAgent(code)),
];

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const readRequestBody = (req: http.IncomingMessage) =>
  new Promise<string>((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });

const sendJson = (res: http.ServerResponse, status: number, payload: unknown) => {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(payload));
};

const assertNoSensitiveResponse = async (response: Response, label: string, bodyText?: string) => {
  const headerText = Array.from(response.headers)
    .map(([name, value]) => `${name}: ${value}`)
    .join("\n")
    .toLowerCase();
  assert(!headerText.includes("x-roomix-service-token"), `${label}: service-token header must not reach frontend`);
  assert(!headerText.includes(serviceToken.toLowerCase()), `${label}: raw service token must not reach frontend headers`);
  if (bodyText !== undefined) {
    const lowerBody = bodyText.toLowerCase();
    assert(!lowerBody.includes(serviceToken.toLowerCase()), `${label}: raw service token must not reach frontend body`);
    assert(!lowerBody.includes("x-roomix-service-token"), `${label}: service-token header name must not reach frontend body`);
    assert(!lowerBody.includes("<!doctype html"), `${label}: API response must not be SPA HTML`);
  }
};

const expectJson = async <T = any>(response: Response, expectedStatus: number, label: string): Promise<T> => {
  const text = await response.text();
  await assertNoSensitiveResponse(response, label, text);
  assert.equal(response.status, expectedStatus, `${label}: expected ${expectedStatus}, got ${response.status}. Body: ${text}`);
  assert(
    response.headers.get("content-type")?.includes("application/json"),
    `${label}: expected application/json, got ${response.headers.get("content-type") || "missing"}`,
  );
  return text ? JSON.parse(text) : ({} as T);
};

const getSetCookie = (headers: Headers) => {
  const withGetSetCookie = headers as Headers & { getSetCookie?: () => string[] };
  const cookies = typeof withGetSetCookie.getSetCookie === "function" ? withGetSetCookie.getSetCookie() : [];
  return cookies[0] || headers.get("set-cookie") || "";
};

const getFreePort = async () => {
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return address.port;
};

const collectFiles = (dir: string): string[] =>
  fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => {
      const fullPath = path.join(dir, entry.name);
      return entry.isDirectory() ? collectFiles(fullPath) : [fullPath];
    });

const getNested = (object: any, keyPath: string) => {
  let cursor = object;
  for (const key of keyPath.split(".")) cursor = cursor?.[key];
  if (typeof cursor === "string") return cursor;
  if (cursor && typeof cursor === "object" && typeof cursor.__self === "string") return cursor.__self;
  return undefined;
};

const extractObjectLiteral = (source: string, constName: string, endMarker?: RegExp) => {
  const start = source.indexOf(`const ${constName}`);
  assert(start >= 0, `${constName} must exist`);
  const objectStart = source.indexOf("{", start);
  assert(objectStart >= 0, `${constName} object start must exist`);
  if (endMarker) {
    const match = source.slice(objectStart).match(endMarker);
    assert(match?.index !== undefined, `${constName} end marker must exist`);
    const objectEnd = objectStart + match.index + match[0].indexOf("}");
    return Function(`return ${source.slice(objectStart, objectEnd + 2)}`)();
  }
  const objectEnd = source.indexOf("\n};", objectStart);
  assert(objectEnd >= 0, `${constName} object end must exist`);
  return Function(`return ${source.slice(objectStart, objectEnd + 2)}`)();
};

const verifyStaticFrontendAndI18n = () => {
  const roomixAgentsServiceSource = fs.readFileSync(path.join(root, "src", "services", "roomixAgentsService.ts"), "utf8");
  const appSource = fs.readFileSync(path.join(root, "src", "App.tsx"), "utf8");
  const channelManagerClientSource = fs.readFileSync(path.join(root, "server", "channelManagerClient.ts"), "utf8");
  const srcSource = collectFiles(path.join(root, "src"))
    .map((file) => fs.readFileSync(file, "utf8"))
    .join("\n");

  assert(!roomixAgentsServiceSource.includes(serviceToken), "roomixAgentsService must not contain the test service token");
  assert(!srcSource.includes("x-roomix-service-token"), "src/ must not contain x-roomix-service-token");
  assert(!srcSource.includes("CHANNEL_MANAGER_SERVICE_TOKEN"), "src/ must not contain CHANNEL_MANAGER_SERVICE_TOKEN");
  assert(!/CHANNEL_MANAGER_BASE_URL|api\/internal\/roomix|channelManagerClient/i.test(roomixAgentsServiceSource), "frontend must not call Channel Manager directly");
  assert(roomixAgentsServiceSource.includes('const BASE = "/api"'), "Roomix Agents frontend service must call the SaaS API base");
  assert(
    roomixAgentsServiceSource.includes("/properties/${propertyId}/roomix-agents"),
    "Roomix Agents frontend service must call /api/properties/:propertyId/roomix-agents",
  );
  assert(
    appSource.includes('customerSafeViews = propertyViews.filter((view) => view !== "roomix-agents")'),
    "Common customer views must filter out roomix-agents",
  );

  assert(channelManagerClientSource.includes("CHANNEL_MANAGER_SERVICE_TOKEN"), "server Channel Manager client must read the service token");
  assert(channelManagerClientSource.includes('"x-roomix-service-token"'), "server Channel Manager client must add x-roomix-service-token");
  assert(!channelManagerClientSource.includes("Authorization"), "server Channel Manager client must not use Authorization bearer auth");
  assert(!channelManagerClientSource.includes("Bearer"), "server Channel Manager client must not use Bearer auth");

  const translations = extractObjectLiteral(
    appSource,
    "TRANSLATIONS",
    /\r?\n};\r?\n\r?\nconst getNestedTranslation/,
  );
  const requiredTranslationKeys = [
    "sidebar.roomixAgents",
    "roomixAgents.title",
    "roomixAgents.subtitle",
    "roomixAgents.tabAgents",
    "roomixAgents.tabRuns",
    "roomixAgents.tabTasks",
    "roomixAgents.tabIntakes",
    "roomixAgents.runDiagnostic",
    "roomixAgents.agentDetails",
    "roomixAgents.requiresHumanApproval",
    "roomixAgents.allowedActions",
    "roomixAgents.forbiddenActions",
    "roomixAgents.agentRunSuccess",
    "roomixAgents.agentRunError",
    "roomixAgents.loadError",
    "roomixAgents.triggers",
    "roomixAgents.runTriggers",
    "roomixAgents.runJob",
    "roomixAgents.retryJob",
    "roomixAgents.connectedViaBackend",
    "roomixAgents.readRecommendOnly",
    "roomixAgents.noSecrets",
    "roomixAgents.visibilityInternal",
    "roomixAgents.visibilityPlanGated",
    ...[...internalAgentCodes, ...futureAgentCodes].flatMap((code) => [
      `roomixAgents.agentNames.${code}`,
      `roomixAgents.agentDescriptions.${code}`,
    ]),
  ];

  for (const language of ["pt-BR", "en", "es"]) {
    for (const key of requiredTranslationKeys) {
      assert(getNested(translations[language], key), `${language} must define ${key}`);
    }
  }

  const frontendVisibility = extractObjectLiteral(appSource, "ROOMIX_AGENT_VISIBILITY");
  for (const code of internalAgentCodes) {
    assert.equal(frontendVisibility[code], "internal", `${code} must be internal in frontend registry`);
  }
  for (const code of futureAgentCodes) {
    assert.equal(frontendVisibility[code], "planGated", `${code} must be plan-gated in frontend registry`);
  }
};

const verifyAgentRegistry = (agents: RoomixAgentFixture[]) => {
  const byCode = new Map(agents.map((agent) => [agent.code, agent]));
  for (const code of internalAgentCodes) {
    const agent = byCode.get(code);
    assert(agent, `Expected internal agent ${code}`);
    assert.equal(agent.visibility, "internal", `${code} must be internal`);
    assert.equal(agent.enabled, true, `${code} must be enabled`);
  }
  for (const code of futureAgentCodes) {
    const agent = byCode.get(code);
    assert(agent, `Expected future assistant ${code}`);
    assert(["plan_gated", "draft", "disabled"].includes(agent.visibility), `${code} must be future/plan-gated`);
    assert.equal(agent.enabled, false, `${code} must not be enabled for clients yet`);
  }
  for (const agent of agents) {
    if (agent.riskLevel === "HIGH" || agent.riskLevel === "MEDIUM") {
      assert.equal(agent.requiresHumanApproval, true, `${agent.code} must require human approval`);
    }
    assert(Array.isArray(agent.allowedActions), `${agent.code} must expose allowedActions`);
    assert(
      agent.allowedActions.every((action) => !destructiveActionPattern.test(action)),
      `${agent.code} must not allow destructive actions without approval`,
    );
  }
};

const createChannelManagerServer = () => {
  const seenRequests: CapturedChannelManagerRequest[] = [];
  const server = http.createServer(async (req, res) => {
    try {
      const body = await readRequestBody(req);
      seenRequests.push({ method: req.method, url: req.url, headers: req.headers, body });

      assert.equal(req.headers["x-roomix-service-token"], serviceToken);
      assert.equal(req.headers["x-roomix-tenant-id"], "tenant-roomix-qa");
      assert.equal(req.headers["x-roomix-workspace-id"], "ws-tenant-roomix-qa");
      assert.equal(req.headers["x-roomix-actor-id"], "roomix-saas");
      assert(String(req.headers["x-roomix-permissions"] || "").includes("preflight"));
      assert(!req.headers.authorization, "Channel Manager requests must not use Authorization");

      const requestUrl = new URL(req.url || "/", "http://127.0.0.1");
      const pathname = requestUrl.pathname;

      if (req.method === "GET" && pathname === "/api/internal/roomix/agents") {
        sendJson(res, 200, { product: "Roomix Channel Manager", source: "channel-manager", agents: agentRegistry });
        return;
      }

      if (
        req.method === "POST" &&
        pathname === "/api/internal/roomix/properties/ROOMIX-PROP-QA-ALPHA/agents/preflight-readiness/run"
      ) {
        const payload = JSON.parse(body || "{}");
        assert(!("tenantId" in payload), "tenantId from frontend payload must not be forwarded");
        assert(!("organizationId" in payload), "organizationId from frontend payload must not be forwarded");
        assert(!("workspaceId" in payload), "workspaceId from frontend payload must not be forwarded");
        assert(!("propertyId" in payload), "propertyId from frontend payload must not be forwarded");
        sendJson(res, 200, {
          agentRunId: "run-preflight-1",
          agentCode: "preflight-readiness",
          status: "completed",
          summary: "Preflight diagnostic completed.",
          score: 96,
          riskLevel: "LOW",
          blockers: [],
          warnings: [],
          recommendations: [],
          tasksCreated: [],
          actionsAwaitingApproval: [],
          nextBestAction: "Review results",
        });
        return;
      }

      if (req.method === "GET" && pathname === "/api/internal/roomix/properties/ROOMIX-PROP-QA-ALPHA/agents/runs") {
        sendJson(res, 200, [
          {
            agentRunId: "run-preflight-1",
            agentCode: "preflight-readiness",
            status: "completed",
            score: 96,
          },
        ]);
        return;
      }

      if (req.method === "GET" && pathname === "/api/internal/roomix/agents/runs/run-preflight-1") {
        sendJson(res, 200, {
          agentRunId: "run-preflight-1",
          agentCode: "preflight-readiness",
          status: "completed",
          summary: "Run detail",
          score: 96,
        });
        return;
      }

      if (req.method === "GET" && pathname === "/api/internal/roomix/properties/ROOMIX-PROP-QA-ALPHA/agents/tasks") {
        sendJson(res, 200, [
          {
            id: "task-1",
            title: "Review mapping confidence",
            status: "OPEN",
            priority: "medium",
            agentCode: "channel-mapping",
          },
        ]);
        return;
      }

      if (pathname === "/api/internal/roomix/properties/ROOMIX-PROP-QA-ALPHA/connection-intakes") {
        if (req.method === "GET") {
          sendJson(res, 200, [
            {
              id: "intake-1",
              status: "ANALYSIS_IN_PROGRESS",
              requesterName: "QA Client",
              desiredChannels: ["BOOKING"],
            },
          ]);
          return;
        }
        if (req.method === "POST") {
          const payload = JSON.parse(body || "{}");
          assert(!("tenantId" in payload), "tenantId from intake payload must not be forwarded");
          assert(!("organizationId" in payload), "organizationId from intake payload must not be forwarded");
          sendJson(res, 200, {
            id: "intake-created",
            status: "DRAFT",
            requesterName: payload.requesterName || "QA Client",
            desiredChannels: payload.desiredChannels || [],
          });
          return;
        }
      }

      if (
        req.method === "GET" &&
        (pathname === "/api/internal/roomix/connection-intakes/intake-1" ||
          pathname === "/api/connection-intakes/intake-1")
      ) {
        sendJson(res, 200, {
          id: "intake-1",
          status: "ANALYSIS_IN_PROGRESS",
          credentialMetadata: [],
          messages: [],
          challenges: [],
        });
        return;
      }

      if (req.method === "GET" && pathname === "/api/internal/roomix/connection-intakes/intake-1/triggers") {
        sendJson(res, 200, [
          {
            id: "trigger-1",
            agentCode: "channel-intake",
            status: "pending",
            result: null,
            createdAt: new Date().toISOString(),
          },
        ]);
        return;
      }

      if (req.method === "POST" && pathname === "/api/internal/roomix/connection-intakes/intake-1/run-triggers") {
        sendJson(res, 200, { triggered: 1, message: "Triggers dispatched" });
        return;
      }

      if (req.method === "POST" && pathname === "/api/internal/roomix/agent-triggers/jobs/job-1/run") {
        sendJson(res, 200, { jobId: "job-1", status: "running" });
        return;
      }

      if (req.method === "POST" && pathname === "/api/internal/roomix/agent-triggers/jobs/job-1/retry") {
        sendJson(res, 200, { jobId: "job-1", status: "retrying" });
        return;
      }

      sendJson(res, 404, { error: "CM_ROUTE_NOT_FOUND", path: pathname });
    } catch (error) {
      sendJson(res, 500, {
        error: "CM_TEST_ASSERTION",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });

  return { server, seenRequests };
};

const waitForApp = async (baseUrl: string, child: ChildProcessWithoutNullStreams, output: string[]) => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode !== null) {
      throw new Error(`Roomix server exited early with ${child.exitCode}:\n${output.join("")}`);
    }
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return;
    } catch {
      // Keep polling until the server binds.
    }
    await delay(250);
  }
  throw new Error(`Timed out waiting for Roomix server:\n${output.join("")}`);
};

const stopChild = async (child: ChildProcessWithoutNullStreams | null) => {
  if (!child || child.exitCode !== null) return;
  child.kill();
  await Promise.race([
    new Promise<void>((resolve) => child.once("exit", () => resolve())),
    delay(5_000).then(() => {
      if (child.exitCode === null) child.kill("SIGKILL");
    }),
  ]);
};

const removeTempDir = async (dir: string) => {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      return;
    } catch (error) {
      if (attempt === 4) throw error;
      await delay(250 * (attempt + 1));
    }
  }
};

let appProcess: ChildProcessWithoutNullStreams | null = null;
let channelManagerServer: http.Server | null = null;

try {
  verifyStaticFrontendAndI18n();

  const { openRoomixDatabase } = await import("../server/db/database.ts");
  const { runMigrations } = await import("../server/db/migrate.ts");
  const { seedQaFoundation } = await import("./db-seed.ts");
  const db = openRoomixDatabase();
  try {
    runMigrations(db);
    seedQaFoundation(db);
  } finally {
    db.close();
  }

  const channelManager = createChannelManagerServer();
  channelManagerServer = channelManager.server;
  await new Promise<void>((resolve) => channelManagerServer!.listen(0, "127.0.0.1", () => resolve()));
  const channelManagerAddress = channelManagerServer.address() as AddressInfo;
  const channelManagerBaseUrl = `http://127.0.0.1:${channelManagerAddress.port}`;

  const appPort = await getFreePort();
  const appBaseUrl = `http://127.0.0.1:${appPort}`;
  const tsxCli = path.join(root, "node_modules", "tsx", "dist", "cli.mjs");
  const output: string[] = [];
  appProcess = spawn(process.execPath, [tsxCli, "server.ts"], {
    cwd: root,
    env: {
      ...process.env,
      NODE_ENV: "test",
      ROOMIX_DATABASE_PROVIDER: "sqlite",
      DATABASE_URL: `file:${databasePath}`,
      PORT: String(appPort),
      API_PORT: String(appPort),
      CHANNEL_MANAGER_MODE: "api",
      CHANNEL_MANAGER_BASE_URL: channelManagerBaseUrl,
      CHANNEL_MANAGER_SERVICE_TOKEN: serviceToken,
      CHANNEL_MANAGER_TIMEOUT_MS: "5000",
      ROOMIX_AUTH_SECRET: process.env.ROOMIX_AUTH_SECRET || "",
      ROOMIX_AUTH_DEFAULT_PASSWORD_HASH: process.env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH || "",
      ROOMIX_CHANNEL_MANAGER_CONFIGURED_PROPERTY_IDS: "prop-qa-alpha",
      ROOMIX_LOGIN_RATE_LIMIT_MAX: "100",
      ROOMIX_SENSITIVE_RATE_LIMIT_MAX: "1000",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  appProcess.stdout.on("data", (chunk) => output.push(String(chunk)));
  appProcess.stderr.on("data", (chunk) => output.push(String(chunk)));

  await waitForApp(appBaseUrl, appProcess, output);

  const api = (pathName: string, init: RequestInit = {}) =>
    fetch(`${appBaseUrl}${pathName}`, {
      ...init,
      headers: {
        ...(init.headers || {}),
      },
    });

  const login = async (email: string) => {
    const response = await api("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const setCookie = getSetCookie(response.headers);
    const data = await expectJson<{ user: { securityRole: string } }>(response, 200, `login ${email}`);
    assert(setCookie, `login ${email} must set a session cookie`);
    return { cookie: setCookie.split(";")[0], user: data.user };
  };

  const owner = await login("owner@roomix.test");
  assert.equal(owner.user.securityRole, "TENANT_OWNER");

  const blockedOwnerEndpoints = [
    { method: "GET", path: "/api/properties/prop-qa-alpha/roomix-agents" },
    { method: "POST", path: "/api/properties/prop-qa-alpha/roomix-agents/preflight-readiness/run" },
    { method: "GET", path: "/api/properties/prop-qa-alpha/roomix-agents/runs" },
    { method: "GET", path: "/api/properties/prop-qa-alpha/roomix-agents/runs/run-preflight-1" },
    { method: "GET", path: "/api/properties/prop-qa-alpha/roomix-agents/tasks" },
    { method: "GET", path: "/api/properties/prop-qa-alpha/roomix-agents/connection-intakes" },
    { method: "GET", path: "/api/properties/prop-qa-alpha/roomix-agents/connection-intakes/intake-1/triggers" },
    { method: "POST", path: "/api/properties/prop-qa-alpha/roomix-agents/connection-intakes/intake-1/run-triggers" },
    { method: "POST", path: "/api/properties/prop-qa-alpha/roomix-agents/trigger-jobs/job-1/run" },
    { method: "POST", path: "/api/properties/prop-qa-alpha/roomix-agents/trigger-jobs/job-1/retry" },
  ];

  const channelManagerRequestsBeforeOwner = channelManager.seenRequests.length;
  for (const endpoint of blockedOwnerEndpoints) {
    const response = await api(endpoint.path, {
      method: endpoint.method,
      headers: {
        cookie: owner.cookie,
        ...(endpoint.method === "POST" ? { "content-type": "application/json" } : {}),
      },
      body: endpoint.method === "POST" ? JSON.stringify({ tenantId: "evil", organizationId: "evil" }) : undefined,
    });
    const data = await expectJson<{ error: string }>(
      response,
      403,
      `common customer blocked ${endpoint.method} ${endpoint.path}`,
    );
    assert.equal(data.error, "SUPERADMIN_REQUIRED", `${endpoint.path} must require superadmin`);
  }
  assert.equal(
    channelManager.seenRequests.length,
    channelManagerRequestsBeforeOwner,
    "Common customer Roomix Agents calls must not reach Channel Manager",
  );

  const outOfScope = await api("/api/properties/prop-qa-beta/roomix-agents", {
    headers: { cookie: owner.cookie },
  });
  const outOfScopeBody = await expectJson<{ error: string }>(outOfScope, 403, "owner out-of-scope property");
  assert(["PROPERTY_FORBIDDEN", "PROPERTY_NOT_FOUND"].includes(outOfScopeBody.error), "out-of-scope errors must be safe");

  const superadmin = await login("superadmin@roomix.test");
  assert.equal(superadmin.user.securityRole, "SUPER_ADMIN_ROOMIX");

  const agentsResponse = await api("/api/properties/prop-qa-alpha/roomix-agents", {
    headers: { cookie: superadmin.cookie },
  });
  const agentsBody = await expectJson<{ agents: RoomixAgentFixture[] }>(agentsResponse, 200, "superadmin list agents");
  assert(Array.isArray(agentsBody.agents), "superadmin list agents must return agents");
  verifyAgentRegistry(agentsBody.agents);

  const runResponse = await api("/api/properties/prop-qa-alpha/roomix-agents/preflight-readiness/run", {
    method: "POST",
    headers: { cookie: superadmin.cookie, "content-type": "application/json" },
    body: JSON.stringify({
      tenantId: "evil-tenant",
      organizationId: "evil-org",
      workspaceId: "evil-workspace",
      propertyId: "prop-qa-beta",
      dryRun: false,
      metadata: { requestedFrom: "roomix-agents-smoke" },
    }),
  });
  const runBody = await expectJson<{ agentRunId: string; status: string }>(runResponse, 200, "superadmin run diagnostic");
  assert.equal(runBody.agentRunId, "run-preflight-1");

  const successfulSuperadminEndpoints = [
    { label: "list runs", method: "GET", path: "/api/properties/prop-qa-alpha/roomix-agents/runs" },
    { label: "run detail", method: "GET", path: "/api/properties/prop-qa-alpha/roomix-agents/runs/run-preflight-1" },
    { label: "list tasks", method: "GET", path: "/api/properties/prop-qa-alpha/roomix-agents/tasks" },
    { label: "list intakes", method: "GET", path: "/api/properties/prop-qa-alpha/roomix-agents/connection-intakes" },
    { label: "intake detail", method: "GET", path: "/api/properties/prop-qa-alpha/roomix-agents/connection-intakes/intake-1" },
    { label: "list triggers", method: "GET", path: "/api/properties/prop-qa-alpha/roomix-agents/connection-intakes/intake-1/triggers" },
    { label: "run triggers", method: "POST", path: "/api/properties/prop-qa-alpha/roomix-agents/connection-intakes/intake-1/run-triggers" },
    { label: "run trigger job", method: "POST", path: "/api/properties/prop-qa-alpha/roomix-agents/trigger-jobs/job-1/run" },
    { label: "retry trigger job", method: "POST", path: "/api/properties/prop-qa-alpha/roomix-agents/trigger-jobs/job-1/retry" },
  ];

  for (const endpoint of successfulSuperadminEndpoints) {
    await expectJson(
      await api(endpoint.path, {
        method: endpoint.method,
        headers: {
          cookie: superadmin.cookie,
          ...(endpoint.method === "POST" ? { "content-type": "application/json" } : {}),
        },
        body: endpoint.method === "POST" ? JSON.stringify({}) : undefined,
      }),
      200,
      `superadmin ${endpoint.label}`,
    );
  }

  const intakeCreate = await api("/api/properties/prop-qa-alpha/roomix-agents/connection-intakes", {
    method: "POST",
    headers: { cookie: superadmin.cookie, "content-type": "application/json" },
    body: JSON.stringify({
      tenantId: "evil-tenant",
      organizationId: "evil-org",
      requesterName: "QA Client",
      requesterEmail: "qa@example.test",
      requesterWhatsapp: "+5511999999999",
      desiredChannels: ["BOOKING"],
    }),
  });
  await expectJson(intakeCreate, 200, "superadmin create intake with ignored scoped payload");

  const missingApi = await api("/api/properties/prop-qa-alpha/roomix-agents/not-a-real-endpoint", {
    headers: { cookie: superadmin.cookie },
  });
  const missingBody = await expectJson<{ error: string }>(missingApi, 404, "missing /api endpoint");
  assert.equal(missingBody.error, "API_ROUTE_NOT_FOUND");

  const auditResponse = await api("/api/security/audit", {
    headers: { cookie: superadmin.cookie },
  });
  const auditBody = await expectJson<{ events: Array<{ action: string; propertyId?: string; entityId?: string }> }>(
    auditResponse,
    200,
    "superadmin audit log",
  );
  assert(
    auditBody.events.some((event) => event.action === "roomix_agents_list" && event.propertyId === "prop-qa-alpha"),
    "superadmin list access must be audited",
  );
  assert(
    auditBody.events.some((event) => event.action === "roomix_agent_run_requested" && event.entityId === "preflight-readiness"),
    "superadmin agent run must be audited",
  );

  assert(channelManager.seenRequests.length > 0, "Superadmin endpoints must call Channel Manager");
  for (const request of channelManager.seenRequests) {
    assert.equal(request.headers["x-roomix-service-token"], serviceToken, "Channel Manager service token must be server-side");
    assert(!request.headers.authorization, "Channel Manager calls must never send Authorization bearer auth");
  }
  assert(
    channelManager.seenRequests.some((request) => request.url === "/api/internal/roomix/agents"),
    "SaaS backend must call Channel Manager agent registry",
  );
  assert(
    channelManager.seenRequests.some((request) =>
      request.url?.includes("/api/internal/roomix/properties/ROOMIX-PROP-QA-ALPHA/agents/preflight-readiness/run"),
    ),
    "SaaS backend must map property id before running the agent",
  );

  console.log("[agents:test] All Roomix Agents smoke checks passed.");
} finally {
  await stopChild(appProcess);
  if (channelManagerServer) {
    await new Promise<void>((resolve) => channelManagerServer!.close(() => resolve()));
  }
  await removeTempDir(tempDir);
}
