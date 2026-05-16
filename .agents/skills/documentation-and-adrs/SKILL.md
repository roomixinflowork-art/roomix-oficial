---
name: documentation-and-adrs
description: Documenta decisoes arquiteturais, contratos e operacao.
---

# documentation-and-adrs

## Quando usar
- Mudancas de arquitetura, APIs, migrations, agentes ou integrações.

## Regras obrigatorias
- Documente o porquê, nao apenas o que mudou.
- Inclua limites, riscos e proximos passos.
- Mantenha docs sincronizadas com o codigo.

## Checklist
- [ ] Contrato descrito.
- [ ] Variaveis de ambiente listadas.
- [ ] Como testar.
- [ ] Riscos restantes.

## Exemplos Roomix
- Documentar OPENAI_API_KEY e fallback mock do Agent Orchestrator.
- Registrar que a primeira fase e read-only.

