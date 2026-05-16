# Roomix Agent Instructions

This repository is the Roomix SaaS platform. Agents must treat it as a multi-tenant hospitality system with accounts, properties, users, reservations, guests, rooms/units, rates, availability, check-in/FNRH, integrations and automations.

## Mandatory Safety Rules

- Always preserve tenant isolation.
- Never read or write `propertyId`, `accountId`, `reservationId`, guest, payment, integration or user data without backend authorization.
- Never trust tenant, account, workspace or property scope coming from the client; derive authority from the authenticated session and backend guards.
- Use `security-and-hardening` and `roomix-multitenant-security` for any change involving property data, reservations, guests, users, payments, integrations, logs or LLM context.
- Never expose secrets, API keys, service tokens, cookies, passwords, payment credentials, raw documents or raw FNRH payloads to the frontend, logs or LLM providers.
- Destructive or critical actions require explicit human approval. The first Roomix Agent phase is read-only.
- Run or consult `roomix_security_auditor` before adding any agent capability that can write, trigger automations, send communications, mutate reservations, change payments, connect channels or touch FNRH production flows.

## Required Workflow

- Use `using-agent-skills` to choose the relevant workflow.
- Use `spec-driven-development` for large features or architecture changes.
- Use `planning-and-task-breakdown` for multi-layer work.
- Use `incremental-implementation` for changes touching more than one file.
- Use `test-driven-development` for critical business rules, authorization and tenant isolation.
- Use `frontend-ui-engineering` and `roomix-agent-ui` for visual changes.
- Use `api-and-interface-design` for endpoints, services, providers and tool contracts.
- Use `documentation-and-adrs` when adding architecture, migrations, providers or public contracts.

## Roomix Engineering Rules

- Preserve the existing design system, Tailwind tokens, component conventions and operational UI tone.
- Consult existing code, migrations and docs before proposing entities, tables, endpoints or business rules.
- Prefer existing stores/repositories and security helpers over custom query paths.
- Keep LLM context minimal and sanitized; send summaries and counts instead of raw PII.
- Treat security auditor findings conservatively: distinguish confirmed controls, confirmed risks, inconclusive points and missing tests.
- Keep agent tools read-only until an explicit human-approval workflow and tenant-isolation smoke coverage exist.
- Any change in route/API/tool/repository that manipulates `accountId`, `propertyId`, `reservationId`, `guestId`, `paymentId`, channel, integration or FNRH data must pass `npm run agent:security:gate` before it is considered ready.
- Deliver tests or clear validation evidence with every non-trivial change.

## Verification Expectations

- For backend API work: run TypeScript checks and the relevant smoke/API test.
- For frontend work: run TypeScript checks and a build; visually verify when practical.
- For tenant/security work: prove out-of-scope access is denied.
- For migrations: run or document the migration command and include rollback/risk notes.
