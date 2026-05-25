import assert from "node:assert/strict";
import { createOverbookingIncidentService } from "../src/services/overbookingIncidentService.ts";

const c: Array<[string, () => void]> = [];
const add = (label: string, fn: () => void) => c.push([label, fn]);

const baseInput = (overrides: Partial<Parameters<ReturnType<typeof createOverbookingIncidentService>["record"]>[0]> = {}) => ({
  tenantId: "tenant-A",
  propertyId: "prop-1",
  roomId: "room-101",
  sourceChannel: "booking" as const,
  checkInDate: "2026-06-10",
  checkOutDate: "2026-06-12",
  externalReservationId: "BK-9001",
  existingReservationId: "res-existing-1",
  ...overrides,
});

add("record creates an incident with open status and computed nights", () => {
  const svc = createOverbookingIncidentService();
  const { incident, created } = svc.record(baseInput());
  assert.equal(created, true);
  assert.equal(incident.status, "open");
  assert.equal(incident.nights, 2);
  assert.equal(incident.severity, "warning");
  assert.equal(incident.sourceChannel, "booking");
  assert.ok(incident.id.startsWith("ovb-"));
});

add("record is idempotent on (tenant, property, channel, externalReservationId)", () => {
  const svc = createOverbookingIncidentService();
  const a = svc.record(baseInput());
  const b = svc.record(baseInput());
  assert.equal(b.created, false);
  assert.equal(b.incident.id, a.incident.id);
  assert.equal(svc.list({ tenantId: "tenant-A", propertyId: "prop-1" }).length, 1);
});

add("idempotency does NOT collide across channels", () => {
  const svc = createOverbookingIncidentService();
  svc.record(baseInput({ sourceChannel: "booking" }));
  svc.record(baseInput({ sourceChannel: "airbnb" }));
  assert.equal(svc.list({ tenantId: "tenant-A", propertyId: "prop-1" }).length, 2);
});

add("incidents WITHOUT externalReservationId are NOT deduplicated", () => {
  const svc = createOverbookingIncidentService();
  svc.record(baseInput({ externalReservationId: null }));
  svc.record(baseInput({ externalReservationId: null }));
  assert.equal(svc.list({ tenantId: "tenant-A", propertyId: "prop-1" }).length, 2);
});

add("list returns only the requested property scope (tenant isolation)", () => {
  const svc = createOverbookingIncidentService();
  svc.record(baseInput({ tenantId: "tenant-A", propertyId: "prop-1", externalReservationId: "K1" }));
  svc.record(baseInput({ tenantId: "tenant-A", propertyId: "prop-2", externalReservationId: "K2" }));
  svc.record(baseInput({ tenantId: "tenant-B", propertyId: "prop-1", externalReservationId: "K3" }));

  const aProp1 = svc.list({ tenantId: "tenant-A", propertyId: "prop-1" });
  assert.equal(aProp1.length, 1);
  assert.equal(aProp1[0].externalReservationId, "K1");

  const aProp2 = svc.list({ tenantId: "tenant-A", propertyId: "prop-2" });
  assert.equal(aProp2.length, 1);
  assert.equal(aProp2[0].externalReservationId, "K2");

  const bProp1 = svc.list({ tenantId: "tenant-B", propertyId: "prop-1" });
  assert.equal(bProp1.length, 1);
  assert.equal(bProp1[0].externalReservationId, "K3");
});

add("get returns null when the id belongs to a different tenant (no cross-leak)", () => {
  const svc = createOverbookingIncidentService();
  const { incident } = svc.record(baseInput({ tenantId: "tenant-A", externalReservationId: "X1" }));
  const stolen = svc.get({ tenantId: "tenant-B", propertyId: "prop-1" }, incident.id);
  assert.equal(stolen, null);
});

add("get returns null when the id belongs to a different property (no cross-leak)", () => {
  const svc = createOverbookingIncidentService();
  const { incident } = svc.record(baseInput({ propertyId: "prop-1", externalReservationId: "X1" }));
  const stolen = svc.get({ tenantId: "tenant-A", propertyId: "prop-2" }, incident.id);
  assert.equal(stolen, null);
});

add("resolve transitions to resolved + records resolutionType + timestamp", () => {
  const svc = createOverbookingIncidentService();
  const { incident } = svc.record(baseInput());
  const out = svc.resolve(
    { tenantId: "tenant-A", propertyId: "prop-1" },
    incident.id,
    { resolutionType: "relocated", notes: "Moved to Quarto 202" },
  );
  assert.ok(out);
  assert.equal(out!.status, "resolved");
  assert.equal(out!.resolutionType, "relocated");
  assert.equal(out!.notes, "Moved to Quarto 202");
  assert.ok(out!.resolvedAt);
});

add("resolve with type=ignored sets status=ignored", () => {
  const svc = createOverbookingIncidentService();
  const { incident } = svc.record(baseInput());
  const out = svc.resolve(
    { tenantId: "tenant-A", propertyId: "prop-1" },
    incident.id,
    { resolutionType: "ignored", notes: "Duplicate event" },
  );
  assert.equal(out!.status, "ignored");
});

add("resolve fails silently for cross-tenant attempts", () => {
  const svc = createOverbookingIncidentService();
  const { incident } = svc.record(baseInput());
  const out = svc.resolve(
    { tenantId: "tenant-OTHER", propertyId: "prop-1" },
    incident.id,
    { resolutionType: "relocated" },
  );
  assert.equal(out, null);
  // and incident remains open
  const intact = svc.get({ tenantId: "tenant-A", propertyId: "prop-1" }, incident.id);
  assert.equal(intact!.status, "open");
});

add("countOpen ignores resolved/ignored incidents", () => {
  const svc = createOverbookingIncidentService();
  svc.record(baseInput({ externalReservationId: "K1" }));
  const { incident: keep } = svc.record(baseInput({ externalReservationId: "K2" }));
  svc.resolve({ tenantId: "tenant-A", propertyId: "prop-1" }, keep.id, { resolutionType: "relocated" });
  assert.equal(svc.countOpen({ tenantId: "tenant-A", propertyId: "prop-1" }), 1);
});

add("validate rejects bad input (missing required fields)", () => {
  const svc = createOverbookingIncidentService();
  assert.throws(() => svc.record({ ...baseInput(), tenantId: "" } as never), /TENANT/);
  assert.throws(() => svc.record({ ...baseInput(), propertyId: "" } as never), /PROPERTY/);
  assert.throws(() => svc.record({ ...baseInput(), roomId: "" } as never), /ROOM/);
  assert.throws(() => svc.record({ ...baseInput(), checkInDate: "2026-06-12", checkOutDate: "2026-06-12" } as never), /DATES/);
});

add("list filtered by status returns the right subset", () => {
  const svc = createOverbookingIncidentService();
  const { incident: a } = svc.record(baseInput({ externalReservationId: "K1" }));
  svc.record(baseInput({ externalReservationId: "K2" }));
  svc.resolve({ tenantId: "tenant-A", propertyId: "prop-1" }, a.id, { resolutionType: "relocated" });
  const open = svc.list({ tenantId: "tenant-A", propertyId: "prop-1", status: "open" });
  const resolved = svc.list({ tenantId: "tenant-A", propertyId: "prop-1", status: "resolved" });
  assert.equal(open.length, 1);
  assert.equal(resolved.length, 1);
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
  process.stderr.write(`\noverbooking-incident-smoke: ${failed} FAILED of ${c.length}\n`);
} else {
  process.stdout.write(`\noverbooking-incident-smoke: all ${c.length} assertions passed\n`);
}
