# Plano Técnico — Approval & Audit Boundary Hardening

> FASE 3. Deriva de [spec.md](./spec.md). **Domínio A, sandbox-only, SEM chamada ao
> Stripe.** Migrations **aditivas/reversíveis**. Reusa `approvalRequestsRepository`,
> `recordPersistentAuditLog`, `billingExternalRefsRepository`, `stripeProvider`
> (gates intactos) — **sem** reabrir o core nem editar arquivos protegidos.

## Camada B3.1 — Contrato de comando confiável

`server/billing/stripe/stripeProvisioningCommand.ts` (NOVO): tipo
`StripeSandboxProvisioningCommand` **sanitizado**: `operationType`
(`create_customer`/`create_subscription`), `billingAccountId`, `subscriptionId?`,
`planCode?`, `provider:'stripe'`, `environment:'sandbox'`, `approvalRequestId`,
`requestedBy`, `deterministicIdempotencyKey`, `correlationId`, `runId`, `timestamp`.
Construtores puros (`buildCustomerCommand`/`buildSubscriptionCommand`) que **derivam** a
idempotency key via `buildIdempotencyKey` (provider) e validam campos. **Nunca** segredo/
payload/cartão/e-mail/CPF/CNPJ/PII. Mapeamento `operationType → actionType` esperado
(constantes exportadas).

## Camada B3.2 — Resolvedor confiável de aprovação

`server/billing/stripe/approvalResolver.ts` (NOVO): `resolveApprovalForCommand(deps,
context, command)`. Usa `approvalStore.getById(context, command.approvalRequestId)`
(**fonte persistida**, tenant-scoped). Valida e **vincula**:
- `status === 'approved'`; rejeita inexistente/pendente/negada/expirada.
- **expiração** explícita (`expiresAt` no passado → rejeita, mesmo se `approved`).
- **revogação** = `status != 'approved'` (rejected/expired/pending) **ou** operação
  `cancelled`.
- `actionType === expected(operationType)`.
- `targetEntityType/Id` ↔ `billingAccountId`/`subscriptionId` do comando.
- `payload.provider==='stripe'`, `payload.environment==='sandbox'`.
- `payload.idempotencyKey === command.deterministicIdempotencyKey` (recomputada).
- **consumo incompatível**: se já houver operação com esta idempotency key vinculada a
  **outro** comando/approval → rejeita; mesma → idempotente (B3.3).
Retorna `ValidatedApproval` (resultado **confiável**) ou lança `ApprovalValidationError`
(código tipado: `APPROVAL_NOT_FOUND`/`NOT_APPROVED`/`EXPIRED`/`REVOKED`/`ACTION_MISMATCH`/
`ENTITY_MISMATCH`/`ENVIRONMENT_MISMATCH`/`PROVIDER_MISMATCH`/`IDEMPOTENCY_MISMATCH`/
`REPLAY_INCOMPATIBLE`). **Nunca** aceita "proof" do caller como autoridade.

## Camada B3.3 — Operação persistente e idempotente

Migration **aditiva** `billing_provisioning_operations` (PG `040` / SQLite `041`):
`id, idempotency_key, provider, environment, operation_type, approval_request_id,
billing_account_id, subscription_id, plan_code, state, attempt, external_object_type,
external_object_id, sanitized_error, correlation_id, requested_by, created_at,
updated_at`. **UNIQUE(provider, environment, idempotency_key)**; índices por
`approval_request_id` e `(provider, environment, state)`. Sem DROP/RENAME/backfill; sem
FK destrutiva; **zero** Domínio B.

Estados (lowercase, coerente com a convenção do projeto — `pending`/`approved`/`none`):
`requested` · `approval_validated` · `audit_recorded` · `ready_for_external_execution`
· `external_succeeded` · `external_failed_retryable` · `external_failed_final` ·
`persistence_recovery_required` · `cancelled`.

