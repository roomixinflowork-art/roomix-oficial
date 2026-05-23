/**
 * Pure financial helpers for reservation/booking math.
 * Backend is the source of truth — these helpers must never invent values.
 * Keep this module free of React/DOM imports so it stays testable in Node.
 */

export type BookingPaymentStatus =
  | "fully-paid"
  | "partial"
  | "unpaid"
  | "manual_pending"
  | "expired"
  | "refunded"
  | (string & {});

export interface BookingFinanceInput {
  totalPrice?: number | null;
  price?: number | null;
  duration?: number | null;
  paidAmount?: number | null;
  paymentStatus?: BookingPaymentStatus | null;
}

const roundCents = (value: number) => Math.round(value * 100) / 100;

export const getBookingTotalAmount = (booking?: BookingFinanceInput | null): number => {
  const total = Number(booking?.totalPrice ?? 0);
  if (Number.isFinite(total) && total > 0) return total;
  const nightly = Number(booking?.price ?? 0);
  const duration = Math.max(1, Number(booking?.duration || 1));
  return Number.isFinite(nightly) && nightly > 0 ? roundCents(nightly * duration) : 0;
};

/**
 * Resolve the paid amount for a booking.
 *
 * Source of truth is the explicit `paidAmount` field (set by backend on payment
 * confirmation in server.ts:1028). If it is missing we DO NOT infer the value
 * from the status — partial payments may be any user-defined amount, not 50%.
 */
export const getBookingPaidAmount = (
  booking?: BookingFinanceInput | null,
  totalAmount: number = getBookingTotalAmount(booking),
): number => {
  const explicitPaid = Number(booking?.paidAmount);
  if (Number.isFinite(explicitPaid) && explicitPaid >= 0) {
    const rounded = roundCents(explicitPaid);
    return totalAmount > 0 ? Math.min(totalAmount, rounded) : rounded;
  }
  const status = String(booking?.paymentStatus || "").toLowerCase();
  if (status === "fully-paid" || status === "paid") return totalAmount;
  return 0;
};

export const deriveBookingPaymentStatus = (
  totalAmount: number,
  paidAmount: number,
  currentStatus?: BookingPaymentStatus | null,
): BookingPaymentStatus => {
  if (currentStatus === "refunded") return "refunded";
  if (currentStatus === "expired") return "expired";
  if (currentStatus === "manual_pending" && paidAmount <= 0) return "manual_pending";
  if (totalAmount > 0 && paidAmount >= totalAmount) return "fully-paid";
  if (paidAmount > 0) return "partial";
  return "unpaid";
};

/**
 * Returns the paidAmount value that should be sent to the API.
 * Mirrors getBookingPaidAmount; kept as a named alias for the call site that
 * shipped the 50% bug so the intent is explicit at the API boundary.
 */
export const mapBookingPaymentToPaidAmount = (booking: BookingFinanceInput): number =>
  getBookingPaidAmount(booking);

export interface ManualPaymentValidation {
  ok: boolean;
  code?:
    | "amount_invalid"
    | "amount_negative"
    | "amount_exceeds_total"
    | "total_invalid";
  message?: string;
  clamped?: number;
}

/**
 * Validates a manual partial-payment entry against the reservation total.
 * Returns ok=true with the rounded amount when valid; otherwise an error code.
 * Refuses values above total (the SaaS has no credit/refund counter-entry).
 */
export const validateManualPaymentAmount = (
  amountInput: number | string,
  totalAmount: number,
): ManualPaymentValidation => {
  const amount = typeof amountInput === "string" ? Number(amountInput) : amountInput;
  if (!Number.isFinite(amount)) {
    return { ok: false, code: "amount_invalid", message: "Valor de pagamento inválido." };
  }
  if (amount < 0) {
    return { ok: false, code: "amount_negative", message: "Valor de pagamento não pode ser negativo." };
  }
  if (!Number.isFinite(totalAmount) || totalAmount < 0) {
    return { ok: false, code: "total_invalid", message: "Total da reserva inválido." };
  }
  const rounded = roundCents(amount);
  if (totalAmount > 0 && rounded > totalAmount) {
    return {
      ok: false,
      code: "amount_exceeds_total",
      message: "Valor pago não pode ultrapassar o total da reserva.",
      clamped: totalAmount,
    };
  }
  return { ok: true, clamped: rounded };
};

/**
 * Computes the outstanding balance (saldo pendente) of a reservation.
 * Never negative; clamps to zero when paid exceeds total (which validation forbids).
 */
export const getBookingOutstandingBalance = (booking?: BookingFinanceInput | null): number => {
  const total = getBookingTotalAmount(booking);
  const paid = getBookingPaidAmount(booking, total);
  return Math.max(0, roundCents(total - paid));
};

export interface DashboardBookingInput extends BookingFinanceInput {
  status?: string | null;
}

export interface DashboardFinanceSummary {
  /** Reservations that count as active (excludes cancelled/no_show). */
  activeCount: number;
  /** Number of reservations explicitly cancelled. */
  cancelledCount: number;
  /** Sum of totalPrice for active reservations (receita prevista). */
  expectedRevenue: number;
  /** Sum of paidAmount for active reservations (receita recebida). */
  receivedRevenue: number;
  /** Sum of outstanding balances on active reservations (valores pendentes). */
  pendingAmount: number;
  /** Breakdown by payment status, computed from explicit paidAmount. */
  byPaymentStatus: {
    fullyPaid: number;
    partial: number;
    pending: number;
  };
}

const isCancelledStatus = (status?: string | null) => {
  if (!status) return false;
  const value = String(status).toLowerCase();
  // "blocked" is an operational availability block (e.g. maintenance) — it
  // removes commercial availability but is NOT revenue and is NOT a guest
  // reservation. Treat it the same way as cancelled for finance aggregation:
  // count it in the cancelled bucket so it never leaks into expectedRevenue,
  // receivedRevenue, pendingAmount or activeCount. UI surfaces blocks via a
  // dedicated counter, not via the reservation metrics.
  return (
    value === "cancelled" ||
    value === "canceled" ||
    value === "no_show" ||
    value === "blocked"
  );
};

/**
 * Aggregates dashboard finance metrics from a list of bookings.
 * Single source of truth — backend can mirror this, frontend should call it
 * instead of recomputing inline. Cancelled bookings never count as active
 * revenue, but are reported separately so the UI can show cancellation KPIs.
 */
export const aggregateDashboardFinance = (
  bookings: ReadonlyArray<DashboardBookingInput | null | undefined>,
): DashboardFinanceSummary => {
  let activeCount = 0;
  let cancelledCount = 0;
  let expectedRevenue = 0;
  let receivedRevenue = 0;
  let pendingAmount = 0;
  let fullyPaid = 0;
  let partial = 0;
  let pending = 0;

  for (const booking of bookings) {
    if (!booking) continue;
    if (isCancelledStatus(booking.status)) {
      cancelledCount += 1;
      continue;
    }
    const total = getBookingTotalAmount(booking);
    const paid = getBookingPaidAmount(booking, total);
    const balance = Math.max(0, roundCents(total - paid));
    activeCount += 1;
    expectedRevenue = roundCents(expectedRevenue + total);
    receivedRevenue = roundCents(receivedRevenue + paid);
    pendingAmount = roundCents(pendingAmount + balance);
    if (total > 0 && paid >= total) fullyPaid += 1;
    else if (paid > 0) partial += 1;
    else pending += 1;
  }

  return {
    activeCount,
    cancelledCount,
    expectedRevenue,
    receivedRevenue,
    pendingAmount,
    byPaymentStatus: { fullyPaid, partial, pending },
  };
};
