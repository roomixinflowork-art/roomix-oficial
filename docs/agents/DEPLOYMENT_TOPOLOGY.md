# Roomix — Deployment Topology

> Estado verificado via Vercel CLI/API e health checks publicos em 2026-06-23.
> Sem segredos, sem valores de env sensiveis.

## Topologia oficial

| Area | Plataforma | Evidencia verificada |
|---|---|---|
| Roomix SaaS | Vercel Node Function + Vite static output | projeto `roomix-saas`; `app.roomix.com.br`; build `npm run build && npm run build:server`; function `api/index.js` |
| Banco/runtime state | Postgres/Supabase target | prod health retorna `databaseProvider:"postgres"`; env names incluem `DATABASE_URL`, `ROOMIX_SUPABASE_REGION`, `ROOMIX_SUPABASE_POOLER_SHARD` |
| Platform Console | Vercel static/Vite | projeto `roomix-platform-console`; dominio `plataformroomixconsole.com`; GitHub link `inflowcompany/roomixconsole_plataform`, branch `main` |
| Roomix Agents | Vercel Python functions | projeto `roomix-agents`; dominio `roomix-agents.vercel.app`; GitHub link `inflowcompany/roomix-agents`, branch `main` |
| LLM NVIDIA | Somente Roomix Agents | `/health` expõe `llmProvider:"openai"`, `llmBaseUrl:"https://integrate.api.nvidia.com/v1"`, `llmActive:true`, sem segredo |

## Projetos Vercel

### `roomix-saas`

- Project id: `prj_KXWsiAs2b38Mu3jiDwoBTawoBLpk`.
- Aliases prod: `app.roomix.com.br`, `roomix-saas.vercel.app`.
- Crons: `channel-manager-outbox-drain` (`*/2`), `communication-automations-drain` (`*/5`), `expire-manual-payments` (`*/15`), `agent-loops-run` (`*/15`, neste branch).
- GitHub link: nao configurado no projeto Vercel no momento da verificacao. Deploy atual foi publicado sem metadata Git.
- Link local: `.vercel/project.json` aponta para o projeto correto e esta ignorado pelo Git.

### `roomix-platform-console`

- Project id: `prj_sjOqI6PsU8qxbmdFBOju8n5o9azp`.
- Dominio prod: `plataformroomixconsole.com`.
- GitHub: `inflowcompany/roomixconsole_plataform`, branch prod `main`.
- Env names verificados: `VITE_ROOMIX_API_BASE`, `VITE_PLATFORM_CONSOLE_DEMO_DATA`.
- Sem crons.

### `roomix-agents`

- Project id: `prj_jio3ORJ4mMHDEkdKqgzDHXVa6hTV`.
- Dominio prod: `roomix-agents.vercel.app`.
- GitHub: `inflowcompany/roomix-agents`, branch prod `main`.
- Cron: `/api/tick` (`*/15`).
- Env names verificados: `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `JARVIS_LLM_ENABLED`, `JARVIS_LLM_PROVIDER`, `JARVIS_LLM_MODEL`, `CRON_SECRET`, `JARVIS_OPERATOR_TOKEN`, `ROOMIX_API_BASE`, `ROOMIX_ENV`.

## Contrato de publicacao

- SaaS nao deve depender de VPS, Traefik, Docker ou processo always-on para loops.
- Workers `setInterval` permanecem apenas para long-lived/local; em Vercel, jobs usam endpoints internos protegidos.
- Migrations de Supabase devem rodar fora de request handler, de forma serializada.
- Secrets nunca usam prefixo `VITE_`.
- `ENGINEERING_DRAFT_PR` permanece bloqueado; `ENGINEERING_REPORT` e loops operacionais sao read-only/recomendacao interna.
