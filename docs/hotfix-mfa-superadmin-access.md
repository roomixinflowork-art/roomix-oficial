# Hotfix MFA Superadmin Access

Date: 2026-07-03

## Scope

Fix the login loop where `ROOMIX_MFA_REQUIRED=true` sent an unenrolled `SUPER_ADMIN_ROOMIX` to MFA setup but did not issue any session that could call the setup endpoint. This hotfix does not change billing, onboarding, RLS, payment providers, migrations, or tenant data access.

## Root Cause

`POST /api/auth/login` returned `MFA_ENROLLMENT_REQUIRED` for an unenrolled superadmin while the only setup endpoints, `/api/auth/mfa/enroll` and `/api/auth/mfa/verify-setup`, required an authenticated session. Because login intentionally did not create a session before MFA, the Console could only show guidance and the user stayed blocked.

## Fix

- `POST /api/auth/login` now returns a short-lived setup `challengeId` for `MFA_ENROLLMENT_REQUIRED`.
- `POST /api/auth/mfa/enroll-login` starts MFA setup from that password-bound challenge and still does not issue a session.
- `POST /api/auth/mfa/verify-setup-login` verifies the TOTP, activates MFA, consumes the setup challenge, and only then issues the normal session cookie.
- Existing enrolled users still receive `MFA_REQUIRED` and must pass the challenge.
- The Console login screen now completes setup inline instead of telling the operator to enter the Console before they have a valid session.

## Files

- `server.ts`
- `scripts/mfa-totp-smoke.ts`
- `docs/SECURITY.md`
- Console: `src/auth/api.ts`, `src/auth/AuthContext.tsx`, `src/views/LoginScreen.tsx`, `src/styles/auth.css`

## Validation

- SaaS: `npm run mfa:test`
- SaaS: `npm run internal-access:test`
- SaaS: `npm run lint`
- SaaS: `npm run build`
- Console: `npm run lint`
- Console: `$env:VITE_ROOMIX_API_BASE='https://app.roomix.com.br'; npm run build`
- Console: `$env:VITE_ROOMIX_API_BASE='https://app.roomix.com.br'; npm run smoke`

## Deployment Notes

Production deploy is allowed only for this MFA/access hotfix. No `supabase db reset`, no `supabase migration repair`, no `supabase db push`, and no real payment provider action are part of this change.

## Post-Deploy

Pending until deployment:

- Validate `https://app.roomix.com.br/api/health`.
- Validate `https://plataformroomixconsole.com/api/proxy/health`.
- Confirm Marina's real email has `SUPER_ADMIN_ROOMIX` / `SUPER_ADMIN`.
- Confirm Marina is routed to MFA setup if unenrolled and to challenge after setup.
