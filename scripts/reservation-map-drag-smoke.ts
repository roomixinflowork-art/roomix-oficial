import assert from "node:assert/strict";
import {
  dragInvalidMessageCode,
  evaluateMapDragTarget,
  isValidDropTarget,
  type DragSource,
  type DropCandidate,
} from "../src/utils/reservationMapDrag.ts";

const c: Array<[string, () => void]> = [];
const add = (label: string, fn: () => void) => c.push([label, fn]);

const src = (overrides: Partial<DragSource> = {}): DragSource => ({
  reservationId: "res-1",
  propertyId: "prop-A",
  currentRoomId: "room-101",
  startDayIndex: 3,
  endDayIndex: 5, // 2-night stay covers indexes 3,4
  ...overrides,
});

const tgt = (overrides: Partial<DropCandidate> = {}): DropCandidate => ({
  propertyId: "prop-A",
  roomId: "room-202",
  dayIndex: 3,
  ...overrides,
});

add("noop when source or target missing", () => {
  assert.equal(evaluateMapDragTarget(null, tgt()).kind, "noop");
  assert.equal(evaluateMapDragTarget(src(), null).kind, "noop");
});

add("relocate: different room, column inside span", () => {
  const r = evaluateMapDragTarget(src(), tgt({ roomId: "room-202", dayIndex: 3 }));
  assert.equal(r.kind, "relocate");
  if (r.kind === "relocate") assert.equal(r.newRoomId, "room-202");
});

add("relocate: column = endDayIndex - 1 (last column of stay) accepted", () => {
  const r = evaluateMapDragTarget(src({ startDayIndex: 3, endDayIndex: 5 }), tgt({ roomId: "room-202", dayIndex: 4 }));
  assert.equal(r.kind, "relocate");
});

add("invalid-date: drop on column AFTER stay (endDayIndex itself)", () => {
  const r = evaluateMapDragTarget(src({ startDayIndex: 3, endDayIndex: 5 }), tgt({ dayIndex: 5 }));
  assert.equal(r.kind, "invalid-date");
});

add("invalid-date: drop on column BEFORE stay start", () => {
  const r = evaluateMapDragTarget(src({ startDayIndex: 3, endDayIndex: 5 }), tgt({ dayIndex: 2 }));
  assert.equal(r.kind, "invalid-date");
});

add("invalid-date: drop on column far AFTER stay", () => {
  const r = evaluateMapDragTarget(src({ startDayIndex: 3, endDayIndex: 5 }), tgt({ dayIndex: 10 }));
  assert.equal(r.kind, "invalid-date");
});

add("invalid-date: source has endDayIndex <= startDayIndex (corrupt source)", () => {
  const r = evaluateMapDragTarget(src({ startDayIndex: 5, endDayIndex: 5 }), tgt({ dayIndex: 5 }));
  assert.equal(r.kind, "invalid-date");
});

add("invalid-property: target propertyId differs", () => {
  const r = evaluateMapDragTarget(src(), tgt({ propertyId: "prop-B" }));
  assert.equal(r.kind, "invalid-property");
});

add("invalid-property: case-insensitive comparison", () => {
  const r = evaluateMapDragTarget(src({ propertyId: "Prop-A" }), tgt({ propertyId: "PROP-A" }));
  // Same property, different room → relocate
  assert.equal(r.kind, "relocate");
});

add("same-room: dropping on the same room within span", () => {
  const r = evaluateMapDragTarget(src({ currentRoomId: "room-101" }), tgt({ roomId: "room-101", dayIndex: 3 }));
  assert.equal(r.kind, "same-room");
});

add("isValidDropTarget returns true only for relocate", () => {
  assert.equal(isValidDropTarget(src(), tgt({ roomId: "room-202", dayIndex: 3 })), true);
  assert.equal(isValidDropTarget(src(), tgt({ roomId: "room-101", dayIndex: 3 })), false); // same room
  assert.equal(isValidDropTarget(src(), tgt({ dayIndex: 99 })), false); // invalid-date
  assert.equal(isValidDropTarget(src(), tgt({ propertyId: "prop-B" })), false); // cross-property
  assert.equal(isValidDropTarget(null, tgt()), false);
});

add("dragInvalidMessageCode returns the right token", () => {
  assert.equal(dragInvalidMessageCode({ kind: "invalid-date", reason: "DATE_CHANGE_NOT_ALLOWED_VIA_DRAG" }), "MAP_DRAG_DATE_CHANGE_BLOCKED");
  assert.equal(dragInvalidMessageCode({ kind: "invalid-property", reason: "PROPERTY_MISMATCH" }), "MAP_DRAG_PROPERTY_MISMATCH");
  assert.equal(dragInvalidMessageCode({ kind: "relocate", newRoomId: "x" }), null);
  assert.equal(dragInvalidMessageCode({ kind: "same-room", reason: "SAME_ROOM_NO_CHANGE" }), null);
  assert.equal(dragInvalidMessageCode({ kind: "noop" }), null);
});

add("BOUNDARY: 1-night stay (endDayIndex = startDayIndex + 1) accepts only one column", () => {
  const r1 = evaluateMapDragTarget(src({ startDayIndex: 3, endDayIndex: 4 }), tgt({ dayIndex: 3 }));
  assert.equal(r1.kind, "relocate");
  const r2 = evaluateMapDragTarget(src({ startDayIndex: 3, endDayIndex: 4 }), tgt({ dayIndex: 4 }));
  assert.equal(r2.kind, "invalid-date");
});

add("propertyId scope is normalized (trim + lowercase)", () => {
  const r = evaluateMapDragTarget(
    src({ propertyId: " PROP-A " }),
    tgt({ propertyId: "prop-a", roomId: "room-X" }),
  );
  assert.equal(r.kind, "relocate");
});

let failed = 0;
for (const [label, fn] of c) {
  try {
    fn();
    process.stdout.write(`ok  ${label}\n`);
  } catch (error) {
    failed += 1;
    process.stderr.write(`FAIL ${label}\n${(error as Error).stack || error}\n`);
  }
}
if (failed) {
  process.exitCode = 1;
  process.stderr.write(`\nreservation-map-drag-smoke: ${failed} FAILED of ${c.length}\n`);
} else {
  process.stdout.write(`\nreservation-map-drag-smoke: all ${c.length} assertions passed\n`);
}
