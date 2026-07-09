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

export type FnrhEnvironment = "disabled" | "manual_assisted" | "homologation" | "production";
export type FnrhCadasturStatus = "unknown" | "pending" | "regular" | "irregular" | "expired";
export type FnrhOperationMode = "checklist_only" | "precheckin_roomix" | "automatic_integration" | "manual_fallback";
export type FnrhGovResponsibleLinkStatus = "unknown" | "linked" | "not_linked";
export type FnrhCredentialStatus = "unknown" | "missing" | "saved" | "invalid" | "valid";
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
export type FnrhMonitorStatusFilter =
  | "all"
  | "to_send"
  | "queued"
  | "sent"
  | "accepted"
  | "failed"
  | "rejected"
  | "pending_guest_data"
  | "rescheduled"
  | "skipped"
  | "not_ready";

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
  apiDocVersion?: unknown;
  api_doc_version?: unknown;
  operationMode?: unknown;
  operation_mode?: unknown;
  cadasturExpiresAt?: unknown;
  cadastur_expires_at?: unknown;
  fnrhResponsibleEmail?: unknown;
  fnrh_responsible_email?: unknown;
  responsibleEmail?: unknown;
  fnrhResponsiblePhone?: unknown;
  fnrh_responsible_phone?: unknown;
  responsiblePhone?: unknown;
  govResponsibleLinkStatus?: unknown;
  gov_responsible_link_status?: unknown;
  apiUserIdentifier?: unknown;
  api_user_identifier?: unknown;
  automaticSubmissionEnabled?: unknown;
  automatic_submission_enabled?: unknown;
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
  cadasturExpiresAt: string | null;
  fnrhResponsibleName: string | null;
  fnrhResponsibleEmail: string | null;
  fnrhResponsiblePhone: string | null;
  fnrhResponsibleCpfMasked: string | null;
  govResponsibleLinkStatus: FnrhGovResponsibleLinkStatus;
  hasApiKey: boolean;
  apiUserIdentifier: string | null;
  apiVersion: string;
  apiDocVersion: string;
  operationMode: FnrhOperationMode;
  credentialStatus: FnrhCredentialStatus;
  automaticSubmissionEnabled: boolean;
  lastConnectionTestAt: string | null;
  lastConnectionStatus: string | null;
  lastConnectionError: string | null;
  lastAcceptedSubmissionAt: string | null;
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

export type FnrhMonitorFilters = {
  dateFrom?: unknown;
  dateTo?: unknown;
  status?: unknown;
  reservationId?: unknown;
  page?: unknown;
  pageSize?: unknown;
};

export type FnrhMonitorRow = {
  id: string;
  reservationId: string;
  reservationNumber: string | null;
  guestName: string | null;
  status: FnrhReservationStatusValue;
  sentAt: string | null;
  lastAttemptAt: string | null;
  fnrhExternalId: string | null;
  protocolNumber: string | null;
  message: string | null;
  canRetry: boolean;
  retryScheduled: boolean;
  hasRequestResponse: boolean;
  latestLogId: string | null;
  environment: FnrhEnvironment;
  createdAt: string;
  updatedAt: string;
};

export type FnrhMonitorResult = {
  rows: FnrhMonitorRow[];
  page: number;
  pageSize: number;
  total: number;
  environment: FnrhEnvironment;
  applicable: boolean;
};

