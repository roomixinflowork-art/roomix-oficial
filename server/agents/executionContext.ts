// Roomix Agent Foundation — trusted server-side execution context.
//
// The AgentExecutionContext is built ONLY from a server-resolved
// AuthContext (session or service principal) plus request metadata. The
// client request body expresses INTENTION; it can never decide tenant,
// workspace, hotel, role or permissions. Every downstream layer
// (orchestrator, Tool Gateway) reads scope from here — never from the body.
//
// It is frozen (immutable) so no later layer can mutate the resolved scope.

import { randomUUID } from "node:crypto";
import type { AuthContext } from "../security.ts";
import type { RoomixAgentCode } from "./types.ts";

export type AgentExecutionSource = string;

export type AgentRequestMeta = {
  requestId?: string;
  traceId?: string;
  source?: AgentExecutionSource;
  sessionId?: string;
};

export type AgentExecutionContext = {
  readonly userId: string;
  readonly role: string;
  readonly tenantId: string;
  readonly organizationId: string;
  readonly workspaceId: string;
  /** Resolved property id ("hotel") — server-derived, never from the body. */
  readonly hotelId?: string;
  readonly sessionId?: string;
  readonly agentId?: RoomixAgentCode;
  readonly requestId: string;
  readonly traceId: string;
  readonly source: AgentExecutionSource;
  readonly isInternal: boolean;
  readonly isServicePrincipal: boolean;
  /** Trusted server AuthContext — the ONLY authority for tenant/role/scope. */
  readonly authContext: AuthContext;
};

export const buildAgentExecutionContext = (
  authContext: AuthContext,
  meta: AgentRequestMeta & { agentCode?: RoomixAgentCode; hotelId?: string } = {},
): AgentExecutionContext =>
  Object.freeze({
    userId: authContext.actorUserId,
    role: authContext.securityRole,
    tenantId: authContext.tenantId,
    organizationId: authContext.organizationId,
    workspaceId: authContext.workspaceId,
    hotelId: meta.hotelId ?? authContext.resolvedPropertyId ?? authContext.activePropertyId,
    sessionId: meta.sessionId,
    agentId: meta.agentCode,
    requestId: meta.requestId || randomUUID(),
    traceId: meta.traceId || randomUUID(),
    source: meta.source || "api/agent/chat",
    isInternal: authContext.securityRole === "SUPER_ADMIN_ROOMIX",
    isServicePrincipal: Boolean(authContext.isServicePrincipal),
    authContext,
  });

/**
 * Sanitized view for logs/audit. Never includes the AuthContext object,
 * secrets, tokens, or PII — only non-sensitive scope identifiers.
 */
export const describeExecutionContext = (exec: AgentExecutionContext) => ({
  userId: exec.userId,
  role: exec.role,
  tenantId: exec.tenantId,
  organizationId: exec.organizationId,
  workspaceId: exec.workspaceId,
  hotelId: exec.hotelId,
  agentId: exec.agentId,
  requestId: exec.requestId,
  traceId: exec.traceId,
  source: exec.source,
  isInternal: exec.isInternal,
  isServicePrincipal: exec.isServicePrincipal,
});
