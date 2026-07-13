# Implementation Plan: Evolução do Inventário & POS

## Contexto técnico

- Frontend atual: `InventoryView` monolítico em `src/App.tsx`.
- Persistência atual de produtos: `localStorage` com seed demonstrativo.
- Backend atual chamado inventory: propriedades, tipos de quarto, quartos e camas; não representa produtos/POS.
- Estratégia: novo bounded context `inventory-pos`, aditivo, sem alterar o repositório de inventário de acomodações.

## Arquitetura

1. Adicionar migrations equivalentes SQLite/Postgres para itens, locais, saldos, movimentos, vendas e itens de venda.
2. Criar `inventoryPosRepository.ts` com interface única e implementações por provider.
3. Adicionar endpoints `/api/properties/:propertyId/inventory-pos/*` com guardas de propriedade, permissões, plano e auditoria existente.
4. Criar `inventoryPosApiService.ts` e componentes modulares em `src/components/inventory-pos/`.
5. Substituir somente o corpo de `InventoryView` por `InventoryPosModule`, mantendo rota e shell.
6. Adicionar smoke de domínio/API em SQLite e compilar o caminho Postgres.

## Decisões

- Dinheiro: centavos inteiros.
- Quantidades: inteiros nesta fase; unidade de venda continua persistida como texto controlado.
- Estoque: saldo derivado/materializado por item+local, alterado apenas dentro da transação que grava o movimento.
- Venda: snapshot de nome, SKU e preço nos itens para preservar histórico.
- Hospedagem: vínculo real no domínio Inventory; sem alterar o total financeiro da reserva.
- Imagem: estado indisponível honesto, sem base64 ou URL arbitrária.
- Disponibilidade: `pos`, `minibar` e `reception` persistidos; `direct` reservado e não habilitado.
- Exclusão: soft delete para item/local; vendas e movimentos são imutáveis.

## Riscos e controles

| Risco | Controle |
| --- | --- |
| Dupla venda | `idempotency_key` única e resposta idempotente |
| Venda sem baixa | transação única para venda, itens, saldos e movimentos |
| Vazamento de propriedade | guard de rota e predicados tenant/property em toda query |
| Custo exposto | projeção/redaction no repositório conforme permissão |
| Dupla reversão | status da venda e unicidade lógica da reversão |
| Drift SQLite/Postgres | mesma interface, mesmos testes de contrato e build server |
| UI otimista mentirosa | confirmação visual apenas após resposta do backend |

## Validação

- `npm run inventory:pos:test`
- `npm run reports:test`
- `npm run lint`
- `npm run build:app`
- `npm run build:server`
- `npm run agent:security:gate`
- browser real em 1024, 1280, 1440 e 1920
- screenshots das sete superfícies
