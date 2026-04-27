# Direct Channel Events Contract

## Event Types

### `direct_reservation.created`
**Payload:**
```json
{
  "externalReservationId": "ROOMIX-DIRECT-001",
  "externalPropertyId": "ROOMIX-RM-101",
  "externalUnitId": "U-101",
  "checkIn": "2026-05-01",
  "checkOut": "2026-05-03",
  "guestName": "Roomix Guest",
  "guestCount": 2,
  "status": "CONFIRMED",
  "totalAmount": 700,
  "currency": "BRL",
  "source": "ROOMIX_DIRECT",
  "occurredAt": "2026-04-24T12:00:00.000Z"
}
```

### `direct_reservation.modified`
Same as created with updated values and new `occurredAt`.

### `direct_reservation.cancelled`
**Payload:**
```json
{
  "externalReservationId": "ROOMIX-DIRECT-001",
  "externalPropertyId": "ROOMIX-RM-101",
  "status": "CANCELLED",
  "occurredAt": "2026-04-24T15:00:00.000Z"
}
```

## Outbox Reliability
All events are processed via `server/directChannelOutbox.ts` to guarantee delivery.
If a delivery fails, the status becomes `failed` and will be retried in the next queue cycle.
