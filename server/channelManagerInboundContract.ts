/**
 * Pure contract helpers for the Channel Manager inbound webhook.
 *
 * The webhook orchestrator (server-side) calls these to validate incoming
 * payloads, compute idempotency keys, and pick the right outcome enum. Kept
 * pure (no DB, no fetch, no express) so the rules can be smoke-tested.
 *
 * Authoritative payload contract — every field listed below is validated
 * here. The orchestrator MUST go through `normalizeInboundReservationPayload`
 * before touching the database.
 */

export type ChannelManagerInboundChannel =
  | "booking"
  | "airbnb"
  | "expedia"
  | "channel_manager"
  | "direct"
  | "other";

export type ChannelManagerInboundMode = "mock" | "homologation" | "production";

export const ALLOWED_INBOUND_CHANNELS: ReadonlySet<ChannelManagerInboundChannel> = new Set([
  "booking",
  "airbnb",
  "expedia",
  "channel_manager",
  "direct",
  "other",
]);

export const ALLOWED_INBOUND_MODES: ReadonlySet<ChannelManagerInboundMode> = new Set([
  "mock",
  "homologation",
  "production",
]);

export type InboundOutcome =
  | "reservation_created"
  | "reservation_replayed"
  | "incident_opened"
  | "incident_replayed"
  | "room_mapping_missing"
  | "payload_invalid"
  | "auth_failed"
  | "disabled";

export interface ChannelManagerInboundPayload {
  /** Logical channel of origin. */
  channel: ChannelManagerInboundChannel;
  /** Provider-side reservation id. Mandatory; used for idempotency. */
  externalReservationId: string;
  /** Provider-side listing/room id that maps to internal roomId via property mapping. */
  externalListingId: string;
  /** Internal property to receive the reservation. */
  propertyId: string;
  /** ISO date (YYYY-MM-DD), inclusive. */
  checkInDate: string;
  /** ISO date (YYYY-MM-DD), EXCLUSIVE (Roomix convention). */
  checkOutDate: string;
  guestName: string;
  guestEmail?: string | null;
  guestDocument?: string | null;
  adults?: number;
  children?: number;
  totalAmount?: number | null;
  currency?: string | null;
  /** Optional notes from the channel. */
  notes?: string | null;
}

export interface NormalizedInboundReservation {
  channel: ChannelManagerInboundChannel;
  externalReservationId: string;
  externalListingId: string;
  propertyId: string;
  checkInDate: string;
  checkOutDate: string;
  guestName: string;
  guestEmail: string | null;
  guestDocument: string | null;
  adults: number;
  children: number;
  totalAmount: number | null;
  currency: string | null;
  notes: string | null;
  nights: number;
}

export interface InboundValidationError {
  ok: false;
  code: string;
}

export interface InboundValidationOk {
  ok: true;
  payload: NormalizedInboundReservation;
}

export type InboundValidationResult = InboundValidationOk | InboundValidationError;

const cleanText = (value: unknown): string => {
  if (value === null || value === undefined) return "";
  return String(value).trim();
};

