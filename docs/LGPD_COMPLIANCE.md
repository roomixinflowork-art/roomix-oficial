# LGPD Compliance Foundation

## Objetivo

Esta fundacao cria governanca para solicitacoes LGPD na Roomix. Ela registra
pedidos, status, responsaveis, eventos de auditoria e, na Fase 2, gera preview
read-only controlado para pedidos de acesso/exportacao ou portabilidade. Na
Fase 3, adiciona dry-run de anonimizacao para simular impacto de pedidos de
`anonymization` e `deletion`, sem alterar dados pessoais. Na Fase 4, adiciona
relatorio de retencao em modo `report_only`. Na Fase 5, adiciona ledger interno
de consentimento por finalidade.

Fora de escopo:

- exportacao persistida em arquivo ou link publico;
- anonimizacao real;
- exclusao real;
- rotina de retencao automatica;
- envio de e-mail, WhatsApp, PDF ou CSV;
- link publico de consentimento/exportacao;
- qualquer automacao destrutiva.

Na Fase 2, "export preview" significa resposta JSON autenticada e gerada sob
demanda para revisao operacional. O payload nao e salvo como arquivo, nao cria
link publico, nao envia para terceiros e nao executa exclusao, anonimizacao ou
retencao.

Na Fase 3, "anonymization dry-run" significa resposta JSON autenticada e
gerada sob demanda para revisao operacional. O resultado completo nao e
persistido; somente evento/audit log com contagens e resumo sao gravados.
Nenhum `UPDATE`, `DELETE`, `NULL` ou marcador anonimizado e aplicado em dados
reais nesta fase.

Na Fase 4, "retention report" significa resposta JSON autenticada com contagens,
categorias e riscos por grupo de dados. O relatorio nao agenda job, nao limpa,
nao apaga, nao redige e nao anonimiza dados.

Na Fase 5, "consent ledger" significa registro interno auditavel de
consentimentos por finalidade. Ele nao envia mensagens externas, nao cria UI
publica e nao aceita documento completo persistido em claro; e-mail/documento de
assunto recebidos pela API sao convertidos em hash.

## Dados e escopo

As solicitacoes ficam vinculadas ao tenant, organizacao e, quando aplicavel,
propriedade ativa. Rotas de propriedade sempre passam por `requireDbPropertyAccess`;
rotas de plataforma exigem superadmin.

Tabelas:

- `lgpd_requests`: registro principal da solicitacao.
- `lgpd_request_events`: historico imutavel do pedido.
- `lgpd_consents`: ledger de consentimento por finalidade.
- `lgpd_consent_events`: historico imutavel de consentimento.

Tipos de solicitacao aceitos:

- `access_export`
- `correction`
- `anonymization`
- `deletion`
- `consent_revocation`
- `portability`

Status aceitos:

- `received`
- `reviewing`
- `approved`
- `rejected`
- `completed`
- `canceled`

## PII e identificadores

`requester_name`, `requester_email` e `requester_phone` existem para contato do
solicitante e devem ser acessados somente por perfis autorizados.

Quando o titular nao tem ID direto no sistema, os campos de assunto aceitam apenas:

- `subject_email_hash`
- `subject_document_hash`

As APIs podem receber `subjectEmail` ou `subjectDocument` para gerar hash, mas nao
persistem esses valores em claro na solicitacao. CPF, passaporte e documentos nao
devem ser enviados para logs.

## APIs internas

Rotas por propriedade:

- `POST /api/properties/:propertyId/lgpd/requests`
- `GET /api/properties/:propertyId/lgpd/requests`
- `GET /api/properties/:propertyId/lgpd/requests/:requestId`
- `PATCH /api/properties/:propertyId/lgpd/requests/:requestId/status`
- `POST /api/properties/:propertyId/lgpd/requests/:requestId/export-preview`
- `GET /api/properties/:propertyId/lgpd/requests/:requestId/export-preview`
- `POST /api/properties/:propertyId/lgpd/requests/:requestId/anonymization-dry-run`
- `GET /api/properties/:propertyId/lgpd/requests/:requestId/anonymization-dry-run`
- `GET /api/properties/:propertyId/lgpd/retention-report`
- `POST /api/properties/:propertyId/lgpd/consents`
- `GET /api/properties/:propertyId/lgpd/consents`
- `GET /api/properties/:propertyId/lgpd/consents/:consentId`
- `PATCH /api/properties/:propertyId/lgpd/consents/:consentId/revoke`

Rotas de plataforma:

- `GET /api/platform/lgpd/requests`
- `GET /api/platform/lgpd/requests/:requestId`
- `PATCH /api/platform/lgpd/requests/:requestId/status`
- `POST /api/platform/lgpd/requests/:requestId/export-preview`
- `GET /api/platform/lgpd/requests/:requestId/export-preview`
- `POST /api/platform/lgpd/requests/:requestId/anonymization-dry-run`
- `GET /api/platform/lgpd/requests/:requestId/anonymization-dry-run`
- `GET /api/platform/lgpd/retention-report`
- `GET /api/platform/lgpd/consents`

Permissoes aplicadas nesta fase:

