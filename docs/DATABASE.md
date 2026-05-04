# Roomix Persistent SaaS Foundation

Esta camada cria a base server-side para evolução da Roomix como SaaS multi-tenant. Ela não migra a UI atual nem remove os fluxos em `localStorage`; serve como fundação segura para os próximos módulos backend.

## Banco local/staging

A fundação usa SQLite via `node:sqlite`, disponível no Node 22, sem adicionar ORM nesta etapa.

Configuração padrão:

```bash
DATABASE_URL=file:./data/roomix.sqlite
```

`data/` é ignorado pelo Git. Não commitar bancos locais, dumps, backups ou `.env`.

Importante para Docker/staging: antes de ativar esta base como armazenamento real de produção, monte `./data` ou `/app/data` em um volume persistente. Sem volume, recriações de container podem descartar o arquivo SQLite. Nesta etapa a UI operacional ainda não depende desse banco.

Runtime mínimo: Node 22, porque a fundação usa `node:sqlite`.

PostgreSQL e o alvo recomendado para producao SaaS real. Veja `docs/POSTGRESQL.md` antes de conectar auth ou migrar modulos operacionais.

A fundacao entende `ROOMIX_DATABASE_PROVIDER=sqlite|postgres`.

- `sqlite`: abre o banco local via `node:sqlite`.
- `postgres`: usa o driver `pg`, migrations PostgreSQL separadas e conexao via `DATABASE_URL`.

PostgreSQL ja esta preparado para migrations, seed QA, readiness test e auth persistente. Os modulos operacionais ainda nao foram migrados para o banco.

## Estado atual de persistência

Com `DATABASE_URL=file:./data/roomix.sqlite`, o arquivo é criado relativo ao diretório de execução do processo:

- local: `./data/roomix.sqlite` dentro da pasta do projeto
- Docker: `/app/data/roomix.sqlite` dentro do container, se a camada de banco for chamada no runtime
- scripts na VPS fora do container: `STAGING_PATH/data/roomix.sqlite`, se executados diretamente no diretório do projeto

Se `DATABASE_URL` não estiver configurado, a fundação usa `file:./data/roomix.sqlite`.

Se `data/` for apagada, o banco SQLite local é apagado. Rodar migrations recria apenas o schema vazio; rodar seed recria somente os dados QA. Dados operacionais reais não devem depender desse arquivo sem backup/volume.

O deploy atual não roda migrations automaticamente e o bundle exclui `data/`, bancos locais e dumps. Isso evita commit/envio acidental de banco, mas também significa que staging não terá persistência de SQLite até que isso seja configurado de propósito.

## Trava de produção

Em `NODE_ENV=production`, a fundação não abre SQLite sem intenção explícita. Para staging com SQLite persistente, configure:

```bash
ROOMIX_DATABASE_MODE=sqlite_staging
DATABASE_URL=file:/app/data/roomix.sqlite
```

Isso ainda exige volume persistente no Docker. Para produção real, prefira PostgreSQL/banco gerenciado e uma camada de repositório compatível.

Modos aceitos para SQLite em produção:

- `sqlite_staging`: aceito somente para staging/QA com volume e backup
- `sqlite_production_acknowledged`: escape hatch explícito, não recomendado para SaaS real

Sem um desses modos, abrir SQLite em `NODE_ENV=production` falha de forma clara para evitar banco descartável acidental.

## Estratégia recomendada

### A. SQLite local/dev apenas

Vantagens:
- rápido para desenvolver
- sem serviço externo
- bom para migrations, seeds e testes de isolamento

Riscos:
- não representa concorrência real de PMS em produção
- backup/restore manual
- sem row-level security nativo como PostgreSQL

Use quando:
- estiver desenvolvendo a camada backend
- estiver rodando smoke tests e seeds QA locais

Não use quando:
- houver reservas reais, calendário real ou dados sensíveis de clientes

