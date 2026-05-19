import crypto from "node:crypto";
import {
  closePostgresPool,
  getDatabaseProvider,
  openPostgresPool,
  openRoomixDatabase,
  type DatabaseProvider,
  type RoomixDatabase,
  type RoomixPostgresPool,
} from "./database.ts";
import { SecurityError, type AuthContext } from "../security.ts";

export type GuestRecord = {
  id: string;
  tenantId: string;
  organizationId: string;
  propertyId: string;
  fullName: string;
  email: string | null;
  phone: string | null;
  documentType: string | null;
  documentNumberMasked: string | null;
  country: string | null;
  notes: string | null;
  status: "active" | "inactive";
};

export type ReservationStatus =
  | "pending"
  | "confirmed"
  | "pre_checkin"
  | "checked_in"
  | "in_stay"
  | "checked_out"
  | "cancelled"
  | "no_show"
  | "blocked";

export type ReservationPaymentStatus =
  | "pending"
  | "manual_pending"
  | "paid"
  | "expired"
  | "cancelled";

export type ReservationRecord = {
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
  status: ReservationStatus;
  source: string;
  adults: number;
  children: number;
  totalAmount: number | null;
  paidAmount: number | null;
  paymentStatus: ReservationPaymentStatus;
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

export type GuestInput = {
  fullName?: unknown;
  full_name?: unknown;
  email?: unknown;
  phone?: unknown;
  documentType?: unknown;
  document_type?: unknown;
  documentNumber?: unknown;
  document_number?: unknown;
  country?: unknown;
  notes?: unknown;
  status?: unknown;
};

export type ReservationInput = {
  guestId?: unknown;
  guest_id?: unknown;
  roomId?: unknown;
  room_id?: unknown;
  bedId?: unknown;
  bed_id?: unknown;
  roomTypeId?: unknown;
  room_type_id?: unknown;
  reservationCode?: unknown;
  reservation_code?: unknown;
  checkInDate?: unknown;
  check_in_date?: unknown;
  checkOutDate?: unknown;
  check_out_date?: unknown;
  status?: unknown;
  source?: unknown;
  adults?: unknown;
  children?: unknown;
  totalAmount?: unknown;
  total_amount?: unknown;
  paidAmount?: unknown;
  paid_amount?: unknown;
  paymentStatus?: unknown;
  payment_status?: unknown;
  paymentDueAt?: unknown;
  payment_due_at?: unknown;
  paymentConfirmedAt?: unknown;
  payment_confirmed_at?: unknown;
  paymentConfirmedByUserId?: unknown;
  payment_confirmed_by_user_id?: unknown;
  cancellationReason?: unknown;
  cancellation_reason?: unknown;
  cancelledAt?: unknown;
  cancelled_at?: unknown;
  cancelledBy?: unknown;
  cancelled_by?: unknown;
  manualPaymentMethod?: unknown;
  manual_payment_method?: unknown;
  manualPaymentReference?: unknown;
  manual_payment_reference?: unknown;
  metadata?: unknown;
  notes?: unknown;
  operationalAction?: unknown;
  operational_action?: unknown;
  paymentAction?: unknown;
  payment_action?: unknown;
};

type PropertyRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
  workspace_id: string;
};

type GuestRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
  property_id: string;
  full_name: string;
  email: string | null;
  phone: string | null;
  document_type: string | null;
  document_number: string | null;
  country: string | null;
  notes: string | null;
  status: "active" | "inactive";
};

type RoomTypeRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
  property_id: string;
  is_shared?: boolean | number;
};

type RoomRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
  property_id: string;
  room_type_id: string;
  is_shared?: boolean | number;
  status: "active" | "inactive" | "maintenance" | "blocked";
  maintenance_status: "ok" | "needs_attention" | "out_of_order";
  is_active: boolean | number;
};

type ReservationRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
  property_id: string;
  guest_id: string;
  room_id: string;
  bed_id?: string | null;
  room_type_id: string;
  reservation_code: string;
  check_in_date: string | Date;
  check_out_date: string | Date;
  status: ReservationStatus;
  source: string;
  adults: number | string;
  children: number | string;
  total_amount: number | string | null;
  paid_amount: number | string | null;
  payment_status?: ReservationPaymentStatus | null;
  payment_due_at?: string | Date | null;
  payment_confirmed_at?: string | Date | null;
  payment_confirmed_by_user_id?: string | null;
  cancellation_reason?: string | null;
  cancelled_at?: string | Date | null;
  cancelled_by?: string | null;
  manual_payment_method?: string | null;
  manual_payment_reference?: string | null;
  metadata?: string | Record<string, unknown> | null;
  notes: string | null;
};

export type GuestReservationStore = {
  provider: DatabaseProvider;
  close(): Promise<void>;
  listGuests(context: AuthContext, propertyId: string): Promise<GuestRecord[]>;
  getGuest(context: AuthContext, propertyId: string, guestId: string): Promise<GuestRecord>;
  createGuest(context: AuthContext, propertyId: string, input: GuestInput): Promise<GuestRecord>;
  updateGuest(context: AuthContext, propertyId: string, guestId: string, input: GuestInput): Promise<GuestRecord>;
  deleteGuest(context: AuthContext, propertyId: string, guestId: string): Promise<{ id: string; deleted: true }>;
  listReservations(context: AuthContext, propertyId: string): Promise<ReservationRecord[]>;
  getReservation(context: AuthContext, propertyId: string, reservationId: string): Promise<ReservationRecord>;
  createReservation(context: AuthContext, propertyId: string, input: ReservationInput): Promise<ReservationRecord>;
  listPaymentPending(context: AuthContext, propertyId: string): Promise<ReservationRecord[]>;
  findExpiredManualPaymentReservations(
    context: AuthContext,
    propertyId: string,
    now?: Date | string,
  ): Promise<ReservationRecord[]>;
  confirmManualPayment(
    context: AuthContext,
    propertyId: string,
    reservationId: string,
    input: ReservationInput,
    actorUserId: string,
  ): Promise<ReservationRecord>;
  expireManualPaymentReservation(
    context: AuthContext,
    propertyId: string,
    reservationId: string,
    actorUserId?: string,
    now?: Date | string,
  ): Promise<ReservationRecord>;
  updateReservation(
    context: AuthContext,
    propertyId: string,
    reservationId: string,
    input: ReservationInput,
  ): Promise<ReservationRecord>;
  deleteReservation(context: AuthContext, propertyId: string, reservationId: string): Promise<{ id: string; deleted: true }>;
};

const allowedReservationStatuses: readonly ReservationStatus[] = [
  "pending",
  "confirmed",
  "pre_checkin",
  "checked_in",
  "in_stay",
  "checked_out",
  "cancelled",
  "no_show",
  "blocked",
];

const allowedReservationPaymentStatuses: readonly ReservationPaymentStatus[] = [
  "pending",
  "manual_pending",
  "paid",
  "expired",
  "cancelled",
];

const allowedManualPaymentMethods = [
  "pix_manual",
  "bank_transfer",
  "deposit",
  "card_at_property",
  "pay_at_property",
  "external_link",
  "other",
] as const;

const blockingReservationStatuses: readonly ReservationStatus[] = [
  "pending",
  "confirmed",
  "pre_checkin",
  "checked_in",
  "in_stay",
  "blocked",
];

const checkedInReservationStatuses: readonly ReservationStatus[] = ["checked_in", "in_stay"];

