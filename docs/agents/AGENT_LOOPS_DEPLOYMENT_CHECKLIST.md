# Roomix — Agent Loops Deployment Checklist

> Arquitetura canonica em 2026-06-23: SaaS, Console e Roomix Agents publicados
> na Vercel; estado duravel em Postgres/Supabase; jobs bounded via Vercel Cron.
> Este arquivo registra nomes e fluxos, nunca valores de segredo.

## Alvos reais

| Sistema | Projeto Vercel | Dominio prod | GitHub |
|---|---|---|---|
| Roomix SaaS | `roomix-saas` (`prj_KXWsiAs2b38Mu3jiDwoBTawoBLpk`) | `https://app.roomix.com.br` | projeto ainda sem `link` Git na Vercel |
| Platform Console | `roomix-platform-console` (`prj_sjOqI6PsU8qxbmdFBOju8n5o9azp`) | `https://plataformroomixconsole.com` | `inflowcompany/roomixconsole_plataform`, branch prod `main` |
| Roomix Agents | `roomix-agents` (`prj_jio3ORJ4mMHDEkdKqgzDHXVa6hTV`) | `https://roomix-agents.vercel.app` | `inflowcompany/roomix-agents`, branch prod `main` |

## Cron e runtime

- SaaS `vercel.json` publica `/api/internal/cron/agent-loops-run` a cada 15 minutos.
- O endpoint exige `Authorization: Bearer <secret>` e aceita `CRON_SECRET` ou `ROOMIX_INTERNAL_JOB_SECRET`.
- A execucao usa `runDueLoops()`:
  - claim atomico por `agent_loop_definitions.locked_at/locked_by`;
  - batch bounded por `ROOMIX_AGENT_LOOP_WORKER_BATCH_SIZE`;
  - lock timeout por `ROOMIX_AGENT_LOOP_LOCK_TIMEOUT_MS`;
  - persistencia em `agent_loop_runs`;
  - budget, max attempts, kill switch e escalonamento persistidos.
- Em host serverless, `ROOMIX_AGENT_LOOP_WORKER_ENABLED` deve ficar off; o cron e o endpoint substituem `setInterval`.

## Variaveis necessarias

SaaS Vercel, nomes apenas:

- Banco: `DATABASE_URL`, opcional `DATABASE_URL_MIGRATION`, `ROOMIX_DATABASE_PROVIDER`, `ROOMIX_DATABASE_SSL`, `ROOMIX_DATABASE_POOL_MAX`, `ROOMIX_DB_FORCE_POOLER`, `ROOMIX_SUPABASE_REGION`, `ROOMIX_SUPABASE_POOLER_SHARD`.
- Cron/jobs: `CRON_SECRET`, `ROOMIX_INTERNAL_JOB_SECRET`.
- Gateway Agents: `JARVIS_RUNTIME_BASE_URL`, `ROOMIX_AGENT_GATEWAY_SECRET` (`JARVIS_OPERATOR_TOKEN` aceito como legado).
- Loops: `ROOMIX_AGENT_LOOP_WORKER_BATCH_SIZE`, `ROOMIX_AGENT_LOOP_LOCK_TIMEOUT_MS`, `ROOMIX_AGENT_LOOP_TIMEOUT_MS`, `ROOMIX_AGENT_LOOPS_KILL_SWITCH`.

## Pre-merge gate

```
npm run lint
npm run test:agents
npm run agent:security:gate
npm run build
npm run build:server
```

## Publicacao

1. Aplicar migrations `server/db/migrations/postgres/035_agent_loop_foundation.sql` no Supabase correto.
2. Confirmar os secrets tecnicos acima no projeto Vercel `roomix-saas`.
3. Conectar `roomix-saas` ao GitHub antes de tratar merge como deploy automatico.
4. Publicar preview Vercel da branch validada.
5. Validar health, loops API, LLM status via Roomix Agents, e Console Autonomia/Loops.
6. Promover/mergear somente depois das validacoes de producao/preview.

## Bloqueio atual conhecido

`supabase projects list` falha localmente por falta de auth (`supabase login` ou
`SUPABASE_ACCESS_TOKEN`). Sem isso, nao aplicar migrations nem declarar loops
publicados em Supabase.
