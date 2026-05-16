# Booking Engine Readiness

## Objetivo

`getBookingEngineReadinessHealth(propertyId)` entrega uma leitura read-only da prontidao da Booking Engine / Roomix Direct para venda direta.

Ela diferencia:

- configuracao existente;
- motor parcialmente pronto;
- motor publicado;
- lacunas que bloqueiam conversao ou venda segura.

Nenhuma configuracao e alterada, nenhum link e publicado e nenhuma mensagem e enviada.

## Fontes Reais

- `booking_engine_settings.settings_json`, via `server/db/bookingEngineRepository.ts`.
- `bookingEngineStore.getSettings(propertyId)`.
- `bookingEngineStore.getReadiness(propertyId)`.
- inventario via `inventoryStore.listRooms` e `inventoryStore.listRoomTypes`.
- tarifas e calendario via `ratesStore.getRateCalendar`.
- gateways/status financeiro via `paymentGatewayStore.listConnections`, quando disponivel.
- autorizacao de propriedade via stores existentes e `assertUserPropertyAccess` no fluxo do agente.

## Criterios de Readiness

A tool avalia requisitos derivados dos dados reais:

- perfil da propriedade;
- conteudo publico;
- quartos/unidades ativos;
- categorias publicaveis;
- cobertura de tarifas 30/60/90 dias;
- disponibilidade futura inferida da cobertura de tarifas;
- politica de cancelamento;
- check-in/check-out;
- pagamento manual ou gateway conectado;
- slug/link publico;
- fotos/galeria;
- idioma padrao;
- status de publicacao.

## Score

O score vai de `0` a `100` e usa pesos por requisito. Tarifas, disponibilidade, inventario e conteudo publico pesam mais porque afetam diretamente a venda.

Status:

- `ready`: score alto, readiness nativa obrigatoria OK, sem bloqueios e publicado.
- `partially_ready`: ha configuracao real, mas faltam itens ou publicacao.
- `not_ready`: faltam blocos essenciais como inventario, tarifas ou conteudo.
- `unavailable`: a leitura read-only nao conseguiu acessar settings/readiness.

## Permissoes

- `roomix_property_ops_analyst`: pode usar a tool para propriedade autorizada.
- `roomix_client_assistant`: pode receber leitura segura e agregada da propriedade autorizada.
- `roomix_security_auditor`: nao usa esta tool por padrao.
- `SUPER_ADMIN_ROOMIX`: pode gerar recomendacao interna deduplicada quando houver risco relevante.

## Dados Omitidos

A resposta nunca retorna `paymentConfig` bruto, Pix key, dados bancarios, scripts customizados, GTM/pixel bruto, secrets, tokens ou credenciais de gateway.

## Como Testar

```bash
npm run agent:booking-engine:test
```

No pacote completo:

```bash
npm run lint
npm run build:app
npm run agent:security:gate
npm run agent:security:gate:self-test
node_modules/tsx/dist/cli.mjs scripts/agent-booking-engine-smoke.ts
```

## Limitacoes

- A cobertura de disponibilidade e inferida pelo calendario de tarifas.
- A tool ainda nao mede funil publico real, conversao, preview visual ou abandono.
- A publicacao real continua bloqueada nesta etapa.

## Proximos Passos

- Criar `getBookingEngineConversionFunnelHealth` quando houver dados de visitas/conversao.
- Criar drill-down por requisito no Agent Center.
- Adicionar proposta de acao com aprovacao humana para preencher settings faltantes.
