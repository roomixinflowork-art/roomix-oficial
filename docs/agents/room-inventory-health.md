# Room Inventory Health

## Objetivo

`getRoomInventoryHealth(propertyId)` fornece uma leitura read-only da saude de quartos/unidades, room types, housekeeping, manutencao e riscos de atribuicao de reservas. A tool existe para dar ao Roomix Agent, Agent Center, Availability Coverage e Booking Engine Readiness uma visao operacional do inventario fisico sem alterar dados.

## Fontes de dados usadas

- `inventoryStore.listRooms`: quartos/unidades, status, `isActive`, housekeeping e manutencao.
- `inventoryStore.listRoomTypes`: categorias ativas/inativas e vinculo por `roomTypeId`.
- `guestReservationStore.listReservations`: reservas futuras bloqueantes, sem expor hospedes.
- `housekeepingStore.listTasks`: tarefas de housekeeping agregadas por status/prioridade, sem retornar `guestName`.
- `authStore.assertUserPropertyAccess`: validacao de escopo via backend antes da leitura.

## Inventario operacional

Uma unidade e considerada operacional para venda direta quando:

- `status === "active"`;
- `isActive !== false`;
- `maintenanceStatus === "ok"`;
- `housekeepingStatus` esta em `clean` ou `inspected`.

A tool diferencia inventario cadastrado, inventario ativo, inventario operacional e inventario vendavel. Room types ativos sem unidade ativa, unidades sem room type valido, manutencao, fora de servico e reservas futuras com atribuicao inconsistente viram alertas ou bloqueios.

## Relacao com disponibilidade

`getAvailabilityCoverageHealth` consome `RoomInventoryHealth` para ajustar impacto em disponibilidade vendavel:

- sem unidade operacional;
- room type sem unidade ativa;
- unidade fora de servico;
- housekeeping sujo/em limpeza;
- reserva futura com unidade/categoria inconsistente.

## Relacao com Booking Engine

`getBookingEngineReadinessHealth` usa o inventario dedicado para avaliar:

- quartos/unidades ativos;
- categorias publicaveis com unidade ativa;
- riscos operacionais que bloqueiam venda direta;
- impacto de housekeeping/manutencao na conversao.

## Status

- `healthy`: categorias e unidades ativas existem, ha unidade operacional e nao ha alertas principais.
- `partial`: existe base operacional, mas ha alertas de housekeeping/manutencao/status.
- `at_risk`: ha bloqueio operacional, atribuicao inconsistente ou unidade fora de servico impactando operacao.
- `missing`: faltam categorias ou unidades ativas.
- `unavailable`: stores/dados basicos nao ficaram disponiveis.

## Permissoes e seguranca

- A tool sempre roda no backend.
- O acesso a `propertyId` passa por guard de propriedade via stores escopadas.
- Nao retorna senha, token, cookie, segredo, payload bruto, nome completo de hospede ou documento.
- Clientes autorizados podem receber agregados operacionais; detalhes internos do Agent Center seguem restritos a `SUPER_ADMIN_ROOMIX`.
- Recomendacoes persistidas sao criadas/deduplicadas apenas para `SUPER_ADMIN_ROOMIX`.

## Como testar

```bash
npm run agent:room-inventory:test
npm run agent:security:gate
```

Smoke dedicado:

```bash
node_modules/tsx/dist/cli.mjs scripts/agent-room-inventory-smoke.ts
```

## Limitacoes

- A tool nao edita status de limpeza, manutencao, quarto, room type, reserva ou disponibilidade.
- SLA historico de limpeza e performance de equipe ainda nao sao calculados.
- O mapa visual de reservas ainda e inferido por dados de rooms, room types e reservas, nao renderizado pixel a pixel.

## Proximos passos

- Criar `getHousekeepingSlaHealth` para tempo medio, atrasos recorrentes e gargalos por prioridade.
- Criar drill-down seguro por room type/capacidade quando a UI de Agent Center precisar de analise mais granular.
