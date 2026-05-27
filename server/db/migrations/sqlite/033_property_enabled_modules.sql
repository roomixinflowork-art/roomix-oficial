-- Roomix SaaS — persist the explicit module entitlements set by the
-- Platform Console "Criar conta individual" flow.
--
-- When NULL, `getEnabledModulesForProperty()` falls back to the plan
-- default bundle (current behaviour preserved for legacy rows).
-- When NOT NULL, the SaaS uses the JSON array directly so superadmin
-- selections (e.g. a Starter property with Financeiro) survive
-- reload and login.
ALTER TABLE properties ADD COLUMN enabled_modules TEXT;
