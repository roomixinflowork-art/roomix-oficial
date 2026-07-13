# Inventário & POS — prontidão de Produção

## Matriz comercial

| Plano canônico | Chave `inventory` | API | Limite de itens |
|---|---:|---:|---:|
| Starter | Não | `403 INVENTORY_POS_NOT_INCLUDED` | 0 |
| Growth | Sim | Permitida conforme permissão | 500 |
| Evolution | Sim | Permitida conforme permissão | 500 |
| Enterprise | Sim | Permitida conforme permissão | Sem limite numérico |

O plano é obtido da assinatura efetiva da propriedade, com fallback para o plano da organização. O código legado `pro` é tratado como alias de `Growth`, o menor tier elegível. Upgrade concede acesso e downgrade bloqueia o módulo sem apagar dados. O Console e o SaaS usam a mesma chave `inventory`.

## Escopo multi-tenant

Todas as consultas e mutações exigem o trio `tenant_id`, `organization_id` e `property_id` obtido do contexto autenticado. IDs de item, local, reserva e venda são novamente validados dentro desse escopo.

| Entidade | Isolamento |
|---|---|
| Itens e serviços | tenant + organização + propriedade |
| Locais e saldos | tenant + organização + propriedade |
| Movimentos | tenant + organização + propriedade + item/local |
| Vendas e itens | tenant + organização + propriedade |
| Reserva vinculada | tenant + organização + propriedade |
| Histórico, relatórios e exportação | tenant + organização + propriedade |

## Permissões

As APIs usam `inventory:pos_view`, `inventory:manage_items`, `inventory:adjust_stock`, `inventory:view_cost`, `inventory:create_sale`, `inventory:apply_discount`, `inventory:cancel_sale`, `inventory:view_history`, `inventory:view_reports` e `inventory:export`. Custo é removido da resposta quando `inventory:view_cost` não está presente.

## Migration 048

`048_inventory_pos_foundation.sql` cria somente tabelas, índices e constraints do bounded context do POS. Não remove nem renomeia tabelas/colunas existentes. O rollback operacional preferido é retirar a exposição do módulo e reverter o código; as tabelas aditivas devem permanecer para preservar auditoria e dados.

## Integridade transacional

- finalização da venda e baixa de estoque ocorrem na mesma transação;
- `idempotency_key` impede duplicação por repetição de envio;
- cancelamento é idempotente e cria movimento de reversão;
- movimentos não são hard-deleted;
- alteração de tipo, controle ou local de item movimentado é bloqueada.

## Limitações verificadas

- meios de pagamento são registrados, sem captura em gateway;
- lançamento na hospedagem vincula a reserva, sem razão financeiro futuro;
- Roomix Direct não está integrado;
- upload de imagem e transferência entre locais não estão disponíveis.

## Rollback

1. Bloquear a chave `inventory` na matriz de módulos.
2. Reverter o merge por PR normal e redeployar o commit estável anterior.
3. Manter o schema aditivo da migration 048.
4. Não excluir catálogo, saldos, vendas ou histórico.
