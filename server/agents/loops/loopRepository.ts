// Roomix Agent Operational Loops — durable repository (sqlite + postgres).
//
// Durability lives in the DB: next_run_at + locked_at/locked_by. A restart
// simply re-picks due/stale loops. Mirrors the agent audit/outbox repository
// conventions (createConfigured* dispatcher, runSafely on missing tables).

import crypto from "node:crypto";
import {
  closePostgresPool,
  getDatabaseProvider,
  openPostgresPool,
  openRoomixDatabase,
  type RoomixDatabase,
  type RoomixPostgresPool,
} from "../../db/database.ts";
import type {
  LoopDefinition,
  LoopRun,
  LoopSeed,
  LoopStatus,
  LoopMode,
} from "./loopTypes.ts";

const nowIso = () => new Date().toISOString();
const uuid = () => crypto.randomUUID();

const isMissingLoopTableError = (error: unknown) =>
  error instanceof Error &&
  /agent_loop_|no such table|does not exist|relation .* does not exist/i.test(error.message);

const runSafely = async <T>(fallback: T, fn: () => Promise<T> | T): Promise<T> => {
  try {
    return await fn();
  } catch (error) {
    if (isMissingLoopTableError(error)) return fallback;
    throw error;
  }
};

const toBool = (v: unknown) => v === true || v === 1 || v === "1";
const parseJson = <T>(v: unknown, fallback: T): T => {
  if (v == null) return fallback;
  if (typeof v === "object") return v as T;
  try {
    return JSON.parse(String(v)) as T;
  } catch {
    return fallback;
  }
};

const mapDefinition = (row: Record<string, unknown>): LoopDefinition => ({
  id: String(row.id),
  agentId: String(row.agent_id),
  name: String(row.name),
  kind: row.kind as LoopDefinition["kind"],
  status: row.status as LoopStatus,
  mode: row.mode as LoopMode,
  enabled: toBool(row.enabled),
  killed: toBool(row.killed),
  scheduleIntervalMs: row.schedule_interval_ms == null ? null : Number(row.schedule_interval_ms),
  scheduleCron: (row.schedule_cron as string) ?? null,
  nextRunAt: (row.next_run_at as string) ?? null,
  lastRunAt: (row.last_run_at as string) ?? null,
  lastOutcome: (row.last_outcome as string) ?? null,
  lastSummary: (row.last_summary as string) ?? null,
  lastErrorSafe: (row.last_error_safe as string) ?? null,
  consecutiveFailures: Number(row.consecutive_failures ?? 0),
  maxAttempts: Number(row.max_attempts ?? 3),
  budgetLimit: row.budget_limit == null ? null : Number(row.budget_limit),
  budgetConsumed: Number(row.budget_consumed ?? 0),
  tenantScope: String(row.tenant_scope ?? "platform"),
  workspaceScope: (row.workspace_scope as string) ?? null,
  lockedAt: (row.locked_at as string) ?? null,
  lockedBy: (row.locked_by as string) ?? null,
  metadata: parseJson(row.metadata_json, {} as Record<string, unknown>),
  createdBy: (row.created_by as string) ?? null,
  updatedBy: (row.updated_by as string) ?? null,
  createdAt: String(row.created_at),
  updatedAt: String(row.updated_at),
});

const mapRun = (row: Record<string, unknown>): LoopRun => ({
  id: String(row.id),
  loopId: String(row.loop_id),
  agentId: String(row.agent_id),
  mode: row.mode as LoopMode,
  status: row.status as LoopRun["status"],
  outcome: (row.outcome as string) ?? null,
  summary: (row.summary as string) ?? null,
  errorSafe: (row.error_safe as string) ?? null,
  findings: parseJson(row.findings_json, [] as LoopRun["findings"]),
  modules: parseJson(row.modules_json, [] as LoopRun["modules"]),
  tokens: Number(row.tokens ?? 0),
  budgetCharged: Number(row.budget_charged ?? 0),
  escalationRequired: toBool(row.escalation_required),
  escalationReason: (row.escalation_reason as string) ?? null,
  triggeredBy: row.triggered_by as LoopRun["triggeredBy"],
  triggeredByUser: (row.triggered_by_user as string) ?? null,
  tenantScope: String(row.tenant_scope ?? "platform"),
  workspaceScope: (row.workspace_scope as string) ?? null,
  startedAt: String(row.started_at),
  completedAt: (row.completed_at as string) ?? null,
});

