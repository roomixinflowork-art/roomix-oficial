# Roomix — Agent Foundation Hardening (plano oficial)

> Branch: `feature/agent-foundation-hardening` (worktree limpo a partir de `main`).
> Objetivo: transformar a base atual de agentes em uma fundação **segura, testável, auditável e pronta para operação futura**, funcionando em **modo seguro sem API key** e ativável por LLM apenas via variáveis de ambiente. Sem criar agentes novos, sem ampliar autonomia, sem ativar escrita externa, sem exigir provider real para build/teste.
> Toda afirmação é ancorada em `arquivo:linha` reais. Onde o código não confirma, marca-se `não confirmado`.

## 0. Baseline registrado (antes de qualquer mudança)

- Working tree do branch de feature (`feature/roomix-direct-trust-metadata`) tem **WIP extenso** (161 paths; `server.ts` em estado `MM`; subsistema de approval/stripe staged; `server/agents/llmConfigRepository.ts` e `server/agentServicePrincipal.ts` entre os untracked/WIP). **Esse WIP foi preservado intacto** — esta entrega roda num **worktree isolado a partir de `main`** para garantir commits limpos e revisáveis e não misturar billing/CM/comercial.
- `main` já contém o sistema de agentes (orchestrator, tools, agentRegistry, providers, llmProvider, agentServicePrincipal, approvalDispatcher, approvalRequestsRepository, security, server.ts com `/api/agent/chat`). **Ausente em `main`:** `server/agents/llmConfigRepository.ts` (camada de config WIP, não consumida pelo chat).
- **`npm run lint` (`tsc --noEmit`) em `main` = PASS (exit 0)**. Logo, qualquer erro de typecheck introduzido é desta entrega.
- Testes (smokes `tsx`) podem falhar por motivos **pré-existentes** (date-bomb desde 2026-06-10; asserts sensíveis a CRLF; CI não roda testes). Falhas pré-existentes serão separadas das introduzidas.
- **Ruflo disponível** (v3.12.4, swarm running). Paralelismo com ownership por domínio será usado via orquestrador determinístico (agentes Claude com acesso real ao repo) para domínios independentes (docs, testes); edições de segurança interdependentes (gateway/contexto/LLM) são sequenciais para coerência.

## 1. Orquestrador oficial atual (confirmado em código)

**`runRoomixAgentChat`** (`server/agents/orchestrator.ts:922`) é o **único** orquestrador in-app. Pipeline determinístico, read-only:
`POST /api/agent/chat` (`server.ts:4108`) → `validateMessage` + `validateSafeIntent` (`orchestrator.ts:108-135`, regex defense-in-depth) → `normalizeClientContext` (`orchestrator.ts:50-106`) → `selectRoomixAgent` (`agentRegistry.ts:205`) → `runAllowedTools` (`orchestrator.ts:156`, gate `canUseAgentTool`) → blocos determinísticos → LLM opcional (`createAgentLlmProvider`, OpenAI ou mock) → persistência (`agent_runs`/`agent_tool_calls`/`agent_audit_logs`).

**Importante (corrige uma suposição comum):** o contexto de tenant **já é derivado no servidor** — `normalizeClientContext` chama `stores.authStore.assertUserPropertyAccess(authContext, requestedPropertyId)` e deriva `organizationId`/`workspaceId`/`resolvedPropertyId` do **registro de propriedade no banco**, não do body; `userRole` vem de `scopedAuthContext.securityRole`; `accountId` divergente do body é rejeitado com `AGENT_CONTEXT_SCOPE_MISMATCH` (`orchestrator.ts:79-80`); `readOnly` é forçado `true`. Portanto o hardening é **formalizar, centralizar (tool gateway), auditar a decisão de política e cobrir com testes** — não tapar um buraco aberto de tenant.

## 2. Status real de `jarvis`

`jarvis` **não é orquestrador interno**. É (a) o id default do **service principal** (`server/agentServicePrincipal.ts:38`) — `VIEWER`, `permissions:[]`, autentica via `x-roomix-service-token`, só cria `approval_request` pendente; e (b) o nome de um **runtime externo** atrás de `POST /api/platform/agents/jarvis/instruct` (`server.ts:9955`), advisory/read-only, **503** quando `JARVIS_RUNTIME_BASE_URL`/`JARVIS_OPERATOR_TOKEN` não configurados. **Não há runtime Jarvis neste repositório.** → `não confirmado` como orquestrador.

## 3. Fluxos: suportados / advisory / desconectados

- **Suportado (oficial):** `/api/agent/chat` → `runRoomixAgentChat` (read-only).
- **Advisory:** `/api/platform/agents/jarvis/instruct` (relay externo, 503 default); `/api/platform/agents/:id/run-check` (`runAgentReasoning`, stub que **nunca** chama upstream — `llmProvider.ts:128-180`).
- **Governança (única execução):** fila `approval_request` → aprovação humana superadmin → `dispatchApprovedAction` (`server/approvalDispatcher.ts:139`); **única ação wired = `insight.publish` (inerte)**; overbooking/billing `wired:false`.
- **Desconectado/externo:** catálogo Channel Manager (mock por padrão) e runtime Jarvis externo — **fora deste repo, não auditáveis aqui**.

