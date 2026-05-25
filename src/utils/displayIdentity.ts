/**
 * Display helpers for IDs and codes shown in the Roomix UI.
 *
 * The backend uses long opaque IDs (UUIDs) as primary keys. Those should
 * never be the headline a human user reads. This module centralizes the
 * "what does this look like in the UI" rules so we get the same answer
 * everywhere — map tooltips, FullReservationView, edit modal, invoice,
 * check-in flow.
 *
 * Helpers in this module are pure (no React, no DOM, no I/O). The
 * shape arguments are intentionally permissive so the same helpers can
 * consume both the legacy `Booking` shape and the API response shape.
 */

export interface RoomDisplayInput {
  id?: string | null;
  unitNumber?: string | number | null;
  number?: string | number | null;
  displayName?: string | null;
  name?: string | null;
  label?: string | null;
  type?: string | null;
}

export interface ReservationDisplayInput {
  id?: string | null;
  reservationCode?: string | null;
  code?: string | null;
  displayCode?: string | null;
  number?: string | number | null;
  createdAt?: string | Date | null;
}

export interface InvoiceDisplayInput {
  id?: string | null;
  invoiceNumber?: string | null;
  number?: string | number | null;
  displayCode?: string | null;
  issueDate?: string | Date | null;
  reservationId?: string | null;
}

/** A heuristic to detect "this looks like a UUID/opaque id" vs a friendly code. */
const UUID_PATTERN = /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/i;

const looksLikeUuid = (value: string): boolean => {
  // RFC 4122 pattern, including labels like "UNIDADE <uuid>".
  const trimmed = value.trim();
  if (UUID_PATTERN.test(trimmed)) return true;
  if (trimmed.length < 16) return false;
  // Fallback: 24+ char string with no spaces and at least one hyphen.
  if (trimmed.length >= 24 && /^[A-Za-z0-9-]+$/.test(trimmed) && trimmed.includes("-")) return true;
  return false;
};

const friendlyNumber = (value?: string | number | null): string => {
  if (value === undefined || value === null) return "";
  const text = String(value).trim();
  if (!text || looksLikeUuid(text)) return "";
  return text;
};

/** Last 4 or 6 chars of an id, uppercase. Used for short-codes and discreet labels. */
export const formatTruncatedId = (id?: string | null, length = 4): string => {
  if (!id) return "";
  const trimmed = id.trim();
  if (!trimmed) return "";
  return trimmed.slice(-length).toUpperCase();
};

/** Discreet "ID técnico: …F8023" representation. Use in details/footers. */
export const formatTechnicalId = (
  id?: string | null,
  options: { prefix?: string; length?: number } = {},
): string => {
  if (!id) return "";
  const suffix = formatTruncatedId(id, options.length ?? 6);
  if (!suffix) return "";
  return `${options.prefix ?? "ID técnico"}: …${suffix}`;
};

/**
 * Resolve the visible name of a room/unit.
 *
 *   1. displayName (if set and not a UUID)
 *   2. name        (if set and not a UUID)
 *   3. label
 *   4. "Quarto {number}" / "Unidade {number}"
 *   5. "Quarto …F8023" (last-segment fallback) — never the raw UUID
 *   6. "Unidade sem nome"
 *
 * Falls back gracefully and NEVER returns a string that contains a full UUID.
 */
export const getRoomDisplayName = (room?: RoomDisplayInput | null): string => {
  if (!room) return "Unidade sem nome";
  const candidates = [room.displayName, room.name, room.label];
  for (const raw of candidates) {
    const text = raw?.trim();
    if (text && !looksLikeUuid(text)) return text;
  }
  const number = friendlyNumber(room.number ?? room.unitNumber);
  if (number) {
    return `Quarto ${number}`;
  }
  const id = room.id?.trim();
  if (id) return `Quarto …${formatTruncatedId(id, 4)}`;
  return "Unidade sem nome";
};

/**
 * Short code for a room/unit — used in compact labels and chips:
 *   "U-010" or "U-F8023".
 */
export const getRoomShortCode = (room?: RoomDisplayInput | null): string => {
  if (!room) return "U-?";
  const number = friendlyNumber(room.number ?? room.unitNumber);
  if (number) {
    return `U-${number.padStart(3, "0")}`;
  }
  const id = room.id?.trim();
  if (id) return `U-${formatTruncatedId(id, 4)}`;
  return "U-?";
};

/**
 * Friendly reservation code:
 *   - prefers stored reservationCode/code/displayCode
 *   - otherwise builds RES-{YYYY}-{last 6 of id} from createdAt + id
 *   - falls back to "RES-?{tail}"
 *
 * NEVER returns the full UUID.
 */
export const getReservationDisplayCode = (
  reservation?: ReservationDisplayInput | null,
): string => {
  if (!reservation) return "RES-?";
  const stored = (
    reservation.reservationCode ||
    reservation.code ||
    reservation.displayCode ||
    (reservation.number !== undefined && reservation.number !== null ? String(reservation.number) : "")
  ).trim();
  if (stored && !looksLikeUuid(stored)) return stored;
  const year = (() => {
    const created = reservation.createdAt;
    if (!created) return null;
    const date = created instanceof Date ? created : new Date(created);
    return Number.isFinite(date.getTime()) ? date.getFullYear() : null;
  })();
  const tail = formatTruncatedId(reservation.id, 6);
  if (year && tail) return `RES-${year}-${tail}`;
  if (tail) return `RES-${tail}`;
  return "RES-?";
};

/**
 * Friendly invoice code: FAT-{YYYY}-{tail} or stored invoiceNumber.
 */
export const getInvoiceDisplayCode = (invoice?: InvoiceDisplayInput | null): string => {
  if (!invoice) return "FAT-?";
  const stored = (
    invoice.invoiceNumber ||
    invoice.displayCode ||
    (invoice.number !== undefined && invoice.number !== null ? String(invoice.number) : "")
  ).trim();
  if (stored && !looksLikeUuid(stored)) return stored;
  const year = (() => {
    const issued = invoice.issueDate;
    if (!issued) return null;
    const date = issued instanceof Date ? issued : new Date(issued);
    return Number.isFinite(date.getTime()) ? date.getFullYear() : null;
  })();
  const tail = formatTruncatedId(invoice.id ?? invoice.reservationId, 6);
  if (year && tail) return `FAT-${year}-${tail}`;
  if (tail) return `FAT-${tail}`;
  return "FAT-?";
};

/**
 * Detect the system-block "guest" stub (created so the backend FK to guests
 * remains satisfied for blocked-status reservations). Use to hide it from
 * customer-facing guest lists.
 */
export const SYSTEM_BLOCK_GUEST_EMAIL_SUFFIX = "@roomix-system.internal";
export const SYSTEM_BLOCK_GUEST_NAME = "Bloqueio operacional";

export const isSystemBlockGuest = (guest?: { email?: string | null; name?: string | null } | null): boolean => {
  if (!guest) return false;
  const email = (guest.email || "").toLowerCase();
  if (email.endsWith(SYSTEM_BLOCK_GUEST_EMAIL_SUFFIX)) return true;
  return false;
};

/** Build the canonical email used for a property's system-block guest. */
export const buildSystemBlockGuestEmail = (propertyId: string): string =>
  `block.${propertyId.toLowerCase().replace(/[^a-z0-9-]/g, "")}${SYSTEM_BLOCK_GUEST_EMAIL_SUFFIX}`;
