// Roomix Agent Foundation — central action & capability taxonomy.
//
// This module is the SINGLE source of truth for classifying what every
// agent tool is allowed to do. It is ADDITIVE metadata + pure helpers:
// it does not change runtime behaviour by itself. The Tool Gateway
// (toolGateway.ts) consumes it to make and audit every policy decision,
// and tests assert against it.
//
// Taxonomy (official):
//   read            — reads authorized data only; no persistence of new state.
//   recommendation  — persists an INTERNAL recommendation (agent_recommendations).
//   internal_write  — writes to an internal Roomix store (non-domain) under policy.
//   external_write  — causes an effect OUTSIDE Roomix's own datastore
//                     (OTA / payment gateway / Channel Manager / outbound
//                     message / domain mutation). BLOCKED BY DEFAULT here.
//
// Hard rules encoded:
//   • No tool may be invoked by a name supplied by the frontend without
//     resolving against this registry (the gateway enforces this).
//   • external_write is disabled by default and requires policy + approval
//     + audit before it could ever run (none exists today).
//   • Every tool call is auditable; mutating calls require idempotency.

import type { RoomixAgentToolName } from "./types.ts";

export type AgentActionClass = "read" | "recommendation" | "internal_write" | "external_write";

export type ToolCapability = {
  tool: RoomixAgentToolName;
  /** Primary classification of the tool's effect. */
  actionClass: AgentActionClass;
  /**
   * True only if the tool can cause an effect OUTSIDE Roomix's own
   * datastore (OTA, gateway, Channel Manager, outbound comms, domain
   * mutation). Must stay false for every tool in this phase.
   */
  externalSideEffect: boolean;
  /** Backend RBAC: requires SUPER_ADMIN_ROOMIX in addition to the per-agent matrix. */
  requiresSuperadmin: boolean;
  /** Requires a server-resolved property scope. */
  requiresProperty: boolean;
  /**
   * A read tool that may persist an INTERNAL recommendation as a side
   * effect (superadmin + priority!=low). Documented so the "read" label
   * is never misread as "no writes at all".
   */
  internalRecommendationSideEffect: boolean;
  /** Internal store this tool may write to (empty for pure reads). */
  internalWriteTarget: string;
  /** Must be human-approved before any effect (always true for external_write). */
  requiresApproval: boolean;
  /** Always audited via the agent audit trail. */
  requiresAudit: boolean;
  /** Mutating calls must carry/enforce idempotency. */
  requiresIdempotency: boolean;
  /** Kill-switch: a disabled tool is blocked by the gateway regardless of agent. */
  enabled: boolean;
  description: string;
};

const read = (
  tool: RoomixAgentToolName,
  opts: Partial<ToolCapability> & { description: string },
): ToolCapability => ({
  tool,
  actionClass: "read",
  externalSideEffect: false,
  requiresSuperadmin: false,
  requiresProperty: true,
  internalRecommendationSideEffect: false,
  internalWriteTarget: "",
  requiresApproval: false,
  requiresAudit: true,
  requiresIdempotency: false,
  enabled: true,
  ...opts,
});