const nowIso = () => new Date().toISOString();

const dateOnly = (value: string | Date) => (value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10));

const dateTimeIsoOrNull = (value: string | Date | null | undefined) => {
  if (!value) return null;
  const parsed = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
};

const maskDocumentNumber = (value: string | null) => {
  if (!value) return null;
  const digits = value.replace(/\D/g, "");
  if (!digits) return "***";
  return `***${digits.slice(-4)}`;
};

const cleanOptionalText = (value: unknown) => {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return text || null;
};

const cleanRequiredText = (value: unknown, code: string) => {
  const text = cleanOptionalText(value);
  if (!text) throw new SecurityError(400, code);
  return text;
};

const getInput = (input: Record<string, unknown>, ...keys: string[]) => {
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(input, key)) return input[key];
  }
  return undefined;
};

const hasInput = (input: Record<string, unknown>, ...keys: string[]) =>
  keys.some((key) => Object.prototype.hasOwnProperty.call(input, key));

const readStatus = <T extends string>(value: unknown, allowed: readonly T[], fallback: T, code: string) => {
  if (value === undefined || value === null || value === "") return fallback;
  if (allowed.includes(value as T)) return value as T;
  throw new SecurityError(400, code);
};

const readInt = (value: unknown, fallback: number, code: string, min = 0) => {
  const raw = value === undefined || value === null || value === "" ? fallback : Number(value);
  if (!Number.isInteger(raw) || raw < min) throw new SecurityError(400, code);
  return raw;
};

const readMoney = (value: unknown, fallback: number | null, code: string) => {
  if (value === undefined || value === null || value === "") return fallback;
  const raw = Number(value);
  if (!Number.isFinite(raw) || raw < 0) throw new SecurityError(400, code);
  return raw;
};

const readIsoDateTime = (value: unknown, fallback: string | null, code: string) => {
  if (value === undefined || value === null || value === "") return fallback;
  const parsed = new Date(String(value));
  if (Number.isNaN(parsed.getTime())) throw new SecurityError(400, code);
  return parsed.toISOString();
};

