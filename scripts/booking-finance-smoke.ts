import assert from "node:assert/strict";
import {
  aggregateDashboardFinance,
  deriveBookingPaymentStatus,
  getBookingOutstandingBalance,
  getBookingPaidAmount,
  getBookingTotalAmount,
  mapBookingPaymentToPaidAmount,
  validateManualPaymentAmount,
} from "../src/utils/bookingFinance.ts";

const runCase = (label: string, fn: () => void) => {
  try {
    fn();
    process.stdout.write(`ok  ${label}\n`);
  } catch (error) {
    process.stderr.write(`FAIL ${label}\n${(error as Error).stack || error}\n`);
    process.exitCode = 1;
  }
};

runCase("getBookingTotalAmount uses totalPrice when present", () => {
  assert.equal(getBookingTotalAmount({ totalPrice: 1000 }), 1000);
});

runCase("getBookingTotalAmount falls back to nightly * duration", () => {
  assert.equal(getBookingTotalAmount({ price: 250, duration: 4 }), 1000);
});

runCase("getBookingTotalAmount defaults to 0 when no data", () => {
  assert.equal(getBookingTotalAmount({}), 0);
  assert.equal(getBookingTotalAmount(undefined), 0);
});

runCase("getBookingPaidAmount honors explicit paidAmount", () => {
  assert.equal(getBookingPaidAmount({ totalPrice: 1000, paidAmount: 100 }), 100);
  assert.equal(getBookingPaidAmount({ totalPrice: 1000, paidAmount: 1000 }), 1000);
});

runCase("getBookingPaidAmount clamps over-payment to total", () => {
  assert.equal(getBookingPaidAmount({ totalPrice: 1000, paidAmount: 1500 }), 1000);
});

runCase("getBookingPaidAmount returns total when status fully-paid and no amount set", () => {
  assert.equal(
    getBookingPaidAmount({ totalPrice: 1000, paymentStatus: "fully-paid" }),
    1000,
  );
});

runCase("getBookingPaidAmount does NOT infer 50% on partial status (P0.6 regression)", () => {
  // Before the fix this returned 500 (50% of 1000). Now it must return 0 when no
  // explicit paidAmount is recorded — partial may be any user-defined value.
  const result = getBookingPaidAmount({ totalPrice: 1000, paymentStatus: "partial" });
  assert.equal(
    result,
    0,
    `getBookingPaidAmount should not invent 50% — backend is source of truth. Got ${result}.`,
  );
});

runCase("getBookingPaidAmount returns 0 when nothing is set", () => {
  assert.equal(getBookingPaidAmount({}), 0);
});

runCase("mapBookingPaymentToPaidAmount mirrors getBookingPaidAmount with no 50% trick", () => {
  assert.equal(
    mapBookingPaymentToPaidAmount({ totalPrice: 1000, paymentStatus: "partial" }),
    0,
  );
  assert.equal(
    mapBookingPaymentToPaidAmount({ totalPrice: 1000, paidAmount: 100, paymentStatus: "partial" }),
    100,
  );
});

runCase("deriveBookingPaymentStatus returns 'unpaid' on zero", () => {
  assert.equal(deriveBookingPaymentStatus(1000, 0), "unpaid");
});

runCase("deriveBookingPaymentStatus returns 'partial' when 0 < paid < total", () => {
  assert.equal(deriveBookingPaymentStatus(1000, 100), "partial");
  assert.equal(deriveBookingPaymentStatus(1000, 999), "partial");
});

runCase("deriveBookingPaymentStatus returns 'fully-paid' when paid >= total", () => {
  assert.equal(deriveBookingPaymentStatus(1000, 1000), "fully-paid");
  assert.equal(deriveBookingPaymentStatus(1000, 1500), "fully-paid");
});

runCase("deriveBookingPaymentStatus respects refunded/expired sticky states", () => {
  assert.equal(deriveBookingPaymentStatus(1000, 1000, "refunded"), "refunded");
  assert.equal(deriveBookingPaymentStatus(1000, 0, "expired"), "expired");
});

runCase("deriveBookingPaymentStatus keeps manual_pending when nothing paid yet", () => {
  assert.equal(deriveBookingPaymentStatus(1000, 0, "manual_pending"), "manual_pending");
});

runCase("getBookingOutstandingBalance computes saldo pendente", () => {
  assert.equal(getBookingOutstandingBalance({ totalPrice: 1000, paidAmount: 100 }), 900);
  assert.equal(getBookingOutstandingBalance({ totalPrice: 1000, paidAmount: 1000 }), 0);
  assert.equal(
    getBookingOutstandingBalance({ totalPrice: 1000, paymentStatus: "partial" }),
    1000,
    "Without explicit paidAmount, full total is still owed (no 50% guess).",
  );
});

