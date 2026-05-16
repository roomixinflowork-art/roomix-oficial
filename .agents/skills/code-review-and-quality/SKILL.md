---
name: code-review-and-quality
description: Revisa bugs, regressao, complexidade, contratos e testes antes de merge.
---

# code-review-and-quality

## Quando usar
- Antes de finalizar qualquer mudanca nao trivial.
- Ao revisar PRs ou diffs.

## Regras obrigatorias
- Findings primeiro, com arquivo e linha.
- Priorize bug, seguranca, regressao e teste ausente.
- Nao misture opiniao estetica com bloqueio.

## Checklist
- [ ] Contrato preservado.
- [ ] Casos de erro cobertos.
- [ ] Dados sensiveis protegidos.
- [ ] Testes suficientes para o risco.

## Exemplos Roomix
- Verificar se queries filtram tenant_id e property_id.
- Verificar se agente cliente nao acessa tools internas.