export const AGENT_TOOL_CAPABILITIES: Record<RoomixAgentToolName, ToolCapability> = {
  getPropertyOverview: read("getPropertyOverview", { description: "Snapshot read-only da propriedade." }),
  getPropertyUsageScore: read("getPropertyUsageScore", { description: "Score operacional read-only." }),
  getRateCoverageHealth: read("getRateCoverageHealth", { description: "Cobertura de tarifas 30/60/90d (read)." }),
  getRoomInventoryHealth: read("getRoomInventoryHealth", {
    description: "Saúde de inventário; upsert interno de recomendação quando superadmin.",
    internalRecommendationSideEffect: true,
    internalWriteTarget: "agent_recommendations",
  }),
  getAvailabilityCoverageHealth: read("getAvailabilityCoverageHealth", {
    description: "Cobertura de disponibilidade; upsert interno de recomendação quando superadmin.",
    internalRecommendationSideEffect: true,
    internalWriteTarget: "agent_recommendations",
  }),
  getBookingEngineReadinessHealth: read("getBookingEngineReadinessHealth", {
    description: "Prontidão do booking engine; upsert interno de recomendação quando superadmin.",
    internalRecommendationSideEffect: true,
    internalWriteTarget: "agent_recommendations",
  }),
  getPaymentsFinancialHealth: read("getPaymentsFinancialHealth", {
    description: "Saúde financeira/pagamentos (segredos redigidos); upsert interno quando superadmin.",
    internalRecommendationSideEffect: true,
    internalWriteTarget: "agent_recommendations",
  }),
  getPropertyConfigurationHealth: read("getPropertyConfigurationHealth", { description: "Matriz de configuração (read)." }),
  getReservationsHealth: read("getReservationsHealth", { description: "Qualidade/risco de reservas; PII como iniciais (read)." }),
  getPropertyUsersPermissionsHealth: read("getPropertyUsersPermissionsHealth", {
    description: "Saúde de usuários/permissões; upsert interno quando superadmin.",
    internalRecommendationSideEffect: true,
    internalWriteTarget: "agent_recommendations",
  }),
  getFNRHComplianceStatus: read("getFNRHComplianceStatus", { description: "Status FNRH/Cadastur; CPF como booleano mascarado (read)." }),
  getTenantIsolationReport: read("getTenantIsolationReport", {
    description: "Auditoria estática de tenant isolation; persiste findings high/critical como recomendações de segurança.",
    requiresSuperadmin: true,
    requiresProperty: false,
    internalRecommendationSideEffect: true,
    internalWriteTarget: "agent_recommendations",
  }),
  createFollowUpRecommendation: {
    tool: "createFollowUpRecommendation",
    actionClass: "recommendation",
    externalSideEffect: false,
    requiresSuperadmin: true,
    requiresProperty: true,
    internalRecommendationSideEffect: true,
    internalWriteTarget: "agent_recommendations",
    requiresApproval: false,
    requiresAudit: true,
    requiresIdempotency: true,
    enabled: true,
    description: "Cria recomendação de follow-up (CS) na tabela interna agent_recommendations; superadmin-gated, dedup por título.",
  },
};

export const getToolCapability = (tool: RoomixAgentToolName): ToolCapability | undefined =>
  AGENT_TOOL_CAPABILITIES[tool];

/** A tool name is "known" only if it is registered here. */
export const isKnownAgentTool = (tool: string): tool is RoomixAgentToolName =>
  Object.prototype.hasOwnProperty.call(AGENT_TOOL_CAPABILITIES, tool);

/** External writes are blocked by default in this phase. */
export const isExternalWriteTool = (tool: RoomixAgentToolName): boolean =>
  AGENT_TOOL_CAPABILITIES[tool]?.externalSideEffect === true ||
  AGENT_TOOL_CAPABILITIES[tool]?.actionClass === "external_write";

/** Tools that persist (recommendation/internal_write) need idempotency + audit. */
export const isMutatingTool = (tool: RoomixAgentToolName): boolean => {
  const cap = AGENT_TOOL_CAPABILITIES[tool];
  if (!cap) return false;
  return cap.actionClass === "recommendation" || cap.actionClass === "internal_write" || cap.internalRecommendationSideEffect;
};

export type CapabilityMatrixSummary = {
  total: number;
  byClass: Record<AgentActionClass, number>;
  externalWriteEnabled: number;
  superadminGated: number;
  withInternalSideEffect: number;
};

export const summarizeCapabilityMatrix = (): CapabilityMatrixSummary => {
  const tools = Object.values(AGENT_TOOL_CAPABILITIES);
  const byClass: Record<AgentActionClass, number> = {
    read: 0,
    recommendation: 0,
    internal_write: 0,
    external_write: 0,
  };
  for (const t of tools) byClass[t.actionClass] += 1;
  return {
    total: tools.length,
    byClass,
    externalWriteEnabled: tools.filter((t) => t.enabled && isExternalWriteTool(t.tool)).length,
    superadminGated: tools.filter((t) => t.requiresSuperadmin).length,
    withInternalSideEffect: tools.filter((t) => t.internalRecommendationSideEffect).length,
  };
};
