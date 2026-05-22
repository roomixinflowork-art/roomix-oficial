# LGPD Compliance Foundation

## Objetivo

Esta fase cria governanca para solicitacoes LGPD na Roomix. Ela registra pedidos,
status, responsaveis e eventos de auditoria, mas nao executa direitos ainda.

Fora de escopo nesta fase:

- exportacao real de dados;
- anonimizacao;
- exclusao;
- rotina de retencao automatica;
- envio de e-mail, WhatsApp, PDF ou CSV;
- qualquer automacao destrutiva.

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

Rotas de plataforma:

- `GET /api/platform/lgpd/requests`
- `GET /api/platform/lgpd/requests/:requestId`
- `PATCH /api/platform/lgpd/requests/:requestId/status`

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
- leituras/listagens autorizadas e negativas de autorizacao

Metadados de auditoria devem conter somente escopo, tipo, status e contagens.
Nao registrar documento, CPF, token, cookie, senha ou payload bruto.

## Garantias desta fase

- Solicitar `deletion` ou `anonymization` apenas registra o pedido.
- Nenhuma reserva, hospede, usuario, pagamento, FNRH ou comunicacao e alterada.
- Nenhum dado e exportado.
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
- ausencia de documento/e-mail de assunto em logs/outputs.

## Proximas fases

1. Exportacao read-only com pacote JSON/CSV/PDF protegido e auditado.
2. Anonimizacao em dry-run com matriz de campos por modulo.
3. Politica de retencao em modo relatorio antes de qualquer limpeza.
4. Ledger de consentimento por finalidade.
5. UI Compliance/LGPD para fila, status e evidencias.
