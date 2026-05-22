# LGPD Compliance Foundation

## Objetivo

Esta fundacao cria governanca para solicitacoes LGPD na Roomix. Ela registra
pedidos, status, responsaveis, eventos de auditoria e, na Fase 2, gera preview
read-only controlado para pedidos de acesso/exportacao ou portabilidade. Na
Fase 3, adiciona dry-run de anonimizacao para simular impacto de pedidos de
`anonymization` e `deletion`, sem alterar dados pessoais.

Fora de escopo:

- exportacao persistida em arquivo ou link publico;
- anonimizacao real;
- exclusao real;
- rotina de retencao automatica;
- envio de e-mail, WhatsApp, PDF ou CSV;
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

## Dados e escopo

As solicitacoes ficam vinculadas ao tenant, organizacao e, quando aplicavel,
propriedade ativa. Rotas de propriedade sempre passam por `requireDbPropertyAccess`;
rotas de plataforma exigem superadmin.

Tabelas:

- `lgpd_requests`: registro principal da solicitacao.
- `lgpd_request_events`: historico imutavel do pedido.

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

Rotas de plataforma:

- `GET /api/platform/lgpd/requests`
- `GET /api/platform/lgpd/requests/:requestId`
- `PATCH /api/platform/lgpd/requests/:requestId/status`
- `POST /api/platform/lgpd/requests/:requestId/export-preview`
- `GET /api/platform/lgpd/requests/:requestId/export-preview`
- `POST /api/platform/lgpd/requests/:requestId/anonymization-dry-run`
- `GET /api/platform/lgpd/requests/:requestId/anonymization-dry-run`

Permissoes aplicadas nesta fase:

- `SUPER_ADMIN_ROOMIX`, `TENANT_OWNER`, `PROPERTY_ADMIN` e `MANAGER` podem operar
  solicitacoes da propria propriedade.
- `VIEWER` nao cria nem altera solicitacoes.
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

## Garantias desta fase

- Solicitar `deletion` ou `anonymization` apenas registra o pedido.
- Nenhuma reserva, hospede, usuario, pagamento, FNRH ou comunicacao e alterada.
- Nenhum arquivo/link publico de exportacao e gerado.
- Nenhum dado pessoal existente e anonimizado; o dry-run apenas simula impacto.
- Nenhuma tarefa de retencao e ativada.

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
- confirmacao de que dados originais do hospede nao mudam apos o dry-run.

## Proximas fases

1. Revisao manual da matriz dry-run por juridico/operacao.
2. Politica de retencao em modo relatorio antes de qualquer limpeza.
3. Execucao real de anonimizacao somente apos aprovacao humana explicita.
4. Ledger de consentimento por finalidade.
5. UI Compliance/LGPD para fila, status, preview e evidencias.
