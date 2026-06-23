# Inventário de dependências Railway

> FASE 0 — auditoria read-only de 2026-06-11. Classificações: `remover-agora` | `manter-legado-temporario` (até P7/decommission) | `migrar-supabase` | `migrar-vercel` (atualizar no cutover) | `decisao-humana` | `bloqueado-tecnicamente` | `informativo`.
> Nenhum valor de secret foi lido ou registrado — apenas nomes de variáveis e caminhos de arquivo.

## 1. Plano de controle Railway (inferido de docs/código — exige confirmação no painel)

| Item | Evidência | Status |
|---|---|---|
| Projeto `triumphant-quietude` | docs/RAILWAY_STAGING_DEPLOY.md, docs/BACKUP_AND_DRP.md:50 | serviços: `roomix-oficial` (SaaS), `roomix-channel-manager` (CM), `jarvis-runtime` (Agents), `Postgres`, `Postgres-JM-Z` |
| Projeto `sparkling-comfort` | docs/VERCEL_SUPABASE_MIGRATION_PLAN.md:34 (WIP) | homolog/agents — **conteúdo não auditado** (lacuna de painel) |
| Postgres autoritativo | docs/POSTGRES_RLS_PLAN.md:535-540 (hosts `postgres.railway.internal` e `postgres-jm-z.railway.internal`); three-platform runbook:234 indica que o CM usa `Postgres-JM-Z` | **decisao-humana** — pin obrigatório antes de qualquer dump |
| `DATABASE_URL` | template ref `${{Postgres.DATABASE_URL}}` vive SÓ no dashboard (citado em docs); não existe no repo | migrar-supabase (valor explícito fora do Git no novo host) |
| Gatilhos de deploy | SaaS: doc afirma auto-deploy da branch `staging` (RAILWAY_STAGING_DEPLOY.md:288); CM: doc afirma Railway DESCONECTADO do GitHub (deploy manual, commit congelado); Agents: auto-build Nixpacks no push | **decisao-humana** — confirmar no painel (risco de deploy duplo em `staging` do SaaS: GitHub Actions→VPS E Railway) |
| Rede privada | SaaS→Jarvis via `<service>.railway.internal` IPv6 (roomix-agents app.py:118-135); CM idem (não validado) | quebra quando qualquer lado sair do Railway |

## 2. Snapshot DNS (consulta pública read-only, 2026-06-11, desta máquina)

| Host | Resposta | Leitura |
|---|---|---|
| `roomix.com.br` | A 69.46.46.98 (TTL 300) | **não** é IP Vercel; provedor a confirmar no painel DNS |
| `www.roomix.com.br` | CNAME → roomix.com.br | — |
| `managerroomix.com.br` | A 69.46.46.29 (TTL 300) | mesma faixa /24 do apex do SaaS |
| `staging.roomix.com.br` | A 72.61.132.101 (TTL 600) | VPS de staging (Traefik/docker compose), consistente com docs |
| `plataformroomixconsole.com.br` | **NXDOMAIN** | host condicionado no vercel.json do Console **não existe** |
| `console.roomix.com.br` | **NXDOMAIN** | idem |
| `plataformroomixconsole.com` | A 76.76.21.21 (TTL 300) | **IP anycast Vercel** — este é o domínio vivo do Console |
| TXT/MX `roomix.com.br` | vazios na consulta | sem SPF/DKIM aparente — relevante se e-mail real for ligado com `EMAIL_FROM no-reply@roomix.com.br` |

> Implicação: a zona completa (registrar, subdomínios extras, TTLs, eventuais CNAMEs para `*.up.railway.app`) só é enumerável no painel DNS — lacuna registrada em RISKS-AND-BLOCKERS.

## 3. Roomix SaaS (`inflowcompany/roomix`)

~150 ocorrências de "railway" em 23 arquivos. Todos os refs em arquivos rastreados são idênticos em `inflow/main`; o único arquivo WIP com refs é `docs/VERCEL_SUPABASE_MIGRATION_PLAN.md` (o próprio plano de saída, untracked). **Não existem**: Procfile, nixpacks.toml, railway.toml, schema.railway.prisma, nem definição de variável `RAILWAY_*` (apenas leitura como guard).

