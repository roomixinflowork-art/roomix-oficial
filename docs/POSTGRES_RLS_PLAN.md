# PostgreSQL RLS Plan

Status: Fase 5 - teste local de roles separadas

Data: 2026-05-21

Escopo: Roomix SaaS principal

Este documento orienta uma implementacao futura de Row Level Security (RLS) e
isolamento reforcado no PostgreSQL da Roomix. Ele nao cria migration, nao aplica
RLS, nao altera banco remoto, nao altera roles de banco e nao substitui os
guards atuais do backend.

## Resumo executivo

RLS deve ser tratado como uma segunda camada de protecao para o modelo
multi-tenant da Roomix. A fonte primaria de autorizacao continua sendo o backend:
sessao autenticada, roles, propriedades permitidas e guards como
`requireDbPropertyAccess`.

A auditoria read-only mostrou que a Roomix ja tem isolamento forte em nivel de
aplicacao, mas ainda nao tem RLS ativo no banco. Isso deixa uma classe de risco:
uma query futura, script, worker ou relatorio pode esquecer o escopo por
propriedade e acessar linhas de outro tenant se passar pelos guards errados.

A recomendacao e implementar por fases:

1. Documentar o plano e criterios de aceite.
2. Criar helper de contexto de banco sem policies.
3. Testar shadow mode somente em PostgreSQL local.
4. Aplicar RLS parcial em tabelas simples.
5. Levar para staging atras de feature flag e rollback testado.
6. Expandir gradualmente para dominios sensiveis.

RLS nao deve ser ativado agora. Ativar em massa sem preparo pode quebrar login,
superadmin, seeds, smokes, scripts operacionais, workers e outboxes.

## Estado atual

Achados da auditoria read-only:

- O app tem isolamento por aplicacao com sessao, roles, tenant, organizacao,
  propriedade e guards no backend.
- O schema local PostgreSQL auditado tinha 56 tabelas.
- 51 tabelas tinham algum escopo direto ou indireto por `tenant_id`,
  `organization_id`, `property_id`, `user_id`, `reservation_id`, `room_id` ou
  `room_type_id`.
- Nenhuma tabela auditada tinha RLS ou policies ativas.
- O app usa pool unico de banco via connection string de runtime.
- O repo nao tinha helper para setar contexto por request no PostgreSQL.
- Nao foram encontrados usos atuais de contexto de banco como variaveis
  `app.current_*`.
- Se a role runtime do app for dona das tabelas, ela pode contornar RLS, a menos
  que haja separacao de roles e/ou uso deliberado de `FORCE ROW LEVEL SECURITY`.

Controles atuais que devem permanecer:

- `requireDbPropertyAccess` e demais guards de rota.
- `assertUserPropertyAccess` e verificacoes de repository.
- Scoping por `property_id`, `organization_id` e `tenant_id`.
- Smokes de isolamento entre propriedades.
- `agent:security:gate` para mudancas que tocam dados sensiveis.

## Por que RLS e importante

RLS reduz o impacto de erro humano no backend e cria defesa em profundidade. Em
um SaaS multi-tenant, o banco compartilhado precisa ajudar a impedir vazamento
entre propriedades, organizacoes e tenants.

Beneficios esperados:

- Bloquear leitura acidental de linhas fora do escopo autorizado.
- Bloquear inserts/updates com `property_id` ou `organization_id` indevido.
- Proteger scripts, relatorios e workers contra queries sem filtro.
- Dar uma prova auditavel de isolamento no nivel do banco.
- Criar base para roles futuras de leitura, relatorio e suporte.

RLS nao e substituto para autorizacao no backend. Ele e uma camada adicional que
deve concordar com os guards existentes.

## Por que nao ativar agora

Nao ativar RLS nesta fase por estes riscos:

- Nao existe helper de contexto de banco por request/transaction.
- O app usa pool unico; conexoes reaproveitadas podem carregar contexto errado
  se a implementacao futura nao usar escopo transacional.
- Superadmin tem fluxos diferentes de owner/manager/viewer e precisa de policy
  explicita, nao bypass implicito.
