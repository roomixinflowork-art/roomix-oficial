---
name: test-driven-development
description: Usa testes como prova para regras criticas e regressao.
---

# test-driven-development

## Quando usar
- Regras de negocio, autorizacao, tenant isolation, reservas, pagamentos ou FNRH.
- Bugs reproduziveis.

## Regras obrigatorias
- Escreva ou adapte um teste que falharia sem a mudanca.
- Prefira testes pequenos de contrato e smoke de API.
- Teste usuario A tentando acessar propriedade B.

## Checklist
- [ ] Cenario feliz.
- [ ] Cenario proibido.
- [ ] Erro seguro.
- [ ] Evidencia registrada.

## Exemplos Roomix
- /api/agent/chat deve negar propertyId fora do tenant.
- Cliente nao pode executar getTenantIsolationReport.

