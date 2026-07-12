import { SecurityError, type AuthContext } from "../security.ts";
import {
  openRoomixDatabase,
  openPostgresPool,
  getDatabaseProvider,
  type RoomixDatabase,
  type RoomixPostgresPool,
} from "./database.ts";

export type DateBasisType = "stay" | "created" | "checkin" | "checkout";
export type GroupingType = "daily" | "weekly" | "monthly";
export type ComparisonType = "none" | "previous" | "year";

export type ReportFiltersV2 = {
  from: string;
  to: string;
  dateBasis: DateBasisType;
  comparison: ComparisonType;
  grouping: GroupingType;
  status?: string;
  source?: string;
  channel?: string;
  roomTypeId?: string;
  roomId?: string;
  paymentStatus?: string;
  search?: string;
  page?: number;
  pageSize?: number;
};

type PropertyRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
  workspace_id: string;
};

// Scoping checks matching legacy repository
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

const checkPropertyAccessSqlite = (db: RoomixDatabase, context: AuthContext, propertyId: string): PropertyRow => {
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

const checkPropertyAccessPostgres = async (pool: RoomixPostgresPool, context: AuthContext, propertyId: string): Promise<PropertyRow> => {
  if (!propertyId) throw new SecurityError(400, "PROPERTY_REQUIRED");
  const baseRes = await pool.query(
    `SELECT id, tenant_id, organization_id, workspace_id
     FROM properties
     WHERE id = $1 AND tenant_id = $2 AND status = 'active' AND deleted_at IS NULL
     LIMIT 1`,
    [propertyId, context.tenantId]
  );
  const baseRow = baseRes.rows[0] as PropertyRow | undefined;
  if (!baseRow) throw new SecurityError(404, "PROPERTY_NOT_FOUND");

  const where = postgresPropertyWhere(context);
  const res = await pool.query(
    `SELECT p.id, p.tenant_id, p.organization_id, p.workspace_id FROM properties p WHERE ${where.sql} LIMIT 1`,
    where.params(propertyId)
  );
  const row = res.rows[0] as PropertyRow | undefined;
  if (!row) throw new SecurityError(403, "PROPERTY_FORBIDDEN");
  return row;
};

// Shift date helper
export const computeShiftedRange = (from: string, to: string, comparison: ComparisonType): { from: string; to: string } => {
  const startDate = new Date(`${from}T00:00:00Z`);
  const endDate = new Date(`${to}T00:00:00Z`);

  if (comparison === "year") {
    const prevYearStart = new Date(startDate);
    prevYearStart.setUTCFullYear(prevYearStart.getUTCFullYear() - 1);
    const prevYearEnd = new Date(endDate);
    prevYearEnd.setUTCFullYear(prevYearEnd.getUTCFullYear() - 1);
    return {
      from: prevYearStart.toISOString().slice(0, 10),
      to: prevYearEnd.toISOString().slice(0, 10),
    };
  }

  // default to previous equivalent period
  const diffTime = Math.abs(endDate.getTime() - startDate.getTime());
  const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24)) + 1;

  const prevStart = new Date(startDate);
  prevStart.setUTCDate(prevStart.getUTCDate() - diffDays);
  const prevEnd = new Date(endDate);
  prevEnd.setUTCDate(prevEnd.getUTCDate() - diffDays);

  return {
    from: prevStart.toISOString().slice(0, 10),
    to: prevEnd.toISOString().slice(0, 10),
  };
};

export const getOverviewV2 = async (context: AuthContext, propertyId: string, filters: ReportFiltersV2): Promise<any> => {
  const provider = getDatabaseProvider();
  if (provider === "postgres") {
    const pool = openPostgresPool();
    await checkPropertyAccessPostgres(pool, context, propertyId);
    return getOverviewV2Postgres(pool, context, propertyId, filters);
  } else {
    const db = openRoomixDatabase();
    checkPropertyAccessSqlite(db, context, propertyId);
    return getOverviewV2Sqlite(db, context, propertyId, filters);
  }
};

export const getReservationsV2 = async (context: AuthContext, propertyId: string, filters: ReportFiltersV2): Promise<any> => {
  const provider = getDatabaseProvider();
  if (provider === "postgres") {
    const pool = openPostgresPool();
    await checkPropertyAccessPostgres(pool, context, propertyId);
    return getReservationsV2Postgres(pool, context, propertyId, filters);
  } else {
    const db = openRoomixDatabase();
    checkPropertyAccessSqlite(db, context, propertyId);
    return getReservationsV2Sqlite(db, context, propertyId, filters);
  }
};

export const getOccupancyV2 = async (context: AuthContext, propertyId: string, filters: ReportFiltersV2): Promise<any> => {
  const provider = getDatabaseProvider();
  if (provider === "postgres") {
    const pool = openPostgresPool();
    await checkPropertyAccessPostgres(pool, context, propertyId);
    return getOccupancyV2Postgres(pool, context, propertyId, filters);
  } else {
    const db = openRoomixDatabase();
    checkPropertyAccessSqlite(db, context, propertyId);
    return getOccupancyV2Sqlite(db, context, propertyId, filters);
  }
};