- Scripts, seeds e smokes podem rodar sem contexto de seguranca.
- Workers e outboxes precisam de service context proprio.
- Tabelas de join e tabelas indiretas nem sempre carregam `property_id`
  diretamente.
- Algumas tabelas misturam dados de plataforma, autenticacao e tenant.
- RLS sem policy aplicavel vira default-deny e pode apagar visibilidade
  operacional do app.
- Uma role runtime dona das tabelas pode bypassar RLS se a estrategia de roles
  nao for corrigida.

## Classificacao de tabelas por onda

As ondas abaixo sao proposta de implementacao futura. A ordem privilegia
tabelas mais simples, com escopo claro por propriedade, antes de dominios com
efeitos colaterais, webhooks, logs e pagamentos.

### Onda 1 - inventario e reservas essenciais

Candidatas para shadow mode local primeiro:

- `room_types`
- `rooms`
- `room_beds`
- `guests`
- `reservations`
- `housekeeping_tasks`

Motivo: sao entidades centrais da operacao, com relacao direta com propriedade,
quarto, reserva ou hospede. Tambem sao boas para validar se owner A nao enxerga
propriedade B, se viewer continua limitado e se superadmin funciona com policy
explicita.

### Onda 2 - tarifas e disponibilidade

Candidatas depois que a Onda 1 estiver estavel:

- `rate_templates`
- `rate_applications`
- `rate_restrictions`
- `rate_exceptions`
- `rate_calendar_overrides`
- `seasons`

Motivo: tarifas dependem de calendario operacional, quartos, room types e
restricoes. RLS aqui so deve entrar depois de contratos estabilizados e smokes
que comparem Mapa, Tarifas e workspace de tarifas.

### Onda 3 - dominios sensiveis e assincronos

Candidatas somente apos desenho proprio:

- `billing_invoices`
- `payment_gateway_connections`
- `payment_records`
- `fnrh_property_settings`
- `fnrh_reservation_status`
- `fnrh_submission_logs`
- `communication_*`
- `channel_manager_outbox_events`
- `commercial_requests`
- `audit_logs`

Motivo: estes dominios envolvem dados financeiros, documentos, automacao,
mensageria, integracoes, auditoria ou operacoes assincronas. Eles precisam de
policies e service roles mais especificas.

## Tabelas que precisam ajuste antes

Estas tabelas precisam de desenho adicional antes de receber RLS:

- `booking_engine_settings`
- `rate_application_room_types`
- `rate_application_rooms`
- `season_room_types`
- `season_rooms`
- `rate_restriction_room_types`
- `rate_restriction_rooms`
- `rate_weekday_prices`
- `payment_webhook_events`
- `users`
- `auth_sessions`
- `auth_mfa_challenges`
- `feature_flags`
- `subscriptions`

Principais motivos:

- Algumas sao joins sem `property_id` direto.
- Algumas dependem de escopo por entidade relacionada.
- Algumas misturam identidade, sessao ou autenticacao central.
- Algumas podem ser consultadas antes de haver propriedade ativa.
- Algumas podem precisar de escopo por tenant, organizacao ou plano, nao apenas
  propriedade.
- Algumas recebem eventos externos e precisam de idempotencia e validacao antes
  do contexto de usuario existir.

Antes de policies, cada uma deve ter:

- Dono funcional.
- Escopo canonico documentado.
- Queries atuais mapeadas.
- Teste de cross-tenant negativo.
- Plano para insert/update com `WITH CHECK` equivalente.

## Nao aplicar RLS agora

Nao aplicar RLS nesta fase, nem nas primeiras ondas, em:

- `schema_migrations`
- `plans`
- `tenants`
- `auth_login_throttles`
- Auth central antes do desenho de identidade estar separado.
- Workers, outbox e webhooks ate haver service context proprio.
- Relatorios de plataforma ate haver role de relatorio e policy dedicada.

Motivos:

- `schema_migrations` e metadado operacional do banco.
- `plans` e catalogo de plataforma.
- `tenants` exige desenho especial para bootstrap, superadmin e suporte.
- `auth_login_throttles` atua antes de uma sessao autenticada.
- Auth central precisa funcionar em login, recovery e MFA antes de haver
  propriedade ativa.
