# ADR-006 — Resolução confiável de aprovação (fetch-and-validate, não caller-proof)

- **Status:** Aceito (Fase B.3)
- **Data:** 2026-06-21
- **Relacionado:** [spec 004](./spec.md) · [ADR-005](../003-stripe-sandbox-controlled-provisioning/adr-005-controlled-provisioning-and-remote-smoke-gating.md) · Constituição Art. IV

## Contexto

Na Fase B.2 o `stripeProvisioningService` aceitava um `HumanApprovalProof`
(`{approvalId, actionType}`) e validava apenas por **truthiness** (`isApprovalValid`).
O próprio review adversarial da B.2 marcou isso como fronteira de design: a "prova" vinha
do **caller**, sem conferência contra a fonte persistida. A B.3 fecha essa lacuna **antes**
de qualquer wiring real.

## Decisão

### D1 — Buscar e validar na fonte persistida (nunca confiar no caller)

`resolveApprovalForCommand` **busca** o `approval_request` via
`approvalStore.getById(context, approvalRequestId)` (tenant-scoped, role-checked) e
**valida**. O objeto entregue pelo caller **nunca** é autoridade — no máximo fornece o
`approvalRequestId`. O resultado confiável é um `ValidatedApproval` que **só nasce** da
validação bem-sucedida.

### D2 — Vínculo aprovação × comando (binding multifator)

A aprovação é aceita **apenas** se casar com o comando exato:
- `status === 'approved'` (rejeita inexistente/pendente/negada/expirada);
- `expiresAt` no futuro (revalidado mesmo para `approved`);
- `actionType === expected(operationType)` (`create_customer →
  billing.stripe.customer.provision`; `create_subscription →
  billing.stripe.subscription.provision`);
- `targetEntityType/Id` ↔ `billingAccountId`/`subscriptionId`;
- `payload.provider==='stripe'` e `payload.environment==='sandbox'`;
- `payload.idempotencyKey === command.deterministicIdempotencyKey` (recomputada via
  `buildIdempotencyKey`);
- o `payload_hash` canônico detecta payload adulterado.

Cada falha tem **código tipado** (`APPROVAL_NOT_FOUND`/`NOT_APPROVED`/`EXPIRED`/`REVOKED`/
`ACTION_MISMATCH`/`ENTITY_MISMATCH`/`ENVIRONMENT_MISMATCH`/`PROVIDER_MISMATCH`/
`IDEMPOTENCY_MISMATCH`/`REPLAY_INCOMPATIBLE`), sanitizado.

### D3 — Anti-replay e consumo

Reusar uma aprovação válida em **operação diferente** falha (o binding não casa). A
**mesma** operação com a **mesma** idempotency key é idempotente (uma linha em
`billing_provisioning_operations`, UNIQUE por chave). Uma operação `cancelled` ou cuja
aprovação não está mais `approved` é tratada como **revogada** (a convenção atual não tem
estado `revoked` dedicado — ver Open Questions da spec).

### D4 — Reuso do modelo existente (não inventar campos)

Reaproveita `action_type`, `target_entity_type/id`, `payload_hash`, `status`,
`expires_at` e o ciclo `execution_status` do `approval_requests`. Os campos que o modelo
**não** tem nativamente (provider/environment/idempotencyKey) viajam no `payload`
canônico (já hasheado), sem alterar o schema de aprovações.

## Consequências

- Autorização passa a depender da **fonte de verdade persistida**, não do caller.
- Replay e troca de operação ficam bloqueados por construção.
- Reversível: nenhum schema de aprovação alterado; a B.3 só **lê** aprovações.
- A rota futura (B.4) só fornece `approvalRequestId` + `AuthContext`; a regra fica no
  backend confiável (não duplicada na rota).

## Alternativas rejeitadas

- **Confiar no `HumanApprovalProof` do caller** → era a lacuna; rejeitada.
- **Adicionar colunas provider/idempotencyKey em `approval_requests`** → mudança no core
  de aprovações; desnecessária (payload canônico resolve); rejeitada.
- **Validar na rota (server.ts)** → arquivo protegido + regra espalhada; rejeitada (fica
  no serviço confiável).
