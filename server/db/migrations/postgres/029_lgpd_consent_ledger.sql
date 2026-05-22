CREATE TABLE IF NOT EXISTS lgpd_consents (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  property_id TEXT NOT NULL,
  subject_type TEXT NOT NULL CHECK (subject_type IN ('guest', 'saas_user', 'property_owner')),
  subject_guest_id TEXT REFERENCES guests(id),
  subject_user_id TEXT REFERENCES users(id),
  subject_reservation_id TEXT REFERENCES reservations(id),
  subject_email_hash TEXT,
  subject_document_hash TEXT,
  consent_purpose TEXT NOT NULL CHECK (
    consent_purpose IN (
      'privacy_policy',
      'terms_of_stay',
      'pre_checkin',
      'marketing_communication',
      'transactional_communication',
      'fnrh_compliance',
      'data_processing'
    )
  ),
  status TEXT NOT NULL DEFAULT 'granted' CHECK (status IN ('granted', 'revoked', 'expired', 'superseded')),
  source TEXT NOT NULL DEFAULT 'admin' CHECK (source IN ('admin', 'pre_checkin', 'import', 'system')),
  policy_version TEXT NOT NULL,
  granted_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  created_by_user_id TEXT REFERENCES users(id),
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ,
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id)
);

CREATE INDEX IF NOT EXISTS idx_lgpd_consents_property_scope
  ON lgpd_consents(tenant_id, organization_id, property_id, consent_purpose, status, created_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_lgpd_consents_subject_guest
  ON lgpd_consents(tenant_id, property_id, subject_guest_id, consent_purpose, status)
  WHERE deleted_at IS NULL AND subject_guest_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_lgpd_consents_subject_user
  ON lgpd_consents(tenant_id, property_id, subject_user_id, consent_purpose, status)
  WHERE deleted_at IS NULL AND subject_user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_lgpd_consents_platform
  ON lgpd_consents(tenant_id, status, created_at DESC)
  WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS lgpd_consent_events (
  id TEXT PRIMARY KEY,
  consent_id TEXT NOT NULL REFERENCES lgpd_consents(id),
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  property_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (
    event_type IN ('consent.granted', 'consent.revoked', 'consent.updated', 'consent.superseded')
  ),
  from_status TEXT CHECK (from_status IS NULL OR from_status IN ('granted', 'revoked', 'expired', 'superseded')),
  to_status TEXT CHECK (to_status IS NULL OR to_status IN ('granted', 'revoked', 'expired', 'superseded')),
  actor_user_id TEXT REFERENCES users(id),
  actor_role TEXT,
  note TEXT,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (property_id, tenant_id, organization_id) REFERENCES properties(id, tenant_id, organization_id)
);

CREATE INDEX IF NOT EXISTS idx_lgpd_consent_events_consent
  ON lgpd_consent_events(consent_id, created_at);

CREATE INDEX IF NOT EXISTS idx_lgpd_consent_events_property_scope
  ON lgpd_consent_events(tenant_id, organization_id, property_id, created_at);
