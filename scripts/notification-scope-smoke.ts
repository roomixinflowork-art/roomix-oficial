import assert from "node:assert/strict";
import { canDisplayOperationalEvent } from "../src/utils/notificationScope.ts";

const c: Array<[string, () => void]> = [];
const add = (label: string, fn: () => void) => c.push([label, fn]);

const A = { propertyId: "prop-A", tenantId: "tenant-1", accountId: "acc-1" };
const B = { propertyId: "prop-B", tenantId: "tenant-1", accountId: "acc-1" };
const OTHER_TENANT = { propertyId: "prop-X", tenantId: "tenant-9", accountId: "acc-9" };

add("event from property A is allowed under active property A", () => {
  assert.equal(canDisplayOperationalEvent({ propertyId: "prop-A" }, A), true);
});

add("event from property B is BLOCKED under active property A", () => {
  assert.equal(canDisplayOperationalEvent({ propertyId: "prop-B" }, A), false);
});

add("event from another tenant is BLOCKED even if propertyId matches accidentally", () => {
  assert.equal(canDisplayOperationalEvent({ propertyId: "prop-A", tenantId: "tenant-9" }, A), false);
});

add("event with no scope falls through (local UI toast)", () => {
  assert.equal(canDisplayOperationalEvent({}, A), true);
});

add("event with no scope can be force-rejected via requireScope", () => {
  assert.equal(canDisplayOperationalEvent({}, A, { requireScope: true }), false);
});

add("tenant-scoped event with matching tenant is allowed", () => {
  assert.equal(canDisplayOperationalEvent({ tenantId: "tenant-1" }, A), true);
});

add("tenant-scoped event with different tenant is dropped", () => {
  assert.equal(canDisplayOperationalEvent({ tenantId: "tenant-9" }, A), false);
});

add("event from property X (different tenant) blocked", () => {
  assert.equal(canDisplayOperationalEvent({ propertyId: "prop-X", tenantId: "tenant-9" }, A), false);
});

add("comparison is case-insensitive and whitespace-tolerant", () => {
  assert.equal(canDisplayOperationalEvent({ propertyId: "  PROP-A  " }, A), true);
  assert.equal(canDisplayOperationalEvent({ propertyId: "prop-a" }, A), true);
});

add("null event is dropped", () => {
  assert.equal(canDisplayOperationalEvent(null, A), false);
});

add("null active scope drops everything", () => {
  assert.equal(canDisplayOperationalEvent({ propertyId: "prop-A" }, null), false);
});

add("account-only events match when active has same account", () => {
  assert.equal(canDisplayOperationalEvent({ accountId: "acc-1" }, A), true);
  assert.equal(canDisplayOperationalEvent({ accountId: "acc-9" }, A), false);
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
  process.stderr.write(`\nnotification-scope-smoke: ${failed} FAILED of ${c.length}\n`);
} else {
  process.stdout.write(`\nnotification-scope-smoke: all ${c.length} assertions passed\n`);
}

// Also re-run booking-finance to lock the "blocked status excluded" fix.
import("../src/utils/bookingFinance.ts").then((mod) => {
  const summary = mod.aggregateDashboardFinance([
    { totalPrice: 1000, paidAmount: 500, paymentStatus: "partial", status: "confirmed" },
    { totalPrice: 800, paidAmount: 0, paymentStatus: "unpaid", status: "blocked" },
    { totalPrice: 600, paidAmount: 600, paymentStatus: "fully-paid", status: "cancelled" },
  ]);
  try {
    assert.equal(summary.activeCount, 1, "blocked must not count as active");
    assert.equal(summary.cancelledCount, 2, "blocked + cancelled both excluded");
    assert.equal(summary.expectedRevenue, 1000, "blocked must not contribute to revenue");
    assert.equal(summary.receivedRevenue, 500);
    process.stdout.write("ok  aggregateDashboardFinance excludes blocked status\n");
  } catch (error) {
    process.stderr.write(`FAIL aggregateDashboardFinance excludes blocked\n${(error as Error).stack || error}\n`);
    process.exitCode = 1;
  }
});
