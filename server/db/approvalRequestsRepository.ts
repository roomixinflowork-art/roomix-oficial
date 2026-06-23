import crypto from "node:crypto";
import {
  getDatabaseProvider,
  openPostgresPool,
  openRoomixDatabase,
  type RoomixDatabase,
  type RoomixPostgresPool,
} from "./database.ts";
import { SecurityError, type AuthContext } from "../security.ts";

// Status is the human-decision lifecycle; execution_status is the
// side-effect lifecycle that only advances once a row is `approved`.
// A gated action NEVER mutates the backend without first reaching
// status = 'approved' here — that is the must-have security property.
export type ApprovalStatus = "pending" | "approved" | "rejected" | "expired";
export type ApprovalExecutionStatus = "none" | "executing" | "executed" | "failed";
export type ApprovalRiskLevel = "low" | "medium" | "high";

export type ApprovalRequestRecord = {
  id: string;
  tenantId: string;
  organizationId: string;
  propertyId: string | null;
  agentId: string;
  proposedByActor: string;
  proposedByRole: string | null;
  actionType: string;
  targetEntityType: string | null;
  targetEntityId: string | null;
  payload: Record<string, unknown>;
  payloadHash: string;
  reason: string | null;
  riskLevel: ApprovalRiskLevel;
  status: ApprovalStatus;
  decidedByActor: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  executionStatus: ApprovalExecutionStatus;
  executionResult: Record<string, unknown> | null;
  executionError: string | null;
  executedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type CreateApprovalRequestInput = {
  agentId?: string;
  actionType: string;
  propertyId?: string | null;
  targetEntityType?: string | null;
  targetEntityId?: string | null;
  payload?: Record<string, unknown>;
  reason?: string | null;
  riskLevel?: ApprovalRiskLevel;
  expiresInMinutes?: number;
};

export type ListApprovalRequestInput = {
  status?: ApprovalStatus | "all";
  limit?: number;
};

export type DecisionInput = {
  note?: string | null;
};

export type ExecutionResultInput = {
  status: "executed" | "failed";
  result?: Record<string, unknown> | null;
  error?: string | null;
};

export type ApprovalRequestStore = {
  create(context: AuthContext, input: CreateApprovalRequestInput): Promise<ApprovalRequestRecord>;
  list(context: AuthContext, input?: ListApprovalRequestInput): Promise<ApprovalRequestRecord[]>;
  getById(context: AuthContext, id: string): Promise<ApprovalRequestRecord>;
  approve(context: AuthContext, id: string, input?: DecisionInput): Promise<ApprovalRequestRecord>;
  reject(context: AuthContext, id: string, input?: DecisionInput): Promise<ApprovalRequestRecord>;
  markExecutionStarted(context: AuthContext, id: string): Promise<ApprovalRequestRecord>;
  markExecutionResult(context: AuthContext, id: string, input: ExecutionResultInput): Promise<ApprovalRequestRecord>;
};

type PropertyRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
};

type ApprovalRequestRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
  property_id: string | null;
  agent_id: string;
  proposed_by_actor: string;
  proposed_by_role: string | null;
  action_type: string;
  target_entity_type: string | null;
  target_entity_id: string | null;
  payload_json: string;
  payload_hash: string;
  reason: string | null;
  risk_level: ApprovalRiskLevel;
  status: ApprovalStatus;
  decided_by_actor: string | null;
  decided_at: string | Date | null;
  decision_note: string | null;
  execution_status: ApprovalExecutionStatus;
  execution_result_json: string | null;
  execution_error: string | null;
  executed_at: string | Date | null;
  expires_at: string | Date | null;
  created_at: string | Date;
  updated_at: string | Date;
};

