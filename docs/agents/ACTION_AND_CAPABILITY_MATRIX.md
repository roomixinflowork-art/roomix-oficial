# Roomix — Action & Capability Matrix

> Taxonomia oficial das ações de agente, aplicada em código por
> `server/agents/capabilityMatrix.ts` e consumida pelo Tool Gateway.
> Fonte de verdade da classificação `read / recommendation / internal_write / external_write`.

## Taxonomia

| Classe | Significado | Permitido nesta fase |
|---|---|---|
| `read` | Lê apenas dados autorizados; sem persistir novo estado de domínio. | ✅ dentro do contexto autenticado/autorizado |
| `recommendation` | Persiste recomendação **interna** (`agent_recommendations`). | ✅ superadmin, auditado, idempotente |
| `internal_write` | Escreve em store interno Roomix (não-domínio) sob política. | ✅ somente com permissão + auditoria + idempotência |
| `external_write` | Efeito **fora** do datastore Roomix (OTA, gateway, Channel Manager, comunicação externa, mutação de domínio). | ⛔ **bloqueado por padrão** |

## Regras aplicadas (via gateway)

- Nenhuma ferramenta é chamada por **nome vindo do frontend** sem resolver contra o registry (`isKnownAgentTool`).
- Nenhuma ferramenta confia em `tenant`/`hotel` fornecido pelo cliente — escopo vem do `AgentExecutionContext` resolvido no servidor.
- `external_write` é desabilitado por padrão; exigiria política + aprovação + auditoria (nenhuma ferramenta assim existe hoje).
- Toda chamada registra a **decisão de política** (allow/deny + motivo), sem segredos nem PII desnecessária.
- Chamadas mutáveis exigem idempotência.

## Matriz por ferramenta (13)

| Ferramenta | Classe | Superadmin | Property | Side-effect interno | Aprovação | Idempotência | External |
|---|---|---|---|---|---|---|---|
| getPropertyOverview | read | não | sim | não | não | não | não |
| getPropertyUsageScore | read | não | sim | não | não | não | não |
| getRateCoverageHealth | read | não | sim | não | não | não | não |
| getRoomInventoryHealth | read | não | sim | sim (`agent_recommendations`) | não | não | não |
| getAvailabilityCoverageHealth | read | não | sim | sim (`agent_recommendations`) | não | não | não |
| getBookingEngineReadinessHealth | read | não | sim | sim (`agent_recommendations`) | não | não | não |
| getPaymentsFinancialHealth | read | não | sim | sim (`agent_recommendations`) | não | não | não |
| getPropertyConfigurationHealth | read | não | sim | não | não | não | não |
| getReservationsHealth | read | não | sim | não | não | não | não |
| getPropertyUsersPermissionsHealth | read | não | sim | sim (`agent_recommendations`) | não | não | não |
| getFNRHComplianceStatus | read | não | sim | não | não | não | não |
| getTenantIsolationReport | read | **sim** + `audit:read` | não (codebase) | sim (`agent_recommendations`) | não | não | não |
| createFollowUpRecommendation | recommendation | **sim** | sim | sim (`agent_recommendations`) | não | **sim** | não |

## Capability matrix por agente (escopo)

Aplicada por `ROOMIX_AGENT_PERMISSION_MATRIX` + `canUseAgentTool` (`server/agents/agentRegistry.ts:99,185`):

| Agente | Acesso | read property | recommendation | external_write |
|---|---|---|---|---|
| roomix_property_ops_analyst | authorized_property_user | 11 tools | createFollowUpRecommendation (superadmin) | ⛔ |
| roomix_security_auditor | superadmin_only | users-perms, payments | getTenantIsolationReport (security) | ⛔ |
| roomix_system_mapper | superadmin_only | — | getTenantIsolationReport | ⛔ |
| roomix_client_assistant | authorized_property_user | 9 tools | — | ⛔ |

## Campos do registro (`ToolCapability`)

`tool, actionClass, externalSideEffect, requiresSuperadmin, requiresProperty, internalRecommendationSideEffect, internalWriteTarget, requiresApproval, requiresAudit, requiresIdempotency, enabled, description`.

## Invariantes garantidas

- `external_write` habilitado = **0** (`summarizeCapabilityMatrix().externalWriteEnabled === 0`).
- Toda ferramenta tem `requiresAudit = true`.
- Toda ferramenta mutável (`recommendation`/`internal_write`/side-effect) é coberta por idempotência/auditoria no gateway.
