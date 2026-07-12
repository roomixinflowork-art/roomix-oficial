# Auditoria final de conectividade dos Relatórios

## Objetivo

Esta auditoria registra a origem real dos dados exibidos pela interface de Relatórios, os controles de acesso e as limitações conhecidas. A revisão não introduziu migration, tabela, métrica demonstrativa ou contrato de API novo.

## Matriz de conectividade

| Área visual | Componente e consulta | Endpoint | Repositório e dados | Escopo e autorização | Plano | Estado |
| --- | --- | --- | --- | --- | --- | --- |
| Visão geral | `ReportsOverviewSection` via `useReportQuery` | `GET /api/properties/:propertyId/reports/v2/overview` | `reportsRepositoryV2`; `reservations`, `guests`, `room_types`, `rooms` | `requireDbPropertyAccess`, `reports:view`, filtros por `tenant_id` e `property_id`; valores redigidos sem `reports:view_financial` | Todos | V2, conectada |
| Reservas | `ReportsReservationsSection` via `useReportQuery` | `GET /api/properties/:propertyId/reports/v2/reservations` | `reportsRepositoryV2`; `reservations`, `guests`, `room_types`, `rooms` | Mesmo escopo da visão geral; paginação e busca no servidor | Conforme limite de relatórios avançados | V2, conectada |
| Ocupação | `ReportsOccupancySection` via `useReportQuery` | `GET /api/properties/:propertyId/reports/v2/occupancy` | `reportsRepositoryV2`; reservas e inventário atual de `rooms`/`room_types` | Mesmo escopo da visão geral | Conforme limite de relatórios avançados | V2, conectada |
| Financeiro | `ReportsLegacySection` via `useLegacyReportQuery` | `GET /api/properties/:propertyId/reports/financial` | `reportsRepository`; campos financeiros de `reservations` | `requireDbPropertyAccess`, `reports:view`; resposta financeira redigida sem `reports:view_financial` | Conforme limite de relatórios avançados | Legado real, preservado |
| Canais | `ReportsLegacySection` via `useLegacyReportQuery` | `GET /api/properties/:propertyId/reports/channels` | `reportsRepository`; origem e valores de `reservations` | Mesmo escopo dos relatórios legados | Conforme limite de relatórios avançados | Legado real, preservado |
| Hóspedes | `ReportsLegacySection` via `useLegacyReportQuery` | `GET /api/properties/:propertyId/reports/guests` | `reportsRepository`; `reservations` e `guests` | Junções exigem o mesmo tenant e propriedade | Conforme limite de relatórios avançados | Legado real, preservado |
| Cancelamentos e no-show | `ReportsLegacySection` via `useLegacyReportQuery` | `GET /api/properties/:propertyId/reports/cancellations` | `reportsRepository`; `reservations` | Mesmo escopo dos relatórios legados | Conforme limite de relatórios avançados | Legado real, preservado |
| Pulso operacional | `OperationalPulsePanel` via `useOperationalPulseQuery` | `GET /api/properties/:propertyId/operational-pulse` | `reportsRepository`; `reservations`, `rooms`, `housekeeping_tasks`, `guests` | `requireDbPropertyAccess` e `reservations:read`; consultas por tenant/propriedade | Evolution e Enterprise | Legado real, preservado |

## Controles verificados

### Isolamento

- A propriedade solicitada passa por `requireDbPropertyAccess` antes de qualquer leitura.
- Os repositórios validam a propriedade contra o tenant da sessão e, para usuários sem privilégio global, contra `user_property_access`.
- Consultas e junções de reservas, hóspedes, categorias e unidades exigem o mesmo `tenant_id` e `property_id`.
- O smoke test prova negação de leitura e exportação entre as propriedades Alpha e Beta.

### Permissões

