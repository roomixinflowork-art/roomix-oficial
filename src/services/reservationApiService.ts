export type ReservationApiStatus =
  | "pending"
  | "confirmed"
  | "pre_checkin"
  | "checked_in"
  | "in_stay"
  | "checked_out"
  | "cancelled"
  | "no_show"
  | "blocked";

export type ReservationApiPaymentStatus =
  | "pending"
  | "manual_pending"
  | "paid"
  | "expired"
  | "cancelled";

export type ReservationApiReservation = {
  id: string;
  tenantId: string;
  organizationId: string;
  propertyId: string;
  guestId: string;
  roomId: string;
  bedId: string | null;
  roomTypeId: string;
  reservationCode: string;
  checkInDate: string;
  checkOutDate: string;
  status: ReservationApiStatus;
  source: string;
  adults: number;
  children: number;
  totalAmount: number | null;
  paidAmount: number | null;
  paymentStatus: ReservationApiPaymentStatus;
  paymentDueAt: string | null;
  paymentConfirmedAt: string | null;
  paymentConfirmedByUserId: string | null;
  cancellationReason: string | null;
  cancelledAt: string | null;
  cancelledBy: string | null;
  manualPaymentMethod: string | null;
  manualPaymentReference: string | null;
  metadata: Record<string, unknown>;
  notes: string | null;
};

export type ReservationApiPayload = {
  guestId: string;
  roomId: string;
  bedId?: string | null;
  roomTypeId: string;
  reservationCode?: string;
  checkInDate: string;
  checkOutDate: string;
  status?: ReservationApiStatus;
  source?: string;
  adults?: number;
  children?: number;
  totalAmount?: number | null;
  paidAmount?: number | null;
  paymentStatus?: ReservationApiPaymentStatus;
  paymentDueAt?: string | null;
  paymentConfirmedAt?: string | null;
  paymentConfirmedByUserId?: string | null;
  cancellationReason?: string | null;
  cancelledAt?: string | null;
  cancelledBy?: string | null;
  manualPaymentMethod?: string | null;
  manualPaymentReference?: string | null;
  metadata?: Record<string, unknown>;
  notes?: string | null;
  operationalAction?: "check_in" | "undo_check_in" | "correct_check_in";
  paymentAction?: "confirm_payment";
};

export class ReservationApiError extends Error {
  status: number;
  code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "ReservationApiError";
    this.status = status;
    this.code = code;
  }
}

const readErrorPayload = async (response: Response) => {
  try {
    return (await response.json()) as { error?: string; code?: string; message?: string };
  } catch {
    return {};
  }
};

const requestJson = async <T>(url: string, init: RequestInit = {}): Promise<T> => {
  const response = await fetch(url, {
    ...init,
    credentials: "include",
    headers: {
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(init.headers || {}),
    },
  });

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    const code = payload.code || payload.error;
    throw new ReservationApiError(
      response.status,
      code || payload.message || "RESERVATION_API_ERROR",
      code,
    );
  }

  const contentType = response.headers.get("content-type") || "";
  if (!contentType.toLowerCase().includes("application/json")) {
    const preview = await response.clone().text().catch(() => "");
    const isHtml = /<!doctype html|<html[\s>]/i.test(preview) || contentType.toLowerCase().includes("text/html");
    const code = isHtml ? "RESERVATION_API_HTML_RESPONSE" : "RESERVATION_API_NON_JSON_RESPONSE";
    throw new ReservationApiError(response.status || 502, code, code);
  }

  try {
    return (await response.json()) as T;
  } catch {
    throw new ReservationApiError(response.status || 502, "RESERVATION_API_INVALID_JSON", "RESERVATION_API_INVALID_JSON");
  }
};

const propertyPath = (propertyId: string, suffix = "") =>
  `/api/properties/${encodeURIComponent(propertyId)}${suffix}`;

export const reservationApiService = {
  async listReservations(propertyId: string) {
    const data = await requestJson<{ reservations: ReservationApiReservation[] }>(
      propertyPath(propertyId, "/reservations"),
    );
    return data.reservations;
  },

  async getReservation(propertyId: string, reservationId: string) {
    const data = await requestJson<{ reservation: ReservationApiReservation }>(
      propertyPath(propertyId, `/reservations/${encodeURIComponent(reservationId)}`),
    );
    return data.reservation;
  },

  async createReservation(propertyId: string, payload: ReservationApiPayload) {
    const data = await requestJson<{ reservation: ReservationApiReservation }>(
      propertyPath(propertyId, "/reservations"),
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
    return data.reservation;
  },

  async listPaymentPending(propertyId: string) {
    const data = await requestJson<{ reservations: ReservationApiReservation[] }>(
      propertyPath(propertyId, "/reservations/payment-pending"),
    );
    return data.reservations;
  },

  async confirmManualPayment(
    propertyId: string,
    reservationId: string,
    payload: Partial<Pick<ReservationApiPayload, "manualPaymentMethod" | "manualPaymentReference" | "metadata">> = {},
  ) {
    const data = await requestJson<{ reservation: ReservationApiReservation }>(
      propertyPath(propertyId, `/reservations/${encodeURIComponent(reservationId)}/confirm-manual-payment`),
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
    return data.reservation;
  },

  async expirePayment(propertyId: string, reservationId: string) {
    const data = await requestJson<{ reservation: ReservationApiReservation }>(
      propertyPath(propertyId, `/reservations/${encodeURIComponent(reservationId)}/expire-payment`),
      {
        method: "POST",
        body: JSON.stringify({}),
      },
    );
    return data.reservation;
  },

  async updateReservation(
    propertyId: string,
    reservationId: string,
    payload: ReservationApiPayload,
  ) {
    const data = await requestJson<{ reservation: ReservationApiReservation }>(
      propertyPath(propertyId, `/reservations/${encodeURIComponent(reservationId)}`),
      {
        method: "PATCH",
        body: JSON.stringify(payload),
      },
    );
    return data.reservation;
  },

  async deleteReservation(propertyId: string, reservationId: string) {
    return requestJson<{ id: string; deleted: true }>(
      propertyPath(propertyId, `/reservations/${encodeURIComponent(reservationId)}`),
      { method: "DELETE" },
    );
  },
};
