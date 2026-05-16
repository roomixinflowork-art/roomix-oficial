import crypto from "node:crypto";
import {
  closePostgresPool,
  getDatabaseProvider,
  openPostgresPool,
  openRoomixDatabase,
  type RoomixDatabase,
  type RoomixPostgresPool,
} from "../db/database.ts";
import {
  sanitizeAuditDetails,
  SecurityError,
  type AuthContext,
} from "../security.ts";
import { redactAgentSensitiveData } from "./safety.ts";
import type { RoomixAgentCode, RoomixAgentToolName } from "./types.ts";

export type AgentRecommendationType =
  | "operational_health"
  | "customer_success"
  | "security"
  | "configuration"
  | "automation_opportunity"
  | "onboarding"
  | "billing"
  | "integration";

export type AgentRecommendationPriority = "low" | "medium" | "high" | "critical";
export type AgentRecommendationStatus = "open" | "in_review" | "copied" | "resolved" | "dismissed";

export type AgentRecommendation = {
  id: string;
  tenantId: string;
  accountId?: string;
  accountName?: string;
  propertyId?: string;
  propertyName?: string;
  sourceAgent: RoomixAgentCode | string;
  sourceTool?: RoomixAgentToolName | string;
  sourceRunId?: string;
  type: AgentRecommendationType;
  priority: AgentRecommendationPriority;
  status: AgentRecommendationStatus;
  title: string;
  summary: string;
  reason?: string;
  recommendedAction: string;
  messageSuggestion?: string;
  trainingTopics: string[];
  automationOpportunities: string[];
  detectedRisks: string[];
  evidence: Record<string, unknown>;
  assignedTo?: string;
  createdBy?: string;
  createdAt?: string;
  updatedAt?: string;
  resolvedAt?: string;
  dismissedAt?: string;
};

export type AgentRecommendationInput = {
  context: AuthContext;
  propertyId?: string | null;
  sourceAgent: RoomixAgentCode | string;
  sourceTool?: RoomixAgentToolName | string;
  sourceRunId?: string;
  type: AgentRecommendationType;
  priority: AgentRecommendationPriority;
  status?: AgentRecommendationStatus;
  title: string;
  summary: string;
  reason?: string;
  recommendedAction: string;
  messageSuggestion?: string;
  trainingTopics?: string[];
  automationOpportunities?: string[];
  detectedRisks?: string[];
  evidence?: Record<string, unknown>;
  assignedTo?: string;
  createdBy?: string;
};

export type AgentRecommendationFilters = {
  propertyId?: string;
  type?: AgentRecommendationType | string;
  priority?: AgentRecommendationPriority | string;
  status?: AgentRecommendationStatus | "active" | "all" | string;
  sourceAgent?: string;
  search?: string;
  dateFrom?: string;
  dateTo?: string;
  limit?: unknown;
};

export type AgentRecommendationsStore = {
  provider: "sqlite" | "postgres";
  close(): Promise<void>;
  createAgentRecommendation(input: AgentRecommendationInput): Promise<AgentRecommendation>;
  upsertAgentRecommendation(input: AgentRecommendationInput): Promise<AgentRecommendation>;
  listAgentRecommendations(context: AuthContext, filters?: AgentRecommendationFilters): Promise<AgentRecommendation[]>;
  getAgentRecommendationById(context: AuthContext, id: string): Promise<AgentRecommendation | null>;
  updateAgentRecommendationStatus(
    context: AuthContext,
    id: string,
    status: AgentRecommendationStatus,
  ): Promise<AgentRecommendation>;
  dismissAgentRecommendation(context: AuthContext, id: string): Promise<AgentRecommendation>;
  resolveAgentRecommendation(context: AuthContext, id: string): Promise<AgentRecommendation>;
};

type AgentRecommendationRow = {
  id: string;
  tenant_id: string;
  organization_id?: string | null;
  account_name?: string | null;
  property_id?: string | null;
  property_name?: string | null;
  source_agent: string;
  source_tool?: string | null;
  source_run_id?: string | null;
  type: AgentRecommendationType;
  priority: AgentRecommendationPriority;
  status: AgentRecommendationStatus;
  title: string;
  summary: string;
  reason?: string | null;
  recommended_action: string;
  message_suggestion?: string | null;
  training_topics_json?: unknown;
  automation_opportunities_json?: unknown;
  detected_risks_json?: unknown;
  evidence_json?: unknown;
  assigned_to?: string | null;
  created_by?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  resolved_at?: string | null;
  dismissed_at?: string | null;
};

