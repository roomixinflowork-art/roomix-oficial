// Agent Foundation Hardening — deterministic safety & regression smoke.
//
// Pure, in-process checks. NO server boot, NO database, NO external call,
// NO API key. Covers the units introduced by the hardening:
//   • capability matrix invariants (taxonomy, external_write = 0, audited)
//   • Tool Gateway policy decisions (unknown / disabled / external_write /
//     requires_superadmin / property_scope_required / rbac_denied / allowed)
//   • AgentExecutionContext (scope from server AuthContext, never the body;
//     immutable) and the impossibility of body-supplied tenant authority
//   • LLM facade (Disabled → null, DeterministicTest modes, no-key config,
//     no secret in public config)
//   • approval action catalog (only the inert insight.publish is wired;
//     every other / external action stays wired:false)
//
// HTTP-level authz / cross-tenant / prompt-injection / approval E2E are
// covered by the existing booted smokes (agent-security-smoke,
// agent-orchestrator-smoke, approvals-smoke) which run alongside this in
// `npm run test:agents`.

import assert from "node:assert/strict";
import type { AuthContext, Permission, QaAuthUser, SecurityRole } from "../server/security.ts";
import { buildAgentExecutionContext } from "../server/agents/executionContext.ts";
import { evaluateToolPolicy } from "../server/agents/toolGateway.ts";
import {
  AGENT_TOOL_CAPABILITIES,
  isExternalWriteTool,
  isKnownAgentTool,
  summarizeCapabilityMatrix,
} from "../server/agents/capabilityMatrix.ts";
import { ROOMIX_AGENT_REGISTRY } from "../server/agents/agentRegistry.ts";
import {
  createDeterministicTestLLMProvider,
  createDisabledLLMProvider,
  createLLMProvider,
  getPublicLLMConfiguration,
  resolveLLMConfiguration,
} from "../server/agents/llm/index.ts";
import { listApprovalActionCatalog } from "../server/approvalDispatcher.ts";
import type { AgentChatContext, AgentLlmInput, RoomixAgentToolName } from "../server/agents/types.ts";

