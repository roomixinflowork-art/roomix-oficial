# Roomix — Deployment Topology (real, confirmed)

> Fase 0 do programa Operational Loops. Apenas nomes de variáveis/serviços/fluxos — **sem segredos/URLs privadas/PII**.
> Fonte: varredura read-only dos dois repos (SaaS `inflowcompany/roomix`, Console `inflowcompany/roomixconsole_plataform`).

## Visão geral

| Sistema | Domínio | Hospedagem real | Como deploya |
|---|---|---|---|
| **Roomix Platform Console** | plataformroomixconsole.com.br | **Vercel** (git integration) | Push/merge na branch de produção (config no dashboard Vercel) → build `tsc --noEmit && vite build` → `dist`. Sem CI no repo. |
| **Roomix SaaS (frontend SPA)** | roomix.com.br / app.roomix.com.br | **Servido pelo próprio backend** (`express.static(dist)` + catch-all) | Junto com o backend (um artefato só) |
| **Roomix SaaS (backend/API)** | app.roomix.com.br | **Processo Express always-on** (`tsx server.ts`, `app.listen(PORT,'0.0.0.0')`) num **VPS via Docker + Traefik** | GitHub Actions `staging-deploy.yml` on **push → branch `staging`** → SSH/SCP pro VPS → `docker compose build && up -d` → healthcheck `/api/health` |

Evidência: `server.ts:10803-10808` (static+catch-all), `server.ts:10810` (listen), `.github/workflows/staging-deploy.yml:3-6,110-208`, `docker-compose.yml` (Traefik Host `staging.roomix.com.br`), `roomix-platform-console/vercel.json:3-27`, `.vercel/project.json`.

## Fluxos canônicos vs. legados

- **Canônico hoje (backend SaaS):** push na branch `staging` → Actions → VPS (Docker). **`/api/health`** é o healthcheck. Migrations rodam no boot do container (`Dockerfile:31`, `railway.json:8`: `db:migrate && start`).
- **Console:** Vercel git-integration (sem Actions). Branch de produção = setting do dashboard (não está no repo; existem `origin/main` e `origin/homolog`).
- **Legado/secundário:** `railway.json` (NIXPACKS) coexiste com Dockerfile, mas **nenhum workflow referencia Railway**; o caminho ativo é VPS+Docker. **Não usar Railway por suposição.**
- **Vercel + Supabase para o backend SaaS:** **NÃO wired** — sem `vercel.json`/`.vercel`/`supabase/` no repo SaaS. É só o `docs/VERCEL_SUPABASE_MIGRATION_PLAN.md` (DRAFT). O backend Express **não encaixa em Vercel serverless as-is** (listener always-on, imports `.ts`, workers `setInterval`, raw-body p/ HMAC).

## Banco

`getDatabaseProvider()` resolve `sqlite|postgres` de `ROOMIX_DATABASE_PROVIDER`/`DATABASE_URL` (`database.ts:40-67`). Produção **recusa SQLite sem guard** e exige `DATABASE_URL` (Postgres/Supabase). Migrations dual-dialect (`postgres/` e `sqlite/`), aplicadas por diretório, versão = nome do arquivo (`migrate.ts:37-126`).

## Ambiente (sinal confiável)

- O rótulo do Console **"Homologação segura"** vem de **`VITE_PLATFORM_CONSOLE_ENV`** (build-time, `App.tsx:93-97`), default "Homologação segura" — **não confiável** (indefinido no repo).
- **Sinal confiável já existe (backend):** `GET /api/platform/session/me` → `session.environment` (`production|homologation`, de `NODE_ENV`, `server.ts:9142,9161`) + `channelManagerMode`; e `GET /api/health` (`mode`/`channelMode`/`databaseProvider`, `server.ts:2781-2791`). Usado em `SessionInfoModal`/`SecurityInfoModal`, mas **não** no badge persistente do sidebar.

## Variáveis (apenas nomes)

`NODE_ENV`, `PORT`/`API_PORT`, `ROOMIX_DATABASE_PROVIDER`, `DATABASE_URL`, `CHANNEL_MANAGER_MODE`, `CHANNEL_MANAGER_OUTBOX_WORKER_ENABLED`, `COMMUNICATION_AUTOMATION_WORKER_ENABLED`, `STAGING_HOST`/`STAGING_USER`/`STAGING_SSH_KEY`/`STAGING_PATH`/`STAGING_ENV_FILE` (secrets do Actions), `VITE_ROOMIX_API_BASE`, `VITE_PLATFORM_CONSOLE_ENV`, `VITE_PLATFORM_CONSOLE_URL`.

## Bloqueios objetivos (deploy)

1. **Não há workflow de produção no repo.** Só `staging-deploy.yml` (push→`staging`) e `vps-diagnostics.yml` (manual). O mecanismo de cutover de prod não está expresso em código → **não confirmado**.
2. **`STAGING_*` secrets ausentes** no ambiente "staging" do GitHub → o deploy VPS falha em `Error: missing server host` (pré-existente). **Nenhuma publicação real de backend é possível por aqui.**
3. **Branch de produção do Console** e **`VITE_PLATFORM_CONSOLE_ENV=production`** são settings do **dashboard Vercel**, não verificáveis em disco.
4. **Vercel+Supabase para o backend = não wired** (plano DRAFT). Validação "no ambiente publicado" e "loop sobrevive a restart em prod" só é possível **localmente** nesta entrega.
