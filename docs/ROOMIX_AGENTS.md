# ROOMIX Agents

## Overview

ROOMIX Agents is an internal ROOMIX layer exposed inside the SaaS only for platform users. The SaaS frontend never calls the Channel Manager directly.

Flow:

1. Frontend calls `/api/properties/:propertyId/roomix-agents/...`.
2. SaaS backend validates session, property access, plan/feature and superadmin role.
3. SaaS backend calls `server/channelManagerClient.ts`.
4. `channelManagerClient` calls the ROOMIX Channel Manager in API mode or returns contract-faithful mock data in mock mode.

The service token is server-only. Tokens, passwords, OTPs and raw credentials must not be returned to the frontend or logged.

## Current Agents

| Code | Name | Category | Visibility |
| --- | --- | --- | --- |
| `channel-intake` | Channel Intake Agent | Channel Manager | Internal |
| `channel-mapping` | Channel Mapping Agent | Channel Manager | Internal |
| `preflight-readiness` | Preflight Readiness Agent | Property Operations | Internal |
| `rates-availability` | Rates & Availability Agent | Rates & Availability | Internal |
| `holiday-events` | Holiday & Events Agent | Rates & Availability | Internal |
| `inventory-health` | Inventory Health Agent | Inventory | Internal |
| `reservation-map-monitor` | Reservation Map Monitor Agent | Reservations | Internal |
| `payment-status` | Payment Status Agent | Property Operations | Internal |
| `property-setup` | Property Setup Agent | Property Operations | Internal |
| `security-isolation` | Security & Isolation Agent | Security | Internal |
| `messaging-automation` | Messaging Automation Agent | Communications | Documented / recommendation-only |
| `pricing-assistant` | Tariff Assistant | Customer Assistive | Future / plan-gated |
| `property-setup-assistant` | Property Setup Assistant | Customer Assistive | Future / plan-gated |
| `availability-assistant` | Availability Assistant | Customer Assistive | Future / plan-gated |
| `channel-assistant` | Channel Assistant | Customer Assistive | Future / plan-gated |
| `reservation-assistant` | Reservation Assistant | Customer Assistive | Future / plan-gated |

Note: the prompt mentioned 14 agents, but the expected list contains 15. The SaaS mock now exposes the full expected list of 15, with the customer-facing assistants disabled/plan-gated.

## SaaS Endpoints

All endpoints are scoped by `propertyId` and must validate property access before calling the Channel Manager.

- `GET /api/properties/:propertyId/roomix-agents`
- `POST /api/properties/:propertyId/roomix-agents/:agentCode/run`
- `GET /api/properties/:propertyId/roomix-agents/runs`
- `GET /api/properties/:propertyId/roomix-agents/runs/:runId`
- `GET /api/properties/:propertyId/roomix-agents/tasks`
- `GET /api/properties/:propertyId/roomix-agents/connection-intakes`
- `POST /api/properties/:propertyId/roomix-agents/connection-intakes`
- `GET /api/properties/:propertyId/roomix-agents/connection-intakes/:intakeId`
- `GET /api/properties/:propertyId/roomix-agents/connection-intakes/:intakeId/triggers`
- `POST /api/properties/:propertyId/roomix-agents/connection-intakes/:intakeId/run-triggers`
- `POST /api/properties/:propertyId/roomix-agents/trigger-jobs/:jobId/run`
- `POST /api/properties/:propertyId/roomix-agents/trigger-jobs/:jobId/retry`

## Permissions

Current internal module requirements:

- authenticated session;
- property access through the SaaS property guard;
- `channel:read` or `channel:write`, depending on the action;
- Channel Manager included for the property;
- `SUPER_ADMIN_ROOMIX` via the backend `requireSuperadmin` guard.

Common customer users do not see the Roomix Agents module in the frontend and receive 403 from backend routes if they try to call internal agent endpoints with property access.

Future customer assistants should be released behind explicit plan/feature flags and separate permission rules.

## Messaging Automation Agent

`messaging-automation` is documented as a recommendation-only agent for the communication automation layer.

Allowed:

- suggest reservation communication templates;
- identify missing automation rules;
- warn about broken or unknown variables;
- suggest better copy;
- recommend when to use e-mail, WhatsApp or push.

Forbidden without human approval:

- sending any message;
- activating an automation;
- changing a template or rule;
- enabling WhatsApp/push/e-mail real providers.

This agent is not wired to real sending in this step.

## Channel Manager Integration

`server/channelManagerClient.ts` maps SaaS calls to Channel Manager internal endpoints:

- `/api/internal/roomix/agents`
- `/api/internal/roomix/properties/:externalPropertyId/agents/:agentCode/run`
- `/api/internal/roomix/properties/:externalPropertyId/agents/runs`
- `/api/internal/roomix/agents/runs/:runId`
- `/api/internal/roomix/properties/:externalPropertyId/agents/tasks`
- `/api/internal/roomix/connection-intakes/:intakeId/triggers`
- `/api/internal/roomix/connection-intakes/:intakeId/run-triggers`
- `/api/internal/roomix/agent-triggers/jobs/:jobId/run`
- `/api/internal/roomix/agent-triggers/jobs/:jobId/retry`

The SaaS backend maps local `propertyId` to the Channel Manager external property id before these calls.

## Allowed And Forbidden Actions

Allowed:

- read operational context;
- analyze readiness, mappings, tasks and runs;
- prepare recommendations;
- prepare tasks and messages;
- run diagnostics in mock/API mode for platform users.

Forbidden without explicit human approval:

- changing reservations;
- changing rates or availability;
- changing channel configuration;
- changing payments;
- exposing credentials, service tokens, passwords or OTP codes;
- logging raw sensitive payloads.

## Mock/API Mode

Mock mode returns safe local data and mirrors the shape used by the real Channel Manager endpoints.

API mode uses the server-only Channel Manager client and service token headers configured in the SaaS backend environment.

The frontend must work in both modes without knowing which mode is active.

## Local Validation

Use a superadmin session and validate:

- the sidebar shows "Agentes Roomix";
- the Agents, Executions, Tasks and Connection Requests tabs load;
- running a diagnostic returns JSON and a translated toast;
- run details open without raw technical payloads;
- trigger endpoints return JSON;
- a common customer user does not see the internal module and receives 403 on backend routes.

Also verify Tarifas e Disponibilidade:

- properties without room types show the initial empty state;
- local mock tariffs/seasons are not shown to common customers when inventory is missing;
- rate actions remain blocked until room types exist.
