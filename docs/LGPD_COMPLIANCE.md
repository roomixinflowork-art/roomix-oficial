# LGPD Compliance Foundation

## Objetivo

Esta fundacao cria governanca para solicitacoes LGPD na Roomix. Ela registra
pedidos, status, responsaveis, eventos de auditoria e, na Fase 2, gera preview
read-only controlado para pedidos de acesso/exportacao ou portabilidade.

Fora de escopo:

- exportacao persistida em arquivo ou link publico;
- anonimizacao;
- exclusao;
- rotina de retencao automatica;
- envio de e-mail, WhatsApp, PDF ou CSV;
- qualquer automacao destrutiva.

Na Fase 2, "export preview" significa resposta JSON autenticada e gerada sob
demanda para revisao operacional. O payload nao e salvo como arquivo, nao cria
link publico, nao envia para terceiros e nao executa exclusao, anonimizacao ou
retencao.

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

Rotas de plataforma:

- `GET /api/platform/lgpd/requests`
- `GET /api/platform/lgpd/requests/:requestId`
- `PATCH /api/platform/lgpd/requests/:requestId/status`
- `POST /api/platform/lgpd/requests/:requestId/export-preview`
- `GET /api/platform/lgpd/requests/:requestId/export-preview`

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
- leituras/listagens autorizadas e negativas de autorizacao

Metadados de auditoria devem conter somente escopo, tipo, status e contagens.
Nao registrar documento, CPF, token, cookie, senha ou payload bruto.

O preview de exportacao tambem cria evento em `lgpd_request_events` com
`event_type = export_preview_generated`. O evento guarda apenas resumo/contagens
e nunca o payload completo exportado.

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

## Garantias desta fase

- Solicitar `deletion` ou `anonymization` apenas registra o pedido.
- Nenhuma reserva, hospede, usuario, pagamento, FNRH ou comunicacao e alterada.
- Nenhum arquivo/link publico de exportacao e gerado.
- Nenhum dado pessoal existente e anonimizado.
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

## Proximas fases

1. Anonimizacao em dry-run com matriz de campos por modulo.
2. Politica de retencao em modo relatorio antes de qualquer limpeza.
3. Ledger de consentimento por finalidade.
4. UI Compliance/LGPD para fila, status, preview e evidencias.
