---
name: context-engineering
description: Monta contexto minimo, relevante e seguro para agentes.
---

# context-engineering

## Quando usar
- Ao preparar prompt, skill, contexto LLM ou tool call.
- Quando a qualidade cair por excesso ou falta de contexto.

## Regras obrigatorias
- Envie o minimo necessario.
- Nao inclua secrets, tokens, documentos, senhas ou payload bruto sensivel.
- Prefira resumo estruturado a dumps completos.

## Checklist
- [ ] Escopo de tenant/propriedade validado.
- [ ] Dados sensiveis removidos ou mascarados.
- [ ] Contexto limitado por agente.
- [ ] Fonte dos dados identificada.

## Exemplos Roomix
- Para property ops, envie contagens e pendencias, nao lista completa de hospedes.
- Para FNRH, envie status e mascaras, nao CPF ou payload oficial.

