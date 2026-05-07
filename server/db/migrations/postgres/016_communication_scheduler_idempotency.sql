ALTER TABLE communication_events
ADD COLUMN idempotency_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_communication_events_idempotency
  ON communication_events(idempotency_key);