- Leitura analítica exige `reports:view`; `reservations:read` não funciona como permissão alternativa.
- Exportação no servidor exige `reports:export`; a UI usa o mesmo mapa de papéis e não oferece exportação ao perfil `FINANCE`.
- Valores de receita, ADR, RevPAR, totais de reserva e gasto por hóspede são redigidos no servidor sem `reports:view_financial` e também omitidos na apresentação.
- O Pulso Operacional permanece uma superfície operacional separada, protegida por `reservations:read` e pelo plano aplicável.

### Planos

- `summary` permanece disponível em todos os planos.
- A ordem de liberação dos relatórios avançados é `occupancy`, `financial`, `channels`, `reservations`, `guests` e `cancellations`.
- Starter libera 0, Growth 1, Evolution 5 e Enterprise todos os relatórios avançados.
- O servidor aplica a regra antes da consulta; a navegação apenas espelha o bloqueio.

## Filtros e consistência visual

- V2 aceita período, data-base, comparação, agrupamento, status, origem/canal, categoria, unidade e status de pagamento.
- Reservas V2 também aceita busca e paginação.
- A série da Visão Geral usa a mesma data-base escolhida para os KPIs (`stay`, `created`, `checkin` ou `checkout`).
- A ocupação por categoria usa as mesmas reservas filtradas e a mesma sobreposição de diárias dos totais; o filtro por categoria é preservado.
- Ao filtrar categoria ou unidade, a capacidade, a disponibilidade diária e a previsão on-the-books usam somente o inventário correspondente.
- As seções legadas aceitam período, status e origem. Filtros V2 adicionais não são apresentados como aplicados nelas.

## Exportações

- Reservas exporta CSV e Excel pelo endpoint V2, com autorização, escopo e redaction aplicados novamente no servidor.
- As demais seções exportam CSV somente a partir da resposta real já autorizada e carregada para a seção ativa.
- Células CSV originadas de texto externo são neutralizadas contra formula injection.
- Nenhuma exportação consulta uma propriedade informada apenas pelo cliente sem validar a sessão.

## Estados de interface

- Carregamento usa skeletons compatíveis com KPIs, gráficos e tabelas.
- Ausência real de registros usa estados vazios contextuais.
- Falha de consulta usa estado de erro com nova tentativa; resposta indisponível não é convertida em KPIs zerados.
- Restrição de permissão e bloqueio comercial são estados distintos.

## SQLite e Postgres

- `reportsRepository` e `reportsRepositoryV2` mantêm implementações equivalentes para SQLite e Postgres.
- Ambas usam os mesmos filtros de tenant/propriedade, regras de data, cálculos e formatos de resposta.
- O smoke funcional automatizado roda em SQLite. A compilação do servidor valida os dois caminhos TypeScript; não foi realizada conexão de escrita em Postgres nesta revisão.

## Limitações honestas

- O resumo financeiro atual usa `reservations.total_amount` e `reservations.paid_amount`; não representa ainda um razão financeiro completo.
- Canais representa `reservations.source`; não inclui desempenho externo em tempo real de OTAs.
- A localização de hóspedes é limitada ao campo `country` disponível hoje.
- A disponibilidade histórica usa o inventário ativo atual porque não existe snapshot diário completo de unidades.
- O indicador FNRH do Pulso usa a ausência de documento do hóspede como pendência operacional; não equivale ao status oficial de transmissão FNRH.
- Dados de QA são criados apenas pelos scripts de seed/smoke. O caminho de produção não contém KPI, série, reserva, canal ou hóspede fictício.

## Correções finais desta auditoria

- Removida a permissão alternativa temporária de `reservations:read` dos endpoints de Relatórios e de exportação.
- Alinhado o botão de exportação ao mapa real de `reports:export`.
- Reforçadas as junções V2 com `tenant_id` e `property_id`.
- Corrigida a distribuição de origem quando `source` está vazio.
- Corrigida a série temporal para respeitar a data-base selecionada.
- Corrigida a ocupação por categoria para respeitar período, filtros e diárias sobrepostas.
- Corrigido o denominador de disponibilidade para respeitar filtros de categoria e unidade.
- Diferenciados os estados de resposta indisponível de resultados numéricos iguais a zero.
