/**
 * Pure helpers for the Reservation Map V2 drag-to-relocate flow.
 *
 * The map allows the operator to drag a reservation VERTICALLY (to another
 * room) keeping the EXACT same check-in/check-out dates. Dragging
 * HORIZONTALLY (to another date) is forbidden — date changes must go
 * through "Alterar datas" inside the reservation.
 *
 * This module isolates the decision logic from React/DOM so it can be
 * unit-tested deterministically.
 *
 * Pure: no React, no DOM, no fetch.
 */

export interface DragSource {
  /** Reservation id being dragged. */
  reservationId: string;
  propertyId: string;
  currentRoomId: string;
  /** Column index where the reservation starts in the visible grid. */
  startDayIndex: number;
  /** Column index where the reservation ends (exclusive — matches Roomix convention). */
  endDayIndex: number;
}

export interface DropCandidate {
  propertyId: string;
  roomId: string;
  /** Column index of the cell the cursor is currently over. */
  dayIndex: number;
}

export type DragEvaluation =
  | { kind: "noop" }
  | { kind: "invalid-property"; reason: "PROPERTY_MISMATCH" }
  | { kind: "invalid-date"; reason: "DATE_CHANGE_NOT_ALLOWED_VIA_DRAG" }
  | { kind: "same-room"; reason: "SAME_ROOM_NO_CHANGE" }
  | { kind: "relocate"; newRoomId: string };

const norm = (value: unknown): string => {
  if (value === null || value === undefined) return "";
  return String(value).trim().toLowerCase();
};

/**
 * Decide what a candidate drop means relative to the source reservation.
 *
 * Decision tree:
 *   1. Cross-property drop → "invalid-property" (NEVER allowed even by
 *      super-admin; the map is property-scoped).
 *   2. Cursor column is NOT inside the reservation's date span
 *      [startDayIndex, endDayIndex) → "invalid-date". The relocate must
 *      keep the exact same date range; drops that land on a different
 *      column are interpreted as a date-shift attempt and refused.
 *   3. Same room AND same column → "same-room" (no-op confirmation).
 *   4. Different room AND date span preserved → "relocate".
 *
 * The "invalid-date" rule uses startDayIndex inclusive / endDayIndex
 * EXCLUSIVE to match the Roomix check-out-exclusive convention. So a 2-night
 * stay starting on column 3 occupies indexes 3,4 and accepts drops on either
 * column 3 or column 4 (both belong to the stay) — that is the same date
 * range. A drop on column 2 or 5 changes the date span and is refused.
 */
export const evaluateMapDragTarget = (
  source: DragSource | null | undefined,
  target: DropCandidate | null | undefined,
): DragEvaluation => {
  if (!source || !target) return { kind: "noop" };
  if (norm(source.propertyId) !== norm(target.propertyId)) {
    return { kind: "invalid-property", reason: "PROPERTY_MISMATCH" };
  }
  // Column outside the source's date span → date-change attempt.
  if (
    !Number.isFinite(source.startDayIndex) ||
    !Number.isFinite(source.endDayIndex) ||
    source.endDayIndex <= source.startDayIndex
  ) {
    return { kind: "invalid-date", reason: "DATE_CHANGE_NOT_ALLOWED_VIA_DRAG" };
  }
  if (
    !Number.isFinite(target.dayIndex) ||
    target.dayIndex < source.startDayIndex ||
    target.dayIndex >= source.endDayIndex
  ) {
    return { kind: "invalid-date", reason: "DATE_CHANGE_NOT_ALLOWED_VIA_DRAG" };
  }
  if (norm(source.currentRoomId) === norm(target.roomId)) {
    return { kind: "same-room", reason: "SAME_ROOM_NO_CHANGE" };
  }
  return { kind: "relocate", newRoomId: String(target.roomId).trim() };
};

/**
 * Convenience: returns true when a drop on `target` would be ACCEPTED.
 * Use to drive the green/red cell highlight while the drag is in flight.
 */
export const isValidDropTarget = (
  source: DragSource | null | undefined,
  target: DropCandidate | null | undefined,
): boolean => {
  const result = evaluateMapDragTarget(source, target);
  return result.kind === "relocate";
};

/**
 * Convenience: human-facing message code for the invalid case the UI
 * surfaces to the operator. The actual text comes from the i18n dict in
 * App.tsx; this only emits the stable token.
 */
export const dragInvalidMessageCode = (
  evaluation: DragEvaluation,
): "MAP_DRAG_DATE_CHANGE_BLOCKED" | "MAP_DRAG_PROPERTY_MISMATCH" | null => {
  if (evaluation.kind === "invalid-date") return "MAP_DRAG_DATE_CHANGE_BLOCKED";
  if (evaluation.kind === "invalid-property") return "MAP_DRAG_PROPERTY_MISMATCH";
  return null;
};
