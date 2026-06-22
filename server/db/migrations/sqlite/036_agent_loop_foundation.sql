-- Agent Operational Loops — SQLite mirror of postgres/035_agent_loop_foundation.sql.
-- TEXT timestamps (datetime('now')), INTEGER booleans, TEXT json columns.

CREATE TABLE IF NOT EXISTS agent_loop_definitions (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'operational' CHECK (kind IN ('operational', 'engineering')),
  status TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('idle','queued','running','healthy','findings','degraded','blocked','paused','failed','cancelled')),
  mode TEXT NOT NULL DEFAULT 'MANUAL' CHECK (mode IN ('DISABLED','MANUAL','SCHEDULED_REPORT','SCHEDULED_INTERNAL_RECOMMENDATIONS','ENGINEERING_REPORT','ENGINEERING_DRAFT_PR')),
  enabled INTEGER NOT NULL DEFAULT 0,
  killed INTEGER NOT NULL DEFAULT 0,
  schedule_interval_ms INTEGER,
  schedule_cron TEXT,
  next_run_at TEXT,
  last_run_at TEXT,
  last_outcome TEXT,
  last_summary TEXT,
  last_error_safe TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  budget_limit INTEGER,
  budget_consumed INTEGER NOT NULL DEFAULT 0,
  tenant_scope TEXT NOT NULL DEFAULT 'platform',
  workspace_scope TEXT,
  locked_at TEXT,
  locked_by TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_by TEXT,
  updated_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_agent_loop_due ON agent_loop_definitions (enabled, next_run_at);
CREATE INDEX IF NOT EXISTS idx_agent_loop_lock ON agent_loop_definitions (status, locked_at);

CREATE TABLE IF NOT EXISTS agent_loop_runs (
  id TEXT PRIMARY KEY,
  loop_id TEXT NOT NULL REFERENCES agent_loop_definitions(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL,
  mode TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','healthy','findings','degraded','blocked','failed','cancelled')),
  outcome TEXT,
  summary TEXT,
  error_safe TEXT,
  findings_json TEXT NOT NULL DEFAULT '[]',
  modules_json TEXT NOT NULL DEFAULT '[]',
  tokens INTEGER NOT NULL DEFAULT 0,
  budget_charged INTEGER NOT NULL DEFAULT 0,
  escalation_required INTEGER NOT NULL DEFAULT 0,
  escalation_reason TEXT,
  triggered_by TEXT NOT NULL DEFAULT 'schedule' CHECK (triggered_by IN ('manual','schedule','api')),
  triggered_by_user TEXT,
  tenant_scope TEXT NOT NULL DEFAULT 'platform',
  workspace_scope TEXT,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  completed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_agent_loop_runs_loop ON agent_loop_runs (loop_id, started_at);
CREATE INDEX IF NOT EXISTS idx_agent_loop_runs_escalation ON agent_loop_runs (escalation_required, started_at);
