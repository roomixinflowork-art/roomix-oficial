# Roomix Channel Manager Agent E2E Integration

## Overview

This document describes the end-to-end flow between **Roomix SaaS** and **Roomix Channel Manager** for channel connection via agents, with focus on Booking.com.

---

## Architecture

```
Frontend (React)
    |
    | POST /api/properties/:propertyId/channel-manager/intakes
    v
Roomix SaaS (server.ts)
    |
    | channelManagerClient.ts
    | Headers: x-roomix-service-token, x-roomix-tenant-id, x-roomix-workspace-id
    v
Roomix Channel Manager (Fastify)
    |
    | /api/internal/roomix/...
    | /api/connection-intakes/...
    | /api/agents/...
    v
Agent Brain (heuristic | llm | hybrid | mock)
    |
    v
OTA Connector (Booking.com, Airbnb, etc.)
```

**Key rule**: Frontend never calls the Channel Manager directly. All requests go through the SaaS backend, which adds server-only service token authentication.

---

## Endpoint Contract Map

### SaaS API (frontend calls) -> Channel Manager Internal API

| SaaS Route | CM Internal Route | Purpose |
|---|---|---|
| `POST /api/properties/:id/channel-manager/intakes` | `POST /api/internal/roomix/properties/:externalPropertyId/connection-intakes` | Create intake |
| `POST .../intakes/:intakeId/submit` | `POST /api/internal/roomix/connection-intakes/:id/submit` | Submit for analysis |
| `GET .../intakes/:intakeId` | `GET /api/internal/roomix/connection-intakes/:id` | Get intake details |
| `GET .../intakes` | `GET /api/internal/roomix/properties/:externalPropertyId/connection-intakes` | List intakes |
| `POST .../intakes/:intakeId/credentials` | `POST /api/internal/roomix/connection-intakes/:id/credentials` | Save credentials |
| `POST .../intakes/:intakeId/listings` | `POST /api/internal/roomix/connection-intakes/:id/listings` | Add listing |
| `POST .../intakes/:intakeId/listings/extract` | `POST /api/internal/roomix/connection-intakes/:id/listings/extract-ids` | Extract listing IDs |
| `POST .../mapping-suggestions/generate` | `POST /api/internal/roomix/connection-intakes/:id/mapping-suggestions/generate` | Generate mappings |
| `POST .../mapping-suggestions/:sid/approve` | `POST /api/internal/roomix/connection-intakes/:id/mapping-suggestions/:sid/approve` | Approve mapping |
| `POST .../mapping-suggestions/:sid/reject` | `POST /api/internal/roomix/connection-intakes/:id/mapping-suggestions/:sid/reject` | Reject mapping |
| `POST .../challenges/:cid/submit-code` | `POST /api/internal/roomix/connection-intakes/:id/challenges/:cid/submit-code` | Submit OTP code |
| `GET .../agent-runs` | `GET /api/internal/roomix/properties/:externalPropertyId/agents/runs` | List agent runs |
| `GET .../agent-tasks` | `GET /api/internal/roomix/properties/:externalPropertyId/agents/tasks` | List agent tasks |
| `GET .../agent-actions/pending` | `GET /api/internal/roomix/properties/:externalPropertyId/agents/actions/pending` | Pending actions |
| `POST .../agents/:agentCode/run` | `POST /api/internal/roomix/properties/:externalPropertyId/agents/:agentCode/run` | Run agent |
| `GET .../channel-summary` | `GET /api/internal/roomix/properties/:externalPropertyId/summary` | Property summary |

---

## Full Connection Flow (Booking.com)

### Phase A: SaaS Property Setup

1. Superadmin or tenant owner creates property
2. Creates room types with capacity, base occupancy
3. Creates rooms (units) linked to room types
4. Launches rate templates, seasons, rate applications
5. Configures restrictions (min nights, stop-sell, closed to arrival/departure)
6. Configures additional charges, meal plans, tax rules

### Phase B: Connection Request

1. User opens Roomix Channel Manager section (requires entitlement)
2. Creates connection intake: `POST /api/properties/:propertyId/channel-manager/intakes`
   - Payload: requesterName, requesterWhatsapp, requesterEmail, desiredChannels: ["BOOKING"], listingMappings (optional)
