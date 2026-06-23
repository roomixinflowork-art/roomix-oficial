# Candidatos a limpeza — saída do Railway

> FASE 0 — 2026-06-11. Nada foi removido neste gate. Cada item tem o gate em que a remoção/alteração é segura. Regra: **nada que sustente o deploy Railway vivo sai antes do Gate 6 (decommission)** — o Railway é o rollback até lá.

## A. Remoção segura AGORA (Gate 2) — zero efeito em runtime

| Repo | Item | Justificativa |
|---|---|---|
| roomix-agents | `deploy/railway/railway.json` | duplicata byte-a-byte do `railway.json` da raiz (Railway usa o da raiz); só gera confusão |
| roomix-platform-console | arquivo `teste` (raiz, 2 bytes, trackeado) | lixo commitado |
| roomix-platform-console | comentários Railway: `.env.example:8`, `src/App.tsx:61`, `src/App.tsx:90` | trocar "(Railway…)" por "(Vercel)"; sem efeito funcional |
| roomixchannelmanager | `legacy/import React, { useState, useEffect.txt` | snippet de prototipagem versionado, sem referência no build |
| roomix (SaaS) | `server/db/migrations/001_initial_saas_foundation.sql` e `002_foundation_scope_indexes.sql` (na RAIZ do dir migrations) | dead files duplicados dos subdirs; só executariam se o subdir do provider não existisse. **Pré-check**: confirmar que nenhum ambiente antigo registrou esses filenames em `schema_migrations` |
| roomix (SaaS) | dependência `@google/genai` no package.json | zero imports no código (resquício de template); reduz superfície/build |
| roomix (SaaS) | `.env.example:127-129` `STRIPE_SECRET_KEY`/`STRIPE_WEBHOOK_SECRET` | marcados "Legacy placeholders (unused)"; evita migrar lixo para o painel de envs novo |

## B. Atualização no cutover (Gates 4–5; conteúdo muda, arquivo fica)

| Repo | Item | Ação |
|---|---|---|
| roomix-platform-console | `src/platform-console/views/Properties.tsx:806` — string user-facing "…no Railway." | apontar para onde o backend passará a viver (única menção Railway visível a usuário) |
| roomixchannelmanager | `src/views/AdminUsersView.jsx:147` — copy "logs do servidor / Railway" | neutralizar ("logs do servidor") |
| roomix (SaaS) | `scripts/staging-intake-to-channel-manager-smoke.ts:6-7`, `scripts/fnrh-staging-qa-user.ts:11` — defaults `*.up.railway.app` | trocar default pelo novo host OU falhar se env ausente (mais seguro) |
| roomix (SaaS) | `server.ts:1283-1284` comentário `*.up.railway.app`; `scripts/platform-console-bootstrap.ts:4-5,27-28`; `scripts/cm-inbound-e2e.ts:15`; `scripts/db-restore-drill.ts:41` (checklist Railway→Supabase) | atualizar textos |
| roomix (SaaS) | valor real de `EXTRA_ALLOWED_ORIGINS` no ambiente (contém fallback `*.up.railway.app`, per doc) | remover origem Railway pós-cutover (ação de painel, não de repo) |
| roomix (SaaS) | `docs/BACKUP_AND_DRP.md`, `docs/POSTGRES_RLS_PLAN.md` | reescrever para Supabase (DRP ANTES do cutover) |
| roomixchannelmanager | `.env.example:178-197` bloco de referência staging Railway | trocar exemplos por domínios novos |
| roomixchannelmanager | scripts `railway:*` + `schema.railway.prisma` + `prepare-railway-prisma-schema.mjs` | renomear p/ nomes neutros (`db:deploy:postgres`, `schema.postgres.prisma`) **somente** após validar todos os consumidores e quando o deploy Railway manual do CM não for mais necessário |
| roomix-platform-console | `package.json:16` script `start` estilo PORT-injection; `vite.config.ts:62-76` bloco preview | revisar quando o modelo homolog/standalone for consolidado |

## C. Remoção SOMENTE no decommission (Gate 6) — sustentam o Railway vivo/rollback

| Repo | Item |
|---|---|
| roomix (SaaS) | `railway.json` (remover = quebra build/start/healthcheck do serviço Railway) |
| roomixchannelmanager | `railway.json`, `.railwayignore` |
| roomix-agents | `railway.json` (raiz), `nixpacks.toml`, `deploy/railway/README.md` (corrigir o drift antes; arquivar depois) |
| roomix (SaaS) | guards anti-Railway (`scripts/db-roles-smoke.ts:42-43,57-58`, `scripts/rls-shadow-smoke.ts:70-71`) — **substituir** por guard equivalente anti-Supabase-prod, não apenas deletar |
| roomix (SaaS) | `docs/RAILWAY_STAGING_DEPLOY.md`, `docs/three-platform-property-sync-runbook.md` (comandos Railway CLI), `docs/FNRH_DIGITAL.md` (seção `railway run`), `docs/channel-manager-inbound.md:203,228`, `docs/STAGING_PILOT_CONNECTION_FLOW.md:152`, `docs/ROOMIX_SYSTEM_STATE.md:28` — arquivar/reescrever |
| roomixchannelmanager | `docs/RAILWAY_CHANNEL_MANAGER_STAGING.md` (antes disso, serve de inventário de envs a recriar) |
| todos | entradas `.railway/` em `.gitignore`/`.dockerignore` (inócuas; limpeza cosmética final) |
| roomix (SaaS) | envs legadas `DATABASE_PUBLIC_URL`/`POSTGRES_URL`/`RAILWAY_*` nos scripts de QA |

## D. NÃO tocar

| Item | Motivo |
|---|---|
| `docs/adr/platform-console-independent-app.md`, `docs/adr/platform-console-and-superadmin-separation.md` | ADRs são registro histórico imutável |
| `Dockerfile`, `docker-compose*.yml` (SaaS) | **não são artefatos Railway** — sustentam o staging VPS; destino é decisão própria |
| `.github/workflows/*` (SaaS) | deploy VPS, zero Railway; destino do staging é decisão humana |
| Guards fail-closed do CM (boot guard de secrets, provider mode, kill-switches) | preservar na migração |

## E. Higiene de repositório descoberta de passagem (fora do escopo Railway; tratar em tickets próprios)

- Remote `origin` dos checkouts do SaaS aponta para repo placeholder (`roomixinflowork-art/roomix-oficial`) — remover/renomear remotes (canônico: `inflowcompany/roomix`).
- `docs/VERCEL_SUPABASE_MIGRATION_PLAN.md` untracked — commitar em branch própria.
- Conflito de numeração das migrations WIP 034/035/036 (ver RISKS §Urgências) — renumerar antes do merge.
- Console: pushar `fix/review-findings` (rewrites) com hosts corrigidos para o domínio vivo.
- Logs locais na raiz do CM (`*.log`, gitignored) — limpeza local opcional.
- `node_modules` symlink no checkout `roomix-vercel-deploy` — ciente do risco de skew.
