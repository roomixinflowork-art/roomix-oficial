# ROOMIX Channel Manager Agents Integration

O ROOMIX SaaS consome agentes remotos do ROOMIX Channel Manager. O SaaS não cria nem executa agentes localmente.

## Endpoints do SaaS

- `GET /api/properties/:propertyId/channel-manager/agent-runs`
- `GET /api/properties/:propertyId/channel-manager/agent-tasks`
- `GET /api/properties/:propertyId/channel-manager/agent-actions/pending`
- `POST /api/properties/:propertyId/channel-manager/agents/:agentCode/run`
- `GET /api/properties/:propertyId/channel-manager/agent-brain/status`
- `GET /api/properties/:propertyId/channel-manager/agent-brain/usage-summary`

## Ações Disponíveis na UI

- Executar diagnóstico: `INTAKE_DIAGNOSTIC`
- Reanalisar mapeamento: `MAPPING_REANALYSIS`
- Analisar preço/taxas: `PRICING_FEES_ANALYSIS`
- Ver mensagens preparadas: `PREPARED_MESSAGES`

## Dados Exibidos

- Últimas execuções
- Tarefas abertas
- Recomendações
- `nextBestAction`
- Score
- Warnings
- Blockers
- Brain mode/provider
- Aviso de modo mock/heurístico/híbrido quando informado pelo Channel Manager

## Contrato Backend para Channel Manager

O backend do SaaS chama o Channel Manager com headers server-only:

```http
x-roomix-service-token: <CHANNEL_MANAGER_SERVICE_TOKEN>
x-roomix-tenant-id: <tenantId>
x-roomix-workspace-id: <workspaceId>
x-roomix-actor-id: roomix-saas
x-roomix-permissions: view,request_channel,direct_reservation,pricing_rules,preflight,test_connection
```

Não usar `Authorization: Bearer`.

## Endpoints do Channel Manager Chamados

- `POST /api/internal/roomix/properties/:externalPropertyId/connection-intakes`
- `GET /api/internal/roomix/properties/:externalPropertyId/connection-intakes`
- `GET /api/internal/roomix/connection-intakes/:intakeId`
- `POST /api/internal/roomix/connection-intakes/:intakeId/submit`
- `POST /api/internal/roomix/connection-intakes/:intakeId/credentials`
- `POST /api/internal/roomix/connection-intakes/:intakeId/listings`
- `POST /api/internal/roomix/connection-intakes/:intakeId/listings/extract`
- `POST /api/internal/roomix/connection-intakes/:intakeId/mapping-suggestions/generate`
- `POST /api/internal/roomix/connection-intakes/:intakeId/mapping-suggestions/:suggestionId/approve`
- `POST /api/internal/roomix/connection-intakes/:intakeId/mapping-suggestions/:suggestionId/reject`
- `GET /api/internal/roomix/connection-intakes/:intakeId/messages`
- `POST /api/internal/roomix/connection-intakes/:intakeId/messages/:messageId/mark-sent`
- `POST /api/internal/roomix/connection-intakes/:intakeId/challenges/:challengeId/submit-code`
- `GET /api/internal/roomix/properties/:externalPropertyId/agent-runs`
- `GET /api/internal/roomix/properties/:externalPropertyId/agent-tasks`
- `GET /api/internal/roomix/properties/:externalPropertyId/agent-actions/pending`
- `POST /api/internal/roomix/properties/:externalPropertyId/agents/:agentCode/run`
- `GET /api/internal/roomix/agent-brain/status`
- `GET /api/internal/roomix/agent-brain/usage-summary`

## Permissao e Escopo

O SaaS nao cria agentes locais. As rotas de agentes e diagnostico sao apenas proxy backend-to-backend para o ROOMIX Channel Manager e exigem:

- propriedade validada no tenant/workspace da sessao;
- Channel Manager incluido no plano/propriedade;
- `SUPER_ADMIN_ROOMIX` para execucao/consulta de agentes, diagnostico, preflight, Agent Brain e painel avancado.

Cliente comum pode acompanhar status, mensagens, OTP e sugestoes simples ja preparadas, mas nao ve ferramentas internas de diagnostico, logs tecnicos, payload bruto ou botoes de reprocessamento.

## Payload de Intake para Agentes Remotos

As solicitacoes enviadas pelo SaaS preservam estrutura multi-listing:

- `desiredChannels`: lista de canais solicitados.
- `listingMappings`: lista com `channelCode`, `listingName`, `externalListingId`, `listingUrl`, `roomTypeId`, `roomId` e `notes`.
- `credentialMetadata`: somente metadata segura no retorno; senha/OTP/token nao voltam ao frontend.

O Channel Manager e seus agentes devem considerar N listings por canal, nao um unico anuncio por canal.
