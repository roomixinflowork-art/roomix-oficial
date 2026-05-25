/**
 * Pure diff helper for the overbooking polling loop in App.tsx.
 *
 * Given the latest poll result + the set of incident IDs already seen, return
 * the ones the operator should be notified about ("first sight" diff). The
 * caller is expected to mutate the seen set with the returned ids after
 * showing the toast.
 *
 * Filter rules (all must pass):
 *   - status === "open"
 *   - id NOT in seenIds
 *   - the event scope passes canDisplayOperationalEvent against the active
 *     property scope (defense in depth — the API is already property-scoped,
 *     but races during property switch could surface a wrong record before
 *     the unmount reset fires).
 *
 * Idempotency:
 *   - replay/idempotent backend creates re-deliver the same id; the seen set
 *     short-circuits the toast.
 *   - cross-property events that pass an authorized poll are dropped here
 *     (e.g., during a property switch).
 *   - resolved / ignored events are never re-toasted.
 *
 * Pure module: no React, no DOM, no fetch.
 */
import { canDisplayOperationalEvent, type ActiveScope } from "./notificationScope";

export interface OverbookingNotifiableIncident {
  id: string;
  status: "open" | "resolved" | "ignored";
  propertyId?: string | null;
  tenantId?: string | null;
  accountId?: string | null;
}

export interface OverbookingNotificationContext {
  /** IDs the operator has already been notified about. */
  seenIds: ReadonlySet<string>;
  /** Active property/tenant scope. Cross-scope incidents are dropped. */
  activeScope: ActiveScope;
}

/**
 * Returns the subset of `incidents` that should fire a fresh toast.
 * Caller must add the returned ids to its seen set after notifying.
 */
export const selectNewOverbookingNotifications = <T extends OverbookingNotifiableIncident>(
  incidents: readonly T[],
  ctx: OverbookingNotificationContext,
): T[] => {
  const out: T[] = [];
  for (const inc of incidents) {
    if (!inc) continue;
    if (inc.status !== "open") continue;
    if (ctx.seenIds.has(inc.id)) continue;
    const passes = canDisplayOperationalEvent(
      { propertyId: inc.propertyId, tenantId: inc.tenantId, accountId: inc.accountId },
      ctx.activeScope,
    );
    if (!passes) continue;
    out.push(inc);
  }
  return out;
};
