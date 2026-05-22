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
import { sanitizeAuditDetails, SecurityError, type AuthContext } from "../security.ts";

export const LGPD_REQUEST_TYPES = [
  "access_export",
  "correction",
  "anonymization",
  "deletion",
  "consent_revocation",
  "portability",
] as const;

export const LGPD_REQUEST_STATUSES = [
  "received",
  "reviewing",
  "approved",
  "rejected",
  "completed",
  "canceled",
] as const;

export const LGPD_REQUESTER_TYPES = ["guest", "saas_user", "property_owner", "internal"] as const;
export const LGPD_SUBJECT_TYPES = ["guest", "saas_user", "property", "reservation"] as const;
export const LGPD_EVENT_TYPES = [
  "created",
  "status_changed",
  "event_added",
  "rejected",
  "completed",
  "canceled",
  "export_preview_generated",
  "anonymization_dry_run_generated",
] as const;

export const LGPD_CONSENT_SUBJECT_TYPES = ["guest", "saas_user", "property_owner"] as const;
export const LGPD_CONSENT_PURPOSES = [
  "privacy_policy",
  "terms_of_stay",
  "pre_checkin",
  "marketing_communication",
  "transactional_communication",
  "fnrh_compliance",
  "data_processing",
] as const;
export const LGPD_CONSENT_STATUSES = ["granted", "revoked", "expired", "superseded"] as const;
export const LGPD_CONSENT_SOURCES = ["admin", "pre_checkin", "import", "system"] as const;
export const LGPD_CONSENT_EVENT_TYPES = [
  "consent.granted",
  "consent.revoked",
  "consent.updated",
  "consent.superseded",
] as const;

export type LgpdRequestType = (typeof LGPD_REQUEST_TYPES)[number];
export type LgpdRequestStatus = (typeof LGPD_REQUEST_STATUSES)[number];
export type LgpdRequesterType = (typeof LGPD_REQUESTER_TYPES)[number];
export type LgpdSubjectType = (typeof LGPD_SUBJECT_TYPES)[number];
export type LgpdEventType = (typeof LGPD_EVENT_TYPES)[number];
export type LgpdConsentSubjectType = (typeof LGPD_CONSENT_SUBJECT_TYPES)[number];
export type LgpdConsentPurpose = (typeof LGPD_CONSENT_PURPOSES)[number];
export type LgpdConsentStatus = (typeof LGPD_CONSENT_STATUSES)[number];
export type LgpdConsentSource = (typeof LGPD_CONSENT_SOURCES)[number];
export type LgpdConsentEventType = (typeof LGPD_CONSENT_EVENT_TYPES)[number];

export type LgpdRequestRecord = {
  id: string;
  tenantId: string;
  organizationId: string;
  propertyId: string | null;
  requestType: LgpdRequestType;
  status: LgpdRequestStatus;
  requesterType: LgpdRequesterType;
  requesterName: string | null;
  requesterEmail: string | null;
  requesterPhone: string | null;
  subjectType: LgpdSubjectType;
  subjectGuestId: string | null;
  subjectUserId: string | null;
  subjectReservationId: string | null;
  subjectEmailHash: string | null;
  subjectDocumentHash: string | null;
  description: string | null;
  legalBasisNotes: string | null;
  rejectionReason: string | null;
  dueAt: string | null;
  completedAt: string | null;
  createdByUserId: string | null;
  assignedToUserId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};

export type LgpdRequestEventRecord = {
  id: string;
  requestId: string;
  tenantId: string;
  organizationId: string;
  propertyId: string | null;
  eventType: LgpdEventType;
  fromStatus: LgpdRequestStatus | null;
  toStatus: LgpdRequestStatus | null;
  actorUserId: string | null;
  actorRole: string | null;
  note: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
};

export type LgpdRequestDetail = {
  request: LgpdRequestRecord;
  events: LgpdRequestEventRecord[];
};

export type LgpdExportPreview = {
  generatedAt: string;
  generatedBy: {
    userId: string | null;
    securityRole: string | null;
  };
  request: {
    id: string;
    propertyId: string | null;
    requestType: LgpdRequestType;
    status: LgpdRequestStatus;
    requesterType: LgpdRequesterType;
    requesterName: string | null;
    requesterEmail: string | null;
    requesterPhone: string | null;
    subjectType: LgpdSubjectType;
    subjectGuestId: string | null;
    subjectUserId: string | null;
    subjectReservationId: string | null;
    subjectEmailHashPresent: boolean;
    subjectDocumentHashPresent: boolean;
    dueAt: string | null;
    createdAt: string;
    updatedAt: string;
  };
  subject: {
    type: LgpdSubjectType;
    directIdentifiers: {
      guestId: string | null;
      userId: string | null;
      reservationId: string | null;
    };
  };
  propertyContext: {
    id: string | null;
    name: string | null;
    code: string | null;
    timezone: string | null;
    currency: string | null;
  };
  guestProfile: Record<string, unknown> | null;
  saasUser: Record<string, unknown> | null;
  reservations: Record<string, unknown>[];
  communications: {
    events: Record<string, unknown>[];
    notifications: Record<string, unknown>[];
    outbox: Record<string, unknown>[];
  };
  fnrh: {
    reservationStatuses: Record<string, unknown>[];
    submissionLogs: Record<string, unknown>[];
  };
  billing: {
    invoices: Record<string, unknown>[];
    paymentRecords: Record<string, unknown>[];
  };
  audit: {
    requestEvents: LgpdRequestEventRecord[];
    auditLogs: Record<string, unknown>[];
  };
  summary: {
    reservationCount: number;
    communicationCount: number;
    fnrhCount: number;
    billingCount: number;
    warningCount: number;
  };
  warnings: string[];
};

export type LgpdAnonymizationDryRunAction = {
  table: string;
  field: string;
  action: "mask" | "redact" | "retain" | "skip";
  reason: string;
  count: number;
  risk: "low" | "medium" | "high";
};

export type LgpdAnonymizationDryRun = {
  generatedAt: string;
  generatedBy: {
    userId: string | null;
    securityRole: string | null;
  };
  request: {
    id: string;
    propertyId: string | null;
    requestType: LgpdRequestType;
    status: LgpdRequestStatus;
    requesterType: LgpdRequesterType;
    subjectType: LgpdSubjectType;
    subjectGuestId: string | null;
    subjectUserId: string | null;
    subjectReservationId: string | null;
    subjectEmailHashPresent: boolean;
    subjectDocumentHashPresent: boolean;
    dueAt: string | null;
    createdAt: string;
    updatedAt: string;
  };
  subject: {
    type: LgpdSubjectType;
    directIdentifiers: {
      guestId: string | null;
      userId: string | null;
      reservationId: string | null;
    };
    hashOnly: boolean;
  };
  proposedActions: LgpdAnonymizationDryRunAction[];
  blockedActions: Array<{
    area: string;
    reason: string;
    legalOrOperationalNeed: string;
  }>;
  impactedRecords: {
    guests: number;
    reservations: number;
    communications: number;
    fnrh: number;
    billing: number;
    payments: number;
    auditLogs: number;
  };
  audit: {
    requestEvents: LgpdRequestEventRecord[];
    auditLogs: Record<string, unknown>[];
  };
  summary: {
    proposedActionCount: number;
    blockedActionCount: number;
    impactedRecordCount: number;
    warningCount: number;
  };
  warnings: string[];
};

export type LgpdRetentionReportCategory = {
  area: string;
  table: string;
  retentionPolicy: string;
  totalRecords: number;
  candidatesForFutureReview: number;
  blockedFromAutoDeletion: number;
  reason: string;
  risk: "low" | "medium" | "high";
  actionMode: "report_only";
};

export type LgpdRetentionReport = {
  generatedAt: string;
  propertyId: string | null;
  policyVersion: string;
  summary: {
    totalRecords: number;
    candidatesForFutureReview: number;
    blockedFromAutoDeletion: number;
    categoryCount: number;
    warningCount: number;
    actionMode: "report_only";
  };
  categories: LgpdRetentionReportCategory[];
  warnings: string[];
};

export type LgpdConsentRecord = {
  id: string;
  tenantId: string;
  organizationId: string;
  propertyId: string;
  subjectType: LgpdConsentSubjectType;
  subjectGuestId: string | null;
  subjectUserId: string | null;
  subjectReservationId: string | null;
  subjectEmailHashPresent: boolean;
  subjectDocumentHashPresent: boolean;
  consentPurpose: LgpdConsentPurpose;
  status: LgpdConsentStatus;
  source: LgpdConsentSource;
  policyVersion: string;
  grantedAt: string | null;
  revokedAt: string | null;
  expiresAt: string | null;
  createdByUserId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};

export type LgpdConsentEventRecord = {
  id: string;
  consentId: string;
  tenantId: string;
  organizationId: string;
  propertyId: string;
  eventType: LgpdConsentEventType;
  fromStatus: LgpdConsentStatus | null;
  toStatus: LgpdConsentStatus | null;
  actorUserId: string | null;
  actorRole: string | null;
  note: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
};

export type LgpdConsentDetail = {
  consent: LgpdConsentRecord;
  events: LgpdConsentEventRecord[];
};

export type CreateLgpdRequestInput = {
  requestType?: unknown;
  request_type?: unknown;
  requesterType?: unknown;
  requester_type?: unknown;
  requesterName?: unknown;
  requester_name?: unknown;
  requesterEmail?: unknown;
  requester_email?: unknown;
  requesterPhone?: unknown;
  requester_phone?: unknown;
  subjectType?: unknown;
  subject_type?: unknown;
  subjectGuestId?: unknown;
  subject_guest_id?: unknown;
  subjectUserId?: unknown;
  subject_user_id?: unknown;
  subjectReservationId?: unknown;
  subject_reservation_id?: unknown;
  subjectEmail?: unknown;
  subject_email?: unknown;
  subjectEmailHash?: unknown;
  subject_email_hash?: unknown;
  subjectDocument?: unknown;
  subject_document?: unknown;
  subjectDocumentHash?: unknown;
  subject_document_hash?: unknown;
  description?: unknown;
  legalBasisNotes?: unknown;
  legal_basis_notes?: unknown;
  dueAt?: unknown;
  due_at?: unknown;
  assignedToUserId?: unknown;
  assigned_to_user_id?: unknown;
  metadata?: unknown;
};

export type UpdateLgpdRequestStatusInput = {
  status?: unknown;
  note?: unknown;
  rejectionReason?: unknown;
  rejection_reason?: unknown;
  legalBasisNotes?: unknown;
  legal_basis_notes?: unknown;
  assignedToUserId?: unknown;
  assigned_to_user_id?: unknown;
  metadata?: unknown;
};

export type AddLgpdRequestEventInput = {
  eventType?: unknown;
  event_type?: unknown;
  note?: unknown;
  metadata?: unknown;
};

export type LgpdRequestListFilter = {
  status?: unknown;
  requestType?: unknown;
  limit?: unknown;
};

export type CreateLgpdConsentInput = {
  subjectType?: unknown;
  subject_type?: unknown;
  subjectGuestId?: unknown;
  subject_guest_id?: unknown;
  subjectUserId?: unknown;
  subject_user_id?: unknown;
  subjectReservationId?: unknown;
  subject_reservation_id?: unknown;
  subjectEmail?: unknown;
  subject_email?: unknown;
  subjectEmailHash?: unknown;
  subject_email_hash?: unknown;
  subjectDocument?: unknown;
  subject_document?: unknown;
  subjectDocumentHash?: unknown;
  subject_document_hash?: unknown;
  consentPurpose?: unknown;
  consent_purpose?: unknown;
  status?: unknown;
  source?: unknown;
  policyVersion?: unknown;
  policy_version?: unknown;
  grantedAt?: unknown;
  granted_at?: unknown;
  revokedAt?: unknown;
  revoked_at?: unknown;
  expiresAt?: unknown;
  expires_at?: unknown;
  metadata?: unknown;
};

export type RevokeLgpdConsentInput = {
  revokedAt?: unknown;
  revoked_at?: unknown;
  note?: unknown;
  metadata?: unknown;
};

export type LgpdConsentListFilter = {
  status?: unknown;
  consentPurpose?: unknown;
  consent_purpose?: unknown;
  subjectGuestId?: unknown;
  subject_guest_id?: unknown;
  subjectUserId?: unknown;
  subject_user_id?: unknown;
  limit?: unknown;
};

export type LgpdRequestStore = {
  provider: DatabaseProvider;
  close(): Promise<void>;
  createLgpdRequest(context: AuthContext, propertyId: string, input: CreateLgpdRequestInput): Promise<LgpdRequestDetail>;
  listLgpdRequests(context: AuthContext, propertyId: string, filter?: LgpdRequestListFilter): Promise<LgpdRequestRecord[]>;
  getLgpdRequest(context: AuthContext, propertyId: string, requestId: string): Promise<LgpdRequestDetail>;
  updateLgpdRequestStatus(
    context: AuthContext,
    propertyId: string,
    requestId: string,
    input: UpdateLgpdRequestStatusInput,
  ): Promise<LgpdRequestDetail>;
  addLgpdRequestEvent(
    context: AuthContext,
    propertyId: string,
    requestId: string,
    input: AddLgpdRequestEventInput,
  ): Promise<LgpdRequestDetail>;
  listPlatformLgpdRequests(context: AuthContext, filter?: LgpdRequestListFilter): Promise<LgpdRequestRecord[]>;
  getPlatformLgpdRequest(context: AuthContext, requestId: string): Promise<LgpdRequestDetail>;
  updatePlatformLgpdRequestStatus(
    context: AuthContext,
    requestId: string,
    input: UpdateLgpdRequestStatusInput,
  ): Promise<LgpdRequestDetail>;
  buildLgpdExportPreview(context: AuthContext, propertyId: string, requestId: string): Promise<LgpdExportPreview>;
  buildPlatformLgpdExportPreview(context: AuthContext, requestId: string): Promise<LgpdExportPreview>;
  buildLgpdAnonymizationDryRun(
    context: AuthContext,
    propertyId: string,
    requestId: string,
  ): Promise<LgpdAnonymizationDryRun>;
  buildPlatformLgpdAnonymizationDryRun(context: AuthContext, requestId: string): Promise<LgpdAnonymizationDryRun>;
  buildLgpdRetentionReport(context: AuthContext, propertyId: string): Promise<LgpdRetentionReport>;
  buildPlatformLgpdRetentionReport(context: AuthContext): Promise<LgpdRetentionReport>;
  createLgpdConsent(
    context: AuthContext,
    propertyId: string,
    input: CreateLgpdConsentInput,
  ): Promise<LgpdConsentDetail>;
  listLgpdConsents(context: AuthContext, propertyId: string, filter?: LgpdConsentListFilter): Promise<LgpdConsentRecord[]>;
  getLgpdConsent(context: AuthContext, propertyId: string, consentId: string): Promise<LgpdConsentDetail>;
  revokeLgpdConsent(
    context: AuthContext,
    propertyId: string,
    consentId: string,
    input?: RevokeLgpdConsentInput,
  ): Promise<LgpdConsentDetail>;
  listPlatformLgpdConsents(context: AuthContext, filter?: LgpdConsentListFilter): Promise<LgpdConsentRecord[]>;
};

type PropertyScopeRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
};

type LgpdRequestRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
  property_id: string | null;
  request_type: LgpdRequestType;
  status: LgpdRequestStatus;
  requester_type: LgpdRequesterType;
  requester_name: string | null;
  requester_email: string | null;
  requester_phone: string | null;
  subject_type: LgpdSubjectType;
  subject_guest_id: string | null;
  subject_user_id: string | null;
  subject_reservation_id: string | null;
  subject_email_hash: string | null;
  subject_document_hash: string | null;
  description: string | null;
  legal_basis_notes: string | null;
  rejection_reason: string | null;
  due_at: string | Date | null;
  completed_at: string | Date | null;
  created_by_user_id: string | null;
  assigned_to_user_id: string | null;
  metadata_json: string | Record<string, unknown> | null;
  created_at: string | Date;
  updated_at: string | Date;
};

type LgpdRequestEventRow = {
  id: string;
  request_id: string;
  tenant_id: string;
  organization_id: string;
  property_id: string | null;
  event_type: LgpdEventType;
  from_status: LgpdRequestStatus | null;
  to_status: LgpdRequestStatus | null;
  actor_user_id: string | null;
  actor_role: string | null;
  note: string | null;
  metadata_json: string | Record<string, unknown> | null;
  created_at: string | Date;
};

type LgpdConsentRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
  property_id: string;
  subject_type: LgpdConsentSubjectType;
  subject_guest_id: string | null;
  subject_user_id: string | null;
  subject_reservation_id: string | null;
  subject_email_hash: string | null;
  subject_document_hash: string | null;
  consent_purpose: LgpdConsentPurpose;
  status: LgpdConsentStatus;
  source: LgpdConsentSource;
  policy_version: string;
  granted_at: string | Date | null;
  revoked_at: string | Date | null;
  expires_at: string | Date | null;
  created_by_user_id: string | null;
  metadata_json: string | Record<string, unknown> | null;
  created_at: string | Date;
  updated_at: string | Date;
};

type LgpdConsentEventRow = {
  id: string;
  consent_id: string;
  tenant_id: string;
  organization_id: string;
  property_id: string;
  event_type: LgpdConsentEventType;
  from_status: LgpdConsentStatus | null;
  to_status: LgpdConsentStatus | null;
  actor_user_id: string | null;
  actor_role: string | null;
  note: string | null;
  metadata_json: string | Record<string, unknown> | null;
  created_at: string | Date;
};

const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 50;
const HASH_RE = /^[a-f0-9]{64}$/i;

const nowIso = () => new Date().toISOString();

const toIsoString = (value: string | Date | null | undefined) =>
  value instanceof Date ? value.toISOString() : value ? new Date(value).toISOString() : null;

const cleanText = (value: unknown, max = 500) =>
  String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

const optionalText = (value: unknown, max = 500) => cleanText(value, max) || null;

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const parseJsonRecord = (value: string | Record<string, unknown> | null | undefined): Record<string, unknown> => {
  if (!value) return {};
  if (typeof value === "object") return value;
  try {
    const parsed = JSON.parse(value);
    return asRecord(parsed);
  } catch {
    return {};
  }
};

const sanitizeMetadata = (value: unknown) => {
  const sanitized = sanitizeAuditDetails(asRecord(value)) || {};
  const serialized = JSON.stringify(sanitized);
  if (serialized.length > 4000) {
    throw new SecurityError(400, "LGPD_METADATA_TOO_LARGE");
  }
  return sanitized;
};

const normalizeEnum = <T extends readonly string[]>(
  value: unknown,
  allowed: T,
  errorCode: string,
  fallback?: T[number],
): T[number] => {
  const normalized = cleanText(value || fallback, 80) as T[number];
  if (!allowed.includes(normalized)) throw new SecurityError(400, errorCode);
  return normalized;
};

const normalizeHash = (value: unknown, errorCode: string) => {
  const normalized = cleanText(value, 128).toLowerCase();
  if (!normalized) return null;
  if (!HASH_RE.test(normalized)) throw new SecurityError(400, errorCode);
  return normalized;
};

const hashIdentifier = (value: unknown, kind: "email" | "document") => {
  const normalized =
    kind === "email"
      ? cleanText(value, 320).toLowerCase()
      : cleanText(value, 120).toLowerCase().replace(/[\s.\-/]/g, "");
  if (!normalized) return null;
  return crypto.createHash("sha256").update(normalized).digest("hex");
};

const normalizeOptionalDate = (value: unknown, errorCode: string) => {
  const raw = cleanText(value, 80);
  if (!raw) return null;
  const date = new Date(raw);
  if (!Number.isFinite(date.getTime())) throw new SecurityError(400, errorCode);
  return date.toISOString();
};

const normalizeLimit = (value: unknown) => {
  const parsed = Number(value || DEFAULT_LIMIT);
  if (!Number.isFinite(parsed)) return DEFAULT_LIMIT;
  return Math.max(1, Math.min(MAX_LIMIT, Math.round(parsed)));
};