export type FnrhLogDetailRecord = FnrhSubmissionLogRecord & {
  reservationNumber: string | null;
  guestName: string | null;
  request: Record<string, unknown>;
  response: Record<string, unknown>;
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
  cadastur_expires_at: string | Date | null;
  fnrh_responsible_name: string | null;
  fnrh_responsible_email: string | null;
  fnrh_responsible_phone: string | null;
  fnrh_responsible_cpf_encrypted: string | null;
  gov_responsible_link_status: FnrhGovResponsibleLinkStatus;
  api_key_encrypted: string | null;
  api_user_identifier: string | null;
  api_version: string;
  api_doc_version: string;
  operation_mode: FnrhOperationMode;
  credential_status: FnrhCredentialStatus;
  automatic_submission_enabled: boolean | number;
  last_connection_test_at: string | Date | null;
  last_connection_status: string | null;
  last_connection_error: string | null;
  last_accepted_submission_at: string | Date | null;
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

type FnrhMonitorDbRow = FnrhStatusRow & {
  reservation_code: string | null;
  guest_full_name: string | null;
  latest_log_id: string | null;
  latest_log_action: FnrhLogAction | null;
  latest_log_status: FnrhLogStatus | null;
  latest_log_environment: FnrhEnvironment | null;
};

type FnrhLogDetailDbRow = FnrhLogRow & {
  reservation_code: string | null;
  guest_full_name: string | null;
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
  listFNRHMonitor(context: AuthContext, propertyId: string, filters?: FnrhMonitorFilters): Promise<FnrhMonitorResult>;
  getFNRHLogDetail(context: AuthContext, propertyId: string, logId: string): Promise<FnrhLogDetailRecord>;
  queueFNRHSubmission(context: AuthContext, propertyId: string, reservationId: string, createdByUserId?: string): Promise<FnrhQueueResult>;
  retryFNRHSubmission(context: AuthContext, propertyId: string, reservationId: string, createdByUserId?: string): Promise<FnrhQueueResult>;
};

const FNRH_DEFAULT_API_VERSION = "v2";
const FNRH_DEFAULT_API_DOC_VERSION = "2.3";

const allowedEnvironments: readonly FnrhEnvironment[] = ["disabled", "manual_assisted", "homologation", "production"];
const allowedCadasturStatuses: readonly FnrhCadasturStatus[] = ["unknown", "pending", "regular", "irregular", "expired"];
const allowedOperationModes: readonly FnrhOperationMode[] = [
  "checklist_only",
  "precheckin_roomix",
  "automatic_integration",
  "manual_fallback",
];
const allowedGovResponsibleLinkStatuses: readonly FnrhGovResponsibleLinkStatus[] = ["unknown", "linked", "not_linked"];
const allowedMonitorStatusFilters: readonly FnrhMonitorStatusFilter[] = [
  "all",
  "to_send",
  "queued",
  "sent",
  "accepted",
  "failed",
  "rejected",
  "pending_guest_data",
  "rescheduled",
  "skipped",
  "not_ready",
];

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

const cleanOptionalDateOnly = (value: unknown, fallback: string | null, code: string) => {
  if (value === undefined) return fallback;
  if (value === null || value === "") return null;
  const text = String(value).trim();
  if (!text) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new SecurityError(400, code);
  return text;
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

const normalizeEnvironmentValue = (value: unknown, fallback: FnrhEnvironment = "disabled"): FnrhEnvironment => {
  if (value === undefined || value === null || value === "") return fallback;
  const text = String(value).trim();
  const normalized = text === "sandbox" ? "homologation" : text;
  if (allowedEnvironments.includes(normalized as FnrhEnvironment)) return normalized as FnrhEnvironment;
  throw new SecurityError(400, "FNRH_ENVIRONMENT_INVALID");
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
  environment: normalizeEnvironmentValue(row?.environment, "disabled"),
  cadasturStatus: row?.cadastur_status || "unknown",
  cadasturNumber: row?.cadastur_number || null,
  cadasturExpiresAt: dateOnly(row?.cadastur_expires_at || null),
  fnrhResponsibleName: row?.fnrh_responsible_name || null,
  fnrhResponsibleEmail: row?.fnrh_responsible_email || null,
  fnrhResponsiblePhone: row?.fnrh_responsible_phone || null,
  fnrhResponsibleCpfMasked: maskEncryptedCpf(row?.fnrh_responsible_cpf_encrypted || null),
  govResponsibleLinkStatus: row?.gov_responsible_link_status || "unknown",
  hasApiKey: Boolean(row?.api_key_encrypted),
  apiUserIdentifier: row?.api_user_identifier || null,
  apiVersion: row?.api_version || FNRH_DEFAULT_API_VERSION,
  apiDocVersion: row?.api_doc_version || FNRH_DEFAULT_API_DOC_VERSION,
  operationMode: row?.operation_mode || "checklist_only",
  credentialStatus: row?.credential_status || (row?.api_key_encrypted ? "saved" : "missing"),
  automaticSubmissionEnabled: Boolean(row?.automatic_submission_enabled),
  lastConnectionTestAt: toIso(row?.last_connection_test_at || null),
  lastConnectionStatus: row?.last_connection_status || null,
  lastConnectionError: row?.last_connection_error || null,
  lastAcceptedSubmissionAt: toIso(row?.last_accepted_submission_at || null),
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
  environment: normalizeEnvironmentValue(row.environment, "disabled"),
  requestSummary: sanitizeSummary(parseJsonRecord(row.request_summary_json)),
  responseSummary: sanitizeSummary(parseJsonRecord(row.response_summary_json)),
  errorCode: row.error_code || null,
  errorMessage: row.error_message || null,
  createdByUserId: row.created_by_user_id || null,
  createdAt: toIso(row.created_at) || nowIso(),
});

const cleanMonitorDate = (value: unknown, code: string) => {
  if (value === undefined || value === null || value === "") return undefined;
  const text = String(value).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new SecurityError(400, code);
  return text;
};

const readPositiveInteger = (value: unknown, fallback: number, min: number, max: number) => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(Math.floor(parsed), min), max);
};

const normalizeMonitorFilters = (filters: FnrhMonitorFilters = {}) => {
  const dateFrom = cleanMonitorDate(filters.dateFrom, "FNRH_MONITOR_DATE_FROM_INVALID");
  const dateTo = cleanMonitorDate(filters.dateTo, "FNRH_MONITOR_DATE_TO_INVALID");
  if (dateFrom && dateTo && dateFrom > dateTo) throw new SecurityError(400, "FNRH_MONITOR_DATE_RANGE_INVALID");

  const status = readAllowed(
    filters.status,
    allowedMonitorStatusFilters,
    "all",
    "FNRH_MONITOR_STATUS_INVALID",
  );
  const reservationId =
    filters.reservationId === undefined || filters.reservationId === null || filters.reservationId === ""
      ? undefined
      : String(filters.reservationId).trim();
  if (reservationId && reservationId.length > 120) throw new SecurityError(400, "FNRH_MONITOR_RESERVATION_INVALID");

  return {
    dateFrom,
    dateTo,
    status,
    reservationId,
    page: readPositiveInteger(filters.page, 1, 1, 500),
    pageSize: readPositiveInteger(filters.pageSize, 25, 1, 100),
  };
};

const statusValuesForMonitorFilter = (status: FnrhMonitorStatusFilter): FnrhReservationStatusValue[] | null => {
  switch (status) {
    case "to_send":
      return ["ready"];
    case "rescheduled":
      return null;
    case "all":
      return null;
    case "skipped":
      return ["skipped"];
    default:
      return [status as FnrhReservationStatusValue];
  }
};