### 3.1 Config de deploy

| Arquivo | O quê | Classificação |
|---|---|---|
| `railway.json` | NIXPACKS; build `npm ci && npm run build`; start `sh -c "npm run db:migrate && npm run start"`; healthcheck `/api/health` (120s); restart ON_FAILURE x5 | manter-legado-temporario — **remover quebra o deploy Railway vivo**; só na P7 |
| `Dockerfile` | node:22-alpine, CMD espelha o start acima, zero strings railway | informativo — é do **staging VPS** (docker compose), não do Railway; manter |
| `docker-compose.yml` / `docker-compose.postgres.yml` | stack staging VPS, Traefik Host `staging.roomix.com.br`, rede compartilhada `n8n_default` | manter-legado-temporario — destino do staging é decisão humana |
| `.gitignore:43` / `.dockerignore:22` | entradas `.railway/` | manter-legado-temporario — inócuas; limpar na P7 |
| `.github/workflows/staging-deploy.yml` | push em `staging` → valida (i18n/lint/build, SEM testes) → SSH/SCP → docker compose na VPS → healthcheck. **Zero refs Railway** | decisao-humana — conflito potencial de deploy duplo com auto-deploy Railway da mesma branch |
| `.github/workflows/vps-diagnostics.yml` | diagnóstico SSH read-only da VPS | informativo |

### 3.2 Código e scripts

| Arquivo:linha | O quê | Classificação |
|---|---|---|
| `server.ts:1283-1284` | comentário citando fallback `*.up.railway.app` em `EXTRA_ALLOWED_ORIGINS` | informativo — limpar texto no cutover; tirar a URL do valor real da env pós-cutover |
| `scripts/staging-intake-to-channel-manager-smoke.ts:6-7` | defaults hardcoded `https://roomix-oficial-production.up.railway.app` e `https://roomix-channel-manager-production.up.railway.app` (override por env) | migrar-vercel — trocar defaults no cutover (P5/P6); pós-decommission viram host morto silencioso |
| `scripts/fnrh-staging-qa-user.ts:11` | `DEFAULT_APP_URL` = URL Railway staging; l.39-47 aceita `DATABASE_PUBLIC_URL`/`POSTGRES_URL` (nomenclatura Railway) | migrar-vercel — l.50-54 é a referência do padrão SSL a replicar no pool |
| `scripts/rls-shadow-smoke.ts:70-71` | guard: recusa rodar contra host contendo "railway" | manter-legado-temporario — trava anti-acidente; substituir por guard anti-Supabase-prod pós-migração |
| `scripts/db-roles-smoke.ts:42-43,57-58` | guards: recusa se `RAILWAY_ENVIRONMENT`/`RAILWAY_SERVICE_ID` setadas ou host "railway" | manter-legado-temporario — idem |
| `scripts/platform-console-bootstrap.ts:4-5,27-28` | comentários: start Railway não roda seed; instrução `DATABASE_PUBLIC_URL` | migrar-supabase (instrução fica obsoleta) |
| `scripts/db-restore-drill.ts:41` | checklist impresso: "Restore Railway backup/PITR…" | migrar-supabase — reescrever passo p/ Supabase |
| `scripts/cm-inbound-e2e.ts:15` | comentário "NOT a Railway shell" | informativo |
| `package.json` | zero refs; acoplamento indireto (railway.json chama `db:migrate`/`start`) | informativo |
| `.env.example` | zero refs Railway; defaults apontam p/ staging VPS; sem template refs; sem secrets reais | informativo |

### 3.3 Documentação

