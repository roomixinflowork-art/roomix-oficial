import crypto from "node:crypto";
import {
  closePostgresPool,
  getDatabaseProvider,
  openPostgresPool,
  openRoomixDatabase,
  type DatabaseProvider,
  type RoomixDatabase,
  type RoomixPostgresPool,
} from "../db/database.ts";
import {
  SecurityError,
  decryptField,
  encryptField,
  type AuthContext,
} from "../security.ts";

export type FnrhEnvironment = "disabled" | "sandbox" | "production";
export type FnrhCadasturStatus = "unknown" | "pending" | "regular" | "irregular";
export type FnrhReservationStatusValue =
  | "not_ready"
  | "pending_guest_data"
  | "ready"
  | "queued"
  | "sent"
  | "accepted"
  | "rejected"
  | "failed"
  | "skipped";
export type FnrhLogAction = "validate" | "queue" | "submit" | "retry" | "skip" | "connection_test";
export type FnrhLogStatus = "success" | "failed" | "skipped";

export type FnrhSettingsInput = {
  enabled?: unknown;
  environment?: unknown;
  cadasturStatus?: unknown;
  cadastur_status?: unknown;
  cadasturNumber?: unknown;
  cadastur_number?: unknown;
  fnrhResponsibleName?: unknown;
  fnrh_responsible_name?: unknown;
  fnrhResponsibleCpf?: unknown;
  fnrh_responsible_cpf?: unknown;
  responsibleCpf?: unknown;
  apiKey?: unknown;
  api_key?: unknown;
  apiVersion?: unknown;
  api_version?: unknown;
  clearApiKey?: unknown;
  clear_api_key?: unknown;
  clearResponsibleCpf?: unknown;
  clear_responsible_cpf?: unknown;
};

export type FnrhSettingsPublic = {
  id: string | null;
  tenantId: string;
  organizationId: string;
  propertyId: string;
  enabled: boolean;
  environment: FnrhEnvironment;
  cadasturStatus: FnrhCadasturStatus;
  cadasturNumber: string | null;
  fnrhResponsibleName: string | null;
  fnrhResponsibleCpfMasked: string | null;
  hasApiKey: boolean;
  apiVersion: string;
  lastConnectionTestAt: string | null;
  lastConnectionStatus: string | null;
  lastConnectionError: string | null;
  createdAt: string | null;
  updatedAt: string | null;
};

export type FnrhReservationStatusRecord = {
  id: string;
  tenantId: string;
  organizationId: string;
  propertyId: string;
  reservationId: string;
  guestId: string;
  status: FnrhReservationStatusValue;
  fnrhExternalId: string | null;
  protocolNumber: string | null;
  lastPayloadHash: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  lastAttemptAt: string | null;
  acceptedAt: string | null;
  missingFields: string[];
  createdAt: string;
  updatedAt: string;
};

export type FnrhSubmissionLogRecord = {
  id: string;
  tenantId: string;
  organizationId: string;
  propertyId: string;
  reservationId: string | null;
  guestId: string | null;
  action: FnrhLogAction;
  status: FnrhLogStatus;
  environment: FnrhEnvironment;
  requestSummary: Record<string, unknown>;
  responseSummary: Record<string, unknown>;
  errorCode: string | null;
  errorMessage: string | null;
  createdByUserId: string | null;
  createdAt: string;
};

export type FnrhReadinessResult = {
  statusRecord: FnrhReservationStatusRecord;
  missingFields: string[];
  dryRun: true;
};

export type FnrhQueueResult = FnrhReadinessResult & {
  queued: boolean;
  log: FnrhSubmissionLogRecord;
};

export type FnrhConnectionTestResult = {
  status: FnrhLogStatus;
  message: string;
  environment: FnrhEnvironment;
  dryRun: true;
  settings: FnrhSettingsPublic;
  log: FnrhSubmissionLogRecord;
};

type PropertyRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
  workspace_id: string;
};

type FnrhSettingsRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
  property_id: string;
  enabled: boolean | number;
  environment: FnrhEnvironment;
  cadastur_status: FnrhCadasturStatus;
  cadastur_number: string | null;
  fnrh_responsible_name: string | null;
  fnrh_responsible_cpf_encrypted: string | null;
  api_key_encrypted: string | null;
  api_version: string;
  last_connection_test_at: string | Date | null;
  last_connection_status: string | null;
  last_connection_error: string | null;
  created_at: string | Date;
  updated_at: string | Date;
};

type FnrhStatusRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
  property_id: string;
  reservation_id: string;
  guest_id: string;
  status: FnrhReservationStatusValue;
  fnrh_external_id: string | null;
  protocol_number: string | null;
  last_payload_hash: string | null;
  last_error_code: string | null;
  last_error_message: string | null;
  last_attempt_at: string | Date | null;
  accepted_at: string | Date | null;
  missing_fields_json: string | string[] | null;
  created_at: string | Date;
  updated_at: string | Date;
};

type FnrhLogRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
  property_id: string;
  reservation_id: string | null;
  guest_id: string | null;
  action: FnrhLogAction;
  status: FnrhLogStatus;
  environment: FnrhEnvironment;
  request_summary_json: string | Record<string, unknown> | null;
  response_summary_json: string | Record<string, unknown> | null;
  error_code: string | null;
  error_message: string | null;
  created_by_user_id: string | null;
  created_at: string | Date;
};

type ReservationGuestRow = {
  reservation_id: string;
  tenant_id: string;
  organization_id: string;
  property_id: string;
  guest_id: string;
  reservation_code: string;
  check_in_date: string | Date | null;
  check_out_date: string | Date | null;
  status: string;
  source: string;
  adults: number | string | null;
  children: number | string | null;
  total_amount: number | string | null;
  paid_amount: number | string | null;
  guest_full_name: string | null;
  guest_email: string | null;
  guest_phone: string | null;
  document_type: string | null;
  document_number: string | null;
  country: string | null;
};