- Workers e webhooks podem operar em nome do sistema, nao de usuario logado.

## Estrategia de DB context

A implementacao futura deve introduzir um helper conceitual:

```text
withDbContext(context, fn)
```

Responsabilidades do helper:

- Abrir client ou transaction dedicada.
- Setar variaveis de contexto de forma local a transacao.
- Executar a operacao dentro do mesmo client/transaction.
- Limpar contexto ao final por encerramento transacional.
- Nunca aceitar tenant, organizacao ou propriedade vindos do frontend como fonte
  de autoridade.
- Derivar contexto apenas da sessao autenticada e dos guards do backend.

Variaveis propostas:

- `app.current_tenant_id`
- `app.current_organization_id`
- `app.current_property_ids`
- `app.current_user_id`
- `app.security_role`
- `app.is_superadmin`

Regras de seguranca:

- `property_ids` deve vir do backend, nao de payload cliente.
- `is_superadmin` deve vir de role autenticada e auditavel.
- Contexto sem propriedade deve ser permitido apenas para rotas de plataforma,
  login, bootstrap ou fluxos explicitamente desenhados.
- Conexoes do pool nao podem manter contexto fora da transacao.
- Testes devem provar que uma query sem contexto falha ou retorna vazio
  conforme a policy desenhada.

## Politicas propostas em nivel conceitual

Estas regras sao conceituais e nao sao migration pronta.

Padroes para tabelas property-scoped:

- Leitura permitida quando a linha pertence a uma das propriedades autorizadas
  no contexto do backend.
- Escrita permitida somente quando a nova linha continua dentro das
  propriedades autorizadas.
- Alteracoes de `property_id`, `tenant_id` ou `organization_id` devem ser
  bloqueadas, exceto em fluxo administrativo explicitamente auditado.

Padroes para tabelas organization-scoped:

- Leitura e escrita restritas a organizacao atual.
- Superadmin deve ter regra explicita e auditavel, nao depender de dono da
  tabela ou bypass implicito.

Padroes para tabelas tenant-scoped:

- Linha deve pertencer ao tenant atual.
- Operacoes cross-tenant so por role administrativa dedicada e com audit log.

Padroes para inserts/updates:

- A condicao de visibilidade e a condicao de gravacao precisam ser avaliadas.
- Inserts com escopo divergente devem falhar.
- Updates que moveriam uma linha para outro tenant, organizacao ou propriedade
  devem falhar.

Padroes para scripts e workers:

- Scripts administrativos usam role ou contexto de manutencao com escopo
  deliberado.
- Workers usam service context por propriedade, tenant ou job.
- Rotinas globais exigem role separada, trilha de auditoria e checklist.

## Estrategia de roles de banco

RLS so ganha valor real se a estrategia de roles evitar bypass acidental.

Roles futuras recomendadas:

- Migration owner: cria/altera schema e policies; nao usada pelo runtime web.
- Runtime app role: usada pelo servidor web; nao deve ser dona das tabelas.
- Service worker role: usada por workers/outboxes com contexto proprio.
- Read-only/report role futura: usada para relatorios controlados.
- Break-glass/admin role: uso manual, auditado, com procedimento de incidente.

Pontos criticos:

- Dono de tabela normalmente nao sofre RLS.
- Superusers e roles com bypass de RLS contornam policies.
- Pode ser necessario forcar RLS para o owner ou separar owner e runtime.
- Migrations devem ser executadas por role apropriada, nao pela mesma role
  runtime do app.
- Qualquer role com bypass precisa de justificativa, controle de acesso e
  registro operacional.

## Riscos para superadmin

Superadmin nao deve depender de comportamento acidental do banco.

Riscos:

- Policy muito restrita pode impedir suporte e operacao da plataforma.
- Policy ampla demais pode vazar dados cross-tenant sem auditoria.
- Superadmin tenant-bound e superadmin platform-wide podem ter escopos
  diferentes.
- Dashboards, relatorios e telas de suporte podem consultar propriedades sem
  propriedade ativa.
- Seeds e contas QA podem ser confundidas com superadmin real.

Mitigacoes:

