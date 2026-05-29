import crypto from "node:crypto";
import type { Request } from "express";
import type { AuthContext, QaAuthUser } from "./security.ts";

// Inbound identity for an autonomous agent (Jarvis). The agent authenticates
// with a dedicated service token (header x-roomix-service-token), never a human
// session cookie. The resolved context is deliberately minimal:
//   - securityRole VIEWER, permissions: []  → every requireDbPermission and
//     requirePlatformSuperadmin guard rejects it. The agent therefore CANNOT
//     execute any guarded mutation directly; its only sanctioned write path is
//     creating an approval_request (gated) that a human must approve.
//   - isServicePrincipal: true              → distinguishes it from humans for
//     audit attribution and self-approval prevention.
// No new RBAC role is introduced in Phase 1 (per the build decision): the token
// maps to this constrained context, not to a privileged principal.

export const AGENT_SERVICE_TOKEN_HEADER = "x-roomix-service-token";
const MIN_TOKEN_LENGTH = 16;

export type AgentServiceConfig = {
  token: string;
  agentId: string;
  tenantId: string;
  organizationId: string;
  workspaceId: string;
};

const cleanEnv = (value: string | undefined) => (typeof value === "string" ? value.trim() : "");

export const loadAgentServiceConfig = (env: NodeJS.ProcessEnv = process.env): AgentServiceConfig | null => {
  const token = cleanEnv(env.ROOMIX_AGENT_SERVICE_TOKEN);
  const tenantId = cleanEnv(env.ROOMIX_AGENT_TENANT_ID);
  const organizationId = cleanEnv(env.ROOMIX_AGENT_ORGANIZATION_ID);
  // Not configured (or too weak) → agent auth is simply unavailable.
  if (token.length < MIN_TOKEN_LENGTH || !tenantId || !organizationId) return null;
  return {
    token,
    agentId: cleanEnv(env.ROOMIX_AGENT_ID) || "jarvis",
    tenantId,
    organizationId,
    workspaceId: cleanEnv(env.ROOMIX_AGENT_WORKSPACE_ID) || "ws-roomix-agents",
  };
};

export const isAgentServiceTokenConfigured = (env: NodeJS.ProcessEnv = process.env): boolean =>
  loadAgentServiceConfig(env) !== null;

export const extractServiceToken = (req: Request): string => {
  const raw = req.headers[AGENT_SERVICE_TOKEN_HEADER];
  if (Array.isArray(raw)) return cleanEnv(raw[0]);
  return cleanEnv(typeof raw === "string" ? raw : undefined);
};

const tokensMatch = (provided: string, expected: string): boolean => {
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
};

const buildAgentUser = (config: AgentServiceConfig): QaAuthUser => ({
  id: `agent:${config.agentId}`,
  name: `Agent ${config.agentId}`,
  email: `${config.agentId}@agents.roomix.local`,
  role: "VIEWER",
  securityRole: "VIEWER",
  passwordHash: "",
  tenantId: config.tenantId,
  organizationId: config.organizationId,
  workspaceId: config.workspaceId,
  propertyIds: [],
  sessionVersion: 0,
});

const buildAgentContext = (config: AgentServiceConfig): AuthContext => {
  const user = buildAgentUser(config);
  return {
    user,
    actorUserId: user.id,
    tenantId: config.tenantId,
    organizationId: config.organizationId,
    workspaceId: config.workspaceId,
    role: "VIEWER",
    securityRole: "VIEWER",
    permissions: [],
    allowedPropertyIds: [],
    canAccessAllProperties: false,
    isServicePrincipal: true,
    agentId: config.agentId,
  };
};

// Returns the agent context if the provided token matches the configured one,
// otherwise null. Constant-time comparison avoids leaking token length/content.
export const resolveAgentServicePrincipal = (
  token: string,
  env: NodeJS.ProcessEnv = process.env,
): AuthContext | null => {
  const config = loadAgentServiceConfig(env);
  if (!config || !token) return null;
  if (!tokensMatch(token, config.token)) return null;
  return buildAgentContext(config);
};
