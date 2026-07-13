# Tasks: Evolução do Inventário & POS

## Gate 1 - Auditoria e contrato

- [x] T001 Auditar o `InventoryView`, rotas, schema, permissões e fallbacks atuais.
- [x] T002 Mapear as sete referências para o estado real em `implementation-matrix.md`.
- [x] T003 Definir modelo, contratos, limites e integrações honestas.

## Gate 2 - Fundação real

- [x] T010 Criar migrations aditivas SQLite/Postgres.
- [x] T011 Criar repositório provider-neutral com validação e transações.
- [x] T012 Adicionar permissões POS granulares sem alterar acesso ao inventário de quartos.
- [x] T013 Adicionar rotas, plano, auditoria e exportação.
- [x] T014 Criar smoke de isolamento, catálogo, estoque, venda, hospedagem e cancelamento.

## Gate 3 - Shell e catálogo

- [x] T020 Criar serviço frontend e tipos.
- [x] T021 Criar header, navegação, estados, badges, KPIs e tabela compartilhados.
- [x] T022 Criar Produtos & Serviços com busca, filtros, paginação e ações reais.
- [x] T023 Criar modal Novo Item em três passos e preservar Disponibilidade.

## Gate 4 - Estoque

- [x] T030 Criar KPIs e tabela de estoque real.
- [x] T031 Criar ajuste de estoque auditável.

## Gate 5 - Vendas e consumos

- [x] T040 Criar catálogo rápido, carrinho e resumo.
- [x] T041 Integrar métodos de pagamento registrados.
- [x] T042 Integrar seletor de hospedagem elegível e finalização idempotente.

## Gate 6 - Histórico e relatórios

- [x] T050 Criar histórico, filtros, paginação e cancelamento/reversão.
- [x] T051 Criar indicadores, série, ranking, estoque crítico e movimentos recentes.
- [x] T052 Integrar exportação CSV protegida.

## Gate 7 - Fechamento

- [x] T060 Executar testes finais, Reports regression, lint, builds e security gate.
- [x] T061 Validar visualmente as sete superfícies em quatro larguras.
- [x] T062 Criar screenshots e documentação de validação.
- [ ] T063 Criar commit, push e PR não draft.
- [ ] T064 Validar Vercel Preview e manter localhost em execução.

## Gate 8 - Entitlement e publicação controlada

- [x] T070 Usar `inventory` como chave canônica no SaaS e no Console.
- [x] T071 Bloquear Starter no frontend, em todas as APIs e no repositório.
- [x] T072 Liberar Growth, Evolution e Enterprise sem backfill por tenant.
- [x] T073 Cobrir rotas diretas, exportação, upgrade e downgrade por plano efetivo.
- [ ] T074 Aplicar migration 048 em Produção após preflight.
- [ ] T075 Executar smoke e registrar deployment de Produção.
