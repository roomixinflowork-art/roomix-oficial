-- Agent Operational Loops — durable, restart-survivable loop runtime.
-- Modeled on 034_approval_requests.sql. Loops are platform/agent-level
-- (not property-row-level), so scope is descriptive TEXT (no composite FK).
-- Folds the requested loop concepts into two tables:
--   definitions  ← definition + state + schedule + budget + locks + kill switch
--   runs         ← run log + outcome + findings + escalation
-- Nothing is enabled by default (enabled=false); the scheduler worker is
-- env-gated and off by default.

CREATE TABLE IF NOT EXISTS agent_loop_definitions (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'operational' CHECK (kind IN ('operational', 'engineering')),
  status TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('idle','queued','running','healthy','findings','degraded','blocked','paused','failed','cancelled')),
  mode TEXT NOT NULL DEFAULT 'MANUAL' CHECK (mode IN ('DISABLED','MANUAL','SCHEDULED_REPORT','SCHEDULED_INTERNAL_RECOMMENDATIONS','ENGINEERING_REPORT','ENGINEERING_DRAFT_PR')),
  enabled BOOLEAN NOT NULL DEFAULT false,
  killed BOOLEAN NOT NULL DEFAULT false,
  schedule_interval_ms BIGINT,
  schedule_cron TEXT,
  next_run_at TIMESTAMPTZ,
  last_run_at TIMESTAMPTZ,
  last_outcome TEXT,
  last_summary TEXT,
  last_error_safe TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  budget_limit INTEGER,
  budget_consumed INTEGER NOT NULL DEFAULT 0,
  tenant_scope TEXT NOT NULL DEFAULT 'platform',
  workspace_scope TEXT,
  locked_at TIMESTAMPTZ,
  locked_by TEXT,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by TEXT,
  updated_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_agent_loop_due ON agent_loop_definitions (enabled, next_run_at);
CREATE INDEX IF NOT EXISTS idx_agent_loop_lock ON agent_loop_definitions (status, locked_at);
ALTER TABLE agent_loop_definitions ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS agent_loop_runs (
  id TEXT PRIMARY KEY,
  loop_id TEXT NOT NULL REFERENCES agent_loop_definitions(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL,
  mode TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','healthy','findings','degraded','blocked','failed','cancelled')),
  outcome TEXT,
  summary TEXT,
  error_safe TEXT,
  findings_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  modules_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  tokens INTEGER NOT NULL DEFAULT 0,
  budget_charged INTEGER NOT NULL DEFAULT 0,
  escalation_required BOOLEAN NOT NULL DEFAULT false,
  escalation_reason TEXT,
  triggered_by TEXT NOT NULL DEFAULT 'schedule' CHECK (triggered_by IN ('manual','schedule','api')),
  triggered_by_user TEXT,
  tenant_scope TEXT NOT NULL DEFAULT 'platform',
  workspace_scope TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_agent_loop_runs_loop ON agent_loop_runs (loop_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_loop_runs_escalation ON agent_loop_runs (escalation_required, started_at DESC);
ALTER TABLE agent_loop_runs ENABLE ROW LEVEL SECURITY;