// --- Helper Functions to build time-series intervals ---
const buildTimeIntervals = (from: string, to: string, grouping: GroupingType): { start: Date; end: Date; label: string }[] => {
  const intervals: { start: Date; end: Date; label: string }[] = [];
  const startLimit = new Date(`${from}T00:00:00Z`);
  const endLimit = new Date(`${to}T00:00:00Z`);

  let current = new Date(startLimit);

  if (grouping === "daily") {
    while (current <= endLimit) {
      const dayEnd = new Date(current);
      intervals.push({
        start: new Date(current),
        end: dayEnd,
        label: current.toISOString().slice(0, 10),
      });
      current.setUTCDate(current.getUTCDate() + 1);
    }
  } else if (grouping === "weekly") {
    while (current <= endLimit) {
      const weekStart = new Date(current);
      const weekEnd = new Date(current);
      weekEnd.setUTCDate(weekEnd.getUTCDate() + 6);
      if (weekEnd > endLimit) {
        weekEnd.setTime(endLimit.getTime());
      }
      intervals.push({
        start: weekStart,
        end: weekEnd,
        label: `${weekStart.toISOString().slice(5, 10)} a ${weekEnd.toISOString().slice(5, 10)}`,
      });
      current.setUTCDate(current.getUTCDate() + 7);
    }
  } else {
    // monthly
    while (current <= endLimit) {
      const monthStart = new Date(Date.UTC(current.getUTCFullYear(), current.getUTCMonth(), 1));
      const monthEnd = new Date(Date.UTC(current.getUTCFullYear(), current.getUTCMonth() + 1, 0));
      const effectiveStart = monthStart < startLimit ? startLimit : monthStart;
      const effectiveEnd = monthEnd > endLimit ? endLimit : monthEnd;
      const monthLabel = monthStart.toLocaleString("pt-BR", { month: "short", year: "numeric", timeZone: "UTC" });
      intervals.push({
        start: effectiveStart,
        end: effectiveEnd,
        label: monthLabel,
      });
      current.setUTCMonth(current.getUTCMonth() + 1);
      current.setUTCDate(1);
    }
  }

  return intervals;
};

// Calculate overlapping nights helper
const getNightsOverlap = (chkIn: string, chkOut: string, start: Date, end: Date): number => {
  const cIn = new Date(`${chkIn}T00:00:00Z`);
  const cOut = new Date(`${chkOut}T00:00:00Z`);
  const s = start;
  const e = new Date(end);
  e.setUTCDate(e.getUTCDate() + 1); // bounds check

  const maxIn = cIn > s ? cIn : s;
  const minOut = cOut < e ? cOut : e;

  const diff = minOut.getTime() - maxIn.getTime();
  return Math.max(0, Math.ceil(diff / (1000 * 60 * 60 * 24)));
};

// Time-series mapping helper
const generateTimeSeries = (
  reservations: any[],
  from: string,
  to: string,
  dateBasis: DateBasisType,
  grouping: GroupingType,
  comparisonReservations: any[],
  compFrom: string,
  compTo: string,
  comparison: ComparisonType
) => {
  const currentIntervals = buildTimeIntervals(from, to, grouping);
  const compIntervals = comparison !== "none" ? buildTimeIntervals(compFrom, compTo, grouping) : [];

  // The chart must group the same filtered reservation set as the KPI totals.
  // For stay-overlap reports, reservations that started before the selected
  // range are anchored to the first visible day so their real revenue is not
  // silently omitted from the series.
  const groupingDate = (reservation: any, basis: DateBasisType, rangeStart: string) => {
    let rawDate: string;
    if (basis === "created") rawDate = String(reservation.created_at || "").slice(0, 10);
    else if (basis === "checkout") rawDate = String(reservation.check_out_date || "").slice(0, 10);
    else rawDate = String(reservation.check_in_date || "").slice(0, 10);
    if (basis === "stay" && rawDate && rawDate < rangeStart) rawDate = rangeStart;
    const date = new Date(`${rawDate}T00:00:00Z`);
    return Number.isNaN(date.getTime()) ? null : date;
  };

  const timeSeries = currentIntervals.map((interval, index) => {
    const inRange = reservations.filter((r) => {
      const date = groupingDate(r, dateBasis, from);
      return date !== null && date >= interval.start && date <= interval.end;
    });

    const activeInRange = inRange.filter((r) => !["cancelled", "no_show"].includes(r.status));

    const expectedRevenue = activeInRange.reduce((s, r) => s + (Number(r.total_amount) || 0), 0);

    const compInterval = compIntervals[index];
    let comparisonValue = 0;

    if (compInterval) {
      const compInRange = comparisonReservations.filter((r) => {
        const date = groupingDate(r, dateBasis, compFrom);
        return date !== null && date >= compInterval.start && date <= compInterval.end;
      });
      const activeCompInRange = compInRange.filter((r) => !["cancelled", "no_show"].includes(r.status));
      comparisonValue = activeCompInRange.reduce((s, r) => s + (Number(r.total_amount) || 0), 0);
    }

    return {
      label: interval.label,
      value: expectedRevenue,
      ...(comparison !== "none" ? { comparisonValue } : {}),
    };
  });

  return timeSeries;
};

