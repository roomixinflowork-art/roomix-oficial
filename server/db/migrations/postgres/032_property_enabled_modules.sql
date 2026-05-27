-- Roomix SaaS — persist module entitlements set by the Platform
-- Console "Criar conta individual" flow. See sqlite/033 for context.
ALTER TABLE properties ADD COLUMN IF NOT EXISTS enabled_modules JSONB;