type FnrhSettingsPrivate = {
  public: FnrhSettingsPublic;
  apiKeyEncrypted: string | null;
  responsibleCpfEncrypted: string | null;
};

export type FnrhStore = {
  provider: DatabaseProvider;
  close(): Promise<void>;
  getFNRHSettings(context: AuthContext, propertyId: string): Promise<FnrhSettingsPublic>;
  updateFNRHSettings(context: AuthContext, propertyId: string, input: FnrhSettingsInput): Promise<FnrhSettingsPublic>;
  testFNRHConnection(context: AuthContext, propertyId: string, createdByUserId?: string): Promise<FnrhConnectionTestResult>;
  evaluateReservationFNRHReadiness(
    context: AuthContext,
    propertyId: string,
    reservationId: string,
    createdByUserId?: string,
  ): Promise<FnrhReadinessResult>;
  listFNRHReservationStatuses(context: AuthContext, propertyId: string, limit?: number): Promise<FnrhReservationStatusRecord[]>;
  listFNRHLogs(context: AuthContext, propertyId: string, limit?: number): Promise<FnrhSubmissionLogRecord[]>;
  queueFNRHSubmission(context: AuthContext, propertyId: string, reservationId: string, createdByUserId?: string): Promise<FnrhQueueResult>;
  retryFNRHSubmission(context: AuthContext, propertyId: string, reservationId: string, createdByUserId?: string): Promise<FnrhQueueResult>;
};

const allowedEnvironments: readonly FnrhEnvironment[] = ["disabled", "sandbox", "production"];
const allowedCadasturStatuses: readonly FnrhCadasturStatus[] = ["unknown", "pending", "regular", "irregular"];

const nowIso = () => new Date().toISOString();

const toIso = (value: string | Date | null | undefined) => {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString();
};

const dateOnly = (value: string | Date | null | undefined) => {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
};

const getInput = (input: Record<string, unknown>, ...keys: string[]) => {
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(input, key)) return input[key];
  }
  return undefined;
};

const cleanOptionalText = (value: unknown) => {
  if (value === undefined || value === null) return undefined;
  const text = String(value).trim();
  return text || null;
};

const readBoolean = (value: unknown, fallback: boolean) => {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value === "boolean") return value;
  const text = String(value).trim().toLowerCase();
  if (["1", "true", "yes", "sim", "on", "enabled"].includes(text)) return true;
  if (["0", "false", "no", "nao", "não", "off", "disabled"].includes(text)) return false;
  throw new SecurityError(400, "FNRH_ENABLED_INVALID");
};

const readAllowed = <T extends string>(value: unknown, allowed: readonly T[], fallback: T, code: string): T => {
  if (value === undefined || value === null || value === "") return fallback;
  const text = String(value).trim();
  if (allowed.includes(text as T)) return text as T;
  throw new SecurityError(400, code);
};

