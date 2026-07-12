// Frontend service for the Reports module and the Operational Pulse.
// All calls hit tenant/property-scoped, plan-gated, READ-ONLY backend endpoints
// in server.ts. The backend is the source of truth; this layer only fetches,
// shapes errors, and builds CSV downloads.

export type ReportType =
  | "summary"
  | "occupancy"
  | "financial"
  | "channels"
  | "reservations"
  | "guests"
  | "cancellations";

// Advanced report unlock order — MUST mirror ADVANCED_REPORT_ORDER in
// server/planGates.ts so the lock badges match what the backend enforces.
export const ADVANCED_REPORT_ORDER: ReportType[] = [
  "occupancy",
  "financial",
  "channels",
  "reservations",
  "guests",
  "cancellations",
];

export const isAdvancedReport = (type: ReportType) => ADVANCED_REPORT_ORDER.includes(type);

// advancedReportLimit per plan (mirrors PLAN_FEATURE_LIMITS in App.tsx):
// Starter 0 / Growth 1 / Evolution 5 / Enterprise null (unlimited).
const ADVANCED_REPORT_LIMIT: Record<string, number | null> = {
  starter: 0,
  growth: 1,
  evolution: 5,
  enterprise: null,
};

const normalizePlan = (planTier?: string | null) =>
  String(planTier || "starter").trim().toLowerCase();

export const advancedReportLimitForPlan = (planTier?: string | null): number | null => {
  const key = normalizePlan(planTier);
  return key in ADVANCED_REPORT_LIMIT ? ADVANCED_REPORT_LIMIT[key] : 0;
};

export const unlockedAdvancedReportsForPlan = (planTier?: string | null): ReportType[] => {
  const limit = advancedReportLimitForPlan(planTier);
  if (limit === null) return [...ADVANCED_REPORT_ORDER];
  if (limit <= 0) return [];
  return ADVANCED_REPORT_ORDER.slice(0, limit);
};

export const canUseReportForPlan = (type: ReportType, planTier?: string | null): boolean => {
  if (type === "summary") return true;
  if (!isAdvancedReport(type)) return false;
  return unlockedAdvancedReportsForPlan(planTier).includes(type);
};

export const canUseOperationalPulseForPlan = (planTier?: string | null): boolean =>
  ["evolution", "enterprise"].includes(normalizePlan(planTier));

export type ReportRange = { from: string; to: string; days: number };
export type ReportFilters = { status?: string; source?: string };

export class ReportFetchError extends Error {
  code: string;
  status: number;
  constructor(status: number, code: string) {
    super(code);
    this.name = "ReportFetchError";
    this.status = status;
    this.code = code;
  }
}

const buildQuery = (params: Record<string, string | undefined>) => {
  const usp = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value) usp.set(key, value);
  }
  const s = usp.toString();
  return s ? `?${s}` : "";
};

export const fetchReport = async (
  propertyId: string,
  type: ReportType,
  range: { from: string; to: string },
  filters: ReportFilters = {},
): Promise<any> => {
  const query = buildQuery({ from: range.from, to: range.to, status: filters.status, source: filters.source });
  const response = await fetch(
    `/api/properties/${encodeURIComponent(propertyId)}/reports/${encodeURIComponent(type)}${query}`,
    { credentials: "include", headers: { Accept: "application/json" } },
  );
  if (!response.ok) {
    let code = `HTTP_${response.status}`;
    try {
      const body = await response.json();
      if (body && typeof body.error === "string") code = body.error;
      else if (body && typeof body.code === "string") code = body.code;
    } catch {
      /* ignore non-JSON error bodies */
    }
    throw new ReportFetchError(response.status, code);
  }
  const body = await response.json();
  return body?.report ?? null;
};

export const fetchReportV2 = async (
  propertyId: string,
  type: string,
  filters: any,
  signal?: AbortSignal,
): Promise<any> => {
  const params: Record<string, string | undefined> = {
    from: filters.from,
    to: filters.to,
    dateBasis: filters.dateBasis,
    comparison: filters.comparison,
    grouping: filters.grouping,
    status: filters.status,
    source: filters.source,
    channel: filters.channel,
    roomTypeId: filters.roomTypeId,
    roomId: filters.roomId,
    paymentStatus: filters.paymentStatus,
    search: filters.search,
    page: filters.page ? String(filters.page) : undefined,
    pageSize: filters.pageSize ? String(filters.pageSize) : undefined,
  };
  const query = buildQuery(params);
  const reportPath = type
    .split("/")
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  const response = await fetch(
    `/api/properties/${encodeURIComponent(propertyId)}/reports/${reportPath}${query}`,
    { credentials: "include", headers: { Accept: "application/json" }, signal },
  );
  if (!response.ok) {
    let code = `HTTP_${response.status}`;
    try {
      const body = await response.json();
      if (body && typeof body.error === "string") code = body.error;
      else if (body && typeof body.code === "string") code = body.code;
    } catch {
      /* ignore */
    }
    throw new ReportFetchError(response.status, code);
  }
  const body = await response.json();
  return body?.report ?? null;
};