type PropertyScope = {
  organizationId?: string;
  propertyId?: string;
  propertyName?: string;
};

const RECOMMENDATION_TYPES: AgentRecommendationType[] = [
  "operational_health",
  "customer_success",
  "security",
  "configuration",
  "automation_opportunity",
  "onboarding",
  "billing",
  "integration",
];

const PRIORITIES: AgentRecommendationPriority[] = ["low", "medium", "high", "critical"];
const STATUSES: AgentRecommendationStatus[] = ["open", "in_review", "copied", "resolved", "dismissed"];
const ACTIVE_STATUSES: AgentRecommendationStatus[] = ["open", "in_review", "copied"];

const nowIso = () => new Date().toISOString();

const assertSuperadmin = (context: AuthContext) => {
  if (context.securityRole !== "SUPER_ADMIN_ROOMIX") {
    throw new SecurityError(403, "SUPERADMIN_REQUIRED");
  }
};

const normalizeLimit = (value: unknown, fallback = 50, max = 100) => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(Math.floor(parsed), 1), max);
};

const cleanText = (value: unknown, max = 600) =>
  String(value || "")
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

const safeArray = (value: unknown, maxItems = 12, maxText = 220) =>
  Array.isArray(value)
    ? Array.from(new Set(value.map((item) => cleanText(item, maxText)).filter(Boolean))).slice(0, maxItems)
    : [];

const safeEvidence = (value: unknown) => {
  const redacted = redactAgentSensitiveData(sanitizeAuditDetails(value) || value || {});
  const record =
    redacted && typeof redacted === "object" && !Array.isArray(redacted)
      ? (redacted as Record<string, unknown>)
      : { value: redacted };
  const json = JSON.stringify(record);
  if (json.length <= 8000) return record;
  return {
    summary: "Evidence truncated before persistence.",
    keys: Object.keys(record).slice(0, 20),
  };
};

const safeJson = (value: unknown) => JSON.stringify(redactAgentSensitiveData(value) || {});

const parseJson = (value: unknown, fallback: unknown) => {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "object") return redactAgentSensitiveData(value) || fallback;
  try {
    return redactAgentSensitiveData(JSON.parse(String(value))) || fallback;
  } catch {
    return fallback;
  }
};

const parseJsonArray = (value: unknown) => safeArray(parseJson(value, []));

const normalizeType = (value: unknown): AgentRecommendationType => {
  const type = String(value || "") as AgentRecommendationType;
  if (!RECOMMENDATION_TYPES.includes(type)) throw new SecurityError(400, "AGENT_RECOMMENDATION_TYPE_INVALID");
  return type;
};

const normalizePriority = (value: unknown): AgentRecommendationPriority => {
  const priority = String(value || "medium") as AgentRecommendationPriority;
  if (!PRIORITIES.includes(priority)) throw new SecurityError(400, "AGENT_RECOMMENDATION_PRIORITY_INVALID");
  return priority;
};

const normalizeStatus = (value: unknown, fallback: AgentRecommendationStatus = "open"): AgentRecommendationStatus => {
  const status = String(value || fallback) as AgentRecommendationStatus;
  if (!STATUSES.includes(status)) throw new SecurityError(400, "AGENT_RECOMMENDATION_STATUS_INVALID");
  return status;
};

const normalizeInput = (input: AgentRecommendationInput, scope: PropertyScope) => {
  const title = cleanText(input.title, 180);
  const recommendedAction = cleanText(input.recommendedAction, 900);
  if (!title) throw new SecurityError(400, "AGENT_RECOMMENDATION_TITLE_REQUIRED");
  if (!recommendedAction) throw new SecurityError(400, "AGENT_RECOMMENDATION_ACTION_REQUIRED");
  return {
    id: crypto.randomUUID(),
    tenantId: input.context.tenantId,
    organizationId: scope.organizationId || input.context.organizationId || null,
    propertyId: scope.propertyId || null,
    sourceAgent: cleanText(input.sourceAgent, 120) || "unknown",
    sourceTool: input.sourceTool ? cleanText(input.sourceTool, 120) : null,
    sourceRunId: input.sourceRunId ? cleanText(input.sourceRunId, 120) : null,
    type: normalizeType(input.type),
    priority: normalizePriority(input.priority),
    status: normalizeStatus(input.status),
    title,
    summary: cleanText(input.summary || title, 900),
    reason: input.reason ? cleanText(input.reason, 900) : null,
    recommendedAction,
    messageSuggestion: input.messageSuggestion ? cleanText(input.messageSuggestion, 1400) : null,
    trainingTopics: safeArray(input.trainingTopics),
    automationOpportunities: safeArray(input.automationOpportunities),
    detectedRisks: safeArray(input.detectedRisks),
    evidence: safeEvidence(input.evidence || {}),
    assignedTo: input.assignedTo ? cleanText(input.assignedTo, 120) : null,
    createdBy: input.createdBy || input.context.actorUserId,
  };
};

