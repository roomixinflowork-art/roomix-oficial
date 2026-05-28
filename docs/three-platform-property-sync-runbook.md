# Three-Platform Property Sync — Runbook

End-to-end runbook for ROOMIX property creation flowing across the three
services that live in the Railway project `triumphant-quietude`.

## Contracted channels — canonical contract (2026-05-28 update)

When a property is created in the Console, the operator picks a set of
sales channels. Those channels must flow as the **contracted set** down
the chain — the Channel Manager only provisions ChannelConnections for
what was actually contracted (no more fabricating 4 PREPARED stubs per
property).

**Console** sends in the POST `/api/properties` body:

```json
{
  "name": "...",
  "enabledChannels": ["BOOKING", "AIRBNB"],   // top-level, CM enum
  "metadata": {
    "selectedChannels": ["booking", "airbnb", "romix-direct", "google-hotel"],
    "contractedChannelCount": 4
  }
}
```

The Console-internal ids include `romix-direct`, `google-hotel`, and
`wubook`. The first is auto-provisioned by the CM as the native channel;
the last two are Console-only intent (no CM enum yet) and stay in
metadata for audit only.

**SaaS** normalizes either source and forwards the canonical OTA list to
the Channel Manager via `channelManagerClient.provisionProperty`:

```ts
const CM_OTA = ["BOOKING", "AIRBNB", "EXPEDIA", "HOSTELWORLD"];
// req.body.enabledChannels OR mapped req.body.metadata.selectedChannels
```

`channelManagerClient` no longer defaults to `["BOOKING","AIRBNB"]` — an
empty list now means "no OTA channels contracted" instead of silently
provisioning two.

