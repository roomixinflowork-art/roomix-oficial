# Roomix Rates Data Contract

Este documento descreve o contrato de dados e a primeira implementacao
server-side do modulo `Tarifas e Disponibilidade`.

A UI aprovada agora tenta carregar a fonte backend por `propertyId` ativo. O
mock frontend continua existindo como fallback local escopado por propriedade,
sem mascarar respostas sensiveis como `401`, `403`, `404` ou `409`.

## Conceitos principais

`RateTemplate` e o modelo reutilizavel de preco. Exemplos: Tarifa Padrao, Alta
Temporada, Feriado, Reveillon e Baixa Temporada. Ele guarda nome, descricao,
valor base, moeda, status, `lastUsedAt` e auditoria de criacao/atualizacao.

`Season` e a aplicacao calendarizada de um `RateTemplate`. Ela define periodo,
escopo, status e cor visual. Uma temporada nao e o preco em si: ela referencia
um modelo e diz onde/quando ele vale.

`RateApplication` representa uma acao de aplicacao de tarifa. Ela cobre
lancamento rapido, lancamento completo, copia/reaplicacao e aplicacao manual.
O lancamento completo usa `weekdayPrices` para permitir valores diferentes por
dia da semana.

`RateRestriction` guarda minimo de noites e restricoes de disponibilidade:
fechado para chegada, fechado para saida, stop sell, pacote e feriado. Essas
regras podem acompanhar a tarifa no preview, mas continuam separadas do preco.

`RateException` representa uma excecao manual em uma data especifica. Ela tem
prioridade maior que temporada e aplicacao/template.

## Preco por dia da semana

O campo `weekdayPrices` e uma lista de `WeekdayPrice`:

- `weekday`: 0 a 6, onde 0 = domingo e 6 = sabado.
- `amount`: valor aplicado naquele dia.
- `enabled`: indica se aquele dia entra na aplicacao.

Quando o usuario usa "mesmo valor em todos os dias", a UI replica o mesmo
`amount` nos sete itens. Quando altera dias especificos, os itens ficam com
valores independentes.

No banco, os valores ficam em `rate_weekday_prices`, ligados a
`rate_applications`.

## Preview obrigatorio

Nenhuma aplicacao em massa deve ser confirmada sem `RatePreview`.

O backend implementa `POST /api/properties/:propertyId/rate-preview`, grava o
resultado em `rate_previews` e exige `previewId` antes de aplicar:

- `POST /api/properties/:propertyId/rate-applications`
- `POST /api/properties/:propertyId/rate-copy-period`

O preview calcula:

- periodo;
- datas e quartos/categorias afetados;
- valores atuais;
- novos valores;
- excecoes existentes;
- restricoes/minimos existentes;
- datas sem tarifa;
- warnings;
- conflitos;
- opcoes selecionadas.

Limite atual do MVP: o preview possui persistencia e confirmacao, mas ainda nao
tem lock/idempotency forte contra concorrencia entre multiplos operadores.

## Prioridade de calculo

O calendario backend resolve `RateCalendarCell` nesta ordem:

1. Excecao manual (`rate_exceptions`).
2. Evento/feriado representado por temporada/evento ativo.
3. Temporada (`seasons`).
4. Aplicacao/template (`rate_applications` + `rate_templates`).
5. Sem tarifa.

Cada celula retorna `finalAmount`, `sourceType`, `sourceLabel`, `minNights`,
`restrictions`, `hasException`, `hasConflict` e `isMissingRate`.

## Copiar / Reaplicar

`CopyRatePeriodPayload` separa periodo de origem e destino e carrega:

- copiar tarifa;
- copiar minimo de noites;
- copiar restricoes;
- copiar pacote/feriado;
- preservar excecoes;
- substituir existentes;
- aplicar somente em datas vazias.

O backend gera preview antes da copia. Na confirmacao, ele cria uma
`rate_application` com `sourceType = copied_period` e replica restricoes quando
as flags de copia estiverem ativas.

Reativar uma tarifa antiga fica preparado via `rate_change_history` e
`rate_applications`, mas a UX de reativacao baseada em historico ainda deve ser
conectada em etapa futura.

## Tabelas backend

Migrations criadas:

- SQLite: `server/db/migrations/sqlite/006_rates_availability.sql`
- PostgreSQL: `server/db/migrations/postgres/005_rates_availability.sql`

Tabelas:

- `rate_templates`
- `rate_applications`
- `rate_application_room_types`
- `rate_application_rooms`
- `rate_weekday_prices`
- `seasons`
- `season_room_types`
- `season_rooms`
- `rate_restrictions`
- `rate_restriction_room_types`
- `rate_restriction_rooms`
- `rate_exceptions`
- `rate_calendar_overrides`
- `rate_previews`
- `rate_change_history`

Todas carregam escopo por `tenant_id`, `organization_id` e `property_id` quando
aplicavel. Entidades operacionais usam `deleted_at` para soft delete.

## Rotas API

Templates:

