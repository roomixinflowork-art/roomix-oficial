ALTER TABLE channel_manager_outbox_events ADD COLUMN locked_at TEXT;
ALTER TABLE channel_manager_outbox_events ADD COLUMN locked_by TEXT;
ALTER TABLE channel_manager_outbox_events ADD COLUMN last_delivery_started_at TEXT;

CREATE INDEX IF NOT EXISTS idx_channel_manager_outbox_lock
  ON channel_manager_outbox_events(status, locked_at, next_retry_at);
