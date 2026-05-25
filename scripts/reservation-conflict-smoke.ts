import assert from "node:assert/strict";
import {
  ACTIVE_RESERVATION_STATUSES,
  detectReservationConflict,
  type ReservationConflictCandidate,
} from "../src/utils/reservationConflict.ts";

const c: Array<[string, () => void]> = [];
const add = (label: string, fn: () => void) => c.push([label, fn]);

const mk = (overrides: Partial<ReservationConflictCandidate> = {}): ReservationConflictCandidate => ({
  id: "res-1",
  tenantId: "tenant-A",
  propertyId: "prop-A",
  roomId: "room-1",
  bedId: null,
  checkInDate: "2026-06-10",
  checkOutDate: "2026-06-12",
  status: "confirmed",
  deletedAt: null,
  ...overrides,
});

add("ACTIVE_RESERVATION_STATUSES matches the backend list", () => {
  const expected = ["pending", "confirmed", "pre_checkin", "checked_in", "in_stay", "blocked"];
  for (const s of expected) {
    assert.ok(ACTIVE_RESERVATION_STATUSES.has(s as never), `expected "${s}" to be active`);
  }
  assert.equal(ACTIVE_RESERVATION_STATUSES.size, expected.length);
});

add("no conflict on empty list", () => {
  const r = detectReservationConflict([], mk());
  assert.equal(r.conflict, false);
});

add("partial overlap conflicts (start mid-existing)", () => {
  const existing = [mk({ id: "ex-1", checkInDate: "2026-06-10", checkOutDate: "2026-06-12" })];
  const incoming = mk({ id: "new", checkInDate: "2026-06-11", checkOutDate: "2026-06-13" });
  const r = detectReservationConflict(existing, incoming);
  assert.equal(r.conflict, true);
  if (r.conflict) assert.equal(r.conflictingId, "ex-1");
});

add("identical period conflicts", () => {
  const existing = [mk({ id: "ex-1" })];
  const incoming = mk({ id: "new" });
  const r = detectReservationConflict(existing, incoming);
  assert.equal(r.conflict, true);
});

add("BOUNDARY: check-out same day as next check-in does NOT conflict", () => {
  const existing = [mk({ id: "ex-1", checkInDate: "2026-06-10", checkOutDate: "2026-06-12" })];
  const incoming = mk({ id: "new", checkInDate: "2026-06-12", checkOutDate: "2026-06-14" });
  const r = detectReservationConflict(existing, incoming);
  assert.equal(r.conflict, false);
});

add("BOUNDARY: incoming ends exactly when existing begins → no conflict", () => {
  const existing = [mk({ id: "ex-1", checkInDate: "2026-06-12", checkOutDate: "2026-06-14" })];
  const incoming = mk({ id: "new", checkInDate: "2026-06-10", checkOutDate: "2026-06-12" });
  const r = detectReservationConflict(existing, incoming);
  assert.equal(r.conflict, false);
});

add("envelope conflicts (existing fully inside incoming)", () => {
  const existing = [mk({ id: "ex-1", checkInDate: "2026-06-11", checkOutDate: "2026-06-12" })];
  const incoming = mk({ id: "new", checkInDate: "2026-06-10", checkOutDate: "2026-06-14" });
  const r = detectReservationConflict(existing, incoming);
  assert.equal(r.conflict, true);
});

add("cancelled existing does NOT conflict", () => {
  const existing = [mk({ id: "ex-1", status: "cancelled" })];
  const incoming = mk({ id: "new" });
  const r = detectReservationConflict(existing, incoming);
  assert.equal(r.conflict, false);
});

add("no_show existing does NOT conflict", () => {
  const existing = [mk({ id: "ex-1", status: "no_show" })];
  const incoming = mk({ id: "new" });
  const r = detectReservationConflict(existing, incoming);
  assert.equal(r.conflict, false);
});

add("checked_out existing does NOT conflict", () => {
  const existing = [mk({ id: "ex-1", status: "checked_out" })];
  const incoming = mk({ id: "new" });
  const r = detectReservationConflict(existing, incoming);
  assert.equal(r.conflict, false);
});

add("blocked existing DOES conflict with reservation", () => {
  const existing = [mk({ id: "ex-1", status: "blocked" })];
  const incoming = mk({ id: "new", status: "confirmed" });
  const r = detectReservationConflict(existing, incoming);
  assert.equal(r.conflict, true);
});

add("blocked incoming DOES conflict with reservation", () => {
  const existing = [mk({ id: "ex-1", status: "confirmed" })];
  const incoming = mk({ id: "new", status: "blocked" });
  const r = detectReservationConflict(existing, incoming);
  assert.equal(r.conflict, true);
});

