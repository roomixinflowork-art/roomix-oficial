# Roomix Backup and DRP Runbook

Status: P0 staging/pilot hardening. This runbook does not activate real OTA,
payment gateway, or FNRH production traffic.

Last audited: 2026-05-21.

## Objective

Define how Roomix protects and restores the PostgreSQL database used by the
Railway staging/pilot environment without exposing secrets or copying real data
to unsafe local storage.

This document covers:

- Railway PostgreSQL managed backups and point-in-time recovery (PITR).
- Manual logical backups with `pg_dump` for controlled drills.
- Restore drills into isolated databases only.
- Post-restore integrity checks.
- Incident response and rollback boundaries.

## Scope and Safety Rules

Always do:

- Treat `DATABASE_URL`, `DATABASE_PUBLIC_URL`, `PGPASSWORD`, cookies, API keys,
  guest documents, payment tokens, FNRH payloads, and webhook secrets as secrets.
- Restore into an isolated database first: local PostgreSQL, a temporary Railway
  Postgres service, or a dedicated restore environment.
- Validate `schema_migrations`, table presence, scoped table counts, and health
  before pointing any app at a restored database.
- Keep dumps under `tmp/backups/` or another ignored encrypted operator vault.

Never do:

- Never restore over the active Railway app database.
- Never commit `.dump`, `.backup`, `.sql.gz`, raw SQL dumps, `.env`, or logs with
  credentials.
- Never print full connection strings or dump contents in terminal output,
  tickets, docs, Notion, or LLM prompts.
- Never use a production guest/payment/FNRH dump on an unencrypted personal
  machine.
- Never activate real OTA, real payment gateway, or FNRH production as part of a
  database recovery drill.

## Current Railway State Observed

Read-only checks on 2026-05-21 showed:

- Railway project: `triumphant-quietude`.
- Linked app service: `roomix-oficial`, online.
- Railway environment label: `production`; operationally this is the controlled
  staging/pilot environment.
- Railway app service has `DATABASE_URL` and `ROOMIX_DATABASE_PROVIDER` variables.
  Values were not printed.
- Railway Postgres services observed: `Postgres` and `Postgres-JM-Z`.
- Both Postgres services expose `DATABASE_URL` and `DATABASE_PUBLIC_URL`.
  Values were not printed.
- Both Postgres services have 50 GB volumes mounted at
  `/var/lib/postgresql/data`.
- No Railway PITR/WAL archive variables were present in the checked service
  variable names.
- Local shell had PostgreSQL port `5433` listening.
- Local `pg_dump`, `pg_restore`, and `psql` were not available on `PATH`.

Railway's current product documentation exposes database backups through the
volume backup flow and describes PITR as a recovery workflow that restores into a
new Railway service. The current project plan and backup enablement must still
be confirmed in the Railway dashboard before real customer data is accepted.

Useful references:

- https://docs.railway.com/volumes/backups
- https://docs.railway.com/volumes/point-in-time-recovery
- https://www.postgresql.org/docs/current/app-pgdump.html
- https://www.postgresql.org/docs/current/app-pgrestore.html

## Backup Policy

### Staging/Pilot Internal

- Frequency:
  - Railway managed volume backups: enable daily backups if available on the
    current plan.
  - Manual logical backup: before migration batches, large data fixes, billing
    changes, or pilot onboarding.
- Retention:
  - Minimum 7 daily restore points for pilot.
  - Keep manual logical dumps only as long as needed for a drill or rollback
    window, then delete securely.
- Storage:
  - Preferred: Railway managed backup storage.
  - Manual: ignored local `tmp/backups/` for non-sensitive QA/staging data only,
    or encrypted operator storage for any customer-like data.
- Verification:
  - At least one restore drill before pilot.
  - Repeat monthly during pilot, and before each high-risk migration.

### Future Production Real

- Frequency:
  - Managed backups at least daily.
  - PITR/WAL archive enabled with a restore target suitable for business needs.
