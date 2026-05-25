import assert from "node:assert/strict";
import {
  selectNewOverbookingNotifications,
  type OverbookingNotifiableIncident,
} from "../src/utils/overbookingNotificationDiff.ts";

const c: Array<[string, () => void]> = [];
const add = (label: string, fn: () => void) => c.push([label, fn]);

const ACTIVE = { propertyId: "prop-A", tenantId: "tenant-1", accountId: "acc-1" };

const mk = (overrides: Partial<OverbookingNotifiableIncident> = {}): OverbookingNotifiableIncident => ({
  id: "ovb-1",
  status: "open",
  propertyId: "prop-A",
  tenantId: "tenant-1",
  accountId: "acc-1",
  ...overrides,
});

add("first sight of an open incident is selected for notification", () => {
  const out = selectNewOverbookingNotifications([mk()], { seenIds: new Set(), activeScope: ACTIVE });
  assert.equal(out.length, 1);
  assert.equal(out[0].id, "ovb-1");
});

add("id already in seenIds is NOT selected (idempotency)", () => {
  const out = selectNewOverbookingNotifications([mk()], {
    seenIds: new Set(["ovb-1"]),
    activeScope: ACTIVE,
  });
  assert.equal(out.length, 0);
});

add("resolved incident is NOT selected even if unseen", () => {
  const out = selectNewOverbookingNotifications([mk({ id: "ovb-2", status: "resolved" })], {
    seenIds: new Set(),
    activeScope: ACTIVE,
  });
  assert.equal(out.length, 0);
});

add("ignored incident is NOT selected even if unseen", () => {
  const out = selectNewOverbookingNotifications([mk({ id: "ovb-3", status: "ignored" })], {
    seenIds: new Set(),
    activeScope: ACTIVE,
  });
  assert.equal(out.length, 0);
});

add("incident from a different property is DROPPED (no cross-property leak)", () => {
  const out = selectNewOverbookingNotifications([mk({ id: "ovb-4", propertyId: "prop-B" })], {
    seenIds: new Set(),
    activeScope: ACTIVE,
  });
  assert.equal(out.length, 0);
});

add("incident from a different tenant is DROPPED (no cross-tenant leak)", () => {
  const out = selectNewOverbookingNotifications([mk({ id: "ovb-5", tenantId: "tenant-9" })], {
    seenIds: new Set(),
    activeScope: ACTIVE,
  });
  assert.equal(out.length, 0);
});

add("mixed batch: only new open scoped incidents come back", () => {
  const seen = new Set<string>(["ovb-A"]);
  const out = selectNewOverbookingNotifications(
    [
      mk({ id: "ovb-A" }),                              // already seen
      mk({ id: "ovb-B", status: "resolved" }),          // resolved
      mk({ id: "ovb-C" }),                              // NEW + open + scoped
      mk({ id: "ovb-D", propertyId: "prop-B" }),        // wrong property
      mk({ id: "ovb-E", tenantId: "tenant-9" }),        // wrong tenant
      mk({ id: "ovb-F" }),                              // NEW + open + scoped
    ],
    { seenIds: seen, activeScope: ACTIVE },
  );
  assert.equal(out.length, 2);
  assert.deepEqual(out.map((o) => o.id).sort(), ["ovb-C", "ovb-F"]);
});

add("empty incident array returns empty array", () => {
  const out = selectNewOverbookingNotifications([], { seenIds: new Set(), activeScope: ACTIVE });
  assert.equal(out.length, 0);
});

add("null incident in list is skipped, not crashed", () => {
  const out = selectNewOverbookingNotifications(
    [null as unknown as OverbookingNotifiableIncident, mk({ id: "ovb-7" })],
    { seenIds: new Set(), activeScope: ACTIVE },
  );
  assert.equal(out.length, 1);
  assert.equal(out[0].id, "ovb-7");
});

add("seenIds is consulted exactly — substring/prefix do not match", () => {
  const out = selectNewOverbookingNotifications([mk({ id: "ovb-prefix-thing" })], {
    seenIds: new Set(["ovb-prefix"]),
    activeScope: ACTIVE,
  });
  assert.equal(out.length, 1);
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
  process.stderr.write(`\noverbooking-notification-smoke: ${failed} FAILED of ${c.length}\n`);
} else {
  process.stdout.write(`\noverbooking-notification-smoke: all ${c.length} assertions passed\n`);
}