export type LoopRunPatch = {
  status: LoopStatus;
  lastOutcome: string;
  lastSummary: string;
  lastErrorSafe: string | null;
  nextRunAt: string | null;
  consecutiveFailures: number;
  budgetConsumed: number;
};

export type LoopControlPatch = {
  enabled?: boolean;
  mode?: LoopMode;
  scheduleIntervalMs?: number | null;
  budgetLimit?: number | null;
  maxAttempts?: number;
  killed?: boolean;
  status?: LoopStatus;
  updatedBy?: string;
};

export interface AgentLoopStore {
  provider: "sqlite" | "postgres";
  close(): Promise<void>;
  ensureSeeds(seeds: LoopSeed[]): Promise<void>;
  listDefinitions(): Promise<LoopDefinition[]>;
  getDefinition(id: string): Promise<LoopDefinition | null>;
  claimById(id: string, now: Date, lockTimeoutMs: number, lockedBy: string): Promise<LoopDefinition | null>;
  claimDue(now: Date, lockTimeoutMs: number, limit: number, lockedBy: string): Promise<LoopDefinition[]>;
  finishRun(id: string, patch: LoopRunPatch): Promise<void>;
  recordRun(run: Omit<LoopRun, "id"> & { id?: string }): Promise<string>;
  listRuns(loopId: string, limit: number): Promise<LoopRun[]>;
  updateControl(id: string, patch: LoopControlPatch): Promise<LoopDefinition | null>;
  pauseAll(updatedBy: string): Promise<number>;
}

const SCHEDULED_MODES = "('SCHEDULED_REPORT','SCHEDULED_INTERNAL_RECOMMENDATIONS','ENGINEERING_REPORT','ENGINEERING_DRAFT_PR')";

// ---- SQLite ---------------------------------------------------------------

