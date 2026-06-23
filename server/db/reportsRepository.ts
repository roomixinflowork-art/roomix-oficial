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

// ---------------------------------------------------------------------------
// Reports aggregation repository (READ-ONLY).
//
// Every query in this module is TENANT-SCOPED following the exact same
// convention used by server/db/guestReservationRepository.ts:
//   - A property row is resolved first via getPropertyRow, which enforces
//     tenant_id = context.tenantId AND (canAccessAllProperties OR an active
//     user_property_access row exists for context.actorUserId).
//   - Every aggregation query then filters by
//       property_id = <resolved property> AND tenant_id = context.tenantId
//     so no aggregate can ever cross a tenant or property boundary.
//
// All endpoints in server.ts additionally pass through requireDbPropertyAccess
// (assertUserPropertyAccess) before calling this repository — defense in depth.
// ---------------------------------------------------------------------------

export type ReportType =
  | "summary"
  | "occupancy"
  | "financial"
  | "channels"
  | "reservations"
  | "guests"
  | "cancellations";

export const REPORT_TYPES: readonly ReportType[] = [
  "summary",
  "occupancy",
  "financial",
  "channels",
  "reservations",
  "guests",
  "cancellations",
];

// Reports that are considered "advanced" and gated by advancedReportLimit.
// "summary" is always available (basic resume) on every plan.
export const ADVANCED_REPORT_TYPES: readonly ReportType[] = [
  "occupancy",
  "financial",
  "channels",
  "reservations",
  "guests",
  "cancellations",
];

export type ReportRange = {
  from: string; // YYYY-MM-DD inclusive
  to: string; // YYYY-MM-DD inclusive
  days: number;
};

export type ReportFilters = {
  status?: string;
  source?: string;
};

export type SummaryReport = {
  type: "summary";
  range: ReportRange;
  totals: {
    reservations: number;
    activeReservations: number;
    cancellations: number;
    noShows: number;
    checkIns: number;
    checkOuts: number;
    expectedRevenue: number;
    receivedRevenue: number;
    pendingRevenue: number;
    occupancyRate: number; // 0..100
    adr: number; // average daily rate
    revpar: number; // revenue per available room
    roomNightsSold: number;
    roomNightsAvailable: number;
  };
};

export type OccupancyReport = {
  type: "occupancy";
  range: ReportRange;
  totals: {
    occupancyRate: number;
    roomNightsSold: number;
    roomNightsAvailable: number;
    activeRooms: number;
  };
  byRoomType: Array<{
    roomTypeId: string;
    roomTypeName: string;
    reservations: number;
    roomNightsSold: number;
  }>;
};

export type FinancialReport = {
  type: "financial";
  range: ReportRange;
  totals: {
    expectedRevenue: number;
    receivedRevenue: number;
    pendingRevenue: number;
    adr: number;
    revpar: number;
    roomNightsSold: number;
    roomNightsAvailable: number;
    paidReservations: number;
    pendingReservations: number;
  };
  byStatus: Array<{ paymentStatus: string; count: number; expected: number; received: number }>;
};

export type ChannelsReport = {
  type: "channels";
  range: ReportRange;
  totals: { reservations: number; expectedRevenue: number };
  bySource: Array<{
    source: string;
    reservations: number;
    expectedRevenue: number;
    receivedRevenue: number;
    sharePct: number;
  }>;
};

export type ReservationListRow = {
  id: string;
  reservationCode: string;
  guestName: string;
  roomTypeName: string;
  checkInDate: string;
  checkOutDate: string;
  nights: number;
  status: string;
  source: string;
  totalAmount: number;
  paidAmount: number;
  paymentStatus: string;
};

export type ReservationsReport = {
  type: "reservations";
  range: ReportRange;
  totals: { reservations: number; rows: number };
  rows: ReservationListRow[];
};

export type GuestsReport = {
  type: "guests";
  range: ReportRange;
  totals: { uniqueGuests: number; returningGuests: number; reservations: number };
  topGuests: Array<{
    guestId: string;
    guestName: string;
    reservations: number;
    nights: number;
    totalSpent: number;
  }>;
  byCountry: Array<{ country: string; reservations: number }>;
};

export type CancellationsReport = {
  type: "cancellations";
  range: ReportRange;
  totals: {
    cancellations: number;
    noShows: number;
    lostRevenue: number;
    cancellationRate: number; // 0..100 of all reservations in range
  };
  byReason: Array<{ reason: string; count: number }>;
  rows: ReservationListRow[];
};

export type ReportResult =
  | SummaryReport
  | OccupancyReport
  | FinancialReport
  | ChannelsReport
  | ReservationsReport
  | GuestsReport
  | CancellationsReport;

export type PulseAlert = {
  id: string;
  severity: "info" | "warning" | "critical";
  code: string;
  count: number;
};

export type OperationalPulse = {
  date: string;
  occupancy: {
    occupiedRooms: number;
    activeRooms: number;
    occupancyRate: number;
  };
  arrivals: { total: number; pending: number; checkedIn: number };
  departures: { total: number; pending: number; checkedOut: number };
  housekeeping: { dirtyRooms: number; pendingTasks: number; inProgressTasks: number };
  payments: { pendingReservations: number; pendingAmount: number };
  fnrh: { missingFnrh: number };
  alerts: PulseAlert[];
};

export type ReportsStore = {
  provider: DatabaseProvider;
  close(): Promise<void>;
  getReport(
    context: AuthContext,
    propertyId: string,
    type: ReportType,
    range: ReportRange,
    filters?: ReportFilters,
  ): Promise<ReportResult>;
  getOperationalPulse(
    context: AuthContext,
    propertyId: string,
    today: string,
  ): Promise<OperationalPulse>;
};

// --- shared helpers --------------------------------------------------------

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export const normalizeReportRange = (
  from: unknown,
  to: unknown,
  fallbackDays = 30,
  now: Date = new Date(),
): ReportRange => {
  const toDate = (value: unknown): Date | null => {
    if (typeof value !== "string" || !ISO_DATE.test(value)) return null;
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  };
  const todayUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  let end = toDate(to) ?? todayUtc;
  let start = toDate(from);
  if (!start) {
    start = new Date(end);
    start.setUTCDate(start.getUTCDate() - (Math.max(1, fallbackDays) - 1));
  }
  if (start.getTime() > end.getTime()) {
    const swap = start;
    start = end;
    end = swap;
  }
  const days = Math.max(1, Math.round((end.getTime() - start.getTime()) / 86400000) + 1);
  return {
    from: start.toISOString().slice(0, 10),
    to: end.toISOString().slice(0, 10),
    days,
  };
};

