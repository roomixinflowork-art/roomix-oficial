CREATE TABLE IF NOT EXISTS agent_recommendations (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  organization_id TEXT,
  property_id TEXT,
  source_agent TEXT NOT NULL,
  source_tool TEXT,
  source_run_id TEXT,
  type TEXT NOT NULL
    CHECK (type IN (
      'operational_health',
      'customer_success',
      'security',
      'configuration',
      'automation_opportunity',
      'onboarding',
      'billing',
      'integration'
    )),
  priority TEXT NOT NULL
    CHECK (priority IN ('low', 'medium', 'high', 'critical')),
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'in_review', 'copied', 'resolved', 'dismissed')),
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  reason TEXT,
  recommended_action TEXT NOT NULL,
  message_suggestion TEXT,
  training_topics_json TEXT NOT NULL DEFAULT '[]',
  automation_opportunities_json TEXT NOT NULL DEFAULT '[]',
  detected_risks_json TEXT NOT NULL DEFAULT '[]',
  evidence_json TEXT NOT NULL DEFAULT '{}',
  assigned_to TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at TEXT,
  dismissed_at TEXT,
  deleted_at TEXT,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (organization_id) REFERENCES organizations(id),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id),
  FOREIGN KEY (source_run_id) REFERENCES agent_runs(id),
  FOREIGN KEY (created_by) REFERENCES users(id),
  FOREIGN KEY (assigned_to) REFERENCES users(id)
);

CREATE INDEX IF NOT EXISTS idx_agent_recommendations_scope
  ON agent_recommendations(tenant_id, organization_id, property_id, status, priority, created_at)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_agent_recommendations_source
  ON agent_recommendations(tenant_id, source_agent, source_tool, source_run_id)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_agent_recommendations_dedupe
  ON agent_recommendations(tenant_id, organization_id, property_id, type, title, status)
  WHERE deleted_at IS NULL;

