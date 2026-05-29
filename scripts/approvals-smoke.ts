// Smoke test for the Jarvis approval-gate machine (Phase 1).
//
// Proves the SPEC §7 must-have security property end to end:
//   "a gated action NEVER mutates the backend without an approved
//    approval_request."
//
// The only wired gated action in Phase 1 is `insight.publish`, which is
// deliberately inert: its sole observable effect is an agent-attributed audit
// entry (action = "agent.insight.published"). So "did the backend mutate?" is
// answered by counting that audit event — it must be 0 until a superadmin
// approves, and exactly 1 afterwards.
//
// Coverage:
//   1.  Action catalog readable with the agent service token; never leaks the
//       executor function.
//   2.  Invalid service token → 401 AGENT_TOKEN_INVALID.
//   3.  Anonymous (no token / no cookie) → 401 UNAUTHENTICATED.
//   4.  Human non-superadmin (owner) cannot propose → 403 APPROVAL_PROPOSE_FORBIDDEN.
//   5.  Human non-superadmin (owner) cannot read the queue → 403 SUPERADMIN_REQUIRED.
//   6.  Baseline: no execution audit before any approval.
//   7.  Agent proposes insight.publish → 201 pending, no domain mutation yet.
//   8.  Idempotent dedup: an identical pending proposal returns the same id.
//   9.  Proposal alone does NOT execute (still 0 execution audits).
//   10. Agent cannot approve its own proposal → 403 SUPERADMIN_REQUIRED
//       (the VIEWER agent context is rejected by requirePlatformSuperadmin).
//   11. Superadmin approves → execution_status = executed, inert insight result.
//   12. THE PROPERTY: exactly one agent-attributed execution audit now exists.
//   13. Re-approving a decided proposal → 409 APPROVAL_NOT_PENDING.
//   14. Reject path: a second proposal rejected → no new execution audit.
//   15. Server-side guard: the agent token grants ZERO access to a sensitive
//       mutation endpoint outside the approvals routes → 401.
//   16. Tenant/property isolation: proposing against an unknown property → 404.
//   17. The raw service token never appears in any response body.
//
// Uses the same QA seed as the platform-console smoke (superadmin@roomix.test /
// owner@roomix.test, tenant-roomix-qa / org-roomix-qa).

import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";

// A ≥16-char service token (the loader rejects anything shorter). Kept entirely
// local to this process; it must never surface in a response body.
const AGENT_SERVICE_TOKEN = "roomix-jarvis-smoke-service-token-0123456789";
const AGENT_TENANT_ID = "tenant-roomix-qa";
const AGENT_ORGANIZATION_ID = "org-roomix-qa";
const AGENT_ID = "jarvis";
const AGENT_ACTOR = `agent:${AGENT_ID}`;

process.env.NODE_ENV = "test";
process.env.ROOMIX_DATABASE_PROVIDER = "sqlite";
process.env.ROOMIX_AUTH_SECRET = "roomix-approvals-smoke-secret";
process.env.ROOMIX_LOGIN_RATE_LIMIT_MAX = "100";
process.env.ROOMIX_SENSITIVE_RATE_LIMIT_MAX = "1000";
process.env.ROOMIX_AGENT_SERVICE_TOKEN = AGENT_SERVICE_TOKEN;
process.env.ROOMIX_AGENT_TENANT_ID = AGENT_TENANT_ID;
process.env.ROOMIX_AGENT_ORGANIZATION_ID = AGENT_ORGANIZATION_ID;
process.env.ROOMIX_AGENT_ID = AGENT_ID;
delete process.env.OPENAI_API_KEY;
delete process.env.ROOMIX_OPENAI_API_KEY;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-approvals-"));
const databasePath = path.join(tempDir, "roomix.sqlite");
const password = "roomix-approvals-smoke-password";
const seedHashSalt = "roomix-approvals-smoke-salt";

process.env.DATABASE_URL = `file:${databasePath}`;
process.env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH = `scrypt:${seedHashSalt}:${crypto
  .scryptSync(password, seedHashSalt, 64)
  .toString("hex")}`;

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const getFreePort = async () => {
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return address.port;
};

const getSetCookie = (headers: Headers) => {
  const withGetSetCookie = headers as Headers & { getSetCookie?: () => string[] };
  const cookies = typeof withGetSetCookie.getSetCookie === "function" ? withGetSetCookie.getSetCookie() : [];
  return cookies[0] || headers.get("set-cookie") || "";
};