export const isReportType = (value: unknown): value is ReportType =>
  typeof value === "string" && (REPORT_TYPES as readonly string[]).includes(value);

export const isAdvancedReport = (type: ReportType) =>
  (ADVANCED_REPORT_TYPES as readonly string[]).includes(type);

type SqliteParam = string | number | bigint | null;

const round2 = (value: number) => Math.round((Number.isFinite(value) ? value : 0) * 100) / 100;
const num = (value: unknown) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};
const int = (value: unknown) => Math.trunc(num(value));

const cleanFilter = (value?: string) => {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (!text || !/^[a-z0-9_\-]+$/i.test(text)) return undefined;
  return text;
};

// Property scoping copied verbatim from guestReservationRepository.ts so the
// access rules stay identical across the codebase.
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

type PropertyRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
  workspace_id: string;
};

const buildSummary = (
  range: ReportRange,
  agg: {
    reservations: number;
    activeReservations: number;
    cancellations: number;
    noShows: number;
    checkIns: number;
    checkOuts: number;
    expectedRevenue: number;
    receivedRevenue: number;
    pendingRevenue: number;
    roomNightsSold: number;
  },
  activeRooms: number,
): SummaryReport => {
  const roomNightsAvailable = Math.max(0, activeRooms * range.days);
  const occupancyRate =
    roomNightsAvailable > 0 ? (agg.roomNightsSold / roomNightsAvailable) * 100 : 0;
  const adr = agg.roomNightsSold > 0 ? agg.expectedRevenue / agg.roomNightsSold : 0;
  const revpar = roomNightsAvailable > 0 ? agg.expectedRevenue / roomNightsAvailable : 0;
  return {
    type: "summary",
    range,
    totals: {
      reservations: int(agg.reservations),
      activeReservations: int(agg.activeReservations),
      cancellations: int(agg.cancellations),
      noShows: int(agg.noShows),
      checkIns: int(agg.checkIns),
      checkOuts: int(agg.checkOuts),
      expectedRevenue: round2(agg.expectedRevenue),
      receivedRevenue: round2(agg.receivedRevenue),
      pendingRevenue: round2(agg.pendingRevenue),
      occupancyRate: round2(occupancyRate),
      adr: round2(adr),
      revpar: round2(revpar),
      roomNightsSold: int(agg.roomNightsSold),
      roomNightsAvailable: int(roomNightsAvailable),
    },
  };
};

const reservationRowFrom = (r: Record<string, unknown>): ReservationListRow => {
  const checkIn = String(r.check_in_date ?? "").slice(0, 10);
  const checkOut = String(r.check_out_date ?? "").slice(0, 10);
  const nights = Math.max(
    1,
    Math.round((Date.parse(`${checkOut}T00:00:00Z`) - Date.parse(`${checkIn}T00:00:00Z`)) / 86400000) || 1,
  );
  return {
    id: String(r.id),
    reservationCode: String(r.reservation_code ?? ""),
    guestName: String(r.guest_name ?? ""),
    roomTypeName: String(r.room_type_name ?? ""),
    checkInDate: checkIn,
    checkOutDate: checkOut,
    nights,
    status: String(r.status ?? ""),
    source: String(r.source ?? ""),
    totalAmount: round2(num(r.total_amount)),
    paidAmount: round2(num(r.paid_amount)),
    paymentStatus: String(r.payment_status ?? "pending"),
  };
};

// nightsOverlap(check_in, check_out, range): SQL expression that computes the
// number of room-nights of a reservation that fall inside [from, to].
// Expressed with julianday for SQLite and date subtraction for Postgres.
const SQLITE_NIGHTS_OVERLAP = `
  MAX(0, CAST(
    julianday(MIN(check_out_date, date(?, '+1 day'))) -
    julianday(MAX(check_in_date, ?))
  AS INTEGER))`;

const POSTGRES_NIGHTS_OVERLAP = `
  GREATEST(0, (
    LEAST(check_out_date, ($2::date + INTERVAL '1 day')::date) -
    GREATEST(check_in_date, $1::date)
  ))`;