**Channel Manager** receives the contracted list and creates a
`ChannelConnection` only for each member (plus ROOMIX_DIRECT, the
native channel). Status starts as `PREPARED` ("contratado, aguardando
setup"); transitions to `ACTIVE` only when a real connection is made.
The frontend now separates contracted-with-status from active-only and
shows "Nenhum canal contratado ainda" when the property has no
contracts.

The diagnostic endpoint `GET /api/properties/:id/channel-manager/sync-status`
exposes both `contractedChannels` (CM enum) and `contractedChannelsRaw`
(Console ids) plus a whitelisted slice of the original creation payload
(`propertyMetadata`) for the Console's "Ver informações completas"
drawer. The whitelist is hard-coded server-side — no arbitrary metadata
ever escapes.

---

## Services

| Service (Railway) | URL | Role |
|-------------------|-----|------|
| `roomix-oficial` | https://roomix.com.br | ROOMIX SaaS (customer-facing) |
| `roomix-channel-manager` | https://managerroomix.com.br | ROOMIX Channel Manager (internal) |
| `roomixconsole_plataform` | https://plataformroomixconsole.com | ROOMIX Platform Console (internal) |

The Console is independent and proxies its `/api/*` calls to the SaaS via
Vite (`VITE_ROOMIX_API_BASE`). The SaaS owns property data and is the
source of truth. The Channel Manager mirrors every property via the
internal provision endpoint.

---

## Required environment variables — by service

### `roomix-oficial` (SaaS)

Production must have ALL of these for SaaS → CM sync to actually fire:

| Variable | Required value | What it does |
|----------|----------------|--------------|
| `CHANNEL_MANAGER_MODE` | `api` (NEVER `mock` in prod) | `mock` returns synthetic success without contacting the CM — silent and catastrophic. |
| `CHANNEL_MANAGER_BASE_URL` | `https://managerroomix.com.br` | Where the provision/resync calls are sent. |
| `CHANNEL_MANAGER_SERVICE_TOKEN` | match CM `ROOMIX_INTERNAL_SERVICE_TOKEN` | Server-only auth header `x-roomix-service-token`. |
| `CHANNEL_MANAGER_TIMEOUT_MS` | `10000` (default ok) | Axios timeout. |
| `CHANNEL_MANAGER_WEBHOOK_SECRET` | random 64 hex | Validates incoming webhooks from CM. |
| `ROOMIX_DEFAULT_WORKSPACE_ID` | `ws-<tenantId>` per tenant, or omitted | The CM enforces 1 OmnicsWorkspace per tenant — keep stable across properties. |
| `NODE_ENV` | `production` | Enables the startup warning if MODE=mock. |
| `DATABASE_URL` | Railway-provided Postgres URL | Never hardcode. |
| `FRONTEND_ORIGIN` | `https://roomix.com.br` | CSRF allow-list (the Console proxy rewrites `Origin` to this). |

LLM (placeholder — adapter not wired in this phase):

| Variable | Required value | What it does |
|----------|----------------|--------------|
| `ROOMIX_AGENT_LLM_PROVIDER` | `anthropic` | Future provider selection. |
| `ROOMIX_AGENT_LLM_MODEL` | `claude-opus-4-20250514` (default) | Future model id. |
| `ROOMIX_AGENT_LLM_ENABLED` | `false` until adapter ships | Boolean gate for real upstream calls. |
| `ANTHROPIC_API_KEY` | (not set until adapter ships) | Anthropic SDK key — server-only. |

### `roomix-channel-manager` (CM)

| Variable | Required value | What it does |
|----------|----------------|--------------|
| `ROOMIX_INTERNAL_SERVICE_TOKEN` | match SaaS `CHANNEL_MANAGER_SERVICE_TOKEN` | Token accepted at `/api/internal/roomix/*`. |
| `OMNICS_INTERNAL_SERVICE_TOKEN` | independent secret | Legacy Omnics path — keep separate from ROOMIX token. |
| `CHANNEL_MANAGER_PROVIDER_MODE` | `simulator` | OTA outbound mode. Does NOT affect provision endpoint. |
| `CREDENTIAL_ENCRYPTION_KEY` | random AES-256 key | Encrypts OTA credentials at rest. |
| `BOOKING_REAL_ENABLED` | `false` | Hard gate for Booking live integration. |
| `KILL_SWITCH` | `false` | Emergency stop for all outbound traffic. |
| `DRY_RUN` | `false` (when ready) | OTA dry-run guard. |
| `SEED_DEMO_DATA` | `false` in production | Prevents seed properties from being created. |
| `DATABASE_URL` | Railway-provided Postgres URL | Never hardcode. |

### `roomixconsole_plataform` (Console)

| Variable | Required value | What it does |
|----------|----------------|--------------|
| `VITE_ROOMIX_API_BASE` | `https://roomix.com.br` | Vite proxy target. Cookies stay first-party because the proxy rewrites `Origin`. |
| `VITE_PLATFORM_CONSOLE_DEMO_DATA` | unset or `false` in prod | When `true`, falls back to bundled mock dataset. Production NEVER. |
| `PORT` | Railway-provided | Vite preview honors `$PORT`. |

---

## How to verify env vars are correct (without exposing values)

Use Railway CLI to compare values by SHA-256 hash. Run from the project
root (must already be linked via `railway link`):

```powershell
# SaaS side — pull values into a temp file, never echo, only check
$saasFile = New-TemporaryFile
railway variable list --service roomix-oficial --kv | Out-File -FilePath $saasFile.FullName -Encoding utf8
$cmFile = New-TemporaryFile
railway variable list --service roomix-channel-manager --kv | Out-File -FilePath $cmFile.FullName -Encoding utf8

$saasVars = @{}; Get-Content $saasFile.FullName | ForEach-Object { if ($_ -match '^([A-Z0-9_]+)=(.*)$') { $saasVars[$matches[1]] = $matches[2] } }
$cmVars = @{}; Get-Content $cmFile.FullName | ForEach-Object { if ($_ -match '^([A-Z0-9_]+)=(.*)$') { $cmVars[$matches[1]] = $matches[2] } }

function HashShort($v) {
  $h = [System.Security.Cryptography.SHA256]::Create().ComputeHash([System.Text.Encoding]::UTF8.GetBytes($v))
  ([BitConverter]::ToString($h) -replace '-','').Substring(0,12).ToLower()
}

# Tokens must hash to the same value
"SaaS CHANNEL_MANAGER_SERVICE_TOKEN  hash=$(HashShort $saasVars['CHANNEL_MANAGER_SERVICE_TOKEN'])"
"CM   ROOMIX_INTERNAL_SERVICE_TOKEN   hash=$(HashShort $cmVars['ROOMIX_INTERNAL_SERVICE_TOKEN'])"
"MATCH? $($saasVars['CHANNEL_MANAGER_SERVICE_TOKEN'] -eq $cmVars['ROOMIX_INTERNAL_SERVICE_TOKEN'])"

# Mode + URL must be the expected production values
"MODE==api? $($saasVars['CHANNEL_MANAGER_MODE'] -eq 'api')"
"BASE_URL==https://managerroomix.com.br? $($saasVars['CHANNEL_MANAGER_BASE_URL'] -eq 'https://managerroomix.com.br')"

Remove-Item $saasFile.FullName -Force; Remove-Item $cmFile.FullName -Force
```

Never print the variable values themselves. The SHA-256 prefix is
irreversible and safe to share for matching.

---

## Diagnostic flow when "property created but not in Channel Manager"

### Step 1 — Use the diagnostic endpoint

Authenticated GET (cookie session, superadmin role) on the SaaS:

```
GET /api/properties/{propertyId}/channel-manager/sync-status
```

Response shape:

```json
{
  "propertyId": "prop-abc",
  "externalPropertyId": "ROOMIX-PROP-ABC",
  "tenantId": "tenant-xyz",
  "externalWorkspaceId": "ws-tenant-xyz",
  "channelManager": {
    "mode": "api",
    "baseUrlConfigured": true,
    "serviceTokenConfigured": true
  },
  "latestSync": {
    "eventType": "channel_manager_resync",
    "at": "2026-05-27T18:42:00.000Z",
    "status": "synced",
    "error": null,
    "trigger": "manual_resync_button"
  }
}
```

The Platform Console renders this in the property right-sidebar
("Sync Channel Manager" panel) and exposes a "Reenviar ao Channel
Manager" button that POSTs to `/api/properties/{id}/channel-manager/resync`.

### Step 2 — Interpret `latestSync.status`

| `status` | `eventType` | Meaning | Next action |
|----------|-------------|---------|-------------|
| `synced` | `property_created` or `channel_manager_resync` | OK — last attempt reached the CM. | Verify in CM `Property` table. |
| `failed` | `property_created_with_delayed_provisioning` | Create succeeded on SaaS, CM call threw. | Read `latestSync.error` for the redacted code. |
| `failed` | `channel_manager_resync_failed` | Manual resync attempt failed. | Same. |
| `null` | — | No CM event ever recorded. | Check if `channelManagerClient.provisionProperty` ran at all (logs). |

### Step 3 — Map the redacted error code

`channelManagerClient` throws `CHANNEL_MANAGER_<STATUS>` — full message
is never propagated (no hostnames, no tokens). Decode:

| Code | Root cause | Action |
|------|-----------|--------|
| `CHANNEL_MANAGER_401` | Token mismatch | Re-hash both tokens (see verification block above) and re-issue if needed. |
| `CHANNEL_MANAGER_403` | Permission / tenant scope | Check `x-roomix-permissions` header — code sends `view,request_channel,direct_reservation,sync_event,pricing_rules,preflight,test_connection,agent_run`. |
| `CHANNEL_MANAGER_400` | Schema validation | `roomixPropertyProvisionSchema` rejected payload. Most likely cause: empty `externalAccountId` (SaaS sends `property.organizationId` — if null the schema's `min(1)` fires). |
| `CHANNEL_MANAGER_404` | Endpoint not deployed | CM may be on an older revision. Confirm `roomix-channel-manager` latest deploy is at commit ≥ `5e74171`. |
| `CHANNEL_MANAGER_429` | Rate limit | Default 120 req/min/token. Backoff and resync manually. |
| `CHANNEL_MANAGER_5xx` | CM internal error | Check Railway logs of `roomix-channel-manager`. |
| `CHANNEL_MANAGER_UNAVAILABLE` | Network / DNS | Verify `https://managerroomix.com.br` is reachable from the SaaS Railway service. |

### Step 4 — Use "Reenviar" from the Console

Console → Properties → select property → "Reenviar ao Channel Manager".
This calls `POST /api/properties/:id/channel-manager/resync` (idempotent,
superadmin-only, returns 502 with the redacted `cmError` on failure).

### Step 5 — Confirm in the CM database

```bash
railway connect Postgres-JM-Z   # the CM postgres service
```

```sql
SELECT code, name, "tenantId", "createdAt", "updatedAt"
FROM "Property"
WHERE code = 'ROOMIX-{propertyId-uppercase}';

SELECT method, route, "statusCode", result, "createdAt"
FROM "OmnicsInternalCallLog"
WHERE route LIKE '/internal/roomix/properties/provision%'
ORDER BY "createdAt" DESC
LIMIT 20;
```

`OmnicsInternalCallLog` records every internal call with status code +
redacted result label (`ROOMIX_PROPERTY_PROVISIONED`,
`INVALID_SERVICE_TOKEN`, etc) — this is the authoritative log of what
actually hit the CM.

---

## Anthropic (deferred)

The LLM provider stub at [`server/agents/llmProvider.ts`](../server/agents/llmProvider.ts)
already reads `ROOMIX_AGENT_LLM_*` and `ANTHROPIC_API_KEY` / `CLAUDE_API_KEY`
but never makes an upstream call. To activate (out of scope for this
runbook):

1. Implement an Anthropic Messages adapter behind `runAgentReasoning()`.
2. Add `@anthropic-ai/sdk` to the SaaS dependencies.
3. Set `ANTHROPIC_API_KEY` in Railway (`roomix-oficial`) — never commit.
4. Set `ROOMIX_AGENT_LLM_ENABLED=true` only after the adapter is reviewed.

Frontend continues to read `getPublicLlmConfig()` — `{ configured, enabled, provider, model }` — and never sees the key.

---

## What NOT to do

- ❌ Set `CHANNEL_MANAGER_MODE=mock` in production — silent provisioning failure.
- ❌ Send `x-roomix-service-token` from the browser — server-only.
- ❌ Create properties directly on the CM — they must flow from the SaaS.
- ❌ Flip `BOOKING_REAL_ENABLED=true` without approval — opens OTA outbound.
- ❌ Rotate `ROOMIX_INTERNAL_SERVICE_TOKEN` on only one side — rotate both atomically.
- ❌ Print env values to the chat / PR / screenshot — hash-compare instead.

---

## Quick reference — files touched by this contract

| Repo | File | Role |
|------|------|------|
| SaaS | `server.ts` (create/edit/resync/sync-status routes around L3835–L4011) | HTTP boundary |
| SaaS | `server/channelManagerClient.ts` | Server-to-server client + mock-mode warning |
| SaaS | `docs/three-platform-property-sync-runbook.md` (this file) | Operator-facing runbook |
| CM | `server/src/modules/roomix/roomix.routes.ts` (L231 provision) | Provision endpoint |
| CM | `server/src/modules/omnics/omnics-auth.service.ts` | Token validation + rate limit |
| CM | `docs/roomix-saas-property-sync-contract.md` | Authoritative contract |
| Console | `src/platform-console/services/platformConsoleApi.ts` | API client |
| Console | `src/platform-console/views/Properties.tsx` (`CmSyncStatusPanel`) | Sidebar panel + Reenviar |