const EXPORT_PREVIEW_REQUEST_TYPES = new Set<LgpdRequestType>(["access_export", "portability"]);
const EXPORT_PREVIEW_STATUSES = new Set<LgpdRequestStatus>(["received", "reviewing", "approved"]);
const ANONYMIZATION_DRY_RUN_REQUEST_TYPES = new Set<LgpdRequestType>(["anonymization", "deletion"]);
const ANONYMIZATION_DRY_RUN_STATUSES = new Set<LgpdRequestStatus>(["received", "reviewing", "approved"]);
const LGPD_RETENTION_POLICY_VERSION = "lgpd-retention-report-v1";
const LGPD_CONSENT_DEFAULT_POLICY_VERSION = "v1";

const maskEmail = (value: unknown) => {
  const email = cleanText(value, 320);
  if (!email || !email.includes("@")) return email || null;
  const [local, domain] = email.split("@");
  return `${local.slice(0, 2) || "*"}***@${domain}`;
};

const maskPhone = (value: unknown) => {
  const phone = cleanText(value, 80);
  if (!phone) return null;
  const digits = phone.replace(/\D/g, "");
  if (digits.length <= 4) return "***";
  return `***${digits.slice(-4)}`;
};

const maskDocument = (value: unknown) => {
  const document = cleanText(value, 120);
  if (!document) return null;
  const compact = document.replace(/[^a-zA-Z0-9]/g, "");
  if (compact.length <= 4) return "***";
  return `${compact.slice(0, 2)}***${compact.slice(-2)}`;
};

const maskIdentifier = (value: unknown) => {
  const identifier = cleanText(value, 180);
  if (!identifier) return null;
  if (identifier.length <= 8) return "***";
  return `${identifier.slice(0, 4)}...${identifier.slice(-4)}`;
};

const toNumberOrNull = (value: unknown) => {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const toCount = (value: unknown) => {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
};

const EXPORT_SENSITIVE_METADATA_KEY_PATTERN =
  /(password|secret|token|access[_-]?token|refresh[_-]?token|authorization|cookie|session|service[_-]?token|webhook|api[_-]?key|credential|document|passport|cpf|cnpj|rg|fnrh|credit|card|pan|cvv|payload|raw|payment[_-]?url|receipt[_-]?url|url|link)/i;
const EXPORT_DOCUMENT_LIKE_PATTERN = /\b(?:\d[\s.\-/]*){9,14}\b/g;
const EXPORT_SECRET_LIKE_PATTERN = /(Bearer\s+[A-Za-z0-9._-]+|roomix_session=[^;\s]+|postgres(?:ql)?:\/\/\S+)/gi;
const EXPORT_DATABASE_URL_LIKE_PATTERN = new RegExp(`${["DATABASE", "URL"].join("[_\\s=-]*")}\\s*=\\s*\\S+`, "gi");

const scrubExportText = (value: unknown, max = 500) =>
  cleanText(value, max)
    .replace(EXPORT_DATABASE_URL_LIKE_PATTERN, "***")
    .replace(EXPORT_SECRET_LIKE_PATTERN, "***")
    .replace(EXPORT_DOCUMENT_LIKE_PATTERN, (match) => maskDocument(match) || "***");

const optionalExportText = (value: unknown, max = 500) => scrubExportText(value, max) || null;

const sanitizeExportValue = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map((item) => sanitizeExportValue(item));
  if (value && typeof value === "object") return sanitizeExportMetadata(value);
  if (typeof value === "string") return scrubExportText(value, 1000);
  return value;
};

const sanitizeExportMetadata = (value: unknown): Record<string, unknown> => {
  const metadata = sanitizeAuditDetails(value) || {};
  const sanitized: Record<string, unknown> = {};
  for (const [key, rawValue] of Object.entries(metadata)) {
    if (EXPORT_SENSITIVE_METADATA_KEY_PATTERN.test(key)) {
      sanitized[key] = "***";
      continue;
    }
    sanitized[key] = sanitizeExportValue(rawValue);
  }
  return sanitized;
};