3. Saves credentials: `POST .../intakes/:intakeId/credentials`
   - Payload: channelCode: "BOOKING", username, password
   - **Password is NOT stored in SaaS** - only username/metadata captured in SaaS mock mode; full credentials sent encrypted to Channel Manager credential vault
4. Adds listings: `POST .../intakes/:intakeId/listings`
   - Payload: channelCode, listingUrl or listingId, roomTypeId, roomTypeName, roomId, roomName
5. Extracts listing IDs: `POST .../intakes/:intakeId/listings/extract`
   - Channel Manager uses regex per channel (e.g., Booking.com: `/hotelid|property_id[=_/](\d+)/`)
6. Generates mapping suggestions: `POST .../mapping-suggestions/generate`
   - Channel Manager uses fuzzy matching (name similarity, type, capacity)
   - Returns suggestions with confidence score (0-100)
7. User reviews and approves/rejects mapping suggestions
8. Submits intake: `POST .../intakes/:intakeId/submit`
   - Status: DRAFT -> ANALYSIS_IN_PROGRESS (SaaS mock) / SUBMITTED (CM real)

### Phase C: Channel Manager Processing

1. Intake received and registered
2. `onIntakeSubmitted()` creates trigger jobs for applicable agents
3. Agents run automatically based on conditions:
   - `if-missing-info`: Credential or listing missing for any channel
   - `if-otp-required`: OTP challenge detected
   - `if-ready`: All channels have credential, listing with ID, and approved/applied mapping
4. Agent brain processes each step (heuristic by default, optionally LLM-augmented)
5. OTP challenge created if needed - status: REQUIRED -> REQUESTED_FROM_CLIENT -> SUBMITTED
6. Tasks and actions created for human review

### Phase D: Return to SaaS

1. SaaS polls or reads: intakes, runs, tasks, triggers, pending actions
2. UI shows: intake status, OTP challenges, mapping suggestions, task list
3. User can: approve mappings, submit OTP codes, retry trigger jobs
4. Preflight readiness check validates: property active, all mappings done, credentials valid

---

## Agents Involved in Booking.com Flow

### Channel Manager Agents (execution)

| Code | Name | Role | Risk |
|---|---|---|---|
| `channel-intake` | Channel Intake Agent | Validates connection requests, identifies missing info | LOW |
| `channel-mapping` | Channel Mapping Agent | Suggests room type mappings between OTA listings and Roomix units | LOW |
| `preflight-readiness` | Preflight Readiness Agent | Checks property readiness for distribution | LOW |
| `rates-availability` | Rates & Availability Agent | Analyzes rates, availability, pricing readiness | LOW |
| `holiday-events` | Holiday & Events Agent | Reviews seasonal rules and holiday pricing | LOW |
| `inventory-health` | Inventory Health Agent | Checks room types, units, inventory mapping health | LOW |
| `reservation-map-monitor` | Reservation Map Monitor | Monitors reservation signals | LOW |
| `payment-status` | Payment Status Agent | Reviews payment status signals | LOW |
| `property-setup` | Property Setup Agent | Checks property setup completeness | LOW |
| `security-isolation` | Security & Isolation Agent | Tenant/workspace/property isolation checks | HIGH |

### Customer-Facing Assistants (future, disabled by default)

| Code | Name | Category |
|---|---|---|
| `pricing-assistant` | Assistente de Tarifas | customer-assistive |
| `property-setup-assistant` | Assistente de Configuracao da Propriedade | customer-assistive |
| `availability-assistant` | Assistente de Disponibilidade | customer-assistive |
| `channel-assistant` | Assistente de Canais | customer-assistive |
| `reservation-assistant` | Assistente de Reservas | customer-assistive |

---

## Brain / LLM Orchestrator

### Provider Modes

| Mode | Description | Requires API Key |
|---|---|---|
| `heuristic` | Rule-based only (default, always works) | No |
| `llm` | Pure LLM calls | Yes |
| `hybrid` | Heuristic first, LLM for complex decisions | Yes |
| `mock` | Test stub responses | No |

### Configuration

