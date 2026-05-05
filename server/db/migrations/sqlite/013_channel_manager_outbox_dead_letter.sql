ALTER TABLE channel_manager_outbox_events ADD COLUMN dead_lettered_at TEXT;
ALTER TABLE channel_manager_outbox_events ADD COLUMN dead_letter_reason TEXT;
ALTER TABLE channel_manager_outbox_events ADD COLUMN requires_manual_review INTEGER NOT NULL DEFAULT 0;
ALTER TABLE channel_manager_outbox_events ADD COLUMN last_failure_summary TEXT;
ALTER TABLE channel_manager_outbox_events ADD COLUMN reviewed_at TEXT;
ALTER TABLE channel_manager_outbox_events ADD COLUMN reviewed_by_user_id TEXT;

CREATE INDEX IF NOT EXISTS idx_channel_manager_outbox_dead_letter
  ON channel_manager_outbox_events(property_id, tenant_id, requires_manual_review, dead_lettered_at);
