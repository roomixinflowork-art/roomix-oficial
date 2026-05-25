/**
 * Pure conflict detection helper for reservation/block date ranges.
 *
 * Mirrors the backend rule already enforced in
 * `server/db/guestReservationRepository.ts::ensureNoReservationConflict`
 * (SQLite line ~747, Postgres line ~1186). Two reservations conflict when:
 *
 *   1. Same tenantId (when both sides carry it)
 *   2. Same propertyId
 *   3. Same roomId
 *   4. Compatible bedId (NULL/NULL, NULL/x, x/NULL all conflict; x/y where x!==y does not)
 *   5. Both have an "active" status (see ACTIVE_STATUSES below)
 *   6. Date ranges overlap with check-out EXCLUSIVE:
 *        existing.checkInDate <  incoming.checkOutDate
 *        AND
 *        existing.checkOutDate > incoming.checkInDate
 *
 * Example boundary case (NOT a conflict):
 *   A: 10/06 -> 12/06   B: 12/06 -> 14/06    → B starts on A's check-out day → allowed
 *
 * Example boundary case (IS a conflict):
 *   A: 10/06 -> 12/06   C: 11/06 -> 13/06    → strict overlap → blocked
 *
 * This helper is FRONTEND-FIRST: it lets the UI pre-warn the user before
 * submitting (better UX than the backend 409 round-trip). The backend remains
 * the source of truth — if the client-side check is bypassed, the server still
 * rejects with code RESERVATION_DATE_CONFLICT.
 *
 * Pure module: no React, no DOM, no fetch.
 */

export type ReservationConflictStatus =
  | "pending"
  | "confirmed"
  | "pre_checkin"
  | "checked_in"
  | "in_stay"
  | "blocked"
  // Statuses that do NOT block availability — included for the type union but
  // ignored by the overlap rule.
  | "checked_out"
  | "cancelled"
  | "no_show"
  | "draft"
  | "rejected"
  | "expired";

export interface ReservationConflictCandidate {
  id?: string | null;
  tenantId?: string | null;
  propertyId: string;
  roomId: string;
  bedId?: string | null;
  checkInDate: string; // ISO YYYY-MM-DD
  checkOutDate: string; // ISO YYYY-MM-DD, exclusive
  status: ReservationConflictStatus;
  deletedAt?: string | null;
}

export interface ReservationConflictHit {
  conflict: true;
  conflictingId: string;
  conflictingStatus: ReservationConflictStatus;
  conflictingPeriod: { checkInDate: string; checkOutDate: string };
  reason: "overlap";
}

export interface ReservationConflictNone {
  conflict: false;
}

export type ReservationConflictResult =
  | ReservationConflictHit
  | ReservationConflictNone;

/**
 * Statuses that hold inventory and therefore participate in conflict detection.
 *
 * Kept in sync with `blockingReservationStatuses` in
 * `server/db/guestReservationRepository.ts`.
 */
export const ACTIVE_RESERVATION_STATUSES: ReadonlySet<ReservationConflictStatus> =
  new Set(["pending", "confirmed", "pre_checkin", "checked_in", "in_stay", "blocked"]);

const norm = (value: unknown): string => {
  if (value === null || value === undefined) return "";
  return String(value).trim().toLowerCase();
};

const dateKey = (value: string): string => String(value).slice(0, 10);

const isActive = (status: ReservationConflictStatus | string): boolean =>
  ACTIVE_RESERVATION_STATUSES.has(status as ReservationConflictStatus);

const bedsCompatible = (a: string | null | undefined, b: string | null | undefined): boolean => {
  // NULL means "whole room". If either side is whole-room, the other always conflicts.
  // Two named beds conflict only when they are the same.
  const na = norm(a);
  const nb = norm(b);
  if (!na || !nb) return true;
  return na === nb;
};

const sameTenant = (
  a: ReservationConflictCandidate,
  b: ReservationConflictCandidate,
): boolean => {
  const ta = norm(a.tenantId);
  const tb = norm(b.tenantId);
  if (!ta || !tb) return true; // tenant not carried → trust property scope
  return ta === tb;
};

/**
 * Returns the first conflicting reservation found, or { conflict: false }.
 *
 * `existing` is a list of reservations the UI already loaded for the property
 * (the map already has these in memory, so detection is O(n) and free).
 * Pass `exceptId` when validating an edit — it lets the current reservation
 * skip its own row.
 */
export const detectReservationConflict = (
  existing: readonly ReservationConflictCandidate[],
  incoming: ReservationConflictCandidate,
  exceptId?: string | null,
): ReservationConflictResult => {
  if (!incoming) return { conflict: false };
  if (!isActive(incoming.status)) return { conflict: false };
  const inProp = norm(incoming.propertyId);
  const inRoom = norm(incoming.roomId);
  if (!inProp || !inRoom) return { conflict: false };
  const inStart = dateKey(incoming.checkInDate);
  const inEnd = dateKey(incoming.checkOutDate);
  if (!inStart || !inEnd || inStart >= inEnd) return { conflict: false };
  const skipId = exceptId ? norm(exceptId) : null;

  for (const row of existing) {
    if (!row) continue;
    if (row.deletedAt) continue;
    if (!isActive(row.status)) continue;
    if (skipId && norm(row.id) === skipId) continue;
    if (norm(row.propertyId) !== inProp) continue;
    if (norm(row.roomId) !== inRoom) continue;
    if (!sameTenant(row, incoming)) continue;
    if (!bedsCompatible(row.bedId, incoming.bedId)) continue;
    const exStart = dateKey(row.checkInDate);
    const exEnd = dateKey(row.checkOutDate);
    if (!exStart || !exEnd) continue;
    // Overlap with check-out exclusive:
    //   existing.start < incoming.end AND existing.end > incoming.start
    if (exStart < inEnd && exEnd > inStart) {
      return {
        conflict: true,
        conflictingId: String(row.id ?? ""),
        conflictingStatus: row.status,
        conflictingPeriod: { checkInDate: exStart, checkOutDate: exEnd },
        reason: "overlap",
      };
    }
  }
  return { conflict: false };
};

/**
 * Convenience: localized message key for a conflict result. The caller pairs
 * this with their i18n dictionary. The existing key `reservation.backendConflict`
 * is already used by the backend 409 handler in App.tsx — we reuse it here so
 * the UX message is consistent whether the rejection comes from local pre-check
 * or backend.
 */
export const RESERVATION_CONFLICT_I18N_KEY = "reservation.backendConflict";
