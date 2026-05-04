# Channel Manager Outbox

Este documento descreve o outbox PMS -> Channel Manager do Roomix SaaS.

O outbox existe para entregar eventos operacionais do PMS ao Channel Manager sem chamar OTAs diretamente pelo SaaS. O Channel Manager permanece responsavel por preparar sincronizacoes externas, respeitando dry-run/kill switch enquanto a operacao real com OTAs nao estiver liberada.

## Eventos

Eventos suportados nesta etapa:

- `reservation.created`
- `reservation.cancelled`
- `availability.blocked`
- `availability.released`

Cada evento deve ser property-scoped e conter apenas metadata sanitizada. `tenantId` e `organizationId` enviados pelo cliente nunca sao usados como fonte de verdade.

## Estados

`channel_manager_outbox_events.status` pode ser:

- `pending`: evento gravado e aguardando entrega.
- `delivering`: evento reivindicado por worker/drain e em tentativa de entrega.
- `retrying`: falha temporaria com `next_retry_at` definido.
- `delivered`: Channel Manager aceitou o evento.
- `ignored`: evento ignorado de forma segura, por exemplo para prevenir loop.
- `failed`: evento em dead-letter, exigindo revisao manual.

## Retry automatico

O worker/drain consome apenas eventos:

- `pending`
- `retrying` com `next_retry_at <= now`
- `delivering` antigo com lock expirado

Eventos `failed` nao sao reprocessados automaticamente. Isso evita retry infinito e torna falhas criticas visiveis para diagnostico operacional.

Configuracao:

```bash
CHANNEL_MANAGER_OUTBOX_WORKER_ENABLED=false
CHANNEL_MANAGER_OUTBOX_WORKER_INTERVAL_MS=30000
CHANNEL_MANAGER_OUTBOX_WORKER_BATCH_SIZE=25
CHANNEL_MANAGER_OUTBOX_MAX_ATTEMPTS=10
CHANNEL_MANAGER_OUTBOX_LOCK_TIMEOUT_MS=300000
```

`CHANNEL_MANAGER_OUTBOX_MAX_ATTEMPTS` e a fonte unica para o limite de tentativas.

## Dead-letter

Quando um evento excede o limite de tentativas ou falha de forma definitiva:

- `status = failed`
- `requires_manual_review = true`
- `dead_lettered_at` e preenchido
- `dead_letter_reason` recebe o codigo da falha
- `last_failure_summary` recebe um resumo sanitizado
- `next_retry_at` fica nulo

Campos de revisao:

- `reviewed_at`
- `reviewed_by_user_id`

O payload continua sanitizado e nao deve conter tokens, credenciais, cookies, PAN/CVV ou documentos.

## Diagnostico superadmin

Endpoint interno:

```http
GET /api/properties/:propertyId/channel-manager/outbox
```

Restrito a superadmin. Retorna eventos por propriedade com:

- status
- attempts
- last error
- next retry
- createdAt/updatedAt
- eventType
- reservationId
- checkIn/checkOut
- campos de dead-letter e revisao manual

Cliente comum continua bloqueado por `403`.

## Retry manual

Endpoint interno:

```http
POST /api/properties/:propertyId/channel-manager/outbox/:eventId/retry
```

Restrito a superadmin. Ao solicitar retry manual:

- limpa `requires_manual_review`
- limpa `dead_lettered_at` e `dead_letter_reason`
- preenche `reviewed_at` e `reviewed_by_user_id`
- agenda `retrying` imediato
- tenta entregar pelo client server-side
- nao duplica job no Channel Manager por causa da idempotencia

Se a entrega falhar novamente, o evento volta para `retrying` ou `failed` conforme o limite de tentativas.

## Dry-run vs OTA real

Nesta etapa:

- o SaaS nao chama Booking, Airbnb, Expedia, Hostelworld ou qualquer OTA;
- o Channel Manager recebe eventos em modo seguro/dry-run;
- kill switches devem permanecer ativos ate uma etapa explicita de piloto real;
- IA/agentes podem diagnosticar, mas nao bloqueiam disponibilidade e nao disparam sincronizacao real.

## Operacao QA

Com SaaS e Channel Manager locais:

```bash
npm run channel-manager:outbox:test
npm run channel-manager:outbox:drain
```

Com PostgreSQL local ativo:

```bash
ROOMIX_DATABASE_PROVIDER=postgres
DATABASE_URL=postgresql://roomix_app:roomix_local_dev_password@127.0.0.1:5433/roomix
npm run db:migrate
npm run db:seed
npm run db:postgres:test
```

Resultado esperado:

- eventos normais chegam a `delivered`;
- evento que excede `MAX_ATTEMPTS` fica `failed` com `requires_manual_review = true`;
- drain/worker nao reprocessam `failed`;
- retry manual por superadmin entrega e limpa a revisao;
- cliente comum nao acessa diagnostico tecnico.
