// Roomix Agent Operational Loops — shared types.
//
// Loops are durable, restart-survivable, persisted in agent_loop_definitions
// (definition + state + schedule + budget + locks + kill switch) and
// agent_loop_runs (run log + findings + escalation). No in-memory source of
// truth: next_run_at + locked_at/locked_by live in the DB.

export type LoopKind = "operational" | "engineering";

export type LoopMode =
  | "DISABLED"
  | "MANUAL"
  | "SCHEDULED_REPORT"
  | "SCHEDULED_INTERNAL_RECOMMENDATIONS"
  | "ENGINEERING_REPORT"
  | "ENGINEERING_DRAFT_PR";

export type LoopStatus =
  | "idle"
  | "queued"
  | "running"
  | "healthy"
  | "findings"
  | "degraded"
  | "blocked"
  | "paused"
  | "failed"
  | "cancelled";

export type LoopRunStatus =
  | "running"
  | "healthy"
  | "findings"
  | "degraded"
  | "blocked"
  | "failed"
  | "cancelled";

export type LoopTrigger = "manual" | "schedule" | "api";

// Module readiness classification for operational loops.
export type ModuleReadiness =
  | "healthy"
  | "degraded"
  | "no_configuration"
  | "incomplete"
  | "unavailable"
  | "insufficient_data"
  | "not_confirmed";

export type LoopModuleResult = {
  module: string;
  readiness: ModuleReadiness;
  evidence: string;
  origin: string;
  impact: string;
  recommendedAction: string;
};

export type LoopFinding = {
  title: string;
  severity: "info" | "low" | "medium" | "high";
  detail: string;
  evidence?: string;
};

export type LoopDefinition = {
  id: string;
  agentId: string;
  name: string;
  kind: LoopKind;
  status: LoopStatus;
  mode: LoopMode;
  enabled: boolean;
  killed: boolean;
  scheduleIntervalMs: number | null;
  scheduleCron: string | null;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastOutcome: string | null;
  lastSummary: string | null;
  lastErrorSafe: string | null;
  consecutiveFailures: number;
  maxAttempts: number;
  budgetLimit: number | null;
  budgetConsumed: number;
  tenantScope: string;
  workspaceScope: string | null;
  lockedAt: string | null;
  lockedBy: string | null;
  metadata: Record<string, unknown>;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
};

export type LoopRun = {
  id: string;
  loopId: string;
  agentId: string;
  mode: LoopMode;
  status: LoopRunStatus;
  outcome: string | null;
  summary: string | null;
  errorSafe: string | null;
  findings: LoopFinding[];
  modules: LoopModuleResult[];
  tokens: number;
  budgetCharged: number;
  escalationRequired: boolean;
  escalationReason: string | null;
  triggeredBy: LoopTrigger;
  triggeredByUser: string | null;
  tenantScope: string;
  workspaceScope: string | null;
  startedAt: string;
  completedAt: string | null;
};

// What an executor returns. Pure: it does the read-only work; the runtime
// persists the run, advances the schedule, charges budget, and audits.
export type LoopExecutionResult = {
  status: LoopRunStatus;
  summary: string;
  modules?: LoopModuleResult[];
  findings?: LoopFinding[];
  tokens?: number;
  escalationRequired?: boolean;
  escalationReason?: string;
};

export type LoopExecutionContext = {
  definition: LoopDefinition;
  trigger: LoopTrigger;
  now: Date;
};

export type LoopExecutor = (ctx: LoopExecutionContext) => Promise<LoopExecutionResult>;

// Seed shape used to register/define a loop without touching runtime state.
export type LoopSeed = {
  id: string;
  agentId: string;
  name: string;
  kind: LoopKind;
  mode: LoopMode;
  scheduleIntervalMs: number | null;
  enabled?: boolean;
  maxAttempts?: number;
  budgetLimit?: number | null;
  tenantScope?: string;
  metadata?: Record<string, unknown>;
};
