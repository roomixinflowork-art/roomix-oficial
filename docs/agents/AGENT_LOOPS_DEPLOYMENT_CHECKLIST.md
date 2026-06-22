# Roomix — Agent Loops Deployment Checklist (canonical flow only)

> Deploy is prepared but NOT executed here: the canonical SaaS-backend flow (VPS via
> push-to-`staging`) is blocked by absent `STAGING_*` secrets. Vercel+Supabase is NOT
> the backend flow — do not migrate/improvise. Console (frontend) deploys via Vercel.

## Canonical flow (confirmed)

- **Backend SaaS** (Express always-on, includes the loop runtime + scheduler worker): GitHub Actions `staging-deploy.yml` on **push → branch `staging`** → SSH/SCP to VPS → `docker compose build && up -d` → healthcheck `GET /api/health`. Migrations run at container start (`db:migrate && start`).
- **Console** (Autonomia e Loops UI): Vercel git-integration on its production branch.

## Objective blocker (record, do not simulate)

- The `staging` deploy job fails at "Prepare remote directory" with `Error: missing server host` because the GitHub **environment "staging" secrets are absent**: `STAGING_HOST`, `STAGING_USER`, `STAGING_SSH_KEY`, `STAGING_PATH`, `STAGING_ENV_FILE`.
  - **Where to configure:** GitHub repo `inflowcompany/roomix` → Settings → Environments → `staging` → secrets.
  - **Until configured, no backend publish is possible** and "loop dispara job real / sobrevive a restart no ambiente publicado" can only be validated locally.

## Required environment variables (NAMES only — never values)

Backend (VPS `.env` via `STAGING_ENV_FILE`):
- DB: `ROOMIX_DATABASE_PROVIDER` (= postgres in prod) + `DATABASE_URL` (Supabase/Postgres).
- Loops (safe defaults): leave `ROOMIX_AGENT_LOOP_WORKER_ENABLED` **unset/false** to keep auto-scheduling off; turn to `true` only when ready. Optional `ROOMIX_AGENT_LOOP_WORKER_INTERVAL_MS` (60000), `_BATCH_SIZE` (10), `ROOMIX_AGENT_LOOP_LOCK_TIMEOUT_MS` (300000), `ROOMIX_AGENT_LOOP_WORKER_ID`, `ROOMIX_AGENT_LOOP_TIMEOUT_MS` (60000). Global kill: `ROOMIX_AGENT_LOOPS_KILL_SWITCH` (leave unset).
- LLM (optional, off by default): `ROOMIX_AGENT_LLM_PROVIDER` (mock/openai), `OPENAI_API_KEY`/`ROOMIX_OPENAI_API_KEY`, `ROOMIX_AGENT_LLM_MODEL`, `ROOMIX_AGENT_LLM_TIMEOUT_MS`. With these unset → safe deterministic fallback.
- Retention (off/dry-run by default): `ROOMIX_AGENT_RETENTION_ENABLED` (leave unset).

Console (Vercel project env): `VITE_ROOMIX_API_BASE` (= https://app.roomix.com.br), optionally `VITE_PLATFORM_CONSOLE_ENV` (the env badge now prefers the backend signal `/api/platform/session/me`, so this is only a fallback).

## Pre-deploy gate (run locally / in CI)

```
npm run lint          # tsc --noEmit
npm run test:agents   # hardening + retention + loops + chat + security + center + recommendations + approvals
npm run build         # full production build
```

## Deploy steps (once secrets exist)

1. Configure the `staging` environment secrets (above).
2. Merge the loops PR into the integration branch, then **push the validated revision to `staging`**.
3. Watch the `Staging Deploy` Actions run: `validate` (lint/build) → `Deploy to VPS` (docker compose) → healthcheck `GET /api/health` must pass.
4. Migrations apply at container start; confirm `agent_loop_definitions` / `agent_loop_runs` exist.

## Post-deploy smoke (published env)

- `GET /api/health` → 200; `mode` reflects the real `NODE_ENV`.
- As `SUPER_ADMIN_ROOMIX`: `GET /api/platform/agents/loops` lists the 4 seeded loops.
- `POST /api/platform/agents/loops/roomix-system-readiness/run` → returns a run with module readiness; a run row is persisted.
- `POST /api/platform/agents/llm/verify` → provider/model/status; **no key** in the response/logs.
- Console: open Autonomia e Loops → loops + LLM status render; env badge reflects the real environment.
- Confirm: `external_write` shows "Bloqueado por política"; `ENGINEERING_DRAFT_PR` unavailable; approvals/audit intact.

## Rollback

- Backend: re-push the previous `staging` revision (revert), redeploy via the same flow; or set `ROOMIX_AGENT_LOOP_WORKER_ENABLED=false` (and/or `ROOMIX_AGENT_LOOPS_KILL_SWITCH=true`) to halt loops without a redeploy. No down-migration needed (additive tables; nothing else depends on them).
- Console: Vercel → redeploy the previous production deployment (instant rollback).

## Do NOT (this delivery)

- Do not migrate the backend to Vercel/Supabase serverless. Do not use the VPS workflow until the `STAGING_*` secrets are configured. Do not enable external_write, billing, rate, reservation, Channel Manager write, external communication, or the external Jarvis relay. Do not enable `ENGINEERING_DRAFT_PR` (no durable executor).
