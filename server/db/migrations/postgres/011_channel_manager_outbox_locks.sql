ALTER TABLE channel_manager_outbox_events ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ;
ALTER TABLE channel_manager_outbox_events ADD COLUMN IF NOT EXISTS locked_by TEXT;
ALTER TABLE channel_manager_outbox_events ADD COLUMN IF NOT EXISTS last_delivery_started_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_channel_manager_outbox_lock
  ON channel_manager_outbox_events(status, locked_at, next_retry_at);
