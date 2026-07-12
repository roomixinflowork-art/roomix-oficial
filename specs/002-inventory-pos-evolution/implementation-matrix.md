# Matriz de implementação

| Referência | Implementação atual | Fonte atual | Gap funcional | Gap visual | Mudança proposta | Backend | Banco | Segurança |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Produtos & Serviços | tabela no `InventoryView` | seis itens demonstrativos + `localStorage` | sem API, SKU real, tipo, mínimo ou disponibilidade | colunas, filtros e ações divergem | catálogo modular e conectado | alto | aditivo | escopo e permissões novas |
| Novo Item: básico | modal simples de nome/categoria/preço/estoque | estado React | grava somente local, sem validação robusta | sem passos, tipo, custo, SKU, descrição e estados | wizard real | alto | aditivo | autorização e SKU scoped |
| Novo Item: venda/estoque | inexistente | nenhum | regras não persistem | tela ausente | segundo passo com derivados e regras reais | alto | aditivo | custo protegido |
| Disponibilidade | inexistente no modal atual | nenhum | sem alvos persistidos | tab ausente | preservar tab com POS/Frigobar/Recepção reais; Direct bloqueado | médio | aditivo | property scoped |
| Estoque | cards e cards de produto | saldo local; limiar fixo 20 | sem locais, movimento ou ajuste | não segue tabela de referência | KPIs, tabela e ajuste transacional | alto | aditivo | permissão de ajuste |
| Vendas & Consumos | carrinho local | produtos locais e bookings do App | checkout só mostra toast; sem venda/baixa | composição parcialmente semelhante | POS real e seletor backend de estadia | alto | aditivo | idempotência e reservation scope |
| Histórico | inexistente | nenhum | sem eventos/cancelamento | tela ausente | timeline tabular de vendas/movimentos | alto | aditivo | filtro de usuário scoped |
| Relatórios Inventory | placeholder | nenhum | sem KPI, série, ranking ou export | tela ausente | relatório operacional real | alto | usa tabelas novas | permissão e export scoped |

## Achados atuais

- `InventoryView` tem 1.016 linhas dentro de `src/App.tsx`.
- Produtos, estoque e carrinho são server-owned por natureza, mas estão em `localStorage`/estado React.
- `handleCheckout` não chama backend nem grava pagamento, venda, consumo ou movimento.
- O seletor usa `bookings` recebidas do App e contém comentário de mock; não há revalidação no servidor.
- O limiar de estoque é fixo em 20 e o mínimo exibido é fixo em 10.
- Movimentações mensais e locais ativos aparecem como zero hardcoded.
- O módulo não possui Histórico e seu Relatório é apenas placeholder.
- O `inventoryRepository` existente é o domínio de acomodações; reutilizá-lo como estoque de produtos misturaria fontes de verdade.
- As permissões atuais `inventory:read/write/delete` protegem quartos e são amplas demais para administrar POS.
- Upload de item não tem storage aprovado identificado.

## Resultado implementado

| Área | Nova localização | Fonte de verdade | Estado |
| --- | --- | --- | --- |
| Produtos e serviços | aba `Produtos & serviços` | `inventory_pos_items` + saldos agregados | conectado |
| Cadastro básico | modal `Novo item`, etapa 1 | `POST/PATCH /inventory-pos/items` | conectado |
| Venda e estoque | modal `Novo item`, etapa 2 | regras persistidas em `inventory_pos_items` | conectado |
| Disponibilidade | modal `Novo item`, etapa 3 | JSON normalizado pelo backend | conectado; Direct bloqueado |
| Estoque | aba `Estoque` | saldos + ledger `inventory_pos_movements` | conectado |
| Venda rápida | aba `Vendas & consumos` | venda transacional e idempotente | conectado |
| Hospedagem | seletor do checkout | reservas elegíveis revalidadas no backend | vínculo operacional |
| Histórico | aba `Histórico` | vendas, cancelamentos e movimentos | conectado |
| Relatórios | aba `Relatórios` | agregações das tabelas POS | conectado |
| Exportação | CTA de Histórico/Relatórios | CSV scoped e protegido | conectado |

O `InventoryView` legado, seus produtos demonstrativos e a persistência em `localStorage` foram removidos do caminho ativo e do código-fonte.
