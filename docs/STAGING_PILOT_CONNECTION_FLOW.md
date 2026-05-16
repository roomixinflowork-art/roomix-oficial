# Staging Pilot Connection Flow

Este documento descreve o piloto seguro SaaS -> Channel Manager para solicitar conexao Booking em staging.

## Escopo Seguro

- SaaS staging: `CHANNEL_MANAGER_MODE=api`.
- Channel Manager staging: `DRY_RUN=true` e `KILL_SWITCH=true`.
- O SaaS nao chama Booking, Airbnb ou Expedia.
- O fluxo nao coleta login, senha, OTP, token ou credencial de OTA.
- A propriedade piloto usa dados QA/ficticios, sem dados reais de cliente.

## Propriedade Piloto

Nome esperado:

```text
Roomix Piloto Booking
```

Dados minimos:

- proprietario QA;
- tipos de quarto: `Apartamento Piloto Standard`, `Suite Piloto Familia`;
- unidades: `Piloto 101`, `Piloto 102`, `Suite Piloto 201`;
- tarifas: `Piloto Flexivel`, `Piloto Familia`;
- disponibilidade: regra minima `Piloto Booking minimo`;
- Roomix Direct basico com conteudo, politica e pagamento no local em modo QA.

Criacao/validacao via script:

```bash
ROOMIX_STAGING_QA_EMAIL=proprietario.qa.booking@roomix.test ROOMIX_STAGING_QA_PASSWORD=<senha-qa> npx tsx scripts/staging-intake-to-channel-manager-smoke.ts
```

Se ja houver uma sessao segura em cookie:

```bash
ROOMIX_STAGING_COOKIE_FILE=.codex-cookie.txt npx tsx scripts/staging-intake-to-channel-manager-smoke.ts
```

O script faz upsert nao destrutivo: ele procura itens por nome/numero antes de criar.

No staging validado em 2026-05-05, a propriedade `prop-roomix-piloto-booking` tambem recebeu a feature flag
`channel_manager_included=true` apenas para liberar o owner QA a solicitar a conexao da propria propriedade.

## Como Solicitar

Na UI do SaaS:

1. Abrir a propriedade piloto.
2. Ir em Configuracoes da Propriedade > Integracoes > Roomix/Channel Manager.
3. Abrir `Solicitacoes`.
4. Manter `BOOKING` selecionado.
5. Informar solicitante QA, hotel/listing ID ficticio de QA e vinculos de quarto/unidade.
6. Enviar solicitacao.

O frontend nao envia `tenantId`, `organizationId`, `workspaceId`, `externalPropertyId` nem credenciais de OTA. O backend deriva o escopo pela sessao e pela rota da propriedade.

## Payload Enviado ao Channel Manager

Endpoint SaaS chamado pelo frontend:

```http
POST /api/properties/:propertyId/channel-manager/intakes
```

Endpoint Channel Manager chamado server-side pelo SaaS:

```http
POST /api/internal/roomix/properties/:externalPropertyId/connection-intakes
```

Headers server-side:

- `x-roomix-service-token`
- `x-roomix-tenant-id`
- `x-roomix-workspace-id`
- `x-roomix-actor-id: roomix-saas`
- `x-roomix-permissions`

Payload principal:

```json
{
  "source": "roomix-saas",
  "flow": "staging_pilot_booking_connection",
  "propertyId": "prop-roomix-piloto-booking",
  "propertyName": "Roomix Piloto Booking",
  "channelCode": "booking",
  "desiredChannels": ["BOOKING"],
  "requester": {
    "name": "Proprietario QA Roomix",
    "email": "proprietario.qa.booking@roomix.test",
    "whatsapp": "+5511999000999",
    "role": "TENANT_OWNER"
  },
  "listing": {
    "hotelId": "BK-PILOT-ROOMIX-001",
    "listingId": "BK-PILOT-ROOMIX-001",
    "listingName": "Roomix Piloto Booking - Hotel QA"
  },
  "listingMappings": [
    {
      "channelCode": "BOOKING",
      "listingName": "Roomix Piloto Booking - Hotel QA",
      "externalListingId": "BK-PILOT-ROOMIX-001",
      "hotelId": "BK-PILOT-ROOMIX-001",
      "roomTypeId": "<room-type-id>",
      "roomId": "<room-id>"
    }
  ],
  "roomTypes": [],
  "rooms": [],
  "rates": [],
  "availabilityRules": [],
  "readiness": {
    "status": "ready",
    "score": 83,
    "checks": []
  },
  "statusReadiness": "ready",
  "roomixDirect": {
    "publicationStatus": "not_published",
    "previewEnabled": false,
    "commercialName": "Roomix Piloto Booking",
    "ready": true
  },
  "observations": "Piloto SaaS para Channel Manager staging. Sem credenciais de OTA e sem ativacao real.",
  "timestamp": "2026-05-05T00:00:00.000Z",
  "safety": {
    "dryRunRequired": true,
    "otaCredentialsIncluded": false,
    "realOtaActivationRequested": false
  }
}
```

O payload real inclui arrays preenchidos com inventario, unidades, tarifas e regras da propriedade cadastrada no SaaS.

## Validacao no Channel Manager

Verificar:

- a resposta do SaaS para `POST /channel-manager/intakes` foi `201`;
- a resposta do SaaS para `POST /channel-manager/intakes/:intakeId/submit` foi `200`;
- a solicitacao aparece no painel/lista de intakes do Channel Manager staging;
- `DRY_RUN=true` continua ativo;
- `KILL_SWITCH=true` continua ativo;
- nenhum evento de connector/OTA real foi disparado.

O script `scripts/staging-intake-to-channel-manager-smoke.ts` tenta ler `/api/health` ou `/health` no Channel Manager. Se esses endpoints nao expuserem `dryRun`/`killSwitch`, a confirmacao deve ser feita pelos logs/variaveis Railway do projeto Channel Manager sem alterar os valores.

## Demo vs Piloto

- Dados demo/fake existentes devem continuar marcados como demo ou ocultos quando houver intake real.
- Dados piloto vindos do SaaS devem ser identificados por `flow=staging_pilot_booking_connection`, `source=roomix-saas` e propriedade `Roomix Piloto Booking`.
- Nao remover cards ficticios do Channel Manager sem entender dependencias.

## O Que Ainda Nao E Booking Real

- Nao ha login na Booking.com.
- Nao ha chamada a API real Booking.com.
- Nao ha automacao de navegador.
- Nao ha ativacao de inventario, tarifa ou disponibilidade em OTA.
- Nao ha credenciais reais no frontend, backend, logs ou payload.

## Para Booking Oficial

Antes de ativar Booking real:

- contrato oficial/sandbox Booking.com;
- credenciais armazenadas em cofre/secret manager, nunca no frontend;
- allowlist explicita de propriedade;
- `DRY_RUN=false` somente apos aprovacao formal;
- `KILL_SWITCH=false` somente em janela controlada;
- limites de escopo por propriedade, data e operacao;
- auditoria de chamada real e plano de rollback;
- monitoramento de erros, idempotencia e reconciliacao.

## Bloco Notion

```markdown
## Piloto SaaS -> Channel Manager

Status: em validacao staging
Data: 2026-05-05

Propriedade piloto: Roomix Piloto Booking
Canal: Booking
SaaS endpoint: POST /api/properties/:propertyId/channel-manager/intakes
CM endpoint: POST /api/internal/roomix/properties/:externalPropertyId/connection-intakes

Confirmacoes:
- Payload sai server-side do SaaS com dados reais da propriedade QA.
- Frontend nao envia tenantId/organizationId/workspaceId/externalPropertyId.
- Frontend nao coleta login/senha/OTP/token de OTA.
- CM deve permanecer DRY_RUN=true e KILL_SWITCH=true.
- Nenhuma OTA real deve ser chamada.

Pendencias:
- Confirmar intake visivel no painel CM staging.
- Confirmar health/logs CM mostram dry-run/kill-switch.
- Definir requisitos de Booking oficial antes de qualquer ativacao real.
```
