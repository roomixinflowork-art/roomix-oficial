# Roomix — LLM Configuration

## Politica canonica

O runtime NVIDIA fica centralizado no projeto Vercel `roomix-agents`.

- Provider: OpenAI-compatible.
- Base publica nao secreta verificada: `https://integrate.api.nvidia.com/v1`.
- Key: `OPENAI_API_KEY` no projeto `roomix-agents` (nome verificado; valor nunca lido).
- Modelo verificado via `/health`: `meta/llama-3.3-70b-instruct`.

Nao criar `NVIDIA_API_KEY` se `OPENAI_API_KEY` ja esta configurada para o runtime
OpenAI-compatible. O SaaS fala com o runtime por `JARVIS_RUNTIME_BASE_URL` +
`ROOMIX_AGENT_GATEWAY_SECRET` (`JARVIS_OPERATOR_TOKEN` legado).

## SaaS

O SaaS mantem a fachada `server/agents/llm/index.ts` para compatibilidade e
fallback deterministico, mas a ativacao NVIDIA de producao deve acontecer via
Roomix Agents. Se variaveis diretas `ROOMIX_AGENT_LLM_*` existirem no SaaS, trate
como legado/compatibilidade ate a remocao controlada; elas nao sao o caminho
canonico de runtime LLM.

## Roomix Agents

Health publico seguro:

- `/health` e `/status` mostram provider, modelo, base URL, loop e postura LLM.
- As respostas nao incluem key, token ou segredo.
- `JARVIS_LLM_ENABLED=true` ativa chamadas reais quando a key esta presente.
- `CRON_SECRET` protege `/api/tick`.

## Sem chave

Se a key do Agents nao existir ou `JARVIS_LLM_ENABLED` estiver off, o runtime deve
degradar para resposta segura/deterministica. Loops operacionais do SaaS nao
dependem de LLM real para rodar checks read-only.
