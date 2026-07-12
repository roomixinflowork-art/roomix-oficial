# Feature Specification: Evolução do Inventário & POS

**Branch**: `codex/inventory-pos-evolution`
**Base**: `inflow/main` em `5ba04cf`
**Status**: Implementação concluída, em gates finais
**Escopo**: Roomix SaaS, módulo existente de Inventário & POS

## Objetivo

Substituir os caminhos demonstrativos do módulo existente por um workspace operacional conectado a dados reais, preservando a rota `inventory`, o shell Roomix, o isolamento multi-tenant e os limites comerciais. A interface deve reproduzir a arquitetura visual das sete referências anexadas sem copiar seus valores ilustrativos.

## Histórias prioritárias

### US1 - Catálogo real

Um operador autorizado visualiza, pesquisa, filtra, cria, edita e ativa/desativa produtos e serviços da propriedade atual. Preço e custo são armazenados em centavos, SKU é único por propriedade e itens usados não são removidos do histórico.

### US2 - Estoque auditável

Um gestor autorizado consulta saldos, mínimos, valor por custo e movimentações. Todo ajuste cria um registro imutável com saldo anterior e resultante; o saldo nunca é alterado sem movimento.

### US3 - Venda e consumo

Um operador autorizado monta um carrinho, escolhe pagamento direto ou uma hospedagem elegível e finaliza uma venda idempotente. A transação grava venda, itens e movimentos de estoque de forma coerente ou falha por inteiro.

### US4 - Histórico e cancelamento

O usuário consulta eventos reais por período, tipo e usuário. Cancelar uma venda preserva o original, cria reversões de estoque uma única vez e registra motivo e ator.

### US5 - Relatórios operacionais

O usuário consulta indicadores, série de vendas, itens mais vendidos, estoque crítico e eventos recentes usando o mesmo conjunto real de vendas e movimentos. A exportação respeita propriedade e permissão.

## Requisitos funcionais

- RF-001: manter a rota e o entitlement atuais do módulo `inventory`.
- RF-002: oferecer as abas Produtos & Serviços, Estoque, Vendas & Consumos, Histórico e Relatórios.
- RF-003: persistir catálogo, regras de venda/estoque e disponibilidade operacional no backend.
- RF-004: usar somente valores inteiros em centavos para cálculos monetários finais.
- RF-005: validar SKU único, preços não negativos e quantidade válida.
- RF-006: distinguir produto, serviço, item com estoque e item sem estoque.
- RF-007: criar movimento inicial quando um item controlado nasce com saldo positivo.
- RF-008: impedir saldo negativo quando a regra do item não autoriza.
- RF-009: exigir estoque disponível quando configurado.
- RF-010: finalizar venda com chave de idempotência única por propriedade.
- RF-011: registrar `pix`, `credit`, `debit`, `cash` ou `stay_folio` sem simular gateway.
- RF-012: vincular consumo à reserva, hóspede e quarto reais da mesma propriedade.
- RF-013: cancelar sem excluir registros e impedir dupla reversão.
- RF-014: oferecer exportação CSV real e protegida.
- RF-015: exibir estados separados de carregamento, vazio, erro, permissão e integração ausente.
- RF-016: preservar a aba Disponibilidade; PDV, Frigobar e Recepção são configurações internas. Roomix Direct permanece indisponível até existir contrato oficial.
- RF-017: upload de imagem permanece desabilitado de forma explícita enquanto não houver storage aprovado para itens.

## Segurança e isolamento

- Toda rota deriva tenant, organização, usuário e propriedades permitidas da sessão.
- `propertyId`, `itemId`, `saleId`, `reservationId`, `roomId`, `guestId` e `locationId` do cliente são sempre revalidados no backend.
- Leitura e escrita usam permissões granulares do domínio POS, sem transformar `inventory:write` de quartos em autorização administrativa de produtos.
- Custos e margens não são retornados sem `inventory:view_cost`.
- O seletor de hospedagem exige também `reservations:read` e não retorna PII além do mínimo operacional.
- Exportação, histórico e relatórios são sempre filtrados por tenant e propriedade.

## Regras comerciais

- O módulo continua habilitado somente pelos entitlements atuais do plano.
- Starter e Growth continuam com limite de itens igual a zero.
- Evolution permite até 500 itens ativos/não excluídos.
- Enterprise não tem limite numérico.
- Superadmin em contexto autorizado preserva a exceção já existente do produto.

## Fora de escopo

- Gateway de pagamento, captura bancária ou conciliação.
- Razão financeiro, contas a receber ou estorno contábil.
- Publicação automática no Roomix Direct.
- Upload de imagem sem storage aprovado.
- Transferência entre locais nesta fase, pois exige contrato adicional de origem e destino.
- Alteração de Reservas, FNRH, Housekeeping ou Relatórios gerais.

## Critérios de aceite

- As sete referências são reconhecíveis em hierarquia e proporção com dados reais.
- Nenhum caminho de produção usa produtos, vendas, saldos, usuários ou gráficos hardcoded.
- Catálogo, estoque, venda, hospedagem, cancelamento, histórico, relatórios e exportação passam pelos endpoints reais.
- SQLite e Postgres possuem schema e repositório equivalentes.
- Testes provam isolamento, permissões, idempotência, estoque e cálculos.
- Build, type-check, security gate e validação visual em 1024, 1280, 1440 e 1920 passam.
- O trabalho termina em PR separado, sem merge e sem Production.