let registered = 0;
const pending: Promise<void>[] = [];
const check = (name: string, fn: () => void | Promise<void>) => {
  registered += 1;
  try {
    const result = fn();
    if (result && typeof (result as { then?: unknown }).then === "function") {
      pending.push(
        (result as Promise<void>).catch((error) => {
          throw new Error(`${name}: ${error instanceof Error ? error.message : String(error)}`);
        }),
      );
    }
  } catch (error) {
    throw new Error(`${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
};

const makeUser = (securityRole: SecurityRole): QaAuthUser => ({
  id: "u-1",
  name: "Hardening Test User",
  email: "hardening@example.test",
  role: securityRole,
  securityRole,
  passwordHash: "x",
  tenantId: "t-1",
  organizationId: "o-1",
  workspaceId: "w-1",
  propertyIds: ["p-1"],
  sessionVersion: 1,
});

const makeCtx = (
  securityRole: SecurityRole,
  over: Partial<AuthContext> = {},
): AuthContext => ({
  user: makeUser(securityRole),
  actorUserId: "u-1",
  tenantId: "t-1",
  organizationId: "o-1",
  workspaceId: "w-1",
  role: securityRole,
  securityRole,
  permissions: [] as Permission[],
  allowedPropertyIds: ["p-1"],
  activePropertyId: "p-1",
  canAccessAllProperties: securityRole === "SUPER_ADMIN_ROOMIX",
  resolvedPropertyId: "p-1",
  ...over,
});

const internalCtx = makeCtx("SUPER_ADMIN_ROOMIX");
const propertyCtx = makeCtx("PROPERTY_ADMIN");
const noPropertyCtx = makeCtx("PROPERTY_ADMIN", { resolvedPropertyId: undefined, activePropertyId: undefined });

const execOf = (ctx: AuthContext, hotelId?: string) =>
  buildAgentExecutionContext(ctx, { agentCode: "roomix_property_ops_analyst", hotelId });

const internalExec = execOf(internalCtx, "p-1");
const propertyExec = execOf(propertyCtx, "p-1");
const noPropertyExec = buildAgentExecutionContext(noPropertyCtx, { agentCode: "roomix_property_ops_analyst" });

// ---- Capability matrix ----------------------------------------------------

check("capability matrix has all 13 tools", () => {
  assert.equal(Object.keys(AGENT_TOOL_CAPABILITIES).length, 13);
  const summary = summarizeCapabilityMatrix();
  assert.equal(summary.total, 13);
});

check("no external_write tool is enabled", () => {
  const summary = summarizeCapabilityMatrix();
  assert.equal(summary.byClass.external_write, 0);
  assert.equal(summary.externalWriteEnabled, 0);
  for (const tool of Object.keys(AGENT_TOOL_CAPABILITIES) as RoomixAgentToolName[]) {
    assert.equal(isExternalWriteTool(tool), false, `${tool} must not be external_write`);
  }
});

check("every tool is audited", () => {
  for (const cap of Object.values(AGENT_TOOL_CAPABILITIES)) {
    assert.equal(cap.requiresAudit, true, `${cap.tool} must require audit`);
  }
});

check("tool name resolution rejects unknown names", () => {
  assert.equal(isKnownAgentTool("getPropertyOverview"), true);
  assert.equal(isKnownAgentTool("dropTenants"), false);
  assert.equal(isKnownAgentTool("__proto__"), false);
});

// ---- Execution context ----------------------------------------------------

check("execution context derives scope from server auth, not body", () => {
  assert.equal(internalExec.tenantId, "t-1");
  assert.equal(internalExec.organizationId, "o-1");
  assert.equal(internalExec.workspaceId, "w-1");
  assert.equal(internalExec.hotelId, "p-1");
  assert.equal(internalExec.isInternal, true);
  assert.equal(propertyExec.isInternal, false);
  // The builder accepts only an AuthContext + non-authoritative meta; there
  // is no parameter through which a request body could set tenant/role.
  assert.equal(propertyExec.tenantId, propertyCtx.tenantId);
  assert.equal(propertyExec.role, "PROPERTY_ADMIN");
});

check("execution context is immutable", () => {
  assert.equal(Object.isFrozen(internalExec), true);
  assert.throws(() => {
    (internalExec as unknown as { tenantId: string }).tenantId = "evil-tenant";
  });
  assert.equal(internalExec.tenantId, "t-1");
});

// ---- Tool Gateway policy --------------------------------------------------

check("gateway blocks unknown tools (hard block)", () => {
  const d = evaluateToolPolicy(internalExec, "roomix_property_ops_analyst", "dropTenants");
  assert.equal(d.allowed, false);
  assert.equal(d.reason, "unknown_tool");
  assert.equal(d.hardBlock, true);
});

check("gateway allows an authorized read tool", () => {
  const d = evaluateToolPolicy(propertyExec, "roomix_property_ops_analyst", "getPropertyOverview");
  assert.equal(d.allowed, true);
  assert.equal(d.reason, "allowed");
  assert.equal(d.actionClass, "read");
});

check("gateway requires superadmin for internal-only tools", () => {
  const d = evaluateToolPolicy(propertyExec, "roomix_security_auditor", "getTenantIsolationReport");
  assert.equal(d.allowed, false);
  assert.equal(d.reason, "requires_superadmin");
});

check("gateway requires a resolved property scope", () => {
  const d = evaluateToolPolicy(noPropertyExec, "roomix_property_ops_analyst", "getPropertyOverview");
  assert.equal(d.allowed, false);
  assert.equal(d.reason, "property_scope_required");
});

check("gateway denies tools forbidden by the per-agent RBAC matrix", () => {
  // client_assistant is forbidden from getPropertyUsageScore.
  const d = evaluateToolPolicy(propertyExec, "roomix_client_assistant", "getPropertyUsageScore");
  assert.equal(d.allowed, false);
  assert.equal(d.reason, "rbac_denied");
});

check("gateway allows superadmin internal audit tool", () => {
  const d = evaluateToolPolicy(internalExec, "roomix_security_auditor", "getTenantIsolationReport");
  assert.equal(d.allowed, true);
});

check("every agent's allowed tools resolve to a known capability", () => {
  for (const agent of Object.values(ROOMIX_AGENT_REGISTRY)) {
    for (const tool of agent.allowedTools) {
      assert.equal(isKnownAgentTool(tool), true, `${agent.code}:${tool} unknown`);
      assert.equal(isExternalWriteTool(tool), false, `${agent.code}:${tool} external_write`);
    }
  }
});

// ---- LLM facade -----------------------------------------------------------

const chatContext: AgentChatContext = {
  route: "/",
  userRole: "PROPERTY_ADMIN",
  language: "pt-BR",
  readOnly: true,
};
const llmInput: AgentLlmInput = {
  agent: ROOMIX_AGENT_REGISTRY.roomix_property_ops_analyst,
  message: "status?",
  context: chatContext,
  toolResults: [],
};

check("disabled LLM provider never returns output (deterministic fallback)", async () => {
  const provider = createDisabledLLMProvider();
  assert.equal(provider.provider, "mock");
  const out = await provider.generate(llmInput);
  assert.equal(out, null);
});

check("deterministic test provider modes are network-free and predictable", async () => {
  const ok = await createDeterministicTestLLMProvider({ mode: "ok" }).generate(llmInput);
  assert.ok(ok && ok.status === "ok" && Array.isArray(ok.blocks) && ok.blocks.length > 0);
  const invalid = await createDeterministicTestLLMProvider({ mode: "invalid" }).generate(llmInput);
  assert.equal(invalid, null);
  await assert.rejects(() => createDeterministicTestLLMProvider({ mode: "error" }).generate(llmInput));
});

check("LLM works with no API key (safe fallback, no upstream call)", () => {
  const cfg = resolveLLMConfiguration();
  assert.equal(cfg.willCallUpstream, false);
  assert.equal(cfg.configured, false);
  const provider = createLLMProvider();
  assert.equal(provider.provider, "mock");
});

check("public LLM config exposes no secret material", () => {
  const pub = getPublicLLMConfiguration();
  assert.deepEqual(
    Object.keys(pub).sort(),
    ["configured", "model", "provider", "willCallUpstream"].sort(),
  );
  const serialized = JSON.stringify(pub).toLowerCase();
  for (const banned of ["sk-", "api_key", "apikey", "secret", "token", "bearer"]) {
    assert.equal(serialized.includes(banned), false, `public config leaked: ${banned}`);
  }
});

// ---- Approval action catalog ----------------------------------------------

check("only the inert insight.publish action is wired (no external/billing)", () => {
  const catalog = listApprovalActionCatalog();
  const wired = catalog.filter((a) => a.wired);
  assert.equal(wired.length, 1, "exactly one wired action expected");
  assert.equal(wired[0].actionType, "insight.publish");
  for (const action of catalog) {
    if (action.actionType === "insight.publish") continue;
    assert.equal(action.wired, false, `${action.actionType} must remain wired:false`);
  }
});

// ---- Runner ---------------------------------------------------------------

Promise.all(pending)
  .then(() => {
    // eslint-disable-next-line no-console
    console.log(`[agent:hardening:test] ${registered} safety/regression checks passed.`);
  })
  .catch((error) => {
    // eslint-disable-next-line no-console
    console.error("[agent:hardening:test] FAILED:", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
