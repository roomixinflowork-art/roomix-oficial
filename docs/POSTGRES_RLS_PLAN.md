# PostgreSQL RLS Plan

Status: Fase 1 - documentacao tecnica apenas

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

Fase 4 - RLS parcial local.

- Expandir para Onda 1 completa em PostgreSQL local.
- Medir regressao de queries principais.
- Testar rollback.

Fase 5 - Staging com feature flag.

- Aplicar somente depois de aprovacao manual.
- Comecar por poucas tabelas.
- Monitorar logs, 401/403/5xx e smokes.

Fase 6 - Expansao gradual.

- Onda 2 depois de Tarifas/Mapa estarem cobertos por smokes fortes.
- Onda 3 somente com desenho especifico para billing, FNRH, comunicacao,
  Channel Manager, webhooks e audit logs.

Fase 7 - Producao real.

- Aplicar apos restore drill, rollback testado, roles separadas, observabilidade
  e aprovacao manual.
- Manter app-level guards como camada primaria.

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