export const createSqliteAgentLoopStore = (
  db: RoomixDatabase = openRoomixDatabase(),
): AgentLoopStore => ({
  provider: "sqlite",
  async close() {
    db.close();
  },
  async ensureSeeds(seeds) {
    return runSafely(undefined as void, () => {
      const ts = nowIso();
      const scheduled = (m: LoopMode) => m !== "DISABLED" && m !== "MANUAL";
      for (const s of seeds) {
        const nextRunAt = s.enabled && scheduled(s.mode) ? ts : null;
        db.prepare(
          `INSERT INTO agent_loop_definitions
            (id, agent_id, name, kind, status, mode, enabled, killed, schedule_interval_ms, next_run_at, max_attempts, budget_limit, tenant_scope, metadata_json, created_at, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
           ON CONFLICT(id) DO NOTHING`,
        ).run(
          s.id, s.agentId, s.name, s.kind, "idle", s.mode, s.enabled ? 1 : 0, 0,
          s.scheduleIntervalMs ?? null, nextRunAt, s.maxAttempts ?? 3, s.budgetLimit ?? null,
          s.tenantScope ?? "platform", JSON.stringify(s.metadata ?? {}), ts, ts,
        );
      }
    });
  },
  async listDefinitions() {
    return runSafely([] as LoopDefinition[], () =>
      (db.prepare(`SELECT * FROM agent_loop_definitions ORDER BY name`).all() as Record<string, unknown>[]).map(mapDefinition),
    );
  },
  async getDefinition(id) {
    return runSafely(null as LoopDefinition | null, () => {
      const row = db.prepare(`SELECT * FROM agent_loop_definitions WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
      return row ? mapDefinition(row) : null;
    });
  },
  async claimById(id, now, lockTimeoutMs, lockedBy) {
    return runSafely(null as LoopDefinition | null, () => {
      const stale = new Date(now.getTime() - lockTimeoutMs).toISOString();
      db.prepare(
        `UPDATE agent_loop_definitions
            SET status='running', locked_at=?, locked_by=?, updated_at=?
          WHERE id=? AND killed=0 AND (locked_by IS NULL OR locked_at <= ?)`,
      ).run(now.toISOString(), lockedBy, now.toISOString(), id, stale);
      const row = db.prepare(`SELECT * FROM agent_loop_definitions WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
      if (!row || row.locked_by !== lockedBy) return null;
      return mapDefinition(row);
    });
  },
  async claimDue(now, lockTimeoutMs, limit, lockedBy) {
    return runSafely([] as LoopDefinition[], async () => {
      const stale = new Date(now.getTime() - lockTimeoutMs).toISOString();
      const candidates = db.prepare(
        `SELECT id FROM agent_loop_definitions
          WHERE enabled=1 AND killed=0 AND mode IN ${SCHEDULED_MODES}
            AND ( (next_run_at IS NOT NULL AND next_run_at <= ?)
                  OR (locked_by IS NOT NULL AND locked_at <= ?) )
          ORDER BY next_run_at ASC LIMIT ?`,
      ).all(now.toISOString(), stale, limit) as Array<{ id: string }>;
      const claimed: LoopDefinition[] = [];
      for (const c of candidates) {
        const def = await this.claimById(c.id, now, lockTimeoutMs, lockedBy);
        if (def) claimed.push(def);
      }
      return claimed;
    });
  },
  async finishRun(id, patch) {
    return runSafely(undefined as void, () => {
      db.prepare(
        `UPDATE agent_loop_definitions
            SET status=?, last_outcome=?, last_summary=?, last_error_safe=?, last_run_at=?,
                next_run_at=?, consecutive_failures=?, budget_consumed=?,
                locked_at=NULL, locked_by=NULL, updated_at=?
          WHERE id=?`,
      ).run(
        patch.status, patch.lastOutcome, patch.lastSummary, patch.lastErrorSafe, nowIso(),
        patch.nextRunAt, patch.consecutiveFailures, patch.budgetConsumed, nowIso(), id,
      );
    });
  },
  async recordRun(run) {
    const id = run.id ?? uuid();
    return runSafely(id, () => {
      db.prepare(
        `INSERT INTO agent_loop_runs
          (id, loop_id, agent_id, mode, status, outcome, summary, error_safe, findings_json, modules_json,
           tokens, budget_charged, escalation_required, escalation_reason, triggered_by, triggered_by_user,
           tenant_scope, workspace_scope, started_at, completed_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        id, run.loopId, run.agentId, run.mode, run.status, run.outcome, run.summary, run.errorSafe,
        JSON.stringify(run.findings ?? []), JSON.stringify(run.modules ?? []),
        run.tokens ?? 0, run.budgetCharged ?? 0, run.escalationRequired ? 1 : 0, run.escalationReason,
        run.triggeredBy, run.triggeredByUser, run.tenantScope ?? "platform", run.workspaceScope ?? null,
        run.startedAt, run.completedAt,
      );
      return id;
    });
  },
  async listRuns(loopId, limit) {
    return runSafely([] as LoopRun[], () =>
      (db.prepare(`SELECT * FROM agent_loop_runs WHERE loop_id=? ORDER BY started_at DESC LIMIT ?`).all(loopId, limit) as Record<string, unknown>[]).map(mapRun),
    );
  },
  async updateControl(id, patch) {
    return runSafely(null as LoopDefinition | null, async () => {
      const sets: string[] = [];
      const vals: unknown[] = [];
      if (patch.enabled !== undefined) { sets.push("enabled=?"); vals.push(patch.enabled ? 1 : 0); }
      if (patch.mode !== undefined) { sets.push("mode=?"); vals.push(patch.mode); }
      if (patch.scheduleIntervalMs !== undefined) { sets.push("schedule_interval_ms=?"); vals.push(patch.scheduleIntervalMs); }
      if (patch.budgetLimit !== undefined) { sets.push("budget_limit=?"); vals.push(patch.budgetLimit); }
      if (patch.maxAttempts !== undefined) { sets.push("max_attempts=?"); vals.push(patch.maxAttempts); }
      if (patch.killed !== undefined) { sets.push("killed=?"); vals.push(patch.killed ? 1 : 0); }
      if (patch.status !== undefined) { sets.push("status=?"); vals.push(patch.status); }
      sets.push("updated_by=?"); vals.push(patch.updatedBy ?? null);
      sets.push("updated_at=?"); vals.push(nowIso());
      vals.push(id);
      db.prepare(`UPDATE agent_loop_definitions SET ${sets.join(", ")} WHERE id=?`).run(...(vals as never[]));
      return this.getDefinition(id);
    });
  },
  async pauseAll(updatedBy) {
    return runSafely(0, () => {
      const r = db.prepare(
        `UPDATE agent_loop_definitions SET enabled=0, status='paused', updated_by=?, updated_at=? WHERE enabled=1`,
      ).run(updatedBy, nowIso());
      return Number((r as { changes?: number }).changes ?? 0);
    });
  },
});

// ---- Postgres -------------------------------------------------------------

export const createPostgresAgentLoopStore = (
  pool: RoomixPostgresPool = openPostgresPool(),
): AgentLoopStore => ({
  provider: "postgres",
  async close() {
    await closePostgresPool(pool);
  },
  async ensureSeeds(seeds) {
    return runSafely(undefined as void, async () => {
      const ts = nowIso();
      const scheduled = (m: LoopMode) => m !== "DISABLED" && m !== "MANUAL";
      for (const s of seeds) {
        const nextRunAt = s.enabled && scheduled(s.mode) ? ts : null;
        await pool.query(
          `INSERT INTO agent_loop_definitions
            (id, agent_id, name, kind, status, mode, enabled, killed, schedule_interval_ms, next_run_at, max_attempts, budget_limit, tenant_scope, metadata_json, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15,$16)
           ON CONFLICT (id) DO NOTHING`,
          [s.id, s.agentId, s.name, s.kind, "idle", s.mode, Boolean(s.enabled), false,
            s.scheduleIntervalMs ?? null, nextRunAt, s.maxAttempts ?? 3, s.budgetLimit ?? null,
            s.tenantScope ?? "platform", JSON.stringify(s.metadata ?? {}), ts, ts],
        );
      }
    });
  },
  async listDefinitions() {
    return runSafely([] as LoopDefinition[], async () => {
      const r = await pool.query(`SELECT * FROM agent_loop_definitions ORDER BY name`);
      return r.rows.map(mapDefinition);
    });
  },
  async getDefinition(id) {
    return runSafely(null as LoopDefinition | null, async () => {
      const r = await pool.query(`SELECT * FROM agent_loop_definitions WHERE id = $1`, [id]);
      return r.rows[0] ? mapDefinition(r.rows[0]) : null;
    });
  },
  async claimById(id, now, lockTimeoutMs, lockedBy) {
    return runSafely(null as LoopDefinition | null, async () => {
      const stale = new Date(now.getTime() - lockTimeoutMs).toISOString();
      const r = await pool.query(
        `UPDATE agent_loop_definitions
            SET status='running', locked_at=$2, locked_by=$3, updated_at=$2
          WHERE id=$1 AND killed=false AND (locked_by IS NULL OR locked_at <= $4)
          RETURNING *`,
        [id, now.toISOString(), lockedBy, stale],
      );
      return r.rows[0] ? mapDefinition(r.rows[0]) : null;
    });
  },
  async claimDue(now, lockTimeoutMs, limit, lockedBy) {
    return runSafely([] as LoopDefinition[], async () => {
      const stale = new Date(now.getTime() - lockTimeoutMs).toISOString();
      const cand = await pool.query(
        `SELECT id FROM agent_loop_definitions
          WHERE enabled=true AND killed=false AND mode IN ${SCHEDULED_MODES}
            AND ( (next_run_at IS NOT NULL AND next_run_at <= $1)
                  OR (locked_by IS NOT NULL AND locked_at <= $2) )
          ORDER BY next_run_at ASC LIMIT $3`,
        [now.toISOString(), stale, limit],
      );
      const claimed: LoopDefinition[] = [];
      for (const c of cand.rows as Array<{ id: string }>) {
        const def = await this.claimById(c.id, now, lockTimeoutMs, lockedBy);
        if (def) claimed.push(def);
      }
      return claimed;
    });
  },
  async finishRun(id, patch) {
    return runSafely(undefined as void, async () => {
      await pool.query(
        `UPDATE agent_loop_definitions
            SET status=$2, last_outcome=$3, last_summary=$4, last_error_safe=$5, last_run_at=$6,
                next_run_at=$7, consecutive_failures=$8, budget_consumed=$9,
                locked_at=NULL, locked_by=NULL, updated_at=$6
          WHERE id=$1`,
        [id, patch.status, patch.lastOutcome, patch.lastSummary, patch.lastErrorSafe, nowIso(),
          patch.nextRunAt, patch.consecutiveFailures, patch.budgetConsumed],
      );
    });
  },
  async recordRun(run) {
    const id = run.id ?? uuid();
    return runSafely(id, async () => {
      await pool.query(
        `INSERT INTO agent_loop_runs
          (id, loop_id, agent_id, mode, status, outcome, summary, error_safe, findings_json, modules_json,
           tokens, budget_charged, escalation_required, escalation_reason, triggered_by, triggered_by_user,
           tenant_scope, workspace_scope, started_at, completed_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
        [id, run.loopId, run.agentId, run.mode, run.status, run.outcome, run.summary, run.errorSafe,
          JSON.stringify(run.findings ?? []), JSON.stringify(run.modules ?? []),
          run.tokens ?? 0, run.budgetCharged ?? 0, Boolean(run.escalationRequired), run.escalationReason,
          run.triggeredBy, run.triggeredByUser, run.tenantScope ?? "platform", run.workspaceScope ?? null,
          run.startedAt, run.completedAt],
      );
      return id;
    });
  },
  async listRuns(loopId, limit) {
    return runSafely([] as LoopRun[], async () => {
      const r = await pool.query(`SELECT * FROM agent_loop_runs WHERE loop_id=$1 ORDER BY started_at DESC LIMIT $2`, [loopId, limit]);
      return r.rows.map(mapRun);
    });
  },
  async updateControl(id, patch) {
    return runSafely(null as LoopDefinition | null, async () => {
      const sets: string[] = [];
      const vals: unknown[] = [];
      let i = 1;
      const add = (col: string, val: unknown) => { sets.push(`${col}=$${i++}`); vals.push(val); };
      if (patch.enabled !== undefined) add("enabled", patch.enabled);
      if (patch.mode !== undefined) add("mode", patch.mode);
      if (patch.scheduleIntervalMs !== undefined) add("schedule_interval_ms", patch.scheduleIntervalMs);
      if (patch.budgetLimit !== undefined) add("budget_limit", patch.budgetLimit);
      if (patch.maxAttempts !== undefined) add("max_attempts", patch.maxAttempts);
      if (patch.killed !== undefined) add("killed", patch.killed);
      if (patch.status !== undefined) add("status", patch.status);
      add("updated_by", patch.updatedBy ?? null);
      add("updated_at", nowIso());
      vals.push(id);
      await pool.query(`UPDATE agent_loop_definitions SET ${sets.join(", ")} WHERE id=$${i}`, vals);
      return this.getDefinition(id);
    });
  },
  async pauseAll(updatedBy) {
    return runSafely(0, async () => {
      const r = await pool.query(
        `UPDATE agent_loop_definitions SET enabled=false, status='paused', updated_by=$1, updated_at=$2 WHERE enabled=true`,
        [updatedBy, nowIso()],
      );
      return r.rowCount ?? 0;
    });
  },
});

let configured: AgentLoopStore | null = null;
export const createConfiguredAgentLoopStore = (): AgentLoopStore =>
  getDatabaseProvider() === "postgres" ? createPostgresAgentLoopStore() : createSqliteAgentLoopStore();

// Process-wide singleton for the worker + routes (mirrors other agent stores).
export const getAgentLoopStore = (): AgentLoopStore => {
  if (!configured) configured = createConfiguredAgentLoopStore();
  return configured;
};