const isIsoDate = (value: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(value);

const computeNights = (checkIn: string, checkOut: string): number => {
  const a = new Date(`${checkIn}T00:00:00Z`).getTime();
  const b = new Date(`${checkOut}T00:00:00Z`).getTime();
  if (Number.isNaN(a) || Number.isNaN(b) || b <= a) return 0;
  return Math.max(1, Math.round((b - a) / 86_400_000));
};

/**
 * Validates and normalizes an inbound payload. Returns either:
 *   - { ok: true, payload }   — safe to consume
 *   - { ok: false, code }     — caller MUST 400 with this code, no DB write.
 *
 * Validation rules:
 *   - channel must be in ALLOWED_INBOUND_CHANNELS
 *   - externalReservationId, externalListingId, propertyId, guestName: required, trimmed, non-empty
 *   - checkInDate / checkOutDate: YYYY-MM-DD, checkOut > checkIn
 *   - adults: integer 1..16 (defaults to 1 when omitted)
 *   - children: integer 0..16 (defaults to 0 when omitted)
 *   - notes truncated to 2000 chars
 *   - guestEmail / guestDocument: trimmed, optional
 *
 * NO MUTATION OUTSIDE THE RETURNED OBJECT.
 */
export const normalizeInboundReservationPayload = (input: unknown): InboundValidationResult => {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, code: "INBOUND_PAYLOAD_REQUIRED" };
  }
  const raw = input as Record<string, unknown>;
  const channel = cleanText(raw.channel).toLowerCase() as ChannelManagerInboundChannel;
  if (!channel || !ALLOWED_INBOUND_CHANNELS.has(channel)) {
    return { ok: false, code: "INBOUND_CHANNEL_INVALID" };
  }
  const externalReservationId = cleanText(raw.externalReservationId);
  if (!externalReservationId) return { ok: false, code: "INBOUND_EXTERNAL_RESERVATION_ID_REQUIRED" };
  if (externalReservationId.length > 200) return { ok: false, code: "INBOUND_EXTERNAL_RESERVATION_ID_TOO_LONG" };
  const externalListingId = cleanText(raw.externalListingId);
  if (!externalListingId) return { ok: false, code: "INBOUND_EXTERNAL_LISTING_ID_REQUIRED" };
  if (externalListingId.length > 200) return { ok: false, code: "INBOUND_EXTERNAL_LISTING_ID_TOO_LONG" };
  const propertyId = cleanText(raw.propertyId);
  if (!propertyId) return { ok: false, code: "INBOUND_PROPERTY_ID_REQUIRED" };
  const checkInDate = cleanText(raw.checkInDate);
  if (!isIsoDate(checkInDate)) return { ok: false, code: "INBOUND_CHECK_IN_INVALID" };
  const checkOutDate = cleanText(raw.checkOutDate);
  if (!isIsoDate(checkOutDate)) return { ok: false, code: "INBOUND_CHECK_OUT_INVALID" };
  if (checkInDate >= checkOutDate) return { ok: false, code: "INBOUND_DATES_INVALID" };
  const guestName = cleanText(raw.guestName);
  if (!guestName) return { ok: false, code: "INBOUND_GUEST_NAME_REQUIRED" };
  if (guestName.length > 200) return { ok: false, code: "INBOUND_GUEST_NAME_TOO_LONG" };
  const adultsRaw = raw.adults === undefined ? 1 : Number(raw.adults);
  if (!Number.isFinite(adultsRaw) || adultsRaw < 1 || adultsRaw > 16 || !Number.isInteger(adultsRaw)) {
    return { ok: false, code: "INBOUND_ADULTS_INVALID" };
  }
  const childrenRaw = raw.children === undefined ? 0 : Number(raw.children);
  if (!Number.isFinite(childrenRaw) || childrenRaw < 0 || childrenRaw > 16 || !Number.isInteger(childrenRaw)) {
    return { ok: false, code: "INBOUND_CHILDREN_INVALID" };
  }
  const totalAmountRaw = raw.totalAmount === undefined || raw.totalAmount === null ? null : Number(raw.totalAmount);
  if (totalAmountRaw !== null && (!Number.isFinite(totalAmountRaw) || totalAmountRaw < 0)) {
    return { ok: false, code: "INBOUND_TOTAL_AMOUNT_INVALID" };
  }
  const guestEmail = cleanText(raw.guestEmail) || null;
  const guestDocument = cleanText(raw.guestDocument) || null;
  const currency = cleanText(raw.currency).toUpperCase() || null;
  const notes = (cleanText(raw.notes) || "").slice(0, 2000) || null;
  return {
    ok: true,
    payload: {
      channel,
      externalReservationId,
      externalListingId,
      propertyId,
      checkInDate,
      checkOutDate,
      guestName,
      guestEmail,
      guestDocument,
      adults: adultsRaw,
      children: childrenRaw,
      totalAmount: totalAmountRaw,
      currency,
      notes,
      nights: computeNights(checkInDate, checkOutDate),
    },
  };
};

/**
 * Idempotency key for the inbound flow. The same channel + external id from
 * the same tenant/property must always hash to the same key. Used by:
 *   - overbookingIncidentRepository UNIQUE index
 *   - reservation metadata search (replay detection)
 *   - audit log dedup
 *
 * Lowercased and trimmed; safe for SQL string equality.
 */
export const computeInboundIdempotencyKey = (parts: {
  tenantId: string;
  propertyId: string;
  channel: ChannelManagerInboundChannel | string;
  externalReservationId: string;
}): string =>
  [
    cleanText(parts.tenantId).toLowerCase(),
    cleanText(parts.propertyId).toLowerCase(),
    cleanText(parts.channel).toLowerCase(),
    cleanText(parts.externalReservationId).toLowerCase(),
  ].join("::");

/**
 * Sanitize a payload for logging — strips PII (guest name, email, document,
 * notes). Used by the inbound endpoint so audit logs and console traces never
 * leak guest data while we're still in homologation.
 */
export const sanitizeInboundForLogging = (
  payload: ChannelManagerInboundPayload | NormalizedInboundReservation | null | undefined,
): Record<string, unknown> => {
  if (!payload) return {};
  return {
    channel: payload.channel,
    externalReservationId: payload.externalReservationId,
    externalListingId: payload.externalListingId,
    propertyId: payload.propertyId,
    checkInDate: payload.checkInDate,
    checkOutDate: payload.checkOutDate,
    adults: payload.adults,
    children: payload.children,
    totalAmount: payload.totalAmount ?? null,
    currency: payload.currency ?? null,
    guestName: "[REDACTED]",
    guestEmail: payload.guestEmail ? "[REDACTED]" : null,
    guestDocument: payload.guestDocument ? "[REDACTED]" : null,
    notes: payload.notes ? "[REDACTED]" : null,
  };
};