// Build SQL filters query string
const buildSQLFilters = (filters: ReportFiltersV2, provider: "sqlite" | "postgres", paramsOffset = 0) => {
  let query = "";
  const params: any[] = [];
  let idx = paramsOffset;

  const addParam = (val: any) => {
    params.push(val);
    idx++;
    return provider === "sqlite" ? "?" : `$${idx}`;
  };

  if (filters.status) {
    query += ` AND r.status = ${addParam(filters.status)}`;
  }
  if (filters.source) {
    query += ` AND r.source = ${addParam(filters.source)}`;
  }
  if (filters.channel) {
    query += ` AND r.source = ${addParam(filters.channel)}`;
  }
  if (filters.roomTypeId) {
    query += ` AND r.room_type_id = ${addParam(filters.roomTypeId)}`;
  }
  if (filters.roomId) {
    query += ` AND r.room_id = ${addParam(filters.roomId)}`;
  }
  if (filters.paymentStatus) {
    query += ` AND r.payment_status = ${addParam(filters.paymentStatus)}`;
  }
  if (filters.search) {
    const searchPattern = `%${filters.search.toLowerCase()}%`;
    query += ` AND (LOWER(r.reservation_code) LIKE ${addParam(searchPattern)} OR LOWER(g.full_name) LIKE ${addParam(searchPattern)})`;
  }

  return { query, params };
};

// Get reservations query helper
const getReservationsBaseQuery = (
  propertyId: string,
  tenantId: string,
  from: string,
  to: string,
  dateBasis: DateBasisType,
  filters: ReportFiltersV2,
  provider: "sqlite" | "postgres",
  paramsOffset = 0
) => {
  const params: any[] = [];
  let idx = paramsOffset;

  const addParam = (val: any) => {
    params.push(val);
    idx++;
    return provider === "sqlite" ? "?" : `$${idx}`;
  };

  const propParam = addParam(propertyId);
  const tenantParam = addParam(tenantId);

  let dateClause = "";
  if (dateBasis === "stay") {
    dateClause = `r.check_in_date <= ${addParam(to)} AND r.check_out_date > ${addParam(from)}`;
  } else if (dateBasis === "created") {
    if (provider === "sqlite") {
      dateClause = `date(r.created_at) >= ${addParam(from)} AND date(r.created_at) <= ${addParam(to)}`;
    } else {
      dateClause = `(r.created_at::date) >= ${addParam(from)}::date AND (r.created_at::date) <= ${addParam(to)}::date`;
    }
  } else if (dateBasis === "checkin") {
    dateClause = `r.check_in_date >= ${addParam(from)} AND r.check_in_date <= ${addParam(to)}`;
  } else if (dateBasis === "checkout") {
    dateClause = `r.check_out_date >= ${addParam(from)} AND r.check_out_date <= ${addParam(to)}`;
  }

  const baseFilters = buildSQLFilters(filters, provider, idx);
  params.push(...baseFilters.params);

  const selectFields = `
    r.id, r.reservation_code, r.room_type_id, r.room_id,
    r.check_in_date, r.check_out_date, r.status, r.source,
    r.total_amount, r.paid_amount, r.payment_status, r.created_at,
    g.full_name AS guest_name, rt.name AS room_type_name, rooms.name AS unit_name
  `;

  const sql = `
    FROM reservations r
    JOIN guests g ON g.id = r.guest_id AND g.tenant_id = r.tenant_id AND g.property_id = r.property_id
    JOIN room_types rt ON rt.id = r.room_type_id AND rt.tenant_id = r.tenant_id AND rt.property_id = r.property_id
    JOIN rooms ON rooms.id = r.room_id AND rooms.tenant_id = r.tenant_id AND rooms.property_id = r.property_id
    WHERE r.property_id = ${propParam} AND r.tenant_id = ${tenantParam} AND r.deleted_at IS NULL
      AND ${dateClause} ${baseFilters.query}
  `;

  return { sql, selectFields, params };
};

// Calculate ALOS, Lead Time, ADR, etc.
const computeKpiSummary = (reservations: any[], activeRooms: number, daysCount: number, from: string, to: string) => {
  const totalReservations = reservations.length;
  const activeRes = reservations.filter((r) => !["cancelled", "no_show"].includes(r.status));
  const confirmedReservations = activeRes.length;
  const pendingReservations = reservations.filter((r) => r.status === "pending").length;
  const cancellations = reservations.filter((r) => r.status === "cancelled").length;
  const noShows = reservations.filter((r) => r.status === "no_show").length;

  const startLimit = new Date(`${from}T00:00:00Z`);
  const endLimit = new Date(`${to}T00:00:00Z`);

  const roomNightsSold = activeRes.reduce((sum, r) => sum + getNightsOverlap(r.check_in_date, r.check_out_date, startLimit, endLimit), 0);
  const roomNightsAvailable = activeRooms * daysCount;

  const occupancyRate = roomNightsAvailable > 0 ? (roomNightsSold / roomNightsAvailable) * 100 : 0;

  const expectedRevenue = activeRes.reduce((sum, r) => sum + (Number(r.total_amount) || 0), 0);
  const receivedRevenue = activeRes.reduce((sum, r) => sum + (Number(r.paid_amount) || 0), 0);
  const pendingRevenue = Math.max(0, expectedRevenue - receivedRevenue);

  const adr = roomNightsSold > 0 ? expectedRevenue / roomNightsSold : 0;
  const revpar = roomNightsAvailable > 0 ? expectedRevenue / roomNightsAvailable : 0;

  const averageLengthOfStay = confirmedReservations > 0 ? roomNightsSold / confirmedReservations : 0;

  // Average lead time
  let totalLeadTimeDays = 0;
  let leadTimeCount = 0;
  activeRes.forEach((r) => {
    if (r.created_at) {
      const created = new Date(r.created_at);
      const checkin = new Date(`${r.check_in_date}T00:00:00Z`);
      const diff = checkin.getTime() - created.getTime();
      const diffDays = diff / (1000 * 60 * 60 * 24);
      if (diffDays >= 0) {
        totalLeadTimeDays += diffDays;
        leadTimeCount++;
      }
    }
  });
  const averageLeadTime = leadTimeCount > 0 ? totalLeadTimeDays / leadTimeCount : 0;

  return {
    totalReservations,
    confirmedReservations,
    pendingReservations,
    cancellations,
    noShows,
    roomNightsSold,
    roomNightsAvailable,
    occupancyRate,
    expectedRevenue,
    receivedRevenue,
    pendingRevenue,
    adr,
    revpar,
    averageLengthOfStay,
    averageLeadTime,
  };
};