const formatMissingField = (field: string) => {
  const map: Record<string, string> = {
    "guest.full_name": "nome do hospede",
    "guest.document_type": "tipo de documento",
    "guest.document_number": "numero do documento",
    "guest.country": "pais do hospede",
    "reservation.check_in_date": "data de entrada",
    "reservation.check_out_date": "data de saida",
    "settings.enabled": "FNRH habilitado",
    "settings.production_blocked": "producao FNRH bloqueada",
    "settings.homologation_environment": "ambiente de homologacao",
    "settings.operation_mode_automatic": "modo integracao automatica",
    "settings.cadastur_regular": "Cadastur regular",
    "settings.cadastur_number": "numero Cadastur",
    "settings.cadastur_validity": "validade do Cadastur",
    "settings.cadastur_validity_expired": "validade do Cadastur vencida",
    "settings.responsible_name": "responsavel FNRH",
    "settings.responsible_cpf": "CPF do responsavel",
    "settings.responsible_email": "e-mail do responsavel",
    "settings.gov_link": "responsavel vinculado no gov.br/Cadastur",
    "settings.api_key": "API key FNRH",
    "settings.automatic_submission_enabled": "envio automatico habilitado",
  };
  return map[field] || field;
};

const formatMissingAction = (field: string) => {
  const map: Record<string, string> = {
    "guest.full_name": "Recepcao/cliente deve completar o nome do hospede no cadastro da reserva.",
    "guest.document_type": "Recepcao/cliente deve informar o tipo de documento do hospede no check-in.",
    "guest.document_number": "Recepcao/cliente deve informar o numero do documento do hospede no check-in.",
    "guest.country": "Recepcao/cliente deve informar o pais do hospede no check-in.",
    "reservation.check_in_date": "Equipe da propriedade deve corrigir a data de entrada da reserva.",
    "reservation.check_out_date": "Equipe da propriedade deve corrigir a data de saida da reserva.",
    "settings.enabled": "Admin da propriedade deve habilitar FNRH nas configuracoes de compliance.",
    "settings.production_blocked": "Equipe Roomix deve concluir homologacao e liberar producao FNRH explicitamente.",
    "settings.homologation_environment": "Tecnico Roomix deve manter a propriedade em Homologacao para testes automaticos nesta fase, ou operar em Manual / Assistido.",
    "settings.operation_mode_automatic": "Admin da propriedade deve selecionar Integracao automatica apenas quando quiser validar fila/envio tecnico.",
    "settings.cadastur_regular": "Cliente deve confirmar Cadastur regular antes de enviar FNRH.",
    "settings.cadastur_number": "Cliente deve fornecer o numero Cadastur da propriedade.",
    "settings.cadastur_validity": "Cliente deve informar a validade do Cadastur para suporte verificar o bloqueio.",
    "settings.cadastur_validity_expired": "Cliente deve renovar ou atualizar o Cadastur antes da homologacao.",
    "settings.responsible_name": "Cliente deve informar o responsavel FNRH da propriedade.",
    "settings.responsible_cpf": "Cliente deve informar o CPF do responsavel FNRH nas configuracoes seguras.",
    "settings.responsible_email": "Cliente deve informar o e-mail operacional do responsavel FNRH.",
    "settings.gov_link": "Cliente deve vincular o responsavel no gov.br/Cadastur ou operar em Manual / Assistido ate regularizar.",
    "settings.api_key": "Equipe Roomix/cliente deve configurar a credencial FNRH no backend seguro.",
    "settings.automatic_submission_enabled": "Admin da propriedade deve habilitar envio automatico somente apos concluir os requisitos minimos.",
  };
  return map[field] || `Revisar campo obrigatorio: ${formatMissingField(field)}.`;
};

const buildFNRHActionableMessage = (missingFields: string[], context: "validate" | "queue" | "connection_test") => {
  if (missingFields.length === 0) return null;
  const missingList = missingFields.map(formatMissingField).join(", ");
  const actions = missingFields.map(formatMissingAction);
  const primaryAction = actions[0];
  const extraCount = Math.max(0, actions.length - 1);
  const actionSuffix = extraCount > 0 ? ` Outras acoes pendentes: ${actions.slice(1, 4).join(" | ")}${extraCount > 3 ? " | ..." : ""}` : "";
  const prefix =
    context === "connection_test"
      ? "Teste FNRH bloqueado"
      : context === "queue"
        ? "Envio FNRH nao enfileirado"
        : "FNRH ainda nao esta pronto";
  return `${prefix}: faltam ${missingList}. Proxima acao: ${primaryAction}${actionSuffix}`;
};

const toMonitorRow = (row: FnrhMonitorDbRow, environment: FnrhEnvironment): FnrhMonitorRow => {
  const missingFields = parseJsonArray(row.missing_fields_json);
  const retryScheduled = row.latest_log_action === "retry" && row.latest_log_status === "success";
  const sentAt = ["sent", "accepted"].includes(row.status) ? toIso(row.accepted_at || row.last_attempt_at) : null;
  const message =
    row.last_error_message ||
    (missingFields.length > 0 ? `Pendencias: ${missingFields.map(formatMissingField).join(", ")}` : null);
  return {
    id: row.id,
    reservationId: row.reservation_id,
    reservationNumber: row.reservation_code || null,
    guestName: row.guest_full_name || null,
    status: row.status,
    sentAt,
    lastAttemptAt: toIso(row.last_attempt_at),
    fnrhExternalId: row.fnrh_external_id || null,
    protocolNumber: row.protocol_number || null,
    message,
    canRetry: environment !== "production" && !["accepted", "sent", "skipped"].includes(row.status),
    retryScheduled,
    hasRequestResponse: Boolean(row.latest_log_id),
    latestLogId: row.latest_log_id || null,
    environment: row.latest_log_environment || environment,
    createdAt: toIso(row.created_at) || nowIso(),
    updatedAt: toIso(row.updated_at) || nowIso(),
  };
};

