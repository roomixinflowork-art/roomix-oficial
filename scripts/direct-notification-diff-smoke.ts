import assert from "node:assert/strict";
import {
  selectNewDirectNotifications,
  type DirectNotifiableEntry,
} from "../src/utils/directNotificationDiff.ts";

const c: Array<[string, () => void]> = [];
const add = (label: string, fn: () => void) => c.push([label, fn]);

const ACTIVE = { propertyId: "prop-A", tenantId: "tenant-1", accountId: "acc-1" };

const mk = (overrides: Partial<DirectNotifiableEntry> = {}): DirectNotifiableEntry => ({
  id: "note-1",
  propertyId: "prop-A",
  tenantId: "tenant-1",
  accountId: "acc-1",
  ...overrides,
});

add("FIRST LOAD: unseen scoped notification is NOT toasted (silent seed)", () => {
  const out = selectNewDirectNotifications([mk()], {
    seenIds: new Set(),
    activeScope: ACTIVE,
    firstLoad: true,
  });
  assert.equal(out.toToast.length, 0, "first load must never toast");
  assert.deepEqual(out.idsForSeeding, ["note-1"], "but seed the id");
});

add("subsequent load: unseen scoped notification IS toasted", () => {
  const out = selectNewDirectNotifications([mk()], {
    seenIds: new Set(),
    activeScope: ACTIVE,
    firstLoad: false,
  });
  assert.equal(out.toToast.length, 1);
  assert.equal(out.toToast[0].id, "note-1");
});

add("seen id is NEVER toasted, not seeded again", () => {
  const out = selectNewDirectNotifications([mk()], {
    seenIds: new Set(["note-1"]),
    activeScope: ACTIVE,
    firstLoad: false,
  });
  assert.equal(out.toToast.length, 0);
  assert.equal(out.idsForSeeding.length, 0);
});

add("notification from a different property is DROPPED (cross-property)", () => {
  const out = selectNewDirectNotifications([mk({ propertyId: "prop-B" })], {
    seenIds: new Set(),
    activeScope: ACTIVE,
    firstLoad: false,
  });
  assert.equal(out.toToast.length, 0);
  assert.equal(out.idsForSeeding.length, 0);
});

add("notification from a different tenant is DROPPED (cross-tenant)", () => {
  const out = selectNewDirectNotifications([mk({ tenantId: "tenant-9" })], {
    seenIds: new Set(),
    activeScope: ACTIVE,
    firstLoad: false,
  });
  assert.equal(out.toToast.length, 0);
  assert.equal(out.idsForSeeding.length, 0);
});

add("notification WITHOUT propertyId is DROPPED even when scope is open", () => {
  const out = selectNewDirectNotifications([{ id: "scopeless", propertyId: null } as never], {
    seenIds: new Set(),
    activeScope: ACTIVE,
    firstLoad: false,
  });
  assert.equal(out.toToast.length, 0);
  assert.equal(out.idsForSeeding.length, 0);
});

add("notification WITHOUT id is skipped", () => {
  const out = selectNewDirectNotifications(
    [{ id: "", propertyId: "prop-A" } as never, mk({ id: "valid" })],
    { seenIds: new Set(), activeScope: ACTIVE, firstLoad: false },
  );
  assert.equal(out.toToast.length, 1);
  assert.equal(out.toToast[0].id, "valid");
});

add("mixed batch: first load seeds ALL scoped+unseen, toasts NONE", () => {
  const out = selectNewDirectNotifications(
    [
      mk({ id: "n1" }),
      mk({ id: "n2", propertyId: "prop-B" }), // wrong property
      mk({ id: "n3", tenantId: "tenant-9" }),  // wrong tenant
      mk({ id: "n4" }),
    ],
    { seenIds: new Set(), activeScope: ACTIVE, firstLoad: true },
  );
  assert.equal(out.toToast.length, 0);
  assert.deepEqual(out.idsForSeeding.sort(), ["n1", "n4"]);
});

add("mixed batch: subsequent load toasts ONLY scoped + unseen", () => {
  const out = selectNewDirectNotifications(
    [
      mk({ id: "n1" }),                          // toast
      mk({ id: "n2", propertyId: "prop-B" }),    // wrong property — drop
      mk({ id: "n3", tenantId: "tenant-9" }),    // wrong tenant — drop
      mk({ id: "n4" }),                          // toast
      mk({ id: "n5" }),                          // already seen
    ],
    { seenIds: new Set(["n5"]), activeScope: ACTIVE, firstLoad: false },
  );
  assert.equal(out.toToast.length, 2);
  assert.deepEqual(out.toToast.map((n) => n.id).sort(), ["n1", "n4"]);
  assert.deepEqual(out.idsForSeeding.sort(), ["n1", "n4"]);
});

add("empty list returns empty arrays", () => {
  const out = selectNewDirectNotifications([], {
    seenIds: new Set(),
    activeScope: ACTIVE,
    firstLoad: false,
  });
  assert.equal(out.toToast.length, 0);
  assert.equal(out.idsForSeeding.length, 0);
});

add("LATE RESPONSE simulation: when called with a property other than active, scope filter drops everything", () => {
  // Simulates the race: notification came from property A but the caller's
  // activeScope is property B (the user switched).
  const out = selectNewDirectNotifications(
    [mk({ id: "n-from-A", propertyId: "prop-A" })],
    { seenIds: new Set(), activeScope: { propertyId: "prop-B", tenantId: "tenant-1" }, firstLoad: false },
  );
  assert.equal(out.toToast.length, 0);
  assert.equal(out.idsForSeeding.length, 0);
});

add("propertyId scope check is case-insensitive (norm)", () => {
  const out = selectNewDirectNotifications([mk({ propertyId: "PROP-A" })], {
    seenIds: new Set(),
    activeScope: { propertyId: "prop-a", tenantId: "tenant-1" },
    firstLoad: false,
  });
  assert.equal(out.toToast.length, 1);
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
  process.stderr.write(`\ndirect-notification-diff-smoke: ${failed} FAILED of ${c.length}\n`);
} else {
  process.stdout.write(`\ndirect-notification-diff-smoke: all ${c.length} assertions passed\n`);
}