const VALID_STATUSES: ApprovalStatus[] = ["pending", "approved", "rejected", "expired"];
const VALID_RISK: ApprovalRiskLevel[] = ["low", "medium", "high"];
const ACTION_TYPE_PATTERN = /^[a-z0-9][a-z0-9_.:-]{1,78}[a-z0-9]$/i;
const AGENT_ID_PATTERN = /^[a-z0-9][a-z0-9_.:-]{1,78}[a-z0-9]$/i;
const DEFAULT_TTL_MINUTES = 24 * 60;
const MIN_TTL_MINUTES = 5;
const MAX_TTL_MINUTES = 30 * 24 * 60;

const nowIso = () => new Date().toISOString();

const toIsoString = (value: string | Date | null | undefined): string | null => {
  if (value === null || value === undefined) return null;
  return value instanceof Date ? value.toISOString() : String(value);
};

const cleanText = (value: unknown, max = 500) =>
  String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

const normalizeActionType = (value: unknown) => {
  const normalized = String(value ?? "").trim().toLowerCase();
  if (!ACTION_TYPE_PATTERN.test(normalized)) throw new SecurityError(400, "APPROVAL_ACTION_TYPE_INVALID");
  return normalized;
};

const normalizeAgentId = (value: unknown, fallback: string) => {
  const raw = value ? String(value).trim().toLowerCase() : fallback;
  if (!AGENT_ID_PATTERN.test(raw)) throw new SecurityError(400, "APPROVAL_AGENT_ID_INVALID");
  return raw;
};

const normalizeRisk = (value: unknown): ApprovalRiskLevel => {
  if (value === undefined || value === null || value === "") return "medium";
  const normalized = String(value).trim().toLowerCase() as ApprovalRiskLevel;
  if (!VALID_RISK.includes(normalized)) throw new SecurityError(400, "APPROVAL_RISK_INVALID");
  return normalized;
};

const normalizeTtlMinutes = (value: unknown) => {
  if (value === undefined || value === null || value === "") return DEFAULT_TTL_MINUTES;
  const minutes = Math.round(Number(value));
  if (!Number.isFinite(minutes)) return DEFAULT_TTL_MINUTES;
  return Math.max(MIN_TTL_MINUTES, Math.min(MAX_TTL_MINUTES, minutes));
};

// Stable JSON for hashing: object keys sorted recursively so semantically
// identical payloads collide on the dedup index regardless of key order.
const canonicalize = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    return Object.keys(value as Record<string, unknown>)
      .sort()
      .reduce<Record<string, unknown>>((acc, key) => {
        acc[key] = canonicalize((value as Record<string, unknown>)[key]);
        return acc;
      }, {});
  }
  return value;
};

const computePayloadHash = (actionType: string, tenantId: string, propertyId: string | null, payload: Record<string, unknown>) => {
  const canonical = JSON.stringify(canonicalize(payload ?? {}));
  return crypto
    .createHash("sha256")
    .update(`${actionType}|${tenantId}|${propertyId ?? ""}|${canonical}`)
    .digest("hex");
};