- Definir escopo exato de superadmin antes da primeira policy.
- Criar testes para superadmin tenant-bound e, se existir, platform-wide.
- Exigir audit log para acesso administrativo sensivel.
- Evitar usar bypass de banco como mecanismo normal de produto.
- Ter recovery documentado antes de staging.

## Riscos para scripts, smokes e workers

RLS pode quebrar codigo que hoje acessa o banco diretamente.

Superficies a revisar:

- Seeds e resets de QA.
- Smokes de tenant isolation.
- Smokes de rates, billing, FNRH, communication e agents.
- Workers de comunicacao.
- Workers/outboxes de Channel Manager.
- Webhooks de pagamento.
- Jobs de auditoria e manutencao.
- Scripts de backup/restore validate.

Mitigacoes:

- Cada script deve declarar se e app-context, service-context ou admin-context.
- Scripts sem contexto devem falhar de forma esperada nos testes RLS.
- Workers devem receber contexto minimo por job, nao por parametro livre do
  frontend.
- Backup/restore deve ter runbook proprio para nao omitir linhas por RLS.
- Smokes devem validar tanto sucesso no escopo quanto negacao fora do escopo.

## Shadow mode local

Fase experimental recomendada:

- Usar somente PostgreSQL local em `5433`.
- Nao aplicar em banco remoto.
- Nao aplicar em staging.
- Criar migration experimental local ou arquivo de laboratorio claramente
  marcado como nao-producao.
- Comecar com 2 ou 3 tabelas simples da Onda 1.
- Validar que owner A nao le propriedade B.
- Validar que sem contexto a consulta falha ou retorna vazio.
- Validar que viewer continua limitado.
- Validar que superadmin tem caminho explicito.
- Validar worker com service context.
- Validar rollback no mesmo ambiente local.

Criterios de saida do shadow mode:

- Smokes passam com e sem RLS conforme esperado.
- `pg_policies` mostra somente policies esperadas.
- Logs nao contem dados sensiveis.
- Queries mais usadas nao sofrem regressao relevante.
- Rollback foi executado e validado localmente.

## Estrategia de testes

Testes obrigatorios antes de qualquer staging:

- `db:postgres:test` com cenario shadow RLS local.
- `security:test`.
- Smokes de tenant isolation.
- Smokes de inventory/reservations para Onda 1.
- Smokes de rates antes da Onda 2.
- Scripts sem contexto falham de forma controlada.
- Workers com service context continuam operando.
- `pg_policies` auditavel por tabela.
- Rollback testado.

Casos minimos:

- Owner da propriedade A nao le dados da propriedade B.
- Manager da propriedade A nao escreve em B.
- Viewer nao ganha permissao nova.
- Superadmin acessa somente o escopo definido.
- Insert com `property_id` indevido falha.
- Update que troca escopo falha.
- Sem contexto nao retorna dados tenant-scoped.
- Service worker so processa job dentro do contexto declarado.
- Auth/login continuam funcionando.

## Estrategia de rollback

Rollback deve ser planejado antes de staging.

Principios:

- Nao aplicar RLS em massa.
- Uma migration por onda pequena.
- Cada migration com caminho reversivel.
- Feature flag para ativar uso do helper/contexto antes das policies.
- Checklist antes/depois por tabela.
- Health checks e smokes imediatamente apos aplicar.
- Plano para desabilitar RLS por tabela se necessario.
- Plano para remover policies de forma controlada se necessario.
- Nenhum rollback deve apagar dados.

Checklist pre-staging:

- Backup/restore drill validado.
- Roles de banco revisadas.
- Helper de contexto em producao sem policy por pelo menos um ciclo de teste.
- Queries criticas mapeadas.
- Smokes de isolamento passando.
- Plano de reversao aprovado.

## Roadmap por fases

Fase 0 - Auditoria read-only: concluida.

- Schema local auditado.
- 56 tabelas revisadas.
- 0 policies/RLS ativos.
- Pool unico e ausencia de DB context confirmados.

Fase 1 - Documento RLS: esta tarefa.

- Criar plano tecnico.
- Classificar tabelas por onda.
- Documentar riscos, roles, shadow mode, testes e rollback.