// ---------------------------------------------------------------------------
// SQLite implementation
// ---------------------------------------------------------------------------
export const createSqliteReportsStore = (db: RoomixDatabase = openRoomixDatabase()): ReportsStore => {
  const getPropertyRow = (context: AuthContext, propertyId: string): PropertyRow => {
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

  const activeRoomCount = (propertyId: string, tenantId: string) =>
    int(
      (
        db
          .prepare(
            `SELECT COUNT(*) AS c FROM rooms
             WHERE property_id = ? AND tenant_id = ? AND deleted_at IS NULL
               AND status = 'active' AND is_active = 1`,
          )
          .get(propertyId, tenantId) as { c: number }
      ).c,
    );

  // Core aggregate over reservations overlapping [from, to].
  const aggregate = (propertyId: string, tenantId: string, range: ReportRange) => {
    const row = db
      .prepare(
        `SELECT
           COUNT(*) AS reservations,
           SUM(CASE WHEN status IN ('pending','confirmed','pre_checkin','checked_in','in_stay','checked_out') THEN 1 ELSE 0 END) AS active_reservations,
           SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) AS cancellations,
           SUM(CASE WHEN status = 'no_show' THEN 1 ELSE 0 END) AS no_shows,
           SUM(CASE WHEN check_in_date >= ? AND check_in_date <= ? THEN 1 ELSE 0 END) AS check_ins,
           SUM(CASE WHEN check_out_date >= ? AND check_out_date <= ? THEN 1 ELSE 0 END) AS check_outs,
           COALESCE(SUM(CASE WHEN status NOT IN ('cancelled','no_show') THEN COALESCE(total_amount,0) ELSE 0 END), 0) AS expected_revenue,
           COALESCE(SUM(CASE WHEN status NOT IN ('cancelled','no_show') THEN COALESCE(paid_amount,0) ELSE 0 END), 0) AS received_revenue,
           COALESCE(SUM(CASE WHEN status IN ('confirmed','pre_checkin','checked_in','in_stay','checked_out')
             THEN ${SQLITE_NIGHTS_OVERLAP} ELSE 0 END), 0) AS room_nights_sold
         FROM reservations
         WHERE property_id = ? AND tenant_id = ? AND deleted_at IS NULL
           AND check_in_date <= ? AND check_out_date > ?`,
      )
      .get(
        range.from,
        range.to,
        range.from,
        range.to,
        range.to,
        range.from,
        propertyId,
        tenantId,
        range.to,
        range.from,
      ) as Record<string, unknown>;
    const expected = num(row.expected_revenue);
    const received = num(row.received_revenue);
    return {
      reservations: int(row.reservations),
      activeReservations: int(row.active_reservations),
      cancellations: int(row.cancellations),
      noShows: int(row.no_shows),
      checkIns: int(row.check_ins),
      checkOuts: int(row.check_outs),
      expectedRevenue: expected,
      receivedRevenue: received,
      pendingRevenue: Math.max(0, expected - received),
      roomNightsSold: int(row.room_nights_sold),
    };
  };

  const listReservationRows = (
    propertyId: string,
    tenantId: string,
    range: ReportRange,
    filters: ReportFilters,
    statusIn?: readonly string[],
    limit = 1000,
  ): ReservationListRow[] => {
    const params: SqliteParam[] = [propertyId, tenantId, range.to, range.from];
    let extra = "";
    const status = cleanFilter(filters.status);
    const source = cleanFilter(filters.source);
    if (status) {
      extra += " AND r.status = ?";
      params.push(status);
    }
    if (source) {
      extra += " AND r.source = ?";
      params.push(source);
    }
    if (statusIn && statusIn.length > 0) {
      extra += ` AND r.status IN (${statusIn.map(() => "?").join(",")})`;
      params.push(...statusIn);
    }
    params.push(limit);
    const rows = db
      .prepare(
        `SELECT r.id, r.reservation_code, r.check_in_date, r.check_out_date, r.status, r.source,
                r.total_amount, r.paid_amount, r.payment_status,
                g.full_name AS guest_name, rt.name AS room_type_name
         FROM reservations r
         LEFT JOIN guests g ON g.id = r.guest_id AND g.tenant_id = r.tenant_id AND g.property_id = r.property_id
         LEFT JOIN room_types rt ON rt.id = r.room_type_id AND rt.tenant_id = r.tenant_id AND rt.property_id = r.property_id
         WHERE r.property_id = ? AND r.tenant_id = ? AND r.deleted_at IS NULL
           AND r.check_in_date <= ? AND r.check_out_date > ?${extra}
         ORDER BY r.check_in_date DESC, r.created_at DESC
         LIMIT ?`,
      )
      .all(...params) as Record<string, unknown>[];
    return rows.map(reservationRowFrom);
  };

  const getReport: ReportsStore["getReport"] = async (context, propertyId, type, range, filters = {}) => {
    const property = getPropertyRow(context, propertyId);
    const tenantId = property.tenant_id;

    if (type === "summary") {
      return buildSummary(range, aggregate(propertyId, tenantId, range), activeRoomCount(propertyId, tenantId));
    }

    if (type === "occupancy") {
      const agg = aggregate(propertyId, tenantId, range);
      const activeRooms = activeRoomCount(propertyId, tenantId);
      const roomNightsAvailable = Math.max(0, activeRooms * range.days);
      const byType = db
        .prepare(
          `SELECT rt.id AS room_type_id, rt.name AS room_type_name,
                  COUNT(r.id) AS reservations,
                  COALESCE(SUM(CASE WHEN r.status IN ('confirmed','pre_checkin','checked_in','in_stay','checked_out')
                    THEN ${SQLITE_NIGHTS_OVERLAP.replace(/check_(in|out)_date/g, "r.check_$1_date")} ELSE 0 END), 0) AS room_nights_sold
           FROM room_types rt
           LEFT JOIN reservations r
             ON r.room_type_id = rt.id AND r.tenant_id = rt.tenant_id AND r.property_id = rt.property_id
            AND r.deleted_at IS NULL AND r.check_in_date <= ? AND r.check_out_date > ?
           WHERE rt.property_id = ? AND rt.tenant_id = ? AND rt.deleted_at IS NULL
           GROUP BY rt.id, rt.name
           ORDER BY room_nights_sold DESC`,
        )
        .all(range.to, range.from, range.to, range.from, propertyId, tenantId) as Record<string, unknown>[];
      const occupancyRate = roomNightsAvailable > 0 ? (agg.roomNightsSold / roomNightsAvailable) * 100 : 0;
      return {
        type: "occupancy",
        range,
        totals: {
          occupancyRate: round2(occupancyRate),
          roomNightsSold: int(agg.roomNightsSold),
          roomNightsAvailable: int(roomNightsAvailable),
          activeRooms,
        },
        byRoomType: byType.map((r) => ({
          roomTypeId: String(r.room_type_id),
          roomTypeName: String(r.room_type_name ?? ""),
          reservations: int(r.reservations),
          roomNightsSold: int(r.room_nights_sold),
        })),
      };
    }

    if (type === "financial") {
      const agg = aggregate(propertyId, tenantId, range);
      const activeRooms = activeRoomCount(propertyId, tenantId);
      const roomNightsAvailable = Math.max(0, activeRooms * range.days);
      const byStatus = db
        .prepare(
          `SELECT COALESCE(payment_status,'pending') AS payment_status, COUNT(*) AS count,
                  COALESCE(SUM(COALESCE(total_amount,0)),0) AS expected,
                  COALESCE(SUM(COALESCE(paid_amount,0)),0) AS received
           FROM reservations
           WHERE property_id = ? AND tenant_id = ? AND deleted_at IS NULL
             AND status NOT IN ('cancelled','no_show')
             AND check_in_date <= ? AND check_out_date > ?
           GROUP BY COALESCE(payment_status,'pending')
           ORDER BY expected DESC`,
        )
        .all(propertyId, tenantId, range.to, range.from) as Record<string, unknown>[];
      const paid = byStatus.filter((r) => String(r.payment_status) === "paid").reduce((s, r) => s + int(r.count), 0);
      const pending = byStatus
        .filter((r) => ["pending", "manual_pending"].includes(String(r.payment_status)))
        .reduce((s, r) => s + int(r.count), 0);
      return {
        type: "financial",
        range,
        totals: {
          expectedRevenue: round2(agg.expectedRevenue),
          receivedRevenue: round2(agg.receivedRevenue),
          pendingRevenue: round2(agg.pendingRevenue),
          adr: round2(agg.roomNightsSold > 0 ? agg.expectedRevenue / agg.roomNightsSold : 0),
          revpar: round2(roomNightsAvailable > 0 ? agg.expectedRevenue / roomNightsAvailable : 0),
          roomNightsSold: int(agg.roomNightsSold),
          roomNightsAvailable: int(roomNightsAvailable),
          paidReservations: paid,
          pendingReservations: pending,
        },
        byStatus: byStatus.map((r) => ({
          paymentStatus: String(r.payment_status),
          count: int(r.count),
          expected: round2(num(r.expected)),
          received: round2(num(r.received)),
        })),
      };
    }

    if (type === "channels") {
      const bySource = db
        .prepare(
          `SELECT source, COUNT(*) AS reservations,
                  COALESCE(SUM(CASE WHEN status NOT IN ('cancelled','no_show') THEN COALESCE(total_amount,0) ELSE 0 END),0) AS expected_revenue,
                  COALESCE(SUM(CASE WHEN status NOT IN ('cancelled','no_show') THEN COALESCE(paid_amount,0) ELSE 0 END),0) AS received_revenue
           FROM reservations
           WHERE property_id = ? AND tenant_id = ? AND deleted_at IS NULL
             AND check_in_date <= ? AND check_out_date > ?
           GROUP BY source
           ORDER BY reservations DESC`,
        )
        .all(propertyId, tenantId, range.to, range.from) as Record<string, unknown>[];
      const totalRes = bySource.reduce((s, r) => s + int(r.reservations), 0);
      const totalRev = bySource.reduce((s, r) => s + num(r.expected_revenue), 0);
      return {
        type: "channels",
        range,
        totals: { reservations: totalRes, expectedRevenue: round2(totalRev) },
        bySource: bySource.map((r) => ({
          source: String(r.source ?? "direct"),
          reservations: int(r.reservations),
          expectedRevenue: round2(num(r.expected_revenue)),
          receivedRevenue: round2(num(r.received_revenue)),
          sharePct: round2(totalRes > 0 ? (int(r.reservations) / totalRes) * 100 : 0),
        })),
      };
    }

    if (type === "reservations") {
      const rows = listReservationRows(propertyId, tenantId, range, filters);
      return {
        type: "reservations",
        range,
        totals: { reservations: rows.length, rows: rows.length },
        rows,
      };
    }

    if (type === "guests") {
      const totals = db
        .prepare(
          `SELECT COUNT(DISTINCT guest_id) AS unique_guests, COUNT(*) AS reservations
           FROM reservations
           WHERE property_id = ? AND tenant_id = ? AND deleted_at IS NULL
             AND status NOT IN ('cancelled','no_show')
             AND check_in_date <= ? AND check_out_date > ?`,
        )
        .get(propertyId, tenantId, range.to, range.from) as Record<string, unknown>;
      const topGuests = db
        .prepare(
          `SELECT g.id AS guest_id, g.full_name AS guest_name, COUNT(r.id) AS reservations,
                  COALESCE(SUM(${SQLITE_NIGHTS_OVERLAP.replace(/check_(in|out)_date/g, "r.check_$1_date")}),0) AS nights,
                  COALESCE(SUM(COALESCE(r.total_amount,0)),0) AS total_spent
           FROM reservations r
           JOIN guests g ON g.id = r.guest_id AND g.tenant_id = r.tenant_id AND g.property_id = r.property_id
           WHERE r.property_id = ? AND r.tenant_id = ? AND r.deleted_at IS NULL
             AND r.status NOT IN ('cancelled','no_show')
             AND r.check_in_date <= ? AND r.check_out_date > ?
           GROUP BY g.id, g.full_name
           ORDER BY reservations DESC, total_spent DESC
           LIMIT 50`,
        )
        .all(range.to, range.from, propertyId, tenantId, range.to, range.from) as Record<string, unknown>[];
      const byCountry = db
        .prepare(
          `SELECT COALESCE(NULLIF(TRIM(g.country),''),'—') AS country, COUNT(r.id) AS reservations
           FROM reservations r
           JOIN guests g ON g.id = r.guest_id AND g.tenant_id = r.tenant_id AND g.property_id = r.property_id
           WHERE r.property_id = ? AND r.tenant_id = ? AND r.deleted_at IS NULL
             AND r.status NOT IN ('cancelled','no_show')
             AND r.check_in_date <= ? AND r.check_out_date > ?
           GROUP BY country
           ORDER BY reservations DESC
           LIMIT 20`,
        )
        .all(propertyId, tenantId, range.to, range.from) as Record<string, unknown>[];
      return {
        type: "guests",
        range,
        totals: {
          uniqueGuests: int(totals.unique_guests),
          returningGuests: topGuests.filter((g) => int(g.reservations) > 1).length,
          reservations: int(totals.reservations),
        },
        topGuests: topGuests.map((g) => ({
          guestId: String(g.guest_id),
          guestName: String(g.guest_name ?? ""),
          reservations: int(g.reservations),
          nights: int(g.nights),
          totalSpent: round2(num(g.total_spent)),
        })),
        byCountry: byCountry.map((c) => ({ country: String(c.country), reservations: int(c.reservations) })),
      };
    }

    // cancellations
    const cancelRows = listReservationRows(propertyId, tenantId, range, filters, ["cancelled", "no_show"]);
    const agg = aggregate(propertyId, tenantId, range);
    const byReason = db
      .prepare(
        `SELECT COALESCE(NULLIF(TRIM(cancellation_reason),''),'unspecified') AS reason, COUNT(*) AS count
         FROM reservations
         WHERE property_id = ? AND tenant_id = ? AND deleted_at IS NULL
           AND status IN ('cancelled','no_show')
           AND check_in_date <= ? AND check_out_date > ?
         GROUP BY reason
         ORDER BY count DESC`,
      )
      .all(propertyId, tenantId, range.to, range.from) as Record<string, unknown>[];
    const lostRevenue = cancelRows.reduce((s, r) => s + r.totalAmount, 0);
    const cancellationRate = agg.reservations > 0 ? ((agg.cancellations + agg.noShows) / agg.reservations) * 100 : 0;
    return {
      type: "cancellations",
      range,
      totals: {
        cancellations: agg.cancellations,
        noShows: agg.noShows,
        lostRevenue: round2(lostRevenue),
        cancellationRate: round2(cancellationRate),
      },
      byReason: byReason.map((r) => ({ reason: String(r.reason), count: int(r.count) })),
      rows: cancelRows,
    };
  };

  const getOperationalPulse: ReportsStore["getOperationalPulse"] = async (context, propertyId, today) => {
    const property = getPropertyRow(context, propertyId);
    const tenantId = property.tenant_id;
    const activeRooms = activeRoomCount(propertyId, tenantId);

    const occRow = db
      .prepare(
        `SELECT COUNT(DISTINCT room_id) AS occupied
         FROM reservations
         WHERE property_id = ? AND tenant_id = ? AND deleted_at IS NULL
           AND status IN ('checked_in','in_stay','confirmed','pre_checkin')
           AND check_in_date <= ? AND check_out_date > ?`,
      )
      .get(propertyId, tenantId, today, today) as { occupied: number };
    const occupiedRooms = int(occRow.occupied);

    const arrivals = db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN status IN ('checked_in','in_stay') THEN 1 ELSE 0 END) AS checked_in,
           SUM(CASE WHEN status IN ('pending','confirmed','pre_checkin') THEN 1 ELSE 0 END) AS pending
         FROM reservations
         WHERE property_id = ? AND tenant_id = ? AND deleted_at IS NULL
           AND status NOT IN ('cancelled','no_show')
           AND check_in_date = ?`,
      )
      .get(propertyId, tenantId, today) as Record<string, unknown>;

    const departures = db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN status = 'checked_out' THEN 1 ELSE 0 END) AS checked_out,
           SUM(CASE WHEN status IN ('checked_in','in_stay') THEN 1 ELSE 0 END) AS pending
         FROM reservations
         WHERE property_id = ? AND tenant_id = ? AND deleted_at IS NULL
           AND status NOT IN ('cancelled','no_show')
           AND check_out_date = ?`,
      )
      .get(propertyId, tenantId, today) as Record<string, unknown>;

    const dirtyRooms = int(
      (
        db
          .prepare(
            `SELECT COUNT(*) AS c FROM rooms
             WHERE property_id = ? AND tenant_id = ? AND deleted_at IS NULL
               AND housekeeping_status IN ('dirty','cleaning')`,
          )
          .get(propertyId, tenantId) as { c: number }
      ).c,
    );
    const hkTasks = db
      .prepare(
        `SELECT
           SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
           SUM(CASE WHEN status = 'in_progress' THEN 1 ELSE 0 END) AS in_progress
         FROM housekeeping_tasks
         WHERE property_id = ? AND tenant_id = ? AND deleted_at IS NULL`,
      )
      .get(propertyId, tenantId) as Record<string, unknown>;

    const payments = db
      .prepare(
        `SELECT COUNT(*) AS pending_reservations,
                COALESCE(SUM(MAX(COALESCE(total_amount,0) - COALESCE(paid_amount,0), 0)),0) AS pending_amount
         FROM reservations
         WHERE property_id = ? AND tenant_id = ? AND deleted_at IS NULL
           AND status NOT IN ('cancelled','no_show','checked_out')
           AND payment_status IN ('pending','manual_pending')`,
      )
      .get(propertyId, tenantId) as Record<string, unknown>;

    // Arrivals today still without a confirmed FNRH (no document id / guest doc).
    const missingFnrh = int(
      (
        db
          .prepare(
            `SELECT COUNT(*) AS c
             FROM reservations r
             LEFT JOIN guests g ON g.id = r.guest_id AND g.tenant_id = r.tenant_id AND g.property_id = r.property_id
             WHERE r.property_id = ? AND r.tenant_id = ? AND r.deleted_at IS NULL
               AND r.status NOT IN ('cancelled','no_show')
               AND r.check_in_date = ?
               AND (g.document_number IS NULL OR TRIM(g.document_number) = '')`,
          )
          .get(propertyId, tenantId, today) as { c: number }
      ).c,
    );

    const occupancyRate = activeRooms > 0 ? (occupiedRooms / activeRooms) * 100 : 0;
    const alerts: PulseAlert[] = [];
    if (occupiedRooms > activeRooms) {
      alerts.push({ id: "overbooking", severity: "critical", code: "pulse.alert.overbooking", count: occupiedRooms - activeRooms });
    }
    if (missingFnrh > 0) {
      alerts.push({ id: "missing_fnrh", severity: "warning", code: "pulse.alert.missingFnrh", count: missingFnrh });
    }
    if (int(payments.pending_reservations) > 0) {
      alerts.push({ id: "payment_pending", severity: "warning", code: "pulse.alert.paymentPending", count: int(payments.pending_reservations) });
    }
    if (dirtyRooms > 0) {
      alerts.push({ id: "dirty_rooms", severity: "info", code: "pulse.alert.dirtyRooms", count: dirtyRooms });
    }

    return {
      date: today,
      occupancy: { occupiedRooms, activeRooms, occupancyRate: round2(occupancyRate) },
      arrivals: {
        total: int(arrivals.total),
        pending: int(arrivals.pending),
        checkedIn: int(arrivals.checked_in),
      },
      departures: {
        total: int(departures.total),
        pending: int(departures.pending),
        checkedOut: int(departures.checked_out),
      },
      housekeeping: {
        dirtyRooms,
        pendingTasks: int(hkTasks.pending),
        inProgressTasks: int(hkTasks.in_progress),
      },
      payments: {
        pendingReservations: int(payments.pending_reservations),
        pendingAmount: round2(num(payments.pending_amount)),
      },
      fnrh: { missingFnrh },
      alerts,
    };
  };

  return {
    provider: "sqlite",
    async close() {
      db.close();
    },
    getReport,
    getOperationalPulse,
  };
};

