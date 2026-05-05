CREATE TABLE IF NOT EXISTS booking_engine_settings (
  property_id TEXT PRIMARY KEY REFERENCES properties(id) ON DELETE CASCADE,
  settings_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_booking_engine_settings_updated_at
  ON booking_engine_settings(updated_at);
