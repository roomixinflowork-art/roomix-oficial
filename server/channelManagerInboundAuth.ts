/**
 * Build a synthetic AuthContext for the Channel Manager inbound webhook.
 *
 * The inbound endpoint is authenticated by an HMAC signature on the request
 * body (CHANNEL_MANAGER_WEBHOOK_SECRET) — there's no session cookie or user.
 * To call the existing repositories (which all require AuthContext) we
 * synthesize a "system" context tied to the resolved property's tenant.
 *
 * Safety guarantees
 *   - This context is ONLY constructed AFTER:
 *       1. validateWebhookSignature() returned true
 *       2. CHANNEL_MANAGER_INBOUND_ENABLED is "true"
 *       3. CHANNEL_MANAGER_INBOUND_MODE is one of {mock, homologation, production}
 *       4. The propertyId in the payload was looked up successfully
 *   - `actorUserId` is the literal string "system:channel-manager-inbound"
 *     so every audit log entry distinguishes inbound writes from human
 *     writes. Never reused for human actions.
 *   - `canAccessAllProperties` is true because we already proved the
 *     payload's property is real (via the property lookup). The
 *     repositories will still filter by tenantId in every SQL query.
 */

import type { AuthContext, QaAuthUser } from "./security.ts";
import { permissionsForRole } from "./security.ts";

export interface ChannelManagerInboundContextInput {
  tenantId: string;
  organizationId: string;
  workspaceId: string;
  propertyId: string;
}

export const SYSTEM_INBOUND_USER_ID = "system:channel-manager-inbound";

const buildSystemUser = (input: ChannelManagerInboundContextInput): QaAuthUser => ({
  id: SYSTEM_INBOUND_USER_ID,
  name: "Channel Manager Inbound",
  email: "system+cm-inbound@roomix.internal",
  role: "SUPER_ADMIN_ROOMIX",
  securityRole: "SUPER_ADMIN_ROOMIX",
  passwordHash: "",
  tenantId: input.tenantId,
  organizationId: input.organizationId,
  workspaceId: input.workspaceId,
  propertyIds: [input.propertyId],
  activePropertyId: input.propertyId,
  sessionVersion: 0,
});

export const buildChannelManagerInboundContext = (
  input: ChannelManagerInboundContextInput,
): AuthContext => {
  const user = buildSystemUser(input);
  return {
    user,
    actorUserId: SYSTEM_INBOUND_USER_ID,
    tenantId: input.tenantId,
    organizationId: input.organizationId,
    workspaceId: input.workspaceId,
    role: "SUPER_ADMIN_ROOMIX",
    securityRole: "SUPER_ADMIN_ROOMIX",
    permissions: permissionsForRole("SUPER_ADMIN_ROOMIX"),
    allowedPropertyIds: [input.propertyId],
    activePropertyId: input.propertyId,
    canAccessAllProperties: true,
    resolvedPropertyId: input.propertyId,
  };
};