add("pending existing conflicts (holds inventory)", () => {
  const existing = [mk({ id: "ex-1", status: "pending" })];
  const incoming = mk({ id: "new", status: "confirmed" });
  const r = detectReservationConflict(existing, incoming);
  assert.equal(r.conflict, true);
});

add("different room does NOT conflict", () => {
  const existing = [mk({ id: "ex-1", roomId: "room-1" })];
  const incoming = mk({ id: "new", roomId: "room-2" });
  const r = detectReservationConflict(existing, incoming);
  assert.equal(r.conflict, false);
});

add("different property does NOT conflict", () => {
  const existing = [mk({ id: "ex-1", propertyId: "prop-A" })];
  const incoming = mk({ id: "new", propertyId: "prop-B" });
  const r = detectReservationConflict(existing, incoming);
  assert.equal(r.conflict, false);
});

add("different tenant (same property/room) does NOT conflict", () => {
  const existing = [mk({ id: "ex-1", tenantId: "tenant-X" })];
  const incoming = mk({ id: "new", tenantId: "tenant-Y" });
  const r = detectReservationConflict(existing, incoming);
  assert.equal(r.conflict, false);
});

add("exceptId skips the matching row (update flow)", () => {
  const existing = [mk({ id: "ex-1", checkInDate: "2026-06-10", checkOutDate: "2026-06-12" })];
  const incoming = mk({ id: "ex-1", checkInDate: "2026-06-10", checkOutDate: "2026-06-12" });
  const r = detectReservationConflict(existing, incoming, "ex-1");
  assert.equal(r.conflict, false);
});

add("soft-deleted existing does NOT conflict", () => {
  const existing = [mk({ id: "ex-1", deletedAt: "2026-05-01T00:00:00Z" })];
  const incoming = mk({ id: "new" });
  const r = detectReservationConflict(existing, incoming);
  assert.equal(r.conflict, false);
});

add("same bed conflicts; different bed does not", () => {
  const a = mk({ id: "ex-1", bedId: "bed-A" });
  const b = mk({ id: "new", bedId: "bed-B" });
  assert.equal(detectReservationConflict([a], b).conflict, false);
  const c2 = mk({ id: "new", bedId: "bed-A" });
  assert.equal(detectReservationConflict([a], c2).conflict, true);
});

add("whole-room (NULL bed) conflicts with bed-specific reservation", () => {
  const wholeRoom = mk({ id: "ex-1", bedId: null });
  const bedSpecific = mk({ id: "new", bedId: "bed-A" });
  assert.equal(detectReservationConflict([wholeRoom], bedSpecific).conflict, true);
  assert.equal(detectReservationConflict([bedSpecific], wholeRoom).conflict, true);
});

add("invalid input (incoming start >= end) returns no conflict", () => {
  const existing = [mk({ id: "ex-1" })];
  const incoming = mk({ id: "new", checkInDate: "2026-06-12", checkOutDate: "2026-06-12" });
  const r = detectReservationConflict(existing, incoming);
  assert.equal(r.conflict, false);
});

add("returns conflicting period in hit payload", () => {
  const existing = [
    mk({ id: "ex-1", checkInDate: "2026-06-10", checkOutDate: "2026-06-12" }),
  ];
  const incoming = mk({ id: "new", checkInDate: "2026-06-11", checkOutDate: "2026-06-13" });
  const r = detectReservationConflict(existing, incoming);
  assert.equal(r.conflict, true);
  if (r.conflict) {
    assert.deepEqual(r.conflictingPeriod, {
      checkInDate: "2026-06-10",
      checkOutDate: "2026-06-12",
    });
    assert.equal(r.reason, "overlap");
  }
});

add("returns first hit, not all hits (caller can iterate if needed)", () => {
  const existing = [
    mk({ id: "ex-1", checkInDate: "2026-06-10", checkOutDate: "2026-06-12" }),
    mk({ id: "ex-2", checkInDate: "2026-06-11", checkOutDate: "2026-06-13" }),
  ];
  const incoming = mk({ id: "new", checkInDate: "2026-06-10", checkOutDate: "2026-06-13" });
  const r = detectReservationConflict(existing, incoming);
  assert.equal(r.conflict, true);
  if (r.conflict) assert.equal(r.conflictingId, "ex-1");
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
  process.stderr.write(`\nreservation-conflict-smoke: ${failed} FAILED of ${c.length}\n`);
} else {
  process.stdout.write(`\nreservation-conflict-smoke: all ${c.length} assertions passed\n`);
}