const recommendationFromRow = (row: AgentRecommendationRow): AgentRecommendation => ({
  id: row.id,
  tenantId: row.tenant_id,
  accountId: row.organization_id || undefined,
  accountName: row.account_name || undefined,
  propertyId: row.property_id || undefined,
  propertyName: row.property_name || undefined,
  sourceAgent: row.source_agent,
  sourceTool: row.source_tool || undefined,
  sourceRunId: row.source_run_id || undefined,
  type: row.type,
  priority: row.priority,
  status: row.status,
  title: row.title,
  summary: row.summary,
  reason: row.reason || undefined,
  recommendedAction: row.recommended_action,
  messageSuggestion: row.message_suggestion || undefined,
  trainingTopics: parseJsonArray(row.training_topics_json),
  automationOpportunities: parseJsonArray(row.automation_opportunities_json),
  detectedRisks: parseJsonArray(row.detected_risks_json),
  evidence: parseJson(row.evidence_json, {}) as Record<string, unknown>,
  assignedTo: row.assigned_to || undefined,
  createdBy: row.created_by || undefined,
  createdAt: row.created_at || undefined,
  updatedAt: row.updated_at || undefined,
  resolvedAt: row.resolved_at || undefined,
  dismissedAt: row.dismissed_at || undefined,
});

const statusTimeColumns = (status: AgentRecommendationStatus) => ({
  resolvedAt: status === "resolved" ? nowIso() : null,
  dismissedAt: status === "dismissed" ? nowIso() : null,
});

const isMissingRecommendationTableError = (error: unknown) =>
  error instanceof Error &&
  /agent_recommendations|no such table|does not exist|relation .* does not exist/i.test(error.message);

const runSafely = async <T>(fallback: T, fn: () => Promise<T> | T): Promise<T> => {
  try {
    return await fn();
  } catch (error) {
    if (isMissingRecommendationTableError(error)) return fallback;
    throw error;
  }
};

