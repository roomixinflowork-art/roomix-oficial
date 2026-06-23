-- Remote migration already applied before this Supabase migrations directory existed.
-- Version: 20260621004136
-- Remote name: user_last_login
-- Git equivalent: server/db/migrations/postgres/036_user_last_login.sql at 5192960.
-- Remote schema evidence: public.users has last_login_at and previous_login_at.
-- No-op marker: keeps local migration history aligned without altering remote state.
select 1;