Fase 2 - DB context helper sem policies.

- Implementar `withDbContext(context, fn)`.
- Manter a integracao fora das rotas/repositories ate haver shadow mode local.
- Testar que contexto e transacional e nao vaza no pool.
- Status em 2026-05-21: helper e smoke planejados para setar apenas variaveis
  `app.current_*` com escopo de transacao. Nenhuma policy ou RLS deve ser
  aplicada nesta fase.

Fase 3 - Shadow mode local em inventario/reservas.

- Criar experimento local para 2 ou 3 tabelas da Onda 1.
- Rodar smokes de owner, viewer, superadmin e sem contexto.
- Status em 2026-05-22: smoke experimental local criado em
  `scripts/rls-shadow-smoke.ts`, acionado por `npm run rls:shadow:test`.
  O smoke deve recusar Railway/production, exigir PostgreSQL local `5433` e
  `ROOMIX_RLS_SHADOW_CONFIRM=true`, instalar policies temporarias em
  `room_types`, `rooms` e `room_beds`, provar isolamento/`WITH CHECK` e
  executar rollback ao final. Essa fase nao cria migration oficial e nao deve
  ser aplicada em staging.
- Resultado local: property A nao viu B, sem contexto viu 0, `WITH CHECK`
  bloqueou insert/update fora de escopo, superadmin/worker dependeram de policy
  explicita e o rollback removeu policies, RLS, FORCE RLS, dados e role
  temporaria.

Fase 4 - Revisao e desenho de roles de banco.

- Status em 2026-05-22: esta secao documenta o desenho de roles antes de
  qualquer migration ou policy oficial.
- Nao executar SQL remoto, nao alterar `DATABASE_URL` e nao criar role no
  Railway nesta fase.

Fase 5 - Teste local de roles separadas.

- Criar smoke local-only para roles `roomix_migration_admin_local`,
  `roomix_app_runtime_local` e `roomix_worker_runtime_local`.
- Provar grants sem tocar Railway, sem trocar `DATABASE_URL` remoto e sem RLS
  real.
- Status em 2026-05-22: smoke local criado em `scripts/db-roles-smoke.ts`, acionado por
  `npm run db:roles:test`, exigindo PostgreSQL local `5433` e
  `ROOMIX_DB_ROLES_CONFIRM=true`.
- Resultado local inicial: migration role conseguiu DDL em tabela-probe,
  runtime role conseguiu queries/DML de app e falhou em DDL, worker role acessou
  apenas tabelas operacionais esperadas, runtime role participou de uma
  policy-probe RLS sem bypass, runtime role leu mas nao escreveu em
  `schema_migrations` e o cleanup removeu roles/objetos temporarios.

Fase 6 - RLS parcial local.

- Expandir para Onda 1 completa em PostgreSQL local.
- Medir regressao de queries principais.
- Testar rollback.

Fase 7 - Staging com feature flag.

- Aplicar somente depois de aprovacao manual.
- Comecar por poucas tabelas.
- Monitorar logs, 401/403/5xx e smokes.

Fase 8 - Expansao gradual.

- Onda 2 depois de Tarifas/Mapa estarem cobertos por smokes fortes.
- Onda 3 somente com desenho especifico para billing, FNRH, comunicacao,
  Channel Manager, webhooks e audit logs.

Fase 9 - Producao real.

- Aplicar apos restore drill, rollback testado, roles separadas, observabilidade
  e aprovacao manual.
- Manter app-level guards como camada primaria.

## Fase 4 - desenho detalhado de roles de banco

### Diagnostico atual - Railway staging/piloto

Auditoria sanitizada em 2026-05-22 via Railway CLI, sem imprimir senhas ou
connection strings completas:

- Projeto Railway vinculado: `triumphant-quietude`.
- Ambiente Railway: `production`, usado operacionalmente como staging/piloto
  controlado.
- Servico app: `roomix-oficial`.
- `roomix-oficial` usa `ROOMIX_DATABASE_PROVIDER=postgres`.
- `roomix-oficial` usa `DATABASE_URL` apontando para:
  - usuario: `postgres`;
  - host interno: `postgres.railway.internal`;
  - database: `railway`;
  - porta: `5432`.