```env
ROOMIX_AGENT_BRAIN_MODE=heuristic
ROOMIX_AGENT_LLM_PROVIDER=none|mock|openai|anthropic
ROOMIX_AGENT_LLM_MODEL=claude-sonnet-4-20250514
ROOMIX_ANTHROPIC_API_KEY=           # Never commit
ROOMIX_AGENT_LLM_DAILY_BUDGET_USD=  # Cost guardrail
ROOMIX_AGENT_LLM_MAX_CALLS_PER_INTAKE=
```

### Brain Can

- Read sanitized context (no raw passwords)
- Analyze preflight readiness
- Recommend next steps
- Suggest mappings and rate adjustments
- Generate checklists and prepared messages

### Brain Cannot

- Access passwords in clear text
- Resolve OTP without human
- Modify rates or availability autonomously
- Connect channels without human approval
- Delete data or process payments

---

## Credential Security

1. Frontend submits credentials to SaaS backend only
2. SaaS backend forwards to Channel Manager via service token
3. Channel Manager stores in encrypted credential vault (AES encryption)
4. Credential metadata returned to SaaS: id, channelCode, username, receivedAt, status
5. **Password never appears in**: localStorage, API responses, logs, audit trails
6. Service token (`CHANNEL_MANAGER_SERVICE_TOKEN`) is server-only, never sent to frontend

### OTP Flow

1. Channel Manager detects OTP requirement during credential validation
2. Creates challenge: type (EMAIL_CODE, SMS_CODE, etc.), deliveryTargetMasked
3. Requests code from client via communication thread (WhatsApp/Email)
4. Client submits code through SaaS UI -> SaaS backend -> Channel Manager
5. Challenge expires after 10 minutes
6. Agent cannot invent, guess, or bypass OTP

---

## Sync Window Limits per Channel

| Channel | Max Sync Days | Window Size | Full Year Sync | Windowed Required |
|---|---|---|---|---|
| ROOMIX_DIRECT | 365 | 365 | Yes | No |
| BOOKING | 180 | 7 | No | Yes |
| AIRBNB | 365 | 30 | Yes | No |
| EXPEDIA | 365 | 30 | Yes | No |
| HOSTELWORLD | 180 | 30 | No | Yes |

For Booking.com with windowed sync:
- Window 1: days 0-7
- Window 2: days 7-14
- ... (26 windows total for 180 days)
- Each window gets its own sync job with independent status and retry

Configurable via env vars: `BOOKING_MAX_SYNC_DAYS`, `BOOKING_SYNC_WINDOW_SIZE_DAYS`, etc.

---

## What Runs Where

| Component | Runs in SaaS | Runs in CM |
|---|---|---|
| Property/room/rate CRUD | Yes | No |
| Channel Manager entitlement check | Yes | No |
| RBAC / superadmin gate | Yes | No |
| Intake creation (SaaS proxy) | Proxy | Yes |
| Credential encryption/storage | No | Yes |
| OTP challenge management | No | Yes |
| Listing extraction (regex) | No | Yes |
| Mapping suggestion (fuzzy) | No | Yes |
| Agent brain (heuristic/LLM) | No | Yes |
| Trigger jobs / agent runner | No | Yes |
| Sync jobs (rates/availability) | No | Yes |
| Booking.com connector | No | Yes |
| Agent run/task display | Yes (reads) | Yes (writes) |

---

## What is Mock vs Real

| Feature | SaaS Mock Mode | CM Mock/Heuristic | CM Real |
|---|---|---|---|
| Intake CRUD | In-memory map | Prisma/SQLite | Prisma/SQLite |
| Credentials | Only metadata | AES-encrypted vault | AES-encrypted vault |
| Listing extraction | Simple split | Regex per channel | Regex per channel |
| Mapping suggestions | Static mock | Fuzzy matching | Fuzzy + LLM |
| Agent runs | Static response | Rule-based execution | Rule + LLM |
| Booking.com API | Not called | Simulator | Real API (guarded) |
| Sync jobs | Not created | Created (simulator) | Created (real) |

---

## Testing with Booking.com (Safe Plan)

### Prerequisites

1. Test property fully configured in Roomix SaaS (room types, rooms, rates, restrictions)
2. `CHANNEL_MANAGER_MODE=api` in SaaS .env
3. Channel Manager running on `CHANNEL_MANAGER_BASE_URL`
4. Valid `CHANNEL_MANAGER_SERVICE_TOKEN` matching between both systems
5. Booking.com test/sandbox account credentials

