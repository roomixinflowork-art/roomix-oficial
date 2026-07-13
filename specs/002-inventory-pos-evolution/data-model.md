# Data Model: Inventory & POS

## Entidades

### `inventory_pos_locations`

Local de saldo dentro de uma propriedade. Soft delete, código único e um local padrão opcional.

### `inventory_pos_items`

Produto ou serviço. Armazena valores em centavos, regras de venda/estoque, mínimo, unidade e disponibilidade operacional. SKU é único por propriedade entre registros não excluídos.

### `inventory_pos_stock_balances`

Saldo materializado por item e local. Chave composta e atualização somente pelo repositório transacional.

### `inventory_pos_movements`

Ledger imutável de entradas e saídas, com saldo anterior/resultante, motivo, ator e vínculos opcionais a venda/reserva.

### `inventory_pos_sales`

Cabeçalho imutável após conclusão, exceto transição única para cancelada. Inclui chave de idempotência, pagamento operacional e vínculo opcional à hospedagem.

### `inventory_pos_sale_items`

Snapshot dos itens vendidos, valores em centavos e quantidade.

## Invariantes

- Todos os registros carregam `tenant_id`, `organization_id` e `property_id`.
- FKs compostas evitam relacionar item/local/venda de propriedades diferentes.
- Quantidade de movimento é positiva; direção define o sinal.
- `resulting_balance = previous_balance +/- quantity` é validado no serviço.
- Venda concluída tem pelo menos um item e total não negativo.
- `stay_folio` exige reserva, hóspede e quarto elegíveis.
- Cancelamento nunca remove a venda nem seus itens.
- Item sem estoque não possui baixa automática.
