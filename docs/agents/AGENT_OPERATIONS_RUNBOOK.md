# Roomix — Agent Operations Runbook

> Operação segura da fundação de agentes. Companheiros: `AGENT_FOUNDATION_HARDENING_PLAN.md`,
> `ACTION_AND_CAPABILITY_MATRIX.md`, `LLM_CONFIGURATION.md`, `AGENT_DATA_GOVERNANCE.md`,
> `SERVICE_PRINCIPAL_AND_EXTERNAL_RUNTIME.md`.

## Ativar / desativar o provider LLM

- **Ativar (apenas configuração):** `ROOMIX_AGENT_LLM_PROVIDER=openai` + `OPENAI_API_KEY` (ou `ROOMIX_OPENAI_API_KEY`); opcional `ROOMIX_AGENT_LLM_MODEL`, `ROOMIX_AGENT_LLM_TIMEOUT_MS`. Reiniciar/deployar. Sem mudança de código.
- **Desativar / modo seguro:** remover provider/key → `createLLMProvider()` retorna `DisabledLLMProvider` (sem chamada externa) e o orquestrador usa blocos determinísticos.
- Detalhes: `docs/agents/LLM_CONFIGURATION.md`.

## Rodar os testes / gate

```
npm run lint            # tsc --noEmit
npm run test:agents     # hardening + retention + chat + security + center + recommendations + approvals
npm run build:app       # vite build do app
npm run agent:security:gate   # PASS/FAIL gate estático (tmp/agent-security-gate-report.json)
```
Tudo roda **sem API key** e **sem chamada externa**. CI: `.github/workflows/agent-hardening-gate.yml`.

## Verificar o Tool Gateway

- Invariantes: `npm run agent:hardening:test` (external_write=0, tudo auditado, política de decisão).
- Como funciona: todo tool passa por `server/agents/toolGateway.ts` → resolve no registry (`capabilityMatrix.ts`), classifica, bloqueia unknown/disabled/external_write, exige superadmin/property e RBAC do contexto confiável.
- Denials hard-block aparecem na auditoria como tool calls `status=error`, `errorCode=AGENT_TOOL_BLOCKED_*`.

## Consultar auditoria

- `agent_runs` / `agent_tool_calls` / `agent_audit_logs` — execuções e chamadas de tool (scoped por tenant/org/property).
- `approval_requests` — propostas/decisões/execução (actor_role=AGENT em ações de agente).
- Agent Center (Console) expõe runs, audits e o `securityGate` em modo leitura.

## Retenção / LGPD / dry-run

- Preview seguro: `npm run agent:retention:preview` (dry-run; nunca apaga).
- Testes: `npm run agent:retention:test`.
- Política e classificação: `docs/agents/AGENT_DATA_GOVERNANCE.md`. Nada é apagado automaticamente; aprovações/audit são protegidos.

## Pausar uma capability (kill switch)

- **Uma ferramenta:** `enabled:false` em `server/agents/capabilityMatrix.ts` → o gateway bloqueia (`tool_disabled`).
- **Todo o brain LLM:** remover provider/key (fallback determinístico).
- **Agente (runtime Platform Console):** `PATCH /api/platform/agents/:id/status` (active|paused) — superadmin.
- **Service principal externo:** remover `ROOMIX_AGENT_SERVICE_TOKEN`.

## Rollback

- As mudanças do hardening são **aditivas e preservam comportamento** (gateway mantém o mesmo allow-set; facade LLM não troca provider; retenção é dry-run). 
- Reverter: `git revert` dos commits da branch `feature/agent-foundation-hardening`, ou desligar via env (provider/service-token) sem reverter código.
- Nenhuma migração de schema foi adicionada → rollback não exige down-migration.

## Investigar falha de agente

1. `npm run agent:chat:test` / `agent:security:test` reproduzem o fluxo localmente (SQLite temp, QA seed).
2. Conferir `provider`/`llmProvider` na resposta (mock = sem LLM); `getPublicLLMConfiguration()` para status.
3. Conferir `agent_tool_calls` por denials do gateway (`AGENT_TOOL_BLOCKED_*`) e erros de tool.
4. Conferir escopo: `AGENT_CONTEXT_SCOPE_MISMATCH` (account divergente) / `PROPERTY_FORBIDDEN` (cross-tenant).
5. Regex de intent (`validateSafeIntent`) é defesa adicional — não é a barreira principal; o gateway + RBAC são.

## Antes de ampliar para funcionários virtuais autônomos

Ver critérios Go/No-Go em `AGENT_FOUNDATION_HARDENING_PLAN.md §9` e os requisitos de auditoria das dependências externas em `SERVICE_PRINCIPAL_AND_EXTERNAL_RUNTIME.md`.