### Steps

1. Create property in Roomix SaaS with room types, rooms, rates
2. Create connection intake for BOOKING channel
3. Submit Booking.com credentials (username + API key or password)
4. Add Booking.com listing URLs or property IDs
5. Extract listing IDs (automated regex)
6. Generate mapping suggestions
7. Review and approve mappings
8. Submit intake
9. Monitor agent trigger jobs
10. Handle OTP if required (human action)
11. Run preflight readiness check
12. Verify: all checks pass, no blockers
13. **DO NOT** open availability publicly without explicit human confirmation

### Safety Controls (Booking.com)

- `BOOKING_KILL_SWITCH=false` (global emergency stop)
- `BOOKING_PRODUCTION_KILL_SWITCH=true` (production locked by default)
- `BOOKING_MAX_DATE_RANGE_DAYS=7` (max 7 days per operation)
- `BOOKING_MAX_UNITS_PER_REQUEST=1` (1 unit per request)
- `BOOKING_MAX_OPERATIONS_PER_RUN=1` (1 operation per run)
- `BOOKING_DELTA_ONLY_GUARD=true` (only changed data)
- `BOOKING_DRY_RUN_SHADOW=true` (shadow mode)
- `BOOKING_ALLOWED_PROPERTY_IDS=RM-101` (whitelist)

### Steps Requiring Human Action

1. Providing Booking.com credentials
2. Submitting OTP code received via email/SMS
3. Reviewing and approving mapping suggestions
4. Approving agent actions flagged as `requiresApproval`
5. Confirming go-live / opening availability
6. Reviewing preflight readiness report

---

## Access Control

| Actor | Sees Internal Agents | Sees Assistants | Can Run Agents | Can Manage Intakes |
|---|---|---|---|---|
| SUPER_ADMIN_ROOMIX | Yes | Yes | Yes | Yes |
| TENANT_OWNER | No | By plan | No | Yes (own property) |
| PROPERTY_ADMIN | No | By plan | No | Yes (own property) |
| MANAGER | No | By plan | No | Read only |
| FRONT_DESK | No | No | No | No |
| VIEWER | No | No | No | No |

Channel Manager section requires entitlement (checked via: superadmin > feature_flag > subscription > env var).

---

## Risks and Pending Items

1. **No persistent credential storage in SaaS mock mode** - passwords discarded after metadata extraction. Documented as expected behavior.
2. **OTP flow is semi-manual** - agent can request but human must provide the code. No automation possible.
3. **Booking.com real API** requires production kill switch to be explicitly disabled.
4. **Sync window configuration** added but windowed job orchestration (creating individual jobs per window with independent retry) needs implementation in the sync engine.
5. **LLM brain** requires API key and budget configuration to activate. Default is heuristic-only.
6. **Customer-facing assistants** are disabled by default (enabled: false). Need plan/feature flag gating before activation.
7. **Webhook delivery** from Channel Manager to SaaS is in-memory with retry. Persistent delivery queue pending.

---

## Contract Field Reference

| Field | Source | Used By |
|---|---|---|
| `propertyId` | SaaS internal | SaaS only |
| `externalPropertyId` | SaaS generates (e.g., `ROOMIX-prop-01`) | Both systems |
| `tenantId` | SaaS backend (server-side) | Both (header) |
| `workspaceId` | SaaS backend (server-side) | Both (header) |
| `intakeId` | Channel Manager generates | Both |
| `listingId` | Extracted from URL by CM | Both |
| `externalListingId` | OTA property/listing ID | Both |
| `roomTypeId` | SaaS internal | SaaS, sent in intake |
| `roomId` | SaaS internal | SaaS, sent in intake |
| `roomixUnitId` | Channel Manager unit mapping | CM, returned in suggestions |
| `runId` | Channel Manager generates | Both |
| `taskId` | Channel Manager generates | Both |
| `jobId` | Channel Manager generates | Both |
| `challengeId` | Channel Manager generates | Both |

**Frontend never sends tenantId or organizationId** - SaaS backend resolves from authenticated session.