| Doc | Refs | Papel | Classificação |
|---|---|---|---|
| `docs/RAILWAY_STAGING_DEPLOY.md` | 44 | runbook ATIVO do deploy Railway; l.288 = evidência do auto-deploy da branch `staging` | manter-legado-temporario; arquivar na P7 |
| `docs/BACKUP_AND_DRP.md` | 25 | DRP ancorado em Railway; l.56 lista os DOIS Postgres; **l.61 registra PITR/WAL NÃO confirmado** | migrar-supabase — reescrever ANTES do cutover (backup é pré-requisito) |
| `docs/POSTGRES_RLS_PLAN.md` | 24 | plano RLS com diagnóstico dos hosts `*.railway.internal` | migrar-supabase |
| `docs/three-platform-property-sync-runbook.md` | 13 | runbook ATIVO com comandos Railway CLI reais (`railway variable list…`, `railway connect…`); l.234 confirma CM→Postgres-JM-Z | manter-legado-temporario; reescrever no P5/P6 |
| `docs/VERCEL_SUPABASE_MIGRATION_PLAN.md` | 13 | **UNTRACKED (WIP)** — o próprio plano de saída | informativo — commitar em branch própria para não se perder |
| `docs/FNRH_DIGITAL.md` | 6 | comandos `railway run --service Postgres…` na seção de QA | manter-legado-temporario |
| `docs/channel-manager-inbound.md` | 2 | checklist cita "Railway logs" | manter-legado-temporario (P6) |
| `docs/STAGING_PILOT_CONNECTION_FLOW.md` | 1 | fallback de verificação via "logs/variáveis Railway" | manter-legado-temporario (P6) |
| `docs/ROOMIX_SYSTEM_STATE.md` | 1 | afirmação de estado citando release via Railway | informativo — atualizar no cutover |
| `docs/adr/*` (2 ADRs) | 1+1 | registros históricos | informativo — **não tocar** (ADRs são imutáveis) |
| `docs/deploy/platform-console-deploy.md` | 1 | "Railway static" como opção em lista | informativo |

### 3.4 Fatos de infraestrutura relevantes para a migração (sem ref Railway direta)

- Entrypoint: `tsx server.ts`, `app.listen` em `0.0.0.0:PORT||API_PORT||3000` (server.ts:10672) — sem export de handler serverless. `bloqueado-tecnicamente` p/ Vercel Functions as-is.
- **2 workers in-process** (setInterval no callback do listen): outbox do CM (`server/channelManagerOutboxWorker.ts:100`, gate `CHANNEL_MANAGER_OUTBOX_WORKER_ENABLED`) e automações de comunicação (`server/communicationAutomationWorker.ts:117`, gate `COMMUNICATION_AUTOMATION_WORKER_ENABLED`). Drains manuais já existem (`channel-manager:outbox:drain`, `communication:automations:drain`).
- Job manual sem scheduler: `scripts/expire-manual-payments.ts` — **mapear se há cron externo no painel** (lacuna).
- Banco dual-provider: sqlite local (`file:./data/roomix.sqlite`) | postgres via `pg.Pool` **sem SSL** (`server/db/database.ts:150`); padrão criar+fechar pool por operação em ~20 repositories (`dbContext.ts:159,185`) — pré-requisito de refactor para Supabase (já resolvido no branch `deploy/vercel-supabase-preview`).
- Migrations: runner ordena por filename e roda no startCommand (não no boot do app); `server/db/migrations/{postgres,sqlite}`; **2 .sql legados na raiz do dir migrations** (001/002 duplicados dos subdirs) = candidatos a remoção.
- **Conflito de numeração de migrations confirmado (WIP local vs main)**: `inflow/main` já tem `postgres/034_approval_requests.sql` + `sqlite/035_approval_requests.sql`; o WIP untracked insere `034_owner_access_and_notifications` (pg) / `035` (sqlite) e renumera approval_requests para `035` (pg) / `036` (sqlite) com conteúdo byte-idêntico ao do main. Merge ingênuo duplica a migration sob dois filenames e diverge `schema_migrations` entre ambientes. **Resolver antes de qualquer dump→restore.**
- Sem uploads em disco (estado no Postgres/JSONB); únicas escritas em disco: SQLite default e `tmp/agent-module-coverage-report.json`; leitura runtime dos templates do booking-engine em `dist/` (server.ts:504,519-531 — input de build com espaço no nome: `motor 1 classico`).
- Rate limiter em memória (`server/security.ts:682`) — por instância.
- Raw-body p/ HMAC de webhooks (server.ts:2117; CM inbound 2987; Mercado Pago) — quebra sob body pre-parsing serverless.
- Integrações: Mercado Pago (OAuth + webhook; `MERCADO_PAGO_REDIRECT_URI` registrado no painel MP), InfinitePay, e-mail (default `log`; SMTP exigiria nodemailer não-instalado), LLM (só OpenAI implementado), Channel Manager (`CHANNEL_MANAGER_BASE_URL`), Jarvis (`JARVIS_RUNTIME_BASE_URL` + `JARVIS_OPERATOR_TOKEN`), ViaCEP. FNRH é simulação interna (zero URL externa em `server/fnrh/`).
- Remote `origin` aponta para `roomixinflowork-art/roomix-oficial` (repo placeholder, ~84 commits atrás); canônico é `inflow` = `inflowcompany/roomix`.