const assertNoSensitiveLeak = (text: string, label: string) => {
  assert(!/<!doctype html|<html[\s>]/i.test(text), `${label}: API response must not be HTML`);
  assert(!/\bat\s+.+:\d+:\d+/.test(text), `${label}: response leaked stack trace`);
  assert(
    !/sk-[A-Za-z0-9._-]{10,}|Bearer\s+[A-Za-z0-9._-]+|roomix_session=[A-Za-z0-9._-]+|set-cookie:\s*[^;]+|passwordHash|accessTokenEncrypted|refreshTokenEncrypted|apiKeyEncrypted|roomix-approvals-smoke-password/i.test(text),
    `${label}: response leaked sensitive markers`,
  );
  // The agent service token must never round-trip back to a caller.
  assert(!text.includes(AGENT_SERVICE_TOKEN), `${label}: response leaked the agent service token`);
};

const expectJson = async <T = unknown>(response: Response, expectedStatus: number, label: string): Promise<T> => {
  const text = await response.text();
  assert.equal(response.status, expectedStatus, `${label}: expected ${expectedStatus}, got ${response.status}. Body: ${text}`);
  assert(response.headers.get("content-type")?.includes("application/json"), `${label}: expected JSON response`);
  assertNoSensitiveLeak(text, label);
  return text ? (JSON.parse(text) as T) : ({} as T);
};

const waitForApp = async (baseUrl: string, child: ChildProcessWithoutNullStreams, output: string[]) => {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`App exited early (${child.exitCode}): ${output.join("\n")}`);
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return;
    } catch {
      // keep waiting
    }
    await delay(250);
  }
  throw new Error(`App did not become healthy: ${output.join("\n")}`);
};

const stopChild = async (child: ChildProcessWithoutNullStreams | null) => {
  if (!child || child.exitCode !== null) return;
  const waitForExit = () => new Promise<void>((resolve) => child.once("exit", () => resolve()));
  child.kill("SIGTERM");
  const exited = await Promise.race([waitForExit().then(() => true), delay(5_000).then(() => false)]);
  if (!exited && child.exitCode === null) {
    child.kill("SIGKILL");
    await Promise.race([waitForExit(), delay(2_000)]);
  }
  await delay(250);
};

const removeTempDir = async (dir: string) => {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      return;
    } catch (error) {
      if (attempt === 5) {
        console.warn(`[platform:approvals:test] Could not remove temp dir ${dir}: ${error instanceof Error ? error.message : "unknown"}`);
        return;
      }
      await delay(250 * (attempt + 1));
    }
  }
};

type ApprovalRecord = {
  id: string;
  status: string;
  executionStatus: string;
  agentId: string;
  proposedByActor: string;
  propertyId: string | null;
  actionType: string;
  riskLevel: string;
};

type AuditEvent = {
  id: string;
  action: string;
  eventType: string;
  actorUserId?: string;
  actorRole?: string;
  metadata?: Record<string, unknown>;
};

let appProcess: ChildProcessWithoutNullStreams | null = null;

