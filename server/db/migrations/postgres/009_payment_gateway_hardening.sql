ALTER TABLE payment_gateway_connections
  ADD COLUMN IF NOT EXISTS secrets_encrypted TEXT;

ALTER TABLE payment_records
  ADD COLUMN IF NOT EXISTS external_reference TEXT;

UPDATE payment_records
SET external_reference = internal_reference
WHERE external_reference IS NULL;

ALTER TABLE payment_records
  DROP CONSTRAINT IF EXISTS payment_records_type_check;

ALTER TABLE payment_records
  ADD CONSTRAINT payment_records_type_check
  CHECK (type IN ('reservation', 'direct_booking', 'service', 'manual', 'deposit', 'balance'));

ALTER TABLE payment_records
  DROP CONSTRAINT IF EXISTS payment_records_status_check;

ALTER TABLE payment_records
  ADD CONSTRAINT payment_records_status_check
  CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled', 'refunded', 'expired', 'failed', 'in_process', 'in_mediation'));

ALTER TABLE payment_webhook_events
  DROP CONSTRAINT IF EXISTS payment_webhook_events_processing_status_check;

ALTER TABLE payment_webhook_events
  ADD CONSTRAINT payment_webhook_events_processing_status_check
  CHECK (processing_status IN ('received', 'processed', 'ignored', 'failed', 'duplicate'));

CREATE UNIQUE INDEX IF NOT EXISTS idx_pr_provider_external_payment_unique
  ON payment_records(gateway_provider, external_payment_id)
  WHERE external_payment_id IS NOT NULL AND external_payment_id <> '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_pr_provider_external_reference_unique
  ON payment_records(gateway_provider, external_reference)
  WHERE external_reference IS NOT NULL AND external_reference <> '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_pwe_provider_event_unique
  ON payment_webhook_events(provider, external_event_id)
  WHERE external_event_id IS NOT NULL AND external_event_id <> '';