## 4. Branch `deploy/vercel-supabase-preview` (checkout `roomix-vercel-deploy`)

3 commits sobre `inflow/main`: `0a1cf08` (pool Supabase-ready ≡ `chore/supabase-readiness`), `ee78bd9` (scaffold serverless ≡ `chore/vercel-poc`), `4c8b83b` (vercel.json + .vercelignore). Working tree limpo, pushed para `inflow`.

| Item | O quê | Classificação |
|---|---|---|
| `server/db/database.ts` (diff) | pool singleton por connection string, `resolvePostgresSsl` (auto/require/disable), `openOwnedPostgresPool` p/ scripts | migrar-supabase — pronto |
| `server/db/migrate.ts` (diff) | `pg_advisory_lock` (chave 462048190) + `DATABASE_URL_MIGRATION` (sessão :5432) | migrar-supabase — pronto |
| `api/index.ts` | entrypoint serverless; seta `ROOMIX_SERVERLESS=1`; memoiza o app | migrar-vercel — POC |
| `vercel.json` | mínimo: functions api/index.ts (60s/1024MB), rewrite `/api/(.*)` | **lacunas**: sem `crons` p/ workers, sem includeFiles/rota booking-engine, sem fallback SPA |
| TLS default | `rejectUnauthorized:false` p/ hosts remotos sem CA | decisao-humana p/ produção (CA estrita via `ROOMIX_DATABASE_SSL_CA` já suportada) |
| `railway.json`, docs, URLs Railway | **intocados** (zero diff) | conforme esperado — remoção é fase posterior |
| `node_modules` | SYMLINK para o checkout principal | informativo — risco de skew local |

## 5. Roomix Platform Console (`inflowcompany/roomixconsole_plataform`)

**Zero artefatos Railway funcionais** (sem railway.json/Dockerfile/Procfile/nixpacks/RAILWAY_*). Já na Vercel (projeto `roomix-platform-console`, linkado via `.vercel/project.json` local, gitignored). Resquícios são textuais:

| Arquivo:linha | O quê | Classificação |
|---|---|---|
| `src/platform-console/views/Properties.tsx:806` | string USER-FACING: "verifique BASE_URL/MODE/TOKEN **no Railway**" | migrar-vercel — única menção visível ao usuário; apontar para onde o backend viverá |
| `.env.example:8` | comentário "(Railway, etc.)" sobre `VITE_ROOMIX_API_BASE` | remover-agora (trocar por Vercel) |
| `src/App.tsx:61,90` | comentários "on Railway" | remover-agora |
| `vite.config.ts:62-76` | bloco preview com comentários Railway (`PORT` injection, allowedHosts:true) | manter-legado-temporario — só roda em `npm run preview` local/homolog |
| `package.json:16` | `start: vite preview --host 0.0.0.0 --port ${PORT:-5174}` — estilo Railway/Nixpacks; Vercel ignora | manter-legado-temporario |
| `teste` (arquivo raiz, 2 bytes, trackeado) | lixo commitado | remover-agora |

