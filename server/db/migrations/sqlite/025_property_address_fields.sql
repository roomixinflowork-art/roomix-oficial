ALTER TABLE properties ADD COLUMN postal_code TEXT;
ALTER TABLE properties ADD COLUMN street TEXT;
ALTER TABLE properties ADD COLUMN address_number TEXT;
ALTER TABLE properties ADD COLUMN address_complement TEXT;
ALTER TABLE properties ADD COLUMN neighborhood TEXT;
ALTER TABLE properties ADD COLUMN city TEXT;
ALTER TABLE properties ADD COLUMN state TEXT;
ALTER TABLE properties ADD COLUMN country TEXT;

CREATE INDEX IF NOT EXISTS idx_properties_address_scope
  ON properties(tenant_id, organization_id, country, state, city);