const buildCategoryOccupancy = (
  roomTypes: Array<{ id: string; name: string }>,
  reservations: any[],
  from: string,
  to: string,
) => {
  const startLimit = new Date(`${from}T00:00:00Z`);
  const endLimit = new Date(`${to}T00:00:00Z`);
  return roomTypes
    .map((roomType) => {
      const categoryReservations = reservations.filter(
        (reservation) => String(reservation.room_type_id) === String(roomType.id),
      );
      const activeReservations = categoryReservations.filter(
        (reservation) => !["cancelled", "no_show"].includes(reservation.status),
      );
      const roomNightsSold = activeReservations.reduce(
        (sum, reservation) => sum + getNightsOverlap(
          reservation.check_in_date,
          reservation.check_out_date,
          startLimit,
          endLimit,
        ),
        0,
      );
      return {
        roomTypeId: roomType.id,
        roomTypeName: roomType.name,
        reservations: categoryReservations.length,
        roomNightsSold,
      };
    })
    .sort((left, right) => right.roomNightsSold - left.roomNightsSold);
};

const matchesRoomFilters = (room: any, filters: ReportFiltersV2) =>
  (!filters.roomTypeId || String(room.room_type_id) === String(filters.roomTypeId))
  && (!filters.roomId || String(room.id) === String(filters.roomId));

// --- SQLite Implementations ---
const activeRoomCountSqlite = (
  db: RoomixDatabase,
  propertyId: string,
  tenantId: string,
  filters: ReportFiltersV2,
): number => {
  const conditions: string[] = [];
  const params: any[] = [propertyId, tenantId];
  if (filters.roomTypeId) {
    conditions.push("room_type_id = ?");
    params.push(filters.roomTypeId);
  }
  if (filters.roomId) {
    conditions.push("id = ?");
    params.push(filters.roomId);
  }
  const row = db
    .prepare(
      `SELECT COUNT(*) AS c FROM rooms
       WHERE property_id = ? AND tenant_id = ? AND deleted_at IS NULL
         AND status = 'active' AND is_active = 1
         ${conditions.length > 0 ? `AND ${conditions.join(" AND ")}` : ""}`
    )
    .get(...params) as { c: number } | undefined;
  return row ? Number(row.c) : 0;
};

const getOverviewV2Sqlite = (db: RoomixDatabase, context: AuthContext, propertyId: string, filters: ReportFiltersV2) => {
  const q = getReservationsBaseQuery(propertyId, context.tenantId, filters.from, filters.to, filters.dateBasis, filters, "sqlite");
  const reservations = db.prepare(`SELECT ${q.selectFields} ${q.sql}`).all(...q.params) as any[];

  const activeRooms = activeRoomCountSqlite(db, propertyId, context.tenantId, filters);
  const diffDays = Math.ceil((new Date(`${filters.to}T00:00:00Z`).getTime() - new Date(`${filters.from}T00:00:00Z`).getTime()) / (1000 * 60 * 60 * 24)) + 1;

  const currentSummary = computeKpiSummary(reservations, activeRooms, diffDays, filters.from, filters.to);

  let comparisonSummary: any = null;
  let deltas: any = {};
  let comparisonReservations: any[] = [];
  let compRange = { from: "", to: "" };

  if (filters.comparison !== "none") {
    compRange = computeShiftedRange(filters.from, filters.to, filters.comparison);
    const compQ = getReservationsBaseQuery(propertyId, context.tenantId, compRange.from, compRange.to, filters.dateBasis, filters, "sqlite");
    comparisonReservations = db.prepare(`SELECT ${compQ.selectFields} ${compQ.sql}`).all(...compQ.params) as any[];
    comparisonSummary = computeKpiSummary(comparisonReservations, activeRooms, diffDays, compRange.from, compRange.to);

    // compute deltas
    Object.keys(currentSummary).forEach((key) => {
      const currentVal = (currentSummary as any)[key];
      const compVal = (comparisonSummary as any)[key];
      if (compVal === 0) {
        deltas[`${key}Delta`] = currentVal > 0 ? 100 : 0;
      } else {
        deltas[`${key}Delta`] = ((currentVal - compVal) / compVal) * 100;
      }
    });
  }

  // Time-series grouping
  const timeSeries = generateTimeSeries(
    reservations,
    filters.from,
    filters.to,
    filters.dateBasis,
    filters.grouping,
    comparisonReservations,
    compRange.from,
    compRange.to,
    filters.comparison
  );

  // Groups by origin and status
  const normalizeOrigin = (source: unknown) => String(source || "direto");
  const origins = Array.from(new Set(reservations.map((r) => normalizeOrigin(r.source))));
  const byOrigin = origins.map((orig) => ({
    label: orig,
    value: reservations.filter((r) => normalizeOrigin(r.source) === orig).length,
  }));

  const statuses = Array.from(new Set(reservations.map((r) => r.status)));
  const byStatus = statuses.map((stat) => ({
    label: stat,
    value: reservations.filter((r) => r.status === stat).length,
  }));

  return {
    totals: currentSummary,
    deltas,
    timeSeries,
    byOrigin,
    byStatus,
  };
};