try {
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

  const appPort = await getFreePort();
  const appBaseUrl = `http://127.0.0.1:${appPort}`;
  const tsxCli = path.join(root, "node_modules", "tsx", "dist", "cli.mjs");
  const output: string[] = [];
  appProcess = spawn(process.execPath, [tsxCli, "server.ts"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(appPort),
      APP_PORT: String(appPort),
      DATABASE_URL: `file:${databasePath}`,
      ROOMIX_DATABASE_PROVIDER: "sqlite",
      NODE_ENV: "test",
      ROOMIX_AGENT_SERVICE_TOKEN: AGENT_SERVICE_TOKEN,
      ROOMIX_AGENT_TENANT_ID: AGENT_TENANT_ID,
      ROOMIX_AGENT_ORGANIZATION_ID: AGENT_ORGANIZATION_ID,
      ROOMIX_AGENT_ID: AGENT_ID,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  appProcess.stdout.on("data", (chunk) => output.push(String(chunk)));
  appProcess.stderr.on("data", (chunk) => output.push(String(chunk)));
  await waitForApp(appBaseUrl, appProcess, output);

  const api = (pathName: string, init: RequestInit = {}) => fetch(`${appBaseUrl}${pathName}`, init);

  const agentHeaders = (extra: Record<string, string> = {}) => ({
    "x-roomix-service-token": AGENT_SERVICE_TOKEN,
    ...extra,
  });

  const login = async (email: string) => {
    const response = await api("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const data = await expectJson<{ user: { id: string; role: string } }>(response, 200, `login ${email}`);
    const setCookie = getSetCookie(response.headers);
    assert(setCookie, `login ${email} must set cookie`);
    return { cookie: setCookie.split(";")[0], user: data.user };
  };

  // Counts agent-attributed insight-publish executions in the audit trail.
  // This is the single observable "did the backend mutate?" signal in Phase 1.
  // The agent is not a `users` row, so the execution audit carries
  // actor_user_id = NULL and is attributed via actor_role = 'AGENT' +
  // metadata.agentActor; we assert that attribution on every matching row.
  const countInsightExecutions = async (cookie: string): Promise<number> => {
    const body = await expectJson<{ events: AuditEvent[] }>(
      await api(`/api/platform/audit-logs?eventType=${encodeURIComponent("agent.insight.published")}&limit=200`, {
        headers: { cookie },
      }),
      200,
      "audit-logs insight executions",
    );
    const events = body.events.filter((e) => e.action === "agent.insight.published");
    for (const e of events) {
      assert.equal(e.actorRole, "AGENT", "insight execution audit must carry actor_role AGENT");
      assert.equal(e.actorUserId ?? null, null, "agent execution audit must NOT claim a human actor_user_id");
      assert.equal(
        (e.metadata as { agentActor?: string } | undefined)?.agentActor,
        AGENT_ACTOR,
        "insight execution audit metadata must name the proposing agent",
      );
    }
    return events.length;
  };

  // -----------------------------------------------------------------
  // 1. Action catalog readable with the service token; no executor leak.
  // -----------------------------------------------------------------
  const catalog = await expectJson<{
    actions: Array<{ actionType: string; wired: boolean; riskLevel: string; description: string; execute?: unknown }>;
  }>(
    await api("/api/platform/approvals/actions", { headers: agentHeaders() }),
    200,
    "agent action catalog",
  );
  assert(Array.isArray(catalog.actions), "catalog.actions must be an array");
  const insightDef = catalog.actions.find((a) => a.actionType === "insight.publish");
  assert(insightDef, "catalog must include insight.publish");
  assert.equal(insightDef!.wired, true, "insight.publish must be wired in Phase 1");
  assert.equal(insightDef!.riskLevel, "low", "insight.publish must be low risk");
  const overbookingDef = catalog.actions.find((a) => a.actionType === "overbooking.resolve");
  assert(overbookingDef, "catalog must catalogue overbooking.resolve");
  assert.equal(overbookingDef!.wired, false, "overbooking.resolve must NOT be wired in Phase 1");
  for (const action of catalog.actions) {
    assert(!("execute" in action), `catalog must never expose the executor fn (${action.actionType})`);
  }

  // -----------------------------------------------------------------
  // 2. Invalid service token → 401 AGENT_TOKEN_INVALID.
  // -----------------------------------------------------------------
  const badToken = await expectJson<{ error: string }>(
    await api("/api/platform/approvals/actions", {
      headers: { "x-roomix-service-token": "wrong-token-but-long-enough-xxxxxxxx" },
    }),
    401,
    "invalid agent token",
  );
  assert.equal(badToken.error, "AGENT_TOKEN_INVALID", "invalid token must report AGENT_TOKEN_INVALID");

  // -----------------------------------------------------------------
  // 3. Anonymous (no token / no cookie) → 401 UNAUTHENTICATED.
  // -----------------------------------------------------------------
  const anon = await expectJson<{ error: string }>(
    await api("/api/platform/approvals"),
    401,
    "anonymous approvals list",
  );
  assert.equal(anon.error, "UNAUTHENTICATED", "anon must be UNAUTHENTICATED");

  // -----------------------------------------------------------------
  // 4 & 5. Human non-superadmin (owner) can neither propose nor read.
  // -----------------------------------------------------------------
  const owner = await login("owner@roomix.test");
  const ownerPropose = await expectJson<{ error: string }>(
    await api("/api/platform/approvals", {
      method: "POST",
      headers: { cookie: owner.cookie, "content-type": "application/json" },
      body: JSON.stringify({ actionType: "insight.publish", payload: { title: "nope" } }),
    }),
    403,
    "owner cannot propose",
  );
  assert.equal(ownerPropose.error, "APPROVAL_PROPOSE_FORBIDDEN", "owner propose must be APPROVAL_PROPOSE_FORBIDDEN");

  const ownerRead = await expectJson<{ error: string }>(
    await api("/api/platform/approvals", { headers: { cookie: owner.cookie } }),
    403,
    "owner cannot read queue",
  );
  assert.equal(ownerRead.error, "SUPERADMIN_REQUIRED", "owner read must be SUPERADMIN_REQUIRED");

  // -----------------------------------------------------------------
  // 6. Baseline: zero agent-attributed executions before any approval.
  // -----------------------------------------------------------------
  const superadmin = await login("superadmin@roomix.test");
  assert.equal(await countInsightExecutions(superadmin.cookie), 0, "no executions must exist at baseline");

  // -----------------------------------------------------------------
  // 7. Agent proposes insight.publish → 201 pending, nothing executed.
  // -----------------------------------------------------------------
  const proposalBody = {
    actionType: "insight.publish",
    riskLevel: "low",
    reason: "Occupancy trending up 12% week-over-week across QA properties.",
    payload: { title: "Weekly occupancy insight", body: "Occupancy up 12% WoW.", severity: "info" },
  };
  const created = await expectJson<{ request: ApprovalRecord }>(
    await api("/api/platform/approvals", {
      method: "POST",
      headers: agentHeaders({ "content-type": "application/json" }),
      body: JSON.stringify(proposalBody),
    }),
    201,
    "agent proposes insight.publish",
  );
  const req1 = created.request;
  assert.equal(req1.status, "pending", "new proposal must be pending");
  assert.equal(req1.executionStatus, "none", "new proposal must not have executed");
  assert.equal(req1.agentId, AGENT_ID, "proposal agentId must be jarvis");
  assert.equal(req1.proposedByActor, AGENT_ACTOR, "proposal must be attributed to agent:jarvis");
  assert.equal(req1.propertyId, null, "insight.publish is property-agnostic (propertyId null)");
  assert.equal(req1.actionType, "insight.publish", "actionType must round-trip");

  // -----------------------------------------------------------------
  // 8. Idempotent dedup — identical pending proposal returns same id.
  // -----------------------------------------------------------------
  const dup = await expectJson<{ request: ApprovalRecord }>(
    await api("/api/platform/approvals", {
      method: "POST",
      headers: agentHeaders({ "content-type": "application/json" }),
      body: JSON.stringify(proposalBody),
    }),
    201,
    "agent re-proposes identical insight (dedup)",
  );
  assert.equal(dup.request.id, req1.id, "duplicate pending proposal must dedup to the same id");

  // -----------------------------------------------------------------
  // 9. Proposal alone does NOT mutate the backend.
  // -----------------------------------------------------------------
  assert.equal(await countInsightExecutions(superadmin.cookie), 0, "a pending proposal must not execute");

  // -----------------------------------------------------------------
  // 10. Agent cannot approve its own proposal → 403 SUPERADMIN_REQUIRED.
  // -----------------------------------------------------------------
  const agentSelfApprove = await expectJson<{ error: string }>(
    await api(`/api/platform/approvals/${encodeURIComponent(req1.id)}/approve`, {
      method: "POST",
      headers: agentHeaders({ "content-type": "application/json" }),
      body: "{}",
    }),
    403,
    "agent cannot approve own proposal",
  );
  assert.equal(agentSelfApprove.error, "SUPERADMIN_REQUIRED", "agent approve must be SUPERADMIN_REQUIRED");
  // ...and the attempt left the proposal untouched.
  const stillPending = await expectJson<{ request: ApprovalRecord }>(
    await api(`/api/platform/approvals/${encodeURIComponent(req1.id)}`, { headers: agentHeaders() }),
    200,
    "agent reads own proposal",
  );
  assert.equal(stillPending.request.status, "pending", "rejected self-approval must leave status pending");
  assert.equal(stillPending.request.executionStatus, "none", "rejected self-approval must leave execution none");
  assert.equal(await countInsightExecutions(superadmin.cookie), 0, "failed self-approval must not execute");

  // -----------------------------------------------------------------
  // 11. Superadmin approves → inert insight.publish executes.
  // -----------------------------------------------------------------
  const approved = await expectJson<{
    request: ApprovalRecord;
    execution: { status: string; result?: { published?: boolean; insight?: Record<string, unknown> } };
  }>(
    await api(`/api/platform/approvals/${encodeURIComponent(req1.id)}/approve`, {
      method: "POST",
      headers: { cookie: superadmin.cookie, "content-type": "application/json" },
      body: JSON.stringify({ note: "Looks good — publish it." }),
    }),
    200,
    "superadmin approves proposal",
  );
  assert.equal(approved.request.status, "approved", "approved proposal status must be approved");
  assert.equal(approved.request.executionStatus, "executed", "approved insight.publish must execute");
  assert.equal(approved.execution.status, "executed", "execution outcome must be executed");
  assert.equal(approved.execution.result?.published, true, "insight.publish result must report published=true");
  assert(approved.execution.result?.insight, "execution result must carry the inert insight payload");

  // -----------------------------------------------------------------
  // 12. THE PROPERTY (SPEC §7): exactly one agent-attributed execution
  //     audit now exists — it appeared ONLY after human approval.
  // -----------------------------------------------------------------
  assert.equal(await countInsightExecutions(superadmin.cookie), 1, "exactly one execution must exist post-approval");

  // -----------------------------------------------------------------
  // 13. Re-approving a decided proposal → 409 APPROVAL_NOT_PENDING.
  // -----------------------------------------------------------------
  const reApprove = await expectJson<{ error: string }>(
    await api(`/api/platform/approvals/${encodeURIComponent(req1.id)}/approve`, {
      method: "POST",
      headers: { cookie: superadmin.cookie, "content-type": "application/json" },
      body: "{}",
    }),
    409,
    "re-approve decided proposal",
  );
  assert.equal(reApprove.error, "APPROVAL_NOT_PENDING", "re-approve must be APPROVAL_NOT_PENDING");

  // -----------------------------------------------------------------
  // 14. Reject path: a distinct proposal rejected → no new execution.
  // -----------------------------------------------------------------
  const created2 = await expectJson<{ request: ApprovalRecord }>(
    await api("/api/platform/approvals", {
      method: "POST",
      headers: agentHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({
        actionType: "insight.publish",
        riskLevel: "low",
        payload: { title: "ADR dip insight", body: "ADR down 4 percent week over week.", severity: "warning" },
      }),
    }),
    201,
    "agent proposes second insight",
  );
  const req2 = created2.request;
  assert.notEqual(req2.id, req1.id, "distinct payload must create a distinct proposal");

  const rejected = await expectJson<{ request: ApprovalRecord }>(
    await api(`/api/platform/approvals/${encodeURIComponent(req2.id)}/reject`, {
      method: "POST",
      headers: { cookie: superadmin.cookie, "content-type": "application/json" },
      body: JSON.stringify({ note: "Not actionable." }),
    }),
    200,
    "superadmin rejects second proposal",
  );
  assert.equal(rejected.request.status, "rejected", "rejected proposal status must be rejected");
  assert.equal(rejected.request.executionStatus, "none", "rejected proposal must never execute");
  assert.equal(await countInsightExecutions(superadmin.cookie), 1, "reject must not add an execution");

  // A rejected proposal is terminal — approving it now → 409.
  const approveRejected = await expectJson<{ error: string }>(
    await api(`/api/platform/approvals/${encodeURIComponent(req2.id)}/approve`, {
      method: "POST",
      headers: { cookie: superadmin.cookie, "content-type": "application/json" },
      body: "{}",
    }),
    409,
    "approve a rejected proposal",
  );
  assert.equal(approveRejected.error, "APPROVAL_NOT_PENDING", "approving rejected must be APPROVAL_NOT_PENDING");

  // -----------------------------------------------------------------
  // 15. Server-side guard: the agent token grants ZERO access to a
  //     sensitive mutation endpoint outside the approvals routes.
  //     (Token auth is scoped to /api/platform/approvals* only; every
  //     other /api route is behind the global session gate.)
  // -----------------------------------------------------------------
  const agentDirectMutation = await expectJson<{ error: string }>(
    await api(`/api/platform/team/${encodeURIComponent(superadmin.user.id)}/suspend`, {
      method: "POST",
      headers: agentHeaders({ "content-type": "application/json" }),
      body: "{}",
    }),
    401,
    "agent token cannot drive a sensitive mutation directly",
  );
  assert.equal(agentDirectMutation.error, "UNAUTHENTICATED", "agent direct mutation must be UNAUTHENTICATED");

  // -----------------------------------------------------------------
  // 16. Tenant/property isolation — proposing against an unknown
  //     property in the agent's tenant → 404 PROPERTY_NOT_FOUND.
  // -----------------------------------------------------------------
  const unknownProperty = await expectJson<{ error: string }>(
    await api("/api/platform/approvals", {
      method: "POST",
      headers: agentHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({
        actionType: "insight.publish",
        propertyId: "prop-does-not-exist-xyz",
        payload: { title: "scoped insight" },
      }),
    }),
    404,
    "agent proposes against unknown property",
  );
  assert.equal(unknownProperty.error, "PROPERTY_NOT_FOUND", "unknown property must be PROPERTY_NOT_FOUND");

  // -----------------------------------------------------------------
  // 17. overbooking.resolve is catalogued GATED but NOT wired in Phase 1.
  //     A human approval must NOT mutate any domain table: the dispatcher
  //     returns ACTION_NOT_WIRED and the execution is recorded as failed.
  // -----------------------------------------------------------------
  const nonWiredBaseline = await countInsightExecutions(superadmin.cookie);
  const obProposal = await expectJson<{ request: ApprovalRecord }>(
    await api("/api/platform/approvals", {
      method: "POST",
      headers: agentHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({
        actionType: "overbooking.resolve",
        riskLevel: "high",
        reason: "Open overbooking incident detected (proposal only — execution deferred).",
        payload: { incident: { id: "ob-smoke-1" } },
      }),
    }),
    201,
    "agent proposes overbooking.resolve",
  );
  assert.equal(obProposal.request.status, "pending", "overbooking.resolve proposal must be pending");
  assert.equal(obProposal.request.actionType, "overbooking.resolve", "overbooking actionType must round-trip");

  const obApproved = await expectJson<{
    request: ApprovalRecord;
    execution: { status: string; error?: string };
  }>(
    await api(`/api/platform/approvals/${encodeURIComponent(obProposal.request.id)}/approve`, {
      method: "POST",
      headers: { cookie: superadmin.cookie, "content-type": "application/json" },
      body: JSON.stringify({ note: "Approving to prove it stays non-wired." }),
    }),
    200,
    "superadmin approves overbooking.resolve",
  );
  assert.equal(obApproved.request.status, "approved", "overbooking proposal becomes approved");
  assert.equal(obApproved.execution.status, "failed", "non-wired action must not execute");
  assert.equal(obApproved.execution.error, "ACTION_NOT_WIRED", "non-wired action must fail with ACTION_NOT_WIRED");
  assert.equal(obApproved.request.executionStatus, "failed", "non-wired execution status must be recorded failed");
  assert.equal(
    await countInsightExecutions(superadmin.cookie),
    nonWiredBaseline,
    "approving a non-wired action must emit no execution / mutate nothing",
  );

  await stopChild(appProcess);
  appProcess = null;

  console.log("[platform:approvals:test] ✓ action catalog readable via service token, executor never leaked");
  console.log("[platform:approvals:test] ✓ invalid token → 401, anon → 401, owner cannot propose/read");
  console.log("[platform:approvals:test] ✓ agent proposes pending; dedup returns same id; no execution while pending");
  console.log("[platform:approvals:test] ✓ agent cannot approve own proposal (403 SUPERADMIN_REQUIRED)");
  console.log("[platform:approvals:test] ✓ superadmin approval executes inert insight.publish exactly once");
  console.log("[platform:approvals:test] ✓ SPEC §7: gated action never mutated the backend without an approved request");
  console.log("[platform:approvals:test] ✓ reject is terminal; re-decide → 409; agent blocked on sensitive mutation; unknown property → 404");
  console.log("[platform:approvals:test] ✓ overbooking.resolve stays non-wired: approve → ACTION_NOT_WIRED, zero mutation");
} catch (error) {
  console.error("[platform:approvals:test] failed:", error);
  process.exitCode = 1;
} finally {
  await stopChild(appProcess);
  await removeTempDir(tempDir);
}