- `SUPER_ADMIN_ROOMIX`, `TENANT_OWNER`, `PROPERTY_ADMIN` e `MANAGER` podem operar
  solicitacoes da propria propriedade.
- `VIEWER` nao cria nem altera solicitacoes.
- `VIEWER` nao acessa relatorio de retencao nem cria/revoga consentimentos.
- Superadmin pode usar rotas de plataforma.
- Propriedade A nao lista nem acessa solicitacoes da propriedade B.

## Auditoria

Eventos persistidos em `audit_logs`:

- `lgpd_request.created`
- `lgpd_request.status_changed`
- `lgpd_request.rejected`
- `lgpd_request.completed`
- `lgpd_request.export_preview_generated`
- `lgpd_request.anonymization_dry_run_generated`
- `lgpd.retention_report_generated`
- `lgpd_consent.granted`
- `lgpd_consent.revoked`
- `lgpd_consent.updated`
- `lgpd_consent.superseded`
- leituras/listagens autorizadas e negativas de autorizacao

Metadados de auditoria devem conter somente escopo, tipo, status e contagens.
Nao registrar documento, CPF, token, cookie, senha ou payload bruto.

O preview de exportacao tambem cria evento em `lgpd_request_events` com
`event_type = export_preview_generated`. O evento guarda apenas resumo/contagens
e nunca o payload completo exportado.

O dry-run de anonimizacao cria evento em `lgpd_request_events` com
`event_type = anonymization_dry_run_generated`. O evento guarda apenas tipo do
pedido, tipo de titular e resumo/contagens. Nao guarda lista completa de campos,
payload FNRH/gateway, corpo de comunicacao, documento completo, token ou cookie.

O relatorio de retencao registra somente `lgpd.retention_report_generated` em
`audit_logs`, com `policyVersion` e `summary`. O payload completo de categorias
nao e persistido em audit log.

O consent ledger cria eventos em `lgpd_consent_events` como `consent.granted` e
`consent.revoked`. Eventos e audit logs guardam finalidade, status e escopo, sem
payload completo nem documento/e-mail em claro.

## Export Preview Read-only

Tipos permitidos:

- `access_export`
- `portability`

Status permitidos:

- `received`
- `reviewing`
- `approved`

Tipos como `deletion`, `anonymization`, `correction` e
`consent_revocation` nao geram preview de exportacao. Esses pedidos seguem
registrados para analise manual, sem apagar ou alterar dados.

O payload de preview pode incluir, conforme o escopo direto da solicitacao:

- dados da propria solicitacao;
- contexto minimo da propriedade;
- perfil de hospede no escopo;
- usuario SaaS no escopo;
- reservas do titular no escopo;
- comunicacoes vinculadas as reservas do titular;
- status/logs FNRH sanitizados;
- pagamentos vinculados as reservas do titular com payloads externos omitidos;
- faturas de propriedade apenas quando o assunto for propriedade/usuario;
- eventos e auditoria minima da propria solicitacao.

Campos excluidos ou mascarados:

- `password_hash`, sessoes e MFA;
- tokens, cookies, API keys, credenciais e URLs sensiveis;
- CPF/documento completo;
- corpo renderizado completo de comunicacoes;
- payload bruto de gateway;
- payload bruto FNRH;
- dados de outras propriedades;
- dados de outros hospedes fora das reservas do titular.

## Anonymization Dry-run Read-only

Tipos permitidos:

- `anonymization`
- `deletion`

Status permitidos:

- `received`
- `reviewing`
- `approved`

Tipos como `access_export`, `portability`, `correction` e
`consent_revocation` nao geram dry-run de anonimizacao.

O dry-run identifica o titular por IDs diretos quando existem:

- `subject_guest_id`
- `subject_user_id`
- `subject_reservation_id`

Quando a solicitacao tem apenas `subject_email_hash` ou
`subject_document_hash`, o dry-run nao tenta reverter hash nem buscar por
aproximacao. Ele retorna warning `subject_hash_only_requires_manual_review`.

Campos candidatos a anonimizacao futura, quando estao no escopo:

- `guests.full_name`
- `guests.email`
- `guests.phone`
- `guests.document_number`
- `guests.notes`
- `reservations.notes`
- `communication_outbox.recipient_email`
- `communication_outbox.recipient_phone`
- `communication_outbox.subject`
- `communication_outbox.body_rendered`
- `communication_notifications.title/summary/metadata`
- `communication_events.metadata_json`
- `users.name`
- `users.email`

O schema atual de `users` nao possui coluna `phone`; por isso o dry-run retorna
acao `skip` para `users.phone` quando o assunto e `saas_user`.

Areas retidas/bloqueadas para exclusao automatica:

- reservas como registro operacional;
- datas, valores, status e origem de reservas;
- valores financeiros;
- FNRH, protocolos, hashes e logs de submissao;
- faturas/billing;
- registros de pagamento;
- audit logs;
- channel manager outbox;
- logs tecnicos;
- dados necessarios para obrigacao legal, auditoria, antifraude e chargeback.