Estado crítico (não-Railway, atualizado 2026-06-11): `origin/main` (d2c12e7) roteia `/api` de TODOS os hosts (inclusive previews) para a API de **produção** — produção correta hoje, previews batendo em produção. Os commits `72dede7`/`364ef84` (só no branch local `fix/review-findings`, não-pushed) introduziam fallback→staging condicionando produção apenas aos hosts `.com.br`/`console.roomix.com.br`, que são **NXDOMAIN** (§2) — deployado como estava, o host vivo `plataformroomixconsole.com` cairia no fallback de staging. Corrigido pelo commit `18ff633` no mesmo branch (adiciona `plataformroomixconsole.com`+`www`); push/PR pendentes de autorização. Ver RISKS §Urgências. Sem CI no repo. `VITE_ROOMIX_API_BASE` é obrigatória no build de produção (vite.config.ts:20-25). Branch `origin/homolog` diverge com features + modelo de serving standalone.

## 6. Roomix Channel Manager (`inflowcompany/roomixchannelmanager`)

Monorepo Vite/React + Fastify + Prisma; SQLite em dev, Postgres no deploy (`Postgres-JM-Z`). Railway é o único alvo de deploy configurado, mas o próprio repo (Gate OTA-1B, `docs/ota/OTA_CONNECTION_CORE_SPEC.md:48`) já declara Railway como **legado** e fixa Supabase+Vercel como alvo. **Railway desconectado do GitHub** (deploy manual; serviço roda commit antigo congelado — `migration-readiness/RISKS-AND-BLOCKERS.md:10`).

| Item | O quê | Classificação |
|---|---|---|
| `railway.json` | NIXPACKS; build `railway:build`; start `railway:start`; healthcheck `/health` | manter-legado-temporario |
| `package.json` scripts `railway:*` + `db:generate:railway` + `db:deploy:railway` | únicos consumidores de `schema.railway.prisma`; deploy usa **`prisma db push`** | manter-legado-temporario — renomear para nomes neutros na migração |
| `prisma/schema.railway.prisma` | **EXISTE, versionado** (2245 linhas); idêntico a `schema.prisma` exceto l.6 (provider sqlite→postgresql); regenerado por `scripts/prepare-railway-prisma-schema.mjs` | migrar-supabase — apesar do nome, é o **schema Postgres canônico**; reutilizável apontando `DATABASE_URL` (renomear depois) |
| `prisma/migrations/` | **NÃO EXISTE** — sem histórico de migração (deploy = db push) | decisao-humana — criar baseline `prisma migrate` antes de dado real no Supabase |
| `.railwayignore`, `.gitignore:21` | hygiene | manter-legado-temporario |
| `.env.example:178-197` | bloco de referência staging Railway com URLs comentadas | manter-legado-temporario |
| `docs/RAILWAY_CHANNEL_MANAGER_STAGING.md` | runbook do staging Railway (sem secret real — verificado); l.212 alerta que Nixpacks expõe vars como ARG/ENV de build | manter-legado-temporario — serve de inventário de envs a recriar |
| `scripts/production-clean-demo-data.ts:6` | docstring usa `railway run` | manter-legado-temporario (existe alternativa via rota admin) |
| `src/views/AdminUsersView.jsx:147` | copy de UI "veja os logs do servidor / Railway" | migrar-vercel |
| `legacy/import React, { useState, useEffect.txt` | snippet legado VERSIONADO | remover-agora |
| `.env` local | contém valores preenchidos p/ `MERCADO_PAGO_CLIENT_SECRET`, `MERCADO_PAGO_WEBHOOK_SECRET`, `PAYMENT_TOKEN_ENCRYPTION_KEY` (gitignored, valores NÃO inspecionados) | decisao-humana — confirmar se reais; planejar rotação na migração |

Flags de segurança (confirmadas fail-closed): canais OTA default off; `CHANNEL_MANAGER_PROVIDER_MODE` default `simulator` (safe_execute é **derivado**, nunca lido de env; só `live` habilita execução real); REAL_PILOT exclusivo Booking e triplamente gated, global default false; outbox worker default off e **bloqueado em NODE_ENV=production**; WhatsApp dry-run default true; guard de boot recusa secrets default em ambiente real (`server/src/lib/env.ts:55`). **Exceção fail-open por design**: `CM_AUTH_HOOK_MODE` default `log-only` (`server/src/lib/auth-hook.ts:12`) — flipar para `enforce` deve ser item do checklist do ambiente novo. Servidor Fastify long-running (listen 0.0.0.0, PORT||API_PORT=3333) + worker in-process → não-serverless as-is. Zero CI (33 suítes de teste manuais).

