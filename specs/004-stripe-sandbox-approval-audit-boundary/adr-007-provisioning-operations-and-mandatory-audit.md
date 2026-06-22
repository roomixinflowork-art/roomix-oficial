# ADR-007 — `billing_provisioning_operations` + auditoria persistente obrigatória (fail-closed)

- **Status:** Aceito (Fase B.3)
- **Data:** 2026-06-21
- **Relacionado:** [spec 004](./spec.md) · [ADR-006](./adr-006-trusted-approval-resolution.md) · [ADR-002](../002-stripe-sandbox-subscription-sync/adr-002-stripe-mapping-and-no-raw-payload.md) · Constituição Art. II

## Contexto

A B.3 precisa de (1) idempotência durável por **comando** (não por aprovação), (2) uma
**máquina de estados** para a futura execução externa (B.4) e recuperação, e (3)
**auditoria persistente obrigatória** antes/depois de qualquer escrita. O
`approval_requests.execution_status` é por-aprovação e grosso (`none/executing/executed/
failed`) — insuficiente para correlacionar **tentativas de comando** por idempotency key.

## Decisão

### D1 — Tabela aditiva `billing_provisioning_operations`

Chave natural: a **idempotency key determinística**. `UNIQUE(provider, environment,
idempotency_key)` garante **uma** operação por comando lógico → retry idempotente sem
duplicar no Stripe. Colunas: `id, idempotency_key, provider, environment, operation_type,
approval_request_id, billing_account_id, subscription_id, plan_code, state, attempt,
external_object_type, external_object_id, sanitized_error, correlation_id, requested_by,
created_at, updated_at`. Índices por `approval_request_id` e `(provider, environment,
state)`. **Aditiva** (CREATE TABLE IF NOT EXISTS); sem DROP/RENAME/backfill; sem FK
destrutiva; **zero** Domínio B. **Rollback:** drop da tabela (nenhum dado comercial).

### D2 — Estados (lowercase, coerentes com a convenção do projeto)

`requested` → `approval_validated` → `audit_recorded` → `ready_for_external_execution`
→ (**B.4**) `external_succeeded` | `external_failed_retryable` | `external_failed_final`;
`persistence_recovery_required` (sucesso externo + falha de persistência local) e
`cancelled` (revogação/abandono). Nomes em minúsculas para casar com `pending`/`approved`/
`none` já usados — **não** os UPPERCASE sugeridos no prompt (a convenção do projeto vence).

### D3 — Recuperação idempotente (regra 11)

Se uma futura escrita externa **suceder** mas a persistência local falhar, a operação vai
para `persistence_recovery_required`; o retry **reconcilia** pela idempotency key
(consulta o objeto já criado) em vez de criar de novo. A criação real é da B.4 — a B.3
**modela** o estado e o caminho, sem chamar Stripe.

### D4 — Auditoria persistente obrigatória (fail-closed)

A fronteira recebe um `persistAudit` **obrigatório** (não no-op). Sequência: `requested`
→ audita **intenção** → resolve aprovação → audita **approval.validated** → grava
`audit_recorded`. **Se a auditoria inicial lançar, a operação NÃO avança** para
`ready_for_external_execution` (bloqueio fail-closed, regra 10). O default de wiring (B.4)
delega a `recordPersistentAuditLog` (sanitiza via `sanitizeAuditDetails`). **Nunca** grava
segredo/assinatura/payload/e-mail/nome/telefone/CPF/CNPJ/endereço/cartão. **Proibido** usar
logger em memória como substituto.

## Consequências

- Idempotência e recuperação ficam **duráveis** e correlacionadas por comando.
- A auditoria deixa de ser opcional/no-op (lacuna #2 da B.2) e bloqueia em caso de falha.
- A B.4 conecta provider + endpoint **sem** reescrever aprovação/auditoria.
- Custo: uma tabela nova (aditiva, reversível) e um audit obrigatório por operação.

## Alternativas rejeitadas

- **Reusar `approval_requests.execution_status`** → por-aprovação, grosso, sem chave por
  comando; insuficiente; rejeitada.
- **Audit opcional/in-memory** → não satisfaz "persistente obrigatória" (regra 7/8);
  rejeitada.
- **Estados UPPERCASE do prompt** → divergiriam da convenção lowercase do projeto;
  rejeitados em favor de consistência (o prompt permite).