- O servico `Postgres` expoe o mesmo host interno `postgres.railway.internal`.
- O servico `Postgres-JM-Z` expoe outro host interno
  `postgres-jm-z.railway.internal`; portanto, pelos metadados atuais, nao e o
  banco que o app `roomix-oficial` usa.
- O `railway.json` executa `npm run db:migrate && npm run start` no mesmo
  processo de deploy/start. Hoje migrations e runtime usam a mesma connection
  string.

Pontos nao verificados nesta fase porque exigiriam SQL contra o banco remoto:

- Se a role `postgres` no Railway e dona das tabelas.
- Se a role `postgres` tem `SUPERUSER`.
- Se a role `postgres` tem `BYPASSRLS`.
- Se existe role adicional ja criada manualmente.

Como criterio de seguranca, tratar a role atual `postgres` como admin ampla ate
prova read-only em contrario. O achado local da Fase 3 reforca esse risco: o
ambiente local usava uma role dona/superuser com bypass, e o smoke precisou de
uma role temporaria `NOSUPERUSER NOBYPASSRLS` com `SET LOCAL ROLE` para provar
RLS de verdade.

### Riscos do modelo atual

- Migrations e queries runtime compartilham a mesma credencial.
- Se a credencial runtime for dona das tabelas, RLS pode ser contornado sem
  `FORCE ROW LEVEL SECURITY`.
- Se a credencial runtime for superuser ou tiver `BYPASSRLS`, RLS nao protege
  as queries normais.
- O app runtime possivelmente tem DDL demais para uma aplicacao web.
- Um bug em repository, worker, script ou endpoint poderia executar operacao
  alem do necessario se a role permitir.
- Rollback de RLS fica mais arriscado se a mesma URL precisar migrar schema e
  servir trafego ao mesmo tempo.

### Desenho recomendado

Criar roles separadas por finalidade, primeiro em banco local/isolado:

| Role proposta | Uso | Login | Dono de tabelas | RLS | DDL |
| --- | --- | --- | --- | --- | --- |
| `roomix_migration_admin` | migrations/deploy controlado | sim | pode possuir ou alterar objetos | pode gerenciar policies | sim |
| `roomix_app_runtime` | servidor web Roomix | sim | nao | `NOSUPERUSER NOBYPASSRLS` | nao |
| `roomix_worker_runtime` | jobs/outbox/webhooks internos | sim | nao | `NOSUPERUSER NOBYPASSRLS`, contexto `worker` explicito | nao |
| `roomix_report_readonly` | relatorios/BI futuro | sim ou sob demanda | nao | `NOSUPERUSER NOBYPASSRLS` | nao |
| `roomix_runtime_grants` | grupo NOLOGIN para grants comuns | nao | nao | sem bypass | nao |

Principios:

- A role runtime do app nunca deve ser dona das tabelas.
- A role runtime do app nao deve ter `SUPERUSER`, `BYPASSRLS`, `CREATEDB`,
  `CREATEROLE`, `REPLICATION`, `CREATE` no schema `public`, nem permissao de
  `ALTER`, `DROP` ou `TRUNCATE`.
- A role migration/admin deve ser usada apenas no passo de migration, nunca no
  servidor HTTP.
- Worker/service role tambem deve passar por RLS; acessos globais precisam de
  `context_kind='worker'` e policies explicitas.
- Read-only/report role futura deve comecar sem acesso a dados sensiveis e sem
  PII sempre que possivel.

### Privilegios iniciais por role

`roomix_migration_admin`:

- Conectar no database Roomix.
- `USAGE` e `CREATE` no schema `public`.
- Criar/alterar/dropar tabelas, indices, constraints, policies e migrations.
- Administrar ownership de objetos conforme estrategia escolhida.
- Nao usado pelo app runtime.

`roomix_app_runtime`:

- `CONNECT` no database Roomix.
- `USAGE` no schema `public`.
- `USAGE, SELECT` em sequences necessarias.
- `SELECT`, `INSERT`, `UPDATE`, `DELETE` apenas nas tabelas que o app precisa.
- Sem `CREATE` no schema.
- Sem ownership de tabelas.
- Sem grants administrativos.

