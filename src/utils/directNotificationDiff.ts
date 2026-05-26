/**
 * Pure diff helper for the Roomix Direct notification polling loop.
 *
 * Mirrors `selectNewOverbookingNotifications` (overbookingNotificationDiff.ts):
 * given the freshly fetched notifications + the seen-ids set + the active
 * scope, return only the entries that should fire a toast.
 *
 * Rules
 *   - Every notification MUST carry `propertyId`.
 *   - `propertyId` MUST equal `activeScope.propertyId` (defense in depth
 *     against any backend bug that returns cross-property rows).
 *   - When the notification carries `tenantId` / `accountId`, BOTH must
 *     also match (caught by `canDisplayOperationalEvent`).
 *   - ID NOT already in `seenIds`.
 *   - When `firstLoad` is true the diff returns an EMPTY array (seed-only
 *     pass): the loop just records the visible IDs without surprising the
 *     operator with a flood of historical toasts at login or property
 *     switch. The caller still adds those IDs to seen via
 *     `idsForSeeding`.
 *
 * Pure: no React, no DOM, no fetch.
 */
import { canDisplayOperationalEvent, type ActiveScope } from "./notificationScope";

export interface DirectNotifiableEntry {
  id: string;
  propertyId?: string | null;
  tenantId?: string | null;
  accountId?: string | null;
}

export interface DirectNotificationDiffContext {
  seenIds: ReadonlySet<string>;
  activeScope: ActiveScope;
  /** True for the very first poll of a property session. */
  firstLoad: boolean;
}

export interface DirectNotificationDiffResult<T> {
  /** Entries that should fire a toast right now. */
  toToast: T[];
  /** Entries the caller should add to `seenIds` (always all scoped+unseen). */
  idsForSeeding: string[];
}

const norm = (value: unknown): string => {
  if (value === null || value === undefined) return "";
  return String(value).trim().toLowerCase();
};

/**
 * Returns:
 *   - `toToast`: notifications fresh enough to surface as toast.
 *   - `idsForSeeding`: every scoped+unseen id (also includes those in
 *     toToast). Caller adds these to its seen set after the call.
 *
 * On first-load (silent) pass, toToast is empty even when there are unseen
 * ids — but idsForSeeding still lists every scoped+unseen id so the next
 * real poll diff-checks correctly.
 */
export const selectNewDirectNotifications = <T extends DirectNotifiableEntry>(
  notifications: readonly T[],
  ctx: DirectNotificationDiffContext,
): DirectNotificationDiffResult<T> => {
  const toToast: T[] = [];
  const idsForSeeding: string[] = [];
  for (const n of notifications) {
    if (!n || !n.id) continue;
    // Reject if event lacks propertyId — operational events without a
    // scope cannot be displayed inside a property view.
    if (!n.propertyId) continue;
    // Match against active scope; require strict propertyId equality.
    const passes = canDisplayOperationalEvent(
      { propertyId: n.propertyId, tenantId: n.tenantId, accountId: n.accountId },
      ctx.activeScope,
      { requireScope: true },
    );
    if (!passes) continue;
    // Cross-check: even though `canDisplayOperationalEvent` covers it,
    // assert literal match for the propertyId (defense in depth against a
    // future scope-helper refactor).
    if (norm(n.propertyId) !== norm(ctx.activeScope.propertyId)) continue;
    if (ctx.seenIds.has(n.id)) continue;
    idsForSeeding.push(n.id);
    if (!ctx.firstLoad) toToast.push(n);
  }
  return { toToast, idsForSeeding };
};
