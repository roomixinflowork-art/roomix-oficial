---
name: roomix-agent-orchestration
description: Define roteamento, contexto, tools e resposta segura dos agentes Roomix.
---

# roomix-agent-orchestration

## Quando usar
- Endpoint /api/agent/chat, providers LLM, tool registry e logs de agente.

## Regras obrigatorias
- Forcar readOnly na primeira fase.
- Selecionar agente por intencao e role.
- Expor apenas tools permitidas ao agente escolhido.
- Retornar blocos estruturados para UI.

## Checklist
- [ ] Agente escolhido.
- [ ] Tools permitidas.
- [ ] Contexto minimo.
- [ ] Logs de run e tool calls.
- [ ] Fallback sem LLM.

## Exemplos Roomix
- Cliente nao recebe roomix_security_auditor para tenant isolation.
- roomix_property_ops_analyst usa overview, usage, config, reservations e FNRH.