### B. SQLite em staging com volume persistente

Vantagens:
- simples para QA
- baixo custo operacional
- suficiente para validar auth persistente e fluxos pequenos antes de produção

Riscos:
- precisa volume Docker explícito
- precisa backup do volume
- concorrência limitada para calendário/reservas
- recriação sem volume apaga o banco

Use quando:
- staging ainda for controlado, com poucos usuários de QA
- houver volume persistente e backup

Não use quando:
- o staging começar a simular carga real, múltiplos usuários simultâneos ou operação hoteleira crítica

### C. PostgreSQL para produção SaaS real

Vantagens:
- melhor para multi-tenant real
- backups/restore gerenciados
- melhor concorrência para reservas/calendário
- compatível com row-level security
- melhor caminho para auditoria, financeiro e LGPD

Riscos:
- exige provisionamento e operação
- exige adapter/migrations compatíveis
- precisa estratégia de pool/conexões

Use quando:
- conectar auth real ao banco para produção
- migrar reservas, hóspedes, tarifas, financeiro ou documentos sensíveis

Impacto na Roomix:
- reduz risco de overbooking por concorrência
- melhora backup/restore
- permite controles fortes por tenant/property
- evita acoplamento definitivo a SQLite

## Decisao atual de banco/auth

Recomendação:

1. Desenvolvimento: continuar com SQLite local.
2. Staging: usar SQLite apenas se houver volume persistente e `ROOMIX_DATABASE_MODE=sqlite_staging`; caso contrário, manter como fundação/teste.
3. Producao: usar PostgreSQL/banco gerenciado antes de migrar modulos operacionais.

Auth persistente ja usa a camada provider/repository. SQLite continua valido para dev/test local; PostgreSQL e o caminho recomendado para staging/producao.

Nao conecte reservas, calendario, financeiro ou documentos sensiveis a SQLite descartavel. Para evitar retrabalho, qualquer modulo operacional futuro deve depender de interfaces/repositorios, nao de SQL espalhado.

## Migrations

Rodar:

```bash
npm run db:migrate
```

O comando escolhe o provider por `ROOMIX_DATABASE_PROVIDER` ou pelo formato de `DATABASE_URL`.

SQLite local:

```bash
ROOMIX_DATABASE_PROVIDER=sqlite
DATABASE_URL=file:./data/roomix.sqlite
npm run db:migrate
```

PostgreSQL staging/producao:

```bash
ROOMIX_DATABASE_PROVIDER=postgres
DATABASE_URL=postgresql://roomix_app:REDACTED@postgres-host:5432/roomix
npm run db:migrate
```

A migration inicial cria:

- `tenants`
- `organizations`
- `properties`
- `users`
- `user_property_access`
- `audit_logs`
- `auth_sessions`
- `feature_flags`
- `plans`
- `subscriptions`
- `schema_migrations`

Toda estrutura operacional sensível deve evoluir usando `tenant_id`, `organization_id`, `workspace_id` e/ou `property_id`, conforme o recurso.

## Seeds de QA

Rodar:

```bash
npm run db:seed
```

O seed tambem respeita o provider configurado. Em PostgreSQL ele cria os mesmos dados QA usando `ON CONFLICT`, sem duplicar tenant, propriedades, usuarios ou memberships.

O seed cria dados falsos:

- tenant `Roomix QA Tenant`
- organização `Roomix QA Account Group`
- propriedades `Roomix QA Alpha Hotel` e `Roomix QA Beta Inn`
- superadmin interno
- usuarios de teste de staging: `superadmin@roomix.test`, `maryna.qa@roomix.test`, `owner@roomix.test`, `reception@roomix.test`, `housekeeping@roomix.test`
- admin da propriedade Alpha
- recepção da propriedade Alpha sem acesso à Beta

Senhas não são salvas em texto puro. Para definir uma senha temporária conhecida no seed, gere um hash:

