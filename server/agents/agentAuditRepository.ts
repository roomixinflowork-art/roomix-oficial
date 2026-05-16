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
import { sanitizeAuditDetails } from "../security.ts";
import type {
  AgentAuditStore,
  AgentChatResponse,
  AgentToolCallRecord,
} from "./types.ts";

const nowIso = () => new Date().toISOString();

const safeJson = (value: unknown) =>
  JSON.stringify(sanitizeAuditDetails(value) || {});

const isMissingAgentTableError = (error: unknown) =>
  error instanceof Error &&
  /agent_|no such table|does not exist|relation .* does not exist/i.test(error.message);

const runSafely = async <T>(fallback: T, fn: () => Promise<T> | T): Promise<T> => {
  try {
    return await fn();
  } catch (error) {
    if (isMissingAgentTableError(error)) return fallback;
    throw error;
  }
};

const buildIds = () => ({
  conversationId: crypto.randomUUID(),
  userMessageId: crypto.randomUUID(),
  runId: crypto.randomUUID(),
  auditId: crypto.randomUUID(),
});

export const createSqliteAgentAuditStore = (
  db: RoomixDatabase = openRoomixDatabase(),
): AgentAuditStore => ({
  provider: "sqlite",

  async close() {
    db.close();
  },

  async startRun(input) {
    const ids = buildIds();
    return runSafely(ids, () => {
      const timestamp = nowIso();
      db.prepare(
        `INSERT INTO agent_conversations (
          id, tenant_id, organization_id, property_id, user_id, agent_code, title, read_only, status, metadata_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        ids.conversationId,
        input.context.tenantId,
        input.context.organizationId,
        input.propertyId || null,
        input.context.actorUserId,
        input.agentCode,
        input.userMessage.slice(0, 120),
        1,
        "active",
        safeJson({ clientContext: input.clientContext }),
        timestamp,
        timestamp,
      );
      db.prepare(
        `INSERT INTO agent_messages (
          id, conversation_id, tenant_id, organization_id, property_id, role, content, metadata_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        ids.userMessageId,
        ids.conversationId,
        input.context.tenantId,
        input.context.organizationId,
        input.propertyId || null,
        "user",
        input.userMessage,
        safeJson({ readOnly: true }),
        timestamp,
      );
      db.prepare(
        `INSERT INTO agent_runs (
          id, conversation_id, tenant_id, organization_id, property_id, user_id, agent_code, provider, status, read_only, metadata_json, started_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        ids.runId,
        ids.conversationId,
        input.context.tenantId,
        input.context.organizationId,
        input.propertyId || null,
        input.context.actorUserId,
        input.agentCode,
        "pending",
        "running",
        1,
        safeJson({ clientContext: input.clientContext }),
        timestamp,
      );
      db.prepare(
        `INSERT INTO agent_audit_logs (
          id, tenant_id, organization_id, property_id, user_id, agent_code, action, severity, metadata_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        ids.auditId,
        input.context.tenantId,
        input.context.organizationId,
        input.propertyId || null,
        input.context.actorUserId,
        input.agentCode,
        "agent_chat_started",
        "info",
        safeJson({ runId: ids.runId, readOnly: true }),
        timestamp,
      );
      return ids;
    });
  },

  async recordToolCall(input: AgentToolCallRecord) {
    const id = crypto.randomUUID();
    return runSafely(id, () => {
      db.prepare(
        `INSERT INTO agent_tool_calls (
          id, run_id, tenant_id, organization_id, property_id, tool_name, status, input_json, output_summary_json, error_code, started_at, completed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        input.runId,
        input.tenantId || null,
        input.organizationId || null,
        input.propertyId || null,
        input.toolName,
        input.status,
        safeJson(input.input || {}),
        safeJson(input.outputSummary || {}),
        input.errorCode || null,
        input.startedAt,
        input.completedAt,
      );
      return id;
    });
  },

  async completeRun(input) {
    const assistantMessageId = crypto.randomUUID();
    return runSafely(assistantMessageId, () => {
      const timestamp = nowIso();
      const response = input.response as AgentChatResponse;
      db.prepare(
        `INSERT INTO agent_messages (
          id, conversation_id, tenant_id, organization_id, property_id, role, content, blocks_json, metadata_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        assistantMessageId,
        input.conversationId,
        input.context.tenantId,
        input.context.organizationId,
        input.propertyId || null,
        "assistant",
        input.assistantMessage,
        JSON.stringify(response.blocks || []),
        safeJson({ status: input.status, auditId: response.auditId }),
        timestamp,
      );
      db.prepare(
        `UPDATE agent_runs
         SET provider = ?, status = ?, error_code = ?, metadata_json = ?, completed_at = ?
         WHERE id = ?`,
      ).run(
        response.provider,
        input.status === "error" ? "failed" : "completed",
        input.errorCode || null,
        safeJson({ title: response.title, summary: response.summary }),
        timestamp,
        input.runId,
      );
      db.prepare(
        `UPDATE agent_conversations SET status = ?, updated_at = ? WHERE id = ?`,
      ).run(input.status === "error" ? "error" : "active", timestamp, input.conversationId);
      db.prepare(
        `INSERT INTO agent_audit_logs (
          id, tenant_id, organization_id, property_id, user_id, agent_code, action, severity, metadata_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        crypto.randomUUID(),
        input.context.tenantId,
        input.context.organizationId,
        input.propertyId || null,
        input.context.actorUserId,
        input.agentCode,
        "agent_chat_completed",
        input.status === "error" ? "error" : "info",
        safeJson({ runId: input.runId, status: input.status }),
        timestamp,
      );
      return assistantMessageId;
    });
  },
});

export const createPostgresAgentAuditStore = (
  pool: RoomixPostgresPool = openPostgresPool(),
): AgentAuditStore => ({
  provider: "postgres",

  async close() {
    await closePostgresPool(pool);
  },

  async startRun(input) {
    const ids = buildIds();
    return runSafely(ids, async () => {
      const timestamp = nowIso();
      await pool.query(
        `INSERT INTO agent_conversations (
          id, tenant_id, organization_id, property_id, user_id, agent_code, title, read_only, status, metadata_json, created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12)`,
        [
          ids.conversationId,
          input.context.tenantId,
          input.context.organizationId,
          input.propertyId || null,
          input.context.actorUserId,
          input.agentCode,
          input.userMessage.slice(0, 120),
          true,
          "active",
          safeJson({ clientContext: input.clientContext }),
          timestamp,
          timestamp,
        ],
      );
      await pool.query(
        `INSERT INTO agent_messages (
          id, conversation_id, tenant_id, organization_id, property_id, role, content, metadata_json, created_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)`,
        [
          ids.userMessageId,
          ids.conversationId,
          input.context.tenantId,
          input.context.organizationId,
          input.propertyId || null,
          "user",
          input.userMessage,
          safeJson({ readOnly: true }),
          timestamp,
        ],
      );
      await pool.query(
        `INSERT INTO agent_runs (
          id, conversation_id, tenant_id, organization_id, property_id, user_id, agent_code, provider, status, read_only, metadata_json, started_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12)`,
        [
          ids.runId,
          ids.conversationId,
          input.context.tenantId,
          input.context.organizationId,
          input.propertyId || null,
          input.context.actorUserId,
          input.agentCode,
          "pending",
          "running",
          true,
          safeJson({ clientContext: input.clientContext }),
          timestamp,
        ],
      );
      await pool.query(
        `INSERT INTO agent_audit_logs (
          id, tenant_id, organization_id, property_id, user_id, agent_code, action, severity, metadata_json, created_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10)`,
        [
          ids.auditId,
          input.context.tenantId,
          input.context.organizationId,
          input.propertyId || null,
          input.context.actorUserId,
          input.agentCode,
          "agent_chat_started",
          "info",
          safeJson({ runId: ids.runId, readOnly: true }),
          timestamp,
        ],
      );
      return ids;
    });
  },

  async recordToolCall(input: AgentToolCallRecord) {
    const id = crypto.randomUUID();
    return runSafely(id, async () => {
      await pool.query(
        `INSERT INTO agent_tool_calls (
          id, run_id, tenant_id, organization_id, property_id, tool_name, status, input_json, output_summary_json, error_code, started_at, completed_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11,$12)`,
        [
          id,
          input.runId,
          input.tenantId || null,
          input.organizationId || null,
          input.propertyId || null,
          input.toolName,
          input.status,
          safeJson(input.input || {}),
          safeJson(input.outputSummary || {}),
          input.errorCode || null,
          input.startedAt,
          input.completedAt,
        ],
      );
      return id;
    });
  },

  async completeRun(input) {
    const assistantMessageId = crypto.randomUUID();
    return runSafely(assistantMessageId, async () => {
      const timestamp = nowIso();
      const response = input.response as AgentChatResponse;
      await pool.query(
        `INSERT INTO agent_messages (
          id, conversation_id, tenant_id, organization_id, property_id, role, content, blocks_json, metadata_json, created_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10)`,
        [
          assistantMessageId,
          input.conversationId,
          input.context.tenantId,
          input.context.organizationId,
          input.propertyId || null,
          "assistant",
          input.assistantMessage,
          JSON.stringify(response.blocks || []),
          safeJson({ status: input.status, auditId: response.auditId }),
          timestamp,
        ],
      );
      await pool.query(
        `UPDATE agent_runs
         SET provider = $1, status = $2, error_code = $3, metadata_json = $4::jsonb, completed_at = $5
         WHERE id = $6`,
        [
          response.provider,
          input.status === "error" ? "failed" : "completed",
          input.errorCode || null,
          safeJson({ title: response.title, summary: response.summary }),
          timestamp,
          input.runId,
        ],
      );
      await pool.query(
        `UPDATE agent_conversations SET status = $1, updated_at = $2 WHERE id = $3`,
        [input.status === "error" ? "error" : "active", timestamp, input.conversationId],
      );
      await pool.query(
        `INSERT INTO agent_audit_logs (
          id, tenant_id, organization_id, property_id, user_id, agent_code, action, severity, metadata_json, created_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10)`,
        [
          crypto.randomUUID(),
          input.context.tenantId,
          input.context.organizationId,
          input.propertyId || null,
          input.context.actorUserId,
          input.agentCode,
          "agent_chat_completed",
          input.status === "error" ? "error" : "info",
          safeJson({ runId: input.runId, status: input.status }),
          timestamp,
        ],
      );
      return assistantMessageId;
    });
  },
});

export const createConfiguredAgentAuditStore = () =>
  getDatabaseProvider() === "postgres"
    ? createPostgresAgentAuditStore()
    : createSqliteAgentAuditStore();