const parseJsonRecord = (value: unknown): Record<string, unknown> => {
  if (!value) return {};
  if (typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  try {
    const parsed = JSON.parse(String(value));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
};

const parseJsonArray = (value: unknown): string[] => {
  if (!value) return [];
  if (Array.isArray(value)) return value.map(String);
  try {
    const parsed = JSON.parse(String(value));
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
};

const sanitizeSummary = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const sanitized: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (/api[_-]?key|secret|token|credential|authorization|cookie|cpf|document|passport|rg/i.test(key)) {
      sanitized[key] = "***";
      continue;
    }
    if (Array.isArray(entry)) {
      sanitized[key] = entry.map((item) =>
        item && typeof item === "object" ? sanitizeSummary(item) : item,
      );
      continue;
    }
    if (entry && typeof entry === "object") {
      sanitized[key] = sanitizeSummary(entry);
      continue;
    }
    sanitized[key] = entry;
  }
  return sanitized;
};

const maskCpf = (value: string | null) => {
  if (!value) return null;
  const digits = value.replace(/\D/g, "");
  if (digits.length >= 11) return `***.***.***-${digits.slice(-2)}`;
  if (digits.length > 0) return `***${digits.slice(-2)}`;
  return "***";
};

const maskEncryptedCpf = (encrypted: string | null) => {
  if (!encrypted) return null;
  try {
    return maskCpf(decryptField(encrypted));
  } catch {
    return "***";
  }
};

const hashPayload = (payload: Record<string, unknown>) =>
  crypto.createHash("sha256").update(JSON.stringify(sanitizeSummary(payload))).digest("hex");

const toSettingsPublic = (row: FnrhSettingsRow | null, property: PropertyRow): FnrhSettingsPublic => ({
  id: row?.id || null,
  tenantId: row?.tenant_id || property.tenant_id,
  organizationId: row?.organization_id || property.organization_id,
  propertyId: row?.property_id || property.id,
  enabled: Boolean(row?.enabled),
  environment: row?.environment || "disabled",
  cadasturStatus: row?.cadastur_status || "unknown",
  cadasturNumber: row?.cadastur_number || null,
  fnrhResponsibleName: row?.fnrh_responsible_name || null,
  fnrhResponsibleCpfMasked: maskEncryptedCpf(row?.fnrh_responsible_cpf_encrypted || null),
  hasApiKey: Boolean(row?.api_key_encrypted),
  apiVersion: row?.api_version || "v1",
  lastConnectionTestAt: toIso(row?.last_connection_test_at || null),
  lastConnectionStatus: row?.last_connection_status || null,
  lastConnectionError: row?.last_connection_error || null,
  createdAt: toIso(row?.created_at || null),
  updatedAt: toIso(row?.updated_at || null),
});

const toSettingsPrivate = (row: FnrhSettingsRow | null, property: PropertyRow): FnrhSettingsPrivate => ({
  public: toSettingsPublic(row, property),
  apiKeyEncrypted: row?.api_key_encrypted || null,
  responsibleCpfEncrypted: row?.fnrh_responsible_cpf_encrypted || null,
});

const toStatusRecord = (row: FnrhStatusRow): FnrhReservationStatusRecord => ({
  id: row.id,
  tenantId: row.tenant_id,
  organizationId: row.organization_id,
  propertyId: row.property_id,
  reservationId: row.reservation_id,
  guestId: row.guest_id,
  status: row.status,
  fnrhExternalId: row.fnrh_external_id || null,
  protocolNumber: row.protocol_number || null,
  lastPayloadHash: row.last_payload_hash || null,
  lastErrorCode: row.last_error_code || null,
  lastErrorMessage: row.last_error_message || null,
  lastAttemptAt: toIso(row.last_attempt_at),
  acceptedAt: toIso(row.accepted_at),
  missingFields: parseJsonArray(row.missing_fields_json),
  createdAt: toIso(row.created_at) || nowIso(),
  updatedAt: toIso(row.updated_at) || nowIso(),
});

const toLogRecord = (row: FnrhLogRow): FnrhSubmissionLogRecord => ({
  id: row.id,
  tenantId: row.tenant_id,
  organizationId: row.organization_id,
  propertyId: row.property_id,
  reservationId: row.reservation_id || null,
  guestId: row.guest_id || null,
  action: row.action,
  status: row.status,
  environment: row.environment,
  requestSummary: sanitizeSummary(parseJsonRecord(row.request_summary_json)),
  responseSummary: sanitizeSummary(parseJsonRecord(row.response_summary_json)),
  errorCode: row.error_code || null,
  errorMessage: row.error_message || null,
  createdByUserId: row.created_by_user_id || null,
  createdAt: toIso(row.created_at) || nowIso(),
});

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

const normalizeSettingsInput = (input: FnrhSettingsInput, existing: FnrhSettingsPrivate) => {
  const source = input as Record<string, unknown>;
  const environment = readAllowed(
    getInput(source, "environment"),
    allowedEnvironments,
    existing.public.environment,
    "FNRH_ENVIRONMENT_INVALID",
  );
  if (environment === "production") {
    throw new SecurityError(403, "FNRH_PRODUCTION_BLOCKED");
  }

  const cadasturStatus = readAllowed(
    getInput(source, "cadasturStatus", "cadastur_status"),
    allowedCadasturStatuses,
    existing.public.cadasturStatus,
    "FNRH_CADASTUR_STATUS_INVALID",
  );
  const enabled = environment === "disabled" ? false : readBoolean(getInput(source, "enabled"), existing.public.enabled);

  return {
    enabled,
    environment,
    cadasturStatus,
    cadasturNumber:
      getInput(source, "cadasturNumber", "cadastur_number") === undefined
        ? existing.public.cadasturNumber
        : cleanOptionalText(getInput(source, "cadasturNumber", "cadastur_number")),
    fnrhResponsibleName:
      getInput(source, "fnrhResponsibleName", "fnrh_responsible_name") === undefined
        ? existing.public.fnrhResponsibleName
        : cleanOptionalText(getInput(source, "fnrhResponsibleName", "fnrh_responsible_name")),
    apiVersion:
      cleanOptionalText(getInput(source, "apiVersion", "api_version")) ||
      existing.public.apiVersion ||
      "v1",
    responsibleCpf:
      cleanOptionalText(getInput(source, "fnrhResponsibleCpf", "fnrh_responsible_cpf", "responsibleCpf")),
    apiKey: cleanOptionalText(getInput(source, "apiKey", "api_key")),
    clearApiKey: readBoolean(getInput(source, "clearApiKey", "clear_api_key"), false),
    clearResponsibleCpf: readBoolean(getInput(source, "clearResponsibleCpf", "clear_responsible_cpf"), false),
  };
};

const buildPayloadSummary = (reservation: ReservationGuestRow, settings: FnrhSettingsPrivate) => ({
  dryRun: true,
  propertyId: reservation.property_id,
  reservationId: reservation.reservation_id,
  guestId: reservation.guest_id,
  reservationCode: reservation.reservation_code,
  checkInDate: dateOnly(reservation.check_in_date),
  checkOutDate: dateOnly(reservation.check_out_date),
  guest: {
    hasName: Boolean(reservation.guest_full_name),
    hasEmail: Boolean(reservation.guest_email),
    hasPhone: Boolean(reservation.guest_phone),
    hasDocumentType: Boolean(reservation.document_type),
    hasDocumentNumber: Boolean(reservation.document_number),
    country: reservation.country || null,
  },
  settings: {
    enabled: settings.public.enabled,
    environment: settings.public.environment,
    cadasturStatus: settings.public.cadasturStatus,
    hasCadasturNumber: Boolean(settings.public.cadasturNumber),
    hasResponsibleName: Boolean(settings.public.fnrhResponsibleName),
    hasResponsibleCpf: Boolean(settings.responsibleCpfEncrypted),
    hasApiKey: Boolean(settings.apiKeyEncrypted),
    apiVersion: settings.public.apiVersion,
  },
});

const missingReservationFields = (reservation: ReservationGuestRow, settings: FnrhSettingsPrivate) => {
  const guestMissing: string[] = [];
  if (!reservation.guest_full_name) guestMissing.push("guest.full_name");
  if (!reservation.document_type) guestMissing.push("guest.document_type");
  if (!reservation.document_number) guestMissing.push("guest.document_number");
  if (!reservation.country) guestMissing.push("guest.country");
  if (!dateOnly(reservation.check_in_date)) guestMissing.push("reservation.check_in_date");
  if (!dateOnly(reservation.check_out_date)) guestMissing.push("reservation.check_out_date");

  const settingsMissing: string[] = [];
  if (!settings.public.enabled || settings.public.environment === "disabled") settingsMissing.push("settings.enabled");
  if (settings.public.environment === "production") settingsMissing.push("settings.production_blocked");
  if (settings.public.cadasturStatus !== "regular") settingsMissing.push("settings.cadastur_regular");
  if (!settings.public.cadasturNumber) settingsMissing.push("settings.cadastur_number");
  if (!settings.public.fnrhResponsibleName) settingsMissing.push("settings.responsible_name");
  if (!settings.responsibleCpfEncrypted) settingsMissing.push("settings.responsible_cpf");
  if (!settings.apiKeyEncrypted) settingsMissing.push("settings.api_key");

  return { guestMissing, settingsMissing, all: [...guestMissing, ...settingsMissing] };
};

export const createSqliteFnrhStore = (db = openRoomixDatabase()): FnrhStore => {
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

  const getSettingsPrivate = (context: AuthContext, propertyId: string) => {
    const property = getPropertyRow(context, propertyId);
    const row = db
      .prepare(
        `SELECT * FROM fnrh_property_settings
         WHERE property_id = ? AND tenant_id = ? AND organization_id = ?
         LIMIT 1`,
      )
      .get(propertyId, property.tenant_id, property.organization_id) as FnrhSettingsRow | undefined;
    return toSettingsPrivate(row || null, property);
  };

  const insertLog = (
    property: PropertyRow,
    input: {
      reservationId?: string | null;
      guestId?: string | null;
      action: FnrhLogAction;
      status: FnrhLogStatus;
      environment: FnrhEnvironment;
      requestSummary?: Record<string, unknown>;
      responseSummary?: Record<string, unknown>;
      errorCode?: string | null;
      errorMessage?: string | null;
      createdByUserId?: string | null;
    },
  ) => {
    const id = crypto.randomUUID();
    db.prepare(
      `INSERT INTO fnrh_submission_logs (
        id, tenant_id, organization_id, property_id, reservation_id, guest_id, action,
        status, environment, request_summary_json, response_summary_json, error_code,
        error_message, created_by_user_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      property.tenant_id,
      property.organization_id,
      property.id,
      input.reservationId || null,
      input.guestId || null,
      input.action,
      input.status,
      input.environment,
      JSON.stringify(sanitizeSummary(input.requestSummary || {})),
      JSON.stringify(sanitizeSummary(input.responseSummary || {})),
      input.errorCode || null,
      input.errorMessage || null,
      input.createdByUserId || null,
    );
    return db
      .prepare(`SELECT * FROM fnrh_submission_logs WHERE id = ? LIMIT 1`)
      .get(id) as FnrhLogRow;
  };

  const getReservationGuestRow = (context: AuthContext, propertyId: string, reservationId: string) => {
    const property = getPropertyRow(context, propertyId);
    const row = db
      .prepare(
        `SELECT
          r.id AS reservation_id,
          r.tenant_id,
          r.organization_id,
          r.property_id,
          r.guest_id,
          r.reservation_code,
          r.check_in_date,
          r.check_out_date,
          r.status,
          r.source,
          r.adults,
          r.children,
          r.total_amount,
          r.paid_amount,
          g.full_name AS guest_full_name,
          g.email AS guest_email,
          g.phone AS guest_phone,
          g.document_type,
          g.document_number,
          g.country
        FROM reservations r
        JOIN guests g
          ON g.id = r.guest_id
         AND g.property_id = r.property_id
         AND g.tenant_id = r.tenant_id
         AND g.deleted_at IS NULL
        WHERE r.id = ?
          AND r.property_id = ?
          AND r.tenant_id = ?
          AND r.organization_id = ?
          AND r.deleted_at IS NULL
        LIMIT 1`,
      )
      .get(reservationId, property.id, property.tenant_id, property.organization_id) as ReservationGuestRow | undefined;
    if (!row) throw new SecurityError(404, "RESERVATION_NOT_FOUND");
    return { property, reservation: row };
  };

  const upsertReservationStatus = (
    property: PropertyRow,
    reservation: ReservationGuestRow,
    input: {
      status: FnrhReservationStatusValue;
      payloadHash: string | null;
      missingFields: string[];
      errorCode?: string | null;
      errorMessage?: string | null;
      lastAttemptAt?: string | null;
    },
  ) => {
    const existing = db
      .prepare(
        `SELECT id FROM fnrh_reservation_status
         WHERE property_id = ? AND reservation_id = ? AND guest_id = ?
         LIMIT 1`,
      )
      .get(property.id, reservation.reservation_id, reservation.guest_id) as { id: string } | undefined;
    const id = existing?.id || crypto.randomUUID();
    const timestamp = nowIso();
    if (existing) {
      db.prepare(
        `UPDATE fnrh_reservation_status
         SET status = ?, last_payload_hash = ?, last_error_code = ?, last_error_message = ?,
             last_attempt_at = COALESCE(?, last_attempt_at), missing_fields_json = ?, updated_at = ?
         WHERE id = ? AND property_id = ?`,
      ).run(
        input.status,
        input.payloadHash,
        input.errorCode || null,
        input.errorMessage || null,
        input.lastAttemptAt || null,
        JSON.stringify(input.missingFields),
        timestamp,
        id,
        property.id,
      );
    } else {
      db.prepare(
        `INSERT INTO fnrh_reservation_status (
          id, tenant_id, organization_id, property_id, reservation_id, guest_id, status,
          last_payload_hash, last_error_code, last_error_message, last_attempt_at, missing_fields_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        property.tenant_id,
        property.organization_id,
        property.id,
        reservation.reservation_id,
        reservation.guest_id,
        input.status,
        input.payloadHash,
        input.errorCode || null,
        input.errorMessage || null,
        input.lastAttemptAt || null,
        JSON.stringify(input.missingFields),
      );
    }
    return toStatusRecord(
      db.prepare(`SELECT * FROM fnrh_reservation_status WHERE id = ? LIMIT 1`).get(id) as FnrhStatusRow,
    );
  };

  const evaluate = (context: AuthContext, propertyId: string, reservationId: string, createdByUserId?: string) => {
    const { property, reservation } = getReservationGuestRow(context, propertyId, reservationId);
    const settings = getSettingsPrivate(context, propertyId);
    const payload = buildPayloadSummary(reservation, settings);
    const missing = missingReservationFields(reservation, settings);
    const status: FnrhReservationStatusValue =
      missing.guestMissing.length > 0 ? "pending_guest_data" : missing.settingsMissing.length > 0 ? "not_ready" : "ready";
    const statusRecord = upsertReservationStatus(property, reservation, {
      status,
      payloadHash: hashPayload(payload),
      missingFields: missing.all,
      errorCode: status === "ready" ? null : "FNRH_NOT_READY",
      errorMessage: status === "ready" ? null : "FNRH data is incomplete for dry-run queue.",
    });
    insertLog(property, {
      reservationId: reservation.reservation_id,
      guestId: reservation.guest_id,
      action: "validate",
      status: status === "ready" ? "success" : "failed",
      environment: settings.public.environment,
      requestSummary: payload,
      responseSummary: { dryRun: true, readiness: status, missingFields: missing.all },
      errorCode: status === "ready" ? null : "FNRH_NOT_READY",
      errorMessage: status === "ready" ? null : "FNRH data is incomplete for dry-run queue.",
      createdByUserId,
    });
    return { property, reservation, settings, statusRecord, missingFields: missing.all, payload };
  };

  const queueOrRetry = (
    context: AuthContext,
    propertyId: string,
    reservationId: string,
    action: "queue" | "retry",
    createdByUserId?: string,
  ): FnrhQueueResult => {
    const result = evaluate(context, propertyId, reservationId, createdByUserId);
    if (result.statusRecord.status !== "ready" && result.statusRecord.status !== "queued") {
      const log = toLogRecord(
        insertLog(result.property, {
          reservationId: result.reservation.reservation_id,
          guestId: result.reservation.guest_id,
          action,
          status: "skipped",
          environment: result.settings.public.environment,
          requestSummary: result.payload,
          responseSummary: { dryRun: true, queued: false, missingFields: result.missingFields },
          errorCode: "FNRH_NOT_READY",
          errorMessage: "FNRH submission remains in dry-run and was not queued because data is incomplete.",
          createdByUserId,
        }),
      );
      return { statusRecord: result.statusRecord, missingFields: result.missingFields, dryRun: true, queued: false, log };
    }

    const queuedStatus = upsertReservationStatus(result.property, result.reservation, {
      status: "queued",
      payloadHash: hashPayload(result.payload),
      missingFields: [],
      errorCode: null,
      errorMessage: null,
      lastAttemptAt: nowIso(),
    });
    const log = toLogRecord(
      insertLog(result.property, {
        reservationId: result.reservation.reservation_id,
        guestId: result.reservation.guest_id,
        action,
        status: "success",
        environment: result.settings.public.environment,
        requestSummary: result.payload,
        responseSummary: { dryRun: true, queued: true, realSubmission: false },
        createdByUserId,
      }),
    );
    return { statusRecord: queuedStatus, missingFields: [], dryRun: true, queued: true, log };
  };

  return {
    provider: "sqlite",
    async close() {
      db.close();
    },
    async getFNRHSettings(context, propertyId) {
      return getSettingsPrivate(context, propertyId).public;
    },
    async updateFNRHSettings(context, propertyId, input) {
      const property = getPropertyRow(context, propertyId);
      const existing = getSettingsPrivate(context, propertyId);
      const data = normalizeSettingsInput(input, existing);
      const responsibleCpfEncrypted =
        data.clearResponsibleCpf
          ? null
          : data.responsibleCpf
            ? encryptField(data.responsibleCpf)
            : existing.responsibleCpfEncrypted;
      const apiKeyEncrypted =
        data.clearApiKey
          ? null
          : data.apiKey
            ? encryptField(data.apiKey)
            : existing.apiKeyEncrypted;
      const id = existing.public.id || crypto.randomUUID();
      const timestamp = nowIso();
      db.prepare(
        `INSERT INTO fnrh_property_settings (
          id, tenant_id, organization_id, property_id, enabled, environment,
          cadastur_status, cadastur_number, fnrh_responsible_name,
          fnrh_responsible_cpf_encrypted, api_key_encrypted, api_version, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(property_id) DO UPDATE SET
          enabled = excluded.enabled,
          environment = excluded.environment,
          cadastur_status = excluded.cadastur_status,
          cadastur_number = excluded.cadastur_number,
          fnrh_responsible_name = excluded.fnrh_responsible_name,
          fnrh_responsible_cpf_encrypted = excluded.fnrh_responsible_cpf_encrypted,
          api_key_encrypted = excluded.api_key_encrypted,
          api_version = excluded.api_version,
          updated_at = excluded.updated_at`,
      ).run(
        id,
        property.tenant_id,
        property.organization_id,
        property.id,
        data.enabled ? 1 : 0,
        data.environment,
        data.cadasturStatus,
        data.cadasturNumber,
        data.fnrhResponsibleName,
        responsibleCpfEncrypted,
        apiKeyEncrypted,
        data.apiVersion,
        timestamp,
        timestamp,
      );
      return getSettingsPrivate(context, propertyId).public;
    },
    async testFNRHConnection(context, propertyId, createdByUserId) {
      const property = getPropertyRow(context, propertyId);
      const settings = getSettingsPrivate(context, propertyId);
      if (settings.public.environment === "production") {
        throw new SecurityError(403, "FNRH_PRODUCTION_BLOCKED");
      }
      const missing = [
        !settings.public.enabled || settings.public.environment === "disabled" ? "settings.enabled" : null,
        settings.public.cadasturStatus !== "regular" ? "settings.cadastur_regular" : null,
        !settings.public.cadasturNumber ? "settings.cadastur_number" : null,
        !settings.public.fnrhResponsibleName ? "settings.responsible_name" : null,
        !settings.responsibleCpfEncrypted ? "settings.responsible_cpf" : null,
        !settings.apiKeyEncrypted ? "settings.api_key" : null,
      ].filter(Boolean) as string[];
      const status: FnrhLogStatus = settings.public.environment === "disabled" ? "skipped" : missing.length > 0 ? "failed" : "success";
      const errorCode = status === "success" ? null : status === "skipped" ? "FNRH_DISABLED" : "FNRH_CONFIGURATION_INCOMPLETE";
      const message =
        status === "success"
          ? "Sandbox dry-run configuration accepted. No external FNRH API call was made."
          : status === "skipped"
            ? "FNRH is disabled for this property."
            : "FNRH configuration is incomplete for sandbox dry-run.";
      db.prepare(
        `UPDATE fnrh_property_settings
         SET last_connection_test_at = ?, last_connection_status = ?, last_connection_error = ?, updated_at = ?
         WHERE property_id = ? AND tenant_id = ?`,
      ).run(nowIso(), status, errorCode, nowIso(), property.id, property.tenant_id);
      const log = toLogRecord(
        insertLog(property, {
          action: "connection_test",
          status,
          environment: settings.public.environment,
          requestSummary: {
            dryRun: true,
            environment: settings.public.environment,
            hasApiKey: Boolean(settings.apiKeyEncrypted),
            hasResponsibleCpf: Boolean(settings.responsibleCpfEncrypted),
          },
          responseSummary: { dryRun: true, externalCall: false, missingFields: missing },
          errorCode,
          errorMessage: status === "success" ? null : message,
          createdByUserId,
        }),
      );
      return {
        status,
        message,
        environment: settings.public.environment,
        dryRun: true,
        settings: getSettingsPrivate(context, propertyId).public,
        log,
      };
    },
    async evaluateReservationFNRHReadiness(context, propertyId, reservationId, createdByUserId) {
      const result = evaluate(context, propertyId, reservationId, createdByUserId);
      return { statusRecord: result.statusRecord, missingFields: result.missingFields, dryRun: true };
    },
    async listFNRHReservationStatuses(context, propertyId, limit = 100) {
      const property = getPropertyRow(context, propertyId);
      const rows = db
        .prepare(
          `SELECT * FROM fnrh_reservation_status
           WHERE property_id = ? AND tenant_id = ? AND organization_id = ?
           ORDER BY updated_at DESC
           LIMIT ?`,
        )
        .all(property.id, property.tenant_id, property.organization_id, Math.min(Math.max(Number(limit) || 100, 1), 500)) as FnrhStatusRow[];
      return rows.map(toStatusRecord);
    },
    async listFNRHLogs(context, propertyId, limit = 100) {
      const property = getPropertyRow(context, propertyId);
      const rows = db
        .prepare(
          `SELECT * FROM fnrh_submission_logs
           WHERE property_id = ? AND tenant_id = ? AND organization_id = ?
           ORDER BY created_at DESC
           LIMIT ?`,
        )
        .all(property.id, property.tenant_id, property.organization_id, Math.min(Math.max(Number(limit) || 100, 1), 500)) as FnrhLogRow[];
      return rows.map(toLogRecord);
    },
    async queueFNRHSubmission(context, propertyId, reservationId, createdByUserId) {
      return queueOrRetry(context, propertyId, reservationId, "queue", createdByUserId);
    },
    async retryFNRHSubmission(context, propertyId, reservationId, createdByUserId) {
      return queueOrRetry(context, propertyId, reservationId, "retry", createdByUserId);
    },
  };
};

export const createPostgresFnrhStore = (pool = openPostgresPool()): FnrhStore => {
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

  const getSettingsPrivate = async (context: AuthContext, propertyId: string) => {
    const property = await getPropertyRow(context, propertyId);
    const result = await pool.query<FnrhSettingsRow>(
      `SELECT * FROM fnrh_property_settings
       WHERE property_id = $1 AND tenant_id = $2 AND organization_id = $3
       LIMIT 1`,
      [propertyId, property.tenant_id, property.organization_id],
    );
    return toSettingsPrivate(result.rows[0] || null, property);
  };

  const insertLog = async (
    property: PropertyRow,
    input: {
      reservationId?: string | null;
      guestId?: string | null;
      action: FnrhLogAction;
      status: FnrhLogStatus;
      environment: FnrhEnvironment;
      requestSummary?: Record<string, unknown>;
      responseSummary?: Record<string, unknown>;
      errorCode?: string | null;
      errorMessage?: string | null;
      createdByUserId?: string | null;
    },
  ) => {
    const id = crypto.randomUUID();
    const result = await pool.query<FnrhLogRow>(
      `INSERT INTO fnrh_submission_logs (
        id, tenant_id, organization_id, property_id, reservation_id, guest_id, action,
        status, environment, request_summary_json, response_summary_json, error_code,
        error_message, created_by_user_id
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::jsonb, $12, $13, $14)
      RETURNING *`,
      [
        id,
        property.tenant_id,
        property.organization_id,
        property.id,
        input.reservationId || null,
        input.guestId || null,
        input.action,
        input.status,
        input.environment,
        JSON.stringify(sanitizeSummary(input.requestSummary || {})),
        JSON.stringify(sanitizeSummary(input.responseSummary || {})),
        input.errorCode || null,
        input.errorMessage || null,
        input.createdByUserId || null,
      ],
    );
    return result.rows[0];
  };

  const getReservationGuestRow = async (context: AuthContext, propertyId: string, reservationId: string) => {
    const property = await getPropertyRow(context, propertyId);
    const result = await pool.query<ReservationGuestRow>(
      `SELECT
        r.id AS reservation_id,
        r.tenant_id,
        r.organization_id,
        r.property_id,
        r.guest_id,
        r.reservation_code,
        r.check_in_date,
        r.check_out_date,
        r.status,
        r.source,
        r.adults,
        r.children,
        r.total_amount,
        r.paid_amount,
        g.full_name AS guest_full_name,
        g.email AS guest_email,
        g.phone AS guest_phone,
        g.document_type,
        g.document_number,
        g.country
      FROM reservations r
      JOIN guests g
        ON g.id = r.guest_id
       AND g.property_id = r.property_id
       AND g.tenant_id = r.tenant_id
       AND g.deleted_at IS NULL
      WHERE r.id = $1
        AND r.property_id = $2
        AND r.tenant_id = $3
        AND r.organization_id = $4
        AND r.deleted_at IS NULL
      LIMIT 1`,
      [reservationId, property.id, property.tenant_id, property.organization_id],
    );
    const reservation = result.rows[0];
    if (!reservation) throw new SecurityError(404, "RESERVATION_NOT_FOUND");
    return { property, reservation };
  };

  const upsertReservationStatus = async (
    property: PropertyRow,
    reservation: ReservationGuestRow,
    input: {
      status: FnrhReservationStatusValue;
      payloadHash: string | null;
      missingFields: string[];
      errorCode?: string | null;
      errorMessage?: string | null;
      lastAttemptAt?: string | null;
    },
  ) => {
    const id = crypto.randomUUID();
    const result = await pool.query<FnrhStatusRow>(
      `INSERT INTO fnrh_reservation_status (
        id, tenant_id, organization_id, property_id, reservation_id, guest_id, status,
        last_payload_hash, last_error_code, last_error_message, last_attempt_at, missing_fields_json
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::timestamptz, $12::jsonb)
      ON CONFLICT(property_id, reservation_id, guest_id) DO UPDATE SET
        status = excluded.status,
        last_payload_hash = excluded.last_payload_hash,
        last_error_code = excluded.last_error_code,
        last_error_message = excluded.last_error_message,
        last_attempt_at = COALESCE(excluded.last_attempt_at, fnrh_reservation_status.last_attempt_at),
        missing_fields_json = excluded.missing_fields_json,
        updated_at = now()
      RETURNING *`,
      [
        id,
        property.tenant_id,
        property.organization_id,
        property.id,
        reservation.reservation_id,
        reservation.guest_id,
        input.status,
        input.payloadHash,
        input.errorCode || null,
        input.errorMessage || null,
        input.lastAttemptAt || null,
        JSON.stringify(input.missingFields),
      ],
    );
    return toStatusRecord(result.rows[0]);
  };

  const evaluate = async (context: AuthContext, propertyId: string, reservationId: string, createdByUserId?: string) => {
    const { property, reservation } = await getReservationGuestRow(context, propertyId, reservationId);
    const settings = await getSettingsPrivate(context, propertyId);
    const payload = buildPayloadSummary(reservation, settings);
    const missing = missingReservationFields(reservation, settings);
    const status: FnrhReservationStatusValue =
      missing.guestMissing.length > 0 ? "pending_guest_data" : missing.settingsMissing.length > 0 ? "not_ready" : "ready";
    const statusRecord = await upsertReservationStatus(property, reservation, {
      status,
      payloadHash: hashPayload(payload),
      missingFields: missing.all,
      errorCode: status === "ready" ? null : "FNRH_NOT_READY",
      errorMessage: status === "ready" ? null : "FNRH data is incomplete for dry-run queue.",
    });
    await insertLog(property, {
      reservationId: reservation.reservation_id,
      guestId: reservation.guest_id,
      action: "validate",
      status: status === "ready" ? "success" : "failed",
      environment: settings.public.environment,
      requestSummary: payload,
      responseSummary: { dryRun: true, readiness: status, missingFields: missing.all },
      errorCode: status === "ready" ? null : "FNRH_NOT_READY",
      errorMessage: status === "ready" ? null : "FNRH data is incomplete for dry-run queue.",
      createdByUserId,
    });
    return { property, reservation, settings, statusRecord, missingFields: missing.all, payload };
  };

  const queueOrRetry = async (
    context: AuthContext,
    propertyId: string,
    reservationId: string,
    action: "queue" | "retry",
    createdByUserId?: string,
  ): Promise<FnrhQueueResult> => {
    const result = await evaluate(context, propertyId, reservationId, createdByUserId);
    if (result.statusRecord.status !== "ready" && result.statusRecord.status !== "queued") {
      const log = toLogRecord(
        await insertLog(result.property, {
          reservationId: result.reservation.reservation_id,
          guestId: result.reservation.guest_id,
          action,
          status: "skipped",
          environment: result.settings.public.environment,
          requestSummary: result.payload,
          responseSummary: { dryRun: true, queued: false, missingFields: result.missingFields },
          errorCode: "FNRH_NOT_READY",
          errorMessage: "FNRH submission remains in dry-run and was not queued because data is incomplete.",
          createdByUserId,
        }),
      );
      return { statusRecord: result.statusRecord, missingFields: result.missingFields, dryRun: true, queued: false, log };
    }

    const queuedStatus = await upsertReservationStatus(result.property, result.reservation, {
      status: "queued",
      payloadHash: hashPayload(result.payload),
      missingFields: [],
      errorCode: null,
      errorMessage: null,
      lastAttemptAt: nowIso(),
    });
    const log = toLogRecord(
      await insertLog(result.property, {
        reservationId: result.reservation.reservation_id,
        guestId: result.reservation.guest_id,
        action,
        status: "success",
        environment: result.settings.public.environment,
        requestSummary: result.payload,
        responseSummary: { dryRun: true, queued: true, realSubmission: false },
        createdByUserId,
      }),
    );
    return { statusRecord: queuedStatus, missingFields: [], dryRun: true, queued: true, log };
  };

  return {
    provider: "postgres",
    async close() {
      await closePostgresPool(pool);
    },
    async getFNRHSettings(context, propertyId) {
      return (await getSettingsPrivate(context, propertyId)).public;
    },
    async updateFNRHSettings(context, propertyId, input) {
      const property = await getPropertyRow(context, propertyId);
      const existing = await getSettingsPrivate(context, propertyId);
      const data = normalizeSettingsInput(input, existing);
      const responsibleCpfEncrypted =
        data.clearResponsibleCpf
          ? null
          : data.responsibleCpf
            ? encryptField(data.responsibleCpf)
            : existing.responsibleCpfEncrypted;
      const apiKeyEncrypted =
        data.clearApiKey
          ? null
          : data.apiKey
            ? encryptField(data.apiKey)
            : existing.apiKeyEncrypted;
      const id = existing.public.id || crypto.randomUUID();
      await pool.query(
        `INSERT INTO fnrh_property_settings (
          id, tenant_id, organization_id, property_id, enabled, environment,
          cadastur_status, cadastur_number, fnrh_responsible_name,
          fnrh_responsible_cpf_encrypted, api_key_encrypted, api_version
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
        ON CONFLICT(property_id) DO UPDATE SET
          enabled = excluded.enabled,
          environment = excluded.environment,
          cadastur_status = excluded.cadastur_status,
          cadastur_number = excluded.cadastur_number,
          fnrh_responsible_name = excluded.fnrh_responsible_name,
          fnrh_responsible_cpf_encrypted = excluded.fnrh_responsible_cpf_encrypted,
          api_key_encrypted = excluded.api_key_encrypted,
          api_version = excluded.api_version,
          updated_at = now()`,
        [
          id,
          property.tenant_id,
          property.organization_id,
          property.id,
          data.enabled,
          data.environment,
          data.cadasturStatus,
          data.cadasturNumber,
          data.fnrhResponsibleName,
          responsibleCpfEncrypted,
          apiKeyEncrypted,
          data.apiVersion,
        ],
      );
      return (await getSettingsPrivate(context, propertyId)).public;
    },
    async testFNRHConnection(context, propertyId, createdByUserId) {
      const property = await getPropertyRow(context, propertyId);
      const settings = await getSettingsPrivate(context, propertyId);
      if (settings.public.environment === "production") {
        throw new SecurityError(403, "FNRH_PRODUCTION_BLOCKED");
      }
      const missing = [
        !settings.public.enabled || settings.public.environment === "disabled" ? "settings.enabled" : null,
        settings.public.cadasturStatus !== "regular" ? "settings.cadastur_regular" : null,
        !settings.public.cadasturNumber ? "settings.cadastur_number" : null,
        !settings.public.fnrhResponsibleName ? "settings.responsible_name" : null,
        !settings.responsibleCpfEncrypted ? "settings.responsible_cpf" : null,
        !settings.apiKeyEncrypted ? "settings.api_key" : null,
      ].filter(Boolean) as string[];
      const status: FnrhLogStatus = settings.public.environment === "disabled" ? "skipped" : missing.length > 0 ? "failed" : "success";
      const errorCode = status === "success" ? null : status === "skipped" ? "FNRH_DISABLED" : "FNRH_CONFIGURATION_INCOMPLETE";
      const message =
        status === "success"
          ? "Sandbox dry-run configuration accepted. No external FNRH API call was made."
          : status === "skipped"
            ? "FNRH is disabled for this property."
            : "FNRH configuration is incomplete for sandbox dry-run.";
      await pool.query(
        `UPDATE fnrh_property_settings
         SET last_connection_test_at = now(), last_connection_status = $1, last_connection_error = $2, updated_at = now()
         WHERE property_id = $3 AND tenant_id = $4`,
        [status, errorCode, property.id, property.tenant_id],
      );
      const log = toLogRecord(
        await insertLog(property, {
          action: "connection_test",
          status,
          environment: settings.public.environment,
          requestSummary: {
            dryRun: true,
            environment: settings.public.environment,
            hasApiKey: Boolean(settings.apiKeyEncrypted),
            hasResponsibleCpf: Boolean(settings.responsibleCpfEncrypted),
          },
          responseSummary: { dryRun: true, externalCall: false, missingFields: missing },
          errorCode,
          errorMessage: status === "success" ? null : message,
          createdByUserId,
        }),
      );
      return {
        status,
        message,
        environment: settings.public.environment,
        dryRun: true,
        settings: (await getSettingsPrivate(context, propertyId)).public,
        log,
      };
    },
    async evaluateReservationFNRHReadiness(context, propertyId, reservationId, createdByUserId) {
      const result = await evaluate(context, propertyId, reservationId, createdByUserId);
      return { statusRecord: result.statusRecord, missingFields: result.missingFields, dryRun: true };
    },
    async listFNRHReservationStatuses(context, propertyId, limit = 100) {
      const property = await getPropertyRow(context, propertyId);
      const result = await pool.query<FnrhStatusRow>(
        `SELECT * FROM fnrh_reservation_status
         WHERE property_id = $1 AND tenant_id = $2 AND organization_id = $3
         ORDER BY updated_at DESC
         LIMIT $4`,
        [property.id, property.tenant_id, property.organization_id, Math.min(Math.max(Number(limit) || 100, 1), 500)],
      );
      return result.rows.map(toStatusRecord);
    },
    async listFNRHLogs(context, propertyId, limit = 100) {
      const property = await getPropertyRow(context, propertyId);
      const result = await pool.query<FnrhLogRow>(
        `SELECT * FROM fnrh_submission_logs
         WHERE property_id = $1 AND tenant_id = $2 AND organization_id = $3
         ORDER BY created_at DESC
         LIMIT $4`,
        [property.id, property.tenant_id, property.organization_id, Math.min(Math.max(Number(limit) || 100, 1), 500)],
      );
      return result.rows.map(toLogRecord);
    },
    async queueFNRHSubmission(context, propertyId, reservationId, createdByUserId) {
      return queueOrRetry(context, propertyId, reservationId, "queue", createdByUserId);
    },
    async retryFNRHSubmission(context, propertyId, reservationId, createdByUserId) {
      return queueOrRetry(context, propertyId, reservationId, "retry", createdByUserId);
    },
  };
};

export const createConfiguredFnrhStore = () =>
  getDatabaseProvider() === "postgres" ? createPostgresFnrhStore() : createSqliteFnrhStore();
