import assert from "node:assert/strict";
import {
  createConfiguredGuestReservationStore,
} from "../server/db/guestReservationRepository.ts";
import { createConfiguredInventoryStore } from "../server/db/inventoryRepository.ts";
import type { AuthContext } from "../server/security.ts";

const systemContext: AuthContext = {
  user: {
    id: "system-roomix-manual-payment-expirer",
    name: "Roomix System",
    email: "system@roomix.local",
    role: "SUPER_ADMIN_ROOMIX",
    securityRole: "SUPER_ADMIN_ROOMIX",
    passwordHash: "",
    tenantId: "tenant-roomix-qa",
    organizationId: "org-roomix-qa",
    workspaceId: "workspace-roomix-qa",
    propertyIds: [],
    sessionVersion: 1,
  },
  actorUserId: "system-roomix-manual-payment-expirer",
  tenantId: process.env.ROOMIX_TENANT_ID || "tenant-roomix-qa",
  organizationId: process.env.ROOMIX_ORGANIZATION_ID || "org-roomix-qa",
  workspaceId: process.env.ROOMIX_WORKSPACE_ID || "workspace-roomix-qa",
  role: "SUPER_ADMIN_ROOMIX",
  securityRole: "SUPER_ADMIN_ROOMIX",
  permissions: ["reservations:read", "reservations:write", "inventory:read"],
  allowedPropertyIds: [],
  canAccessAllProperties: true,
};

systemContext.user.tenantId = systemContext.tenantId;
systemContext.user.organizationId = systemContext.organizationId;
systemContext.user.workspaceId = systemContext.workspaceId;

const now = new Date();
const inventoryStore = createConfiguredInventoryStore();
const reservationStore = createConfiguredGuestReservationStore();

try {
  assert(systemContext.canAccessAllProperties, "System expiration context must be scoped as internal.");
  const properties = await inventoryStore.listProperties(systemContext);
  let expiredCount = 0;

  for (const property of properties) {
    const expiredReservations = await reservationStore.findExpiredManualPaymentReservations(
      systemContext,
      property.id,
      now,
    );
    for (const reservation of expiredReservations) {
      await reservationStore.expireManualPaymentReservation(
        systemContext,
        property.id,
        reservation.id,
        systemContext.actorUserId,
        now,
      );
      expiredCount += 1;
    }
  }

  console.log(
    `[manual-payments:expire] expired=${expiredCount} checkedProperties=${properties.length} now=${now.toISOString()}`,
  );
} finally {
  await inventoryStore.close();
  await reservationStore.close();
}