- Retention:
  - 30 days minimum unless legal/commercial policy says otherwise.
  - Longer retention for audit logs only if LGPD retention policy allows it.
- Verification:
  - Restore drill at least monthly.
  - Full DRP exercise quarterly.
  - Restore evidence recorded without secrets or raw data.

## RPO and RTO

Initial targets:

| Environment | RPO | RTO | Notes |
| --- | --- | --- | --- |
| Staging/pilot internal | 24 hours | 4 hours | Acceptable only before real paid production. |
| Pilot with real operational data | 12 hours | 2 hours | Requires enabled managed backups and restore drill evidence. |
| Future production real | 1 hour or better | 1 hour or better | Requires PITR, alerting, runbook ownership, and tested rollback. |

RPO means maximum acceptable data loss. RTO means maximum time to recover service.

## How Backup Is Generated

Preferred Railway path:

1. Open Railway project `triumphant-quietude`.
2. Select the active Postgres service used by `roomix-oficial`.
3. Open volume/backups.
4. Confirm scheduled backups are enabled.
5. Before risky migration, create or verify a fresh restore point.
6. Record only backup timestamp, source service name, and operator. Do not record
   credentials or raw dump URLs.

Manual logical backup path:

```bash
ROOMIX_DRP_CONFIRM=true npm run db:backup:pg
```

For dry-run only:

```bash
npm run db:backup:pg -- --dry-run
```

The script refuses real backup without `ROOMIX_DRP_CONFIRM=true`, refuses
`NODE_ENV=production` unless `ROOMIX_DRP_ALLOW_PRODUCTION_BACKUP=true` is also
set, masks connection details, and writes to `tmp/backups/`.

Manual logical backup requires `pg_dump` on `PATH`.

## How To Restore In An Isolated Environment

Never restore over the active database.

Recommended Railway restore drill:

1. Use Railway Backups/PITR to restore into a new temporary Postgres service.
2. Do not connect the production/staging app to this restored service.
3. Set a local shell or temporary validation environment to the restored
   service's `DATABASE_PUBLIC_URL`.
4. Run post-restore validation:

```bash
ROOMIX_DRP_VALIDATE_CONFIRM=true npm run db:restore:validate
```

5. Validate app readiness only against an isolated app instance or local process.
6. Destroy the temporary restored service after evidence is captured and the
   retention window allows it.

Recommended local restore drill for non-sensitive QA data:

1. Start local Postgres on port 5433 using `docker-compose.postgres.yml`.
2. Restore a QA-only logical backup into a fresh local database.
3. Run:

```bash
ROOMIX_DATABASE_PROVIDER=postgres DATABASE_URL="<isolated-postgres-url>" npm run db:restore:validate
ROOMIX_DATABASE_PROVIDER=postgres DATABASE_URL="<isolated-postgres-url>" npm run db:postgres:test
```

If the dump contains real or customer-like data, do not use this local path
unless the machine and storage are approved/encrypted.

## Restore Drill Checklist

Before:

- [ ] Identify active app service and active Postgres service.
- [ ] Confirm backup timestamp and expected RPO.
- [ ] Confirm restore target is isolated and disposable.
- [ ] Confirm no OTA/gateway/FNRH production variables are enabled in the target.
- [ ] Confirm operator has approval for any real/customer-like data.

During:

- [ ] Restore into new database/service only.
- [ ] Do not print connection strings.
- [ ] Do not copy dumps to tracked folders.
- [ ] Run `npm run db:restore:validate`.
- [ ] Run `npm run db:postgres:test` when target is safe for QA mutations.
- [ ] Validate `/api/health` only on isolated app target.

After:

- [ ] Record start/end time.
- [ ] Record RTO achieved.
- [ ] Record latest migration restored.
- [ ] Record validation status.
- [ ] Delete temporary dumps/services after approval.
- [ ] Create follow-up tasks for gaps.

## Post-Restore Validation

Mandatory checks:

