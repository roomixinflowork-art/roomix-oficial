# ADR: Roomix SaaS backend as a Vercel serverless function

> Status: **Proposed — POC validated locally.** Part of the Railway → Vercel + Supabase migration (`docs/VERCEL_SUPABASE_MIGRATION_PLAN.md`, Option B).

## Context
The SaaS is a single ~10.7k-line Express monolith run via `tsx server.ts` (`app.listen`, two `setInterval` workers, an in-process pool). The migration assessment rated the `tsx` + explicit `.ts` import specifiers as a *hard* blocker for bundling into a Vercel Node function, and the goal is to run **everything on Vercel** (no Railway, no separate Node host).

## Decision
Wrap the existing Express app as a **single Vercel Node serverless function** rather than rewriting routes:
- `server.ts` exports `startServer()`; when `ROOMIX_SERVERLESS=1` it **returns the built `app`** before binding a port or starting the in-process workers, and the direct-run auto-start is guarded.
- `api/index.ts` is the Vercel handler: sets `ROOMIX_SERVERLESS=1`, memoizes `startServer()`, and delegates each request to the Express `app`.
- A custom **esbuild** build (`npm run build:server`) bundles the handler + all `.ts` modules into one JS file, externalizing `node_modules` + `node:*` built-ins.

## POC result (validated locally, this branch)
- ✅ `esbuild api/index.ts --bundle --platform=node --format=esm --target=node22 --packages=external` bundles the **entire monolith** (all `.ts` specifiers, `pg`, `node:sqlite`) → **1.5 MB, ~300 ms, zero errors**. The "tsx/.ts won't bundle" blocker does **not** apply with a proper esbuild config.
- ✅ Loading the bundle under an HTTP handler builds the Express app, routes, and **`GET /api/health` returns 200** (correct DB provider + live outbox stats) against a migrated SQLite DB.

→ Running the backend as a Vercel function is **feasible**. This unblocks "tudo no Vercel".

## Remaining hardening (before a production deploy — validate on a Vercel preview)
1. **Pool singleton** (separate PR, `chore/supabase-readiness`): required so the function does not exhaust the Supabase pooler. Merge that first.
2. **Runtime path resolution.** The bundle's `import.meta.url`/`process.cwd()` point at the bundle dir, so request-time disk reads break:
   - Booking-engine templates (`dist/booking-engine/templates/...`, `server.ts` template registry) → resolve from a runtime-known base + `vercel.json` `functions.includeFiles`, or inline at build.
   - `migrations/` is **not** needed by the function (migrations run as a separate CI step), so no includeFiles needed there.
3. **Background workers → Vercel Cron.** In-process workers are disabled under `ROOMIX_SERVERLESS=1`; add Cron functions that invoke the existing `channel-manager:outbox:drain` / `communication:automations:drain` entrypoints, plus a stalled-outbox alert.
4. **Raw-body webhooks.** `express.json` `verify` raw-body capture underpins CM-inbound + payment HMAC; confirm the serverless request body reaches Express unmodified (add an integration test posting a known-good HMAC payload).
5. **`vercel.json`**: route `/api/*` + `/booking-engine/*` to the function, serve `dist/` SPA statically with a fallback; pin Node 22; set `maxDuration` on the LLM/long routes; `functions.includeFiles` for the booking-engine output.
6. **Migrations**: run `npm run db:migrate` as a single serialized CI step against the Supabase session pooler (advisory lock added in `chore/supabase-readiness`).

## Consequences
- Minimal route changes — the Express app is reused as-is behind a handler.
- One function (catch-all) keeps cold-start surface small but means the whole app loads per cold start (~1.5 MB bundle); acceptable, revisit if cold starts hurt.
- Edge runtime remains impossible (uses `pg`/`node:sqlite`/`fs`); Node runtime only.
