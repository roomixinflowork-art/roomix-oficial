# Inventário & POS - Evolução operacional

## Auditoria de origem

O módulo anterior concentrava 1.016 linhas em `src/App.tsx`, persistia produtos em `localStorage`, usava mínimos fixos e concluía checkout apenas com um toast. Histórico e relatórios não possuíam fontes operacionais reais. O repositório de inventário já existente pertence ao domínio de quartos e não foi reutilizado para produtos.

## Arquitetura entregue

- bounded context POS separado do inventário de acomodações;
- migrations aditivas equivalentes para SQLite e Postgres;
- repositório provider-neutral com transações para venda e estoque;
- catálogo, locais, saldos, vendas, itens de venda e ledger imutável;
- API scoped por tenant, organização e propriedade;
- permissões granulares para consulta, catálogo, custo, estoque, venda, desconto, cancelamento, histórico, relatórios e exportação;
- frontend modular em cinco abas e modal de item em três etapas;
- estados distintos de loading, vazio, erro, permissão e integração ausente.

## Entitlement comercial

O módulo usa a chave canônica `inventory`. O plano `Starter` não pode abrir rotas nem APIs do Inventário & POS. Os planos `Growth`, `Evolution` e `Enterprise` têm acesso; `Growth` e `Evolution` suportam até 500 itens e `Enterprise` permanece sem limite numérico.

O acesso é derivado do plano efetivo em tempo real. O código legado `pro`, ainda presente em contas anteriores ao catálogo atual, é normalizado de forma conservadora para `Growth`. Listas antigas em `properties.enabled_modules` são normalizadas na interface: `inventory` é acrescentado para planos elegíveis e removido no `Starter`. O backend repete a validação antes de qualquer operação do POS e dentro do repositório. Por isso não há backfill destrutivo nem edição individual de tenant.

## Fontes reais preservadas

| Superfície | Endpoint |
| --- | --- |
| Bootstrap, catálogo e saldos | `GET /api/properties/:propertyId/inventory-pos/bootstrap` |
| Itens | `POST/PATCH/DELETE /api/properties/:propertyId/inventory-pos/items` |
| Locais | `POST /api/properties/:propertyId/inventory-pos/locations` |
| Ajuste de estoque | `POST /api/properties/:propertyId/inventory-pos/stock-adjustments` |
| Hospedagens elegíveis | `GET /api/properties/:propertyId/inventory-pos/eligible-stays` |
| Vendas | `POST /api/properties/:propertyId/inventory-pos/sales` |
| Cancelamento | `POST /api/properties/:propertyId/inventory-pos/sales/:saleId/cancel` |
| Histórico | `GET /api/properties/:propertyId/inventory-pos/history` |
| Relatórios | `GET /api/properties/:propertyId/inventory-pos/reports` |
| Exportação | `GET /api/properties/:propertyId/inventory-pos/export` |

## Validação visual

A matriz automatizada está em [`visual-validation.json`](./visual-validation.json). Foram executadas 20 combinações entre cinco abas e as larguras 1024, 1280, 1440 e 1920. Nenhuma apresentou overflow no documento, controle fora do viewport, botão textual truncado ou aba ativa incorreta. Tabelas largas usam rolagem horizontal controlada em 1024.

### Sete superfícies de referência

1. [Produtos e serviços, 1440](./screenshots/01-produtos-1440.png)
2. [Estoque, 1440](./screenshots/02-estoque-1440.png)
3. [Vendas e consumos, 1440](./screenshots/03-vendas-1440.png)
4. [Histórico, 1440](./screenshots/04-historico-1440.png)
5. [Relatórios, 1440](./screenshots/05-relatorios-1440.png)
6. [Novo item - informações básicas, 1440](./screenshots/06-novo-item-basico-1440.png)
7. [Novo item - venda e estoque, 1440](./screenshots/07-novo-item-venda-estoque-1440.png)

### Larguras adicionais

- [Produtos, 1024](./screenshots/08-produtos-1024.png)
- [Produtos, 1280](./screenshots/09-produtos-1280.png)
- [Produtos, 1920](./screenshots/10-produtos-1920.png)

## Smoke funcional no navegador

- cadastro de item persistido e relido;
- ajuste de estoque refletido no saldo;
- venda PIX concluída e carrinho limpo;
- seletor de hospedagem retornando somente estadia elegível da propriedade;
- exportação retornando `200` e `text/csv`;
- navegação das cinco abas sem erro de console, exceção de runtime ou resposta de API `4xx/5xx`.

## Limites honestos

- métodos PIX, crédito, débito e dinheiro registram o meio de pagamento; não existe captura em gateway nesta entrega;
- o vínculo à hospedagem não cria lançamento no razão financeiro;
- Roomix Direct permanece desabilitado no backend e na interface;
- upload de imagem permanece desabilitado até existir storage aprovado;
- transferência entre locais fica fora desta fase.

Consulte também [`production-readiness.md`](./production-readiness.md) para matriz de dados, permissões, migration e rollback.
