# API Contract: Inventory & POS

Base: `/api/properties/:propertyId/inventory-pos`

| Método | Caminho | Permissão | Resultado |
| --- | --- | --- | --- |
| GET | `/bootstrap` | `inventory:pos_view` | catálogo, locais, resumo e capacidades do usuário |
| POST | `/items` | `inventory:manage_items` | cria item e movimento inicial |
| PATCH | `/items/:itemId` | `inventory:manage_items` | edita item scoped |
| DELETE | `/items/:itemId` | `inventory:manage_items` | desativa/soft delete quando permitido |
| POST | `/locations` | `inventory:adjust_stock` | cria local scoped |
| POST | `/stock-adjustments` | `inventory:adjust_stock` | grava movimento e saldo |
| GET | `/eligible-stays` | `inventory:create_sale` + `reservations:read` | estadias mínimas e elegíveis |
| POST | `/sales` | `inventory:create_sale` | finaliza venda idempotente |
| POST | `/sales/:saleId/cancel` | `inventory:cancel_sale` | cancela e reverte estoque uma vez |
| GET | `/history` | `inventory:view_history` | eventos paginados e filtros |
| GET | `/reports` | `inventory:view_reports` | KPIs e análises operacionais |
| GET | `/export` | `inventory:export` | CSV scoped |

Erros usam JSON e códigos estáveis, incluindo `PROPERTY_FORBIDDEN`, `INVENTORY_ITEM_LIMIT_REACHED`, `INVENTORY_SKU_CONFLICT`, `INVENTORY_STOCK_INSUFFICIENT`, `INVENTORY_SALE_IDEMPOTENCY_CONFLICT`, `INVENTORY_STAY_INELIGIBLE` e `INVENTORY_SALE_ALREADY_CANCELLED`.
