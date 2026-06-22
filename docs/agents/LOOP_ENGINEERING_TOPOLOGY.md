# Roomix — Loop Engineering & Operational Loops Topology

> Fase 0. Onde os loops podem realmente rodar, qual executor existe, e o que é bloqueio objetivo.
> Sem segredos/URLs privadas/PII. Referência arquitetural: `cobusgreyling/loop-engineering` (princípios: objetivo, estado persistente, scheduler durável, maker/checker, execução isolada, orçamento, limite de tentativas, run log, kill switch, relatório antes de automação, escalonamento humano) — **sem fork, sem dependência de produção**.

## A. Operational Loops — runtime disponível (REAL)

O backend SaaS é um **processo Express always-on** com **dois workers `setInterval`** já provando o padrão durável (env-gated, single-flight, DB-locked, parados no SIGINT/SIGTERM):
- `channelManagerOutboxWorker` / `communicationAutomationWorker` (`server.ts:10383-10404`).
- Durabilidade = **no banco**, não em memória: claim otimista por `next_retry_at`/`locked_at`/`locked_by` (`channelManagerOutboxRepository.ts:489-511,731-751`). Restart re-seleciona linhas due/stale.

→ **Operational Loops são viáveis**: novas tabelas `agent_loop_*` (próximas migrations `postgres/035` + `sqlite/036`, modeladas em `approval_requests`), um **scheduler worker** clonando o padrão acima (env `ROOMIX_AGENT_LOOP_WORKER_ENABLED` default **false**), `next_run_at` persistido (sobrevive a restart), e execução registrada via `createConfiguredAgentAuditStore` (agent_runs/tool_calls/audit_logs). "Executar agora" = enfileirar/rodar uma tick on-demand.

> **Importante:** o worker é **env-gated e off por padrão**, e o host always-on real é o VPS — cuja publicação está bloqueada (secrets `STAGING_*` ausentes). Logo, a **execução automática contínua em ambiente publicado** depende de (a) destravar o deploy e (b) ligar a flag. Localmente é totalmente testável.

## B. Loop Engineering — executor (BLOQUEIO)

**Não existe executor durável de engenharia na infra implantada.**
- SaaS = 1 processo web; workers existentes só drenam outbox/comunicação (não rodam git/GitHub/tarefas arbitrárias).
- Console = SPA estático na Vercel, **sem funções serverless**.
- **Sem** fila (BullMQ/pg-boss/agenda), **sem** cron, **sem** Supabase edge function, **sem** Octokit/cliente GitHub, **sem** runner Claude Code/Ruflo em lugar nenhum do código implantado.
- GitHub Actions só fazem CI (lint/test/build) + diagnóstico VPS read-only — **não** criam worktree/PR nem rodam engenharia.

**Consequências (honestas, sem simulação):**
1. **`ENGINEERING_DRAFT_PR` (worktree + PR) NÃO é viável** como loop autônomo durável na infra atual — não há host always-on com checkout git + credencial GitHub + Claude Code que o runtime possa invocar. **Fica DESATIVADO por padrão** e o Console mostra **"Executor de engenharia não configurado"**.
2. **`ENGINEERING_REPORT`** é viável apenas em modo **read-only on-demand**, e **sem acesso à API do GitHub** (não há token/octokit) → ele correlaciona **somente** artefatos locais re-deriváveis no servidor: o **security gate report** (`tmp/agent-security-gate-report.json`, `securityAudit.ts`) e o **module coverage report** (`moduleCoverage.ts`). CI runs/PRs/issues/logs do GitHub = **bloqueio** (exigem PAT não configurado).

## Modos de loop (e o que cada um pode fazer aqui)

| Modo | Viável agora? | Observação |
|---|---|---|
| `DISABLED` | sim | padrão para Jarvis |
| `MANUAL` | sim | "Executar agora" |
| `SCHEDULED_REPORT` | sim (worker off por padrão) | System Mapper / Security |
| `SCHEDULED_INTERNAL_RECOMMENDATIONS` | sim | Property Ops (recomendação interna) |
| `ENGINEERING_REPORT` | parcial | só security-gate + module-coverage; sem GitHub |
| `ENGINEERING_DRAFT_PR` | **não (bloqueio)** | sem executor durável; off por padrão |

**Nenhum modo de alteração externa/deploy autônomo.** `external_write` permanece bloqueado pelo Tool Gateway. Toda mudança fora da allowlist do engineering → **escalonamento humano**.

## Bloqueios objetivos (registrados, não simulados)

1. **Executor de engenharia durável: não configurado.** Não há runner Claude Code/Ruflo/job-queue na infra implantada.
2. **Acesso à API do GitHub: não configurado** (sem token/octokit) → ENGINEERING_REPORT limitado a security-gate + module-coverage.
3. **Publicação do backend bloqueada** (secrets `STAGING_*` ausentes; Vercel+Supabase não wired) → validação de "loop sobrevive a restart / executar agora em ambiente publicado" só local.
4. **Provedor LLM real: não confirmado** neste repo (default `mock`/determinístico). A verificação real só ocorre se `ROOMIX_AGENT_LLM_PROVIDER=openai` + chave estiverem setados no ambiente.