`roomix_worker_runtime`:

- Mesmo baseline de runtime, mas com grants restritos aos dominios de jobs:
  outbox, comunicacao, Channel Manager interno, billing interno, FNRH sandbox e
  logs operacionais conforme desenho especifico.
- Policies devem exigir contexto service/worker explicito. Nao usar bypass
  implicito para facilitar jobs.

`roomix_report_readonly` futura:

- `CONNECT`, `USAGE`, `SELECT` em views/tabelas aprovadas.
- Preferir views sanitizadas e agregadas.
- Sem `INSERT`, `UPDATE`, `DELETE`.
- Sem acesso direto a payloads FNRH, documentos, tokens, webhooks, cartao ou
  segredos.

### Variaveis de ambiente propostas

Objetivo: separar credencial de migration da credencial de runtime sem expor
valores em logs ou docs.

- `DATABASE_URL`: manter como URL runtime do app, apontando para
  `roomix_app_runtime`.
- `DATABASE_URL_MIGRATION`: URL de migration/admin usada somente por
  `npm run db:migrate`.
- `DATABASE_URL_WORKER`: opcional, se workers forem separados do processo HTTP.
- `ROOMIX_DATABASE_PROVIDER=postgres`: permanece.
- `ROOMIX_DATABASE_POOL_MAX`, `ROOMIX_DATABASE_IDLE_TIMEOUT_MS` e
  `ROOMIX_DATABASE_CONNECTION_TIMEOUT_MS`: continuam sem relacao direta com
  privilegios.

Alternativa de menor mudanca para rollout:

- Introduzir primeiro `DATABASE_URL_MIGRATION`.
- Ajustar `db:migrate` para preferir `DATABASE_URL_MIGRATION` quando presente.
- Manter `DATABASE_URL` como runtime.
- Nao alterar endpoints nem repositories nessa etapa.

### Fluxo de migration vs runtime

Fluxo futuro recomendado:

1. Build da app sem tocar banco.
2. Step de migration usa `DATABASE_URL_MIGRATION`.
3. `db:migrate` roda com role admin/migration e aplica DDL.
4. App inicia com `DATABASE_URL` runtime.
5. Runtime abre pool apenas com `roomix_app_runtime`.
6. Requests usam `withDbContext` antes de queries protegidas por RLS.
7. Workers usam `DATABASE_URL_WORKER` ou contexto worker explicito, conforme
   decisao operacional.

O modelo atual em `railway.json` ainda mistura migration e start no mesmo
comando. Antes de staging com RLS, o deploy deve ser redesenhado para garantir
que o processo HTTP nao herde a credencial de migration/admin.

### Plano local de teste

Fase local antes de qualquer Railway:

1. Criar roles locais equivalentes em PostgreSQL 5433.
2. Migrar schema com `roomix_migration_admin`.
3. Rodar app/smokes com `roomix_app_runtime`.
4. Confirmar que `roomix_app_runtime` nao e dona das tabelas.
5. Confirmar que `roomix_app_runtime` nao tem `SUPERUSER` nem `BYPASSRLS`.
6. Rodar:
   - `npm run db:postgres:test`;
   - `npm run db:context:test`;
   - `npm run rls:shadow:test`;
   - `npm run security:test`;
   - smokes de owner A contra propriedade B.
7. Confirmar que migration falha com runtime role quando tenta DDL.
8. Confirmar que runtime falha sem grants necessarios e documentar grants
   minimos ate o app passar.

### Plano staging futuro

Somente apos teste local:

1. Criar backup/restore point antes de qualquer role change.
2. Criar roles no Railway manualmente ou por script aprovado, sem imprimir
   senhas.
3. Conceder grants minimos para `roomix_app_runtime`.
4. Configurar `DATABASE_URL_MIGRATION` no app service, sem deploy automatico se
   a ferramenta permitir.
5. Trocar `DATABASE_URL` para a runtime role em janela controlada.
6. Deployar com health check e smokes:
   - `/api/health`;
   - login;
   - `/api/auth/me`;
   - propriedades;
   - inventario;
   - tarifas;
   - mapa;
   - workers desligados/seguros.