- `GET /api/properties/:propertyId/rate-templates`
- `POST /api/properties/:propertyId/rate-templates`
- `PATCH /api/properties/:propertyId/rate-templates/:templateId`
- `DELETE /api/properties/:propertyId/rate-templates/:templateId`

Temporadas:

- `GET /api/properties/:propertyId/seasons`
- `POST /api/properties/:propertyId/seasons`
- `PATCH /api/properties/:propertyId/seasons/:seasonId`
- `DELETE /api/properties/:propertyId/seasons/:seasonId`

Restricoes:

- `GET /api/properties/:propertyId/rate-restrictions`
- `POST /api/properties/:propertyId/rate-restrictions`
- `PATCH /api/properties/:propertyId/rate-restrictions/:restrictionId`
- `DELETE /api/properties/:propertyId/rate-restrictions/:restrictionId`

Excecoes:

- `GET /api/properties/:propertyId/rate-exceptions`
- `POST /api/properties/:propertyId/rate-exceptions`
- `PATCH /api/properties/:propertyId/rate-exceptions/:exceptionId`
- `DELETE /api/properties/:propertyId/rate-exceptions/:exceptionId`

Calendario, preview, aplicacao e historico:

- `GET /api/properties/:propertyId/rate-calendar`
- `POST /api/properties/:propertyId/rate-preview`
- `POST /api/properties/:propertyId/rate-applications`
- `POST /api/properties/:propertyId/rate-copy-period`
- `GET /api/properties/:propertyId/rate-history`

## RBAC e property access

Permissoes:

- `rates:read`
- `rates:write`
- `rates:delete`
- `rates:apply`
- `rates:history`

Mapa atual:

- `VIEWER`: `rates:read`
- `FRONT_DESK`: `rates:read`
- `MANAGER`: `rates:read`, `rates:write`, `rates:apply`
- `PROPERTY_ADMIN`: total
- `TENANT_OWNER`: total
- `SUPER_ADMIN_ROOMIX`: total, auditado

O backend nao aceita `tenant_id` ou `organization_id` do frontend. Esses campos
sempre saem do contexto autenticado e da propriedade validada. `room_type_id` e
`room_id` sao validados contra a mesma propriedade antes de gravar.

## Integracao frontend property-scoped

`src/services/ratesApiService.ts` carrega os dados por propriedade ativa usando:

- `GET /api/properties/:propertyId/rate-templates`
- `GET /api/properties/:propertyId/seasons`
- `GET /api/properties/:propertyId/rate-restrictions`
- `GET /api/properties/:propertyId/rate-exceptions`
- `GET /api/properties/:propertyId/rate-calendar`
- `GET /api/properties/:propertyId/rate-history`

Preview e confirmacao usam o backend quando a fonte carregada e `backend`:

- `POST /api/properties/:propertyId/rate-preview`
- `POST /api/properties/:propertyId/rate-applications`
- `POST /api/properties/:propertyId/rate-copy-period`

Ao trocar a propriedade ativa, a tela limpa o estado anterior e recarrega a
workspace da nova propriedade. O service nunca envia `tenantId` nem
`organizationId`; esses campos continuam exclusivos do contexto autenticado no
servidor.

Fallback local so e permitido para erro operacional ou indisponibilidade de API.
Erros `401`, `403`, `404` e `409` sobem para a UI sem fallback para nao esconder
permissao negada, propertyId manipulado, rota inexistente ou conflito. O mock de
fallback e diferente para Alpha e Beta para facilitar validacao visual de
isolamento.

Quando o backend retorna propriedade sem tarifas, a UI mostra estado vazio real
com CTAs operacionais, sem preencher automaticamente dados de outra propriedade.

## Audit e historico

As rotas de criacao, edicao, exclusao, preview, aplicacao e copia registram
audit log persistente sanitizado em `audit_logs`.

As mudancas operacionais tambem entram em `rate_change_history` com:

- ator;
- papel;
- periodo;
- escopo;
- resumo;
- metadata sanitizada.

Nunca registrar senha, token, cookie, authorization, session, secret ou payloads
sensiveis inteiros.

## Arquivos do contrato e backend

- `src/types/rates.ts`: modelos e payloads TypeScript.
- `src/services/ratesMockService.ts`: dados mockados da UI aprovada, escopados por propriedade.
- `src/services/ratesApiService.ts`: service frontend property-scoped com backend e fallback seguro.
- `server/db/ratesRepository.ts`: repository provider-aware SQLite/PostgreSQL.
- `server.ts`: rotas API protegidas.
- `scripts/db-seed.ts`: seed QA idempotente.
- `scripts/db-security-smoke.ts`: smoke SQLite ampliado.
- `scripts/db-postgres-readiness.ts`: readiness PostgreSQL ampliado.

## Ainda nao conectado a UI

A tela aprovada de Tarifas e Disponibilidade continua usando mock frontend. A
troca para backend deve acontecer em etapa propria, depois de validar:

1. comportamento visual sem regressao;
2. preview obrigatorio vindo do servidor;
3. aplicacao/copia usando `previewId`;
4. fallback seguro em erro de sessao/permissao.