// ---------------------------------------------------------------------------
// Postgres implementation
// ---------------------------------------------------------------------------
export const createPostgresReportsStore = (pool: RoomixPostgresPool = openPostgresPool()): ReportsStore => {
  const getPropertyRow = async (context: AuthContext, propertyId: string): Promise<PropertyRow> => {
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
    if (!result.rows[0]) throw new SecurityError(403, "PROPERTY_FORBIDDEN");
    return result.rows[0];
  };

  const activeRoomCount = async (propertyId: string, tenantId: string) => {
    const r = await pool.query<{ c: string }>(
      `SELECT COUNT(*)::int AS c FROM rooms
       WHERE property_id = $1 AND tenant_id = $2 AND deleted_at IS NULL
         AND status = 'active' AND is_active = true`,
      [propertyId, tenantId],
    );
    return int(r.rows[0]?.c);
  };

  const aggregate = async (propertyId: string, tenantId: string, range: ReportRange) => {
    const r = await pool.query<Record<string, unknown>>(
      `SELECT
         COUNT(*) AS reservations,
         SUM(CASE WHEN status IN ('pending','confirmed','pre_checkin','checked_in','in_stay','checked_out') THEN 1 ELSE 0 END) AS active_reservations,
         SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) AS cancellations,
         SUM(CASE WHEN status = 'no_show' THEN 1 ELSE 0 END) AS no_shows,
         SUM(CASE WHEN check_in_date >= $1::date AND check_in_date <= $2::date THEN 1 ELSE 0 END) AS check_ins,
         SUM(CASE WHEN check_out_date >= $1::date AND check_out_date <= $2::date THEN 1 ELSE 0 END) AS check_outs,
         COALESCE(SUM(CASE WHEN status NOT IN ('cancelled','no_show') THEN COALESCE(total_amount,0) ELSE 0 END),0) AS expected_revenue,
         COALESCE(SUM(CASE WHEN status NOT IN ('cancelled','no_show') THEN COALESCE(paid_amount,0) ELSE 0 END),0) AS received_revenue,
         COALESCE(SUM(CASE WHEN status IN ('confirmed','pre_checkin','checked_in','in_stay','checked_out')
           THEN ${POSTGRES_NIGHTS_OVERLAP} ELSE 0 END),0) AS room_nights_sold
       FROM reservations
       WHERE property_id = $3 AND tenant_id = $4 AND deleted_at IS NULL
         AND check_in_date <= $2::date AND check_out_date > $1::date`,
      [range.from, range.to, propertyId, tenantId],
    );
    const row = r.rows[0] ?? {};
    const expected = num(row.expected_revenue);
    const received = num(row.received_revenue);
    return {
      reservations: int(row.reservations),
      activeReservations: int(row.active_reservations),
      cancellations: int(row.cancellations),
      noShows: int(row.no_shows),
      checkIns: int(row.check_ins),
      checkOuts: int(row.check_outs),
      expectedRevenue: expected,
      receivedRevenue: received,
      pendingRevenue: Math.max(0, expected - received),
      roomNightsSold: int(row.room_nights_sold),
    };
  };

  const listReservationRows = async (
    propertyId: string,
    tenantId: string,
    range: ReportRange,
    filters: ReportFilters,
    statusIn?: readonly string[],
    limit = 1000,
  ): Promise<ReservationListRow[]> => {
    const params: unknown[] = [range.from, range.to, propertyId, tenantId];
    let extra = "";
    const status = cleanFilter(filters.status);
    const source = cleanFilter(filters.source);
    if (status) {
      params.push(status);
      extra += ` AND r.status = $${params.length}`;
    }
    if (source) {
      params.push(source);
      extra += ` AND r.source = $${params.length}`;
    }
    if (statusIn && statusIn.length > 0) {
      params.push([...statusIn]);
      extra += ` AND r.status = ANY($${params.length}::text[])`;
    }
    params.push(limit);
    const limitIdx = params.length;
    const r = await pool.query<Record<string, unknown>>(
      `SELECT r.id, r.reservation_code, r.check_in_date, r.check_out_date, r.status, r.source,
              r.total_amount, r.paid_amount, r.payment_status,
              g.full_name AS guest_name, rt.name AS room_type_name
       FROM reservations r
       LEFT JOIN guests g ON g.id = r.guest_id AND g.tenant_id = r.tenant_id AND g.property_id = r.property_id
       LEFT JOIN room_types rt ON rt.id = r.room_type_id AND rt.tenant_id = r.tenant_id AND rt.property_id = r.property_id
       WHERE r.property_id = $3 AND r.tenant_id = $4 AND r.deleted_at IS NULL
         AND r.check_in_date <= $2::date AND r.check_out_date > $1::date${extra}
       ORDER BY r.check_in_date DESC, r.created_at DESC
       LIMIT $${limitIdx}`,
      params,
    );
    return r.rows.map((row) => reservationRowFrom({ ...row, check_in_date: String(row.check_in_date), check_out_date: String(row.check_out_date) }));
  };

  const getReport: ReportsStore["getReport"] = async (context, propertyId, type, range, filters = {}) => {
    const property = await getPropertyRow(context, propertyId);
    const tenantId = property.tenant_id;

    if (type === "summary") {
      const [agg, rooms] = await Promise.all([
        aggregate(propertyId, tenantId, range),
        activeRoomCount(propertyId, tenantId),
      ]);
      return buildSummary(range, agg, rooms);
    }

    if (type === "occupancy") {
      const [agg, activeRooms, byTypeRes] = await Promise.all([
        aggregate(propertyId, tenantId, range),
        activeRoomCount(propertyId, tenantId),
        pool.query<Record<string, unknown>>(
          `SELECT rt.id AS room_type_id, rt.name AS room_type_name,
                  COUNT(r.id) AS reservations,
                  COALESCE(SUM(CASE WHEN r.status IN ('confirmed','pre_checkin','checked_in','in_stay','checked_out')
                    THEN GREATEST(0, (LEAST(r.check_out_date, ($2::date + INTERVAL '1 day')::date) - GREATEST(r.check_in_date, $1::date))) ELSE 0 END),0) AS room_nights_sold
           FROM room_types rt
           LEFT JOIN reservations r
             ON r.room_type_id = rt.id AND r.tenant_id = rt.tenant_id AND r.property_id = rt.property_id
            AND r.deleted_at IS NULL AND r.check_in_date <= $2::date AND r.check_out_date > $1::date
           WHERE rt.property_id = $3 AND rt.tenant_id = $4 AND rt.deleted_at IS NULL
           GROUP BY rt.id, rt.name
           ORDER BY room_nights_sold DESC`,
          [range.from, range.to, propertyId, tenantId],
        ),
      ]);
      const roomNightsAvailable = Math.max(0, activeRooms * range.days);
      const occupancyRate = roomNightsAvailable > 0 ? (agg.roomNightsSold / roomNightsAvailable) * 100 : 0;
      return {
        type: "occupancy",
        range,
        totals: {
          occupancyRate: round2(occupancyRate),
          roomNightsSold: int(agg.roomNightsSold),
          roomNightsAvailable: int(roomNightsAvailable),
          activeRooms,
        },
        byRoomType: byTypeRes.rows.map((r) => ({
          roomTypeId: String(r.room_type_id),
          roomTypeName: String(r.room_type_name ?? ""),
          reservations: int(r.reservations),
          roomNightsSold: int(r.room_nights_sold),
        })),
      };
    }

    if (type === "financial") {
      const [agg, activeRooms, byStatusRes] = await Promise.all([
        aggregate(propertyId, tenantId, range),
        activeRoomCount(propertyId, tenantId),
        pool.query<Record<string, unknown>>(
          `SELECT COALESCE(payment_status,'pending') AS payment_status, COUNT(*) AS count,
                  COALESCE(SUM(COALESCE(total_amount,0)),0) AS expected,
                  COALESCE(SUM(COALESCE(paid_amount,0)),0) AS received
           FROM reservations
           WHERE property_id = $3 AND tenant_id = $4 AND deleted_at IS NULL
             AND status NOT IN ('cancelled','no_show')
             AND check_in_date <= $2::date AND check_out_date > $1::date
           GROUP BY COALESCE(payment_status,'pending')
           ORDER BY expected DESC`,
          [range.from, range.to, propertyId, tenantId],
        ),
      ]);
      const roomNightsAvailable = Math.max(0, activeRooms * range.days);
      const byStatus = byStatusRes.rows;
      const paid = byStatus.filter((r) => String(r.payment_status) === "paid").reduce((s, r) => s + int(r.count), 0);
      const pending = byStatus
        .filter((r) => ["pending", "manual_pending"].includes(String(r.payment_status)))
        .reduce((s, r) => s + int(r.count), 0);
      return {
        type: "financial",
        range,
        totals: {
          expectedRevenue: round2(agg.expectedRevenue),
          receivedRevenue: round2(agg.receivedRevenue),
          pendingRevenue: round2(agg.pendingRevenue),
          adr: round2(agg.roomNightsSold > 0 ? agg.expectedRevenue / agg.roomNightsSold : 0),
          revpar: round2(roomNightsAvailable > 0 ? agg.expectedRevenue / roomNightsAvailable : 0),
          roomNightsSold: int(agg.roomNightsSold),
          roomNightsAvailable: int(roomNightsAvailable),
          paidReservations: paid,
          pendingReservations: pending,
        },
        byStatus: byStatus.map((r) => ({
          paymentStatus: String(r.payment_status),
          count: int(r.count),
          expected: round2(num(r.expected)),
          received: round2(num(r.received)),
        })),
      };
    }

    if (type === "channels") {
      const r = await pool.query<Record<string, unknown>>(
        `SELECT source, COUNT(*) AS reservations,
                COALESCE(SUM(CASE WHEN status NOT IN ('cancelled','no_show') THEN COALESCE(total_amount,0) ELSE 0 END),0) AS expected_revenue,
                COALESCE(SUM(CASE WHEN status NOT IN ('cancelled','no_show') THEN COALESCE(paid_amount,0) ELSE 0 END),0) AS received_revenue
         FROM reservations
         WHERE property_id = $3 AND tenant_id = $4 AND deleted_at IS NULL
           AND check_in_date <= $2::date AND check_out_date > $1::date
         GROUP BY source
         ORDER BY reservations DESC`,
        [range.from, range.to, propertyId, tenantId],
      );
      const totalRes = r.rows.reduce((s, row) => s + int(row.reservations), 0);
      const totalRev = r.rows.reduce((s, row) => s + num(row.expected_revenue), 0);
      return {
        type: "channels",
        range,
        totals: { reservations: totalRes, expectedRevenue: round2(totalRev) },
        bySource: r.rows.map((row) => ({
          source: String(row.source ?? "direct"),
          reservations: int(row.reservations),
          expectedRevenue: round2(num(row.expected_revenue)),
          receivedRevenue: round2(num(row.received_revenue)),
          sharePct: round2(totalRes > 0 ? (int(row.reservations) / totalRes) * 100 : 0),
        })),
      };
    }

    if (type === "reservations") {
      const rows = await listReservationRows(propertyId, tenantId, range, filters);
      return { type: "reservations", range, totals: { reservations: rows.length, rows: rows.length }, rows };
    }

    if (type === "guests") {
      const [totalsRes, topRes, countryRes] = await Promise.all([
        pool.query<Record<string, unknown>>(
          `SELECT COUNT(DISTINCT guest_id) AS unique_guests, COUNT(*) AS reservations
           FROM reservations
           WHERE property_id = $3 AND tenant_id = $4 AND deleted_at IS NULL
             AND status NOT IN ('cancelled','no_show')
             AND check_in_date <= $2::date AND check_out_date > $1::date`,
          [range.from, range.to, propertyId, tenantId],
        ),
        pool.query<Record<string, unknown>>(
          `SELECT g.id AS guest_id, g.full_name AS guest_name, COUNT(r.id) AS reservations,
                  COALESCE(SUM(GREATEST(0, (LEAST(r.check_out_date, ($2::date + INTERVAL '1 day')::date) - GREATEST(r.check_in_date, $1::date)))),0) AS nights,
                  COALESCE(SUM(COALESCE(r.total_amount,0)),0) AS total_spent
           FROM reservations r
           JOIN guests g ON g.id = r.guest_id AND g.tenant_id = r.tenant_id AND g.property_id = r.property_id
           WHERE r.property_id = $3 AND r.tenant_id = $4 AND r.deleted_at IS NULL
             AND r.status NOT IN ('cancelled','no_show')
             AND r.check_in_date <= $2::date AND r.check_out_date > $1::date
           GROUP BY g.id, g.full_name
           ORDER BY reservations DESC, total_spent DESC
           LIMIT 50`,
          [range.from, range.to, propertyId, tenantId],
        ),
        pool.query<Record<string, unknown>>(
          `SELECT COALESCE(NULLIF(TRIM(g.country),''),'—') AS country, COUNT(r.id) AS reservations
           FROM reservations r
           JOIN guests g ON g.id = r.guest_id AND g.tenant_id = r.tenant_id AND g.property_id = r.property_id
           WHERE r.property_id = $3 AND r.tenant_id = $4 AND r.deleted_at IS NULL
             AND r.status NOT IN ('cancelled','no_show')
             AND r.check_in_date <= $2::date AND r.check_out_date > $1::date
           GROUP BY country
           ORDER BY reservations DESC
           LIMIT 20`,
          [range.from, range.to, propertyId, tenantId],
        ),
      ]);
      const top = topRes.rows;
      return {
        type: "guests",
        range,
        totals: {
          uniqueGuests: int(totalsRes.rows[0]?.unique_guests),
          returningGuests: top.filter((g) => int(g.reservations) > 1).length,
          reservations: int(totalsRes.rows[0]?.reservations),
        },
        topGuests: top.map((g) => ({
          guestId: String(g.guest_id),
          guestName: String(g.guest_name ?? ""),
          reservations: int(g.reservations),
          nights: int(g.nights),
          totalSpent: round2(num(g.total_spent)),
        })),
        byCountry: countryRes.rows.map((c) => ({ country: String(c.country), reservations: int(c.reservations) })),
      };
    }

    // cancellations
    const [cancelRows, agg, reasonRes] = await Promise.all([
      listReservationRows(propertyId, tenantId, range, filters, ["cancelled", "no_show"]),
      aggregate(propertyId, tenantId, range),
      pool.query<Record<string, unknown>>(
        `SELECT COALESCE(NULLIF(TRIM(cancellation_reason),''),'unspecified') AS reason, COUNT(*) AS count
         FROM reservations
         WHERE property_id = $3 AND tenant_id = $4 AND deleted_at IS NULL
           AND status IN ('cancelled','no_show')
           AND check_in_date <= $2::date AND check_out_date > $1::date
         GROUP BY reason
         ORDER BY count DESC`,
        [range.from, range.to, propertyId, tenantId],
      ),
    ]);
    const lostRevenue = cancelRows.reduce((s, r) => s + r.totalAmount, 0);
    const cancellationRate = agg.reservations > 0 ? ((agg.cancellations + agg.noShows) / agg.reservations) * 100 : 0;
    return {
      type: "cancellations",
      range,
      totals: {
        cancellations: agg.cancellations,
        noShows: agg.noShows,
        lostRevenue: round2(lostRevenue),
        cancellationRate: round2(cancellationRate),
      },
      byReason: reasonRes.rows.map((r) => ({ reason: String(r.reason), count: int(r.count) })),
      rows: cancelRows,
    };
  };

  const getOperationalPulse: ReportsStore["getOperationalPulse"] = async (context, propertyId, today) => {
    const property = await getPropertyRow(context, propertyId);
    const tenantId = property.tenant_id;
    const [activeRooms, occRes, arrRes, depRes, dirtyRes, hkRes, payRes, fnrhRes] = await Promise.all([
      activeRoomCount(propertyId, tenantId),
      pool.query<{ occupied: string }>(
        `SELECT COUNT(DISTINCT room_id) AS occupied
         FROM reservations
         WHERE property_id = $1 AND tenant_id = $2 AND deleted_at IS NULL
           AND status IN ('checked_in','in_stay','confirmed','pre_checkin')
           AND check_in_date <= $3::date AND check_out_date > $3::date`,
        [propertyId, tenantId, today],
      ),
      pool.query<Record<string, unknown>>(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN status IN ('checked_in','in_stay') THEN 1 ELSE 0 END) AS checked_in,
                SUM(CASE WHEN status IN ('pending','confirmed','pre_checkin') THEN 1 ELSE 0 END) AS pending
         FROM reservations
         WHERE property_id = $1 AND tenant_id = $2 AND deleted_at IS NULL
           AND status NOT IN ('cancelled','no_show') AND check_in_date = $3::date`,
        [propertyId, tenantId, today],
      ),
      pool.query<Record<string, unknown>>(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN status = 'checked_out' THEN 1 ELSE 0 END) AS checked_out,
                SUM(CASE WHEN status IN ('checked_in','in_stay') THEN 1 ELSE 0 END) AS pending
         FROM reservations
         WHERE property_id = $1 AND tenant_id = $2 AND deleted_at IS NULL
           AND status NOT IN ('cancelled','no_show') AND check_out_date = $3::date`,
        [propertyId, tenantId, today],
      ),
      pool.query<{ c: string }>(
        `SELECT COUNT(*) AS c FROM rooms
         WHERE property_id = $1 AND tenant_id = $2 AND deleted_at IS NULL
           AND housekeeping_status IN ('dirty','cleaning')`,
        [propertyId, tenantId],
      ),
      pool.query<Record<string, unknown>>(
        `SELECT SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
                SUM(CASE WHEN status = 'in_progress' THEN 1 ELSE 0 END) AS in_progress
         FROM housekeeping_tasks
         WHERE property_id = $1 AND tenant_id = $2 AND deleted_at IS NULL`,
        [propertyId, tenantId],
      ),
      pool.query<Record<string, unknown>>(
        `SELECT COUNT(*) AS pending_reservations,
                COALESCE(SUM(GREATEST(COALESCE(total_amount,0) - COALESCE(paid_amount,0), 0)),0) AS pending_amount
         FROM reservations
         WHERE property_id = $1 AND tenant_id = $2 AND deleted_at IS NULL
           AND status NOT IN ('cancelled','no_show','checked_out')
           AND payment_status IN ('pending','manual_pending')`,
        [propertyId, tenantId],
      ),
      pool.query<{ c: string }>(
        `SELECT COUNT(*) AS c
         FROM reservations r
         LEFT JOIN guests g ON g.id = r.guest_id AND g.tenant_id = r.tenant_id AND g.property_id = r.property_id
         WHERE r.property_id = $1 AND r.tenant_id = $2 AND r.deleted_at IS NULL
           AND r.status NOT IN ('cancelled','no_show')
           AND r.check_in_date = $3::date
           AND (g.document_number IS NULL OR TRIM(g.document_number) = '')`,
        [propertyId, tenantId, today],
      ),
    ]);

    const occupiedRooms = int(occRes.rows[0]?.occupied);
    const dirtyRooms = int(dirtyRes.rows[0]?.c);
    const missingFnrh = int(fnrhRes.rows[0]?.c);
    const pay = payRes.rows[0] ?? {};
    const occupancyRate = activeRooms > 0 ? (occupiedRooms / activeRooms) * 100 : 0;

    const alerts: PulseAlert[] = [];
    if (occupiedRooms > activeRooms) {
      alerts.push({ id: "overbooking", severity: "critical", code: "pulse.alert.overbooking", count: occupiedRooms - activeRooms });
    }
    if (missingFnrh > 0) {
      alerts.push({ id: "missing_fnrh", severity: "warning", code: "pulse.alert.missingFnrh", count: missingFnrh });
    }
    if (int(pay.pending_reservations) > 0) {
      alerts.push({ id: "payment_pending", severity: "warning", code: "pulse.alert.paymentPending", count: int(pay.pending_reservations) });
    }
    if (dirtyRooms > 0) {
      alerts.push({ id: "dirty_rooms", severity: "info", code: "pulse.alert.dirtyRooms", count: dirtyRooms });
    }

    return {
      date: today,
      occupancy: { occupiedRooms, activeRooms, occupancyRate: round2(occupancyRate) },
      arrivals: {
        total: int(arrRes.rows[0]?.total),
        pending: int(arrRes.rows[0]?.pending),
        checkedIn: int(arrRes.rows[0]?.checked_in),
      },
      departures: {
        total: int(depRes.rows[0]?.total),
        pending: int(depRes.rows[0]?.pending),
        checkedOut: int(depRes.rows[0]?.checked_out),
      },
      housekeeping: {
        dirtyRooms,
        pendingTasks: int(hkRes.rows[0]?.pending),
        inProgressTasks: int(hkRes.rows[0]?.in_progress),
      },
      payments: {
        pendingReservations: int(pay.pending_reservations),
        pendingAmount: round2(num(pay.pending_amount)),
      },
      fnrh: { missingFnrh },
      alerts,
    };
  };

  return {
    provider: "postgres",
    async close() {
      await closePostgresPool(pool);
    },
    getReport,
    getOperationalPulse,
  };
};

export const createConfiguredReportsStore = (): ReportsStore =>
  getDatabaseProvider() === "postgres" ? createPostgresReportsStore() : createSqliteReportsStore();
