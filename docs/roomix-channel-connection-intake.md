# ROOMIX Channel Connection Intake

Este documento descreve a experiência nativa no ROOMIX SaaS para solicitar conexão de canais e acompanhar o processamento pelo ROOMIX Channel Manager.

## Escopo

O SaaS não implementa Booking, Airbnb, Expedia ou Hostelworld diretamente. Ele coleta a solicitação do cliente/operador, chama endpoints próprios do SaaS e o backend do SaaS chama o ROOMIX Channel Manager.

## Fluxo do Cliente

1. Acessar a tela ROOMIX Channel da propriedade.
2. Preencher solicitante, WhatsApp, e-mail, canais desejados e observações.
3. Para cada canal, informar link/ID do anúncio, nome do anúncio, usuário da extranet, senha em campo seguro, observações e unidade ROOMIX correspondente quando souber.
4. Enviar solicitação.
5. Acompanhar status, mensagens preparadas, OTP/challenges, IDs extraídos, sugestões de mapeamento e próxima ação.

## Fluxo do Operador

1. Ver solicitação e metadata segura de credenciais.
2. Extrair IDs dos anúncios.
3. Gerar sugestões de mapeamento.
4. Aprovar ou rejeitar sugestões conforme permissão.
5. Acionar agentes remotos do Channel Manager: diagnóstico, reanálise de mapeamento, análise de preço/taxas e mensagens preparadas.
6. Abrir painel avançado somente com permissão elevada.

## Endpoints do SaaS

- `GET /api/properties/:propertyId/channel-manager/intakes`
- `POST /api/properties/:propertyId/channel-manager/intakes`
- `GET /api/properties/:propertyId/channel-manager/intakes/:intakeId`
- `POST /api/properties/:propertyId/channel-manager/intakes/:intakeId/submit`
- `POST /api/properties/:propertyId/channel-manager/intakes/:intakeId/credentials`
- `POST /api/properties/:propertyId/channel-manager/intakes/:intakeId/listings`
- `POST /api/properties/:propertyId/channel-manager/intakes/:intakeId/listings/extract`
- `POST /api/properties/:propertyId/channel-manager/intakes/:intakeId/mapping-suggestions/generate`
- `POST /api/properties/:propertyId/channel-manager/intakes/:intakeId/mapping-suggestions/:suggestionId/approve`
- `POST /api/properties/:propertyId/channel-manager/intakes/:intakeId/mapping-suggestions/:suggestionId/reject`
- `GET /api/properties/:propertyId/channel-manager/intakes/:intakeId/messages`
- `POST /api/properties/:propertyId/channel-manager/intakes/:intakeId/messages/:messageId/mark-sent`
- `POST /api/properties/:propertyId/channel-manager/intakes/:intakeId/challenges/:challengeId/submit-code`

## Payload Principal

```json
{
  "requesterName": "Nome do solicitante",
  "requesterWhatsapp": "+55...",
  "requesterEmail": "cliente@example.com",
  "desiredChannels": ["BOOKING", "AIRBNB"],
  "observations": "Observações operacionais"
}
```

## Segurança

- O frontend chama apenas o backend do SaaS.
- O backend do SaaS chama o ROOMIX Channel Manager.
- `CHANNEL_MANAGER_SERVICE_TOKEN` nunca é enviado ao frontend.
- Senhas e OTPs não são exibidos no acompanhamento.
- Auditoria registra metadata segura, sem senha, OTP, token ou credencial em texto puro.
## Ajustes do PRONCI de Produto

- Plano sem Channel Manager: cliente comum ve apenas estado comercial de upgrade/ativacao, sem formulario tecnico, diagnostico, preflight, agentes, payload bruto ou painel avancado.
- Channel Manager contratado e nao configurado: cliente ve o fluxo normal de solicitacao/conexao e status nao configurado.
- Solicitacao enviada: cliente acompanha status, canais, metadata segura, mensagens preparadas, OTP/challenges e proximos passos.
- Conectado/ativo: cliente acompanha canais conectados, ultima sincronizacao, alertas reais e mapeamentos.
- Erro/pendencia: pendencias sao exibidas de forma acionavel, sem detalhes sensiveis.

## Multiplos Anuncios por Canal

O formulario aceita multiplos listings por canal em `listingMappings`. Cada item pode carregar:

```json
{
  "channelCode": "BOOKING",
  "listingName": "Quarto Standard Booking",
  "externalListingId": "123456",
  "listingUrl": "https://example.test/listing",
  "roomTypeId": "rt-01",
  "roomId": "",
  "notes": "Observacao do anuncio"
}
```

`BOOKING`, `AIRBNB`, `EXPEDIA` e `HOSTELWORLD` sao os codigos aceitos hoje. O frontend nao envia `tenantId`, `organizationId`, `workspaceId` ou `externalPropertyId`; o backend deriva o contexto da sessao e valida se `roomTypeId`/`roomId` pertencem ao `propertyId` ativo antes de chamar o Channel Manager.

## Acoes Internas

Extrair IDs, gerar sugestoes, executar diagnostico/preflight, acionar agentes, consultar Agent Brain e abrir painel avancado sao acoes de superadmin (`SUPER_ADMIN_ROOMIX`) e tambem sao bloqueadas pelo backend com `403`.
