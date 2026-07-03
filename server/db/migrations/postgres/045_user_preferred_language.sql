-- User-level language preference for authenticated SaaS sessions.

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS preferred_language TEXT NOT NULL DEFAULT 'pt-BR'
  CHECK (preferred_language IN ('pt-BR', 'en', 'es'));