const readIsoDate = (value: unknown, fallback: string | undefined, code: string) => {
  const text = value === undefined || value === null || value === "" ? fallback : String(value).trim();
  if (!text || !/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new SecurityError(400, code);
  const parsed = new Date(`${text}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text) {
    throw new SecurityError(400, code);
  }
  return text;
};

const parseMetadata = (value: unknown): Record<string, unknown> => {
  if (!value) return {};
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
    } catch {
      return {};
    }
  }
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
};

const sanitizeReservationMetadata = (value: unknown): Record<string, unknown> => {
  const source = parseMetadata(value);
  return Object.fromEntries(
    Object.entries(source)
      .filter(([key]) => !/tenant|organization|workspace|property|password|token|secret|credential|authorization|cookie|pan|cvv|card/i.test(key))
      .map(([key, entry]) => [key, entry && typeof entry === "object" ? sanitizeReservationMetadata(entry) : entry]),
  );
};

const stringifyMetadata = (value: Record<string, unknown>) => JSON.stringify(sanitizeReservationMetadata(value));

const normalizeManualPaymentMethod = (value: unknown, fallback: string | null) => {
  const text = cleanOptionalText(value);
  if (!text) return fallback;
  const normalized = text.toLowerCase().trim().replace(/\s+/g, "_").replace(/-/g, "_");
  return (allowedManualPaymentMethods as readonly string[]).includes(normalized) ? normalized : "other";
};

const guestFromRow = (row: GuestRow): GuestRecord => ({
  id: row.id,
  tenantId: row.tenant_id,
  organizationId: row.organization_id,
  propertyId: row.property_id,
  fullName: row.full_name,
  email: row.email,
  phone: row.phone,
  documentType: row.document_type,
  documentNumberMasked: maskDocumentNumber(row.document_number),
  country: row.country,
  notes: row.notes,
  status: row.status,
});

const reservationFromRow = (row: ReservationRow): ReservationRecord => ({
  id: row.id,
  tenantId: row.tenant_id,
  organizationId: row.organization_id,
  propertyId: row.property_id,
  guestId: row.guest_id,
  roomId: row.room_id,
  bedId: row.bed_id || null,
  roomTypeId: row.room_type_id,
  reservationCode: row.reservation_code,
  checkInDate: dateOnly(row.check_in_date),
  checkOutDate: dateOnly(row.check_out_date),
  status: row.status,
  source: row.source,
  adults: Number(row.adults),
  children: Number(row.children),
  totalAmount: row.total_amount === null ? null : Number(row.total_amount),
  paidAmount: row.paid_amount === null ? null : Number(row.paid_amount),
  paymentStatus: row.payment_status || "pending",
  paymentDueAt: dateTimeIsoOrNull(row.payment_due_at),
  paymentConfirmedAt: dateTimeIsoOrNull(row.payment_confirmed_at),
  paymentConfirmedByUserId: row.payment_confirmed_by_user_id || null,
  cancellationReason: row.cancellation_reason || null,
  cancelledAt: dateTimeIsoOrNull(row.cancelled_at),
  cancelledBy: row.cancelled_by || null,
  manualPaymentMethod: row.manual_payment_method || null,
  manualPaymentReference: row.manual_payment_reference || null,
  metadata: sanitizeReservationMetadata(row.metadata),
  notes: row.notes,
});

const normalizeGuestInput = (input: GuestInput, existing?: GuestRecord) => {
  const source = input as Record<string, unknown>;
  return {
    fullName:
      getInput(source, "fullName", "full_name") === undefined && existing
        ? existing.fullName
        : cleanRequiredText(getInput(source, "fullName", "full_name"), "GUEST_NAME_REQUIRED"),
    email:
      getInput(source, "email") === undefined && existing ? existing.email : cleanOptionalText(getInput(source, "email")),
    phone:
      getInput(source, "phone") === undefined && existing ? existing.phone : cleanOptionalText(getInput(source, "phone")),
    documentType:
      getInput(source, "documentType", "document_type") === undefined && existing
        ? existing.documentType
        : cleanOptionalText(getInput(source, "documentType", "document_type")),
    documentNumber:
      getInput(source, "documentNumber", "document_number") === undefined && existing
        ? undefined
        : cleanOptionalText(getInput(source, "documentNumber", "document_number")),
    country:
      getInput(source, "country") === undefined && existing ? existing.country : cleanOptionalText(getInput(source, "country")),
    notes: getInput(source, "notes") === undefined && existing ? existing.notes : cleanOptionalText(getInput(source, "notes")),
    status: readStatus(getInput(source, "status"), ["active", "inactive"] as const, existing?.status ?? "active", "GUEST_STATUS_INVALID"),
  };
};

const normalizeReservationInput = (input: ReservationInput, existing?: ReservationRecord) => {
  const source = input as Record<string, unknown>;
  const paymentAction = String(getInput(source, "paymentAction", "payment_action") || "");
  const checkInDate = readIsoDate(
    getInput(source, "checkInDate", "check_in_date"),
    existing?.checkInDate,
    "RESERVATION_CHECK_IN_INVALID",
  );
  const checkOutDate = readIsoDate(
    getInput(source, "checkOutDate", "check_out_date"),
    existing?.checkOutDate,
    "RESERVATION_CHECK_OUT_INVALID",
  );
  if (checkOutDate <= checkInDate) throw new SecurityError(400, "RESERVATION_DATES_INVALID");

  const totalAmount = readMoney(getInput(source, "totalAmount", "total_amount"), existing?.totalAmount ?? null, "RESERVATION_AMOUNT_INVALID");
  const paidAmount = readMoney(getInput(source, "paidAmount", "paid_amount"), existing?.paidAmount ?? null, "RESERVATION_AMOUNT_INVALID");
  const status = readStatus(
    getInput(source, "status"),
    allowedReservationStatuses,
    existing?.status ?? "pending",
    "RESERVATION_STATUS_INVALID",
  );
  let paymentStatus = readStatus(
    getInput(source, "paymentStatus", "payment_status"),
    allowedReservationPaymentStatuses,
    existing?.paymentStatus ?? "pending",
    "RESERVATION_PAYMENT_STATUS_INVALID",
  );
  if (paymentAction === "confirm_payment") paymentStatus = "paid";
  else if (status === "cancelled") paymentStatus = paymentStatus === "paid" ? "paid" : "cancelled";
  else if ((totalAmount || 0) > 0 && (paidAmount || 0) >= (totalAmount || 0)) paymentStatus = "paid";

  const metadataInput = getInput(source, "metadata");
  const metadata =
    metadataInput === undefined && existing
      ? existing.metadata
      : {
          ...(existing?.metadata || {}),
          ...sanitizeReservationMetadata(metadataInput),
        };

  return {
    guestId:
      getInput(source, "guestId", "guest_id") === undefined && existing
        ? existing.guestId
        : cleanRequiredText(getInput(source, "guestId", "guest_id"), "RESERVATION_GUEST_REQUIRED"),
    roomId:
      getInput(source, "roomId", "room_id") === undefined && existing
        ? existing.roomId
        : cleanRequiredText(getInput(source, "roomId", "room_id"), "RESERVATION_ROOM_REQUIRED"),
    bedId:
      getInput(source, "bedId", "bed_id") === undefined && existing
        ? existing.bedId
        : cleanOptionalText(getInput(source, "bedId", "bed_id")),
    roomTypeId:
      getInput(source, "roomTypeId", "room_type_id") === undefined && existing
        ? existing.roomTypeId
        : cleanRequiredText(getInput(source, "roomTypeId", "room_type_id"), "RESERVATION_ROOM_TYPE_REQUIRED"),
    reservationCode:
      getInput(source, "reservationCode", "reservation_code") === undefined && existing
        ? existing.reservationCode
        : cleanOptionalText(getInput(source, "reservationCode", "reservation_code")) ||
          `RSV-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
    checkInDate,
    checkOutDate,
    status,
    source: cleanOptionalText(getInput(source, "source")) || existing?.source || "direct",
    adults: readInt(getInput(source, "adults"), existing?.adults ?? 1, "RESERVATION_GUEST_COUNT_INVALID"),
    children: readInt(getInput(source, "children"), existing?.children ?? 0, "RESERVATION_GUEST_COUNT_INVALID"),
    totalAmount,
    paidAmount,
    paymentStatus,
    paymentDueAt: readIsoDateTime(getInput(source, "paymentDueAt", "payment_due_at"), existing?.paymentDueAt ?? null, "RESERVATION_PAYMENT_DUE_AT_INVALID"),
    paymentConfirmedAt: readIsoDateTime(getInput(source, "paymentConfirmedAt", "payment_confirmed_at"), existing?.paymentConfirmedAt ?? null, "RESERVATION_PAYMENT_CONFIRMED_AT_INVALID"),
    paymentConfirmedByUserId:
      getInput(source, "paymentConfirmedByUserId", "payment_confirmed_by_user_id") === undefined && existing
        ? existing.paymentConfirmedByUserId
        : cleanOptionalText(getInput(source, "paymentConfirmedByUserId", "payment_confirmed_by_user_id")),
    cancellationReason:
      getInput(source, "cancellationReason", "cancellation_reason") === undefined && existing
        ? existing.cancellationReason
        : cleanOptionalText(getInput(source, "cancellationReason", "cancellation_reason")),
    cancelledAt: readIsoDateTime(getInput(source, "cancelledAt", "cancelled_at"), existing?.cancelledAt ?? null, "RESERVATION_CANCELLED_AT_INVALID"),
    cancelledBy:
      getInput(source, "cancelledBy", "cancelled_by") === undefined && existing
        ? existing.cancelledBy
        : cleanOptionalText(getInput(source, "cancelledBy", "cancelled_by")),
    manualPaymentMethod: normalizeManualPaymentMethod(
      getInput(source, "manualPaymentMethod", "manual_payment_method"),
      existing?.manualPaymentMethod ?? null,
    ),
    manualPaymentReference:
      getInput(source, "manualPaymentReference", "manual_payment_reference") === undefined && existing
        ? existing.manualPaymentReference
        : cleanOptionalText(getInput(source, "manualPaymentReference", "manual_payment_reference")),
    metadata,
    notes: getInput(source, "notes") === undefined && existing ? existing.notes : cleanOptionalText(getInput(source, "notes")),
  };
};

const isCheckedInReservationStatus = (status: ReservationStatus) =>
  checkedInReservationStatuses.includes(status);

const isFullyPaidReservation = (reservation: ReservationRecord) => {
  const total = Number(reservation.totalAmount || 0);
  const paid = Number(reservation.paidAmount || 0);
  return reservation.paymentStatus === "paid" || (total > 0 && paid >= total);
};

const assertReservationOperationalActions = (
  input: ReservationInput,
  existing: ReservationRecord,
  next: ReturnType<typeof normalizeReservationInput>,
) => {
  const source = input as Record<string, unknown>;
  const operationalAction = String(getInput(source, "operationalAction", "operational_action") || "");
  const paymentAction = String(getInput(source, "paymentAction", "payment_action") || "");
  const requestedStatus = hasInput(source, "status");

  if (paymentAction === "confirm_payment" && isFullyPaidReservation(existing)) {
    throw new SecurityError(409, "RESERVATION_PAYMENT_DUPLICATE");
  }

  const requestedCheckIn =
    operationalAction === "check_in" ||
    (requestedStatus && isCheckedInReservationStatus(next.status) && paymentAction !== "confirm_payment");
  if (requestedCheckIn && isCheckedInReservationStatus(existing.status)) {
    throw new SecurityError(409, "RESERVATION_CHECKIN_DUPLICATE");
  }
};

const sqlitePropertyWhere = (context: AuthContext) =>
  context.canAccessAllProperties || context.securityRole === "SUPER_ADMIN_ROOMIX"
    ? {
        sql: "p.id = ? AND p.tenant_id = ? AND p.status = 'active' AND p.deleted_at IS NULL",
        params: (propertyId: string) => [propertyId, context.tenantId],
      }
    : {
        sql: `p.id = ? AND p.tenant_id = ? AND p.status = 'active' AND p.deleted_at IS NULL
          AND EXISTS (
            SELECT 1 FROM user_property_access a
            WHERE a.tenant_id = p.tenant_id
              AND a.property_id = p.id
              AND a.user_id = ?
              AND a.status = 'active'
              AND a.deleted_at IS NULL
          )`,
        params: (propertyId: string) => [propertyId, context.tenantId, context.actorUserId],
      };

const postgresPropertyWhere = (context: AuthContext) =>
  context.canAccessAllProperties || context.securityRole === "SUPER_ADMIN_ROOMIX"
    ? {
        sql: "p.id = $1 AND p.tenant_id = $2 AND p.status = 'active' AND p.deleted_at IS NULL",
        params: (propertyId: string) => [propertyId, context.tenantId],
      }
    : {
        sql: `p.id = $1 AND p.tenant_id = $2 AND p.status = 'active' AND p.deleted_at IS NULL
          AND EXISTS (
            SELECT 1 FROM user_property_access a
            WHERE a.tenant_id = p.tenant_id
              AND a.property_id = p.id
              AND a.user_id = $3
              AND a.status = 'active'
              AND a.deleted_at IS NULL
          )`,
        params: (propertyId: string) => [propertyId, context.tenantId, context.actorUserId],
      };

export const createSqliteGuestReservationStore = (db = openRoomixDatabase()): GuestReservationStore => {
  const getPropertyRow = (context: AuthContext, propertyId: string) => {
    if (!propertyId) throw new SecurityError(400, "PROPERTY_REQUIRED");
    const baseRow = db
      .prepare(
        `SELECT id, tenant_id, organization_id, workspace_id
         FROM properties
         WHERE id = ? AND tenant_id = ? AND status = 'active' AND deleted_at IS NULL
         LIMIT 1`,
      )
      .get(propertyId, context.tenantId) as PropertyRow | undefined;
    if (!baseRow) throw new SecurityError(404, "PROPERTY_NOT_FOUND");

    const where = sqlitePropertyWhere(context);
    const row = db
      .prepare(`SELECT p.id, p.tenant_id, p.organization_id, p.workspace_id FROM properties p WHERE ${where.sql} LIMIT 1`)
      .get(...where.params(propertyId)) as PropertyRow | undefined;
    if (!row) throw new SecurityError(403, "PROPERTY_FORBIDDEN");
    return row;
  };

  const getGuestRow = (context: AuthContext, propertyId: string, guestId: string) => {
    getPropertyRow(context, propertyId);
    const row = db
      .prepare(
        `SELECT * FROM guests
         WHERE id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL
         LIMIT 1`,
      )
      .get(guestId, propertyId, context.tenantId) as GuestRow | undefined;
    if (!row) throw new SecurityError(404, "GUEST_NOT_FOUND");
    return row;
  };

  const getReservationRow = (context: AuthContext, propertyId: string, reservationId: string) => {
    getPropertyRow(context, propertyId);
    const row = db
      .prepare(
        `SELECT * FROM reservations
         WHERE id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL
         LIMIT 1`,
      )
      .get(reservationId, propertyId, context.tenantId) as ReservationRow | undefined;
    if (!row) throw new SecurityError(404, "RESERVATION_NOT_FOUND");
    return row;
  };

  const getRoomTypeRow = (context: AuthContext, propertyId: string, roomTypeId: string) => {
    const row = db
      .prepare(
        `SELECT id, tenant_id, organization_id, property_id, is_shared
         FROM room_types
         WHERE id = ? AND property_id = ? AND tenant_id = ? AND status = 'active' AND deleted_at IS NULL
         LIMIT 1`,
      )
      .get(roomTypeId, propertyId, context.tenantId) as RoomTypeRow | undefined;
    if (!row) throw new SecurityError(404, "ROOM_TYPE_NOT_FOUND");
    return row;
  };

  const getRoomRow = (context: AuthContext, propertyId: string, roomId: string) => {
    const row = db
      .prepare(
        `SELECT r.id, r.tenant_id, r.organization_id, r.property_id, r.room_type_id,
           rt.is_shared, r.status, r.maintenance_status, r.is_active
         FROM rooms r
         JOIN room_types rt
           ON rt.id = r.room_type_id
          AND rt.property_id = r.property_id
          AND rt.tenant_id = r.tenant_id
          AND rt.organization_id = r.organization_id
          AND rt.deleted_at IS NULL
         WHERE r.id = ? AND r.property_id = ? AND r.tenant_id = ? AND r.deleted_at IS NULL
         LIMIT 1`,
      )
      .get(roomId, propertyId, context.tenantId) as RoomRow | undefined;
    if (!row) throw new SecurityError(404, "ROOM_NOT_FOUND");
    return row;
  };

  const validateReservationLinks = (context: AuthContext, propertyId: string, data: ReturnType<typeof normalizeReservationInput>) => {
    getGuestRow(context, propertyId, data.guestId);
    const roomType = getRoomTypeRow(context, propertyId, data.roomTypeId);
    const room = getRoomRow(context, propertyId, data.roomId);
    if (room.room_type_id !== data.roomTypeId) throw new SecurityError(400, "ROOM_TYPE_MISMATCH");
    if (room.status !== "active" || room.is_active === 0 || room.is_active === false || room.maintenance_status === "out_of_order") {
      throw new SecurityError(409, "ROOM_UNAVAILABLE");
    }
    const isShared = room.is_shared === true || room.is_shared === 1 || roomType.is_shared === true || roomType.is_shared === 1;
    if (isShared) {
      if (!data.bedId) throw new SecurityError(400, "RESERVATION_BED_REQUIRED");
      const bed = db
        .prepare(
          `SELECT id FROM room_beds
           WHERE id = ? AND room_id = ? AND room_type_id = ? AND property_id = ?
             AND tenant_id = ? AND deleted_at IS NULL AND is_active = 1
           LIMIT 1`,
        )
        .get(data.bedId, data.roomId, data.roomTypeId, propertyId, context.tenantId);
      if (!bed) throw new SecurityError(404, "BED_NOT_FOUND");
      return;
    }
    if (data.bedId) throw new SecurityError(400, "RESERVATION_BED_NOT_ALLOWED");
  };

  const ensureNoReservationConflict = (
    context: AuthContext,
    propertyId: string,
    data: ReturnType<typeof normalizeReservationInput>,
    exceptReservationId?: string,
  ) => {
    if (!blockingReservationStatuses.includes(data.status)) return;
    const placeholders = blockingReservationStatuses.map(() => "?").join(", ");
    const existing = db
      .prepare(
        `SELECT id FROM reservations
         WHERE tenant_id = ?
           AND property_id = ?
           AND room_id = ?
           AND (
             (? IS NULL AND bed_id IS NULL)
             OR (? IS NOT NULL AND (bed_id = ? OR bed_id IS NULL))
           )
           AND deleted_at IS NULL
           AND status IN (${placeholders})
           AND check_in_date < ?
           AND check_out_date > ?
           AND (? IS NULL OR id <> ?)
         LIMIT 1`,
      )
      .get(
        context.tenantId,
        propertyId,
        data.roomId,
        data.bedId,
        data.bedId,
        data.bedId,
        ...blockingReservationStatuses,
        data.checkOutDate,
        data.checkInDate,
        exceptReservationId || null,
        exceptReservationId || null,
      );
    if (existing) throw new SecurityError(409, "RESERVATION_DATE_CONFLICT");
  };

  return {
    provider: "sqlite",
    async close() {
      db.close();
    },
    async listGuests(context, propertyId) {
      getPropertyRow(context, propertyId);
      return (
        db
          .prepare(
            `SELECT * FROM guests
             WHERE property_id = ? AND tenant_id = ? AND deleted_at IS NULL
             ORDER BY full_name ASC`,
          )
          .all(propertyId, context.tenantId) as GuestRow[]
      ).map(guestFromRow);
    },
    async getGuest(context, propertyId, guestId) {
      return guestFromRow(getGuestRow(context, propertyId, guestId));
    },
    async createGuest(context, propertyId, input) {
      const property = getPropertyRow(context, propertyId);
      const data = normalizeGuestInput(input);
      const id = crypto.randomUUID();
      db.prepare(
        `INSERT INTO guests (
          id, tenant_id, organization_id, property_id, full_name, email, phone,
          document_type, document_number, country, notes, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        property.tenant_id,
        property.organization_id,
        property.id,
        data.fullName,
        data.email,
        data.phone,
        data.documentType,
        data.documentNumber ?? null,
        data.country,
        data.notes,
        data.status,
        nowIso(),
        nowIso(),
      );
      return guestFromRow(getGuestRow(context, propertyId, id));
    },
    async updateGuest(context, propertyId, guestId, input) {
      const existingRow = getGuestRow(context, propertyId, guestId);
      const existing = guestFromRow(existingRow);
      const data = normalizeGuestInput(input, existing);
      db.prepare(
        `UPDATE guests
         SET full_name = ?, email = ?, phone = ?, document_type = ?,
             document_number = COALESCE(?, document_number), country = ?, notes = ?, status = ?, updated_at = ?
         WHERE id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL`,
      ).run(
        data.fullName,
        data.email,
        data.phone,
        data.documentType,
        data.documentNumber,
        data.country,
        data.notes,
        data.status,
        nowIso(),
        guestId,
        propertyId,
        context.tenantId,
      );
      return guestFromRow(getGuestRow(context, propertyId, guestId));
    },
    async deleteGuest(context, propertyId, guestId) {
      getGuestRow(context, propertyId, guestId);
      db.prepare(
        `UPDATE guests
         SET deleted_at = ?, updated_at = ?, status = 'inactive'
         WHERE id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL`,
      ).run(nowIso(), nowIso(), guestId, propertyId, context.tenantId);
      return { id: guestId, deleted: true };
    },
    async listReservations(context, propertyId) {
      getPropertyRow(context, propertyId);
      return (
        db
          .prepare(
            `SELECT * FROM reservations
             WHERE property_id = ? AND tenant_id = ? AND deleted_at IS NULL
             ORDER BY check_in_date DESC, created_at DESC`,
          )
          .all(propertyId, context.tenantId) as ReservationRow[]
      ).map(reservationFromRow);
    },
    async getReservation(context, propertyId, reservationId) {
      return reservationFromRow(getReservationRow(context, propertyId, reservationId));
    },
    async listPaymentPending(context, propertyId) {
      getPropertyRow(context, propertyId);
      return (
        db
          .prepare(
            `SELECT * FROM reservations
             WHERE property_id = ? AND tenant_id = ? AND deleted_at IS NULL
               AND source = 'roomix_direct'
               AND payment_status IN ('pending', 'manual_pending')
             ORDER BY payment_due_at ASC, check_in_date ASC`,
          )
          .all(propertyId, context.tenantId) as ReservationRow[]
      ).map(reservationFromRow);
    },
    async findExpiredManualPaymentReservations(context, propertyId, now = new Date()) {
      getPropertyRow(context, propertyId);
      const deadline = now instanceof Date ? now.toISOString() : new Date(String(now)).toISOString();
      return (
        db
          .prepare(
            `SELECT * FROM reservations
             WHERE property_id = ? AND tenant_id = ? AND deleted_at IS NULL
               AND source = 'roomix_direct'
               AND payment_status IN ('pending', 'manual_pending')
               AND payment_due_at IS NOT NULL
               AND payment_due_at <= ?
               AND status NOT IN ('cancelled', 'no_show')
             ORDER BY payment_due_at ASC, check_in_date ASC`,
          )
          .all(propertyId, context.tenantId, deadline) as ReservationRow[]
      ).map(reservationFromRow);
    },
    async createReservation(context, propertyId, input) {
      const property = getPropertyRow(context, propertyId);
      const data = normalizeReservationInput(input);
      validateReservationLinks(context, propertyId, data);
      ensureNoReservationConflict(context, propertyId, data);
      const id = crypto.randomUUID();
      db.prepare(
        `INSERT INTO reservations (
          id, tenant_id, organization_id, property_id, guest_id, room_id, bed_id, room_type_id,
          reservation_code, check_in_date, check_out_date, status, source, adults, children,
          total_amount, paid_amount, payment_status, payment_due_at, payment_confirmed_at,
          payment_confirmed_by_user_id, cancellation_reason, cancelled_at, cancelled_by,
          manual_payment_method, manual_payment_reference, metadata, notes, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        property.tenant_id,
        property.organization_id,
        property.id,
        data.guestId,
        data.roomId,
        data.bedId,
        data.roomTypeId,
        data.reservationCode,
        data.checkInDate,
        data.checkOutDate,
        data.status,
        data.source,
        data.adults,
        data.children,
        data.totalAmount,
        data.paidAmount,
        data.paymentStatus,
        data.paymentDueAt,
        data.paymentConfirmedAt,
        data.paymentConfirmedByUserId,
        data.cancellationReason,
        data.cancelledAt,
        data.cancelledBy,
        data.manualPaymentMethod,
        data.manualPaymentReference,
        stringifyMetadata(data.metadata),
        data.notes,
        nowIso(),
        nowIso(),
      );
      return reservationFromRow(getReservationRow(context, propertyId, id));
    },
    async updateReservation(context, propertyId, reservationId, input) {
      const existing = reservationFromRow(getReservationRow(context, propertyId, reservationId));
      const data = normalizeReservationInput(input, existing);
      assertReservationOperationalActions(input, existing, data);
      validateReservationLinks(context, propertyId, data);
      ensureNoReservationConflict(context, propertyId, data, reservationId);
      db.prepare(
        `UPDATE reservations
         SET guest_id = ?, room_id = ?, bed_id = ?, room_type_id = ?, reservation_code = ?,
             check_in_date = ?, check_out_date = ?, status = ?, source = ?,
             adults = ?, children = ?, total_amount = ?, paid_amount = ?, payment_status = ?,
             payment_due_at = ?, payment_confirmed_at = ?, payment_confirmed_by_user_id = ?,
             cancellation_reason = ?, cancelled_at = ?, cancelled_by = ?, manual_payment_method = ?,
             manual_payment_reference = ?, metadata = ?, notes = ?, updated_at = ?
         WHERE id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL`,
      ).run(
        data.guestId,
        data.roomId,
        data.bedId,
        data.roomTypeId,
        data.reservationCode,
        data.checkInDate,
        data.checkOutDate,
        data.status,
        data.source,
        data.adults,
        data.children,
        data.totalAmount,
        data.paidAmount,
        data.paymentStatus,
        data.paymentDueAt,
        data.paymentConfirmedAt,
        data.paymentConfirmedByUserId,
        data.cancellationReason,
        data.cancelledAt,
        data.cancelledBy,
        data.manualPaymentMethod,
        data.manualPaymentReference,
        stringifyMetadata(data.metadata),
        data.notes,
        nowIso(),
        reservationId,
        propertyId,
        context.tenantId,
      );
      return reservationFromRow(getReservationRow(context, propertyId, reservationId));
    },
    async confirmManualPayment(context, propertyId, reservationId, input, actorUserId) {
      const existing = reservationFromRow(getReservationRow(context, propertyId, reservationId));
      if (existing.paymentStatus === "paid" || isFullyPaidReservation(existing)) {
        throw new SecurityError(409, "RESERVATION_PAYMENT_DUPLICATE");
      }
      if (existing.status === "cancelled" || existing.paymentStatus === "expired" || existing.paymentStatus === "cancelled") {
        throw new SecurityError(409, "RESERVATION_PAYMENT_NOT_CONFIRMABLE");
      }
      const source = input as Record<string, unknown>;
      const total = existing.totalAmount ?? 0;
      const paidAmount = total > 0 ? total : existing.paidAmount;
      const metadata = {
        ...existing.metadata,
        ...sanitizeReservationMetadata(getInput(source, "metadata")),
        manualPaymentConfirmed: true,
      };
      db.prepare(
        `UPDATE reservations
         SET status = CASE WHEN status = 'pending' THEN 'confirmed' ELSE status END,
             paid_amount = ?, payment_status = 'paid', payment_confirmed_at = ?,
             payment_confirmed_by_user_id = ?, manual_payment_method = ?,
             manual_payment_reference = ?, metadata = ?, updated_at = ?
         WHERE id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL`,
      ).run(
        paidAmount,
        nowIso(),
        actorUserId,
        normalizeManualPaymentMethod(getInput(source, "manualPaymentMethod", "manual_payment_method"), existing.manualPaymentMethod || "other"),
        cleanOptionalText(getInput(source, "manualPaymentReference", "manual_payment_reference")) || existing.manualPaymentReference,
        stringifyMetadata(metadata),
        nowIso(),
        reservationId,
        propertyId,
        context.tenantId,
      );
      return reservationFromRow(getReservationRow(context, propertyId, reservationId));
    },
    async expireManualPaymentReservation(context, propertyId, reservationId, actorUserId = "system", now = new Date()) {
      const existing = reservationFromRow(getReservationRow(context, propertyId, reservationId));
      if (existing.paymentStatus === "paid") throw new SecurityError(409, "RESERVATION_PAYMENT_ALREADY_PAID");
      if (existing.status === "cancelled" || existing.paymentStatus === "expired" || existing.paymentStatus === "cancelled") {
        return existing;
      }
      const deadline = now instanceof Date ? now.toISOString() : new Date(String(now)).toISOString();
      if (existing.paymentDueAt && existing.paymentDueAt > deadline) {
        throw new SecurityError(409, "RESERVATION_PAYMENT_NOT_EXPIRED");
      }
      const metadata = {
        ...existing.metadata,
        event: "reservation_cancelled_payment_timeout",
      };
      db.prepare(
        `UPDATE reservations
         SET status = 'cancelled', payment_status = 'expired', cancellation_reason = 'payment_timeout',
             cancelled_at = ?, cancelled_by = ?, metadata = ?, updated_at = ?
         WHERE id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL`,
      ).run(deadline, actorUserId, stringifyMetadata(metadata), nowIso(), reservationId, propertyId, context.tenantId);
      return reservationFromRow(getReservationRow(context, propertyId, reservationId));
    },
    async deleteReservation(context, propertyId, reservationId) {
      getReservationRow(context, propertyId, reservationId);
      db.prepare(
        `UPDATE reservations
         SET deleted_at = ?, updated_at = ?, status = 'cancelled'
         WHERE id = ? AND property_id = ? AND tenant_id = ? AND deleted_at IS NULL`,
      ).run(nowIso(), nowIso(), reservationId, propertyId, context.tenantId);
      return { id: reservationId, deleted: true };
    },
  };
};

export const createPostgresGuestReservationStore = (pool = openPostgresPool()): GuestReservationStore => {
  const getPropertyRow = async (context: AuthContext, propertyId: string) => {
    if (!propertyId) throw new SecurityError(400, "PROPERTY_REQUIRED");
    const baseResult = await pool.query<PropertyRow>(
      `SELECT id, tenant_id, organization_id, workspace_id
       FROM properties
       WHERE id = $1 AND tenant_id = $2 AND status = 'active' AND deleted_at IS NULL
       LIMIT 1`,
      [propertyId, context.tenantId],
    );
    if (!baseResult.rows[0]) throw new SecurityError(404, "PROPERTY_NOT_FOUND");

    const where = postgresPropertyWhere(context);
    const result = await pool.query<PropertyRow>(
      `SELECT p.id, p.tenant_id, p.organization_id, p.workspace_id FROM properties p WHERE ${where.sql} LIMIT 1`,
      where.params(propertyId),
    );
    const row = result.rows[0];
    if (!row) throw new SecurityError(403, "PROPERTY_FORBIDDEN");
    return row;
  };

  const getGuestRow = async (context: AuthContext, propertyId: string, guestId: string) => {
    await getPropertyRow(context, propertyId);
    const result = await pool.query<GuestRow>(
      `SELECT * FROM guests
       WHERE id = $1 AND property_id = $2 AND tenant_id = $3 AND deleted_at IS NULL
       LIMIT 1`,
      [guestId, propertyId, context.tenantId],
    );
    const row = result.rows[0];
    if (!row) throw new SecurityError(404, "GUEST_NOT_FOUND");
    return row;
  };

  const getReservationRow = async (context: AuthContext, propertyId: string, reservationId: string) => {
    await getPropertyRow(context, propertyId);
    const result = await pool.query<ReservationRow>(
      `SELECT * FROM reservations
       WHERE id = $1 AND property_id = $2 AND tenant_id = $3 AND deleted_at IS NULL
       LIMIT 1`,
      [reservationId, propertyId, context.tenantId],
    );
    const row = result.rows[0];
    if (!row) throw new SecurityError(404, "RESERVATION_NOT_FOUND");
    return row;
  };

  const getRoomTypeRow = async (context: AuthContext, propertyId: string, roomTypeId: string) => {
    const result = await pool.query<RoomTypeRow>(
      `SELECT id, tenant_id, organization_id, property_id, is_shared
       FROM room_types
       WHERE id = $1 AND property_id = $2 AND tenant_id = $3 AND status = 'active' AND deleted_at IS NULL
       LIMIT 1`,
      [roomTypeId, propertyId, context.tenantId],
    );
    const row = result.rows[0];
    if (!row) throw new SecurityError(404, "ROOM_TYPE_NOT_FOUND");
    return row;
  };

  const getRoomRow = async (context: AuthContext, propertyId: string, roomId: string) => {
    const result = await pool.query<RoomRow>(
      `SELECT r.id, r.tenant_id, r.organization_id, r.property_id, r.room_type_id,
              rt.is_shared, r.status, r.maintenance_status, r.is_active
       FROM rooms r
       JOIN room_types rt
         ON rt.id = r.room_type_id
        AND rt.property_id = r.property_id
        AND rt.tenant_id = r.tenant_id
        AND rt.deleted_at IS NULL
       WHERE r.id = $1 AND r.property_id = $2 AND r.tenant_id = $3 AND r.deleted_at IS NULL
       LIMIT 1`,
      [roomId, propertyId, context.tenantId],
    );
    const row = result.rows[0];
    if (!row) throw new SecurityError(404, "ROOM_NOT_FOUND");
    return row;
  };

  const validateReservationLinks = async (context: AuthContext, propertyId: string, data: ReturnType<typeof normalizeReservationInput>) => {
    await getGuestRow(context, propertyId, data.guestId);
    const roomType = await getRoomTypeRow(context, propertyId, data.roomTypeId);
    const room = await getRoomRow(context, propertyId, data.roomId);
    if (room.room_type_id !== data.roomTypeId) throw new SecurityError(400, "ROOM_TYPE_MISMATCH");
    if (room.status !== "active" || room.is_active === false || room.is_active === 0 || room.maintenance_status === "out_of_order") {
      throw new SecurityError(409, "ROOM_UNAVAILABLE");
    }
    const isShared = room.is_shared === true || room.is_shared === 1 || roomType.is_shared === true || roomType.is_shared === 1;
    if (isShared) {
      if (!data.bedId) throw new SecurityError(400, "RESERVATION_BED_REQUIRED");
      const bed = await pool.query<{ id: string }>(
        `SELECT id FROM room_beds
         WHERE id = $1 AND room_id = $2 AND room_type_id = $3 AND property_id = $4
           AND tenant_id = $5 AND deleted_at IS NULL AND is_active = true
         LIMIT 1`,
        [data.bedId, data.roomId, data.roomTypeId, propertyId, context.tenantId],
      );
      if (!bed.rows[0]) throw new SecurityError(404, "BED_NOT_FOUND");
      return;
    }
    if (data.bedId) throw new SecurityError(400, "RESERVATION_BED_NOT_ALLOWED");
  };

  const ensureNoReservationConflict = async (
    context: AuthContext,
    propertyId: string,
    data: ReturnType<typeof normalizeReservationInput>,
    exceptReservationId?: string,
  ) => {
    if (!blockingReservationStatuses.includes(data.status)) return;
    const result = await pool.query<{ id: string }>(
      `SELECT id FROM reservations
       WHERE tenant_id = $1
         AND property_id = $2
         AND room_id = $3
         AND (
           ($4::text IS NULL AND bed_id IS NULL)
           OR ($4::text IS NOT NULL AND (bed_id = $4::text OR bed_id IS NULL))
         )
         AND deleted_at IS NULL
         AND status = ANY($5::text[])
         AND check_in_date < $6::date
         AND check_out_date > $7::date
         AND ($8::text IS NULL OR id <> $8)
       LIMIT 1`,
      [
        context.tenantId,
        propertyId,
        data.roomId,
        data.bedId,
        [...blockingReservationStatuses],
        data.checkOutDate,
        data.checkInDate,
        exceptReservationId || null,
      ],
    );
    if (result.rows[0]) throw new SecurityError(409, "RESERVATION_DATE_CONFLICT");
  };

  return {
    provider: "postgres",
    async close() {
      await closePostgresPool(pool);
    },
    async listGuests(context, propertyId) {
      await getPropertyRow(context, propertyId);
      const result = await pool.query<GuestRow>(
        `SELECT * FROM guests
         WHERE property_id = $1 AND tenant_id = $2 AND deleted_at IS NULL
         ORDER BY full_name ASC`,
        [propertyId, context.tenantId],
      );
      return result.rows.map(guestFromRow);
    },
    async getGuest(context, propertyId, guestId) {
      return guestFromRow(await getGuestRow(context, propertyId, guestId));
    },
    async createGuest(context, propertyId, input) {
      const property = await getPropertyRow(context, propertyId);
      const data = normalizeGuestInput(input);
      const id = crypto.randomUUID();
      await pool.query(
        `INSERT INTO guests (
          id, tenant_id, organization_id, property_id, full_name, email, phone,
          document_type, document_number, country, notes, status
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          id,
          property.tenant_id,
          property.organization_id,
          property.id,
          data.fullName,
          data.email,
          data.phone,
          data.documentType,
          data.documentNumber ?? null,
          data.country,
          data.notes,
          data.status,
        ],
      );
      return guestFromRow(await getGuestRow(context, propertyId, id));
    },
    async updateGuest(context, propertyId, guestId, input) {
      const existing = guestFromRow(await getGuestRow(context, propertyId, guestId));
      const data = normalizeGuestInput(input, existing);
      await pool.query(
        `UPDATE guests
         SET full_name = $1, email = $2, phone = $3, document_type = $4,
             document_number = COALESCE($5, document_number), country = $6, notes = $7,
             status = $8, updated_at = now()
         WHERE id = $9 AND property_id = $10 AND tenant_id = $11 AND deleted_at IS NULL`,
        [
          data.fullName,
          data.email,
          data.phone,
          data.documentType,
          data.documentNumber,
          data.country,
          data.notes,
          data.status,
          guestId,
          propertyId,
          context.tenantId,
        ],
      );
      return guestFromRow(await getGuestRow(context, propertyId, guestId));
    },
    async deleteGuest(context, propertyId, guestId) {
      await getGuestRow(context, propertyId, guestId);
      await pool.query(
        `UPDATE guests
         SET deleted_at = now(), updated_at = now(), status = 'inactive'
         WHERE id = $1 AND property_id = $2 AND tenant_id = $3 AND deleted_at IS NULL`,
        [guestId, propertyId, context.tenantId],
      );
      return { id: guestId, deleted: true };
    },
    async listReservations(context, propertyId) {
      await getPropertyRow(context, propertyId);
      const result = await pool.query<ReservationRow>(
        `SELECT * FROM reservations
         WHERE property_id = $1 AND tenant_id = $2 AND deleted_at IS NULL
         ORDER BY check_in_date DESC, created_at DESC`,
        [propertyId, context.tenantId],
      );
      return result.rows.map(reservationFromRow);
    },
    async getReservation(context, propertyId, reservationId) {
      return reservationFromRow(await getReservationRow(context, propertyId, reservationId));
    },
    async listPaymentPending(context, propertyId) {
      await getPropertyRow(context, propertyId);
      const result = await pool.query<ReservationRow>(
        `SELECT * FROM reservations
         WHERE property_id = $1 AND tenant_id = $2 AND deleted_at IS NULL
           AND source = 'roomix_direct'
           AND payment_status IN ('pending', 'manual_pending')
         ORDER BY payment_due_at ASC, check_in_date ASC`,
        [propertyId, context.tenantId],
      );
      return result.rows.map(reservationFromRow);
    },
    async findExpiredManualPaymentReservations(context, propertyId, now = new Date()) {
      await getPropertyRow(context, propertyId);
      const deadline = now instanceof Date ? now.toISOString() : new Date(String(now)).toISOString();
      const result = await pool.query<ReservationRow>(
        `SELECT * FROM reservations
         WHERE property_id = $1 AND tenant_id = $2 AND deleted_at IS NULL
           AND source = 'roomix_direct'
           AND payment_status IN ('pending', 'manual_pending')
           AND payment_due_at IS NOT NULL
           AND payment_due_at <= $3::timestamptz
           AND status NOT IN ('cancelled', 'no_show')
         ORDER BY payment_due_at ASC, check_in_date ASC`,
        [propertyId, context.tenantId, deadline],
      );
      return result.rows.map(reservationFromRow);
    },
    async createReservation(context, propertyId, input) {
      const property = await getPropertyRow(context, propertyId);
      const data = normalizeReservationInput(input);
      await validateReservationLinks(context, propertyId, data);
      await ensureNoReservationConflict(context, propertyId, data);
      const id = crypto.randomUUID();
      await pool.query(
        `INSERT INTO reservations (
          id, tenant_id, organization_id, property_id, guest_id, room_id, bed_id, room_type_id,
          reservation_code, check_in_date, check_out_date, status, source, adults, children,
          total_amount, paid_amount, payment_status, payment_due_at, payment_confirmed_at,
          payment_confirmed_by_user_id, cancellation_reason, cancelled_at, cancelled_by,
          manual_payment_method, manual_payment_reference, metadata, notes
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::date, $11::date, $12, $13, $14, $15, $16, $17, $18, $19::timestamptz, $20::timestamptz, $21, $22, $23::timestamptz, $24, $25, $26, $27::jsonb, $28)`,
        [
          id,
          property.tenant_id,
          property.organization_id,
          property.id,
          data.guestId,
          data.roomId,
          data.bedId,
          data.roomTypeId,
          data.reservationCode,
          data.checkInDate,
          data.checkOutDate,
          data.status,
          data.source,
          data.adults,
          data.children,
          data.totalAmount,
          data.paidAmount,
          data.paymentStatus,
          data.paymentDueAt,
          data.paymentConfirmedAt,
          data.paymentConfirmedByUserId,
          data.cancellationReason,
          data.cancelledAt,
          data.cancelledBy,
          data.manualPaymentMethod,
          data.manualPaymentReference,
          stringifyMetadata(data.metadata),
          data.notes,
        ],
      );
      return reservationFromRow(await getReservationRow(context, propertyId, id));
    },
    async updateReservation(context, propertyId, reservationId, input) {
      const existing = reservationFromRow(await getReservationRow(context, propertyId, reservationId));
      const data = normalizeReservationInput(input, existing);
      assertReservationOperationalActions(input, existing, data);
      await validateReservationLinks(context, propertyId, data);
      await ensureNoReservationConflict(context, propertyId, data, reservationId);
      await pool.query(
        `UPDATE reservations
         SET guest_id = $1, room_id = $2, bed_id = $3, room_type_id = $4, reservation_code = $5,
             check_in_date = $6::date, check_out_date = $7::date, status = $8, source = $9,
             adults = $10, children = $11, total_amount = $12, paid_amount = $13,
             payment_status = $14, payment_due_at = $15::timestamptz,
             payment_confirmed_at = $16::timestamptz, payment_confirmed_by_user_id = $17,
             cancellation_reason = $18, cancelled_at = $19::timestamptz, cancelled_by = $20,
             manual_payment_method = $21, manual_payment_reference = $22, metadata = $23::jsonb,
             notes = $24,
             updated_at = now()
         WHERE id = $25 AND property_id = $26 AND tenant_id = $27 AND deleted_at IS NULL`,
        [
          data.guestId,
          data.roomId,
          data.bedId,
          data.roomTypeId,
          data.reservationCode,
          data.checkInDate,
          data.checkOutDate,
          data.status,
          data.source,
          data.adults,
          data.children,
          data.totalAmount,
          data.paidAmount,
          data.paymentStatus,
          data.paymentDueAt,
          data.paymentConfirmedAt,
          data.paymentConfirmedByUserId,
          data.cancellationReason,
          data.cancelledAt,
          data.cancelledBy,
          data.manualPaymentMethod,
          data.manualPaymentReference,
          stringifyMetadata(data.metadata),
          data.notes,
          reservationId,
          propertyId,
          context.tenantId,
        ],
      );
      return reservationFromRow(await getReservationRow(context, propertyId, reservationId));
    },
    async confirmManualPayment(context, propertyId, reservationId, input, actorUserId) {
      const existing = reservationFromRow(await getReservationRow(context, propertyId, reservationId));
      if (existing.paymentStatus === "paid" || isFullyPaidReservation(existing)) {
        throw new SecurityError(409, "RESERVATION_PAYMENT_DUPLICATE");
      }
      if (existing.status === "cancelled" || existing.paymentStatus === "expired" || existing.paymentStatus === "cancelled") {
        throw new SecurityError(409, "RESERVATION_PAYMENT_NOT_CONFIRMABLE");
      }
      const source = input as Record<string, unknown>;
      const total = existing.totalAmount ?? 0;
      const paidAmount = total > 0 ? total : existing.paidAmount;
      const metadata = {
        ...existing.metadata,
        ...sanitizeReservationMetadata(getInput(source, "metadata")),
        manualPaymentConfirmed: true,
      };
      await pool.query(
        `UPDATE reservations
         SET status = CASE WHEN status = 'pending' THEN 'confirmed' ELSE status END,
             paid_amount = $1, payment_status = 'paid', payment_confirmed_at = now(),
             payment_confirmed_by_user_id = $2, manual_payment_method = $3,
             manual_payment_reference = $4, metadata = $5::jsonb, updated_at = now()
         WHERE id = $6 AND property_id = $7 AND tenant_id = $8 AND deleted_at IS NULL`,
        [
          paidAmount,
          actorUserId,
          normalizeManualPaymentMethod(getInput(source, "manualPaymentMethod", "manual_payment_method"), existing.manualPaymentMethod || "other"),
          cleanOptionalText(getInput(source, "manualPaymentReference", "manual_payment_reference")) || existing.manualPaymentReference,
          stringifyMetadata(metadata),
          reservationId,
          propertyId,
          context.tenantId,
        ],
      );
      return reservationFromRow(await getReservationRow(context, propertyId, reservationId));
    },
    async expireManualPaymentReservation(context, propertyId, reservationId, actorUserId = "system", now = new Date()) {
      const existing = reservationFromRow(await getReservationRow(context, propertyId, reservationId));
      if (existing.paymentStatus === "paid") throw new SecurityError(409, "RESERVATION_PAYMENT_ALREADY_PAID");
      if (existing.status === "cancelled" || existing.paymentStatus === "expired" || existing.paymentStatus === "cancelled") {
        return existing;
      }
      const deadline = now instanceof Date ? now.toISOString() : new Date(String(now)).toISOString();
      if (existing.paymentDueAt && existing.paymentDueAt > deadline) {
        throw new SecurityError(409, "RESERVATION_PAYMENT_NOT_EXPIRED");
      }
      const metadata = {
        ...existing.metadata,
        event: "reservation_cancelled_payment_timeout",
      };
      await pool.query(
        `UPDATE reservations
         SET status = 'cancelled', payment_status = 'expired', cancellation_reason = 'payment_timeout',
             cancelled_at = $1::timestamptz, cancelled_by = $2, metadata = $3::jsonb, updated_at = now()
         WHERE id = $4 AND property_id = $5 AND tenant_id = $6 AND deleted_at IS NULL`,
        [deadline, actorUserId, stringifyMetadata(metadata), reservationId, propertyId, context.tenantId],
      );
      return reservationFromRow(await getReservationRow(context, propertyId, reservationId));
    },
    async deleteReservation(context, propertyId, reservationId) {
      await getReservationRow(context, propertyId, reservationId);
      await pool.query(
        `UPDATE reservations
         SET deleted_at = now(), updated_at = now(), status = 'cancelled'
         WHERE id = $1 AND property_id = $2 AND tenant_id = $3 AND deleted_at IS NULL`,
        [reservationId, propertyId, context.tenantId],
      );
      return { id: reservationId, deleted: true };
    },
  };
};

export const createConfiguredGuestReservationStore = () =>
  getDatabaseProvider() === "postgres" ? createPostgresGuestReservationStore() : createSqliteGuestReservationStore();
