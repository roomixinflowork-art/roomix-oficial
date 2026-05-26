# Channel Manager Inbound (Homologation)

Endpoint that accepts external reservations from a Channel Manager
(Booking / Airbnb / Expedia / OTA) and turns them into a real ROOMIX
reservation or an operator-visible overbooking incident, without making any
outbound OTA call. Homologation-grade: the worker that pushes inventory back
to OTAs stays OFF.

## Quick contract

- **URL** `POST /api/webhooks/channel-manager/inbound`
- **Auth** HMAC-SHA256 of the raw request body, sent in
  `x-roomix-signature`. Secret: `CHANNEL_MANAGER_WEBHOOK_SECRET`.
  Signature mismatch → `401 WEBHOOK_SIGNATURE_INVALID`.
- **Feature flags** (both must allow):
  - `CHANNEL_MANAGER_INBOUND_ENABLED=true` (default `false` → 503).
  - `CHANNEL_MANAGER_INBOUND_MODE` ∈ {`mock`, `homologation`, `production`}.
- **Body** JSON (validated by `normalizeInboundReservationPayload`).

## Payload

| Field | Type | Required | Notes |
|---|---|---|---|
| `channel` | string | yes | `booking | airbnb | expedia | channel_manager | direct | other` |
| `externalReservationId` | string ≤200 | yes | Used for idempotency. |
| `externalListingId` | string ≤200 | yes | Resolved via room mapping. |
| `propertyId` | string | yes | Internal ROOMIX property id. |
| `checkInDate` | YYYY-MM-DD | yes | Inclusive. |
| `checkOutDate` | YYYY-MM-DD | yes | Exclusive. Must be > checkInDate. |
| `guestName` | string ≤200 | yes | PII — never logged in audit. |
| `guestEmail` | string \| null | no | PII — never logged in audit. |
| `guestDocument` | string \| null | no | PII — never logged in audit. |
| `adults` | int 1..16 | no | Default 1. |
| `children` | int 0..16 | no | Default 0. |
| `totalAmount` | number ≥0 \| null | no | |
| `currency` | string | no | Normalized to uppercase. |
| `notes` | string ≤2000 | no | Truncated. |

## Responses

| HTTP | `outcome` | Body shape | Meaning |
|---|---|---|---|
| `201` | `reservation_created` | `{ outcome, reservation }` | New reservation persisted; mapped room had no conflict. |
| `200` | `reservation_replayed` | `{ outcome, reservationId }` | Same `externalReservationId` already delivered; no new write. |
| `202` | `incident_opened` | `{ outcome, incident }` | Conflict — reservation NOT created, overbooking_incidents row inserted. Operator sees badge + chip + toast. |
| `200` | `incident_replayed` | `{ outcome, incidentId }` | Replayed conflict — no new incident. |
| `400` | — | `{ error: <CODE> }` | Payload validation failed. Codes prefixed `INBOUND_`. |
| `401` | — | `{ error: "WEBHOOK_SIGNATURE_INVALID" }` | HMAC mismatch. |
| `404` | — | `{ error: "CHANNEL_MANAGER_INBOUND_PROPERTY_NOT_FOUND" }` | `propertyId` does not resolve to a tenant property. |
| `422` | — | `{ error: "CHANNEL_MANAGER_INBOUND_ROOM_MAPPING_MISSING" }` | `(channel, externalListingId)` has no mapping in this property. Register one via the admin endpoint. |
| `503` | — | `CHANNEL_MANAGER_INBOUND_DISABLED` / `_MODE_INVALID` | Flags off. |

### Idempotency key

`tenantId::propertyId::channel::externalReservationId` (lowercased, trimmed).

- The same key on replay short-circuits to `*_replayed`.
- For conflicts, the overbooking_incidents table has a `UNIQUE
  (tenant_id, property_id, source_channel, external_reservation_id)` index
  that locks idempotency at the DB layer.

## Room mapping

External listings MUST be mapped to internal rooms before any inbound is
accepted. No "first room available" fallback — refusing to create a
reservation when the mapping is missing is intentional.

- **List**: `GET  /api/properties/:propertyId/channel-manager/inbound/mappings`
- **Register / update**: `POST /api/properties/:propertyId/channel-manager/inbound/mappings`
  Body: `{ channel, externalListingId, internalRoomId }`. Re-registering the
  same `(channel, externalListingId)` updates the `internalRoomId`.
- **Deactivate**: `DELETE /api/properties/:propertyId/channel-manager/inbound/mappings/:mappingId`

All three require an authenticated session with `channel:read` /
`channel:write` permission and `requireDbPropertyAccess` (so cross-tenant /
cross-property reads return 403/404).

### Optional env seed

`CHANNEL_MANAGER_INBOUND_ROOM_MAPPINGS` accepts a JSON array of
`{ tenantId, propertyId, channel, externalListingId, internalRoomId }` to
pre-seed the in-memory mapping store on boot. Useful for homologation
fixtures; production should manage mappings via the admin endpoints.

## What is NOT done by this endpoint

- **No real OTA call.** `CHANNEL_MANAGER_OUTBOX_WORKER_ENABLED` stays
  `false`. Reservations created here do not push availability back to
  Booking/Airbnb/Expedia.
- **No auto-cancellation** of conflicting reservations.
- **No auto-message** to the guest.
- **No rate change.**
- **No fake guest record** as a fallback — if `guestName` is missing the
  payload is rejected with 400.
- **No "first room" fallback** when mapping is missing.

## Audit log entries

| Event | When |
|---|---|
| `channel_manager_inbound_invalid` | Payload validation failed (400). |
| `channel_manager_inbound_mapping_missing` | Mapping lookup returned null (422). |
| `channel_manager_inbound_reservation_created` | New reservation persisted. |
| `channel_manager_inbound_incident_opened` | New overbooking incident. |
| `channel_manager_inbound_incident_replay` | Replay of an existing incident. |
| `channel_manager_inbound_replay` | Replay short-circuit (no DB write). |
| `channel_manager_inbound_mapping_registered` | Admin registered/updated a mapping. |
| `channel_manager_inbound_mapping_deactivated` | Admin deactivated a mapping. |

Audit logs use `sanitizeInboundForLogging` to redact `guestName`,
`guestEmail`, `guestDocument`, and `notes`. Channel + reservation ids are
fine to log.

## What's left for production

1. **Persistent inbound ledger** — currently process-local `Map`. A future
   migration `channel_manager_inbound_events` will give us cross-restart
   replay detection. The contract (idempotency key) is already DB-friendly.
2. **DB-backed room mapping** — same shape, just promote
   `channelManagerInboundRoomMappingStore` to a table.
3. **Webhook delivery retries** — the partner is responsible today; we
   accept that retries hit idempotency.
4. **Real OTA outbound sync** — closing availability on Booking after a
   ROOMIX-side reservation. Out of scope for the inbound layer.

## Tests

- `scripts/channel-manager-inbound-contract-smoke.ts` — 21 assertions
  against `server/channelManagerInboundContract.ts`.
- `scripts/channel-manager-inbound-mapping-smoke.ts` — 13 assertions
  against `server/channelManagerInboundRoomMapping.ts`.
- End-to-end (auth + DB) test requires Node 22+ and is part of the
  Railway CI run via `db-security-smoke` and `overbooking-incident-
  repository-smoke`.