```bash
npm run auth:hash -- "senha-temporaria-forte"
```

Depois configure:

```bash
ROOMIX_SEED_DEFAULT_PASSWORD_HASH=scrypt:...
```

Se essa variável não existir, o seed grava hashes aleatórios bloqueados, sem senha conhecida.

## Auth persistente

Os endpoints `POST /api/auth/login`, `POST /api/auth/logout` e `GET /api/auth/me` usam `server/db/authRepository.ts`.

- login busca usuario ativo no banco e valida `password_hash`
- a API nunca retorna `password_hash`
- sessoes usam token opaco em cookie `HttpOnly`
- apenas o hash SHA-256 do token fica salvo em `auth_sessions`
- logout grava `revoked_at`
- `/me` rejeita sessao revogada ou expirada e retorna somente propriedades permitidas pelo banco
- guards de rota aplicam permissao e acesso a propriedade antes do handler

O fallback env/JWT permanece apenas para smoke tests legados em `security:test`; o runtime principal usa banco.

## Inventario operacional base

Esta camada tambem cria a primeira fatia operacional backend para propriedades, categorias/tipos de quarto e quartos/unidades.

Tabelas:

- `room_types`
- `rooms`

As tabelas carregam `tenant_id`, `organization_id` e `property_id`, com foreign keys e indices de escopo. Um quarto deve referenciar um tipo de quarto da mesma propriedade. `deleted_at` e usado para soft delete.

Rotas protegidas:

- `GET /api/properties`
- `GET /api/properties/:propertyId`
- `GET /api/properties/:propertyId/room-types`
- `POST /api/properties/:propertyId/room-types`
- `PATCH /api/properties/:propertyId/room-types/:roomTypeId`
- `DELETE /api/properties/:propertyId/room-types/:roomTypeId`
- `GET /api/properties/:propertyId/rooms`
- `POST /api/properties/:propertyId/rooms`
- `PATCH /api/properties/:propertyId/rooms/:roomId`
- `DELETE /api/properties/:propertyId/rooms/:roomId`

Permissoes:

- leitura: `inventory:read`
- criacao/edicao: `inventory:write`
- exclusao/soft delete: `inventory:delete`

As rotas usam sessao persistente, checam acesso a propriedade e ignoram `tenantId`/`organizationId` enviados pelo frontend. Criacao/edicao/exclusao registram audit log persistente sanitizado.

## Hospedes e reservas backend

Esta camada adiciona a base backend de hospedes e reservas, ainda sem migrar o calendario visual ou a UI operacional.

Tabelas:

- `guests`
- `reservations`

As duas tabelas carregam `tenant_id`, `organization_id` e `property_id`. Reservas tambem validam `guest_id`, `room_id` e `room_type_id` contra a mesma propriedade, evitando IDOR/BOLA por troca de IDs no payload.

Rotas protegidas:

- `GET /api/properties/:propertyId/guests`
- `POST /api/properties/:propertyId/guests`
- `GET /api/properties/:propertyId/guests/:guestId`
- `PATCH /api/properties/:propertyId/guests/:guestId`
- `DELETE /api/properties/:propertyId/guests/:guestId`
- `GET /api/properties/:propertyId/reservations`
- `POST /api/properties/:propertyId/reservations`
- `GET /api/properties/:propertyId/reservations/:reservationId`
- `PATCH /api/properties/:propertyId/reservations/:reservationId`
- `DELETE /api/properties/:propertyId/reservations/:reservationId`

Permissoes:

- hospedes: `guests:read`, `guests:write`, `guests:delete`
- reservas: `reservations:read`, `reservations:write`, `reservations:delete`

Regras aplicadas no backend:

- o frontend nao envia nem define `tenant_id` ou `organization_id`
- o usuario precisa ter acesso a `propertyId`
- hospede, quarto e tipo de quarto precisam pertencer a mesma propriedade
- `check_out_date` deve ser maior que `check_in_date`
- quartos inativos, bloqueados, em manutencao ou fora de operacao nao recebem novas reservas
- reservas ativas no mesmo quarto nao podem ter periodo sobreposto
- reservas `cancelled`, `no_show` e `checked_out` nao bloqueiam disponibilidade futura
- delete usa soft delete e remove o item das listagens

Audit log persistente:

- cria/edita/remove hospede
- cria/edita/remove reserva
- bloqueia tentativa de conflito/overbooking
- bloqueia tentativa sem permissao ou fora do escopo via middleware

Documentos de hospedes nao sao expostos completos nas respostas. O campo `document_number` fica persistido para a fundacao futura, mas a API retorna apenas `documentNumberMasked`.

## Tarifas e disponibilidade backend

Esta camada adiciona o backend real de Tarifas e Disponibilidade, baseado no contrato em `docs/RATES_DATA_CONTRACT.md`.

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

Rotas protegidas:

- `GET /api/properties/:propertyId/rate-templates`
- `POST /api/properties/:propertyId/rate-templates`
- `PATCH /api/properties/:propertyId/rate-templates/:templateId`
- `DELETE /api/properties/:propertyId/rate-templates/:templateId`
- `GET /api/properties/:propertyId/seasons`
- `POST /api/properties/:propertyId/seasons`
- `PATCH /api/properties/:propertyId/seasons/:seasonId`
- `DELETE /api/properties/:propertyId/seasons/:seasonId`
- `GET /api/properties/:propertyId/rate-restrictions`
- `POST /api/properties/:propertyId/rate-restrictions`
- `PATCH /api/properties/:propertyId/rate-restrictions/:restrictionId`
- `DELETE /api/properties/:propertyId/rate-restrictions/:restrictionId`
- `GET /api/properties/:propertyId/rate-exceptions`
- `POST /api/properties/:propertyId/rate-exceptions`
- `PATCH /api/properties/:propertyId/rate-exceptions/:exceptionId`
- `DELETE /api/properties/:propertyId/rate-exceptions/:exceptionId`
- `GET /api/properties/:propertyId/rate-calendar`
- `POST /api/properties/:propertyId/rate-preview`
- `POST /api/properties/:propertyId/rate-applications`
- `POST /api/properties/:propertyId/rate-copy-period`
- `GET /api/properties/:propertyId/rate-history`

Permissoes:

- `rates:read`
- `rates:write`
- `rates:delete`
- `rates:apply`
- `rates:history`

Regras aplicadas no backend:

- o frontend nao envia nem define `tenant_id` ou `organization_id`
- o usuario precisa ter acesso a `propertyId`
- `room_type_id` e `room_id` precisam pertencer a mesma propriedade
- aplicacao em massa exige preview previo em `rate_previews`
- `rate_weekday_prices` suporta valores por dia da semana
- `rate_exceptions` tem prioridade sobre temporada e aplicacao/template
- `rate_restrictions` modela minimos, stop sell, chegada/saida fechadas, pacote e feriado
- `rate_change_history` registra resumo operacional de preview/aplicacao/copia

Prioridade de calculo do calendario:

1. excecao manual
2. evento/feriado representado por temporada/evento ativo
3. temporada
4. aplicacao/template
5. sem tarifa

Audit log persistente:

- cria/edita/remove template
- cria/edita/remove temporada
- cria/edita/remove restricao
- cria/edita/remove excecao
- gera preview
- aplica tarifa
- copia/reaplica periodo
- bloqueia tentativa sem permissao ou fora do escopo via middleware

## Isolamento tenant/property

O backend nunca deve confiar em `tenantId`, `organizationId`, `workspaceId`, `propertyId`, `role` ou `permissions` enviados livremente pelo frontend.

Use os helpers em `server/db/tenantRepository.ts`:

- `getAllowedPropertyIdsForUser`
- `assertUserPropertyAccess`
- `getScopedPersistentPropertyContext`
- `resolveAllowedProperties`
- `recordPersistentAuditLog`

Regra obrigatória:

```ts
// errado
SELECT * FROM reservations WHERE id = ?

// correto
SELECT * FROM reservations WHERE id = ? AND property_id IN (...)
```

Toda query sensível deve validar o contexto autenticado do usuário antes de acessar ou alterar dados.

## Audit log persistente

`recordPersistentAuditLog` grava eventos sanitizados em `audit_logs`.

Nunca registrar:

- senhas
- tokens
- cookies
- authorization headers
- secrets
- documentos completos
- CPF/CNPJ/RG completos
- payloads sensíveis inteiros

Metadados passam por sanitização antes de persistir.

## Testes

Rodar:

```bash
npm run db:test
npm run security:test
npm run db:postgres:test
```

`db:test` valida:

- usuário da propriedade Alpha não acessa Beta
- usuário sem permissão recebe bloqueio
- `propertyId` manipulado não concede acesso
- contexto persistente resolve tenant/organization/workspace/property corretos
- login persistente valida hash correto e rejeita senha errada/usuario inativo
- sessoes persistentes aceitam, revogam e expiram corretamente
- `/me` persistente retorna somente propriedades permitidas
- propriedades, tipos de quarto e quartos ficam isolados por propriedade
- quarto nao pode usar tipo de quarto de outra propriedade
- soft delete de tipo de quarto remove da listagem os quartos vinculados
- tarifas, temporadas, restricoes, excecoes, preview, aplicacao e historico ficam isolados por propriedade
- aplicacao de tarifa exige preview server-side
- excecao manual tem prioridade sobre temporada/template no calendario de tarifas
- audit log não persiste senha/token/cookie/documento completo

`security:test` valida os helpers legados de auth/RBAC, rate limit, upload e auditoria que continuam como cobertura de compatibilidade.

`db:postgres:test` pula com mensagem clara quando `ROOMIX_DATABASE_PROVIDER` nao e `postgres`. Quando PostgreSQL esta configurado, valida conexao, migrations, seed idempotente, foreign keys, isolamento de propriedade, JSONB de audit log, auth persistente, revogacao em `auth_sessions`, inventario, hospedes, reservas, tarifas, preview obrigatorio, aplicacao de tarifa e conflito basico de datas.

## O que ainda continua mock/localStorage

Nesta etapa, a UI de `Property Settings > Inventory > Room Types/Rooms` ja tenta usar as rotas backend de inventario primeiro. O fallback localStorage permanece temporariamente para desenvolvimento quando a API estiver indisponivel. Em erro `401/403`, a UI nao usa fallback para evitar mascarar falha de sessao/permissao.

Os demais módulos operacionais continuam no frontend/localStorage:

- calendario visual e fluxo operacional completo de reservas na UI
- UI completa de hospedes
- UI de tarifas e historico visual, que ainda consome mock frontend aprovado
- inventário/POS
- integrações/Wubook/Romix Channel mockadas
- relatórios e dashboard
- billing real
- FNRH/compliance real
- WhatsApp/e-mail real
- Booking Engine real

Esses módulos devem ser migrados em camadas futuras para repositórios backend usando os mesmos helpers de contexto.

## Próxima evolução recomendada

1. Provisionar PostgreSQL persistente em staging/producao antes de dados reais.
2. Remover o fallback localStorage de Room Types/Rooms depois de validar staging com usuarios reais de QA.
3. Conectar a UI de hospedes/reservas as novas rotas backend com fallback seguro.
4. Migrar o calendario visual para consumir reservas backend sem alterar o mapa operacional sem smoke.
5. Migrar tarifas e disponibilidade.
6. Ampliar auditoria persistente para cada rota sensivel migrada.
7. Avaliar PostgreSQL com row-level security para producao.