`server/db/billingProvisioningOperationsRepository.ts` (NOVO): `upsertByIdempotencyKey`
(idempotente — retorna existente se a chave já existe, **bloqueia** se vinculada a comando
incompatível), `transitionState`, `getByIdempotencyKey`, `recordExternalResult` (futuro),
`markRecoveryRequired`, `cancel`. Dual SQLite/Postgres.

## Camada B3.4 — Auditoria persistente obrigatória (fail-closed)

`persistAudit` **injetável obrigatório** (não no-op). O default de wiring futuro delega a
`recordPersistentAuditLog` (que sanitiza). Regras:
1. Registrar **intenção** antes da futura escrita (`...operation.requested`).
2. Registrar **aprovação validada** (`...approval.validated`).
3. Registrar **bloqueio**/erro sanitizado (gate/validação).
4/5. Registrar sucesso/falha externa (modelado para B.4).
6. **Nunca** segredo/chave/assinatura/payload/e-mail/nome/telefone/CPF/CNPJ/endereço/cartão.
7. **Não** usar logger em memória como substituto da auditoria persistente.
8. **Falha** da auditoria inicial → **bloqueia** a operação (estado não avança para
   `ready_for_external_execution`; lança erro tipado).

## Camada B3.5 — Fronteira de execução futura (DESABILITADA)

`server/billing/stripe/stripeSandboxExecutionBoundary.ts` (NOVO):
`executeApprovedStripeSandboxOperation(deps, context, command)`:
1. valida **config sandbox** (sem exigir write-enabled; **não** escreve);
2. resolve approval da **fonte persistente** (B3.2);
3. **upsert** da operação (B3.3) — idempotente; se já `external_succeeded`, retorna sem
   reexecutar;
4. **auditoria persistente obrigatória** (B3.4, fail-closed);
5. valida **idempotência** (chave determinística);
6. **prepara o comando** (deriva a idempotency key; **não** chama o provider gated nem a
   rede);
7. transiciona até `ready_for_external_execution` e **retorna** o estado.
**NUNCA** chama Stripe; **NUNCA** habilita flags; **NUNCA** cria Customer/Subscription. O
provider mantém seus gates. **B.4** apenas conectará esta fronteira ao provider + endpoint,
**sem** duplicar regra de aprovação/auditoria.

## Integração com o provisioning service (B.2)

O `stripeProvisioningService` ganha um caminho **opcional** para receber uma
`ValidatedApproval` (em vez do `HumanApprovalProof` truthiness). Edição **cirúrgica**:
aceitar a aprovação validada como prova mais forte; preservar 100% do comportamento e
testes da B.2. **Sem** chamada Stripe nesta fase (a integração é só de contrato).

## Paralelizável vs sequencial

| Paralelo (arquivos distintos) | Sequencial |
|---|---|
| migration PG ∥ SQLite ∥ command contract | repo de operações depois das migrations |
| ADR-006 ∥ ADR-007 ∥ runbook | resolver depois do command + approval store |
| | boundary depois de resolver + repo + audit |
| | smoke depois da boundary |

**Regra de orquestração:** agentes paralelos **não** editam o mesmo arquivo.

## Riscos & mitigação

- **Confiar no caller** → resolver SEMPRE busca do store; `ValidatedApproval` só nasce
  da validação.
- **Replay** → binding actionType+entity+payloadHash+idempotency key + operação UNIQUE.
- **Auditoria perdida** → fail-closed (bloqueia antes de qualquer futura escrita).
- **Chamar Stripe sem querer** → a fronteira para em `ready`; nunca chama prepare gated/
  fetch; smoke prova 0 chamadas.
- **Editar protegido** → tudo em módulos novos; `AuthContext`/`recordPersistentAuditLog`
  só **importados** (type/call), nunca editados.
- **Migration destrutiva** → só CREATE TABLE IF NOT EXISTS aditiva.