const parseJsonArray = (value: string | unknown[] | null | undefined): unknown[] => {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const assertExportPreviewAllowed = (request: LgpdRequestRow) => {
  if (!EXPORT_PREVIEW_REQUEST_TYPES.has(request.request_type)) {
    throw new SecurityError(409, "LGPD_EXPORT_NOT_ALLOWED_FOR_REQUEST_TYPE");
  }
  if (!EXPORT_PREVIEW_STATUSES.has(request.status)) {
    throw new SecurityError(409, "LGPD_EXPORT_NOT_ALLOWED_FOR_STATUS");
  }
  if (!request.property_id) throw new SecurityError(400, "LGPD_EXPORT_PROPERTY_REQUIRED");
};

const assertAnonymizationDryRunAllowed = (request: LgpdRequestRow) => {
  if (!ANONYMIZATION_DRY_RUN_REQUEST_TYPES.has(request.request_type)) {
    throw new SecurityError(409, "LGPD_ANONYMIZATION_DRY_RUN_NOT_ALLOWED_FOR_REQUEST_TYPE");
  }
  if (!ANONYMIZATION_DRY_RUN_STATUSES.has(request.status)) {
    throw new SecurityError(409, "LGPD_ANONYMIZATION_DRY_RUN_NOT_ALLOWED_FOR_STATUS");
  }
  if (!request.property_id) throw new SecurityError(400, "LGPD_ANONYMIZATION_DRY_RUN_PROPERTY_REQUIRED");
};

const buildRetentionCategory = (input: {
  area: string;
  table: string;
  retentionPolicy: string;
  totalRecords: number;
  candidatesForFutureReview?: number;
  blockedFromAutoDeletion?: number;
  reason: string;
  risk: "low" | "medium" | "high";
}): LgpdRetentionReportCategory => ({
  area: input.area,
  table: input.table,
  retentionPolicy: input.retentionPolicy,
  totalRecords: input.totalRecords,
  candidatesForFutureReview: input.candidatesForFutureReview || 0,
  blockedFromAutoDeletion: input.blockedFromAutoDeletion || 0,
  reason: input.reason,
  risk: input.risk,
  actionMode: "report_only",
});

const summarizeRetentionReport = (
  categories: LgpdRetentionReportCategory[],
  warnings: string[],
): LgpdRetentionReport["summary"] => ({
  totalRecords: categories.reduce((total, category) => total + category.totalRecords, 0),
  candidatesForFutureReview: categories.reduce((total, category) => total + category.candidatesForFutureReview, 0),
  blockedFromAutoDeletion: categories.reduce((total, category) => total + category.blockedFromAutoDeletion, 0),
  categoryCount: categories.length,
  warningCount: warnings.length,
  actionMode: "report_only",
});

const summarizeExportPreview = (preview: Omit<LgpdExportPreview, "summary">): LgpdExportPreview["summary"] => ({
  reservationCount: preview.reservations.length,
  communicationCount:
    preview.communications.events.length +
    preview.communications.notifications.length +
    preview.communications.outbox.length,
  fnrhCount: preview.fnrh.reservationStatuses.length + preview.fnrh.submissionLogs.length,
  billingCount: preview.billing.invoices.length + preview.billing.paymentRecords.length,
  warningCount: preview.warnings.length,
});

type LgpdAnonymizationDryRunCounts = {
  guests: number;
  users: number;
  reservations: number;
  communicationEvents: number;
  communicationNotifications: number;
  communicationOutbox: number;
  fnrhReservationStatuses: number;
  fnrhSubmissionLogs: number;
  billingInvoices: number;
  paymentRecords: number;
  auditLogs: number;
};

const addDryRunAction = (
  actions: LgpdAnonymizationDryRunAction[],
  action: LgpdAnonymizationDryRunAction,
) => {
  if (action.count > 0 || action.action === "skip") actions.push(action);
};

const buildAnonymizationDryRunProposedActions = (
  counts: LgpdAnonymizationDryRunCounts,
  subjectType: LgpdSubjectType,
): LgpdAnonymizationDryRunAction[] => {
  const actions: LgpdAnonymizationDryRunAction[] = [];
  const add = (action: LgpdAnonymizationDryRunAction) => addDryRunAction(actions, action);

  add({
    table: "guests",
    field: "full_name",
    action: "mask",
    reason: "replace guest name with a stable anonymized marker in a future execution phase",
    count: counts.guests,
    risk: "medium",
  });
  add({
    table: "guests",
    field: "email",
    action: "redact",
    reason: "remove direct contact identifier while preserving guest row integrity",
    count: counts.guests,
    risk: "medium",
  });
  add({
    table: "guests",
    field: "phone",
    action: "redact",
    reason: "remove direct contact identifier while preserving guest row integrity",
    count: counts.guests,
    risk: "medium",
  });
  add({
    table: "guests",
    field: "document_number",
    action: "redact",
    reason: "remove full document value while preserving document presence/accounting review separately",
    count: counts.guests,
    risk: "high",
  });
  add({
    table: "guests",
    field: "notes",
    action: "redact",
    reason: "guest notes may contain free-text personal data",
    count: counts.guests,
    risk: "high",
  });
  add({
    table: "reservations",
    field: "notes",
    action: "redact",
    reason: "reservation notes can contain guest-facing free-text personal data",
    count: counts.reservations,
    risk: "medium",
  });
  add({
    table: "communication_outbox",
    field: "recipient_email",
    action: "redact",
    reason: "queued communication recipients are direct identifiers",
    count: counts.communicationOutbox,
    risk: "medium",
  });
  add({
    table: "communication_outbox",
    field: "recipient_phone",
    action: "redact",
    reason: "queued communication recipients are direct identifiers",
    count: counts.communicationOutbox,
    risk: "medium",
  });
  add({
    table: "communication_outbox",
    field: "subject",
    action: "redact",
    reason: "communication subject can contain guest personal data",
    count: counts.communicationOutbox,
    risk: "medium",
  });
  add({
    table: "communication_outbox",
    field: "body_rendered",
    action: "redact",
    reason: "rendered communication body can contain full guest personal data",
    count: counts.communicationOutbox,
    risk: "high",
  });
  add({
    table: "communication_notifications",
    field: "title_summary_metadata",
    action: "redact",
    reason: "notification text and metadata can contain guest personal data",
    count: counts.communicationNotifications,
    risk: "medium",
  });
  add({
    table: "communication_events",
    field: "metadata_json",
    action: "redact",
    reason: "communication event metadata can contain rendered or provider details",
    count: counts.communicationEvents,
    risk: "medium",
  });
  add({
    table: "users",
    field: "name",
    action: "mask",
    reason: "SaaS user name is a direct identifier when the request subject is a SaaS user",
    count: subjectType === "saas_user" ? counts.users : 0,
    risk: "medium",
  });
  add({
    table: "users",
    field: "email",
    action: "redact",
    reason: "SaaS user email is a direct identifier when the request subject is a SaaS user",
    count: subjectType === "saas_user" ? counts.users : 0,
    risk: "medium",
  });
  if (subjectType === "saas_user") {
    add({
      table: "users",
      field: "phone",
      action: "skip",
      reason: "current users schema has no phone column to anonymize",
      count: 0,
      risk: "low",
    });
  }

  return actions;
};

const buildAnonymizationDryRunBlockedActions = () => [
  {
    area: "reservations",
    reason: "reservation records preserve operational history and foreign-key relationships",
    legalOrOperationalNeed: "booking operation, accounting, dispute review, and fraud prevention",
  },
  {
    area: "financial_values",
    reason: "amounts, currencies, taxes, paid amounts, and payment status are not personal identifiers by themselves",
    legalOrOperationalNeed: "accounting, invoicing, tax, chargeback, and reconciliation obligations",
  },
  {
    area: "fnrh_protocols",
    reason: "FNRH statuses, protocols, hashes, and submission summaries must remain auditable",
    legalOrOperationalNeed: "legal lodging records and government/reporting compliance",
  },
  {
    area: "billing_invoices",
    reason: "invoices are retained as financial/legal records",
    legalOrOperationalNeed: "tax, accounting, contract, and collection obligations",
  },
  {
    area: "payment_records",
    reason: "payment ledger rows and provider references are retained without exposing raw provider payloads",
    legalOrOperationalNeed: "chargeback, antifraud, reconciliation, and audit obligations",
  },
  {
    area: "audit_logs",
    reason: "audit trail must remain immutable and payload-minimal",
    legalOrOperationalNeed: "security investigation, compliance evidence, and abuse prevention",
  },
  {
    area: "channel_manager_outbox",
    reason: "delivery/outbox history is retained as operational integration evidence",
    legalOrOperationalNeed: "availability/rate synchronization audit and provider dispute analysis",
  },
  {
    area: "technical_logs",
    reason: "technical logs are governed by separate retention and minimization controls",
    legalOrOperationalNeed: "security, incident response, reliability, and fraud prevention",
  },
];

const summarizeAnonymizationDryRun = (
  dryRun: Omit<LgpdAnonymizationDryRun, "summary">,
): LgpdAnonymizationDryRun["summary"] => ({
  proposedActionCount: dryRun.proposedActions.length,
  blockedActionCount: dryRun.blockedActions.length,
  impactedRecordCount: Object.values(dryRun.impactedRecords).reduce((total, count) => total + count, 0),
  warningCount: dryRun.warnings.length,
});

const buildAnonymizationDryRunPayload = (input: {
  context: AuthContext;
  requestRow: LgpdRequestRow;
  subjectGuestId: string | null;
  counts: LgpdAnonymizationDryRunCounts;
  warnings: string[];
  auditLogs: Record<string, unknown>[];
}): LgpdAnonymizationDryRun => {
  const { context, requestRow, subjectGuestId, counts, warnings, auditLogs } = input;
  const impactedRecords = {
    guests: counts.guests,
    reservations: counts.reservations,
    communications: counts.communicationEvents + counts.communicationNotifications + counts.communicationOutbox,
    fnrh: counts.fnrhReservationStatuses + counts.fnrhSubmissionLogs,
    billing: counts.billingInvoices,
    payments: counts.paymentRecords,
    auditLogs: counts.auditLogs,
  };
  const base: Omit<LgpdAnonymizationDryRun, "summary"> = {
    generatedAt: nowIso(),
    generatedBy: {
      userId: context.actorUserId || null,
      securityRole: context.securityRole || null,
    },
    request: {
      id: requestRow.id,
      propertyId: requestRow.property_id || null,
      requestType: requestRow.request_type,
      status: requestRow.status,
      requesterType: requestRow.requester_type,
      subjectType: requestRow.subject_type,
      subjectGuestId: requestRow.subject_guest_id || null,
      subjectUserId: requestRow.subject_user_id || null,
      subjectReservationId: requestRow.subject_reservation_id || null,
      subjectEmailHashPresent: Boolean(requestRow.subject_email_hash),
      subjectDocumentHashPresent: Boolean(requestRow.subject_document_hash),
      dueAt: toIsoString(requestRow.due_at),
      createdAt: toIsoString(requestRow.created_at) || nowIso(),
      updatedAt: toIsoString(requestRow.updated_at) || nowIso(),
    },
    subject: {
      type: requestRow.subject_type,
      directIdentifiers: {
        guestId: subjectGuestId,
        userId: requestRow.subject_user_id || null,
        reservationId: requestRow.subject_reservation_id || null,
      },
      hashOnly: Boolean(
        (requestRow.subject_email_hash || requestRow.subject_document_hash) &&
          !requestRow.subject_guest_id &&
          !requestRow.subject_user_id &&
          !requestRow.subject_reservation_id,
      ),
    },
    proposedActions: buildAnonymizationDryRunProposedActions(counts, requestRow.subject_type),
    blockedActions: buildAnonymizationDryRunBlockedActions(),
    impactedRecords,
    audit: {
      requestEvents: [],
      auditLogs,
    },
    warnings,
  };
  return {
    ...base,
    summary: summarizeAnonymizationDryRun(base),
  };
};

const assertSuperadmin = (context: AuthContext) => {
  if (context.securityRole !== "SUPER_ADMIN_ROOMIX") throw new SecurityError(403, "SUPERADMIN_REQUIRED");
};

const assertPropertyAccess = (context: AuthContext, propertyId: string) => {
  if (!propertyId) throw new SecurityError(400, "PROPERTY_REQUIRED");
  if (context.securityRole === "SUPER_ADMIN_ROOMIX" || context.canAccessAllProperties) return;
  if (!context.allowedPropertyIds.includes(propertyId)) throw new SecurityError(403, "PROPERTY_FORBIDDEN");
};

const fromRequestRow = (row: LgpdRequestRow): LgpdRequestRecord => ({
  id: row.id,
  tenantId: row.tenant_id,
  organizationId: row.organization_id,
  propertyId: row.property_id || null,
  requestType: row.request_type,
  status: row.status,
  requesterType: row.requester_type,
  requesterName: row.requester_name || null,
  requesterEmail: row.requester_email || null,
  requesterPhone: row.requester_phone || null,
  subjectType: row.subject_type,
  subjectGuestId: row.subject_guest_id || null,
  subjectUserId: row.subject_user_id || null,
  subjectReservationId: row.subject_reservation_id || null,
  subjectEmailHash: row.subject_email_hash || null,
  subjectDocumentHash: row.subject_document_hash || null,
  description: row.description || null,
  legalBasisNotes: row.legal_basis_notes || null,
  rejectionReason: row.rejection_reason || null,
  dueAt: toIsoString(row.due_at),
  completedAt: toIsoString(row.completed_at),
  createdByUserId: row.created_by_user_id || null,
  assignedToUserId: row.assigned_to_user_id || null,
  metadata: parseJsonRecord(row.metadata_json),
  createdAt: toIsoString(row.created_at) || nowIso(),
  updatedAt: toIsoString(row.updated_at) || nowIso(),
});

const fromEventRow = (row: LgpdRequestEventRow): LgpdRequestEventRecord => ({
  id: row.id,
  requestId: row.request_id,
  tenantId: row.tenant_id,
  organizationId: row.organization_id,
  propertyId: row.property_id || null,
  eventType: row.event_type,
  fromStatus: row.from_status || null,
  toStatus: row.to_status || null,
  actorUserId: row.actor_user_id || null,
  actorRole: row.actor_role || null,
  note: row.note || null,
  metadata: parseJsonRecord(row.metadata_json),
  createdAt: toIsoString(row.created_at) || nowIso(),
});

const mapPropertyExport = (row: Record<string, unknown> | undefined | null): LgpdExportPreview["propertyContext"] => ({
  id: row ? cleanText(row.id, 120) || null : null,
  name: row ? cleanText(row.name, 220) || null : null,
  code: row ? cleanText(row.code, 120) || null : null,
  timezone: row ? cleanText(row.timezone, 80) || null : null,
  currency: row ? cleanText(row.currency, 12) || null : null,
});

const mapGuestExport = (row: Record<string, unknown> | undefined | null) =>
  row
    ? {
        id: cleanText(row.id, 120),
        fullName: scrubExportText(row.full_name, 220),
        email: optionalText(row.email, 320),
        phone: optionalText(row.phone, 80),
        documentType: optionalText(row.document_type, 80),
        documentNumberMasked: maskDocument(row.document_number),
        documentPresent: Boolean(optionalText(row.document_number, 120)),
        country: optionalText(row.country, 80),
        notes: optionalExportText(row.notes, 1200),
        status: optionalText(row.status, 40),
        createdAt: toIsoString(row.created_at as string | Date | null),
        updatedAt: toIsoString(row.updated_at as string | Date | null),
      }
    : null;

const mapUserExport = (row: Record<string, unknown> | undefined | null) =>
  row
    ? {
        id: cleanText(row.id, 120),
        name: scrubExportText(row.name, 220),
        email: optionalText(row.email, 320),
        securityRole: optionalText(row.security_role, 80),
        status: optionalText(row.status, 40),
        createdAt: toIsoString(row.created_at as string | Date | null),
        updatedAt: toIsoString(row.updated_at as string | Date | null),
      }
    : null;

const mapReservationExport = (row: Record<string, unknown>) => ({
  id: cleanText(row.id, 120),
  guestId: optionalText(row.guest_id, 120),
  roomId: optionalText(row.room_id, 120),
  roomTypeId: optionalText(row.room_type_id, 120),
  reservationCode: optionalExportText(row.reservation_code, 120),
  checkInDate: optionalText(row.check_in_date, 40),
  checkOutDate: optionalText(row.check_out_date, 40),
  status: optionalText(row.status, 40),
  source: optionalText(row.source, 80),
  adults: toNumberOrNull(row.adults),
  children: toNumberOrNull(row.children),
  totalAmount: toNumberOrNull(row.total_amount),
  paidAmount: toNumberOrNull(row.paid_amount),
  paymentStatus: optionalText(row.payment_status, 80),
  paymentDueAt: toIsoString(row.payment_due_at as string | Date | null),
  paymentConfirmedAt: toIsoString(row.payment_confirmed_at as string | Date | null),
  manualPaymentMethod: optionalText(row.manual_payment_method, 80),
  manualPaymentReferenceMasked: maskIdentifier(row.manual_payment_reference),
  notes: optionalExportText(row.notes, 1200),
  createdAt: toIsoString(row.created_at as string | Date | null),
  updatedAt: toIsoString(row.updated_at as string | Date | null),
});

const mapCommunicationEventExport = (row: Record<string, unknown>) => ({
  id: cleanText(row.id, 120),
  reservationId: optionalText(row.reservation_id, 120),
  eventType: optionalText(row.event_type, 120),
  source: optionalText(row.source, 120),
  metadata: sanitizeExportMetadata(parseJsonRecord(row.metadata_json as string | Record<string, unknown> | null)),
  createdAt: toIsoString(row.created_at as string | Date | null),
});

const mapCommunicationNotificationExport = (row: Record<string, unknown>) => ({
  id: cleanText(row.id, 120),
  reservationId: optionalText(row.reservation_id, 120),
  eventType: optionalText(row.event_type, 120),
  source: optionalText(row.source, 120),
  title: optionalExportText(row.title, 220),
  summary: optionalExportText(row.summary, 800),
  recipientType: optionalText(row.recipient_type, 80),
  metadata: sanitizeExportMetadata(parseJsonRecord(row.metadata_json as string | Record<string, unknown> | null)),
  createdAt: toIsoString(row.created_at as string | Date | null),
});

const mapCommunicationOutboxExport = (row: Record<string, unknown>) => ({
  id: cleanText(row.id, 120),
  reservationId: optionalText(row.reservation_id, 120),
  eventType: optionalText(row.event_type, 120),
  channel: optionalText(row.channel, 80),
  recipientType: optionalText(row.recipient_type, 80),
  recipientEmailMasked: maskEmail(row.recipient_email),
  recipientPhoneMasked: maskPhone(row.recipient_phone),
  templateId: optionalText(row.template_id, 120),
  subject: optionalExportText(row.subject, 220),
  renderedContentIncluded: false,
  renderedContentCharacterCount: cleanText(row.body_rendered, 10000).length,
  status: optionalText(row.status, 80),
  scheduledAt: toIsoString(row.scheduled_at as string | Date | null),
  sentAt: toIsoString(row.sent_at as string | Date | null),
  failedReason: optionalExportText(row.failed_reason, 600),
  metadata: sanitizeExportMetadata(parseJsonRecord(row.metadata_json as string | Record<string, unknown> | null)),
  createdAt: toIsoString(row.created_at as string | Date | null),
  updatedAt: toIsoString(row.updated_at as string | Date | null),
});

const mapFnrhReservationStatusExport = (row: Record<string, unknown>) => ({
  id: cleanText(row.id, 120),
  reservationId: optionalText(row.reservation_id, 120),
  guestId: optionalText(row.guest_id, 120),
  status: optionalText(row.status, 80),
  fnrhExternalIdMasked: maskIdentifier(row.fnrh_external_id),
  protocolNumberMasked: maskIdentifier(row.protocol_number),
  lastPayloadHashPresent: Boolean(optionalText(row.last_payload_hash, 160)),
  lastErrorCode: optionalText(row.last_error_code, 120),
  lastErrorMessage: optionalExportText(row.last_error_message, 800),
  lastAttemptAt: toIsoString(row.last_attempt_at as string | Date | null),
  acceptedAt: toIsoString(row.accepted_at as string | Date | null),
  missingFields: parseJsonArray(row.missing_fields_json as string | unknown[] | null),
  createdAt: toIsoString(row.created_at as string | Date | null),
  updatedAt: toIsoString(row.updated_at as string | Date | null),
});

const mapFnrhSubmissionLogExport = (row: Record<string, unknown>) => ({
  id: cleanText(row.id, 120),
  reservationId: optionalText(row.reservation_id, 120),
  guestId: optionalText(row.guest_id, 120),
  action: optionalText(row.action, 80),
  status: optionalText(row.status, 80),
  environment: optionalText(row.environment, 80),
  requestSummary: sanitizeExportMetadata(parseJsonRecord(row.request_summary_json as string | Record<string, unknown> | null)),
  responseSummary: sanitizeExportMetadata(parseJsonRecord(row.response_summary_json as string | Record<string, unknown> | null)),
  errorCode: optionalText(row.error_code, 120),
  errorMessage: optionalExportText(row.error_message, 800),
  createdByUserId: optionalText(row.created_by_user_id, 120),
  createdAt: toIsoString(row.created_at as string | Date | null),
});

const mapPaymentRecordExport = (row: Record<string, unknown>) => ({
  id: cleanText(row.id, 120),
  reservationId: optionalText(row.reservation_id, 120),
  gatewayProvider: optionalText(row.gateway_provider, 80),
  type: optionalText(row.type, 80),
  status: optionalText(row.status, 80),
  amount: toNumberOrNull(row.amount),
  currency: optionalText(row.currency, 12),
  description: optionalExportText(row.description, 600),
  internalReferenceMasked: maskIdentifier(row.internal_reference),
  externalPaymentIdMasked: maskIdentifier(row.external_payment_id),
  externalOrderIdMasked: maskIdentifier(row.external_order_id),
  paymentMethod: optionalText(row.payment_method, 80),
  installments: toNumberOrNull(row.installments),
  rawProviderStatus: optionalText(row.raw_provider_status, 120),
  providerPayloadIncluded: false,
  hasPaymentUrl: Boolean(optionalText(row.payment_url, 1000)),
  hasReceiptUrl: Boolean(optionalText(row.receipt_url, 1000)),
  paidAt: toIsoString(row.paid_at as string | Date | null),
  expiresAt: toIsoString(row.expires_at as string | Date | null),
  createdAt: toIsoString(row.created_at as string | Date | null),
  updatedAt: toIsoString(row.updated_at as string | Date | null),
});

const mapBillingInvoiceExport = (row: Record<string, unknown>) => ({
  id: cleanText(row.id, 120),
  invoiceNumber: optionalText(row.invoice_number, 120),
  planName: optionalExportText(row.plan_name, 160),
  billingCycle: optionalText(row.billing_cycle, 40),
  amount: toNumberOrNull(row.amount),
  currency: optionalText(row.currency, 12),
  status: optionalText(row.status, 80),
  issuedAt: toIsoString(row.issued_at as string | Date | null),
  dueAt: toIsoString(row.due_at as string | Date | null),
  paidAt: toIsoString(row.paid_at as string | Date | null),
  externalReferenceMasked: maskIdentifier(row.external_reference),
  gatewayProvider: optionalText(row.gateway_provider, 80),
  externalInvoiceUrlIncluded: false,
  pdfUrlIncluded: false,
  metadata: sanitizeExportMetadata(parseJsonRecord(row.metadata_json as string | Record<string, unknown> | null)),
  createdAt: toIsoString(row.created_at as string | Date | null),
  updatedAt: toIsoString(row.updated_at as string | Date | null),
});

const mapAuditLogExport = (row: Record<string, unknown>) => ({
  id: cleanText(row.id, 120),
  actorUserId: optionalText(row.actor_user_id, 120),
  actorRole: optionalText(row.actor_role, 80),
  action: optionalText(row.action, 160),
  entityType: optionalText(row.entity_type, 120),
  entityId: optionalText(row.entity_id, 120),
  eventType: optionalText(row.event_type, 120),
  severity: optionalText(row.severity, 40),
  metadata: sanitizeExportMetadata(parseJsonRecord(row.metadata_json as string | Record<string, unknown> | null)),
  createdAt: toIsoString(row.created_at as string | Date | null),
});

const mapRequestEventExport = (event: LgpdRequestEventRecord): LgpdRequestEventRecord => ({
  ...event,
  note: optionalExportText(event.note, 1000),
  metadata: sanitizeExportMetadata(event.metadata),
});

const buildCreatePayload = (context: AuthContext, property: PropertyScopeRow, input: CreateLgpdRequestInput) => {
  const requestType = normalizeEnum(
    input.requestType ?? input.request_type,
    LGPD_REQUEST_TYPES,
    "LGPD_REQUEST_TYPE_INVALID",
  ) as LgpdRequestType;
  const requesterType = normalizeEnum(
    input.requesterType ?? input.requester_type,
    LGPD_REQUESTER_TYPES,
    "LGPD_REQUESTER_TYPE_INVALID",
  ) as LgpdRequesterType;
  const subjectType = normalizeEnum(
    input.subjectType ?? input.subject_type,
    LGPD_SUBJECT_TYPES,
    "LGPD_SUBJECT_TYPE_INVALID",
  ) as LgpdSubjectType;
  const subjectEmail =
    hashIdentifier(input.subjectEmail ?? input.subject_email, "email") ||
    normalizeHash(input.subjectEmailHash ?? input.subject_email_hash, "LGPD_SUBJECT_EMAIL_HASH_INVALID");
  const subjectDocument =
    hashIdentifier(input.subjectDocument ?? input.subject_document, "document") ||
    normalizeHash(input.subjectDocumentHash ?? input.subject_document_hash, "LGPD_SUBJECT_DOCUMENT_HASH_INVALID");

  return {
    id: `lgpd-request-${crypto.randomUUID()}`,
    tenantId: property.tenant_id,
    organizationId: property.organization_id,
    propertyId: property.id,
    requestType,
    status: "received" as LgpdRequestStatus,
    requesterType,
    requesterName: optionalText(input.requesterName ?? input.requester_name, 160),
    requesterEmail: optionalText(input.requesterEmail ?? input.requester_email, 320),
    requesterPhone: optionalText(input.requesterPhone ?? input.requester_phone, 80),
    subjectType,
    subjectGuestId: optionalText(input.subjectGuestId ?? input.subject_guest_id, 120),
    subjectUserId: optionalText(input.subjectUserId ?? input.subject_user_id, 120),
    subjectReservationId: optionalText(input.subjectReservationId ?? input.subject_reservation_id, 120),
    subjectEmailHash: subjectEmail,
    subjectDocumentHash: subjectDocument,
    description: optionalText(input.description, 2000),
    legalBasisNotes: optionalText(input.legalBasisNotes ?? input.legal_basis_notes, 2000),
    dueAt: normalizeOptionalDate(input.dueAt ?? input.due_at, "LGPD_DUE_AT_INVALID"),
    createdByUserId: context.actorUserId,
    assignedToUserId: optionalText(input.assignedToUserId ?? input.assigned_to_user_id, 120),
    metadata: sanitizeMetadata(input.metadata),
  };
};

const buildStatusPayload = (input: UpdateLgpdRequestStatusInput) => {
  const status = normalizeEnum(input.status, LGPD_REQUEST_STATUSES, "LGPD_STATUS_INVALID") as LgpdRequestStatus;
  return {
    status,
    note: optionalText(input.note, 1000),
    rejectionReason: optionalText(input.rejectionReason ?? input.rejection_reason, 1200),
    legalBasisNotes:
      input.legalBasisNotes === undefined && input.legal_basis_notes === undefined
        ? undefined
        : optionalText(input.legalBasisNotes ?? input.legal_basis_notes, 2000),
    assignedToUserId:
      input.assignedToUserId === undefined && input.assigned_to_user_id === undefined
        ? undefined
        : optionalText(input.assignedToUserId ?? input.assigned_to_user_id, 120),
    completedAt: status === "completed" ? nowIso() : null,
    eventType:
      status === "rejected" || status === "completed" || status === "canceled"
        ? (status as LgpdEventType)
        : ("status_changed" as LgpdEventType),
    metadata: sanitizeMetadata(input.metadata),
  };
};

const buildEventPayload = (input: AddLgpdRequestEventInput) => ({
  eventType: normalizeEnum(
    input.eventType ?? input.event_type,
    LGPD_EVENT_TYPES,
    "LGPD_EVENT_TYPE_INVALID",
    "event_added",
  ) as LgpdEventType,
  note: optionalText(input.note, 1000),
  metadata: sanitizeMetadata(input.metadata),
});

const consentEventTypeForStatus = (status: LgpdConsentStatus): LgpdConsentEventType =>
  status === "granted"
    ? "consent.granted"
    : status === "revoked"
      ? "consent.revoked"
      : status === "superseded"
        ? "consent.superseded"
        : "consent.updated";

const buildConsentCreatePayload = (context: AuthContext, property: PropertyScopeRow, input: CreateLgpdConsentInput) => {
  const status = normalizeEnum(
    input.status,
    LGPD_CONSENT_STATUSES,
    "LGPD_CONSENT_STATUS_INVALID",
    "granted",
  ) as LgpdConsentStatus;
  const subjectType = normalizeEnum(
    input.subjectType ?? input.subject_type,
    LGPD_CONSENT_SUBJECT_TYPES,
    "LGPD_CONSENT_SUBJECT_TYPE_INVALID",
    "guest",
  ) as LgpdConsentSubjectType;
  const subjectEmail =
    hashIdentifier(input.subjectEmail ?? input.subject_email, "email") ||
    normalizeHash(input.subjectEmailHash ?? input.subject_email_hash, "LGPD_CONSENT_SUBJECT_EMAIL_HASH_INVALID");
  const subjectDocument =
    hashIdentifier(input.subjectDocument ?? input.subject_document, "document") ||
    normalizeHash(input.subjectDocumentHash ?? input.subject_document_hash, "LGPD_CONSENT_SUBJECT_DOCUMENT_HASH_INVALID");
  const grantedAt = normalizeOptionalDate(input.grantedAt ?? input.granted_at, "LGPD_CONSENT_GRANTED_AT_INVALID");
  const revokedAt = normalizeOptionalDate(input.revokedAt ?? input.revoked_at, "LGPD_CONSENT_REVOKED_AT_INVALID");

  return {
    id: `lgpd-consent-${crypto.randomUUID()}`,
    tenantId: property.tenant_id,
    organizationId: property.organization_id,
    propertyId: property.id,
    subjectType,
    subjectGuestId: optionalText(input.subjectGuestId ?? input.subject_guest_id, 120),
    subjectUserId: optionalText(input.subjectUserId ?? input.subject_user_id, 120),
    subjectReservationId: optionalText(input.subjectReservationId ?? input.subject_reservation_id, 120),
    subjectEmailHash: subjectEmail,
    subjectDocumentHash: subjectDocument,
    consentPurpose: normalizeEnum(
      input.consentPurpose ?? input.consent_purpose,
      LGPD_CONSENT_PURPOSES,
      "LGPD_CONSENT_PURPOSE_INVALID",
    ) as LgpdConsentPurpose,
    status,
    source: normalizeEnum(input.source, LGPD_CONSENT_SOURCES, "LGPD_CONSENT_SOURCE_INVALID", "admin") as LgpdConsentSource,
    policyVersion: optionalText(input.policyVersion ?? input.policy_version, 120) || LGPD_CONSENT_DEFAULT_POLICY_VERSION,
    grantedAt: grantedAt || (status === "granted" ? nowIso() : null),
    revokedAt: revokedAt || (status === "revoked" ? nowIso() : null),
    expiresAt: normalizeOptionalDate(input.expiresAt ?? input.expires_at, "LGPD_CONSENT_EXPIRES_AT_INVALID"),
    createdByUserId: context.actorUserId,
    metadata: sanitizeMetadata(input.metadata),
  };
};

const buildConsentRevokePayload = (input: RevokeLgpdConsentInput = {}) => ({
  revokedAt: normalizeOptionalDate(input.revokedAt ?? input.revoked_at, "LGPD_CONSENT_REVOKED_AT_INVALID") || nowIso(),
  note: optionalText(input.note, 1000),
  metadata: sanitizeMetadata(input.metadata),
});

const fromConsentRow = (row: LgpdConsentRow): LgpdConsentRecord => ({
  id: row.id,
  tenantId: row.tenant_id,
  organizationId: row.organization_id,
  propertyId: row.property_id,
  subjectType: row.subject_type,
  subjectGuestId: row.subject_guest_id || null,
  subjectUserId: row.subject_user_id || null,
  subjectReservationId: row.subject_reservation_id || null,
  subjectEmailHashPresent: Boolean(row.subject_email_hash),
  subjectDocumentHashPresent: Boolean(row.subject_document_hash),
  consentPurpose: row.consent_purpose,
  status: row.status,
  source: row.source,
  policyVersion: row.policy_version,
  grantedAt: toIsoString(row.granted_at),
  revokedAt: toIsoString(row.revoked_at),
  expiresAt: toIsoString(row.expires_at),
  createdByUserId: row.created_by_user_id || null,
  metadata: sanitizeExportMetadata(parseJsonRecord(row.metadata_json)),
  createdAt: toIsoString(row.created_at) || nowIso(),
  updatedAt: toIsoString(row.updated_at) || nowIso(),
});

const fromConsentEventRow = (row: LgpdConsentEventRow): LgpdConsentEventRecord => ({
  id: row.id,
  consentId: row.consent_id,
  tenantId: row.tenant_id,
  organizationId: row.organization_id,
  propertyId: row.property_id,
  eventType: row.event_type,
  fromStatus: row.from_status || null,
  toStatus: row.to_status || null,
  actorUserId: row.actor_user_id || null,
  actorRole: row.actor_role || null,
  note: optionalExportText(row.note, 1000),
  metadata: sanitizeExportMetadata(parseJsonRecord(row.metadata_json)),
  createdAt: toIsoString(row.created_at) || nowIso(),
});

export const createSqliteLgpdRequestStore = (db: RoomixDatabase = openRoomixDatabase()): LgpdRequestStore => {
  const getProperty = (context: AuthContext, propertyId: string) => {
    assertPropertyAccess(context, propertyId);
    const row = db
      .prepare(
        `SELECT id, tenant_id, organization_id
         FROM properties
         WHERE id = ? AND tenant_id = ? AND status = 'active' AND deleted_at IS NULL
         LIMIT 1`,
      )
      .get(propertyId, context.tenantId) as PropertyScopeRow | undefined;
    if (!row) throw new SecurityError(404, "PROPERTY_NOT_FOUND");
    return row;
  };

  const assertSubjectScope = (property: PropertyScopeRow, payload: ReturnType<typeof buildCreatePayload>) => {
    if (payload.subjectGuestId) {
      const guest = db
        .prepare("SELECT id FROM guests WHERE id = ? AND tenant_id = ? AND property_id = ? AND deleted_at IS NULL LIMIT 1")
        .get(payload.subjectGuestId, property.tenant_id, property.id);
      if (!guest) throw new SecurityError(400, "LGPD_SUBJECT_GUEST_NOT_FOUND");
    }
    if (payload.subjectReservationId) {
      const reservation = db
        .prepare("SELECT id FROM reservations WHERE id = ? AND tenant_id = ? AND property_id = ? AND deleted_at IS NULL LIMIT 1")
        .get(payload.subjectReservationId, property.tenant_id, property.id);
      if (!reservation) throw new SecurityError(400, "LGPD_SUBJECT_RESERVATION_NOT_FOUND");
    }
    if (payload.subjectUserId) {
      assertScopedUser(property, payload.subjectUserId, "LGPD_SUBJECT_USER_NOT_FOUND");
    }
  };

  const assertConsentSubjectScope = (property: PropertyScopeRow, payload: ReturnType<typeof buildConsentCreatePayload>) => {
    if (payload.subjectGuestId) {
      const guest = db
        .prepare("SELECT id FROM guests WHERE id = ? AND tenant_id = ? AND property_id = ? AND deleted_at IS NULL LIMIT 1")
        .get(payload.subjectGuestId, property.tenant_id, property.id);
      if (!guest) throw new SecurityError(400, "LGPD_CONSENT_SUBJECT_GUEST_NOT_FOUND");
    }
    if (payload.subjectReservationId) {
      const reservation = db
        .prepare("SELECT id FROM reservations WHERE id = ? AND tenant_id = ? AND property_id = ? AND deleted_at IS NULL LIMIT 1")
        .get(payload.subjectReservationId, property.tenant_id, property.id);
      if (!reservation) throw new SecurityError(400, "LGPD_CONSENT_SUBJECT_RESERVATION_NOT_FOUND");
    }
    if (payload.subjectUserId) {
      assertScopedUser(property, payload.subjectUserId, "LGPD_CONSENT_SUBJECT_USER_NOT_FOUND");
    }
  };

  const assertScopedUser = (property: PropertyScopeRow, userId: string | null | undefined, errorCode: string) => {
    if (!userId) return;
    const user = db
      .prepare(
        `SELECT u.id
         FROM users u
         LEFT JOIN user_property_access upa
           ON upa.user_id = u.id AND upa.property_id = ? AND upa.status = 'active' AND upa.deleted_at IS NULL
         WHERE u.id = ? AND u.tenant_id = ? AND u.deleted_at IS NULL
           AND (upa.id IS NOT NULL OR u.security_role = 'SUPER_ADMIN_ROOMIX')
         LIMIT 1`,
      )
      .get(property.id, userId, property.tenant_id);
    if (!user) throw new SecurityError(400, errorCode);
  };

  const listEvents = (requestId: string) =>
    (db
      .prepare("SELECT * FROM lgpd_request_events WHERE request_id = ? ORDER BY created_at ASC")
      .all(requestId) as LgpdRequestEventRow[]).map(fromEventRow);

  const listConsentEvents = (consentId: string) =>
    (db
      .prepare("SELECT * FROM lgpd_consent_events WHERE consent_id = ? ORDER BY created_at ASC")
      .all(consentId) as LgpdConsentEventRow[]).map(fromConsentEventRow);

  const getPropertyRequest = (context: AuthContext, propertyId: string, requestId: string) => {
    getProperty(context, propertyId);
    const row = db
      .prepare(
        `SELECT *
         FROM lgpd_requests
         WHERE id = ? AND tenant_id = ? AND property_id = ? AND deleted_at IS NULL
         LIMIT 1`,
      )
      .get(requestId, context.tenantId, propertyId) as LgpdRequestRow | undefined;
    if (!row) throw new SecurityError(404, "LGPD_REQUEST_NOT_FOUND");
    return row;
  };

  const getPlatformRequestRow = (context: AuthContext, requestId: string) => {
    assertSuperadmin(context);
    const row = db
      .prepare("SELECT * FROM lgpd_requests WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL LIMIT 1")
      .get(requestId, context.tenantId) as LgpdRequestRow | undefined;
    if (!row) throw new SecurityError(404, "LGPD_REQUEST_NOT_FOUND");
    return row;
  };

  const getPropertyConsent = (context: AuthContext, propertyId: string, consentId: string) => {
    getProperty(context, propertyId);
    const row = db
      .prepare(
        `SELECT *
         FROM lgpd_consents
         WHERE id = ? AND tenant_id = ? AND property_id = ? AND deleted_at IS NULL
         LIMIT 1`,
      )
      .get(consentId, context.tenantId, propertyId) as LgpdConsentRow | undefined;
    if (!row) throw new SecurityError(404, "LGPD_CONSENT_NOT_FOUND");
    return row;
  };

  const addEvent = (
    request: Pick<LgpdRequestRow, "id" | "tenant_id" | "organization_id" | "property_id" | "status">,
    context: AuthContext,
    input: {
      eventType: LgpdEventType;
      fromStatus?: LgpdRequestStatus | null;
      toStatus?: LgpdRequestStatus | null;
      note?: string | null;
      metadata?: Record<string, unknown>;
    },
  ) => {
    const id = `lgpd-event-${crypto.randomUUID()}`;
    db.prepare(
      `INSERT INTO lgpd_request_events (
        id, request_id, tenant_id, organization_id, property_id, event_type, from_status, to_status,
        actor_user_id, actor_role, note, metadata_json, created_at
      )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      request.id,
      request.tenant_id,
      request.organization_id,
      request.property_id,
      input.eventType,
      input.fromStatus || null,
      input.toStatus || null,
      context.actorUserId,
      context.securityRole,
      input.note || null,
      JSON.stringify(input.metadata || {}),
      nowIso(),
    );
  };

  const addConsentEvent = (
    consent: Pick<LgpdConsentRow, "id" | "tenant_id" | "organization_id" | "property_id" | "status">,
    context: AuthContext,
    input: {
      eventType: LgpdConsentEventType;
      fromStatus?: LgpdConsentStatus | null;
      toStatus?: LgpdConsentStatus | null;
      note?: string | null;
      metadata?: Record<string, unknown>;
    },
  ) => {
    db.prepare(
      `INSERT INTO lgpd_consent_events (
        id, consent_id, tenant_id, organization_id, property_id, event_type, from_status, to_status,
        actor_user_id, actor_role, note, metadata_json, created_at
      )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      `lgpd-consent-event-${crypto.randomUUID()}`,
      consent.id,
      consent.tenant_id,
      consent.organization_id,
      consent.property_id,
      input.eventType,
      input.fromStatus || null,
      input.toStatus || null,
      context.actorUserId,
      context.securityRole,
      input.note || null,
      JSON.stringify(input.metadata || {}),
      nowIso(),
    );
  };

  const countRows = (sql: string, params: Array<string | number | bigint | null> = []) =>
    toCount((db.prepare(sql).get(...params) as { count?: number | string | bigint } | undefined)?.count);

  const countScopedTable = (context: AuthContext, property: PropertyScopeRow | null, table: string, activeOnly = false) => {
    const deletedClause = activeOnly ? " AND deleted_at IS NULL" : "";
    if (property) {
      return countRows(
        `SELECT COUNT(*) AS count FROM ${table}
         WHERE tenant_id = ? AND organization_id = ? AND property_id = ?${deletedClause}`,
        [property.tenant_id, property.organization_id, property.id],
      );
    }
    return countRows(`SELECT COUNT(*) AS count FROM ${table} WHERE tenant_id = ?${deletedClause}`, [context.tenantId]);
  };

  const buildRetentionReport = (context: AuthContext, property: PropertyScopeRow | null): LgpdRetentionReport => {
    const warnings = [
      "retention_report_is_report_only",
      "auth_login_throttles_count_omitted_because_table_is_not_tenant_scoped",
    ];
    const propertyId = property?.id || null;
    const authSessionsTotal = property
      ? countRows(
          `SELECT COUNT(DISTINCT s.id) AS count
           FROM auth_sessions s
           JOIN user_property_access upa
             ON upa.user_id = s.user_id AND upa.property_id = ? AND upa.status = 'active' AND upa.deleted_at IS NULL
           WHERE s.tenant_id = ?`,
          [property.id, property.tenant_id],
        )
      : countRows("SELECT COUNT(*) AS count FROM auth_sessions WHERE tenant_id = ?", [context.tenantId]);
    const authSessionsCandidates = property
      ? countRows(
          `SELECT COUNT(DISTINCT s.id) AS count
           FROM auth_sessions s
           JOIN user_property_access upa
             ON upa.user_id = s.user_id AND upa.property_id = ? AND upa.status = 'active' AND upa.deleted_at IS NULL
           WHERE s.tenant_id = ? AND (s.revoked_at IS NOT NULL OR s.expires_at < CURRENT_TIMESTAMP)`,
          [property.id, property.tenant_id],
        )
      : countRows(
          "SELECT COUNT(*) AS count FROM auth_sessions WHERE tenant_id = ? AND (revoked_at IS NOT NULL OR expires_at < CURRENT_TIMESTAMP)",
          [context.tenantId],
        );
    const authMfaTotal = property
      ? countRows(
          `SELECT COUNT(DISTINCT m.id) AS count
           FROM auth_mfa_challenges m
           JOIN user_property_access upa
             ON upa.user_id = m.user_id AND upa.property_id = ? AND upa.status = 'active' AND upa.deleted_at IS NULL
           WHERE m.tenant_id = ?`,
          [property.id, property.tenant_id],
        )
      : countRows("SELECT COUNT(*) AS count FROM auth_mfa_challenges WHERE tenant_id = ?", [context.tenantId]);
    const authMfaCandidates = property
      ? countRows(
          `SELECT COUNT(DISTINCT m.id) AS count
           FROM auth_mfa_challenges m
           JOIN user_property_access upa
             ON upa.user_id = m.user_id AND upa.property_id = ? AND upa.status = 'active' AND upa.deleted_at IS NULL
           WHERE m.tenant_id = ? AND (m.status IN ('failed', 'expired', 'cancelled') OR m.expires_at < CURRENT_TIMESTAMP)`,
          [property.id, property.tenant_id],
        )
      : countRows(
          `SELECT COUNT(*) AS count
           FROM auth_mfa_challenges
           WHERE tenant_id = ? AND (status IN ('failed', 'expired', 'cancelled') OR expires_at < CURRENT_TIMESTAMP)`,
          [context.tenantId],
        );

    const guestsTotal = countScopedTable(context, property, "guests", true);
    const reservationsTotal = countScopedTable(context, property, "reservations", true);
    const auditLogsTotal = countScopedTable(context, property, "audit_logs");
    const communicationOutboxTotal = countScopedTable(context, property, "communication_outbox");
    const communicationEventsTotal = countScopedTable(context, property, "communication_events");
    const communicationNotificationsTotal = countScopedTable(context, property, "communication_notifications");
    const fnrhStatusTotal = countScopedTable(context, property, "fnrh_reservation_status");
    const fnrhLogsTotal = countScopedTable(context, property, "fnrh_submission_logs");
    const billingInvoicesTotal = countScopedTable(context, property, "billing_invoices", true);
    const paymentRecordsTotal = countScopedTable(context, property, "payment_records");
    const channelOutboxTotal = countScopedTable(context, property, "channel_manager_outbox_events");
    const lgpdRequestsTotal = countScopedTable(context, property, "lgpd_requests", true);
    const lgpdRequestEventsTotal = countScopedTable(context, property, "lgpd_request_events");

    const categories = [
      buildRetentionCategory({
        area: "authentication",
        table: "auth_sessions",
        retentionPolicy: "Review revoked or expired sessions for future security-log minimization.",
        totalRecords: authSessionsTotal,
        candidatesForFutureReview: authSessionsCandidates,
        reason: "session hashes are technical security artifacts; this report only counts scoped rows",
        risk: "medium",
      }),
      buildRetentionCategory({
        area: "authentication",
        table: "auth_login_throttles",
        retentionPolicy: "Platform-level security throttle counters require separate tenant-scoping review.",
        totalRecords: 0,
        reason: "table does not carry tenant_id/property_id, so counts are intentionally omitted from scoped reports",
        risk: "medium",
      }),
      buildRetentionCategory({
        area: "authentication",
        table: "auth_mfa_challenges",
        retentionPolicy: "Review expired or failed MFA challenges for future minimization.",
        totalRecords: authMfaTotal,
        candidatesForFutureReview: authMfaCandidates,
        reason: "challenge hashes are technical security artifacts and remain report-only",
        risk: "medium",
      }),
      buildRetentionCategory({
        area: "audit",
        table: "audit_logs",
        retentionPolicy: "Preserve audit trail for compliance, incident response, and abuse investigation.",
        totalRecords: auditLogsTotal,
        blockedFromAutoDeletion: auditLogsTotal,
        reason: "audit logs must not be automatically deleted by LGPD retention report",
        risk: "high",
      }),
      buildRetentionCategory({
        area: "operations",
        table: "reservations",
        retentionPolicy: "Preserve reservation records as operational and accounting evidence.",
        totalRecords: reservationsTotal,
        blockedFromAutoDeletion: reservationsTotal,
        reason: "reservations preserve dates, financial values, and foreign-key integrity",
        risk: "high",
      }),
      buildRetentionCategory({
        area: "guests",
        table: "guests",
        retentionPolicy: "Review guest identifiers for future approved anonymization, preserving row integrity.",
        totalRecords: guestsTotal,
        candidatesForFutureReview: guestsTotal,
        reason: "guest PII may be eligible for future redaction only after human/legal review",
        risk: "high",
      }),
      buildRetentionCategory({
        area: "communications",
        table: "communication_outbox",
        retentionPolicy: "Review rendered communication bodies and recipient fields for future redaction.",
        totalRecords: communicationOutboxTotal,
        candidatesForFutureReview: communicationOutboxTotal,
        reason: "outbox rows may contain guest-facing PII but are not changed by this report",
        risk: "high",
      }),
      buildRetentionCategory({
        area: "communications",
        table: "communication_events",
        retentionPolicy: "Review event metadata for future minimization without losing operational evidence.",
        totalRecords: communicationEventsTotal,
        candidatesForFutureReview: communicationEventsTotal,
        reason: "event metadata can contain contextual personal data",
        risk: "medium",
      }),
      buildRetentionCategory({
        area: "communications",
        table: "communication_notifications",
        retentionPolicy: "Review notification title, summary, and metadata for future minimization.",
        totalRecords: communicationNotificationsTotal,
        candidatesForFutureReview: communicationNotificationsTotal,
        reason: "notification text can include personal context",
        risk: "medium",
      }),
      buildRetentionCategory({
        area: "fnrh",
        table: "fnrh_reservation_status",
        retentionPolicy: "Preserve FNRH status/protocol evidence for legal lodging compliance.",
        totalRecords: fnrhStatusTotal,
        blockedFromAutoDeletion: fnrhStatusTotal,
        reason: "FNRH records support legal compliance and must not be auto-deleted",
        risk: "high",
      }),
      buildRetentionCategory({
        area: "fnrh",
        table: "fnrh_submission_logs",
        retentionPolicy: "Preserve submission summaries and protocol evidence; never expose raw payloads.",
        totalRecords: fnrhLogsTotal,
        blockedFromAutoDeletion: fnrhLogsTotal,
        reason: "submission logs support compliance, dispute review, and operational audit",
        risk: "high",
      }),
      buildRetentionCategory({
        area: "billing",
        table: "billing_invoices",
        retentionPolicy: "Preserve invoice records for tax, accounting, collection, and contract obligations.",
        totalRecords: billingInvoicesTotal,
        blockedFromAutoDeletion: billingInvoicesTotal,
        reason: "billing invoices must not be automatically deleted",
        risk: "high",
      }),
      buildRetentionCategory({
        area: "payments",
        table: "payment_records",
        retentionPolicy: "Preserve payment ledger rows for reconciliation, antifraud, and chargeback obligations.",
        totalRecords: paymentRecordsTotal,
        blockedFromAutoDeletion: paymentRecordsTotal,
        reason: "payment records must remain auditable and raw gateway payloads are not returned",
        risk: "high",
      }),
      buildRetentionCategory({
        area: "integrations",
        table: "channel_manager_outbox_events",
        retentionPolicy: "Preserve outbox delivery evidence for integration dispute and retry analysis.",
        totalRecords: channelOutboxTotal,
        blockedFromAutoDeletion: channelOutboxTotal,
        reason: "channel manager outbox is operational evidence and remains report-only",
        risk: "medium",
      }),
      buildRetentionCategory({
        area: "lgpd",
        table: "lgpd_requests",
        retentionPolicy: "Preserve LGPD request records as compliance evidence.",
        totalRecords: lgpdRequestsTotal,
        blockedFromAutoDeletion: lgpdRequestsTotal,
        reason: "LGPD request history must remain auditable",
        risk: "high",
      }),
      buildRetentionCategory({
        area: "lgpd",
        table: "lgpd_request_events",
        retentionPolicy: "Preserve immutable LGPD request event history.",
        totalRecords: lgpdRequestEventsTotal,
        blockedFromAutoDeletion: lgpdRequestEventsTotal,
        reason: "LGPD event timeline must remain auditable",
        risk: "high",
      }),
    ];

    return {
      generatedAt: nowIso(),
      propertyId,
      policyVersion: LGPD_RETENTION_POLICY_VERSION,
      summary: summarizeRetentionReport(categories, warnings),
      categories,
      warnings,
    };
  };

  const allByReservationIds = (sqlPrefix: string, params: string[], reservationIds: string[]) => {
    if (!reservationIds.length) return [];
    const placeholders = reservationIds.map(() => "?").join(", ");
    return db.prepare(`${sqlPrefix} (${placeholders})`).all(...params, ...reservationIds) as Record<string, unknown>[];
  };

  const countByReservationIds = (sqlPrefix: string, params: string[], reservationIds: string[]) => {
    if (!reservationIds.length) return 0;
    const placeholders = reservationIds.map(() => "?").join(", ");
    const row = db.prepare(`${sqlPrefix} (${placeholders})`).get(...params, ...reservationIds) as
      | { count?: number | string | bigint }
      | undefined;
    return toCount(row?.count);
  };

  const buildExportPreview = (context: AuthContext, requestRow: LgpdRequestRow): LgpdExportPreview => {
    assertExportPreviewAllowed(requestRow);
    const propertyId = requestRow.property_id || "";
    const property = db
      .prepare(
        `SELECT id, name, code, timezone, currency
         FROM properties
         WHERE id = ? AND tenant_id = ? AND organization_id = ? AND deleted_at IS NULL
         LIMIT 1`,
      )
      .get(propertyId, requestRow.tenant_id, requestRow.organization_id) as Record<string, unknown> | undefined;
    if (!property) throw new SecurityError(404, "PROPERTY_NOT_FOUND");

    const warnings: string[] = [];
    if ((requestRow.subject_email_hash || requestRow.subject_document_hash) && !requestRow.subject_guest_id && !requestRow.subject_user_id && !requestRow.subject_reservation_id) {
      warnings.push("subject_hash_only_requires_manual_review");
    }

    const reservationRowsById = new Map<string, Record<string, unknown>>();
    const addReservationRows = (rows: Record<string, unknown>[]) => {
      for (const row of rows) reservationRowsById.set(cleanText(row.id, 120), row);
    };

    let subjectGuestId = requestRow.subject_guest_id || null;
    if (requestRow.subject_reservation_id) {
      const reservation = db
        .prepare(
          `SELECT *
           FROM reservations
           WHERE id = ? AND tenant_id = ? AND property_id = ? AND deleted_at IS NULL
           LIMIT 1`,
        )
        .get(requestRow.subject_reservation_id, requestRow.tenant_id, propertyId) as Record<string, unknown> | undefined;
      if (reservation) {
        addReservationRows([reservation]);
        subjectGuestId ||= optionalText(reservation.guest_id, 120);
      } else {
        warnings.push("subject_reservation_not_found_in_scope");
      }
    }

    if (subjectGuestId) {
      const rows = db
        .prepare(
          `SELECT *
           FROM reservations
           WHERE guest_id = ? AND tenant_id = ? AND property_id = ? AND deleted_at IS NULL
           ORDER BY check_in_date DESC, created_at DESC
           LIMIT 100`,
        )
        .all(subjectGuestId, requestRow.tenant_id, propertyId) as Record<string, unknown>[];
      addReservationRows(rows);
    }

    const reservationRows = [...reservationRowsById.values()];
    const reservationIds = reservationRows.map((row) => cleanText(row.id, 120)).filter(Boolean);
    const guestFromReservation = reservationRows.find((row) => optionalText(row.guest_id, 120))?.guest_id;
    subjectGuestId ||= optionalText(guestFromReservation, 120);

    const guestRow = subjectGuestId
      ? (db
          .prepare(
            `SELECT *
             FROM guests
             WHERE id = ? AND tenant_id = ? AND property_id = ? AND deleted_at IS NULL
             LIMIT 1`,
          )
          .get(subjectGuestId, requestRow.tenant_id, propertyId) as Record<string, unknown> | undefined)
      : undefined;
    if (requestRow.subject_type === "guest" && !guestRow) warnings.push("subject_guest_not_found_in_scope");

    const userRow = requestRow.subject_user_id
      ? (db
          .prepare(
            `SELECT u.id, u.name, u.email, u.security_role, u.status, u.created_at, u.updated_at
             FROM users u
             LEFT JOIN user_property_access upa
               ON upa.user_id = u.id AND upa.property_id = ? AND upa.status = 'active' AND upa.deleted_at IS NULL
             WHERE u.id = ? AND u.tenant_id = ? AND u.deleted_at IS NULL
               AND (upa.id IS NOT NULL OR u.security_role = 'SUPER_ADMIN_ROOMIX')
             LIMIT 1`,
          )
          .get(propertyId, requestRow.subject_user_id, requestRow.tenant_id) as Record<string, unknown> | undefined)
      : undefined;
    if (requestRow.subject_type === "saas_user" && !userRow) warnings.push("subject_user_not_found_in_scope");

    const communicationEvents = allByReservationIds(
      `SELECT *
       FROM communication_events
       WHERE tenant_id = ?
         AND organization_id = ?
         AND property_id = ?
         AND reservation_id IN`,
      [requestRow.tenant_id, requestRow.organization_id, propertyId],
      reservationIds,
    ).map(mapCommunicationEventExport);

    const communicationNotifications = allByReservationIds(
      `SELECT *
       FROM communication_notifications
       WHERE tenant_id = ?
         AND organization_id = ?
         AND property_id = ?
         AND reservation_id IN`,
      [requestRow.tenant_id, requestRow.organization_id, propertyId],
      reservationIds,
    ).map(mapCommunicationNotificationExport);

    const communicationOutbox = allByReservationIds(
      `SELECT *
       FROM communication_outbox
       WHERE tenant_id = ?
         AND organization_id = ?
         AND property_id = ?
         AND recipient_type = 'guest'
         AND reservation_id IN`,
      [requestRow.tenant_id, requestRow.organization_id, propertyId],
      reservationIds,
    ).map(mapCommunicationOutboxExport);

    const fnrhStatuses = allByReservationIds(
      `SELECT *
       FROM fnrh_reservation_status
       WHERE tenant_id = ?
         AND organization_id = ?
         AND property_id = ?
         AND reservation_id IN`,
      [requestRow.tenant_id, requestRow.organization_id, propertyId],
      reservationIds,
    ).map(mapFnrhReservationStatusExport);

    const fnrhLogs = allByReservationIds(
      `SELECT *
       FROM fnrh_submission_logs
       WHERE tenant_id = ?
         AND organization_id = ?
         AND property_id = ?
         AND reservation_id IN`,
      [requestRow.tenant_id, requestRow.organization_id, propertyId],
      reservationIds,
    ).map(mapFnrhSubmissionLogExport);

    const paymentRecords = allByReservationIds(
      `SELECT *
       FROM payment_records
       WHERE tenant_id = ?
         AND organization_id = ?
         AND property_id = ?
         AND reservation_id IN`,
      [requestRow.tenant_id, requestRow.organization_id, propertyId],
      reservationIds,
    ).map(mapPaymentRecordExport);

    const invoices =
      requestRow.subject_type === "property" || requestRow.subject_user_id
        ? ((db
            .prepare(
              `SELECT *
               FROM billing_invoices
               WHERE tenant_id = ? AND organization_id = ? AND property_id = ? AND deleted_at IS NULL
               ORDER BY due_at DESC, created_at DESC
               LIMIT 50`,
            )
            .all(requestRow.tenant_id, requestRow.organization_id, propertyId) as Record<string, unknown>[])
            .map(mapBillingInvoiceExport))
        : [];

    const auditLogs = (db
      .prepare(
        `SELECT id, actor_user_id, actor_role, action, entity_type, entity_id, event_type, severity, metadata_json, created_at
         FROM audit_logs
         WHERE tenant_id = ? AND property_id = ? AND entity_type = 'lgpd_request' AND entity_id = ?
         ORDER BY created_at DESC
         LIMIT 50`,
      )
      .all(requestRow.tenant_id, propertyId, requestRow.id) as Record<string, unknown>[]).map(mapAuditLogExport);

    const base: Omit<LgpdExportPreview, "summary"> = {
      generatedAt: nowIso(),
      generatedBy: {
        userId: context.actorUserId || null,
        securityRole: context.securityRole || null,
      },
      request: {
        id: requestRow.id,
        propertyId,
        requestType: requestRow.request_type,
        status: requestRow.status,
        requesterType: requestRow.requester_type,
        requesterName: requestRow.requester_name || null,
        requesterEmail: requestRow.requester_email || null,
        requesterPhone: requestRow.requester_phone || null,
        subjectType: requestRow.subject_type,
        subjectGuestId: requestRow.subject_guest_id || null,
        subjectUserId: requestRow.subject_user_id || null,
        subjectReservationId: requestRow.subject_reservation_id || null,
        subjectEmailHashPresent: Boolean(requestRow.subject_email_hash),
        subjectDocumentHashPresent: Boolean(requestRow.subject_document_hash),
        dueAt: toIsoString(requestRow.due_at),
        createdAt: toIsoString(requestRow.created_at) || nowIso(),
        updatedAt: toIsoString(requestRow.updated_at) || nowIso(),
      },
      subject: {
        type: requestRow.subject_type,
        directIdentifiers: {
          guestId: subjectGuestId,
          userId: requestRow.subject_user_id || null,
          reservationId: requestRow.subject_reservation_id || null,
        },
      },
      propertyContext: mapPropertyExport(property),
      guestProfile: mapGuestExport(guestRow),
      saasUser: mapUserExport(userRow),
      reservations: reservationRows.map(mapReservationExport),
      communications: {
        events: communicationEvents,
        notifications: communicationNotifications,
        outbox: communicationOutbox,
      },
      fnrh: {
        reservationStatuses: fnrhStatuses,
        submissionLogs: fnrhLogs,
      },
      billing: {
        invoices,
        paymentRecords,
      },
      audit: {
        requestEvents: [],
        auditLogs,
      },
      warnings,
    };
    const summary = summarizeExportPreview(base);
    addEvent(requestRow, context, {
      eventType: "export_preview_generated",
      fromStatus: requestRow.status,
      toStatus: requestRow.status,
      metadata: {
        requestType: requestRow.request_type,
        subjectType: requestRow.subject_type,
        summary,
      },
    });
    return {
      ...base,
      summary,
      audit: {
        ...base.audit,
        requestEvents: listEvents(requestRow.id).map(mapRequestEventExport),
      },
    };
  };

  const buildAnonymizationDryRun = (context: AuthContext, requestRow: LgpdRequestRow): LgpdAnonymizationDryRun => {
    assertAnonymizationDryRunAllowed(requestRow);
    const propertyId = requestRow.property_id || "";
    const property = db
      .prepare(
        `SELECT id
         FROM properties
         WHERE id = ? AND tenant_id = ? AND organization_id = ? AND deleted_at IS NULL
         LIMIT 1`,
      )
      .get(propertyId, requestRow.tenant_id, requestRow.organization_id) as Record<string, unknown> | undefined;
    if (!property) throw new SecurityError(404, "PROPERTY_NOT_FOUND");

    const warnings: string[] = [];
    if ((requestRow.subject_email_hash || requestRow.subject_document_hash) && !requestRow.subject_guest_id && !requestRow.subject_user_id && !requestRow.subject_reservation_id) {
      warnings.push("subject_hash_only_requires_manual_review");
    }

    const reservationRowsById = new Map<string, Record<string, unknown>>();
    const addReservationRows = (rows: Record<string, unknown>[]) => {
      for (const row of rows) reservationRowsById.set(cleanText(row.id, 120), row);
    };

    let subjectGuestId = requestRow.subject_guest_id || null;
    if (requestRow.subject_reservation_id) {
      const reservation = db
        .prepare(
          `SELECT id, guest_id
           FROM reservations
           WHERE id = ? AND tenant_id = ? AND property_id = ? AND deleted_at IS NULL
           LIMIT 1`,
        )
        .get(requestRow.subject_reservation_id, requestRow.tenant_id, propertyId) as Record<string, unknown> | undefined;
      if (reservation) {
        addReservationRows([reservation]);
        subjectGuestId ||= optionalText(reservation.guest_id, 120);
      } else {
        warnings.push("subject_reservation_not_found_in_scope");
      }
    }

    if (subjectGuestId) {
      const rows = db
        .prepare(
          `SELECT id, guest_id
           FROM reservations
           WHERE guest_id = ? AND tenant_id = ? AND property_id = ? AND deleted_at IS NULL
           ORDER BY check_in_date DESC, created_at DESC
           LIMIT 100`,
        )
        .all(subjectGuestId, requestRow.tenant_id, propertyId) as Record<string, unknown>[];
      addReservationRows(rows);
    }

    const reservationRows = [...reservationRowsById.values()];
    const reservationIds = reservationRows.map((row) => cleanText(row.id, 120)).filter(Boolean);
    const guestFromReservation = reservationRows.find((row) => optionalText(row.guest_id, 120))?.guest_id;
    subjectGuestId ||= optionalText(guestFromReservation, 120);

    const guestRow = subjectGuestId
      ? (db
          .prepare(
            `SELECT id
             FROM guests
             WHERE id = ? AND tenant_id = ? AND property_id = ? AND deleted_at IS NULL
             LIMIT 1`,
          )
          .get(subjectGuestId, requestRow.tenant_id, propertyId) as Record<string, unknown> | undefined)
      : undefined;
    if (requestRow.subject_type === "guest" && !guestRow) warnings.push("subject_guest_not_found_in_scope");

    const userRow = requestRow.subject_user_id
      ? (db
          .prepare(
            `SELECT u.id
             FROM users u
             LEFT JOIN user_property_access upa
               ON upa.user_id = u.id AND upa.property_id = ? AND upa.status = 'active' AND upa.deleted_at IS NULL
             WHERE u.id = ? AND u.tenant_id = ? AND u.deleted_at IS NULL
               AND (upa.id IS NOT NULL OR u.security_role = 'SUPER_ADMIN_ROOMIX')
             LIMIT 1`,
          )
          .get(propertyId, requestRow.subject_user_id, requestRow.tenant_id) as Record<string, unknown> | undefined)
      : undefined;
    if (requestRow.subject_type === "saas_user" && !userRow) warnings.push("subject_user_not_found_in_scope");

    const communicationEventsCount = countByReservationIds(
      `SELECT COUNT(*) AS count
       FROM communication_events
       WHERE tenant_id = ?
         AND organization_id = ?
         AND property_id = ?
         AND reservation_id IN`,
      [requestRow.tenant_id, requestRow.organization_id, propertyId],
      reservationIds,
    );
    const communicationNotificationsCount = countByReservationIds(
      `SELECT COUNT(*) AS count
       FROM communication_notifications
       WHERE tenant_id = ?
         AND organization_id = ?
         AND property_id = ?
         AND reservation_id IN`,
      [requestRow.tenant_id, requestRow.organization_id, propertyId],
      reservationIds,
    );
    const communicationOutboxCount = countByReservationIds(
      `SELECT COUNT(*) AS count
       FROM communication_outbox
       WHERE tenant_id = ?
         AND organization_id = ?
         AND property_id = ?
         AND recipient_type = 'guest'
         AND reservation_id IN`,
      [requestRow.tenant_id, requestRow.organization_id, propertyId],
      reservationIds,
    );
    const fnrhReservationStatusesCount = countByReservationIds(
      `SELECT COUNT(*) AS count
       FROM fnrh_reservation_status
       WHERE tenant_id = ?
         AND organization_id = ?
         AND property_id = ?
         AND reservation_id IN`,
      [requestRow.tenant_id, requestRow.organization_id, propertyId],
      reservationIds,
    );
    const fnrhSubmissionLogsCount = countByReservationIds(
      `SELECT COUNT(*) AS count
       FROM fnrh_submission_logs
       WHERE tenant_id = ?
         AND organization_id = ?
         AND property_id = ?
         AND reservation_id IN`,
      [requestRow.tenant_id, requestRow.organization_id, propertyId],
      reservationIds,
    );
    const paymentRecordsCount = countByReservationIds(
      `SELECT COUNT(*) AS count
       FROM payment_records
       WHERE tenant_id = ?
         AND organization_id = ?
         AND property_id = ?
         AND reservation_id IN`,
      [requestRow.tenant_id, requestRow.organization_id, propertyId],
      reservationIds,
    );
    const billingInvoicesCount =
      requestRow.subject_type === "property" || requestRow.subject_user_id
        ? toCount(
            (
              db
                .prepare(
                  `SELECT COUNT(*) AS count
                   FROM billing_invoices
                   WHERE tenant_id = ? AND organization_id = ? AND property_id = ? AND deleted_at IS NULL`,
                )
                .get(requestRow.tenant_id, requestRow.organization_id, propertyId) as
                | { count?: number | string | bigint }
                | undefined
            )?.count,
          )
        : 0;
    const auditLogCount = toCount(
      (
        db
          .prepare(
            `SELECT COUNT(*) AS count
             FROM audit_logs
             WHERE tenant_id = ? AND property_id = ? AND entity_type = 'lgpd_request' AND entity_id = ?`,
          )
          .get(requestRow.tenant_id, propertyId, requestRow.id) as { count?: number | string | bigint } | undefined
      )?.count,
    );
    const auditLogs = (db
      .prepare(
        `SELECT id, actor_user_id, actor_role, action, entity_type, entity_id, event_type, severity, metadata_json, created_at
         FROM audit_logs
         WHERE tenant_id = ? AND property_id = ? AND entity_type = 'lgpd_request' AND entity_id = ?
         ORDER BY created_at DESC
         LIMIT 50`,
      )
      .all(requestRow.tenant_id, propertyId, requestRow.id) as Record<string, unknown>[]).map(mapAuditLogExport);

    const dryRun = buildAnonymizationDryRunPayload({
      context,
      requestRow,
      subjectGuestId,
      counts: {
        guests: guestRow ? 1 : 0,
        users: userRow ? 1 : 0,
        reservations: reservationRows.length,
        communicationEvents: communicationEventsCount,
        communicationNotifications: communicationNotificationsCount,
        communicationOutbox: communicationOutboxCount,
        fnrhReservationStatuses: fnrhReservationStatusesCount,
        fnrhSubmissionLogs: fnrhSubmissionLogsCount,
        billingInvoices: billingInvoicesCount,
        paymentRecords: paymentRecordsCount,
        auditLogs: auditLogCount,
      },
      warnings,
      auditLogs,
    });

    addEvent(requestRow, context, {
      eventType: "anonymization_dry_run_generated",
      fromStatus: requestRow.status,
      toStatus: requestRow.status,
      metadata: {
        requestType: requestRow.request_type,
        subjectType: requestRow.subject_type,
        summary: dryRun.summary,
      },
    });
    return {
      ...dryRun,
      audit: {
        ...dryRun.audit,
        requestEvents: listEvents(requestRow.id).map(mapRequestEventExport),
      },
    };
  };

  return {
    provider: "sqlite",
    async close() {
      db.close();
    },
    async createLgpdRequest(context, propertyId, input) {
      const property = getProperty(context, propertyId);
      const payload = buildCreatePayload(context, property, input);
      assertSubjectScope(property, payload);
      assertScopedUser(property, payload.assignedToUserId, "LGPD_ASSIGNED_USER_NOT_FOUND");
      db.exec("BEGIN;");
      try {
        db.prepare(
          `INSERT INTO lgpd_requests (
            id, tenant_id, organization_id, property_id, request_type, status, requester_type,
            requester_name, requester_email, requester_phone, subject_type, subject_guest_id,
            subject_user_id, subject_reservation_id, subject_email_hash, subject_document_hash,
            description, legal_basis_notes, due_at, created_by_user_id, assigned_to_user_id,
            metadata_json, created_at, updated_at
          )
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          payload.id,
          payload.tenantId,
          payload.organizationId,
          payload.propertyId,
          payload.requestType,
          payload.status,
          payload.requesterType,
          payload.requesterName,
          payload.requesterEmail,
          payload.requesterPhone,
          payload.subjectType,
          payload.subjectGuestId,
          payload.subjectUserId,
          payload.subjectReservationId,
          payload.subjectEmailHash,
          payload.subjectDocumentHash,
          payload.description,
          payload.legalBasisNotes,
          payload.dueAt,
          payload.createdByUserId,
          payload.assignedToUserId,
          JSON.stringify(payload.metadata),
          nowIso(),
          nowIso(),
        );
        addEvent(
          {
            id: payload.id,
            tenant_id: payload.tenantId,
            organization_id: payload.organizationId,
            property_id: payload.propertyId,
            status: payload.status,
          },
          context,
          {
            eventType: "created",
            toStatus: payload.status,
            metadata: { requestType: payload.requestType, subjectType: payload.subjectType },
          },
        );
        db.exec("COMMIT;");
      } catch (error) {
        db.exec("ROLLBACK;");
        throw error;
      }
      return this.getLgpdRequest(context, propertyId, payload.id);
    },
    async listLgpdRequests(context, propertyId, filter = {}) {
      getProperty(context, propertyId);
      const status = filter.status ? normalizeEnum(filter.status, LGPD_REQUEST_STATUSES, "LGPD_STATUS_INVALID") : null;
      const requestType = filter.requestType
        ? normalizeEnum(filter.requestType, LGPD_REQUEST_TYPES, "LGPD_REQUEST_TYPE_INVALID")
        : null;
      return (db
        .prepare(
          `SELECT *
           FROM lgpd_requests
           WHERE tenant_id = ? AND property_id = ? AND deleted_at IS NULL
             AND (? IS NULL OR status = ?)
             AND (? IS NULL OR request_type = ?)
           ORDER BY created_at DESC
           LIMIT ?`,
        )
        .all(context.tenantId, propertyId, status, status, requestType, requestType, normalizeLimit(filter.limit)) as LgpdRequestRow[])
        .map(fromRequestRow);
    },
    async getLgpdRequest(context, propertyId, requestId) {
      const request = fromRequestRow(getPropertyRequest(context, propertyId, requestId));
      return { request, events: listEvents(request.id) };
    },
    async updateLgpdRequestStatus(context, propertyId, requestId, input) {
      const existing = getPropertyRequest(context, propertyId, requestId);
      const payload = buildStatusPayload(input);
      if (payload.assignedToUserId) {
        assertScopedUser(
          {
            id: existing.property_id || propertyId,
            tenant_id: existing.tenant_id,
            organization_id: existing.organization_id,
          },
          payload.assignedToUserId,
          "LGPD_ASSIGNED_USER_NOT_FOUND",
        );
      }
      db.exec("BEGIN;");
      try {
        db.prepare(
          `UPDATE lgpd_requests
           SET status = ?,
               rejection_reason = CASE WHEN ? IS NULL THEN rejection_reason ELSE ? END,
               legal_basis_notes = CASE WHEN ? IS NULL THEN legal_basis_notes ELSE ? END,
               assigned_to_user_id = CASE WHEN ? IS NULL THEN assigned_to_user_id ELSE ? END,
               completed_at = CASE WHEN ? IS NULL THEN completed_at ELSE ? END,
               metadata_json = ?,
               updated_at = ?
           WHERE id = ? AND tenant_id = ? AND property_id = ? AND deleted_at IS NULL`,
        ).run(
          payload.status,
          payload.rejectionReason ?? null,
          payload.rejectionReason ?? null,
          payload.legalBasisNotes ?? null,
          payload.legalBasisNotes ?? null,
          payload.assignedToUserId ?? null,
          payload.assignedToUserId ?? null,
          payload.completedAt,
          payload.completedAt,
          JSON.stringify(payload.metadata),
          nowIso(),
          requestId,
          context.tenantId,
          propertyId,
        );
        addEvent(existing, context, {
          eventType: payload.eventType,
          fromStatus: existing.status,
          toStatus: payload.status,
          note: payload.note || payload.rejectionReason,
          metadata: payload.metadata,
        });
        db.exec("COMMIT;");
      } catch (error) {
        db.exec("ROLLBACK;");
        throw error;
      }
      return this.getLgpdRequest(context, propertyId, requestId);
    },
    async addLgpdRequestEvent(context, propertyId, requestId, input) {
      const existing = getPropertyRequest(context, propertyId, requestId);
      const payload = buildEventPayload(input);
      addEvent(existing, context, {
        eventType: payload.eventType,
        fromStatus: existing.status,
        toStatus: existing.status,
        note: payload.note,
        metadata: payload.metadata,
      });
      return this.getLgpdRequest(context, propertyId, requestId);
    },
    async listPlatformLgpdRequests(context, filter = {}) {
      assertSuperadmin(context);
      const status = filter.status ? normalizeEnum(filter.status, LGPD_REQUEST_STATUSES, "LGPD_STATUS_INVALID") : null;
      const requestType = filter.requestType
        ? normalizeEnum(filter.requestType, LGPD_REQUEST_TYPES, "LGPD_REQUEST_TYPE_INVALID")
        : null;
      return (db
        .prepare(
          `SELECT *
           FROM lgpd_requests
           WHERE tenant_id = ? AND deleted_at IS NULL
             AND (? IS NULL OR status = ?)
             AND (? IS NULL OR request_type = ?)
           ORDER BY created_at DESC
           LIMIT ?`,
        )
        .all(context.tenantId, status, status, requestType, requestType, normalizeLimit(filter.limit)) as LgpdRequestRow[])
        .map(fromRequestRow);
    },
    async getPlatformLgpdRequest(context, requestId) {
      const request = fromRequestRow(getPlatformRequestRow(context, requestId));
      return { request, events: listEvents(request.id) };
    },
    async updatePlatformLgpdRequestStatus(context, requestId, input) {
      const existing = getPlatformRequestRow(context, requestId);
      return this.updateLgpdRequestStatus(context, existing.property_id || "", requestId, input);
    },
    async buildLgpdExportPreview(context, propertyId, requestId) {
      const request = getPropertyRequest(context, propertyId, requestId);
      return buildExportPreview(context, request);
    },
    async buildPlatformLgpdExportPreview(context, requestId) {
      const request = getPlatformRequestRow(context, requestId);
      return buildExportPreview(context, request);
    },
    async buildLgpdAnonymizationDryRun(context, propertyId, requestId) {
      const request = getPropertyRequest(context, propertyId, requestId);
      return buildAnonymizationDryRun(context, request);
    },
    async buildPlatformLgpdAnonymizationDryRun(context, requestId) {
      const request = getPlatformRequestRow(context, requestId);
      return buildAnonymizationDryRun(context, request);
    },
    async buildLgpdRetentionReport(context, propertyId) {
      const property = getProperty(context, propertyId);
      return buildRetentionReport(context, property);
    },
    async buildPlatformLgpdRetentionReport(context) {
      assertSuperadmin(context);
      return buildRetentionReport(context, null);
    },
    async createLgpdConsent(context, propertyId, input) {
      const property = getProperty(context, propertyId);
      const payload = buildConsentCreatePayload(context, property, input);
      assertConsentSubjectScope(property, payload);
      db.exec("BEGIN;");
      try {
        db.prepare(
          `INSERT INTO lgpd_consents (
            id, tenant_id, organization_id, property_id, subject_type, subject_guest_id,
            subject_user_id, subject_reservation_id, subject_email_hash, subject_document_hash,
            consent_purpose, status, source, policy_version, granted_at, revoked_at, expires_at,
            created_by_user_id, metadata_json, created_at, updated_at
          )
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          payload.id,
          payload.tenantId,
          payload.organizationId,
          payload.propertyId,
          payload.subjectType,
          payload.subjectGuestId,
          payload.subjectUserId,
          payload.subjectReservationId,
          payload.subjectEmailHash,
          payload.subjectDocumentHash,
          payload.consentPurpose,
          payload.status,
          payload.source,
          payload.policyVersion,
          payload.grantedAt,
          payload.revokedAt,
          payload.expiresAt,
          payload.createdByUserId,
          JSON.stringify(payload.metadata),
          nowIso(),
          nowIso(),
        );
        addConsentEvent(
          {
            id: payload.id,
            tenant_id: payload.tenantId,
            organization_id: payload.organizationId,
            property_id: payload.propertyId,
            status: payload.status,
          },
          context,
          {
            eventType: consentEventTypeForStatus(payload.status),
            toStatus: payload.status,
            metadata: {
              consentPurpose: payload.consentPurpose,
              subjectType: payload.subjectType,
              source: payload.source,
              status: payload.status,
            },
          },
        );
        db.exec("COMMIT;");
      } catch (error) {
        db.exec("ROLLBACK;");
        throw error;
      }
      return this.getLgpdConsent(context, propertyId, payload.id);
    },
    async listLgpdConsents(context, propertyId, filter = {}) {
      getProperty(context, propertyId);
      const status = filter.status ? normalizeEnum(filter.status, LGPD_CONSENT_STATUSES, "LGPD_CONSENT_STATUS_INVALID") : null;
      const purpose = filter.consentPurpose || filter.consent_purpose
        ? normalizeEnum(filter.consentPurpose ?? filter.consent_purpose, LGPD_CONSENT_PURPOSES, "LGPD_CONSENT_PURPOSE_INVALID")
        : null;
      const subjectGuestId = optionalText(filter.subjectGuestId ?? filter.subject_guest_id, 120);
      const subjectUserId = optionalText(filter.subjectUserId ?? filter.subject_user_id, 120);
      return (db
        .prepare(
          `SELECT *
           FROM lgpd_consents
           WHERE tenant_id = ? AND property_id = ? AND deleted_at IS NULL
             AND (? IS NULL OR status = ?)
             AND (? IS NULL OR consent_purpose = ?)
             AND (? IS NULL OR subject_guest_id = ?)
             AND (? IS NULL OR subject_user_id = ?)
           ORDER BY created_at DESC
           LIMIT ?`,
        )
        .all(
          context.tenantId,
          propertyId,
          status,
          status,
          purpose,
          purpose,
          subjectGuestId,
          subjectGuestId,
          subjectUserId,
          subjectUserId,
          normalizeLimit(filter.limit),
        ) as LgpdConsentRow[]).map(fromConsentRow);
    },
    async getLgpdConsent(context, propertyId, consentId) {
      const consent = fromConsentRow(getPropertyConsent(context, propertyId, consentId));
      return { consent, events: listConsentEvents(consent.id) };
    },
    async revokeLgpdConsent(context, propertyId, consentId, input = {}) {
      const existing = getPropertyConsent(context, propertyId, consentId);
      const payload = buildConsentRevokePayload(input);
      db.exec("BEGIN;");
      try {
        db.prepare(
          `UPDATE lgpd_consents
           SET status = 'revoked',
               revoked_at = ?,
               updated_at = ?
           WHERE id = ? AND tenant_id = ? AND property_id = ? AND deleted_at IS NULL`,
        ).run(payload.revokedAt, nowIso(), consentId, context.tenantId, propertyId);
        addConsentEvent(existing, context, {
          eventType: "consent.revoked",
          fromStatus: existing.status,
          toStatus: "revoked",
          note: payload.note,
          metadata: payload.metadata,
        });
        db.exec("COMMIT;");
      } catch (error) {
        db.exec("ROLLBACK;");
        throw error;
      }
      return this.getLgpdConsent(context, propertyId, consentId);
    },
    async listPlatformLgpdConsents(context, filter = {}) {
      assertSuperadmin(context);
      const status = filter.status ? normalizeEnum(filter.status, LGPD_CONSENT_STATUSES, "LGPD_CONSENT_STATUS_INVALID") : null;
      const purpose = filter.consentPurpose || filter.consent_purpose
        ? normalizeEnum(filter.consentPurpose ?? filter.consent_purpose, LGPD_CONSENT_PURPOSES, "LGPD_CONSENT_PURPOSE_INVALID")
        : null;
      const subjectGuestId = optionalText(filter.subjectGuestId ?? filter.subject_guest_id, 120);
      const subjectUserId = optionalText(filter.subjectUserId ?? filter.subject_user_id, 120);
      return (db
        .prepare(
          `SELECT *
           FROM lgpd_consents
           WHERE tenant_id = ? AND deleted_at IS NULL
             AND (? IS NULL OR status = ?)
             AND (? IS NULL OR consent_purpose = ?)
             AND (? IS NULL OR subject_guest_id = ?)
             AND (? IS NULL OR subject_user_id = ?)
           ORDER BY created_at DESC
           LIMIT ?`,
        )
        .all(
          context.tenantId,
          status,
          status,
          purpose,
          purpose,
          subjectGuestId,
          subjectGuestId,
          subjectUserId,
          subjectUserId,
          normalizeLimit(filter.limit),
        ) as LgpdConsentRow[]).map(fromConsentRow);
    },
  };
};

export const createPostgresLgpdRequestStore = (pool: RoomixPostgresPool = openPostgresPool()): LgpdRequestStore => {
  const getProperty = async (context: AuthContext, propertyId: string) => {
    assertPropertyAccess(context, propertyId);
    const result = await pool.query<PropertyScopeRow>(
      `SELECT id, tenant_id, organization_id
       FROM properties
       WHERE id = $1 AND tenant_id = $2 AND status = 'active' AND deleted_at IS NULL
       LIMIT 1`,
      [propertyId, context.tenantId],
    );
    const row = result.rows[0];
    if (!row) throw new SecurityError(404, "PROPERTY_NOT_FOUND");
    return row;
  };

  const assertSubjectScope = async (property: PropertyScopeRow, payload: ReturnType<typeof buildCreatePayload>) => {
    if (payload.subjectGuestId) {
      const result = await pool.query<{ id: string }>(
        "SELECT id FROM guests WHERE id = $1 AND tenant_id = $2 AND property_id = $3 AND deleted_at IS NULL LIMIT 1",
        [payload.subjectGuestId, property.tenant_id, property.id],
      );
      if (!result.rows[0]) throw new SecurityError(400, "LGPD_SUBJECT_GUEST_NOT_FOUND");
    }
    if (payload.subjectReservationId) {
      const result = await pool.query<{ id: string }>(
        "SELECT id FROM reservations WHERE id = $1 AND tenant_id = $2 AND property_id = $3 AND deleted_at IS NULL LIMIT 1",
        [payload.subjectReservationId, property.tenant_id, property.id],
      );
      if (!result.rows[0]) throw new SecurityError(400, "LGPD_SUBJECT_RESERVATION_NOT_FOUND");
    }
    if (payload.subjectUserId) {
      await assertScopedUser(property, payload.subjectUserId, "LGPD_SUBJECT_USER_NOT_FOUND");
    }
  };

  const assertConsentSubjectScope = async (
    property: PropertyScopeRow,
    payload: ReturnType<typeof buildConsentCreatePayload>,
  ) => {
    if (payload.subjectGuestId) {
      const result = await pool.query<{ id: string }>(
        "SELECT id FROM guests WHERE id = $1 AND tenant_id = $2 AND property_id = $3 AND deleted_at IS NULL LIMIT 1",
        [payload.subjectGuestId, property.tenant_id, property.id],
      );
      if (!result.rows[0]) throw new SecurityError(400, "LGPD_CONSENT_SUBJECT_GUEST_NOT_FOUND");
    }
    if (payload.subjectReservationId) {
      const result = await pool.query<{ id: string }>(
        "SELECT id FROM reservations WHERE id = $1 AND tenant_id = $2 AND property_id = $3 AND deleted_at IS NULL LIMIT 1",
        [payload.subjectReservationId, property.tenant_id, property.id],
      );
      if (!result.rows[0]) throw new SecurityError(400, "LGPD_CONSENT_SUBJECT_RESERVATION_NOT_FOUND");
    }
    if (payload.subjectUserId) {
      await assertScopedUser(property, payload.subjectUserId, "LGPD_CONSENT_SUBJECT_USER_NOT_FOUND");
    }
  };

  const assertScopedUser = async (property: PropertyScopeRow, userId: string | null | undefined, errorCode: string) => {
    if (!userId) return;
    const result = await pool.query<{ id: string }>(
      `SELECT u.id
       FROM users u
       LEFT JOIN user_property_access upa
         ON upa.user_id = u.id AND upa.property_id = $1 AND upa.status = 'active' AND upa.deleted_at IS NULL
       WHERE u.id = $2 AND u.tenant_id = $3 AND u.deleted_at IS NULL
         AND (upa.id IS NOT NULL OR u.security_role = 'SUPER_ADMIN_ROOMIX')
       LIMIT 1`,
      [property.id, userId, property.tenant_id],
    );
    if (!result.rows[0]) throw new SecurityError(400, errorCode);
  };

  const listEvents = async (requestId: string) => {
    const result = await pool.query<LgpdRequestEventRow>(
      "SELECT * FROM lgpd_request_events WHERE request_id = $1 ORDER BY created_at ASC",
      [requestId],
    );
    return result.rows.map(fromEventRow);
  };

  const listConsentEvents = async (consentId: string) => {
    const result = await pool.query<LgpdConsentEventRow>(
      "SELECT * FROM lgpd_consent_events WHERE consent_id = $1 ORDER BY created_at ASC",
      [consentId],
    );
    return result.rows.map(fromConsentEventRow);
  };

  const getPropertyRequest = async (context: AuthContext, propertyId: string, requestId: string) => {
    await getProperty(context, propertyId);
    const result = await pool.query<LgpdRequestRow>(
      `SELECT *
       FROM lgpd_requests
       WHERE id = $1 AND tenant_id = $2 AND property_id = $3 AND deleted_at IS NULL
       LIMIT 1`,
      [requestId, context.tenantId, propertyId],
    );
    const row = result.rows[0];
    if (!row) throw new SecurityError(404, "LGPD_REQUEST_NOT_FOUND");
    return row;
  };

  const getPlatformRequestRow = async (context: AuthContext, requestId: string) => {
    assertSuperadmin(context);
    const result = await pool.query<LgpdRequestRow>(
      "SELECT * FROM lgpd_requests WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL LIMIT 1",
      [requestId, context.tenantId],
    );
    const row = result.rows[0];
    if (!row) throw new SecurityError(404, "LGPD_REQUEST_NOT_FOUND");
    return row;
  };

  const getPropertyConsent = async (context: AuthContext, propertyId: string, consentId: string) => {
    await getProperty(context, propertyId);
    const result = await pool.query<LgpdConsentRow>(
      `SELECT *
       FROM lgpd_consents
       WHERE id = $1 AND tenant_id = $2 AND property_id = $3 AND deleted_at IS NULL
       LIMIT 1`,
      [consentId, context.tenantId, propertyId],
    );
    const row = result.rows[0];
    if (!row) throw new SecurityError(404, "LGPD_CONSENT_NOT_FOUND");
    return row;
  };

  const addEvent = async (
    client: Pick<RoomixPostgresPool, "query">,
    request: Pick<LgpdRequestRow, "id" | "tenant_id" | "organization_id" | "property_id" | "status">,
    context: AuthContext,
    input: {
      eventType: LgpdEventType;
      fromStatus?: LgpdRequestStatus | null;
      toStatus?: LgpdRequestStatus | null;
      note?: string | null;
      metadata?: Record<string, unknown>;
    },
  ) => {
    await client.query(
      `INSERT INTO lgpd_request_events (
        id, request_id, tenant_id, organization_id, property_id, event_type, from_status, to_status,
        actor_user_id, actor_role, note, metadata_json
      )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb)`,
      [
        `lgpd-event-${crypto.randomUUID()}`,
        request.id,
        request.tenant_id,
        request.organization_id,
        request.property_id,
        input.eventType,
        input.fromStatus || null,
        input.toStatus || null,
        context.actorUserId,
        context.securityRole,
        input.note || null,
        JSON.stringify(input.metadata || {}),
      ],
    );
  };

  const addConsentEvent = async (
    client: Pick<RoomixPostgresPool, "query">,
    consent: Pick<LgpdConsentRow, "id" | "tenant_id" | "organization_id" | "property_id" | "status">,
    context: AuthContext,
    input: {
      eventType: LgpdConsentEventType;
      fromStatus?: LgpdConsentStatus | null;
      toStatus?: LgpdConsentStatus | null;
      note?: string | null;
      metadata?: Record<string, unknown>;
    },
  ) => {
    await client.query(
      `INSERT INTO lgpd_consent_events (
        id, consent_id, tenant_id, organization_id, property_id, event_type, from_status, to_status,
        actor_user_id, actor_role, note, metadata_json
      )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb)`,
      [
        `lgpd-consent-event-${crypto.randomUUID()}`,
        consent.id,
        consent.tenant_id,
        consent.organization_id,
        consent.property_id,
        input.eventType,
        input.fromStatus || null,
        input.toStatus || null,
        context.actorUserId,
        context.securityRole,
        input.note || null,
        JSON.stringify(input.metadata || {}),
      ],
    );
  };

  const countByReservationIds = async (sql: string, params: unknown[], reservationIds: string[]) => {
    if (!reservationIds.length) return 0;
    const result = await pool.query<{ count: string | number | bigint }>(sql, [...params, reservationIds]);
    return toCount(result.rows[0]?.count);
  };

  const countRows = async (sql: string, params: unknown[] = []) => {
    const result = await pool.query<{ count: string | number | bigint }>(sql, params);
    return toCount(result.rows[0]?.count);
  };

  const countScopedTable = async (
    context: AuthContext,
    property: PropertyScopeRow | null,
    table: string,
    activeOnly = false,
  ) => {
    const deletedClause = activeOnly ? " AND deleted_at IS NULL" : "";
    if (property) {
      return countRows(
        `SELECT COUNT(*) AS count FROM ${table}
         WHERE tenant_id = $1 AND organization_id = $2 AND property_id = $3${deletedClause}`,
        [property.tenant_id, property.organization_id, property.id],
      );
    }
    return countRows(`SELECT COUNT(*) AS count FROM ${table} WHERE tenant_id = $1${deletedClause}`, [context.tenantId]);
  };

  const buildRetentionReport = async (context: AuthContext, property: PropertyScopeRow | null): Promise<LgpdRetentionReport> => {
    const warnings = [
      "retention_report_is_report_only",
      "auth_login_throttles_count_omitted_because_table_is_not_tenant_scoped",
    ];
    const propertyId = property?.id || null;
    const authSessionsTotal = property
      ? await countRows(
          `SELECT COUNT(DISTINCT s.id) AS count
           FROM auth_sessions s
           JOIN user_property_access upa
             ON upa.user_id = s.user_id AND upa.property_id = $1 AND upa.status = 'active' AND upa.deleted_at IS NULL
           WHERE s.tenant_id = $2`,
          [property.id, property.tenant_id],
        )
      : await countRows("SELECT COUNT(*) AS count FROM auth_sessions WHERE tenant_id = $1", [context.tenantId]);
    const authSessionsCandidates = property
      ? await countRows(
          `SELECT COUNT(DISTINCT s.id) AS count
           FROM auth_sessions s
           JOIN user_property_access upa
             ON upa.user_id = s.user_id AND upa.property_id = $1 AND upa.status = 'active' AND upa.deleted_at IS NULL
           WHERE s.tenant_id = $2 AND (s.revoked_at IS NOT NULL OR s.expires_at < CURRENT_TIMESTAMP)`,
          [property.id, property.tenant_id],
        )
      : await countRows(
          "SELECT COUNT(*) AS count FROM auth_sessions WHERE tenant_id = $1 AND (revoked_at IS NOT NULL OR expires_at < CURRENT_TIMESTAMP)",
          [context.tenantId],
        );
    const authMfaTotal = property
      ? await countRows(
          `SELECT COUNT(DISTINCT m.id) AS count
           FROM auth_mfa_challenges m
           JOIN user_property_access upa
             ON upa.user_id = m.user_id AND upa.property_id = $1 AND upa.status = 'active' AND upa.deleted_at IS NULL
           WHERE m.tenant_id = $2`,
          [property.id, property.tenant_id],
        )
      : await countRows("SELECT COUNT(*) AS count FROM auth_mfa_challenges WHERE tenant_id = $1", [context.tenantId]);
    const authMfaCandidates = property
      ? await countRows(
          `SELECT COUNT(DISTINCT m.id) AS count
           FROM auth_mfa_challenges m
           JOIN user_property_access upa
             ON upa.user_id = m.user_id AND upa.property_id = $1 AND upa.status = 'active' AND upa.deleted_at IS NULL
           WHERE m.tenant_id = $2 AND (m.status IN ('failed', 'expired', 'cancelled') OR m.expires_at < CURRENT_TIMESTAMP)`,
          [property.id, property.tenant_id],
        )
      : await countRows(
          `SELECT COUNT(*) AS count
           FROM auth_mfa_challenges
           WHERE tenant_id = $1 AND (status IN ('failed', 'expired', 'cancelled') OR expires_at < CURRENT_TIMESTAMP)`,
          [context.tenantId],
        );

    const guestsTotal = await countScopedTable(context, property, "guests", true);
    const reservationsTotal = await countScopedTable(context, property, "reservations", true);
    const auditLogsTotal = await countScopedTable(context, property, "audit_logs");
    const communicationOutboxTotal = await countScopedTable(context, property, "communication_outbox");
    const communicationEventsTotal = await countScopedTable(context, property, "communication_events");
    const communicationNotificationsTotal = await countScopedTable(context, property, "communication_notifications");
    const fnrhStatusTotal = await countScopedTable(context, property, "fnrh_reservation_status");
    const fnrhLogsTotal = await countScopedTable(context, property, "fnrh_submission_logs");
    const billingInvoicesTotal = await countScopedTable(context, property, "billing_invoices", true);
    const paymentRecordsTotal = await countScopedTable(context, property, "payment_records");
    const channelOutboxTotal = await countScopedTable(context, property, "channel_manager_outbox_events");
    const lgpdRequestsTotal = await countScopedTable(context, property, "lgpd_requests", true);
    const lgpdRequestEventsTotal = await countScopedTable(context, property, "lgpd_request_events");

    const categories = [
      buildRetentionCategory({
        area: "authentication",
        table: "auth_sessions",
        retentionPolicy: "Review revoked or expired sessions for future security-log minimization.",
        totalRecords: authSessionsTotal,
        candidatesForFutureReview: authSessionsCandidates,
        reason: "session hashes are technical security artifacts; this report only counts scoped rows",
        risk: "medium",
      }),
      buildRetentionCategory({
        area: "authentication",
        table: "auth_login_throttles",
        retentionPolicy: "Platform-level security throttle counters require separate tenant-scoping review.",
        totalRecords: 0,
        reason: "table does not carry tenant_id/property_id, so counts are intentionally omitted from scoped reports",
        risk: "medium",
      }),
      buildRetentionCategory({
        area: "authentication",
        table: "auth_mfa_challenges",
        retentionPolicy: "Review expired or failed MFA challenges for future minimization.",
        totalRecords: authMfaTotal,
        candidatesForFutureReview: authMfaCandidates,
        reason: "challenge hashes are technical security artifacts and remain report-only",
        risk: "medium",
      }),
      buildRetentionCategory({
        area: "audit",
        table: "audit_logs",
        retentionPolicy: "Preserve audit trail for compliance, incident response, and abuse investigation.",
        totalRecords: auditLogsTotal,
        blockedFromAutoDeletion: auditLogsTotal,
        reason: "audit logs must not be automatically deleted by LGPD retention report",
        risk: "high",
      }),
      buildRetentionCategory({
        area: "operations",
        table: "reservations",
        retentionPolicy: "Preserve reservation records as operational and accounting evidence.",
        totalRecords: reservationsTotal,
        blockedFromAutoDeletion: reservationsTotal,
        reason: "reservations preserve dates, financial values, and foreign-key integrity",
        risk: "high",
      }),
      buildRetentionCategory({
        area: "guests",
        table: "guests",
        retentionPolicy: "Review guest identifiers for future approved anonymization, preserving row integrity.",
        totalRecords: guestsTotal,
        candidatesForFutureReview: guestsTotal,
        reason: "guest PII may be eligible for future redaction only after human/legal review",
        risk: "high",
      }),
      buildRetentionCategory({
        area: "communications",
        table: "communication_outbox",
        retentionPolicy: "Review rendered communication bodies and recipient fields for future redaction.",
        totalRecords: communicationOutboxTotal,
        candidatesForFutureReview: communicationOutboxTotal,
        reason: "outbox rows may contain guest-facing PII but are not changed by this report",
        risk: "high",
      }),
      buildRetentionCategory({
        area: "communications",
        table: "communication_events",
        retentionPolicy: "Review event metadata for future minimization without losing operational evidence.",
        totalRecords: communicationEventsTotal,
        candidatesForFutureReview: communicationEventsTotal,
        reason: "event metadata can contain contextual personal data",
        risk: "medium",
      }),
      buildRetentionCategory({
        area: "communications",
        table: "communication_notifications",
        retentionPolicy: "Review notification title, summary, and metadata for future minimization.",
        totalRecords: communicationNotificationsTotal,
        candidatesForFutureReview: communicationNotificationsTotal,
        reason: "notification text can include personal context",
        risk: "medium",
      }),
      buildRetentionCategory({
        area: "fnrh",
        table: "fnrh_reservation_status",
        retentionPolicy: "Preserve FNRH status/protocol evidence for legal lodging compliance.",
        totalRecords: fnrhStatusTotal,
        blockedFromAutoDeletion: fnrhStatusTotal,
        reason: "FNRH records support legal compliance and must not be auto-deleted",
        risk: "high",
      }),
      buildRetentionCategory({
        area: "fnrh",
        table: "fnrh_submission_logs",
        retentionPolicy: "Preserve submission summaries and protocol evidence; never expose raw payloads.",
        totalRecords: fnrhLogsTotal,
        blockedFromAutoDeletion: fnrhLogsTotal,
        reason: "submission logs support compliance, dispute review, and operational audit",
        risk: "high",
      }),
      buildRetentionCategory({
        area: "billing",
        table: "billing_invoices",
        retentionPolicy: "Preserve invoice records for tax, accounting, collection, and contract obligations.",
        totalRecords: billingInvoicesTotal,
        blockedFromAutoDeletion: billingInvoicesTotal,
        reason: "billing invoices must not be automatically deleted",
        risk: "high",
      }),
      buildRetentionCategory({
        area: "payments",
        table: "payment_records",
        retentionPolicy: "Preserve payment ledger rows for reconciliation, antifraud, and chargeback obligations.",
        totalRecords: paymentRecordsTotal,
        blockedFromAutoDeletion: paymentRecordsTotal,
        reason: "payment records must remain auditable and raw gateway payloads are not returned",
        risk: "high",
      }),
      buildRetentionCategory({
        area: "integrations",
        table: "channel_manager_outbox_events",
        retentionPolicy: "Preserve outbox delivery evidence for integration dispute and retry analysis.",
        totalRecords: channelOutboxTotal,
        blockedFromAutoDeletion: channelOutboxTotal,
        reason: "channel manager outbox is operational evidence and remains report-only",
        risk: "medium",
      }),
      buildRetentionCategory({
        area: "lgpd",
        table: "lgpd_requests",
        retentionPolicy: "Preserve LGPD request records as compliance evidence.",
        totalRecords: lgpdRequestsTotal,
        blockedFromAutoDeletion: lgpdRequestsTotal,
        reason: "LGPD request history must remain auditable",
        risk: "high",
      }),
      buildRetentionCategory({
        area: "lgpd",
        table: "lgpd_request_events",
        retentionPolicy: "Preserve immutable LGPD request event history.",
        totalRecords: lgpdRequestEventsTotal,
        blockedFromAutoDeletion: lgpdRequestEventsTotal,
        reason: "LGPD event timeline must remain auditable",
        risk: "high",
      }),
    ];

    return {
      generatedAt: nowIso(),
      propertyId,
      policyVersion: LGPD_RETENTION_POLICY_VERSION,
      summary: summarizeRetentionReport(categories, warnings),
      categories,
      warnings,
    };
  };

  const buildExportPreview = async (context: AuthContext, requestRow: LgpdRequestRow): Promise<LgpdExportPreview> => {
    assertExportPreviewAllowed(requestRow);
    const propertyId = requestRow.property_id || "";
    const propertyResult = await pool.query<Record<string, unknown>>(
      `SELECT id, name, code, timezone, currency
       FROM properties
       WHERE id = $1 AND tenant_id = $2 AND organization_id = $3 AND deleted_at IS NULL
       LIMIT 1`,
      [propertyId, requestRow.tenant_id, requestRow.organization_id],
    );
    const property = propertyResult.rows[0];
    if (!property) throw new SecurityError(404, "PROPERTY_NOT_FOUND");

    const warnings: string[] = [];
    if ((requestRow.subject_email_hash || requestRow.subject_document_hash) && !requestRow.subject_guest_id && !requestRow.subject_user_id && !requestRow.subject_reservation_id) {
      warnings.push("subject_hash_only_requires_manual_review");
    }

    const reservationRowsById = new Map<string, Record<string, unknown>>();
    const addReservationRows = (rows: Record<string, unknown>[]) => {
      for (const row of rows) reservationRowsById.set(cleanText(row.id, 120), row);
    };

    let subjectGuestId = requestRow.subject_guest_id || null;
    if (requestRow.subject_reservation_id) {
      const reservationResult = await pool.query<Record<string, unknown>>(
        `SELECT *
         FROM reservations
         WHERE id = $1 AND tenant_id = $2 AND property_id = $3 AND deleted_at IS NULL
         LIMIT 1`,
        [requestRow.subject_reservation_id, requestRow.tenant_id, propertyId],
      );
      const reservation = reservationResult.rows[0];
      if (reservation) {
        addReservationRows([reservation]);
        subjectGuestId ||= optionalText(reservation.guest_id, 120);
      } else {
        warnings.push("subject_reservation_not_found_in_scope");
      }
    }

    if (subjectGuestId) {
      const reservationsResult = await pool.query<Record<string, unknown>>(
        `SELECT *
         FROM reservations
         WHERE guest_id = $1 AND tenant_id = $2 AND property_id = $3 AND deleted_at IS NULL
         ORDER BY check_in_date DESC, created_at DESC
         LIMIT 100`,
        [subjectGuestId, requestRow.tenant_id, propertyId],
      );
      addReservationRows(reservationsResult.rows);
    }

    const reservationRows = [...reservationRowsById.values()];
    const reservationIds = reservationRows.map((row) => cleanText(row.id, 120)).filter(Boolean);
    const guestFromReservation = reservationRows.find((row) => optionalText(row.guest_id, 120))?.guest_id;
    subjectGuestId ||= optionalText(guestFromReservation, 120);

    const guestRow = subjectGuestId
      ? (
          await pool.query<Record<string, unknown>>(
            `SELECT *
             FROM guests
             WHERE id = $1 AND tenant_id = $2 AND property_id = $3 AND deleted_at IS NULL
             LIMIT 1`,
            [subjectGuestId, requestRow.tenant_id, propertyId],
          )
        ).rows[0]
      : undefined;
    if (requestRow.subject_type === "guest" && !guestRow) warnings.push("subject_guest_not_found_in_scope");

    const userRow = requestRow.subject_user_id
      ? (
          await pool.query<Record<string, unknown>>(
            `SELECT u.id, u.name, u.email, u.security_role, u.status, u.created_at, u.updated_at
             FROM users u
             LEFT JOIN user_property_access upa
               ON upa.user_id = u.id AND upa.property_id = $1 AND upa.status = 'active' AND upa.deleted_at IS NULL
             WHERE u.id = $2 AND u.tenant_id = $3 AND u.deleted_at IS NULL
               AND (upa.id IS NOT NULL OR u.security_role = 'SUPER_ADMIN_ROOMIX')
             LIMIT 1`,
            [propertyId, requestRow.subject_user_id, requestRow.tenant_id],
          )
        ).rows[0]
      : undefined;
    if (requestRow.subject_type === "saas_user" && !userRow) warnings.push("subject_user_not_found_in_scope");

    const communicationEvents = reservationIds.length
      ? (
          await pool.query<Record<string, unknown>>(
            `SELECT *
             FROM communication_events
             WHERE tenant_id = $1 AND organization_id = $2 AND property_id = $3
               AND reservation_id = ANY($4::text[])`,
            [requestRow.tenant_id, requestRow.organization_id, propertyId, reservationIds],
          )
        ).rows.map(mapCommunicationEventExport)
      : [];

    const communicationNotifications = reservationIds.length
      ? (
          await pool.query<Record<string, unknown>>(
            `SELECT *
             FROM communication_notifications
             WHERE tenant_id = $1 AND organization_id = $2 AND property_id = $3
               AND reservation_id = ANY($4::text[])`,
            [requestRow.tenant_id, requestRow.organization_id, propertyId, reservationIds],
          )
        ).rows.map(mapCommunicationNotificationExport)
      : [];

    const communicationOutbox = reservationIds.length
      ? (
          await pool.query<Record<string, unknown>>(
            `SELECT *
             FROM communication_outbox
             WHERE tenant_id = $1 AND organization_id = $2 AND property_id = $3
               AND recipient_type = 'guest'
               AND reservation_id = ANY($4::text[])`,
            [requestRow.tenant_id, requestRow.organization_id, propertyId, reservationIds],
          )
        ).rows.map(mapCommunicationOutboxExport)
      : [];

    const fnrhStatuses = reservationIds.length
      ? (
          await pool.query<Record<string, unknown>>(
            `SELECT *
             FROM fnrh_reservation_status
             WHERE tenant_id = $1 AND organization_id = $2 AND property_id = $3
               AND reservation_id = ANY($4::text[])`,
            [requestRow.tenant_id, requestRow.organization_id, propertyId, reservationIds],
          )
        ).rows.map(mapFnrhReservationStatusExport)
      : [];

    const fnrhLogs = reservationIds.length
      ? (
          await pool.query<Record<string, unknown>>(
            `SELECT *
             FROM fnrh_submission_logs
             WHERE tenant_id = $1 AND organization_id = $2 AND property_id = $3
               AND reservation_id = ANY($4::text[])`,
            [requestRow.tenant_id, requestRow.organization_id, propertyId, reservationIds],
          )
        ).rows.map(mapFnrhSubmissionLogExport)
      : [];

    const paymentRecords = reservationIds.length
      ? (
          await pool.query<Record<string, unknown>>(
            `SELECT *
             FROM payment_records
             WHERE tenant_id = $1 AND organization_id = $2 AND property_id = $3
               AND reservation_id = ANY($4::text[])`,
            [requestRow.tenant_id, requestRow.organization_id, propertyId, reservationIds],
          )
        ).rows.map(mapPaymentRecordExport)
      : [];

    const invoices =
      requestRow.subject_type === "property" || requestRow.subject_user_id
        ? (
            await pool.query<Record<string, unknown>>(
              `SELECT *
               FROM billing_invoices
               WHERE tenant_id = $1 AND organization_id = $2 AND property_id = $3 AND deleted_at IS NULL
               ORDER BY due_at DESC, created_at DESC
               LIMIT 50`,
              [requestRow.tenant_id, requestRow.organization_id, propertyId],
            )
          ).rows.map(mapBillingInvoiceExport)
        : [];

    const auditLogs = (
      await pool.query<Record<string, unknown>>(
        `SELECT id, actor_user_id, actor_role, action, entity_type, entity_id, event_type, severity, metadata_json, created_at
         FROM audit_logs
         WHERE tenant_id = $1 AND property_id = $2 AND entity_type = 'lgpd_request' AND entity_id = $3
         ORDER BY created_at DESC
         LIMIT 50`,
        [requestRow.tenant_id, propertyId, requestRow.id],
      )
    ).rows.map(mapAuditLogExport);

    const base: Omit<LgpdExportPreview, "summary"> = {
      generatedAt: nowIso(),
      generatedBy: {
        userId: context.actorUserId || null,
        securityRole: context.securityRole || null,
      },
      request: {
        id: requestRow.id,
        propertyId,
        requestType: requestRow.request_type,
        status: requestRow.status,
        requesterType: requestRow.requester_type,
        requesterName: requestRow.requester_name || null,
        requesterEmail: requestRow.requester_email || null,
        requesterPhone: requestRow.requester_phone || null,
        subjectType: requestRow.subject_type,
        subjectGuestId: requestRow.subject_guest_id || null,
        subjectUserId: requestRow.subject_user_id || null,
        subjectReservationId: requestRow.subject_reservation_id || null,
        subjectEmailHashPresent: Boolean(requestRow.subject_email_hash),
        subjectDocumentHashPresent: Boolean(requestRow.subject_document_hash),
        dueAt: toIsoString(requestRow.due_at),
        createdAt: toIsoString(requestRow.created_at) || nowIso(),
        updatedAt: toIsoString(requestRow.updated_at) || nowIso(),
      },
      subject: {
        type: requestRow.subject_type,
        directIdentifiers: {
          guestId: subjectGuestId,
          userId: requestRow.subject_user_id || null,
          reservationId: requestRow.subject_reservation_id || null,
        },
      },
      propertyContext: mapPropertyExport(property),
      guestProfile: mapGuestExport(guestRow),
      saasUser: mapUserExport(userRow),
      reservations: reservationRows.map(mapReservationExport),
      communications: {
        events: communicationEvents,
        notifications: communicationNotifications,
        outbox: communicationOutbox,
      },
      fnrh: {
        reservationStatuses: fnrhStatuses,
        submissionLogs: fnrhLogs,
      },
      billing: {
        invoices,
        paymentRecords,
      },
      audit: {
        requestEvents: [],
        auditLogs,
      },
      warnings,
    };
    const summary = summarizeExportPreview(base);
    await addEvent(pool, requestRow, context, {
      eventType: "export_preview_generated",
      fromStatus: requestRow.status,
      toStatus: requestRow.status,
      metadata: {
        requestType: requestRow.request_type,
        subjectType: requestRow.subject_type,
        summary,
      },
    });
    return {
      ...base,
      summary,
      audit: {
        ...base.audit,
        requestEvents: (await listEvents(requestRow.id)).map(mapRequestEventExport),
      },
    };
  };

  const buildAnonymizationDryRun = async (
    context: AuthContext,
    requestRow: LgpdRequestRow,
  ): Promise<LgpdAnonymizationDryRun> => {
    assertAnonymizationDryRunAllowed(requestRow);
    const propertyId = requestRow.property_id || "";
    const propertyResult = await pool.query<Record<string, unknown>>(
      `SELECT id
       FROM properties
       WHERE id = $1 AND tenant_id = $2 AND organization_id = $3 AND deleted_at IS NULL
       LIMIT 1`,
      [propertyId, requestRow.tenant_id, requestRow.organization_id],
    );
    if (!propertyResult.rows[0]) throw new SecurityError(404, "PROPERTY_NOT_FOUND");

    const warnings: string[] = [];
    if ((requestRow.subject_email_hash || requestRow.subject_document_hash) && !requestRow.subject_guest_id && !requestRow.subject_user_id && !requestRow.subject_reservation_id) {
      warnings.push("subject_hash_only_requires_manual_review");
    }

    const reservationRowsById = new Map<string, Record<string, unknown>>();
    const addReservationRows = (rows: Record<string, unknown>[]) => {
      for (const row of rows) reservationRowsById.set(cleanText(row.id, 120), row);
    };

    let subjectGuestId = requestRow.subject_guest_id || null;
    if (requestRow.subject_reservation_id) {
      const reservationResult = await pool.query<Record<string, unknown>>(
        `SELECT id, guest_id
         FROM reservations
         WHERE id = $1 AND tenant_id = $2 AND property_id = $3 AND deleted_at IS NULL
         LIMIT 1`,
        [requestRow.subject_reservation_id, requestRow.tenant_id, propertyId],
      );
      const reservation = reservationResult.rows[0];
      if (reservation) {
        addReservationRows([reservation]);
        subjectGuestId ||= optionalText(reservation.guest_id, 120);
      } else {
        warnings.push("subject_reservation_not_found_in_scope");
      }
    }

    if (subjectGuestId) {
      const reservationsResult = await pool.query<Record<string, unknown>>(
        `SELECT id, guest_id
         FROM reservations
         WHERE guest_id = $1 AND tenant_id = $2 AND property_id = $3 AND deleted_at IS NULL
         ORDER BY check_in_date DESC, created_at DESC
         LIMIT 100`,
        [subjectGuestId, requestRow.tenant_id, propertyId],
      );
      addReservationRows(reservationsResult.rows);
    }

    const reservationRows = [...reservationRowsById.values()];
    const reservationIds = reservationRows.map((row) => cleanText(row.id, 120)).filter(Boolean);
    const guestFromReservation = reservationRows.find((row) => optionalText(row.guest_id, 120))?.guest_id;
    subjectGuestId ||= optionalText(guestFromReservation, 120);

    const guestRow = subjectGuestId
      ? (
          await pool.query<Record<string, unknown>>(
            `SELECT id
             FROM guests
             WHERE id = $1 AND tenant_id = $2 AND property_id = $3 AND deleted_at IS NULL
             LIMIT 1`,
            [subjectGuestId, requestRow.tenant_id, propertyId],
          )
        ).rows[0]
      : undefined;
    if (requestRow.subject_type === "guest" && !guestRow) warnings.push("subject_guest_not_found_in_scope");

    const userRow = requestRow.subject_user_id
      ? (
          await pool.query<Record<string, unknown>>(
            `SELECT u.id
             FROM users u
             LEFT JOIN user_property_access upa
               ON upa.user_id = u.id AND upa.property_id = $1 AND upa.status = 'active' AND upa.deleted_at IS NULL
             WHERE u.id = $2 AND u.tenant_id = $3 AND u.deleted_at IS NULL
               AND (upa.id IS NOT NULL OR u.security_role = 'SUPER_ADMIN_ROOMIX')
             LIMIT 1`,
            [propertyId, requestRow.subject_user_id, requestRow.tenant_id],
          )
        ).rows[0]
      : undefined;
    if (requestRow.subject_type === "saas_user" && !userRow) warnings.push("subject_user_not_found_in_scope");

    const scopedParams = [requestRow.tenant_id, requestRow.organization_id, propertyId];
    const communicationEventsCount = await countByReservationIds(
      `SELECT COUNT(*) AS count
       FROM communication_events
       WHERE tenant_id = $1 AND organization_id = $2 AND property_id = $3
         AND reservation_id = ANY($4::text[])`,
      scopedParams,
      reservationIds,
    );
    const communicationNotificationsCount = await countByReservationIds(
      `SELECT COUNT(*) AS count
       FROM communication_notifications
       WHERE tenant_id = $1 AND organization_id = $2 AND property_id = $3
         AND reservation_id = ANY($4::text[])`,
      scopedParams,
      reservationIds,
    );
    const communicationOutboxCount = await countByReservationIds(
      `SELECT COUNT(*) AS count
       FROM communication_outbox
       WHERE tenant_id = $1 AND organization_id = $2 AND property_id = $3
         AND recipient_type = 'guest'
         AND reservation_id = ANY($4::text[])`,
      scopedParams,
      reservationIds,
    );
    const fnrhReservationStatusesCount = await countByReservationIds(
      `SELECT COUNT(*) AS count
       FROM fnrh_reservation_status
       WHERE tenant_id = $1 AND organization_id = $2 AND property_id = $3
         AND reservation_id = ANY($4::text[])`,
      scopedParams,
      reservationIds,
    );
    const fnrhSubmissionLogsCount = await countByReservationIds(
      `SELECT COUNT(*) AS count
       FROM fnrh_submission_logs
       WHERE tenant_id = $1 AND organization_id = $2 AND property_id = $3
         AND reservation_id = ANY($4::text[])`,
      scopedParams,
      reservationIds,
    );
    const paymentRecordsCount = await countByReservationIds(
      `SELECT COUNT(*) AS count
       FROM payment_records
       WHERE tenant_id = $1 AND organization_id = $2 AND property_id = $3
         AND reservation_id = ANY($4::text[])`,
      scopedParams,
      reservationIds,
    );
    const billingInvoicesCount =
      requestRow.subject_type === "property" || requestRow.subject_user_id
        ? toCount(
            (
              await pool.query<{ count: string | number | bigint }>(
                `SELECT COUNT(*) AS count
                 FROM billing_invoices
                 WHERE tenant_id = $1 AND organization_id = $2 AND property_id = $3 AND deleted_at IS NULL`,
                [requestRow.tenant_id, requestRow.organization_id, propertyId],
              )
            ).rows[0]?.count,
          )
        : 0;
    const auditLogCount = toCount(
      (
        await pool.query<{ count: string | number | bigint }>(
          `SELECT COUNT(*) AS count
           FROM audit_logs
           WHERE tenant_id = $1 AND property_id = $2 AND entity_type = 'lgpd_request' AND entity_id = $3`,
          [requestRow.tenant_id, propertyId, requestRow.id],
        )
      ).rows[0]?.count,
    );
    const auditLogs = (
      await pool.query<Record<string, unknown>>(
        `SELECT id, actor_user_id, actor_role, action, entity_type, entity_id, event_type, severity, metadata_json, created_at
         FROM audit_logs
         WHERE tenant_id = $1 AND property_id = $2 AND entity_type = 'lgpd_request' AND entity_id = $3
         ORDER BY created_at DESC
         LIMIT 50`,
        [requestRow.tenant_id, propertyId, requestRow.id],
      )
    ).rows.map(mapAuditLogExport);

    const dryRun = buildAnonymizationDryRunPayload({
      context,
      requestRow,
      subjectGuestId,
      counts: {
        guests: guestRow ? 1 : 0,
        users: userRow ? 1 : 0,
        reservations: reservationRows.length,
        communicationEvents: communicationEventsCount,
        communicationNotifications: communicationNotificationsCount,
        communicationOutbox: communicationOutboxCount,
        fnrhReservationStatuses: fnrhReservationStatusesCount,
        fnrhSubmissionLogs: fnrhSubmissionLogsCount,
        billingInvoices: billingInvoicesCount,
        paymentRecords: paymentRecordsCount,
        auditLogs: auditLogCount,
      },
      warnings,
      auditLogs,
    });

    await addEvent(pool, requestRow, context, {
      eventType: "anonymization_dry_run_generated",
      fromStatus: requestRow.status,
      toStatus: requestRow.status,
      metadata: {
        requestType: requestRow.request_type,
        subjectType: requestRow.subject_type,
        summary: dryRun.summary,
      },
    });
    return {
      ...dryRun,
      audit: {
        ...dryRun.audit,
        requestEvents: (await listEvents(requestRow.id)).map(mapRequestEventExport),
      },
    };
  };

  return {
    provider: "postgres",
    async close() {
      await closePostgresPool(pool);
    },
    async createLgpdRequest(context, propertyId, input) {
      const property = await getProperty(context, propertyId);
      const payload = buildCreatePayload(context, property, input);
      await assertSubjectScope(property, payload);
      await assertScopedUser(property, payload.assignedToUserId, "LGPD_ASSIGNED_USER_NOT_FOUND");
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          `INSERT INTO lgpd_requests (
            id, tenant_id, organization_id, property_id, request_type, status, requester_type,
            requester_name, requester_email, requester_phone, subject_type, subject_guest_id,
            subject_user_id, subject_reservation_id, subject_email_hash, subject_document_hash,
            description, legal_basis_notes, due_at, created_by_user_id, assigned_to_user_id,
            metadata_json
          )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22::jsonb)`,
          [
            payload.id,
            payload.tenantId,
            payload.organizationId,
            payload.propertyId,
            payload.requestType,
            payload.status,
            payload.requesterType,
            payload.requesterName,
            payload.requesterEmail,
            payload.requesterPhone,
            payload.subjectType,
            payload.subjectGuestId,
            payload.subjectUserId,
            payload.subjectReservationId,
            payload.subjectEmailHash,
            payload.subjectDocumentHash,
            payload.description,
            payload.legalBasisNotes,
            payload.dueAt,
            payload.createdByUserId,
            payload.assignedToUserId,
            JSON.stringify(payload.metadata),
          ],
        );
        await addEvent(
          client,
          {
            id: payload.id,
            tenant_id: payload.tenantId,
            organization_id: payload.organizationId,
            property_id: payload.propertyId,
            status: payload.status,
          },
          context,
          {
            eventType: "created",
            toStatus: payload.status,
            metadata: { requestType: payload.requestType, subjectType: payload.subjectType },
          },
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
      return this.getLgpdRequest(context, propertyId, payload.id);
    },
    async listLgpdRequests(context, propertyId, filter = {}) {
      await getProperty(context, propertyId);
      const status = filter.status ? normalizeEnum(filter.status, LGPD_REQUEST_STATUSES, "LGPD_STATUS_INVALID") : null;
      const requestType = filter.requestType
        ? normalizeEnum(filter.requestType, LGPD_REQUEST_TYPES, "LGPD_REQUEST_TYPE_INVALID")
        : null;
      const result = await pool.query<LgpdRequestRow>(
        `SELECT *
         FROM lgpd_requests
         WHERE tenant_id = $1 AND property_id = $2 AND deleted_at IS NULL
           AND ($3::text IS NULL OR status = $3)
           AND ($4::text IS NULL OR request_type = $4)
         ORDER BY created_at DESC
         LIMIT $5`,
        [context.tenantId, propertyId, status, requestType, normalizeLimit(filter.limit)],
      );
      return result.rows.map(fromRequestRow);
    },
    async getLgpdRequest(context, propertyId, requestId) {
      const request = fromRequestRow(await getPropertyRequest(context, propertyId, requestId));
      return { request, events: await listEvents(request.id) };
    },
    async updateLgpdRequestStatus(context, propertyId, requestId, input) {
      const existing = await getPropertyRequest(context, propertyId, requestId);
      const payload = buildStatusPayload(input);
      if (payload.assignedToUserId) {
        await assertScopedUser(
          {
            id: existing.property_id || propertyId,
            tenant_id: existing.tenant_id,
            organization_id: existing.organization_id,
          },
          payload.assignedToUserId,
          "LGPD_ASSIGNED_USER_NOT_FOUND",
        );
      }
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          `UPDATE lgpd_requests
           SET status = $1,
               rejection_reason = COALESCE($2, rejection_reason),
               legal_basis_notes = COALESCE($3, legal_basis_notes),
               assigned_to_user_id = COALESCE($4, assigned_to_user_id),
               completed_at = COALESCE($5, completed_at),
               metadata_json = $6::jsonb,
               updated_at = now()
           WHERE id = $7 AND tenant_id = $8 AND property_id = $9 AND deleted_at IS NULL`,
          [
            payload.status,
            payload.rejectionReason,
            payload.legalBasisNotes,
            payload.assignedToUserId,
            payload.completedAt,
            JSON.stringify(payload.metadata),
            requestId,
            context.tenantId,
            propertyId,
          ],
        );
        await addEvent(client, existing, context, {
          eventType: payload.eventType,
          fromStatus: existing.status,
          toStatus: payload.status,
          note: payload.note || payload.rejectionReason,
          metadata: payload.metadata,
        });
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
      return this.getLgpdRequest(context, propertyId, requestId);
    },
    async addLgpdRequestEvent(context, propertyId, requestId, input) {
      const existing = await getPropertyRequest(context, propertyId, requestId);
      const payload = buildEventPayload(input);
      await addEvent(pool, existing, context, {
        eventType: payload.eventType,
        fromStatus: existing.status,
        toStatus: existing.status,
        note: payload.note,
        metadata: payload.metadata,
      });
      return this.getLgpdRequest(context, propertyId, requestId);
    },
    async listPlatformLgpdRequests(context, filter = {}) {
      assertSuperadmin(context);
      const status = filter.status ? normalizeEnum(filter.status, LGPD_REQUEST_STATUSES, "LGPD_STATUS_INVALID") : null;
      const requestType = filter.requestType
        ? normalizeEnum(filter.requestType, LGPD_REQUEST_TYPES, "LGPD_REQUEST_TYPE_INVALID")
        : null;
      const result = await pool.query<LgpdRequestRow>(
        `SELECT *
         FROM lgpd_requests
         WHERE tenant_id = $1 AND deleted_at IS NULL
           AND ($2::text IS NULL OR status = $2)
           AND ($3::text IS NULL OR request_type = $3)
         ORDER BY created_at DESC
         LIMIT $4`,
        [context.tenantId, status, requestType, normalizeLimit(filter.limit)],
      );
      return result.rows.map(fromRequestRow);
    },
    async getPlatformLgpdRequest(context, requestId) {
      const request = fromRequestRow(await getPlatformRequestRow(context, requestId));
      return { request, events: await listEvents(request.id) };
    },
    async updatePlatformLgpdRequestStatus(context, requestId, input) {
      const existing = await getPlatformRequestRow(context, requestId);
      return this.updateLgpdRequestStatus(context, existing.property_id || "", requestId, input);
    },
    async buildLgpdExportPreview(context, propertyId, requestId) {
      const request = await getPropertyRequest(context, propertyId, requestId);
      return buildExportPreview(context, request);
    },
    async buildPlatformLgpdExportPreview(context, requestId) {
      const request = await getPlatformRequestRow(context, requestId);
      return buildExportPreview(context, request);
    },
    async buildLgpdAnonymizationDryRun(context, propertyId, requestId) {
      const request = await getPropertyRequest(context, propertyId, requestId);
      return buildAnonymizationDryRun(context, request);
    },
    async buildPlatformLgpdAnonymizationDryRun(context, requestId) {
      const request = await getPlatformRequestRow(context, requestId);
      return buildAnonymizationDryRun(context, request);
    },
    async buildLgpdRetentionReport(context, propertyId) {
      const property = await getProperty(context, propertyId);
      return buildRetentionReport(context, property);
    },
    async buildPlatformLgpdRetentionReport(context) {
      assertSuperadmin(context);
      return buildRetentionReport(context, null);
    },
    async createLgpdConsent(context, propertyId, input) {
      const property = await getProperty(context, propertyId);
      const payload = buildConsentCreatePayload(context, property, input);
      await assertConsentSubjectScope(property, payload);
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          `INSERT INTO lgpd_consents (
            id, tenant_id, organization_id, property_id, subject_type, subject_guest_id,
            subject_user_id, subject_reservation_id, subject_email_hash, subject_document_hash,
            consent_purpose, status, source, policy_version, granted_at, revoked_at, expires_at,
            created_by_user_id, metadata_json
          )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19::jsonb)`,
          [
            payload.id,
            payload.tenantId,
            payload.organizationId,
            payload.propertyId,
            payload.subjectType,
            payload.subjectGuestId,
            payload.subjectUserId,
            payload.subjectReservationId,
            payload.subjectEmailHash,
            payload.subjectDocumentHash,
            payload.consentPurpose,
            payload.status,
            payload.source,
            payload.policyVersion,
            payload.grantedAt,
            payload.revokedAt,
            payload.expiresAt,
            payload.createdByUserId,
            JSON.stringify(payload.metadata),
          ],
        );
        await addConsentEvent(
          client,
          {
            id: payload.id,
            tenant_id: payload.tenantId,
            organization_id: payload.organizationId,
            property_id: payload.propertyId,
            status: payload.status,
          },
          context,
          {
            eventType: consentEventTypeForStatus(payload.status),
            toStatus: payload.status,
            metadata: {
              consentPurpose: payload.consentPurpose,
              subjectType: payload.subjectType,
              source: payload.source,
              status: payload.status,
            },
          },
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
      return this.getLgpdConsent(context, propertyId, payload.id);
    },
    async listLgpdConsents(context, propertyId, filter = {}) {
      await getProperty(context, propertyId);
      const status = filter.status ? normalizeEnum(filter.status, LGPD_CONSENT_STATUSES, "LGPD_CONSENT_STATUS_INVALID") : null;
      const purpose = filter.consentPurpose || filter.consent_purpose
        ? normalizeEnum(filter.consentPurpose ?? filter.consent_purpose, LGPD_CONSENT_PURPOSES, "LGPD_CONSENT_PURPOSE_INVALID")
        : null;
      const subjectGuestId = optionalText(filter.subjectGuestId ?? filter.subject_guest_id, 120);
      const subjectUserId = optionalText(filter.subjectUserId ?? filter.subject_user_id, 120);
      const result = await pool.query<LgpdConsentRow>(
        `SELECT *
         FROM lgpd_consents
         WHERE tenant_id = $1 AND property_id = $2 AND deleted_at IS NULL
           AND ($3::text IS NULL OR status = $3)
           AND ($4::text IS NULL OR consent_purpose = $4)
           AND ($5::text IS NULL OR subject_guest_id = $5)
           AND ($6::text IS NULL OR subject_user_id = $6)
         ORDER BY created_at DESC
         LIMIT $7`,
        [
          context.tenantId,
          propertyId,
          status,
          purpose,
          subjectGuestId,
          subjectUserId,
          normalizeLimit(filter.limit),
        ],
      );
      return result.rows.map(fromConsentRow);
    },
    async getLgpdConsent(context, propertyId, consentId) {
      const consent = fromConsentRow(await getPropertyConsent(context, propertyId, consentId));
      return { consent, events: await listConsentEvents(consent.id) };
    },
    async revokeLgpdConsent(context, propertyId, consentId, input = {}) {
      const existing = await getPropertyConsent(context, propertyId, consentId);
      const payload = buildConsentRevokePayload(input);
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          `UPDATE lgpd_consents
           SET status = 'revoked',
               revoked_at = $1,
               updated_at = now()
           WHERE id = $2 AND tenant_id = $3 AND property_id = $4 AND deleted_at IS NULL`,
          [payload.revokedAt, consentId, context.tenantId, propertyId],
        );
        await addConsentEvent(client, existing, context, {
          eventType: "consent.revoked",
          fromStatus: existing.status,
          toStatus: "revoked",
          note: payload.note,
          metadata: payload.metadata,
        });
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
      return this.getLgpdConsent(context, propertyId, consentId);
    },
    async listPlatformLgpdConsents(context, filter = {}) {
      assertSuperadmin(context);
      const status = filter.status ? normalizeEnum(filter.status, LGPD_CONSENT_STATUSES, "LGPD_CONSENT_STATUS_INVALID") : null;
      const purpose = filter.consentPurpose || filter.consent_purpose
        ? normalizeEnum(filter.consentPurpose ?? filter.consent_purpose, LGPD_CONSENT_PURPOSES, "LGPD_CONSENT_PURPOSE_INVALID")
        : null;
      const subjectGuestId = optionalText(filter.subjectGuestId ?? filter.subject_guest_id, 120);
      const subjectUserId = optionalText(filter.subjectUserId ?? filter.subject_user_id, 120);
      const result = await pool.query<LgpdConsentRow>(
        `SELECT *
         FROM lgpd_consents
         WHERE tenant_id = $1 AND deleted_at IS NULL
           AND ($2::text IS NULL OR status = $2)
           AND ($3::text IS NULL OR consent_purpose = $3)
           AND ($4::text IS NULL OR subject_guest_id = $4)
           AND ($5::text IS NULL OR subject_user_id = $5)
         ORDER BY created_at DESC
         LIMIT $6`,
        [
          context.tenantId,
          status,
          purpose,
          subjectGuestId,
          subjectUserId,
          normalizeLimit(filter.limit),
        ],
      );
      return result.rows.map(fromConsentRow);
    },
  };
};

export const createConfiguredLgpdRequestStore = () =>
  getDatabaseProvider() === "postgres" ? createPostgresLgpdRequestStore() : createSqliteLgpdRequestStore();
