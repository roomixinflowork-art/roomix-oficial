---
name: spec-driven-development
description: Define objetivos, escopo, contratos e criterios antes de implementar features grandes.
---

# spec-driven-development

## Quando usar
- Features grandes, multi-arquivo ou com impacto em produto.
- Mudancas que afetam dados, roles, autorizacao, billing, integracoes ou automacoes.

## Regras obrigatorias
- Escreva objetivo, nao-objetivos, usuarios, fluxo e contratos antes do codigo.
- Liste tabelas, endpoints e entidades existentes; nao invente dominio.
- Defina read-only vs escrita e se precisa de human approval.

## Checklist
- [ ] Escopo e fora de escopo claros.
- [ ] Dados e permissoes mapeados.
- [ ] Testes e evidencias definidos.
- [ ] Plano incremental pronto.

## Exemplos Roomix
- Agent Orchestrator: especificar agentes, tools permitidas, logs e limites de dados enviados ao LLM.
- FNRH: separar status interno, payload oficial e mascaramento de documentos.

