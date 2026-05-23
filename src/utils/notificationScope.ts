/**
 * Operational notification scoping guard.
 *
 * Every notification rendered in the Roomix UI must belong to the currently
 * active property/tenant — otherwise we leak data from Property A into the
 * sidebar of Property B. The frontend used to accept any event the toast
 * helper received; now it routes through `canDisplayOperationalEvent` and
 * silently drops anything that does not match the active scope.
 *
 * Pure module (no React, no DOM, no fetch) so it can be unit-tested.
 */

export interface OperationalEventScope {
  propertyId?: string | null;
  tenantId?: string | null;
  accountId?: string | null;
}

export interface ActiveScope {
  propertyId?: string | null;
  tenantId?: string | null;
  accountId?: string | null;
}

const norm = (value: unknown): string => {
  if (value === null || value === undefined) return "";
  return String(value).trim().toLowerCase();
};

/**
 * Returns true when the given event is safe to display under `active`.
 *
 * Decision matrix:
 *  - Event WITHOUT scope (no propertyId/tenantId/accountId):
 *      → allowed only when `requireScope === false`. These are typically
 *        local UI confirmations the current screen produced ("Salvo com
 *        sucesso"). They are inherently scoped to the active context.
 *  - Event WITH propertyId:
 *      → must match active.propertyId. Otherwise dropped.
 *  - Event WITH tenantId (and no propertyId, e.g. tenant-wide alerts):
 *      → must match active.tenantId.
 *  - Event WITH accountId (and no propertyId/tenantId):
 *      → must match active.accountId.
 */
export const canDisplayOperationalEvent = (
  event: OperationalEventScope | null | undefined,
  active: ActiveScope | null | undefined,
  options: { requireScope?: boolean } = {},
): boolean => {
  const requireScope = options.requireScope ?? false;
  if (!event) return false;
  if (!active) return false;
  const eventProp = norm(event.propertyId);
  const eventTenant = norm(event.tenantId);
  const eventAccount = norm(event.accountId);
  const activeProp = norm(active.propertyId);
  const activeTenant = norm(active.tenantId);
  const activeAccount = norm(active.accountId);

  // When the event carries both propertyId and tenantId, BOTH must match.
  // This catches the "propertyId collision across tenants" attack/bug.
  if (eventProp && eventTenant) {
    if (!activeProp || eventProp !== activeProp) return false;
    if (!activeTenant || eventTenant !== activeTenant) return false;
    if (eventAccount && activeAccount && eventAccount !== activeAccount) return false;
    return true;
  }
  // Only propertyId present on the event.
  if (eventProp) {
    if (!activeProp) return false;
    return eventProp === activeProp;
  }
  // Only tenantId (tenant-wide event).
  if (eventTenant) {
    if (!activeTenant) return false;
    if (eventTenant !== activeTenant) return false;
    if (eventAccount && activeAccount && eventAccount !== activeAccount) return false;
    return true;
  }
  // Only accountId.
  if (eventAccount) {
    if (!activeAccount) return false;
    return eventAccount === activeAccount;
  }
  // Event carries no scope at all → local UI confirmation. Allowed by default
  // (the screen that produced it is already scoped to active context). Pass
  // requireScope=true if you want to drop these too.
  return !requireScope;
};