O payload do dry-run retorna apenas contagens, acoes propostas, areas bloqueadas,
warnings e auditoria minima. Ele nao retorna documento completo, token, cookie,
API key, URL de conexao de banco, payload bruto de gateway/FNRH nem corpo
completo de comunicacao.

## Retention Report Read-only

Rotas:

- `GET /api/properties/:propertyId/lgpd/retention-report`
- `GET /api/platform/lgpd/retention-report`

O relatorio retorna `policyVersion`, `summary`, `categories` e `warnings`.
Cada categoria tem `actionMode = report_only` e informa:

- area e tabela;
- politica sugerida;
- total de registros no escopo;
- candidatos para revisao futura;
- registros bloqueados de exclusao automatica;
- motivo operacional/legal;
- risco.

Areas analisadas:

- `auth_sessions`;
- `auth_login_throttles` com contagem omitida por falta de escopo tenant/property;
- `auth_mfa_challenges`;
- `audit_logs`;
- `reservations`;
- `guests`;
- `communication_outbox`;
- `communication_events`;
- `communication_notifications`;
- `fnrh_reservation_status`;
- `fnrh_submission_logs`;
- `billing_invoices`;
- `payment_records`;
- `channel_manager_outbox_events`;
- `lgpd_requests`;
- `lgpd_request_events`.

Areas preservadas por obrigacao operacional/compliance incluem reservas,
auditoria, FNRH, billing, pagamentos, channel manager outbox e historico LGPD.
O relatorio nao executa limpeza real, nao agenda rotina e nao altera linhas.

## Consent Ledger

Rotas por propriedade:

- `POST /api/properties/:propertyId/lgpd/consents`
- `GET /api/properties/:propertyId/lgpd/consents`
- `GET /api/properties/:propertyId/lgpd/consents/:consentId`
- `PATCH /api/properties/:propertyId/lgpd/consents/:consentId/revoke`

Rota de plataforma:

- `GET /api/platform/lgpd/consents`

Tipos de titular:

- `guest`
- `saas_user`
- `property_owner`

Finalidades:

- `privacy_policy`
- `terms_of_stay`
- `pre_checkin`
- `marketing_communication`
- `transactional_communication`
- `fnrh_compliance`
- `data_processing`

Status:

- `granted`
- `revoked`
- `expired`
- `superseded`

Fontes:

- `admin`
- `pre_checkin`
- `import`
- `system`

O ledger aceita e-mail/documento apenas para gerar hash. Respostas retornam
somente flags de presenca de hash, sem expor o hash nem o valor bruto. Revoke
altera somente o proprio registro de consentimento e cria evento
`consent.revoked`; nao altera reservas, hospedes, usuarios, comunicacoes,
FNRH, pagamentos ou solicitacoes LGPD.

## Garantias desta fase

- Solicitar `deletion` ou `anonymization` apenas registra o pedido.
- Nenhuma reserva, hospede, usuario, pagamento, FNRH ou comunicacao e alterada.
- Nenhum arquivo/link publico de exportacao e gerado.
- Nenhum dado pessoal existente e anonimizado; o dry-run apenas simula impacto.
- Nenhuma tarefa de retencao e ativada.
- O relatorio de retencao e somente leitura e sempre `report_only`.
- O ledger de consentimento nao envia mensagens externas nem gera link publico.

## Validacao

Smoke dedicado:

```bash
npm run lgpd:test
```

O smoke cobre:

- criacao autorizada;
- `VIEWER` bloqueado;
- isolamento entre propriedades;
- listagem de plataforma por superadmin;
- transicoes de status;
- eventos de historico;
- audit logs;
- confirmacao de que deletion/anonymization nao alteram dados de hospede;
- export preview para `access_export`;
- bloqueio de export preview para `deletion`;
- `VIEWER` bloqueado no export preview;
- superadmin usando rota platform de export preview;
- ausencia de token, senha, cookie, API key e documento completo no preview;
- ausencia de documento/e-mail de assunto em logs/outputs.
- dry-run de anonimizacao para `anonymization`;
- dry-run de anonimizacao para `deletion`;
- bloqueio de dry-run de anonimizacao para `access_export`;
- `VIEWER` bloqueado no dry-run;
- isolamento de propriedade no dry-run;
- superadmin usando rota platform de dry-run;
- evento `anonymization_dry_run_generated`;
- audit log do dry-run sem payload completo;
- confirmacao de que dados originais do hospede nao mudam apos o dry-run;
- relatorio de retencao por propriedade e plataforma em `report_only`;
- bloqueio de `VIEWER` e isolamento de propriedade no relatorio de retencao;
- criacao, listagem, leitura e revoke de consentimento;
- eventos `consent.granted` e `consent.revoked`;
- `VIEWER` bloqueado no consent ledger;
- isolamento de propriedade e listagem platform de consentimentos;
- audit log de retencao/consentimento sem payload completo.

## Proximas fases

1. Revisao manual da matriz dry-run por juridico/operacao.
2. Revisao manual da politica de retencao antes de qualquer limpeza.
3. Execucao real de anonimizacao somente apos aprovacao humana explicita.
4. UI Compliance/LGPD para fila, status, preview, relatorios e evidencias.
