ALTER TABLE reservations
  ADD COLUMN payment_status TEXT NOT NULL DEFAULT 'pending' CHECK (
    payment_status IN ('pending', 'manual_pending', 'paid', 'expired', 'cancelled')
  );

ALTER TABLE reservations
  ADD COLUMN payment_due_at TEXT;

ALTER TABLE reservations
  ADD COLUMN payment_confirmed_at TEXT;

ALTER TABLE reservations
  ADD COLUMN payment_confirmed_by_user_id TEXT;

ALTER TABLE reservations
  ADD COLUMN cancellation_reason TEXT;

ALTER TABLE reservations
  ADD COLUMN cancelled_at TEXT;

ALTER TABLE reservations
  ADD COLUMN cancelled_by TEXT;

ALTER TABLE reservations
  ADD COLUMN manual_payment_method TEXT;

ALTER TABLE reservations
  ADD COLUMN manual_payment_reference TEXT;

ALTER TABLE reservations
  ADD COLUMN metadata TEXT NOT NULL DEFAULT '{}';

CREATE INDEX IF NOT EXISTS idx_reservations_manual_payment_pending
  ON reservations(property_id, payment_status, payment_due_at, deleted_at);

CREATE INDEX IF NOT EXISTS idx_reservations_cancellation_reason
  ON reservations(property_id, cancellation_reason, cancelled_at, deleted_at);