const getReservationsV2Sqlite = (db: RoomixDatabase, context: AuthContext, propertyId: string, filters: ReportFiltersV2) => {
  const q = getReservationsBaseQuery(propertyId, context.tenantId, filters.from, filters.to, filters.dateBasis, filters, "sqlite");

  // Sorting
  const sortFieldMap: Record<string, string> = {
    code: "r.reservation_code",
    guestName: "g.full_name",
    checkIn: "r.check_in_date",
    checkOut: "r.check_out_date",
    totalAmount: "r.total_amount",
    status: "r.status",
    source: "r.source",
  };
  const sortCol = sortFieldMap[filters.search ?? ""] || "r.check_in_date";
  const sortDir = "ASC"; // default sorting asc

  // Pagination
  const page = Math.max(1, Number(filters.page || 1));
  const pageSize = Math.max(1, Number(filters.pageSize || 10));
  const offset = (page - 1) * pageSize;

  const countQuery = `SELECT COUNT(*) AS total ${q.sql}`;
  const totalRow = db.prepare(countQuery).get(...q.params) as { total: number };
  const totalCount = totalRow ? Number(totalRow.total) : 0;

  const selectQuery = `SELECT ${q.selectFields} ${q.sql} ORDER BY ${sortCol} ${sortDir} LIMIT ? OFFSET ?`;
  const pageParams = [...q.params, pageSize, offset];
  const rows = db.prepare(selectQuery).all(...pageParams) as any[];

  // Aggregation of total expectations for headers
  const reservations = db.prepare(`SELECT ${q.selectFields} ${q.sql}`).all(...q.params) as any[];
  const activeRooms = activeRoomCountSqlite(db, propertyId, context.tenantId, filters);
  const diffDays = Math.ceil((new Date(`${filters.to}T00:00:00Z`).getTime() - new Date(`${filters.from}T00:00:00Z`).getTime()) / (1000 * 60 * 60 * 24)) + 1;
  const currentSummary = computeKpiSummary(reservations, activeRooms, diffDays, filters.from, filters.to);

  return {
    rows: rows.map((r) => ({
      id: r.id,
      reservationCode: r.reservation_code,
      guestName: r.guest_name,
      checkInDate: r.check_in_date,
      checkOutDate: r.check_out_date,
      nights: Math.ceil((new Date(`${r.check_out_date}T00:00:00Z`).getTime() - new Date(`${r.check_in_date}T00:00:00Z`).getTime()) / (1000 * 60 * 60 * 24)),
      roomTypeName: r.room_type_name,
      unitName: r.unit_name,
      status: r.status,
      source: r.source,
      totalAmount: r.total_amount,
      paidAmount: r.paid_amount,
      paymentStatus: r.payment_status || "pending",
      createdAt: r.created_at,
    })),
    totalCount,
    totals: currentSummary,
  };
};