export const createSqliteAgentRecommendationsStore = (
  db: RoomixDatabase = openRoomixDatabase(),
): AgentRecommendationsStore => {
  const resolvePropertyScope = (context: AuthContext, propertyId?: string | null): PropertyScope => {
    if (!propertyId) return { organizationId: context.organizationId || undefined };
    const row = db
      .prepare(
        `SELECT id, organization_id, name
           FROM properties
          WHERE id = ? AND tenant_id = ? AND status = 'active' AND deleted_at IS NULL
          LIMIT 1`,
      )
      .get(propertyId, context.tenantId) as { id: string; organization_id: string; name: string } | undefined;
    if (!row) throw new SecurityError(404, "PROPERTY_NOT_FOUND");
    return { organizationId: row.organization_id, propertyId: row.id, propertyName: row.name };
  };

  const readById = (context: AuthContext, id: string) =>
    db
      .prepare(
        `SELECT ar.*, p.name AS property_name, o.name AS account_name
           FROM agent_recommendations ar
           LEFT JOIN properties p ON p.id = ar.property_id
            AND p.tenant_id = ar.tenant_id
            AND p.organization_id = ar.organization_id
           LEFT JOIN organizations o ON o.id = ar.organization_id AND o.tenant_id = ar.tenant_id
          WHERE ar.id = ? AND ar.tenant_id = ? AND ar.deleted_at IS NULL
          LIMIT 1`,
      )
      .get(id, context.tenantId) as AgentRecommendationRow | undefined;

  const recordRecommendationAudit = (
    context: AuthContext,
    recommendation: AgentRecommendation,
    action: string,
    metadata: Record<string, unknown> = {},
  ) => {
    db.prepare(
      `INSERT INTO agent_audit_logs (
        id, tenant_id, organization_id, property_id, user_id, agent_code, action, severity, metadata_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      crypto.randomUUID(),
      context.tenantId,
      recommendation.accountId || context.organizationId,
      recommendation.propertyId || null,
      context.actorUserId,
      recommendation.sourceAgent,
      action,
      "info",
      safeJson({
        recommendationId: recommendation.id,
        status: recommendation.status,
        type: recommendation.type,
        priority: recommendation.priority,
        ...metadata,
      }),
      nowIso(),
    );
  };

  const findDuplicate = (data: ReturnType<typeof normalizeInput>) =>
    db
      .prepare(
        `SELECT ar.*, p.name AS property_name, o.name AS account_name
           FROM agent_recommendations ar
           LEFT JOIN properties p ON p.id = ar.property_id
            AND p.tenant_id = ar.tenant_id
            AND p.organization_id = ar.organization_id
           LEFT JOIN organizations o ON o.id = ar.organization_id AND o.tenant_id = ar.tenant_id
          WHERE ar.tenant_id = ?
            AND ((ar.organization_id IS NULL AND ? IS NULL) OR ar.organization_id = ?)
            AND ((ar.property_id IS NULL AND ? IS NULL) OR ar.property_id = ?)
            AND ar.type = ?
            AND lower(ar.title) = lower(?)
            AND ar.status IN ('open', 'in_review', 'copied')
            AND ar.deleted_at IS NULL
          ORDER BY ar.updated_at DESC
          LIMIT 1`,
      )
      .get(
        data.tenantId,
        data.organizationId,
        data.organizationId,
        data.propertyId,
        data.propertyId,
        data.type,
        data.title,
      ) as AgentRecommendationRow | undefined;

  const insertRecommendation = (context: AuthContext, data: ReturnType<typeof normalizeInput>) => {
    const timestamp = nowIso();
    const times = statusTimeColumns(data.status);
    db.prepare(
      `INSERT INTO agent_recommendations (
        id, tenant_id, organization_id, property_id, source_agent, source_tool, source_run_id,
        type, priority, status, title, summary, reason, recommended_action, message_suggestion,
        training_topics_json, automation_opportunities_json, detected_risks_json, evidence_json,
        assigned_to, created_by, created_at, updated_at, resolved_at, dismissed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      data.id,
      data.tenantId,
      data.organizationId,
      data.propertyId,
      data.sourceAgent,
      data.sourceTool,
      data.sourceRunId,
      data.type,
      data.priority,
      data.status,
      data.title,
      data.summary,
      data.reason,
      data.recommendedAction,
      data.messageSuggestion,
      safeJson(data.trainingTopics),
      safeJson(data.automationOpportunities),
      safeJson(data.detectedRisks),
      safeJson(data.evidence),
      data.assignedTo,
      data.createdBy,
      timestamp,
      timestamp,
      times.resolvedAt,
      times.dismissedAt,
    );
    const row = readById(context, data.id);
    if (!row) throw new SecurityError(500, "AGENT_RECOMMENDATION_CREATE_FAILED");
    const recommendation = recommendationFromRow(row);
    recordRecommendationAudit(context, recommendation, "agent_recommendation_created");
    return recommendation;
  };

  const updateExisting = (
    context: AuthContext,
    id: string,
    data: ReturnType<typeof normalizeInput>,
  ) => {
    const timestamp = nowIso();
    db.prepare(
      `UPDATE agent_recommendations
          SET source_agent = ?,
              source_tool = ?,
              source_run_id = ?,
              priority = ?,
              summary = ?,
              reason = ?,
              recommended_action = ?,
              message_suggestion = ?,
              training_topics_json = ?,
              automation_opportunities_json = ?,
              detected_risks_json = ?,
              evidence_json = ?,
              assigned_to = COALESCE(?, assigned_to),
              updated_at = ?
        WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL`,
    ).run(
      data.sourceAgent,
      data.sourceTool,
      data.sourceRunId,
      data.priority,
      data.summary,
      data.reason,
      data.recommendedAction,
      data.messageSuggestion,
      safeJson(data.trainingTopics),
      safeJson(data.automationOpportunities),
      safeJson(data.detectedRisks),
      safeJson(data.evidence),
      data.assignedTo,
      timestamp,
      id,
      data.tenantId,
    );
    const row = readById(context, id);
    if (!row) throw new SecurityError(404, "AGENT_RECOMMENDATION_NOT_FOUND");
    const recommendation = recommendationFromRow(row);
    recordRecommendationAudit(context, recommendation, "agent_recommendation_updated", { deduplicated: true });
    return recommendation;
  };

  const updateStatus = (context: AuthContext, id: string, status: AgentRecommendationStatus) => {
    const normalized = normalizeStatus(status);
    const timestamp = nowIso();
    const times = statusTimeColumns(normalized);
    db.prepare(
      `UPDATE agent_recommendations
          SET status = ?, updated_at = ?, resolved_at = ?, dismissed_at = ?
        WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL`,
    ).run(normalized, timestamp, times.resolvedAt, times.dismissedAt, id, context.tenantId);
    const row = readById(context, id);
    if (!row) throw new SecurityError(404, "AGENT_RECOMMENDATION_NOT_FOUND");
    const recommendation = recommendationFromRow(row);
    const action =
      normalized === "resolved"
        ? "agent_recommendation_resolved"
        : normalized === "dismissed"
          ? "agent_recommendation_dismissed"
          : "agent_recommendation_status_updated";
    recordRecommendationAudit(context, recommendation, action, { status: normalized });
    return recommendation;
  };

  return {
    provider: "sqlite",
    async close() {
      db.close();
    },
    async createAgentRecommendation(input) {
      assertSuperadmin(input.context);
      const data = normalizeInput(input, resolvePropertyScope(input.context, input.propertyId));
      return insertRecommendation(input.context, data);
    },
    async upsertAgentRecommendation(input) {
      assertSuperadmin(input.context);
      return runSafely({} as AgentRecommendation, () => {
        const data = normalizeInput(input, resolvePropertyScope(input.context, input.propertyId));
        const existing = findDuplicate(data);
        return existing
          ? updateExisting(input.context, existing.id, data)
          : insertRecommendation(input.context, data);
      });
    },
    async listAgentRecommendations(context, filters = {}) {
      assertSuperadmin(context);
      return runSafely<AgentRecommendation[]>([], () => {
        const conditions = ["ar.tenant_id = ?", "ar.deleted_at IS NULL"];
        const params: (string | number | null)[] = [context.tenantId];
        if (filters.propertyId) {
          conditions.push("ar.property_id = ?");
          params.push(cleanText(filters.propertyId, 120));
        }
        if (filters.type && RECOMMENDATION_TYPES.includes(filters.type as AgentRecommendationType)) {
          conditions.push("ar.type = ?");
          params.push(filters.type);
        }
        if (filters.priority && PRIORITIES.includes(filters.priority as AgentRecommendationPriority)) {
          conditions.push("ar.priority = ?");
          params.push(filters.priority);
        }
        if (filters.status && filters.status !== "all") {
          if (filters.status === "active") {
            conditions.push(`ar.status IN ('open', 'in_review', 'copied')`);
          } else if (STATUSES.includes(filters.status as AgentRecommendationStatus)) {
            conditions.push("ar.status = ?");
            params.push(filters.status);
          }
        }
        if (filters.sourceAgent) {
          conditions.push("ar.source_agent = ?");
          params.push(cleanText(filters.sourceAgent, 120));
        }
        if (filters.search) {
          conditions.push("(lower(ar.title) LIKE ? OR lower(ar.summary) LIKE ? OR lower(COALESCE(p.name, '')) LIKE ?)");
          const query = `%${cleanText(filters.search, 120).toLowerCase()}%`;
          params.push(query, query, query);
        }
        if (filters.dateFrom) {
          conditions.push("ar.created_at >= ?");
          params.push(cleanText(filters.dateFrom, 40));
        }
        if (filters.dateTo) {
          conditions.push("ar.created_at <= ?");
          params.push(cleanText(filters.dateTo, 40));
        }
        params.push(normalizeLimit(filters.limit, 50, 100));
        return (
          db.prepare(
            `SELECT ar.*, p.name AS property_name, o.name AS account_name
               FROM agent_recommendations ar
               LEFT JOIN properties p ON p.id = ar.property_id
                AND p.tenant_id = ar.tenant_id
                AND p.organization_id = ar.organization_id
               LEFT JOIN organizations o ON o.id = ar.organization_id AND o.tenant_id = ar.tenant_id
              WHERE ${conditions.join(" AND ")}
              ORDER BY
                CASE ar.priority WHEN 'critical' THEN 4 WHEN 'high' THEN 3 WHEN 'medium' THEN 2 ELSE 1 END DESC,
                ar.updated_at DESC
              LIMIT ?`,
          ).all(...params) as AgentRecommendationRow[]
        ).map(recommendationFromRow);
      });
    },
    async getAgentRecommendationById(context, id) {
      assertSuperadmin(context);
      return runSafely<AgentRecommendation | null>(null, () => {
        const row = readById(context, cleanText(id, 120));
        return row ? recommendationFromRow(row) : null;
      });
    },
    async updateAgentRecommendationStatus(context, id, status) {
      assertSuperadmin(context);
      return updateStatus(context, cleanText(id, 120), status);
    },
    async dismissAgentRecommendation(context, id) {
      assertSuperadmin(context);
      return updateStatus(context, cleanText(id, 120), "dismissed");
    },
    async resolveAgentRecommendation(context, id) {
      assertSuperadmin(context);
      return updateStatus(context, cleanText(id, 120), "resolved");
    },
  };
};

export const createPostgresAgentRecommendationsStore = (
  pool: RoomixPostgresPool = openPostgresPool(),
): AgentRecommendationsStore => {
  const resolvePropertyScope = async (context: AuthContext, propertyId?: string | null): Promise<PropertyScope> => {
    if (!propertyId) return { organizationId: context.organizationId || undefined };
    const result = await pool.query<{ id: string; organization_id: string; name: string }>(
      `SELECT id, organization_id, name
         FROM properties
        WHERE id = $1 AND tenant_id = $2 AND status = 'active' AND deleted_at IS NULL
        LIMIT 1`,
      [propertyId, context.tenantId],
    );
    const row = result.rows[0];
    if (!row) throw new SecurityError(404, "PROPERTY_NOT_FOUND");
    return { organizationId: row.organization_id, propertyId: row.id, propertyName: row.name };
  };

  const readById = async (context: AuthContext, id: string) => {
    const result = await pool.query<AgentRecommendationRow>(
      `SELECT ar.*, p.name AS property_name, o.name AS account_name
         FROM agent_recommendations ar
         LEFT JOIN properties p ON p.id = ar.property_id
          AND p.tenant_id = ar.tenant_id
          AND p.organization_id = ar.organization_id
         LEFT JOIN organizations o ON o.id = ar.organization_id AND o.tenant_id = ar.tenant_id
        WHERE ar.id = $1 AND ar.tenant_id = $2 AND ar.deleted_at IS NULL
        LIMIT 1`,
      [id, context.tenantId],
    );
    return result.rows[0];
  };

  const recordRecommendationAudit = async (
    context: AuthContext,
    recommendation: AgentRecommendation,
    action: string,
    metadata: Record<string, unknown> = {},
  ) => {
    await pool.query(
      `INSERT INTO agent_audit_logs (
        id, tenant_id, organization_id, property_id, user_id, agent_code, action, severity, metadata_json, created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10)`,
      [
        crypto.randomUUID(),
        context.tenantId,
        recommendation.accountId || context.organizationId,
        recommendation.propertyId || null,
        context.actorUserId,
        recommendation.sourceAgent,
        action,
        "info",
        safeJson({
          recommendationId: recommendation.id,
          status: recommendation.status,
          type: recommendation.type,
          priority: recommendation.priority,
          ...metadata,
        }),
        nowIso(),
      ],
    );
  };

  const findDuplicate = async (data: ReturnType<typeof normalizeInput>) => {
    const result = await pool.query<AgentRecommendationRow>(
      `SELECT ar.*, p.name AS property_name, o.name AS account_name
         FROM agent_recommendations ar
         LEFT JOIN properties p ON p.id = ar.property_id
          AND p.tenant_id = ar.tenant_id
          AND p.organization_id = ar.organization_id
         LEFT JOIN organizations o ON o.id = ar.organization_id AND o.tenant_id = ar.tenant_id
        WHERE ar.tenant_id = $1
          AND ((ar.organization_id IS NULL AND $2::text IS NULL) OR ar.organization_id = $2)
          AND ((ar.property_id IS NULL AND $3::text IS NULL) OR ar.property_id = $3)
          AND ar.type = $4
          AND lower(ar.title) = lower($5)
          AND ar.status = ANY($6::text[])
          AND ar.deleted_at IS NULL
        ORDER BY ar.updated_at DESC
        LIMIT 1`,
      [data.tenantId, data.organizationId, data.propertyId, data.type, data.title, ACTIVE_STATUSES],
    );
    return result.rows[0];
  };

  const insertRecommendation = async (context: AuthContext, data: ReturnType<typeof normalizeInput>) => {
    const timestamp = nowIso();
    const times = statusTimeColumns(data.status);
    await pool.query(
      `INSERT INTO agent_recommendations (
        id, tenant_id, organization_id, property_id, source_agent, source_tool, source_run_id,
        type, priority, status, title, summary, reason, recommended_action, message_suggestion,
        training_topics_json, automation_opportunities_json, detected_risks_json, evidence_json,
        assigned_to, created_by, created_at, updated_at, resolved_at, dismissed_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17::jsonb,$18::jsonb,$19::jsonb,$20,$21,$22,$23,$24,$25)`,
      [
        data.id,
        data.tenantId,
        data.organizationId,
        data.propertyId,
        data.sourceAgent,
        data.sourceTool,
        data.sourceRunId,
        data.type,
        data.priority,
        data.status,
        data.title,
        data.summary,
        data.reason,
        data.recommendedAction,
        data.messageSuggestion,
        safeJson(data.trainingTopics),
        safeJson(data.automationOpportunities),
        safeJson(data.detectedRisks),
        safeJson(data.evidence),
        data.assignedTo,
        data.createdBy,
        timestamp,
        timestamp,
        times.resolvedAt,
        times.dismissedAt,
      ],
    );
    const row = await readById(context, data.id);
    if (!row) throw new SecurityError(500, "AGENT_RECOMMENDATION_CREATE_FAILED");
    const recommendation = recommendationFromRow(row);
    await recordRecommendationAudit(context, recommendation, "agent_recommendation_created");
    return recommendation;
  };

  const updateExisting = async (
    context: AuthContext,
    id: string,
    data: ReturnType<typeof normalizeInput>,
  ) => {
    const timestamp = nowIso();
    await pool.query(
      `UPDATE agent_recommendations
          SET source_agent = $1,
              source_tool = $2,
              source_run_id = $3,
              priority = $4,
              summary = $5,
              reason = $6,
              recommended_action = $7,
              message_suggestion = $8,
              training_topics_json = $9::jsonb,
              automation_opportunities_json = $10::jsonb,
              detected_risks_json = $11::jsonb,
              evidence_json = $12::jsonb,
              assigned_to = COALESCE($13, assigned_to),
              updated_at = $14
        WHERE id = $15 AND tenant_id = $16 AND deleted_at IS NULL`,
      [
        data.sourceAgent,
        data.sourceTool,
        data.sourceRunId,
        data.priority,
        data.summary,
        data.reason,
        data.recommendedAction,
        data.messageSuggestion,
        safeJson(data.trainingTopics),
        safeJson(data.automationOpportunities),
        safeJson(data.detectedRisks),
        safeJson(data.evidence),
        data.assignedTo,
        timestamp,
        id,
        data.tenantId,
      ],
    );
    const row = await readById(context, id);
    if (!row) throw new SecurityError(404, "AGENT_RECOMMENDATION_NOT_FOUND");
    const recommendation = recommendationFromRow(row);
    await recordRecommendationAudit(context, recommendation, "agent_recommendation_updated", { deduplicated: true });
    return recommendation;
  };

  const updateStatus = async (context: AuthContext, id: string, status: AgentRecommendationStatus) => {
    const normalized = normalizeStatus(status);
    const timestamp = nowIso();
    const times = statusTimeColumns(normalized);
    await pool.query(
      `UPDATE agent_recommendations
          SET status = $1, updated_at = $2, resolved_at = $3, dismissed_at = $4
        WHERE id = $5 AND tenant_id = $6 AND deleted_at IS NULL`,
      [normalized, timestamp, times.resolvedAt, times.dismissedAt, id, context.tenantId],
    );
    const row = await readById(context, id);
    if (!row) throw new SecurityError(404, "AGENT_RECOMMENDATION_NOT_FOUND");
    const recommendation = recommendationFromRow(row);
    const action =
      normalized === "resolved"
        ? "agent_recommendation_resolved"
        : normalized === "dismissed"
          ? "agent_recommendation_dismissed"
          : "agent_recommendation_status_updated";
    await recordRecommendationAudit(context, recommendation, action, { status: normalized });
    return recommendation;
  };

  return {
    provider: "postgres",
    async close() {
      await closePostgresPool(pool);
    },
    async createAgentRecommendation(input) {
      assertSuperadmin(input.context);
      const data = normalizeInput(input, await resolvePropertyScope(input.context, input.propertyId));
      return insertRecommendation(input.context, data);
    },
    async upsertAgentRecommendation(input) {
      assertSuperadmin(input.context);
      return runSafely({} as AgentRecommendation, async () => {
        const data = normalizeInput(input, await resolvePropertyScope(input.context, input.propertyId));
        const existing = await findDuplicate(data);
        return existing
          ? updateExisting(input.context, existing.id, data)
          : insertRecommendation(input.context, data);
      });
    },
    async listAgentRecommendations(context, filters = {}) {
      assertSuperadmin(context);
      return runSafely<AgentRecommendation[]>([], async () => {
        const conditions = ["ar.tenant_id = $1", "ar.deleted_at IS NULL"];
        const params: unknown[] = [context.tenantId];
        const addParam = (value: unknown) => {
          params.push(value);
          return `$${params.length}`;
        };
        if (filters.propertyId) conditions.push(`ar.property_id = ${addParam(cleanText(filters.propertyId, 120))}`);
        if (filters.type && RECOMMENDATION_TYPES.includes(filters.type as AgentRecommendationType)) {
          conditions.push(`ar.type = ${addParam(filters.type)}`);
        }
        if (filters.priority && PRIORITIES.includes(filters.priority as AgentRecommendationPriority)) {
          conditions.push(`ar.priority = ${addParam(filters.priority)}`);
        }
        if (filters.status && filters.status !== "all") {
          if (filters.status === "active") {
            conditions.push(`ar.status = ANY(${addParam(ACTIVE_STATUSES)}::text[])`);
          } else if (STATUSES.includes(filters.status as AgentRecommendationStatus)) {
            conditions.push(`ar.status = ${addParam(filters.status)}`);
          }
        }
        if (filters.sourceAgent) conditions.push(`ar.source_agent = ${addParam(cleanText(filters.sourceAgent, 120))}`);
        if (filters.search) {
          const query = `%${cleanText(filters.search, 120)}%`;
          const placeholder = addParam(query);
          conditions.push(`(ar.title ILIKE ${placeholder} OR ar.summary ILIKE ${placeholder} OR COALESCE(p.name, '') ILIKE ${placeholder})`);
        }
        if (filters.dateFrom) conditions.push(`ar.created_at >= ${addParam(cleanText(filters.dateFrom, 40))}`);
        if (filters.dateTo) conditions.push(`ar.created_at <= ${addParam(cleanText(filters.dateTo, 40))}`);
        const limitParam = addParam(normalizeLimit(filters.limit, 50, 100));
        const result = await pool.query<AgentRecommendationRow>(
          `SELECT ar.*, p.name AS property_name, o.name AS account_name
             FROM agent_recommendations ar
             LEFT JOIN properties p ON p.id = ar.property_id
              AND p.tenant_id = ar.tenant_id
              AND p.organization_id = ar.organization_id
             LEFT JOIN organizations o ON o.id = ar.organization_id AND o.tenant_id = ar.tenant_id
            WHERE ${conditions.join(" AND ")}
            ORDER BY
              CASE ar.priority WHEN 'critical' THEN 4 WHEN 'high' THEN 3 WHEN 'medium' THEN 2 ELSE 1 END DESC,
              ar.updated_at DESC
            LIMIT ${limitParam}`,
          params,
        );
        return result.rows.map(recommendationFromRow);
      });
    },
    async getAgentRecommendationById(context, id) {
      assertSuperadmin(context);
      return runSafely<AgentRecommendation | null>(null, async () => {
        const row = await readById(context, cleanText(id, 120));
        return row ? recommendationFromRow(row) : null;
      });
    },
    async updateAgentRecommendationStatus(context, id, status) {
      assertSuperadmin(context);
      return updateStatus(context, cleanText(id, 120), status);
    },
    async dismissAgentRecommendation(context, id) {
      assertSuperadmin(context);
      return updateStatus(context, cleanText(id, 120), "dismissed");
    },
    async resolveAgentRecommendation(context, id) {
      assertSuperadmin(context);
      return updateStatus(context, cleanText(id, 120), "resolved");
    },
  };
};

export const createConfiguredAgentRecommendationsStore = () =>
  getDatabaseProvider() === "postgres"
    ? createPostgresAgentRecommendationsStore()
    : createSqliteAgentRecommendationsStore();
