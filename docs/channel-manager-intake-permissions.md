# ROOMIX Channel Intake Permissions

Todos os endpoints de intake validam sessão, propriedade e workspace antes de chamar o ROOMIX Channel Manager.

## Validação de Propriedade

O middleware do SaaS valida que `propertyId` pertence ao workspace/tenant do usuário. Depois o backend mapeia:

```txt
propertyId local -> externalPropertyId do Channel Manager
prop-01 -> ROOMIX-PROP-01
```

O frontend nunca envia `externalPropertyId` como fonte de autoridade.

## Cliente Comum

Pode:

- Criar solicitação.
- Ver status.
- Ver mensagens preparadas.
- Copiar mensagens.
- Marcar mensagem como enviada quando permitido pelo fluxo.
- Fornecer OTP.
- Ver sugestões simples.
- Confirmar dados.

Não pode:

- Ver service token.
- Ver senha salva.
- Ver OTP em logs.
- Ver payload técnico bruto.
- Acessar propriedade de outro workspace.

## Admin/Operador

Pode, conforme permissões do SaaS:

- Aprovar mapping.
- Rejeitar mapping.
- Reenviar análise.
- Acionar agentes remotos.
- Ver detalhes técnicos resumidos.
- Abrir painel avançado.
- Ver uso de IA/custos quando tiver `channel:advanced`.

## Segurança de Credenciais

- Senhas são digitadas em campo `password`.
- O frontend envia a senha somente ao backend do SaaS durante a submissão.
- O backend repassa ao Channel Manager por endpoint seguro.
- A UI mostra apenas metadata segura: canal, login/usuário quando disponível, status e data.
- Auditoria registra apenas campos não sensíveis ou valores mascarados.

## OTP

OTP é enviado somente para:

```http
POST /api/properties/:propertyId/channel-manager/intakes/:intakeId/challenges/:challengeId/submit-code
```

O código não deve ser persistido em texto puro no SaaS e não deve aparecer em logs, auditoria, mensagens de erro ou payload bruto na UI.
# Atualizacao PRONCI

O gate e por tenant/propriedade, nao global. Cliente comum sem Channel Manager contratado recebe estado de upgrade na UI e `403 CHANNEL_MANAGER_NOT_INCLUDED` nas rotas de intake/agentes. Cliente comum com Channel Manager contratado pode criar intake, acompanhar status, mensagens, OTP e sugestoes simples, mas nao pode executar diagnostico, preflight, extracao de IDs, geracao/reprocessamento de sugestoes, agentes remotos ou abrir painel avancado.

`SUPER_ADMIN_ROOMIX` pode ver tudo, abrir painel avancado, executar diagnostico/preflight, extrair IDs, gerar sugestoes, acionar agentes remotos e ver detalhes tecnicos sanitizados. Essas acoes retornam `403 SUPERADMIN_REQUIRED` para quem nao e superadmin e sao auditadas.

Mappings enviados pelo frontend usam somente `propertyId` da rota e `roomTypeId`/`roomId` da propriedade ativa. O backend valida os IDs via Inventory antes de chamar o Channel Manager, impedindo mapeamento de anuncio em quarto/tipo de quarto de outra propriedade.
