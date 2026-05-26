# Channel Manager Inbound (Homologation)

**Status (2026-05-26):** Homologation mode is **LIVE** in production.
- `CHANNEL_MANAGER_INBOUND_ENABLED=true`
- `CHANNEL_MANAGER_INBOUND_MODE=homologation`
- `CHANNEL_MANAGER_OUTBOX_WORKER_ENABLED=false` (real OTA outbound stays off)
- HMAC signature gate verified live (401 without sig, 401 with bad sig).
- Migrations `030_overbooking_incidents` + `031_channel_manager_inbound`
  applied to Postgres production (verified via `[db:migrate]` log).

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

## How to compute the HMAC signature

```js
const crypto = require("crypto");
const body = JSON.stringify(payload);            // EXACT string sent in body
const sig  = crypto.createHmac("sha256", secret) // CHANNEL_MANAGER_WEBHOOK_SECRET
  .update(body)
  .digest("hex");                                // lowercase hex
// Header: x-roomix-signature: <sig>
```

Validator (server side) is `validateWebhookSignature` in `server/security.ts`.
Comparison uses `crypto.timingSafeEqual` against the same hex string.

### Signed request example (Node 18+, fetch)

```js
await fetch("https://roomix.com.br/api/webhooks/channel-manager/inbound", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "x-roomix-signature": sig,
  },
  body,
});
```

The shell `curl` equivalent works too, but be aware the signature ends up in
the process command line. Prefer the in-process fetch for tests against
production. Never commit the secret or the signature.

## Operator-runnable E2E script

`scripts/cm-inbound-e2e.ts` runs the 8 validation scenarios against
production homologation. It requires your **operator credentials** + the
webhook secret + a real propertyId/roomId from your tenant.

```
ROOMIX_BASE=https://roomix.com.br \
ROOMIX_EMAIL=superadmin@roomix.test \
ROOMIX_PASSWORD='your-password' \
CHANNEL_MANAGER_WEBHOOK_SECRET='your-secret' \
ROOMIX_E2E_PROPERTY_ID=<propertyId> \
ROOMIX_E2E_ROOM_ID=<roomId> \
npx tsx scripts/cm-inbound-e2e.ts
```

The script:
- logs in (no secret echoed),
- registers a mapping (channel=booking, listing=e2e-booking-room-001),
- sends 7 signed payloads (no-conflict, replay, mapping-missing,
  overbooking, replay-incident, dedup, plus two security gates),
- reads the ledger via the admin API and checks that the persisted
  outcomes match,
- prints a markdown table you can paste straight into Notion.

Output never contains the secret, the full HMAC signature, or guest PII.

The script does NOT delete what it creates. Clean up via UI:
- Mapeamento CM → desativar mapping de teste.
- Painel de reservas → cancelar a reserva de teste.
- Painel de overbooking → resolver/ignorar o incidente de teste.
- Lista de eventos inbound → dispensar o mapping-missing pendente.

## Checklist before flipping to production mode

1. ✅ Migration `031_channel_manager_inbound.sql` applied (current).
2. ✅ HMAC gate verified live (401 without/with bad signature).
3. ✅ `INBOUND_ENABLED=true` + `MODE=homologation` set (current).
4. Run end-to-end against a real test propertyId (operator-side):
   - Register a mapping via UI "Mapeamento CM" or admin API.
   - Send signed payload → expect 201 `reservation_created`.
   - Resend same payload → expect 200 `reservation_replayed` (no duplicate).
   - Send signed payload with unmapped listing → expect 422
     `mapping_missing`; verify it surfaces in the UI alerts.
   - Send signed payload with conflicting dates → expect 202
     `incident_opened`; verify badge + chip + panel.
5. Verify guest dedup: two reservations with the same email reuse the
   same `guestId`.
6. Verify tenant isolation: mapping/event/reservation in property A does
   not appear in property B.
7. Verify Railway logs do not contain PII or secret values.
8. Only then consider flipping `CHANNEL_MANAGER_INBOUND_MODE=production` —
   that requires explicit user approval and a new ADR.

## What's left for production

1. **Real OTA outbound sync** — closing availability on Booking after a
   ROOMIX-side reservation. Out of scope for the inbound layer.
2. **Race-elegant idempotency** — current UNIQUE constraint protects, but
   parallel webhooks may collide and 500 instead of replaying. A
   `INSERT ... ON CONFLICT DO NOTHING RETURNING` upgrade closes this.
3. **Document hash** — guest dedup by document mask (`***1234`) is good
   enough for homologation; production should hash the full document.
4. **Per-tenant allowlist** — currently the HMAC secret is global. A
   future addition of (`property_id`, `token_hash`) lets us rotate keys
   per integration.
5. **Phone-number guest dedup** — currently only email + document mask.

## Tests

- `scripts/channel-manager-inbound-contract-smoke.ts` — 21 assertions
  against `server/channelManagerInboundContract.ts`.
- `scripts/channel-manager-inbound-mapping-smoke.ts` — 13 assertions
  against `server/channelManagerInboundRoomMapping.ts`.
- End-to-end (auth + DB) test requires Node 22+ and is part of the
  Railway CI run via `db-security-smoke` and `overbooking-incident-
  repository-smoke`.