const getOccupancyV2Sqlite = (db: RoomixDatabase, context: AuthContext, propertyId: string, filters: ReportFiltersV2) => {
  const q = getReservationsBaseQuery(propertyId, context.tenantId, filters.from, filters.to, "stay", filters, "sqlite");
  const reservations = db.prepare(`SELECT ${q.selectFields} ${q.sql}`).all(...q.params) as any[];

  const diffDays = Math.ceil((new Date(`${filters.to}T00:00:00Z`).getTime() - new Date(`${filters.from}T00:00:00Z`).getTime()) / (1000 * 60 * 60 * 24)) + 1;

  // Build daily breakdown
  const dailyBreakdown: any[] = [];
  const startLimit = new Date(`${filters.from}T00:00:00Z`);
  const endLimit = new Date(`${filters.to}T00:00:00Z`);
  let current = new Date(startLimit);

  // Fetch blocked / OOS rooms for daily count.
  // Room status check: SQLite database rooms status.
  const rooms = (db
    .prepare(`SELECT id, room_type_id, status, maintenance_status, is_active FROM rooms WHERE property_id = ? AND tenant_id = ? AND deleted_at IS NULL`)
    .all(propertyId, context.tenantId) as any[])
    .filter((room) => matchesRoomFilters(room, filters));
  const activeRooms = rooms.filter((room) => room.status === "active" && Number(room.is_active) === 1).length;
  const blockedCount = rooms.filter((r) => r.status === "blocked").length;
  const oosCount = rooms.filter((r) => r.status === "maintenance" || r.maintenance_status === "out_of_order").length;

  while (current <= endLimit) {
    const dayStr = current.toISOString().slice(0, 10);
    const dayDate = new Date(`${dayStr}T00:00:00Z`);
    const nextDay = new Date(dayDate);
    nextDay.setUTCDate(nextDay.getUTCDate() + 1);

    const activeRes = reservations.filter((r) => {
      if (["cancelled", "no_show"].includes(r.status)) return false;
      const cIn = new Date(`${r.check_in_date}T00:00:00Z`);
      const cOut = new Date(`${r.check_out_date}T00:00:00Z`);
      return cIn < nextDay && cOut > dayDate;
    });

    const occupied = activeRes.length;
    const available = Math.max(0, activeRooms - occupied);
    const expectedRevenue = activeRes.reduce((sum, r) => sum + (Number(r.total_amount) || 0) / Math.max(1, Math.ceil((new Date(`${r.check_out_date}T00:00:00Z`).getTime() - new Date(`${r.check_in_date}T00:00:00Z`).getTime()) / (1000 * 60 * 60 * 24))), 0);

    const adr = occupied > 0 ? expectedRevenue / occupied : 0;
    const revpar = activeRooms > 0 ? expectedRevenue / activeRooms : 0;

    dailyBreakdown.push({
      date: dayStr,
      totalUnits: rooms.length,
      availableUnits: activeRooms,
      occupiedUnits: occupied,
      blockedUnits: blockedCount,
      oosUnits: oosCount,
      occupancy: activeRooms > 0 ? (occupied / activeRooms) * 100 : 0,
      adr,
      revpar,
    });

    current.setUTCDate(current.getUTCDate() + 1);
  }

  // Forecast on-the-books next 7, 15, 30 days
  const getForecastForDays = (daysAhead: number) => {
    const today = new Date();
    const fStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
    const fEnd = new Date(fStart);
    fEnd.setUTCDate(fEnd.getUTCDate() + daysAhead - 1);

    const fRange = {
      from: fStart.toISOString().slice(0, 10),
      to: fEnd.toISOString().slice(0, 10),
    };

    const fRangeFilters: ReportFiltersV2 = {
      ...filters,
      from: fRange.from,
      to: fRange.to,
      dateBasis: "stay",
      comparison: "none",
      grouping: "daily",
    };
    const fQ = getReservationsBaseQuery(propertyId, context.tenantId, fRange.from, fRange.to, "stay", fRangeFilters, "sqlite");
    const fReservations = db.prepare(`SELECT ${fQ.selectFields} ${fQ.sql}`).all(...fQ.params) as any[];

    let totalOccupiedNights = 0;
    const fStartLimit = new Date(`${fRange.from}T00:00:00Z`);
    const fEndLimit = new Date(`${fRange.to}T00:00:00Z`);

    const activeF = fReservations.filter((r) => !["cancelled", "no_show"].includes(r.status));
    activeF.forEach((r) => {
      totalOccupiedNights += getNightsOverlap(r.check_in_date, r.check_out_date, fStartLimit, fEndLimit);
    });

    const totalAvailableNights = activeRooms * daysAhead;
    return totalAvailableNights > 0 ? (totalOccupiedNights / totalAvailableNights) * 100 : 0;
  };

  const currentSummary = computeKpiSummary(reservations, activeRooms, diffDays, filters.from, filters.to);

  let roomTypes = db
    .prepare(
      `SELECT id, name FROM room_types
       WHERE property_id = ? AND tenant_id = ? AND deleted_at IS NULL`,
    )
    .all(propertyId, context.tenantId) as Array<{ id: string; name: string }>;
  if (filters.roomTypeId) {
    roomTypes = roomTypes.filter((roomType) => roomType.id === filters.roomTypeId);
  } else if (filters.roomId) {
    const roomTypeIds = new Set(rooms.map((room) => String(room.room_type_id)));
    roomTypes = roomTypes.filter((roomType) => roomTypeIds.has(String(roomType.id)));
  }

  return {
    totals: currentSummary,
    dailyBreakdown,
    categoryOccupancy: buildCategoryOccupancy(roomTypes, reservations, filters.from, filters.to),
    forecast: {
      forecast7: getForecastForDays(7),
      forecast15: getForecastForDays(15),
      forecast30: getForecastForDays(30),
    },
  };
};

// --- PostgreSQL Implementations ---
const activeRoomCountPostgres = async (
  pool: RoomixPostgresPool,
  propertyId: string,
  tenantId: string,
  filters: ReportFiltersV2,
): Promise<number> => {
  const conditions: string[] = [];
  const params: unknown[] = [propertyId, tenantId];
  if (filters.roomTypeId) {
    params.push(filters.roomTypeId);
    conditions.push(`room_type_id = $${params.length}`);
  }
  if (filters.roomId) {
    params.push(filters.roomId);
    conditions.push(`id = $${params.length}`);
  }
  const res = await pool.query(
    `SELECT COUNT(*)::int AS c FROM rooms
     WHERE property_id = $1 AND tenant_id = $2 AND deleted_at IS NULL
       AND status = 'active' AND is_active = true
       ${conditions.length > 0 ? `AND ${conditions.join(" AND ")}` : ""}`,
    params,
  );
  return res.rows[0]?.c ?? 0;
};

