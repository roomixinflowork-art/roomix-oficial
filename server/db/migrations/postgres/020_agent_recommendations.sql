CREATE TABLE IF NOT EXISTS agent_recommendations (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  organization_id TEXT REFERENCES organizations(id),
  property_id TEXT,
  source_agent TEXT NOT NULL,
  source_tool TEXT,
  source_run_id TEXT REFERENCES agent_runs(id),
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
  training_topics_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  automation_opportunities_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  detected_risks_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  evidence_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  assigned_to TEXT REFERENCES users(id),
  created_by TEXT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ,
  dismissed_at TIMESTAMPTZ,
  deleted_at TIMESTAMPTZ,
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id)
);

CREATE INDEX IF NOT EXISTS idx_agent_recommendations_scope
  ON agent_recommendations(tenant_id, organization_id, property_id, status, priority, created_at)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_agent_recommendations_source
  ON agent_recommendations(tenant_id, source_agent, source_tool, source_run_id)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_agent_recommendations_dedupe
  ON agent_recommendations(tenant_id, organization_id, property_id, type, lower(title), status)
  WHERE deleted_at IS NULL;

