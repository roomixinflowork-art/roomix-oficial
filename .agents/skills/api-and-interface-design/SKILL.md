---
name: api-and-interface-design
description: Define contratos de API, erros, validacao de entrada e compatibilidade.
---

# api-and-interface-design

## Quando usar
- Novos endpoints, services frontend, providers, tools ou interfaces internas.

## Regras obrigatorias
- Contrato primeiro: payload, resposta, status HTTP e erros.
- Validar entrada na borda.
- Manter compatibilidade com clientes existentes.

## Checklist
- [ ] Request e response tipados.
- [ ] Erros JSON, nunca HTML em /api.
- [ ] Campos sensiveis excluidos.
- [ ] Versao/fallback claro.

## Exemplos Roomix
- POST /api/agent/chat sempre retorna blocos estruturados para o widget.
- propertyId no body nunca substitui autorizacao backend.