const getOverviewV2Postgres = async (pool: RoomixPostgresPool, context: AuthContext, propertyId: string, filters: ReportFiltersV2) => {
  const q = getReservationsBaseQuery(propertyId, context.tenantId, filters.from, filters.to, filters.dateBasis, filters, "postgres");
  const res = await pool.query(`SELECT ${q.selectFields} ${q.sql}`, q.params);
  const reservations = res.rows;

  const activeRooms = await activeRoomCountPostgres(pool, propertyId, context.tenantId, filters);
  const diffDays = Math.ceil((new Date(`${filters.to}T00:00:00Z`).getTime() - new Date(`${filters.from}T00:00:00Z`).getTime()) / (1000 * 60 * 60 * 24)) + 1;

  const currentSummary = computeKpiSummary(reservations, activeRooms, diffDays, filters.from, filters.to);

  let comparisonSummary: any = null;
  let deltas: any = {};
  let comparisonReservations: any[] = [];
  let compRange = { from: "", to: "" };

  if (filters.comparison !== "none") {
    compRange = computeShiftedRange(filters.from, filters.to, filters.comparison);
    const compQ = getReservationsBaseQuery(propertyId, context.tenantId, compRange.from, compRange.to, filters.dateBasis, filters, "postgres");
    const compRes = await pool.query(`SELECT ${compQ.selectFields} ${compQ.sql}`, compQ.params);
    comparisonReservations = compRes.rows;
    comparisonSummary = computeKpiSummary(comparisonReservations, activeRooms, diffDays, compRange.from, compRange.to);

    // compute deltas
    Object.keys(currentSummary).forEach((key) => {
      const currentVal = (currentSummary as any)[key];
      const compVal = (comparisonSummary as any)[key];
      if (compVal === 0) {
        deltas[`${key}Delta`] = currentVal > 0 ? 100 : 0;
      } else {
        deltas[`${key}Delta`] = ((currentVal - compVal) / compVal) * 100;
      }
    });
  }

  const timeSeries = generateTimeSeries(
    reservations,
    filters.from,
    filters.to,
    filters.dateBasis,
    filters.grouping,
    comparisonReservations,
    compRange.from,
    compRange.to,
    filters.comparison
  );

  const normalizeOrigin = (source: unknown) => String(source || "direto");
  const origins = Array.from(new Set(reservations.map((r) => normalizeOrigin(r.source))));
  const byOrigin = origins.map((orig) => ({
    label: orig,
    value: reservations.filter((r) => normalizeOrigin(r.source) === orig).length,
  }));

  const statuses = Array.from(new Set(reservations.map((r) => r.status)));
  const byStatus = statuses.map((stat) => ({
    label: stat,
    value: reservations.filter((r) => r.status === stat).length,
  }));

  return {
    totals: currentSummary,
    deltas,
    timeSeries,
    byOrigin,
    byStatus,
  };
};

const getReservationsV2Postgres = async (pool: RoomixPostgresPool, context: AuthContext, propertyId: string, filters: ReportFiltersV2) => {
  const q = getReservationsBaseQuery(propertyId, context.tenantId, filters.from, filters.to, filters.dateBasis, filters, "postgres");

  const sortFieldMap: Record<string, string> = {
    code: "r.reservation_code",
    guestName: "g.full_name",
    checkIn: "r.check_in_date",
    checkOut: "r.check_out_date",
    totalAmount: "r.total_amount",
    status: "r.status",
    source: "r.source",
  };
  const sortCol = sortFieldMap[filters.search ?? ""] || "r.check_in_date";
  const sortDir = "ASC";

  const page = Math.max(1, Number(filters.page || 1));
  const pageSize = Math.max(1, Number(filters.pageSize || 10));
  const offset = (page - 1) * pageSize;

  const countQuery = `SELECT COUNT(*)::int AS total ${q.sql}`;
  const totalCountRes = await pool.query(countQuery, q.params);
  const totalCount = totalCountRes.rows[0]?.total ?? 0;

  const selectParams = [...q.params, pageSize, offset];
  const selectQuery = `SELECT ${q.selectFields} ${q.sql} ORDER BY ${sortCol} ${sortDir} LIMIT $${q.params.length + 1} OFFSET $${q.params.length + 2}`;
  const rowsRes = await pool.query(selectQuery, selectParams);
  const rows = rowsRes.rows;

  const reservationsRes = await pool.query(`SELECT ${q.selectFields} ${q.sql}`, q.params);
  const reservations = reservationsRes.rows;
  const activeRooms = await activeRoomCountPostgres(pool, propertyId, context.tenantId, filters);
  const diffDays = Math.ceil((new Date(`${filters.to}T00:00:00Z`).getTime() - new Date(`${filters.from}T00:00:00Z`).getTime()) / (1000 * 60 * 60 * 24)) + 1;
  const currentSummary = computeKpiSummary(reservations, activeRooms, diffDays, filters.from, filters.to);

  return {
    rows: rows.map((r) => ({
      id: r.id,
      reservationCode: r.reservation_code,
      guestName: r.guest_name,
      checkInDate: r.check_in_date,
      checkOutDate: r.check_out_date,
      nights: Math.ceil((new Date(`${r.check_out_date}T00:00:00Z`).getTime() - new Date(`${r.check_in_date}T00:00:00Z`).getTime()) / (1000 * 60 * 60 * 24)),
      roomTypeName: r.room_type_name,
      unitName: r.unit_name,
      status: r.status,
      source: r.source,
      totalAmount: r.total_amount,
      paidAmount: r.paid_amount,
      paymentStatus: r.payment_status || "pending",
      createdAt: r.created_at,
    })),
    totalCount,
    totals: currentSummary,
  };
};

