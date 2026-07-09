ALTER TABLE fnrh_property_settings
  DROP CONSTRAINT IF EXISTS fnrh_property_settings_environment_check;

ALTER TABLE fnrh_property_settings
  DROP CONSTRAINT IF EXISTS fnrh_property_settings_cadastur_status_check;

ALTER TABLE fnrh_submission_logs
  DROP CONSTRAINT IF EXISTS fnrh_submission_logs_environment_check;

UPDATE fnrh_property_settings
SET environment = 'homologation'
WHERE environment = 'sandbox';

UPDATE fnrh_submission_logs
SET environment = 'homologation'
WHERE environment = 'sandbox';

UPDATE fnrh_property_settings
SET api_version = 'v2'
WHERE api_version IS NULL OR api_version = '' OR api_version = 'v1';

ALTER TABLE fnrh_property_settings
  ALTER COLUMN api_version SET DEFAULT 'v2';

ALTER TABLE fnrh_property_settings
  ADD CONSTRAINT fnrh_property_settings_environment_check
  CHECK (environment IN ('disabled', 'manual_assisted', 'homologation', 'production'));

ALTER TABLE fnrh_submission_logs
  ADD CONSTRAINT fnrh_submission_logs_environment_check
  CHECK (environment IN ('disabled', 'manual_assisted', 'homologation', 'production'));

ALTER TABLE fnrh_property_settings
  ADD CONSTRAINT fnrh_property_settings_cadastur_status_check
  CHECK (cadastur_status IN ('unknown', 'pending', 'regular', 'irregular', 'expired'));

ALTER TABLE fnrh_property_settings
  ADD COLUMN IF NOT EXISTS api_doc_version TEXT NOT NULL DEFAULT '2.3',
  ADD COLUMN IF NOT EXISTS operation_mode TEXT NOT NULL DEFAULT 'checklist_only',
  ADD COLUMN IF NOT EXISTS cadastur_expires_at DATE,
  ADD COLUMN IF NOT EXISTS fnrh_responsible_email TEXT,
  ADD COLUMN IF NOT EXISTS fnrh_responsible_phone TEXT,
  ADD COLUMN IF NOT EXISTS gov_responsible_link_status TEXT NOT NULL DEFAULT 'unknown',
  ADD COLUMN IF NOT EXISTS credential_status TEXT NOT NULL DEFAULT 'missing',
  ADD COLUMN IF NOT EXISTS api_user_identifier TEXT,
  ADD COLUMN IF NOT EXISTS automatic_submission_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS last_accepted_submission_at TIMESTAMPTZ;

UPDATE fnrh_property_settings
SET credential_status = CASE WHEN api_key_encrypted IS NULL THEN 'missing' ELSE 'saved' END
WHERE credential_status IS NULL OR credential_status = 'missing';

ALTER TABLE fnrh_property_settings
  ADD CONSTRAINT fnrh_property_settings_operation_mode_check
  CHECK (operation_mode IN ('checklist_only', 'precheckin_roomix', 'automatic_integration', 'manual_fallback'));

ALTER TABLE fnrh_property_settings
  ADD CONSTRAINT fnrh_property_settings_gov_responsible_link_status_check
  CHECK (gov_responsible_link_status IN ('unknown', 'linked', 'not_linked'));

ALTER TABLE fnrh_property_settings
  ADD CONSTRAINT fnrh_property_settings_credential_status_check
  CHECK (credential_status IN ('unknown', 'missing', 'saved', 'invalid', 'valid'));