export const fetchOperationalPulse = async (propertyId: string, date?: string): Promise<any> => {
  const query = buildQuery({ date });
  const response = await fetch(
    `/api/properties/${encodeURIComponent(propertyId)}/operational-pulse${query}`,
    { credentials: "include", headers: { Accept: "application/json" } },
  );
  if (!response.ok) {
    let code = `HTTP_${response.status}`;
    try {
      const body = await response.json();
      if (body && typeof body.error === "string") code = body.error;
    } catch {
      /* ignore */
    }
    throw new ReportFetchError(response.status, code);
  }
  const body = await response.json();
  return body?.pulse ?? null;
};

// --- CSV helpers -----------------------------------------------------------

const csvCell = (value: unknown): string => {
  const raw = value === null || value === undefined ? "" : String(value);
  // Neutralize spreadsheet formula injection (OWASP CSV injection): a leading
  // = + - @ TAB or CR makes Excel/Sheets evaluate the cell as a formula. Guest,
  // room-type and channel names can come from OTA imports or public booking-engine
  // input, so prefix a single quote before they reach a spreadsheet.
  const text = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\n;]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
};

export const buildCsv = (headers: string[], rows: Array<Array<unknown>>): string => {
  const lines = [headers.map(csvCell).join(",")];
  for (const row of rows) lines.push(row.map(csvCell).join(","));
  return `﻿${lines.join("\r\n")}`; // BOM so Excel reads UTF-8 accents.
};

export const downloadCsv = (filename: string, csv: string) => {
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

// Turn any report payload into a (headers, rows) tuple for CSV export.
export const reportToCsvTable = (
  report: any,
): { headers: string[]; rows: Array<Array<unknown>> } => {
  if (!report || typeof report !== "object") return { headers: [], rows: [] };
  switch (report.type) {
    case "reservations":
    case "cancellations": {
      const rows: any[] = Array.isArray(report.rows) ? report.rows : [];
      return {
        headers: ["code", "guest", "roomType", "checkIn", "checkOut", "nights", "status", "source", "total", "paid", "paymentStatus"],
        rows: rows.map((r) => [
          r.reservationCode,
          r.guestName,
          r.roomTypeName,
          r.checkInDate,
          r.checkOutDate,
          r.nights,
          r.status,
          r.source,
          r.totalAmount,
          r.paidAmount,
          r.paymentStatus,
        ]),
      };
    }
    case "occupancy": {
      const rows: any[] = Array.isArray(report.byRoomType) ? report.byRoomType : [];
      return {
        headers: ["roomType", "reservations", "roomNightsSold"],
        rows: rows.map((r) => [r.roomTypeName, r.reservations, r.roomNightsSold]),
      };
    }
    case "channels": {
      const rows: any[] = Array.isArray(report.bySource) ? report.bySource : [];
      return {
        headers: ["source", "reservations", "expectedRevenue", "receivedRevenue", "sharePct"],
        rows: rows.map((r) => [r.source, r.reservations, r.expectedRevenue, r.receivedRevenue, r.sharePct]),
      };
    }
    case "financial": {
      const rows: any[] = Array.isArray(report.byStatus) ? report.byStatus : [];
      return {
        headers: ["paymentStatus", "count", "expected", "received"],
        rows: rows.map((r) => [r.paymentStatus, r.count, r.expected, r.received]),
      };
    }
    case "guests": {
      const rows: any[] = Array.isArray(report.topGuests) ? report.topGuests : [];
      return {
        headers: ["guest", "reservations", "nights", "totalSpent"],
        rows: rows.map((r) => [r.guestName, r.reservations, r.nights, r.totalSpent]),
      };
    }
    case "summary":
    default: {
      const totals = report.totals ?? {};
      return {
        headers: ["metric", "value"],
        rows: Object.entries(totals).map(([k, v]) => [k, v]),
      };
    }
  }
};