runCase("validateManualPaymentAmount accepts arbitrary user amounts", () => {
  assert.deepEqual(validateManualPaymentAmount(100, 1000), { ok: true, clamped: 100 });
  assert.deepEqual(validateManualPaymentAmount(123.45, 1000), { ok: true, clamped: 123.45 });
  assert.deepEqual(validateManualPaymentAmount(1000, 1000), { ok: true, clamped: 1000 });
  assert.deepEqual(validateManualPaymentAmount(0, 1000), { ok: true, clamped: 0 });
});

runCase("validateManualPaymentAmount rejects negative", () => {
  const result = validateManualPaymentAmount(-1, 1000);
  assert.equal(result.ok, false);
  assert.equal(result.code, "amount_negative");
});

runCase("validateManualPaymentAmount rejects above total", () => {
  const result = validateManualPaymentAmount(1500, 1000);
  assert.equal(result.ok, false);
  assert.equal(result.code, "amount_exceeds_total");
  assert.equal(result.clamped, 1000);
});

runCase("validateManualPaymentAmount rejects NaN/Infinity", () => {
  assert.equal(validateManualPaymentAmount(NaN, 1000).ok, false);
  assert.equal(validateManualPaymentAmount(Infinity, 1000).ok, false);
  assert.equal(validateManualPaymentAmount("abc", 1000).ok, false);
});

runCase("aggregateDashboardFinance ignores cancelled and aggregates correctly", () => {
  const summary = aggregateDashboardFinance([
    { totalPrice: 1000, paidAmount: 1000, status: "paid" },
    { totalPrice: 1000, paidAmount: 100, status: "pending" },
    { totalPrice: 500, paidAmount: 0, status: "pending" },
    { totalPrice: 800, paidAmount: 800, status: "checked_out" },
    { totalPrice: 700, paidAmount: 350, status: "cancelled" },
    { totalPrice: 200, paidAmount: 0, status: "no_show" },
  ]);
  assert.equal(summary.activeCount, 4, "4 active bookings (paid/pending/pending/checked_out)");
  assert.equal(summary.cancelledCount, 2, "1 cancelled + 1 no_show");
  assert.equal(summary.expectedRevenue, 3300, "1000+1000+500+800");
  assert.equal(summary.receivedRevenue, 1900, "1000+100+0+800");
  assert.equal(summary.pendingAmount, 1400, "0+900+500+0");
  assert.deepEqual(summary.byPaymentStatus, { fullyPaid: 2, partial: 1, pending: 1 });
});

runCase("aggregateDashboardFinance handles empty input", () => {
  const summary = aggregateDashboardFinance([]);
  assert.equal(summary.activeCount, 0);
  assert.equal(summary.cancelledCount, 0);
  assert.equal(summary.expectedRevenue, 0);
  assert.equal(summary.receivedRevenue, 0);
  assert.equal(summary.pendingAmount, 0);
});

runCase("aggregateDashboardFinance recomputes when partial amount changes", () => {
  const a = aggregateDashboardFinance([{ totalPrice: 1000, paidAmount: 100, status: "pending" }]);
  const b = aggregateDashboardFinance([{ totalPrice: 1000, paidAmount: 300, status: "pending" }]);
  assert.equal(a.pendingAmount, 900);
  assert.equal(b.pendingAmount, 700);
  assert.equal(b.receivedRevenue - a.receivedRevenue, 200);
});

runCase("aggregateDashboardFinance flips to fully-paid on saldo zero", () => {
  const summary = aggregateDashboardFinance([{ totalPrice: 1000, paidAmount: 1000, status: "pending" }]);
  assert.deepEqual(summary.byPaymentStatus, { fullyPaid: 1, partial: 0, pending: 0 });
});

runCase("aggregateDashboardFinance ignores null/undefined entries", () => {
  const summary = aggregateDashboardFinance([
    null,
    undefined,
    { totalPrice: 500, paidAmount: 500, status: "paid" },
  ]);
  assert.equal(summary.activeCount, 1);
  assert.equal(summary.receivedRevenue, 500);
});

if (process.exitCode) {
  process.stderr.write("\nbooking-finance-smoke: FAILED\n");
} else {
  process.stdout.write("\nbooking-finance-smoke: all assertions passed\n");
}
