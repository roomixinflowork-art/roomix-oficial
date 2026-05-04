# Roomix PostgreSQL Readiness

This is the database direction for real Roomix SaaS production.

No production PostgreSQL connection is committed or active by default. SQLite remains available for local development and smoke tests; PostgreSQL is now supported by the provider layer for migrations, seed, readiness checks and persistent auth.

## Recommended Decision

Use this strategy:

1. Keep SQLite for local development and smoke tests.
2. Use SQLite in staging only with an explicit persistent Docker volume and backup, if a short temporary path is needed.
3. Use PostgreSQL or a managed PostgreSQL-compatible service for production SaaS.

Do not connect reservations, calendar, finance, guest documents or Channel Manager state to disposable SQLite.

## Why PostgreSQL For Production

PostgreSQL is the right target for Roomix because the product will need:

- strong multi-tenant constraints
- safer concurrent reservation/calendar writes
- transaction isolation for availability and overbooking prevention
- managed backups and point-in-time restore
- better audit log retention
- row-level security as a future hardening layer
- mature JSON support for flexible module metadata
- reliable indexing for tenant/property-scoped queries

SQLite is useful for dev, but it is not the final storage layer for a multi-account hotel PMS.

## Provider Configuration

Current local/dev:

```bash
ROOMIX_DATABASE_PROVIDER=sqlite
DATABASE_URL=file:./data/roomix.sqlite
ROOMIX_DATABASE_MODE=development
```

Temporary staging SQLite, only with a persistent volume:

```bash
ROOMIX_DATABASE_PROVIDER=sqlite
DATABASE_URL=file:/app/data/roomix.sqlite
ROOMIX_DATABASE_MODE=sqlite_staging
```

Future production PostgreSQL:

```bash
ROOMIX_DATABASE_PROVIDER=postgres
DATABASE_URL=postgresql://roomix_app:REDACTED@postgres-host:5432/roomix
```

Never commit real credentials.

## Current Provider State

`server/db/database.ts` can now detect:

- `sqlite`
- `postgres`

SQLite opens normally for local/dev.

PostgreSQL is detected and uses the `pg` driver for migrations, QA seed, readiness checks, the persistent auth/session store and the first inventory foundation for properties, room types and rooms.

## Current SQLite Coupling

The legacy low-level SQLite helper remains intentionally small and SQLite-specific in these places:

- `DatabaseSync` from `node:sqlite`
- `db.prepare(...).get()`, `.all()` and `.run()`
- `db.exec(...)`
- migration timestamps using `datetime('now')`
- boolean-like fields using `INTEGER`
- JSON stored as `TEXT`
- conflict syntax based on SQLite-compatible `ON CONFLICT`
- migration tracking table created with SQLite SQL

These are fine for local/dev. Runtime auth now goes through provider-specific repositories instead of calling SQLite helpers directly.

## PostgreSQL Migration Differences

When creating PostgreSQL migrations, adapt:

- timestamps: use `TIMESTAMPTZ NOT NULL DEFAULT now()`
- booleans: use `BOOLEAN NOT NULL DEFAULT false`
- JSON: use `JSONB`
- IDs: keep application-generated text/UUID IDs or switch consistently to UUID
- constraints: keep explicit foreign keys and tenant/property indexes
- soft delete: keep `deleted_at TIMESTAMPTZ`
- unique nullable scopes: review SQLite vs PostgreSQL null uniqueness behavior
- indexes: add compound indexes for tenant/property/user/action/date queries
- transactions: use the PostgreSQL client transaction API, not `db.exec("BEGIN")`

Recommended future layout:

```text
server/db/migrations/sqlite/
server/db/migrations/postgres/
server/db/providers/sqlite.ts  (future repository adapter)
server/db/providers/postgres.ts (future repository adapter)
```

Current migrations already live under provider-specific folders. Auth uses a provider-aware repository in `server/db/authRepository.ts`; future operational modules should follow that pattern instead of adding SQL directly to route handlers.

## Local PostgreSQL With Docker

Optional local database:

```bash
docker compose -f docker-compose.postgres.yml up -d
```

Example local env:

```bash
ROOMIX_DATABASE_PROVIDER=postgres
DATABASE_URL=postgresql://roomix_app:roomix_local_dev_password@127.0.0.1:5433/roomix
```

This password is local development only. Do not reuse it in staging or production.

Run:

```bash
npm run db:migrate
npm run db:seed
npm run db:postgres:test
```

If `ROOMIX_DATABASE_PROVIDER` is not `postgres`, `npm run db:postgres:test` skips safely.

## Staging Checklist

For SQLite temporary staging:

- add a Docker volume for `/app/data`
- set `ROOMIX_DATABASE_PROVIDER=sqlite`
- set `DATABASE_URL=file:/app/data/roomix.sqlite`
- set `ROOMIX_DATABASE_MODE=sqlite_staging`
- run migrations intentionally
- configure backup for the mounted volume
- do not store real production customer data

For PostgreSQL staging:

- provision a staging database
- create a non-superuser application role
- store `DATABASE_URL` only in GitHub/VPS secrets
- run migrations from a controlled release step
- run seeds only for QA/staging mock data
- configure automated backups
- verify restore procedure

## Production Checklist

- use PostgreSQL or managed PostgreSQL-compatible service
- enable automated backups and point-in-time restore
- define restore test cadence
- use least-privilege DB user
- use TLS where available
- store credentials only in secrets
- run migrations before app rollout or with a controlled release step
- keep tenant/property indexes mandatory
- add tests for cross-tenant IDOR/BOLA before migrating each module

## Persistent Auth Status

`server/db/authRepository.ts` supports SQLite and PostgreSQL:

- login reads active users from `users`
- password hashes stay in `password_hash`
- session cookies are opaque
- `auth_sessions.session_hash` stores only the SHA-256 hash of the cookie token
- logout and expiry revoke database sessions
- `/me` returns the database user plus only allowed properties
- RBAC/property guards resolve access from memberships instead of frontend-provided scope

Use `ROOMIX_SEED_DEFAULT_PASSWORD_HASH` or `ROOMIX_AUTH_DEFAULT_PASSWORD_HASH` when seeding known QA passwords. Without an explicit hash, seeded users get locked random hashes.

## Before Migrating Operational Modules

The safest next step is to provision persistent PostgreSQL for staging/production and then migrate the remaining operational modules in small scoped slices: reservations/guests first, then rates, then finance/documents/integrations.
