# Roomix — Service Principal & External Runtime (`jarvis`)

> Documentação operacional **sem segredos** (apenas nomes de variáveis).

## Papel de `jarvis`

`jarvis` **não é o orquestrador interno**. São dois conceitos distintos com esse nome:

1. **Service principal** (`server/agentServicePrincipal.ts`): identidade de serviço autenticada por header `x-roomix-service-token` (comparação constant-time). Recebe um contexto **deliberadamente sem poderes**: `securityRole VIEWER`, `permissions: []`, `allowedPropertyIds: []`, `canAccessAllProperties: false`, `isServicePrincipal: true`. Tenant/org vêm do ambiente. `agentId` default `"jarvis"`.
2. **Relay externo advisory** (`POST /api/platform/agents/jarvis/instruct`, `server.ts`): encaminha uma instrução de operador superadmin a um runtime Jarvis **externo** (fora deste repo). Read-only/advisory ("never mutates").

## Diferença `jarvis` vs `runRoomixAgentChat`

| | `runRoomixAgentChat` | `jarvis` (service principal / relay) |
|---|---|---|
| O que é | Orquestrador de chat in-app (oficial) | Identidade de serviço + relay externo |
| Autoridade | `AuthContext` do humano logado | Token de serviço (VIEWER, sem permissões) |
| Pode ler domínio | Sim (read-only, via tools/gateway) | **Não** (permissions:[] rejeita todo guard) |
| Pode mutar | Não (só recomendação interna superadmin) | **Não diretamente** — só cria `approval_request` pendente |
| Execução | Síncrona, determinística | Execução só após aprovação humana (`dispatchApprovedAction`) |

## Comportamento quando o relay externo NÃO está configurado

`POST /api/platform/agents/jarvis/instruct` retorna **`503 JARVIS_INSTRUCT_NOT_CONFIGURED`** quando `JARVIS_RUNTIME_BASE_URL` ou `ROOMIX_AGENT_GATEWAY_SECRET` (`JARVIS_OPERATOR_TOKEN` legado) não estão definidos. O runtime externo vive no projeto `roomix-agents`.

## Variáveis (apenas nomes — nunca valores)

- Service principal: `ROOMIX_AGENT_SERVICE_TOKEN`, `ROOMIX_AGENT_TENANT_ID`, `ROOMIX_AGENT_ORGANIZATION_ID`, `ROOMIX_AGENT_WORKSPACE_ID`, `ROOMIX_AGENT_ID` (default `jarvis`).
- Relay externo: `JARVIS_RUNTIME_BASE_URL`, `ROOMIX_AGENT_GATEWAY_SECRET` (`JARVIS_OPERATOR_TOKEN` legado; token é **backend-only**, nunca enviado ao browser).

> Estas variáveis **não estavam** documentadas no `.env.example` antes desta entrega. Mantê-las fora do frontend e fora de logs.

## Permissões mínimas

O service principal só consegue:
- autenticar via `x-roomix-service-token`;
- criar `approval_request` (pending) — `POST /api/platform/approvals`;
- ler as **próprias** propostas (`GET /api/platform/approvals[/:id]`, filtrado por `proposed_by_actor`).

Não consegue: ler dados de domínio, aprovar/executar (approve/reject são superadmin-only + `assertNotSelfApproval`), comunicação interna/externa, billing, PII, export.

## Validar a configuração

- Token de serviço configurado? `isAgentServiceTokenConfigured()` (false ⇒ auth por token desativada).
- Relay configurado? Chamar o endpoint retorna 503 quando faltam as envs.
- Execução de ação aprovada: só `insight.publish` (inerte) está wired; demais ações `wired:false` (`server/approvalDispatcher.ts`).

## Desligamento rápido (kill)

- **Service principal:** remover `ROOMIX_AGENT_SERVICE_TOKEN` → autenticação por token desativada (nenhum agente externo entra).
- **Relay externo:** remover `JARVIS_RUNTIME_BASE_URL`/`ROOMIX_AGENT_GATEWAY_SECRET` (`JARVIS_OPERATOR_TOKEN` legado) → 503.
- **Ferramenta específica:** `enabled:false` em `server/agents/capabilityMatrix.ts` → o Tool Gateway bloqueia (kill switch por capability).
- **LLM:** remover provider/key → fallback determinístico, sem chamada externa.

## Auditoria

Execução de ação por agente é atribuída a `actor_role='AGENT'`, `actor_user_id=NULL`, com `proposed_by_actor` na linha de `approval_requests`. Decisões de política do Tool Gateway (hard-block) são auditadas como tool calls de denial (`AGENT_TOOL_BLOCKED_*`) sem segredos/PII.

## Limitações e dependências externas não auditadas

- O **runtime Jarvis externo** (atrás de `JARVIS_RUNTIME_BASE_URL`) vive no projeto `roomix-agents`; seu status publico confirma provider/modelo sem expor segredo. O **catálogo de agentes do Channel Manager** vive fora deste repositório.

## Requisitos para auditar antes de QUALQUER autonomia futura

1. Channel Manager: revisar, na origem, autonomia/escrita real de cada agente do catálogo (channel-intake … security-isolation) e o que `requiresHumanApproval` realmente garante.
2. Runtime Jarvis externo: revisar o provider LLM, prompts, ferramentas, e se/como ele cria `approval_request` (fechando o loop runtime→fila).
3. Confirmar que toda ação de domínio passa pela fila de aprovação + `dispatchApprovedAction` (nenhum caminho lateral).
4. Trilha de auditoria ponta-a-ponta (proposta → decisão → execução) verificável.
