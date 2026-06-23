// Roomix Agent Foundation — central Tool Gateway.
//
// The SINGLE chokepoint through which every agent tool call must pass.
// It is the place where policy is decided and recorded. The LLM/model
// can never call a service directly — it can only ask for a tool by name,
// and the gateway resolves that name against the internal registry.
//
// Guarantees enforced here (in addition to the per-agent RBAC matrix,
// which remains the allow authority via canUseAgentTool):
//   • Tool name is resolved ONLY against the internal capability registry
//     (a name supplied by the frontend/model is never trusted blindly).
//   • Unknown tool          → blocked.
//   • Disabled tool         → blocked (kill switch).
//   • external_write tool   → blocked (always, this phase).
//   • requiresSuperadmin    → blocked unless the TRUSTED context is internal.
//   • requiresProperty      → blocked unless a server-resolved hotel scope exists.
//   • RBAC/scope            → canUseAgentTool over the TRUSTED AuthContext.
//   • Tenant/workspace/hotel come exclusively from AgentExecutionContext.
//   • Hard-block denials are AUDITED (no secrets / no PII).
//   • Allowed calls are audited by the existing per-tool audit wrapper.
//
// Regex intent filtering stays UPSTREAM as defense-in-depth; no security
// decision here depends on it.

import { canUseAgentTool } from "./agentRegistry.ts";
import { executeAgentTool } from "./tools.ts";
import {
  getToolCapability,
  isExternalWriteTool,
  isKnownAgentTool,
  type AgentActionClass,
} from "./capabilityMatrix.ts";
import type { AgentExecutionContext } from "./executionContext.ts";
import type { AgentStoreDependencies, AgentToolResult, RoomixAgentCode, RoomixAgentToolName } from "./types.ts";

export type ToolPolicyReason =
  | "allowed"
  | "unknown_tool"
  | "tool_disabled"
  | "external_write_blocked"
  | "requires_superadmin"
  | "property_scope_required"
  | "rbac_denied";

export type ToolPolicyDecision = {
  tool: string;
  allowed: boolean;
  reason: ToolPolicyReason;
  actionClass?: AgentActionClass;
  /** Hard blocks are persisted to the audit trail; soft scope-skips are not. */
  hardBlock: boolean;
};

const HARD_BLOCK_REASONS: ReadonlySet<ToolPolicyReason> = new Set([
  "unknown_tool",
  "tool_disabled",
  "external_write_blocked",
]);

/**
 * Pure policy evaluation — no side effects. Exposed for tests.
 * Reads scope ONLY from the trusted execution context.
 */
export const evaluateToolPolicy = (
  exec: AgentExecutionContext,
  agentCode: RoomixAgentCode,
  tool: string,
): ToolPolicyDecision => {
  if (!isKnownAgentTool(tool)) {
    return { tool, allowed: false, reason: "unknown_tool", hardBlock: true };
  }
  const cap = getToolCapability(tool);
  if (!cap) {
    return { tool, allowed: false, reason: "unknown_tool", hardBlock: true };
  }
  if (!cap.enabled) {
    return { tool, allowed: false, reason: "tool_disabled", actionClass: cap.actionClass, hardBlock: true };
  }
  if (isExternalWriteTool(tool)) {
    return { tool, allowed: false, reason: "external_write_blocked", actionClass: cap.actionClass, hardBlock: true };
  }
  if (cap.requiresSuperadmin && !exec.isInternal) {
    return { tool, allowed: false, reason: "requires_superadmin", actionClass: cap.actionClass, hardBlock: false };
  }
  if (cap.requiresProperty && !exec.hotelId) {
    return { tool, allowed: false, reason: "property_scope_required", actionClass: cap.actionClass, hardBlock: false };
  }
  const rbacOk = canUseAgentTool({
    agentCode,
    toolName: tool,
    authContext: exec.authContext,
    propertyId: exec.hotelId,
  });
  if (!rbacOk) {
    return { tool, allowed: false, reason: "rbac_denied", actionClass: cap.actionClass, hardBlock: false };
  }
  return { tool, allowed: true, reason: "allowed", actionClass: cap.actionClass, hardBlock: false };
};

const isoNow = () => new Date().toISOString();

const auditHardBlock = async (
  stores: AgentStoreDependencies,
  exec: AgentExecutionContext,
  runId: string,
  decision: ToolPolicyDecision,
) => {
  // Best-effort: a missing agent table must never break the request.
  try {
    await stores.auditStore.recordToolCall({
      runId,
      tenantId: exec.tenantId,
      organizationId: exec.organizationId,
      propertyId: exec.hotelId,
      toolName: decision.tool as RoomixAgentToolName,
      status: "error",
      input: { actionClass: decision.actionClass, source: exec.source, requestId: exec.requestId },
      outputSummary: { policy: "deny", reason: decision.reason },
      errorCode: `AGENT_TOOL_BLOCKED_${decision.reason.toUpperCase()}`,
      startedAt: isoNow(),
      completedAt: isoNow(),
    });
  } catch {
    /* audit is best-effort; never throw from the gateway audit path */
  }
};

export type GatewayToolOutcome = {
  decision: ToolPolicyDecision;
  result: AgentToolResult | null;
};

/**
 * Run a single tool through the gateway. Allowed → executes via the
 * internal dispatcher (which records its own audit row). Denied →
 * returns result:null; hard blocks are audited as a denial row.
 */
export const runAgentToolViaGateway = async ({
  exec,
  agentCode,
  tool,
  input,
  stores,
  runId,
  coreCache,
}: {
  exec: AgentExecutionContext;
  agentCode: RoomixAgentCode;
  tool: RoomixAgentToolName;
  input: Record<string, unknown>;
  stores: AgentStoreDependencies;
  runId: string;
  coreCache?: Map<string, Promise<any>>;
}): Promise<GatewayToolOutcome> => {
  const decision = evaluateToolPolicy(exec, agentCode, tool);
  if (!decision.allowed) {
    if (decision.hardBlock) await auditHardBlock(stores, exec, runId, decision);
    return { decision, result: null };
  }
  const result = await executeAgentTool(
    {
      authContext: exec.authContext,
      runId,
      agentCode,
      propertyId: exec.hotelId,
      stores,
      coreCache,
    },
    tool,
    input,
  );
  return { decision, result };
};