const toLogDetailRecord = (row: FnrhLogDetailDbRow): FnrhLogDetailRecord => {
  const base = toLogRecord(row);
  return {
    ...base,
    reservationNumber: row.reservation_code || null,
    guestName: row.guest_full_name || null,
    request: base.requestSummary,
    response: base.responseSummary,
  };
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

const normalizeSettingsInput = (input: FnrhSettingsInput, existing: FnrhSettingsPrivate) => {
  const source = input as Record<string, unknown>;
  const environment = normalizeEnvironmentValue(getInput(source, "environment"), existing.public.environment);
  if (environment === "production") {
    throw new SecurityError(403, "FNRH_PRODUCTION_BLOCKED");
  }

  const cadasturStatus = readAllowed(
    getInput(source, "cadasturStatus", "cadastur_status"),
    allowedCadasturStatuses,
    existing.public.cadasturStatus,
    "FNRH_CADASTUR_STATUS_INVALID",
  );
  const operationMode = readAllowed(
    getInput(source, "operationMode", "operation_mode"),
    allowedOperationModes,
    existing.public.operationMode,
    "FNRH_OPERATION_MODE_INVALID",
  );
  const govResponsibleLinkStatus = readAllowed(
    getInput(source, "govResponsibleLinkStatus", "gov_responsible_link_status"),
    allowedGovResponsibleLinkStatuses,
    existing.public.govResponsibleLinkStatus,
    "FNRH_GOV_RESPONSIBLE_LINK_STATUS_INVALID",
  );
  const enabled = environment === "disabled" ? false : readBoolean(getInput(source, "enabled"), existing.public.enabled);
  const clearApiKey = readBoolean(getInput(source, "clearApiKey", "clear_api_key"), false);
  const clearResponsibleCpf = readBoolean(getInput(source, "clearResponsibleCpf", "clear_responsible_cpf"), false);
  const cadasturNumber =
    getInput(source, "cadasturNumber", "cadastur_number") === undefined
      ? existing.public.cadasturNumber
      : cleanOptionalText(getInput(source, "cadasturNumber", "cadastur_number"));
  const cadasturExpiresAt = cleanOptionalDateOnly(
    getInput(source, "cadasturExpiresAt", "cadastur_expires_at"),
    existing.public.cadasturExpiresAt,
    "FNRH_CADASTUR_EXPIRES_AT_INVALID",
  );
  const fnrhResponsibleName =
    getInput(source, "fnrhResponsibleName", "fnrh_responsible_name") === undefined
      ? existing.public.fnrhResponsibleName
      : cleanOptionalText(getInput(source, "fnrhResponsibleName", "fnrh_responsible_name"));
  const fnrhResponsibleEmail =
    getInput(source, "fnrhResponsibleEmail", "fnrh_responsible_email", "responsibleEmail") === undefined
      ? existing.public.fnrhResponsibleEmail
      : cleanOptionalText(getInput(source, "fnrhResponsibleEmail", "fnrh_responsible_email", "responsibleEmail"));
  const fnrhResponsiblePhone =
    getInput(source, "fnrhResponsiblePhone", "fnrh_responsible_phone", "responsiblePhone") === undefined
      ? existing.public.fnrhResponsiblePhone
      : cleanOptionalText(getInput(source, "fnrhResponsiblePhone", "fnrh_responsible_phone", "responsiblePhone"));
  const apiUserIdentifier =
    getInput(source, "apiUserIdentifier", "api_user_identifier") === undefined
      ? existing.public.apiUserIdentifier
      : cleanOptionalText(getInput(source, "apiUserIdentifier", "api_user_identifier"));
  const responsibleCpf = cleanOptionalText(getInput(source, "fnrhResponsibleCpf", "fnrh_responsible_cpf", "responsibleCpf"));
  const apiKey = cleanOptionalText(getInput(source, "apiKey", "api_key"));
  const hasResponsibleCpf = Boolean(responsibleCpf) || (!clearResponsibleCpf && Boolean(existing.responsibleCpfEncrypted));
  const hasApiKey = Boolean(apiKey) || (!clearApiKey && Boolean(existing.apiKeyEncrypted));
  const automaticSubmissionEnabled =
    environment === "disabled"
      ? false
      : readBoolean(
          getInput(source, "automaticSubmissionEnabled", "automatic_submission_enabled"),
          existing.public.automaticSubmissionEnabled,
        );

  if (automaticSubmissionEnabled) {
    const blockers = [
      environment !== "homologation" ? "settings.homologation_environment" : null,
      operationMode !== "automatic_integration" ? "settings.operation_mode_automatic" : null,
      cadasturStatus !== "regular" ? "settings.cadastur_regular" : null,
      !cadasturNumber ? "settings.cadastur_number" : null,
      !cadasturExpiresAt ? "settings.cadastur_validity" : null,
      !fnrhResponsibleName ? "settings.responsible_name" : null,
      !fnrhResponsibleEmail ? "settings.responsible_email" : null,
      !hasResponsibleCpf ? "settings.responsible_cpf" : null,
      govResponsibleLinkStatus !== "linked" ? "settings.gov_link" : null,
      !hasApiKey ? "settings.api_key" : null,
    ].filter(Boolean) as string[];
    if (blockers.length > 0) {
      throw new SecurityError(400, "FNRH_AUTOMATIC_SUBMISSION_BLOCKED");
    }
  }

  return {
    enabled,
    environment,
    cadasturStatus,
    cadasturNumber,
    cadasturExpiresAt,
    fnrhResponsibleName,
    fnrhResponsibleEmail,
    fnrhResponsiblePhone,
    govResponsibleLinkStatus,
    operationMode,
    apiUserIdentifier,
    automaticSubmissionEnabled,
    apiVersion:
      cleanOptionalText(getInput(source, "apiVersion", "api_version")) ||
      existing.public.apiVersion ||
      FNRH_DEFAULT_API_VERSION,
    apiDocVersion:
      cleanOptionalText(getInput(source, "apiDocVersion", "api_doc_version")) ||
      existing.public.apiDocVersion ||
      FNRH_DEFAULT_API_DOC_VERSION,
    responsibleCpf,
    apiKey,
    clearApiKey,
    clearResponsibleCpf,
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
    hasCadasturValidity: Boolean(settings.public.cadasturExpiresAt),
    hasResponsibleName: Boolean(settings.public.fnrhResponsibleName),
    hasResponsibleEmail: Boolean(settings.public.fnrhResponsibleEmail),
    hasResponsibleCpf: Boolean(settings.responsibleCpfEncrypted),
    govResponsibleLinkStatus: settings.public.govResponsibleLinkStatus,
    hasApiKey: Boolean(settings.apiKeyEncrypted),
    hasApiUserIdentifier: Boolean(settings.public.apiUserIdentifier),
    apiVersion: settings.public.apiVersion,
    apiDocVersion: settings.public.apiDocVersion,
    operationMode: settings.public.operationMode,
    credentialStatus: settings.public.credentialStatus,
    automaticSubmissionEnabled: settings.public.automaticSubmissionEnabled,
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
  if (settings.public.environment !== "homologation") settingsMissing.push("settings.homologation_environment");
  if (settings.public.operationMode !== "automatic_integration") settingsMissing.push("settings.operation_mode_automatic");
  if (!settings.public.automaticSubmissionEnabled) settingsMissing.push("settings.automatic_submission_enabled");
  if (settings.public.cadasturStatus !== "regular") settingsMissing.push("settings.cadastur_regular");
  if (!settings.public.cadasturNumber) settingsMissing.push("settings.cadastur_number");
  if (!settings.public.cadasturExpiresAt) settingsMissing.push("settings.cadastur_validity");
  if (!settings.public.fnrhResponsibleName) settingsMissing.push("settings.responsible_name");
  if (!settings.public.fnrhResponsibleEmail) settingsMissing.push("settings.responsible_email");
  if (!settings.responsibleCpfEncrypted) settingsMissing.push("settings.responsible_cpf");
  if (settings.public.govResponsibleLinkStatus !== "linked") settingsMissing.push("settings.gov_link");
  if (!settings.apiKeyEncrypted) settingsMissing.push("settings.api_key");

  return { guestMissing, settingsMissing, all: [...guestMissing, ...settingsMissing] };
};

const connectionTestMissingFields = (settings: FnrhSettingsPrivate) => [
  !settings.public.enabled || settings.public.environment === "disabled" ? "settings.enabled" : null,
  settings.public.environment !== "homologation" ? "settings.homologation_environment" : null,
  settings.public.operationMode !== "automatic_integration" ? "settings.operation_mode_automatic" : null,
  settings.public.cadasturStatus !== "regular" ? "settings.cadastur_regular" : null,
  !settings.public.cadasturNumber ? "settings.cadastur_number" : null,
  !settings.public.cadasturExpiresAt ? "settings.cadastur_validity" : null,
  !settings.public.fnrhResponsibleName ? "settings.responsible_name" : null,
  !settings.public.fnrhResponsibleEmail ? "settings.responsible_email" : null,
  !settings.responsibleCpfEncrypted ? "settings.responsible_cpf" : null,
  settings.public.govResponsibleLinkStatus !== "linked" ? "settings.gov_link" : null,
  !settings.apiKeyEncrypted ? "settings.api_key" : null,
].filter(Boolean) as string[];

const connectionTestStatus = (settings: FnrhSettingsPrivate, missing: string[]): FnrhLogStatus =>
  settings.public.environment === "disabled" || settings.public.environment === "manual_assisted"
    ? "skipped"
    : missing.length > 0
      ? "failed"
      : "success";

const connectionTestErrorCode = (settings: FnrhSettingsPrivate, status: FnrhLogStatus) => {
  if (status === "success") return null;
  if (settings.public.environment === "disabled") return "FNRH_DISABLED";
  if (settings.public.environment === "manual_assisted") return "FNRH_MANUAL_ASSISTED";
  return "FNRH_CONFIGURATION_INCOMPLETE";
};

const connectionTestMessage = (settings: FnrhSettingsPrivate, status: FnrhLogStatus, missing: string[]) => {
  if (status === "success") return "Homologacao FNRH dry-run aceita. Nenhuma chamada externa foi feita.";
  if (settings.public.environment === "disabled") return "FNRH Digital desativada para esta propriedade.";
  if (settings.public.environment === "manual_assisted") {
    return "Modo Manual / Assistido selecionado: cliente opera checklist e fallback oficial; teste de API fica bloqueado ate ambiente de Homologacao.";
  }
  return buildFNRHActionableMessage(missing, "connection_test") || "Configuracao FNRH incompleta para homologacao dry-run.";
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
    const actionableMessage = buildFNRHActionableMessage(missing.all, "validate");
    const statusRecord = upsertReservationStatus(property, reservation, {
      status,
      payloadHash: hashPayload(payload),
      missingFields: missing.all,
      errorCode: status === "ready" ? null : "FNRH_NOT_READY",
      errorMessage: status === "ready" ? null : actionableMessage,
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
      errorMessage: status === "ready" ? null : actionableMessage,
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
          errorMessage: buildFNRHActionableMessage(result.missingFields, "queue"),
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

  const buildMonitorWhere = (property: PropertyRow, filters: ReturnType<typeof normalizeMonitorFilters>) => {
    const where = ["s.property_id = ?", "s.tenant_id = ?", "s.organization_id = ?"];
    const params: Array<string | number> = [property.id, property.tenant_id, property.organization_id];
    if (filters.dateFrom) {
      where.push("date(COALESCE(s.last_attempt_at, s.updated_at, s.created_at)) >= date(?)");
      params.push(filters.dateFrom);
    }
    if (filters.dateTo) {
      where.push("date(COALESCE(s.last_attempt_at, s.updated_at, s.created_at)) <= date(?)");
      params.push(filters.dateTo);
    }
    if (filters.reservationId) {
      where.push("s.reservation_id = ?");
      params.push(filters.reservationId);
    }
    if (filters.status === "rescheduled") {
      where.push(
        `EXISTS (
          SELECT 1 FROM fnrh_submission_logs retry_log
          WHERE retry_log.property_id = s.property_id
            AND retry_log.reservation_id = s.reservation_id
            AND retry_log.action = 'retry'
            AND retry_log.status = 'success'
        )`,
      );
    } else {
      const statuses = statusValuesForMonitorFilter(filters.status);
      if (statuses?.length) {
        where.push(`s.status IN (${statuses.map(() => "?").join(", ")})`);
        params.push(...statuses);
      }
    }
    return { sql: where.join(" AND "), params };
  };

  const listMonitor = (context: AuthContext, propertyId: string, inputFilters: FnrhMonitorFilters = {}) => {
    const property = getPropertyRow(context, propertyId);
    const settings = getSettingsPrivate(context, propertyId).public;
    const filters = normalizeMonitorFilters(inputFilters);
    const where = buildMonitorWhere(property, filters);
    const totalRow = db
      .prepare(`SELECT COUNT(*) AS total FROM fnrh_reservation_status s WHERE ${where.sql}`)
      .get(...where.params) as { total: number } | undefined;
    const rows = db
      .prepare(
        `SELECT
          s.*,
          r.reservation_code,
          g.full_name AS guest_full_name,
          latest.id AS latest_log_id,
          latest.action AS latest_log_action,
          latest.status AS latest_log_status,
          latest.environment AS latest_log_environment
        FROM fnrh_reservation_status s
        LEFT JOIN reservations r
          ON r.id = s.reservation_id
         AND r.property_id = s.property_id
         AND r.tenant_id = s.tenant_id
         AND r.organization_id = s.organization_id
         AND r.deleted_at IS NULL
        LEFT JOIN guests g
          ON g.id = s.guest_id
         AND g.property_id = s.property_id
         AND g.tenant_id = s.tenant_id
         AND g.deleted_at IS NULL
        LEFT JOIN fnrh_submission_logs latest
          ON latest.id = (
            SELECT latest_inner.id
            FROM fnrh_submission_logs latest_inner
            WHERE latest_inner.property_id = s.property_id
              AND latest_inner.tenant_id = s.tenant_id
              AND latest_inner.organization_id = s.organization_id
              AND latest_inner.reservation_id = s.reservation_id
            ORDER BY latest_inner.created_at DESC
            LIMIT 1
          )
        WHERE ${where.sql}
        ORDER BY COALESCE(s.last_attempt_at, s.updated_at, s.created_at) DESC
        LIMIT ? OFFSET ?`,
      )
      .all(...where.params, filters.pageSize, (filters.page - 1) * filters.pageSize) as FnrhMonitorDbRow[];
    return {
      rows: rows.map((row) => toMonitorRow(row, settings.environment)),
      page: filters.page,
      pageSize: filters.pageSize,
      total: Number(totalRow?.total || 0),
      environment: settings.environment,
      applicable: settings.enabled || settings.environment !== "disabled",
    };
  };

  const getLogDetail = (context: AuthContext, propertyId: string, logId: string) => {
    if (!logId) throw new SecurityError(400, "FNRH_LOG_REQUIRED");
    const property = getPropertyRow(context, propertyId);
    const row = db
      .prepare(
        `SELECT
          l.*,
          r.reservation_code,
          g.full_name AS guest_full_name
        FROM fnrh_submission_logs l
        LEFT JOIN reservations r
          ON r.id = l.reservation_id
         AND r.property_id = l.property_id
         AND r.tenant_id = l.tenant_id
         AND r.organization_id = l.organization_id
         AND r.deleted_at IS NULL
        LEFT JOIN guests g
          ON g.id = COALESCE(l.guest_id, r.guest_id)
         AND g.property_id = l.property_id
         AND g.tenant_id = l.tenant_id
         AND g.deleted_at IS NULL
        WHERE l.id = ?
          AND l.property_id = ?
          AND l.tenant_id = ?
          AND l.organization_id = ?
        LIMIT 1`,
      )
      .get(logId, property.id, property.tenant_id, property.organization_id) as FnrhLogDetailDbRow | undefined;
    if (!row) throw new SecurityError(404, "FNRH_LOG_NOT_FOUND");
    return toLogDetailRecord(row);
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
      const credentialStatus =
        data.clearApiKey || !apiKeyEncrypted
          ? "missing"
          : data.apiKey
            ? "saved"
            : existing.public.credentialStatus === "valid"
              ? "valid"
              : "saved";
      const id = existing.public.id || crypto.randomUUID();
      const timestamp = nowIso();
      db.prepare(
        `INSERT INTO fnrh_property_settings (
          id, tenant_id, organization_id, property_id, enabled, environment,
          cadastur_status, cadastur_number, cadastur_expires_at,
          fnrh_responsible_name, fnrh_responsible_email, fnrh_responsible_phone,
          fnrh_responsible_cpf_encrypted, gov_responsible_link_status,
          api_key_encrypted, api_user_identifier, api_version, api_doc_version,
          operation_mode, credential_status, automatic_submission_enabled,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(property_id) DO UPDATE SET
          enabled = excluded.enabled,
          environment = excluded.environment,
          cadastur_status = excluded.cadastur_status,
          cadastur_number = excluded.cadastur_number,
          cadastur_expires_at = excluded.cadastur_expires_at,
          fnrh_responsible_name = excluded.fnrh_responsible_name,
          fnrh_responsible_email = excluded.fnrh_responsible_email,
          fnrh_responsible_phone = excluded.fnrh_responsible_phone,
          fnrh_responsible_cpf_encrypted = excluded.fnrh_responsible_cpf_encrypted,
          gov_responsible_link_status = excluded.gov_responsible_link_status,
          api_key_encrypted = excluded.api_key_encrypted,
          api_user_identifier = excluded.api_user_identifier,
          api_version = excluded.api_version,
          api_doc_version = excluded.api_doc_version,
          operation_mode = excluded.operation_mode,
          credential_status = excluded.credential_status,
          automatic_submission_enabled = excluded.automatic_submission_enabled,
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
        data.cadasturExpiresAt,
        data.fnrhResponsibleName,
        data.fnrhResponsibleEmail,
        data.fnrhResponsiblePhone,
        responsibleCpfEncrypted,
        data.govResponsibleLinkStatus,
        apiKeyEncrypted,
        data.apiUserIdentifier,
        data.apiVersion,
        data.apiDocVersion,
        data.operationMode,
        credentialStatus,
        data.automaticSubmissionEnabled ? 1 : 0,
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
      const missing = connectionTestMissingFields(settings);
      const status = connectionTestStatus(settings, missing);
      const errorCode = connectionTestErrorCode(settings, status);
      const message = connectionTestMessage(settings, status, missing);
      const credentialStatus: FnrhCredentialStatus = status === "success" ? "valid" : settings.apiKeyEncrypted ? "saved" : "missing";
      const timestamp = nowIso();
      db.prepare(
        `UPDATE fnrh_property_settings
         SET last_connection_test_at = ?, last_connection_status = ?, last_connection_error = ?, credential_status = ?, updated_at = ?
         WHERE property_id = ? AND tenant_id = ?`,
      ).run(timestamp, status, errorCode, credentialStatus, timestamp, property.id, property.tenant_id);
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
            operationMode: settings.public.operationMode,
            apiVersion: settings.public.apiVersion,
            apiDocVersion: settings.public.apiDocVersion,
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
    async listFNRHMonitor(context, propertyId, filters) {
      return listMonitor(context, propertyId, filters);
    },
    async getFNRHLogDetail(context, propertyId, logId) {
      return getLogDetail(context, propertyId, logId);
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
    const actionableMessage = buildFNRHActionableMessage(missing.all, "validate");
    const statusRecord = await upsertReservationStatus(property, reservation, {
      status,
      payloadHash: hashPayload(payload),
      missingFields: missing.all,
      errorCode: status === "ready" ? null : "FNRH_NOT_READY",
      errorMessage: status === "ready" ? null : actionableMessage,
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
      errorMessage: status === "ready" ? null : actionableMessage,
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
          errorMessage: buildFNRHActionableMessage(result.missingFields, "queue"),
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

  const buildMonitorWhere = (property: PropertyRow, filters: ReturnType<typeof normalizeMonitorFilters>) => {
    const params: unknown[] = [];
    const add = (value: unknown) => {
      params.push(value);
      return `$${params.length}`;
    };
    const where = [
      `s.property_id = ${add(property.id)}`,
      `s.tenant_id = ${add(property.tenant_id)}`,
      `s.organization_id = ${add(property.organization_id)}`,
    ];
    if (filters.dateFrom) {
      where.push(`COALESCE(s.last_attempt_at, s.updated_at, s.created_at)::date >= ${add(filters.dateFrom)}::date`);
    }
    if (filters.dateTo) {
      where.push(`COALESCE(s.last_attempt_at, s.updated_at, s.created_at)::date <= ${add(filters.dateTo)}::date`);
    }
    if (filters.reservationId) {
      where.push(`s.reservation_id = ${add(filters.reservationId)}`);
    }
    if (filters.status === "rescheduled") {
      where.push(
        `EXISTS (
          SELECT 1 FROM fnrh_submission_logs retry_log
          WHERE retry_log.property_id = s.property_id
            AND retry_log.reservation_id = s.reservation_id
            AND retry_log.action = 'retry'
            AND retry_log.status = 'success'
        )`,
      );
    } else {
      const statuses = statusValuesForMonitorFilter(filters.status);
      if (statuses?.length) {
        where.push(`s.status = ANY(${add(statuses)}::text[])`);
      }
    }
    return { sql: where.join(" AND "), params, add };
  };

  const listMonitor = async (context: AuthContext, propertyId: string, inputFilters: FnrhMonitorFilters = {}) => {
    const property = await getPropertyRow(context, propertyId);
    const settings = (await getSettingsPrivate(context, propertyId)).public;
    const filters = normalizeMonitorFilters(inputFilters);
    const where = buildMonitorWhere(property, filters);
    const totalResult = await pool.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM fnrh_reservation_status s WHERE ${where.sql}`,
      where.params,
    );
    const limitToken = where.add(filters.pageSize);
    const offsetToken = where.add((filters.page - 1) * filters.pageSize);
    const result = await pool.query<FnrhMonitorDbRow>(
      `SELECT
        s.*,
        r.reservation_code,
        g.full_name AS guest_full_name,
        latest.id AS latest_log_id,
        latest.action AS latest_log_action,
        latest.status AS latest_log_status,
        latest.environment AS latest_log_environment
      FROM fnrh_reservation_status s
      LEFT JOIN reservations r
        ON r.id = s.reservation_id
       AND r.property_id = s.property_id
       AND r.tenant_id = s.tenant_id
       AND r.organization_id = s.organization_id
       AND r.deleted_at IS NULL
      LEFT JOIN guests g
        ON g.id = s.guest_id
       AND g.property_id = s.property_id
       AND g.tenant_id = s.tenant_id
       AND g.deleted_at IS NULL
      LEFT JOIN LATERAL (
        SELECT latest_inner.id, latest_inner.action, latest_inner.status, latest_inner.environment, latest_inner.created_at
        FROM fnrh_submission_logs latest_inner
        WHERE latest_inner.property_id = s.property_id
          AND latest_inner.tenant_id = s.tenant_id
          AND latest_inner.organization_id = s.organization_id
          AND latest_inner.reservation_id = s.reservation_id
        ORDER BY latest_inner.created_at DESC
        LIMIT 1
      ) latest ON TRUE
      WHERE ${where.sql}
      ORDER BY COALESCE(s.last_attempt_at, s.updated_at, s.created_at) DESC
      LIMIT ${limitToken} OFFSET ${offsetToken}`,
      where.params,
    );
    return {
      rows: result.rows.map((row) => toMonitorRow(row, settings.environment)),
      page: filters.page,
      pageSize: filters.pageSize,
      total: Number(totalResult.rows[0]?.total || 0),
      environment: settings.environment,
      applicable: settings.enabled || settings.environment !== "disabled",
    };
  };

  const getLogDetail = async (context: AuthContext, propertyId: string, logId: string) => {
    if (!logId) throw new SecurityError(400, "FNRH_LOG_REQUIRED");
    const property = await getPropertyRow(context, propertyId);
    const result = await pool.query<FnrhLogDetailDbRow>(
      `SELECT
        l.*,
        r.reservation_code,
        g.full_name AS guest_full_name
      FROM fnrh_submission_logs l
      LEFT JOIN reservations r
        ON r.id = l.reservation_id
       AND r.property_id = l.property_id
       AND r.tenant_id = l.tenant_id
       AND r.organization_id = l.organization_id
       AND r.deleted_at IS NULL
      LEFT JOIN guests g
        ON g.id = COALESCE(l.guest_id, r.guest_id)
       AND g.property_id = l.property_id
       AND g.tenant_id = l.tenant_id
       AND g.deleted_at IS NULL
      WHERE l.id = $1
        AND l.property_id = $2
        AND l.tenant_id = $3
        AND l.organization_id = $4
      LIMIT 1`,
      [logId, property.id, property.tenant_id, property.organization_id],
    );
    const row = result.rows[0];
    if (!row) throw new SecurityError(404, "FNRH_LOG_NOT_FOUND");
    return toLogDetailRecord(row);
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
      const credentialStatus =
        data.clearApiKey || !apiKeyEncrypted
          ? "missing"
          : data.apiKey
            ? "saved"
            : existing.public.credentialStatus === "valid"
              ? "valid"
              : "saved";
      const id = existing.public.id || crypto.randomUUID();
      await pool.query(
        `INSERT INTO fnrh_property_settings (
          id, tenant_id, organization_id, property_id, enabled, environment,
          cadastur_status, cadastur_number, cadastur_expires_at,
          fnrh_responsible_name, fnrh_responsible_email, fnrh_responsible_phone,
          fnrh_responsible_cpf_encrypted, gov_responsible_link_status,
          api_key_encrypted, api_user_identifier, api_version, api_doc_version,
          operation_mode, credential_status, automatic_submission_enabled
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::date, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)
        ON CONFLICT(property_id) DO UPDATE SET
          enabled = excluded.enabled,
          environment = excluded.environment,
          cadastur_status = excluded.cadastur_status,
          cadastur_number = excluded.cadastur_number,
          cadastur_expires_at = excluded.cadastur_expires_at,
          fnrh_responsible_name = excluded.fnrh_responsible_name,
          fnrh_responsible_email = excluded.fnrh_responsible_email,
          fnrh_responsible_phone = excluded.fnrh_responsible_phone,
          fnrh_responsible_cpf_encrypted = excluded.fnrh_responsible_cpf_encrypted,
          gov_responsible_link_status = excluded.gov_responsible_link_status,
          api_key_encrypted = excluded.api_key_encrypted,
          api_user_identifier = excluded.api_user_identifier,
          api_version = excluded.api_version,
          api_doc_version = excluded.api_doc_version,
          operation_mode = excluded.operation_mode,
          credential_status = excluded.credential_status,
          automatic_submission_enabled = excluded.automatic_submission_enabled,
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
          data.cadasturExpiresAt,
          data.fnrhResponsibleName,
          data.fnrhResponsibleEmail,
          data.fnrhResponsiblePhone,
          responsibleCpfEncrypted,
          data.govResponsibleLinkStatus,
          apiKeyEncrypted,
          data.apiUserIdentifier,
          data.apiVersion,
          data.apiDocVersion,
          data.operationMode,
          credentialStatus,
          data.automaticSubmissionEnabled,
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
      const missing = connectionTestMissingFields(settings);
      const status = connectionTestStatus(settings, missing);
      const errorCode = connectionTestErrorCode(settings, status);
      const message = connectionTestMessage(settings, status, missing);
      const credentialStatus: FnrhCredentialStatus = status === "success" ? "valid" : settings.apiKeyEncrypted ? "saved" : "missing";
      await pool.query(
        `UPDATE fnrh_property_settings
         SET last_connection_test_at = now(), last_connection_status = $1, last_connection_error = $2, credential_status = $3, updated_at = now()
         WHERE property_id = $4 AND tenant_id = $5`,
        [status, errorCode, credentialStatus, property.id, property.tenant_id],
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
            operationMode: settings.public.operationMode,
            apiVersion: settings.public.apiVersion,
            apiDocVersion: settings.public.apiDocVersion,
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
    async listFNRHMonitor(context, propertyId, filters) {
      return listMonitor(context, propertyId, filters);
    },
    async getFNRHLogDetail(context, propertyId, logId) {
      return getLogDetail(context, propertyId, logId);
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
