# Availability / Reservation Calendar Health

## Objetivo

`getAvailabilityCoverageHealth(propertyId)` adiciona uma leitura read-only de disponibilidade e calendario para o Roomix Agent. A tool diferencia inventario cadastrado, disponibilidade vendavel, tarifas, stop sell, datas esgotadas e conflitos simples de reservas.

## Fontes de Dados

- `inventoryStore.listRooms` e `inventoryStore.listRoomTypes`
- `guestReservationStore.listReservations`
- `ratesStore.getRateCalendar`
- `getRateCoverageHealth`
- `getBookingEngineReadinessHealth`, que passa a consumir a leitura dedicada de disponibilidade

Nao existe tabela dedicada de availability nesta etapa. A disponibilidade e inferida por unidade ativa/operacional, reserva bloqueante, rate calendar e restricoes comerciais.

## Regra de Disponibilidade

Uma data e considerada vendavel quando:

- ha pelo menos uma unidade ativa, limpa/inspecionada e sem manutencao;
- a unidade nao esta ocupada por reserva bloqueante na noite;
- existe tarifa vendavel no calendario para a data;
- a data nao esta coberta por stop sell/restricao comercial completa.

Reservas com status `pending`, `confirmed`, `pre_checkin`, `checked_in`, `in_stay` ou `blocked` bloqueiam disponibilidade. Reservas canceladas/no-show nao bloqueiam a leitura.

## Cobertura e Status

- `healthy`: boa cobertura vendavel nos proximos 90 dias e sem alertas relevantes.
- `partial`: ha datas vendaveis, mas tambem lacunas ou alertas.
- `at_risk`: ha conflito, risco de overbooking ou ausencia de datas vendaveis nos proximos 30 dias.
- `missing`: faltam unidades ativas/operacionais ou disponibilidade vendavel.
- `unavailable`: stores ou calendario essenciais nao puderam ser lidos.

As coberturas `next30Days`, `next60Days` e `next90Days` representam o percentual de datas vendaveis na janela.

## Seguranca

- A tool roda apenas no backend.
- O acesso passa pela matriz de permissao dos agentes e pelos stores com `AuthContext`.
- A resposta nao inclui dados pessoais completos de hospedes.
- Nao altera reservas, tarifas, bloqueios, unidades ou configuracoes.
- A unica escrita permitida e recomendacao interna deduplicada para `SUPER_ADMIN_ROOMIX`.

## Relacao com Tarifas e Booking Engine

Tarifas e disponibilidade sao sinais separados:

- tarifa existente nao garante disponibilidade vendavel;
- disponibilidade operacional sem tarifa vira `rateGapsImpact`;
- stop sell e conflitos impactam a readiness da Booking Engine;
- Booking Engine usa a nova disponibilidade para o requisito `availability`.

## Como Testar

```bash
npm run agent:availability:test
npm run agent:security:gate
```

No fluxo completo com Node v24:

```bash
node_modules/tsx/dist/cli.mjs scripts/agent-availability-smoke.ts
```

## Limitacoes

- Nao ha tabela propria de availability por canal.
- A tool nao reproduz todos os detalhes visuais do mapa de reservas.
- Bloqueios sao inferidos de stop sell no calendario de tarifas e status/maintenance/housekeeping das unidades.
- Nao analisa allotment externo por OTA/channel manager.

## Proximos Passos

- Evoluir `getHousekeepingSlaHealth` para SLA historico de limpeza e manutencao por unidade.
- Criar `getChannelAvailabilityHealth` quando houver disponibilidade por canal.
- Expandir o mapa visual read-only para conflito por unidade/periodo.