7. Nao ativar RLS ainda nesse passo se a mudanca for apenas roles.
8. Depois de estabilizar roles, iniciar migration RLS local/staging por poucas
   tabelas.

### Rollback

Rollback operacional se role runtime quebrar app:

1. Nao alterar schema durante rollback de credenciais.
2. Reverter `DATABASE_URL` do app para a URL anterior pelo painel/CLI Railway,
   sem imprimir valor.
3. Manter `DATABASE_URL_MIGRATION` intacta.
4. Redeployar ou reiniciar app service.
5. Validar `/api/health`, login, `/api/auth/me`, inventario, tarifas e mapa.
6. Conferir logs sem secrets.
7. Abrir incidente com:
   - horario;
   - role usada;
   - endpoint afetado;
   - grant ausente ou erro observado;
   - acao de correcao.

Rollback de policies RLS deve continuar separado:

- Desabilitar RLS por tabela.
- Dropar policies da onda afetada.
- Nao remover dados.
- Nao misturar rollback de role com rollback de migration sem plano explicito.

## Fase 5 - teste local de roles separadas

Status em 2026-05-22: smoke local criado em `scripts/db-roles-smoke.ts`.
Esta fase continua restrita ao PostgreSQL local `5433`.

Objetivo da prova:

- Criar roles temporarias locais para migration, runtime app e worker.
- Provar que todas sao `NOSUPERUSER` e `NOBYPASSRLS`.
- Provar que a role de migration consegue DDL em objeto de teste.
- Provar que a role runtime consegue queries/DML basicos de app, mas nao DDL.
- Provar que a role worker acessa apenas tabelas operacionais esperadas.
- Remover roles, grants e objetos de teste ao final.

Regras mantidas:

- Nao tocar Railway.
- Nao trocar `DATABASE_URL` remoto.
- Nao criar role remota.
- Nao aplicar RLS real.
- Nao criar migration oficial.

Achado esperado da Fase 5:

- O ambiente local continua usando `roomix_app` como owner/superuser, entao a
  prova usa roles temporarias e `SET LOCAL ROLE` dentro de transacoes. Isso
  valida grants e atributos sem alterar o runtime real do app.
- A prova tambem usa uma tabela-probe local descartavel para confirmar que
  `roomix_app_runtime_local` nao bypassa RLS quando uma policy temporaria esta
  ativa. A tabela-probe e removida no cleanup.

### Proximo prompt recomendado

```
Voce esta trabalhando no projeto Roomix SaaS principal.

Workflow:
RLS Fase 6 - preparar migration RLS local-only em poucas tabelas:
/spec -> /plan -> /build -> /test -> /review

Objetivo:
Desenhar uma migration experimental local-only para RLS nas tabelas
`room_types`, `rooms` e `room_beds`, usando as roles e o `withDbContext`
testados localmente, com rollback e sem tocar Railway.

Regras:
Nao tocar Railway, nao alterar DATABASE_URL remoto, nao aplicar RLS oficial,
nao criar migration oficial ainda, nao imprimir secrets.
```

## Criterios para iniciar Fase 2

Antes de implementar qualquer codigo:

- Revisar este documento.
- Confirmar roles reais do banco em staging e local.
- Confirmar se runtime app e dono das tabelas.
- Confirmar fluxos de superadmin.
- Mapear queries das tabelas da Onda 1.
- Definir formato canonico de `property_ids` no contexto.
- Definir politica para rotas sem propriedade ativa.

## Referencias

- PostgreSQL Row Security Policies:
  https://www.postgresql.org/docs/current/ddl-rowsecurity.html
- PostgreSQL policy command reference:
  https://www.postgresql.org/docs/current/sql-createpolicy.html
- PostgreSQL configuration functions, including transaction-local context:
  https://www.postgresql.org/docs/current/functions-admin.html
- PostgreSQL role attributes:
  https://www.postgresql.org/docs/current/role-attributes.html
- Railway PostgreSQL:
  https://docs.railway.com/databases/postgresql
- Railway variables:
  https://docs.railway.com/variables/reference
