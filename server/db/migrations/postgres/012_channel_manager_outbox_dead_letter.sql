ALTER TABLE channel_manager_outbox_events ADD COLUMN IF NOT EXISTS dead_lettered_at TIMESTAMPTZ;
ALTER TABLE channel_manager_outbox_events ADD COLUMN IF NOT EXISTS dead_letter_reason TEXT;
ALTER TABLE channel_manager_outbox_events ADD COLUMN IF NOT EXISTS requires_manual_review BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE channel_manager_outbox_events ADD COLUMN IF NOT EXISTS last_failure_summary TEXT;
ALTER TABLE channel_manager_outbox_events ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ;
ALTER TABLE channel_manager_outbox_events ADD COLUMN IF NOT EXISTS reviewed_by_user_id TEXT;

CREATE INDEX IF NOT EXISTS idx_channel_manager_outbox_dead_letter
  ON channel_manager_outbox_events(property_id, tenant_id, requires_manual_review, dead_lettered_at);