## 4. Taxonomia de ações (a formalizar — Workstream A)

`read` · `recommendation` · `internal_write` · `external_write`. Classificação confirmada das 13 ferramentas (`server/agents/tools.ts`):

| Classe | Ferramentas |
|---|---|
| `read` | getPropertyOverview, getPropertyUsageScore, getRateCoverageHealth, getRoomInventoryHealth*, getAvailabilityCoverageHealth*, getBookingEngineReadinessHealth*, getPaymentsFinancialHealth*, getPropertyConfigurationHealth, getReservationsHealth, getPropertyUsersPermissionsHealth*, getFNRHComplianceStatus |
| `recommendation` / `internal_write` | createFollowUpRecommendation (`tools.ts:1905`, superadmin), getTenantIsolationReport (`tools.ts:2011`, superadmin+audit:read); (*) os 6 health tools fazem **upsert interno** de recomendação como efeito colateral quando superadmin & priority≠low |
| `external_write` | **NENHUMA wired** — permanece bloqueada por padrão nesta entrega |

## 5. Limites de autonomia (mantidos nesta entrega)

- `external_write` bloqueado por padrão; nenhuma ação externa/financeira/tarifária/reserva/comunicação externa/Channel Manager é ativada.
- `internal_write` limitado a `agent_recommendations`, superadmin-gated, auditado.
- Execução de domínio só via fila de aprovação humana; única ação wired é inerte.

## 6. Riscos confirmados (alvos do hardening)

1. `/api/agent/chat` sem guard inline próprio (depende do gate global `app.use("/api", authenticatePersistentRequired)` em `server.ts:3960`).
2. Sem **gateway central de ferramentas**: política/escopo/auditoria de tool são aplicados de forma dispersa (`canUseAgentTool` + checagens por tool), sem chokepoint único nem classificação `action_type`.
3. Três camadas LLM divergentes (`providers.ts` / `llmProvider.ts` / `llmConfigRepository.ts`-WIP) — risco de operador achar que o "cérebro" está ligado quando não está.
4. Filtro regex (`validateSafeIntent`) deve permanecer **defesa adicional**, nunca controle principal.
5. Sem retenção/expurgo/LGPD para tabelas `agent_*`.
6. Service principal e env do runtime externo não documentados.

## 7. Dependências externas não auditáveis (bloqueio para autonomia futura)

Catálogo Channel Manager e runtime Jarvis externo vivem **fora deste repo**; sua autonomia/provider real é `não confirmada` — **não conectar a qualquer autonomia sem auditá-los na origem.**

## 8. Plano de execução (commits pequenos e revisáveis)

| Commit | Workstream | Entrega |
|---|---|---|
| `docs(agents): formalize agent foundation hardening plan` | 0 | este doc |
| `docs(agents): action and capability matrix` + código | A | `ACTION_AND_CAPABILITY_MATRIX.md` + módulo `capabilityMatrix.ts` |
| `test(agents): add safety and regression baseline` | B | suíte determinística (authz, cross-tenant, prompt-injection, tool-gate, approval, replay/idempotência, LLM-sem-key) + `test:agents` + gate CI |
| `fix(agents): enforce server-side execution context and tool gateway` | C | `AgentExecutionContext` + `Tool Gateway` + wiring em `/api/agent/chat` + orchestrator |
| `refactor(agents): unify llm provider configuration` | D | interface LLM única + factory/config + DisabledProvider + DeterministicTestProvider + `.env.example` + `LLM_CONFIGURATION.md` |
| `feat(agents): add agent data retention and privacy controls` | E | `AGENT_DATA_GOVERNANCE.md` + job de retenção (dry-run default) + minimização PII + migração + testes |
| `docs(agents): add service principal and operations runbooks` | F | `SERVICE_PRINCIPAL_AND_EXTERNAL_RUNTIME.md` + `AGENT_OPERATIONS_RUNBOOK.md` |

## 9. Critérios Go/No-Go para autonomia futura (funcionários virtuais)

**GO somente quando:** backend é a autoridade (modelo nunca decide tenant/hotel/role/tool/approval); toda tool passa pelo gateway; `external_write` bloqueado por padrão; approvals auditáveis ponta-a-ponta; LLM substituível e seguro sem key; testes de autorização/cross-tenant/replay/idempotência/prompt-injection verdes; retenção/LGPD implementada; service principal documentado; **e** Channel Manager + runtime Jarvis externos auditados na origem.
**NO-GO enquanto:** qualquer bypass de tenant, tool sem gateway, `external_write` acessível, dependência de key real para build/teste, ou dependência externa não auditada.
