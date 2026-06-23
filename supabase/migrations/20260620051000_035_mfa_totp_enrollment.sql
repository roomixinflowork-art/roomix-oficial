-- Remote migration already applied before this Supabase migrations directory existed.
-- Version: 20260620051000
-- Remote name: 035_mfa_totp_enrollment
-- Git equivalent: server/db/migrations/postgres/035_mfa_totp_enrollment.sql at ce35350.
-- Remote schema evidence: public.users has mfa_secret and mfa_recovery_codes.
-- No-op marker: keeps local migration history aligned without altering remote state.
select 1;