## 7. Jarvis Runtime / Agents (`inflowcompany/roomix-agents`)

Python 3.11 **stdlib-only** (zero dependências). Processo long-running: ThreadingHTTPServer IPv6 dual-stack (`("::", $PORT)`, default 8081; bind IPv6 por causa da rede privada `railway.internal`) + thread daemon de autopilot (default OFF). Working tree limpo, branch main.

| Item | O quê | Classificação |
|---|---|---|
| `railway.json` (raiz) | NIXPACKS, start `python app.py`, healthcheck `/health`, restart x10 | manter-legado-temporario |
| `deploy/railway/railway.json` | **duplicata byte-a-byte** da raiz | remover-agora |
| `nixpacks.toml` | python311, start `python app.py` | manter-legado-temporario |
| `deploy/railway/README.md` | afirma "NOT APPLIED / nenhum serviço criado", mas commits `acf3567`/`b86b257`/`3227779` provam **deploy real no Railway com private networking IPv6** | decisao-humana — **doc drift confirmado**; corrigir para não basear decisões em doc errada |
| `app.py:118-135` | `_DualStackServer` com docstring citando rede privada IPv6 do Railway | informativo |
| `app.py:145-167` | `serve_forever()` + thread autopilot + estado in-memory | bloqueado-tecnicamente p/ Vercel serverless — exige host always-on OU re-arquitetura (cron externo + `run_once()` stateless + estado externo; dedup de publicação já é externo via fila do SaaS) |

Postura fail-closed confirmada: `JARVIS_AUTONOMOUS_LOOP_ENABLED` default false (raise se desligado), `JARVIS_LLM_ENABLED` default false, `POST /instruct` → 503 sem `JARVIS_OPERATOR_TOKEN` (≥16 chars) e 401 sem Bearer válido; conectores GET-only; única ação "executável" é **propor** `insight.publish` na fila de approvals do SaaS (nunca mutação direta). Acoplamento de rede: o SaaS alcança o Jarvis via `railway.internal` — quando o SaaS migrar, o proxy `/instruct` quebra a menos que o Jarvis ganhe URL pública (endpoint já é token-guarded; decisão humana). Sem CI (19 arquivos de teste manuais). Nenhum secret real commitado.

## 8. Resumo por classificação

- **remover-agora (seguro, sem efeito em runtime)**: duplicata `deploy/railway/railway.json` (Agents); comentários Railway no Console (.env.example:8, App.tsx:61,90); arquivo `teste` (Console); snippet `legacy/*.txt` (CM); SaaS: migrations 001/002 da raiz (validar `schema_migrations` antes), dep morta `@google/genai`, placeholders Stripe no .env.example. Detalhe em CLEANUP-CANDIDATES.md.
- **manter-legado-temporario (remoção só na P7)**: railway.json (SaaS/CM/Agents), nixpacks.toml, .railwayignore, scripts railway:*, guards anti-Railway, runbooks Railway ativos, entradas .railway/ em ignores.
- **migrar-supabase**: pool SSL/singleton (já no branch deploy), DRP, plano RLS, baseline de migrations do CM, schema.railway.prisma (renomear), docs de DB.
- **migrar-vercel (atualizar no cutover)**: defaults `*.up.railway.app` em smokes, copy de UI (Console Properties.tsx:806, CM AdminUsersView.jsx:147), comentários, EXTRA_ALLOWED_ORIGINS, vercel.json do SaaS (completar lacunas).
- **decisao-humana**: Postgres autoritativo; gatilhos de deploy reais; destino do staging VPS; URL pública do Jarvis; `CM_AUTH_HOOK_MODE=enforce`; baseline prisma migrate; TLS estrito em produção; domínio canônico do Console; secrets no .env local do CM; lacunas de painel (RISKS §Lacunas).
- **bloqueado-tecnicamente (p/ Vercel Functions as-is)**: SaaS Express (listen/tsx/workers/rawBody/disco), CM Fastify long-running, Jarvis daemon Python.
