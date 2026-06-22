# Roomix — LLM Configuration

> Como o cérebro LLM dos agentes é configurado. **Funciona com segurança SEM chave**;
> ativar uma LLM real depois exige **apenas variáveis de ambiente** + restart/deploy — sem mudança de código.

## Arquitetura unificada

A interface oficial é o facade `server/agents/llm/index.ts`. Ele expõe:

| Símbolo | Papel |
|---|---|
| `LLMProvider` | interface oficial de provider (`generate(input) → result \| null`) |
| `createLLMProvider()` / `LLMProviderFactory.create` | fábrica oficial: provider real quando configurado, senão `DisabledLLMProvider` |
| `resolveLLMConfiguration()` | **fonte única** de configuração (sem segredos) |
| `getPublicLLMConfiguration()` | view pública segura (frontend/Console) |
| `DisabledLLMProvider` | no-op seguro: nunca chama upstream → fallback determinístico |
| `createDeterministicTestLLMProvider({mode})` | provider sem rede para testes (`ok`/`error`/`invalid`) |
| `LLMExecutionResult` | tipo do retorno de `generate()` |

Implementações por trás do facade (mantidas, com consumidores existentes):
- `server/agents/providers.ts` — **adapter real OpenAI** (`/v1/responses`) + status/factory. Único lugar que lê a API key.
- `server/agents/llmProvider.ts` — config pública + `runAgentReasoning` (run-check do Platform Console; stub determinístico que não chama upstream nesta revisão).

O orquestrador (`runRoomixAgentChat`) consome **`createLLMProvider()`** do facade.

> Migração segura: o facade não remove os módulos legados (eles têm consumidores —
> `agentCenter.ts` usa `getAgentLlmProviderStatus`; `server.ts` usa `getPublicLlmConfig`/`runAgentReasoning`).
> Eles passam a ser a implementação por trás do facade; novos consumidores devem importar `server/agents/llm`.

## Comportamento SEM chave (padrão seguro)

Com as variáveis LLM vazias:
- `resolveLLMConfiguration().willCallUpstream === false`;
- `createLLMProvider()` → `DisabledLLMProvider` (`generate()` retorna `null`);
- o orquestrador usa os **blocos determinísticos** construídos a partir das tools read-only;
- **nenhuma chamada externa** é feita; **nenhuma key** é exigida para build, teste ou dev local;
- o Console/Agent Center mostram provider `mock`/`local-rules` com status honesto.

## Ativar uma LLM real depois (apenas configuração)

1. Definir no ambiente do backend (server-side):
   - `ROOMIX_AGENT_LLM_PROVIDER=openai`
   - `OPENAI_API_KEY=...` (ou `ROOMIX_OPENAI_API_KEY=...`)
   - opcional: `ROOMIX_AGENT_LLM_MODEL=gpt-4o-mini`, `ROOMIX_AGENT_LLM_TIMEOUT_MS=12000`, `ROOMIX_AGENT_LLM_MAX_OUTPUT_TOKENS=900`
2. Reiniciar/deployar o backend.

Nenhuma alteração de código é necessária. Hoje **apenas OpenAI** está implementado; outros valores caem no provider determinístico seguro (sem erro, sem chamada).

> **NVIDIA/NIM, Anthropic, Gemini, MiniMax**: não introduzidos nesta entrega. Não assumir/ativar sem evidência de configuração e decisão explícita.

## Variáveis (apenas nomes — nunca valores)

`ROOMIX_AGENT_LLM_PROVIDER`, `ROOMIX_AGENT_LLM_MODEL`, `ROOMIX_AGENT_LLM_TIMEOUT_MS`, `ROOMIX_AGENT_LLM_MAX_OUTPUT_TOKENS`, `OPENAI_API_KEY`, `ROOMIX_OPENAI_API_KEY`, `OPENAI_MODEL`, `ROOMIX_AGENT_LLM_ENABLED` (gate do run-check stub). Aliases legados (`ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `MINIMAX_API_KEY`, `ROOMIX_*_MODEL`) são reconhecidos por compatibilidade, mas não implementados.

## Segurança

- A key é lida **só** em `providers.ts` (server-side) e **nunca** aparece em logs, erros, config pública, frontend ou docs.
- `getPublicLLMConfiguration()` expõe apenas `configured/willCallUpstream/provider/model`.
- O input ao provider passa por `buildSafeLlmInput` (`server/agents/safety.ts`) que remove segredos/PII antes de qualquer chamada.