const safeParseObject = (value: string | null): Record<string, unknown> => {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

const safeParseObjectOrNull = (value: string | null): Record<string, unknown> | null => {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

const fromRow = (row: ApprovalRequestRow): ApprovalRequestRecord => ({
  id: row.id,
  tenantId: row.tenant_id,
  organizationId: row.organization_id,
  propertyId: row.property_id || null,
  agentId: row.agent_id,
  proposedByActor: row.proposed_by_actor,
  proposedByRole: row.proposed_by_role || null,
  actionType: row.action_type,
  targetEntityType: row.target_entity_type || null,
  targetEntityId: row.target_entity_id || null,
  payload: safeParseObject(row.payload_json),
  payloadHash: row.payload_hash,
  reason: row.reason || null,
  riskLevel: row.risk_level,
  status: row.status,
  decidedByActor: row.decided_by_actor || null,
  decidedAt: toIsoString(row.decided_at),
  decisionNote: row.decision_note || null,
  executionStatus: row.execution_status,
  executionResult: safeParseObjectOrNull(row.execution_result_json),
  executionError: row.execution_error || null,
  executedAt: toIsoString(row.executed_at),
  expiresAt: toIsoString(row.expires_at),
  createdAt: toIsoString(row.created_at) ?? nowIso(),
  updatedAt: toIsoString(row.updated_at) ?? nowIso(),
});

const isServicePrincipal = (context: AuthContext) => context.isServicePrincipal === true;

const assertSuperadmin = (context: AuthContext) => {
  if (context.securityRole !== "SUPER_ADMIN_ROOMIX") {
    throw new SecurityError(403, "SUPERADMIN_REQUIRED");
  }
};

// Who may raise a proposal: an agent service principal (the normal path) or a
// superadmin (manual/testing). A regular human user cannot create proposals.
const assertCanPropose = (context: AuthContext) => {
  if (isServicePrincipal(context) || context.securityRole === "SUPER_ADMIN_ROOMIX") return;
  throw new SecurityError(403, "APPROVAL_PROPOSE_FORBIDDEN");
};

// Who may read the queue: a superadmin (Console) or the proposing agent (RPC).
const assertCanRead = (context: AuthContext) => {
  if (isServicePrincipal(context) || context.securityRole === "SUPER_ADMIN_ROOMIX") return;
  throw new SecurityError(403, "SUPERADMIN_REQUIRED");
};

const assertPropertyAccess = (context: AuthContext, propertyId: string) => {
  if (context.securityRole === "SUPER_ADMIN_ROOMIX" || context.canAccessAllProperties) return;
  if (!context.allowedPropertyIds.includes(propertyId)) throw new SecurityError(403, "PROPERTY_FORBIDDEN");
};

const assertNotSelfApproval = (context: AuthContext, row: ApprovalRequestRow) => {
  if (row.proposed_by_actor === context.actorUserId) {
    throw new SecurityError(403, "APPROVAL_SELF_DECISION_FORBIDDEN");
  }
};

const proposedByRole = (context: AuthContext) => String(context.securityRole || context.role || "");

const expiresAtIso = (input: CreateApprovalRequestInput) =>
  new Date(Date.now() + normalizeTtlMinutes(input.expiresInMinutes) * 60_000).toISOString();

export const createSqliteApprovalRequestStore = (db: RoomixDatabase = openRoomixDatabase()): ApprovalRequestStore => {
  // property_id is optional (property-agnostic actions such as insight.publish
  // carry NULL); when provided we enforce tenant isolation and, for human
  // proposers, per-property access.
  const resolveScope = (context: AuthContext, propertyId: string | null | undefined) => {
    if (!propertyId) {
      return { propertyId: null as string | null, organizationId: context.organizationId };
    }
    const row = db
      .prepare(
        `SELECT id, tenant_id, organization_id
         FROM properties
         WHERE id = ? AND tenant_id = ? AND status = 'active' AND deleted_at IS NULL
         LIMIT 1`,
      )
      .get(propertyId, context.tenantId) as PropertyRow | undefined;
    if (!row) throw new SecurityError(404, "PROPERTY_NOT_FOUND");
    if (!isServicePrincipal(context)) assertPropertyAccess(context, propertyId);
    return { propertyId: row.id, organizationId: row.organization_id };
  };

  const expireStale = (context: AuthContext) => {
    db.prepare(
      `UPDATE approval_requests
       SET status = 'expired', updated_at = ?
       WHERE tenant_id = ? AND status = 'pending' AND expires_at IS NOT NULL AND expires_at < ?`,
    ).run(nowIso(), context.tenantId, nowIso());
  };

  const getRow = (context: AuthContext, id: string) =>
    db
      .prepare("SELECT * FROM approval_requests WHERE id = ? AND tenant_id = ? LIMIT 1")
      .get(id, context.tenantId) as ApprovalRequestRow | undefined;

  return {
    async create(context, input) {
      assertCanPropose(context);
      const actionType = normalizeActionType(input.actionType);
      const agentId = normalizeAgentId(
        input.agentId,
        context.actorUserId.startsWith("agent:") ? context.actorUserId.slice("agent:".length) : context.actorUserId,
      );
      const scope = resolveScope(context, input.propertyId ?? null);
      const payload = input.payload && typeof input.payload === "object" && !Array.isArray(input.payload) ? input.payload : {};
      const payloadHash = computePayloadHash(actionType, context.tenantId, scope.propertyId, payload);
      const reason = cleanText(input.reason, 1000) || null;
      const riskLevel = normalizeRisk(input.riskLevel);
      const targetEntityType = input.targetEntityType ? cleanText(input.targetEntityType, 120) : null;
      const targetEntityId = input.targetEntityId ? cleanText(input.targetEntityId, 200) : null;

      expireStale(context);
      const existing = db
        .prepare(
          `SELECT * FROM approval_requests
           WHERE tenant_id = ? AND agent_id = ? AND action_type = ? AND payload_hash = ? AND status = 'pending'
           ORDER BY created_at DESC LIMIT 1`,
        )
        .get(context.tenantId, agentId, actionType, payloadHash) as ApprovalRequestRow | undefined;
      if (existing) return fromRow(existing);

      const id = `approval-${crypto.randomUUID()}`;
      const createdAt = nowIso();
      db.prepare(
        `INSERT INTO approval_requests (
          id, tenant_id, organization_id, property_id, agent_id, proposed_by_actor, proposed_by_role,
          action_type, target_entity_type, target_entity_id, payload_json, payload_hash, reason,
          risk_level, status, execution_status, expires_at, created_at, updated_at
        )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'none', ?, ?, ?)`,
      ).run(
        id,
        context.tenantId,
        scope.organizationId,
        scope.propertyId,
        agentId,
        context.actorUserId,
        proposedByRole(context),
        actionType,
        targetEntityType,
        targetEntityId,
        JSON.stringify(payload),
        payloadHash,
        reason,
        riskLevel,
        expiresAtIso(input),
        createdAt,
        createdAt,
      );
      const inserted = db.prepare("SELECT * FROM approval_requests WHERE id = ? AND tenant_id = ?").get(id, context.tenantId) as ApprovalRequestRow;
      return fromRow(inserted);
    },

    async list(context, input = {}) {
      assertCanRead(context);
      expireStale(context);
      const limit = Math.max(1, Math.min(500, Math.round(input.limit ?? 100)));
      const status = input.status && input.status !== "all" ? input.status : null;
      if (status && !VALID_STATUSES.includes(status)) throw new SecurityError(400, "APPROVAL_STATUS_INVALID");

      const principalFilter = isServicePrincipal(context)
        ? context.actorUserId
        : null;
      const rows = db
        .prepare(
          `SELECT * FROM approval_requests
           WHERE tenant_id = ?
             AND (? IS NULL OR status = ?)
             AND (? IS NULL OR proposed_by_actor = ?)
           ORDER BY created_at DESC
           LIMIT ?`,
        )
        .all(context.tenantId, status, status, principalFilter, principalFilter, limit) as ApprovalRequestRow[];
      return rows.map(fromRow);
    },

    async getById(context, id) {
      assertCanRead(context);
      expireStale(context);
      const row = getRow(context, id);
      if (!row) throw new SecurityError(404, "APPROVAL_NOT_FOUND");
      if (isServicePrincipal(context) && row.proposed_by_actor !== context.actorUserId) {
        throw new SecurityError(404, "APPROVAL_NOT_FOUND");
      }
      return fromRow(row);
    },

    async approve(context, id, input = {}) {
      assertSuperadmin(context);
      expireStale(context);
      const row = getRow(context, id);
      if (!row) throw new SecurityError(404, "APPROVAL_NOT_FOUND");
      assertNotSelfApproval(context, row);
      if (row.status !== "pending") throw new SecurityError(409, "APPROVAL_NOT_PENDING");
      const note = input.note === undefined || input.note === null ? null : cleanText(input.note, 1000) || null;
      db.prepare(
        `UPDATE approval_requests
         SET status = 'approved', decided_by_actor = ?, decided_at = ?, decision_note = COALESCE(?, decision_note), updated_at = ?
         WHERE id = ? AND tenant_id = ? AND status = 'pending'`,
      ).run(context.actorUserId, nowIso(), note, nowIso(), id, context.tenantId);
      return fromRow(getRow(context, id) as ApprovalRequestRow);
    },

    async reject(context, id, input = {}) {
      assertSuperadmin(context);
      expireStale(context);
      const row = getRow(context, id);
      if (!row) throw new SecurityError(404, "APPROVAL_NOT_FOUND");
      assertNotSelfApproval(context, row);
      if (row.status !== "pending") throw new SecurityError(409, "APPROVAL_NOT_PENDING");
      const note = input.note === undefined || input.note === null ? null : cleanText(input.note, 1000) || null;
      db.prepare(
        `UPDATE approval_requests
         SET status = 'rejected', decided_by_actor = ?, decided_at = ?, decision_note = COALESCE(?, decision_note), updated_at = ?
         WHERE id = ? AND tenant_id = ? AND status = 'pending'`,
      ).run(context.actorUserId, nowIso(), note, nowIso(), id, context.tenantId);
      return fromRow(getRow(context, id) as ApprovalRequestRow);
    },

    async markExecutionStarted(context, id) {
      const row = getRow(context, id);
      if (!row) throw new SecurityError(404, "APPROVAL_NOT_FOUND");
      if (row.status !== "approved") throw new SecurityError(409, "APPROVAL_NOT_APPROVED");
      db.prepare(
        `UPDATE approval_requests
         SET execution_status = 'executing', updated_at = ?
         WHERE id = ? AND tenant_id = ? AND status = 'approved' AND execution_status IN ('none', 'failed')`,
      ).run(nowIso(), id, context.tenantId);
      return fromRow(getRow(context, id) as ApprovalRequestRow);
    },

    async markExecutionResult(context, id, input) {
      const row = getRow(context, id);
      if (!row) throw new SecurityError(404, "APPROVAL_NOT_FOUND");
      if (row.status !== "approved") throw new SecurityError(409, "APPROVAL_NOT_APPROVED");
      const execStatus: ApprovalExecutionStatus = input.status === "executed" ? "executed" : "failed";
      const resultJson = input.result ? JSON.stringify(input.result) : null;
      const error = input.error ? cleanText(input.error, 1000) : null;
      db.prepare(
        `UPDATE approval_requests
         SET execution_status = ?, execution_result_json = ?, execution_error = ?, executed_at = ?, updated_at = ?
         WHERE id = ? AND tenant_id = ? AND status = 'approved'`,
      ).run(execStatus, resultJson, error, nowIso(), nowIso(), id, context.tenantId);
      return fromRow(getRow(context, id) as ApprovalRequestRow);
    },
  };
};

export const createPostgresApprovalRequestStore = (pool: RoomixPostgresPool = openPostgresPool()): ApprovalRequestStore => {
  const resolveScope = async (context: AuthContext, propertyId: string | null | undefined) => {
    if (!propertyId) {
      return { propertyId: null as string | null, organizationId: context.organizationId };
    }
    const result = await pool.query<PropertyRow>(
      `SELECT id, tenant_id, organization_id
       FROM properties
       WHERE id = $1 AND tenant_id = $2 AND status = 'active' AND deleted_at IS NULL
       LIMIT 1`,
      [propertyId, context.tenantId],
    );
    const row = result.rows[0];
    if (!row) throw new SecurityError(404, "PROPERTY_NOT_FOUND");
    if (!isServicePrincipal(context)) assertPropertyAccess(context, propertyId);
    return { propertyId: row.id, organizationId: row.organization_id };
  };

  const expireStale = async (context: AuthContext) => {
    await pool.query(
      `UPDATE approval_requests
       SET status = 'expired', updated_at = now()
       WHERE tenant_id = $1 AND status = 'pending' AND expires_at IS NOT NULL AND expires_at < now()`,
      [context.tenantId],
    );
  };

  const getRow = async (context: AuthContext, id: string) => {
    const result = await pool.query<ApprovalRequestRow>(
      "SELECT * FROM approval_requests WHERE id = $1 AND tenant_id = $2 LIMIT 1",
      [id, context.tenantId],
    );
    return result.rows[0];
  };

  return {
    async create(context, input) {
      assertCanPropose(context);
      const actionType = normalizeActionType(input.actionType);
      const agentId = normalizeAgentId(
        input.agentId,
        context.actorUserId.startsWith("agent:") ? context.actorUserId.slice("agent:".length) : context.actorUserId,
      );
      const scope = await resolveScope(context, input.propertyId ?? null);
      const payload = input.payload && typeof input.payload === "object" && !Array.isArray(input.payload) ? input.payload : {};
      const payloadHash = computePayloadHash(actionType, context.tenantId, scope.propertyId, payload);
      const reason = cleanText(input.reason, 1000) || null;
      const riskLevel = normalizeRisk(input.riskLevel);
      const targetEntityType = input.targetEntityType ? cleanText(input.targetEntityType, 120) : null;
      const targetEntityId = input.targetEntityId ? cleanText(input.targetEntityId, 200) : null;

      await expireStale(context);
      const existing = await pool.query<ApprovalRequestRow>(
        `SELECT * FROM approval_requests
         WHERE tenant_id = $1 AND agent_id = $2 AND action_type = $3 AND payload_hash = $4 AND status = 'pending'
         ORDER BY created_at DESC LIMIT 1`,
        [context.tenantId, agentId, actionType, payloadHash],
      );
      if (existing.rows[0]) return fromRow(existing.rows[0]);

      const id = `approval-${crypto.randomUUID()}`;
      const result = await pool.query<ApprovalRequestRow>(
        `INSERT INTO approval_requests (
          id, tenant_id, organization_id, property_id, agent_id, proposed_by_actor, proposed_by_role,
          action_type, target_entity_type, target_entity_id, payload_json, payload_hash, reason,
          risk_level, status, execution_status, expires_at
        )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'pending', 'none', $15)
         RETURNING *`,
        [
          id,
          context.tenantId,
          scope.organizationId,
          scope.propertyId,
          agentId,
          context.actorUserId,
          proposedByRole(context),
          actionType,
          targetEntityType,
          targetEntityId,
          JSON.stringify(payload),
          payloadHash,
          reason,
          riskLevel,
          expiresAtIso(input),
        ],
      );
      return fromRow(result.rows[0]);
    },

    async list(context, input = {}) {
      assertCanRead(context);
      await expireStale(context);
      const limit = Math.max(1, Math.min(500, Math.round(input.limit ?? 100)));
      const status = input.status && input.status !== "all" ? input.status : null;
      if (status && !VALID_STATUSES.includes(status)) throw new SecurityError(400, "APPROVAL_STATUS_INVALID");
      const principalFilter = isServicePrincipal(context) ? context.actorUserId : null;
      const result = await pool.query<ApprovalRequestRow>(
        `SELECT * FROM approval_requests
         WHERE tenant_id = $1
           AND ($2::text IS NULL OR status = $2)
           AND ($3::text IS NULL OR proposed_by_actor = $3)
         ORDER BY created_at DESC
         LIMIT $4`,
        [context.tenantId, status, principalFilter, limit],
      );
      return result.rows.map(fromRow);
    },

    async getById(context, id) {
      assertCanRead(context);
      await expireStale(context);
      const row = await getRow(context, id);
      if (!row) throw new SecurityError(404, "APPROVAL_NOT_FOUND");
      if (isServicePrincipal(context) && row.proposed_by_actor !== context.actorUserId) {
        throw new SecurityError(404, "APPROVAL_NOT_FOUND");
      }
      return fromRow(row);
    },

    async approve(context, id, input = {}) {
      assertSuperadmin(context);
      await expireStale(context);
      const row = await getRow(context, id);
      if (!row) throw new SecurityError(404, "APPROVAL_NOT_FOUND");
      assertNotSelfApproval(context, row);
      if (row.status !== "pending") throw new SecurityError(409, "APPROVAL_NOT_PENDING");
      const note = input.note === undefined || input.note === null ? null : cleanText(input.note, 1000) || null;
      const result = await pool.query<ApprovalRequestRow>(
        `UPDATE approval_requests
         SET status = 'approved', decided_by_actor = $1, decided_at = now(), decision_note = COALESCE($2, decision_note), updated_at = now()
         WHERE id = $3 AND tenant_id = $4 AND status = 'pending'
         RETURNING *`,
        [context.actorUserId, note, id, context.tenantId],
      );
      return fromRow(result.rows[0]);
    },

    async reject(context, id, input = {}) {
      assertSuperadmin(context);
      await expireStale(context);
      const row = await getRow(context, id);
      if (!row) throw new SecurityError(404, "APPROVAL_NOT_FOUND");
      assertNotSelfApproval(context, row);
      if (row.status !== "pending") throw new SecurityError(409, "APPROVAL_NOT_PENDING");
      const note = input.note === undefined || input.note === null ? null : cleanText(input.note, 1000) || null;
      const result = await pool.query<ApprovalRequestRow>(
        `UPDATE approval_requests
         SET status = 'rejected', decided_by_actor = $1, decided_at = now(), decision_note = COALESCE($2, decision_note), updated_at = now()
         WHERE id = $3 AND tenant_id = $4 AND status = 'pending'
         RETURNING *`,
        [context.actorUserId, note, id, context.tenantId],
      );
      return fromRow(result.rows[0]);
    },

    async markExecutionStarted(context, id) {
      const row = await getRow(context, id);
      if (!row) throw new SecurityError(404, "APPROVAL_NOT_FOUND");
      if (row.status !== "approved") throw new SecurityError(409, "APPROVAL_NOT_APPROVED");
      const result = await pool.query<ApprovalRequestRow>(
        `UPDATE approval_requests
         SET execution_status = 'executing', updated_at = now()
         WHERE id = $1 AND tenant_id = $2 AND status = 'approved' AND execution_status IN ('none', 'failed')
         RETURNING *`,
        [id, context.tenantId],
      );
      return fromRow(result.rows[0] ?? row);
    },

    async markExecutionResult(context, id, input) {
      const row = await getRow(context, id);
      if (!row) throw new SecurityError(404, "APPROVAL_NOT_FOUND");
      if (row.status !== "approved") throw new SecurityError(409, "APPROVAL_NOT_APPROVED");
      const execStatus: ApprovalExecutionStatus = input.status === "executed" ? "executed" : "failed";
      const resultJson = input.result ? JSON.stringify(input.result) : null;
      const error = input.error ? cleanText(input.error, 1000) : null;
      const result = await pool.query<ApprovalRequestRow>(
        `UPDATE approval_requests
         SET execution_status = $1, execution_result_json = $2, execution_error = $3, executed_at = now(), updated_at = now()
         WHERE id = $4 AND tenant_id = $5 AND status = 'approved'
         RETURNING *`,
        [execStatus, resultJson, error, id, context.tenantId],
      );
      return fromRow(result.rows[0] ?? row);
    },
  };
};

export const createConfiguredApprovalRequestStore = () =>
  getDatabaseProvider() === "postgres"
    ? createPostgresApprovalRequestStore()
    : createSqliteApprovalRequestStore();
