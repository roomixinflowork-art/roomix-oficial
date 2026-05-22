ALTER TABLE lgpd_request_events
  DROP CONSTRAINT IF EXISTS lgpd_request_events_event_type_check;

ALTER TABLE lgpd_request_events
  ADD CONSTRAINT lgpd_request_events_event_type_check
  CHECK (
    event_type IN (
      'created',
      'status_changed',
      'event_added',
      'rejected',
      'completed',
      'canceled',
      'export_preview_generated',
      'anonymization_dry_run_generated'
    )
  );
