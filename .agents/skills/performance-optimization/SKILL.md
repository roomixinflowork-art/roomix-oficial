---
name: performance-optimization
description: Mede e melhora performance sem premature optimization.
---

# performance-optimization

## Quando usar
- Consultas pesadas, dashboards, mapas, calendario, relatórios ou bundle grande.

## Regras obrigatorias
- Medir antes de otimizar.
- Evitar carregar dados de todos os tenants.
- Limitar ranges e paginação em endpoints.

## Checklist
- [ ] Range/limit definido.
- [ ] Indices existentes considerados.
- [ ] Cache ou memoizacao apenas quando necessario.
- [ ] Sem N+1 evidente.

## Exemplos Roomix
- Agent tools retornam top N/resumos, nao todas as reservas.
- Relatorios usam propertyId e janela de datas.