const getOccupancyV2Postgres = async (pool: RoomixPostgresPool, context: AuthContext, propertyId: string, filters: ReportFiltersV2) => {
  const q = getReservationsBaseQuery(propertyId, context.tenantId, filters.from, filters.to, "stay", filters, "postgres");
  const res = await pool.query(`SELECT ${q.selectFields} ${q.sql}`, q.params);
  const reservations = res.rows;

  const diffDays = Math.ceil((new Date(`${filters.to}T00:00:00Z`).getTime() - new Date(`${filters.from}T00:00:00Z`).getTime()) / (1000 * 60 * 60 * 24)) + 1;

  const roomsRes = await pool.query(`SELECT id, room_type_id, status, maintenance_status, is_active FROM rooms WHERE property_id = $1 AND tenant_id = $2 AND deleted_at IS NULL`, [propertyId, context.tenantId]);
  const rooms = roomsRes.rows.filter((room) => matchesRoomFilters(room, filters));
  const activeRooms = rooms.filter((room) => room.status === "active" && room.is_active === true).length;
  const blockedCount = rooms.filter((r) => r.status === "blocked").length;
  const oosCount = rooms.filter((r) => r.status === "maintenance" || r.maintenance_status === "out_of_order").length;

  const dailyBreakdown: any[] = [];
  const startLimit = new Date(`${filters.from}T00:00:00Z`);
  const endLimit = new Date(`${filters.to}T00:00:00Z`);
  let current = new Date(startLimit);

  while (current <= endLimit) {
    const dayStr = current.toISOString().slice(0, 10);
    const dayDate = new Date(`${dayStr}T00:00:00Z`);
    const nextDay = new Date(dayDate);
    nextDay.setUTCDate(nextDay.getUTCDate() + 1);

    const activeRes = reservations.filter((r) => {
      if (["cancelled", "no_show"].includes(r.status)) return false;
      const cIn = new Date(`${r.check_in_date}T00:00:00Z`);
      const cOut = new Date(`${r.check_out_date}T00:00:00Z`);
      return cIn < nextDay && cOut > dayDate;
    });

    const occupied = activeRes.length;
    const expectedRevenue = activeRes.reduce((sum, r) => sum + (Number(r.total_amount) || 0) / Math.max(1, Math.ceil((new Date(`${r.check_out_date}T00:00:00Z`).getTime() - new Date(`${r.check_in_date}T00:00:00Z`).getTime()) / (1000 * 60 * 60 * 24))), 0);

    const adr = occupied > 0 ? expectedRevenue / occupied : 0;
    const revpar = activeRooms > 0 ? expectedRevenue / activeRooms : 0;

    dailyBreakdown.push({
      date: dayStr,
      totalUnits: rooms.length,
      availableUnits: activeRooms,
      occupiedUnits: occupied,
      blockedUnits: blockedCount,
      oosUnits: oosCount,
      occupancy: activeRooms > 0 ? (occupied / activeRooms) * 100 : 0,
      adr,
      revpar,
    });

    current.setUTCDate(current.getUTCDate() + 1);
  }

  const getForecastForDays = async (daysAhead: number) => {
    const today = new Date();
    const fStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
    const fEnd = new Date(fStart);
    fEnd.setUTCDate(fEnd.getUTCDate() + daysAhead - 1);

    const fRange = {
      from: fStart.toISOString().slice(0, 10),
      to: fEnd.toISOString().slice(0, 10),
    };

    const fRangeFilters: ReportFiltersV2 = {
      ...filters,
      from: fRange.from,
      to: fRange.to,
      dateBasis: "stay",
      comparison: "none",
      grouping: "daily",
    };
    const fQ = getReservationsBaseQuery(propertyId, context.tenantId, fRange.from, fRange.to, "stay", fRangeFilters, "postgres");
    const fRes = await pool.query(`SELECT ${fQ.selectFields} ${fQ.sql}`, fQ.params);
    const fReservations = fRes.rows;

    let totalOccupiedNights = 0;
    const fStartLimit = new Date(`${fRange.from}T00:00:00Z`);
    const fEndLimit = new Date(`${fRange.to}T00:00:00Z`);

    const activeF = fReservations.filter((r) => !["cancelled", "no_show"].includes(r.status));
    activeF.forEach((r) => {
      totalOccupiedNights += getNightsOverlap(r.check_in_date, r.check_out_date, fStartLimit, fEndLimit);
    });

    const totalAvailableNights = activeRooms * daysAhead;
    return totalAvailableNights > 0 ? (totalOccupiedNights / totalAvailableNights) * 100 : 0;
  };

  const currentSummary = computeKpiSummary(reservations, activeRooms, diffDays, filters.from, filters.to);

  const roomTypesRes = await pool.query<{ id: string; name: string }>(
    `SELECT id, name FROM room_types
     WHERE property_id = $1 AND tenant_id = $2 AND deleted_at IS NULL`,
    [propertyId, context.tenantId],
  );
  let roomTypes = filters.roomTypeId
    ? roomTypesRes.rows.filter((roomType) => roomType.id === filters.roomTypeId)
    : roomTypesRes.rows;
  if (!filters.roomTypeId && filters.roomId) {
    const roomTypeIds = new Set(rooms.map((room) => String(room.room_type_id)));
    roomTypes = roomTypes.filter((roomType) => roomTypeIds.has(String(roomType.id)));
  }

  return {
    totals: currentSummary,
    dailyBreakdown,
    categoryOccupancy: buildCategoryOccupancy(roomTypes, reservations, filters.from, filters.to),
    forecast: {
      forecast7: await getForecastForDays(7),
      forecast15: await getForecastForDays(15),
      forecast30: await getForecastForDays(30),
    },
  };
};