- `schema_migrations` exists and contains all expected PostgreSQL migrations.
- Core scope tables exist:
  - `tenants`
  - `organizations`
  - `properties`
  - `users`
  - `user_property_access`
  - `auth_sessions`
  - `audit_logs`
- Operations tables exist:
  - `room_types`
  - `rooms`
  - `room_beds`
  - `guests`
  - `reservations`
  - `rate_templates`
  - `rate_calendar_overrides`
- Billing/payment tables exist:
  - `plans`
  - `subscriptions`
  - `billing_invoices`
  - `payment_gateway_connections`
  - `payment_records`
  - `payment_webhook_events`
- FNRH tables exist:
  - `fnrh_property_settings`
  - `fnrh_reservation_status`
  - `fnrh_submission_logs`
- Communication/outbox tables exist:
  - `communication_events`
  - `communication_templates`
  - `communication_automation_rules`
  - `communication_notifications`
  - `communication_outbox`
  - `channel_manager_outbox_events`
- Tenant/property scoped tables still have tenant/property columns where expected.
- The app health endpoint returns 200 only in isolated validation target.
- Logs contain no full documents, CPF, card data, gateway tokens, auth cookies, or
  connection strings.

## Incident Response

Use this sequence:

1. Freeze writes if data corruption is suspected.
2. Announce incident owner and comms channel.
3. Capture deployment ID, app service, Postgres service, and approximate
   incident start time.
4. Stop risky workers if relevant:
   - communication drain workers
   - Channel Manager outbox worker
   - payment webhook processing
   - FNRH queue/retry
5. Confirm latest safe backup/restore point.
6. Restore into isolated database.
7. Validate restore.
8. Decide with human approval:
   - redeploy previous app version,
   - point isolated app at restored DB,
   - run a surgical repair,
   - or keep service paused.
9. Re-enable traffic gradually.
10. Record postmortem and update this runbook.

## Rollback Boundaries

Allowed without touching real integrations:

- Redeploy previous app commit.
- Restore database into isolated target.
- Validate with QA users and synthetic data.
- Disable workers/feature flags.

Requires explicit human approval:

- Pointing the live app to a restored database.
- Deleting a Railway service or volume.
- Restoring customer-like data locally.
- Running a destructive SQL repair.
- Enabling real OTA, real gateway, or FNRH production after recovery.

## Automation vs Manual Control

Automate:

- Static DRP checklist checks.
- Backup script safety gates.
- Restore validation metadata checks.
- CI verification that dumps are ignored.
- Monthly restore drill reminders.

Keep manual:

- Creating/confirming Railway managed backup policy.
- Initiating restore from Railway dashboard/PITR.
- Approving any handling of customer-like data.
- Repointing app `DATABASE_URL`.
- Destroying restored services or deleting backups.

## Commands

Readiness:

```bash
npm run drp:check
```

Backup dry-run:

```bash
npm run db:backup:pg -- --dry-run
```

Manual backup, explicit confirmation required:

```bash
ROOMIX_DRP_CONFIRM=true npm run db:backup:pg
```

Restore drill dry-run:

```bash
npm run db:restore:dry-run
```

Validate restored database:

```bash
ROOMIX_DRP_VALIDATE_CONFIRM=true npm run db:restore:validate
```

Local PostgreSQL validation:

```bash
$env:ROOMIX_DATABASE_PROVIDER="postgres"
$env:DATABASE_URL="<isolated-postgres-url>"
npm run db:restore:validate
npm run db:postgres:test
```

## Before Real Customers

Required:

- Railway backup policy confirmed in dashboard.
- At least one restore drill completed and timed.
- RPO/RTO recorded and accepted.
- PITR decision documented for the paid production tier.
- `pg_dump`, `pg_restore`, and `psql` installed on the operator machine or CI
  recovery environment.
- Restore validation script passing against an isolated restored database.
- Incident owner and escalation path defined.
- No real OTA/gateway/FNRH production flow enabled by the drill.
