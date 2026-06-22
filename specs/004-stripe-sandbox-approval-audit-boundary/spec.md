# Spec: Stripe Sandbox Approval & Audit Boundary Hardening — Roomix Billing

> Feature `004`. Hierarquia: [Constituição](../../.specify/memory/constitution.md)
> → [001 (fundação)](../001-billing-payments-core-foundation/spec.md)
> → [002 (sync)](../002-stripe-sandbox-subscription-sync/spec.md)
> → [003 (provisioning)](../003-stripe-sandbox-controlled-provisioning/spec.md)
> → **esta spec** → [plan](./plan.md) → [tasks](./tasks.md) → [analysis](./analysis.md)
> → [ADR-006](./adr-006-trusted-approval-resolution.md) → [ADR-007](./adr-007-provisioning-operations-and-mandatory-audit.md).
>
> **Domínio A apenas.** **Sandbox-only, SEM qualquer chamada ao Stripe nesta fase.**
> **NUNCA** toca o Domínio B (`payment_gateway_connections`/`payment_records`/
> `payment_webhook_events`/Mercado Pago/Infinite Pay/Roomix Direct).

## Objetivo

Fechar as **duas lacunas intencionais** da Fase B.2 **antes** de qualquer wiring real
de endpoint ou escrita remota:

1. **Aprovação confiável:** a autorização de uma escrita externa **não pode** confiar
   num objeto "proof" entregue pelo caller. Ela deve ser **buscada e validada pelo
   backend** numa fonte persistente (`approval_requests`), vinculada ao **comando
   exato**.
2. **Auditoria persistente obrigatória:** toda operação de provisionamento deve ter
   auditoria persistida **antes** (intenção + aprovação validada) e **depois** (resultado
   ou falha sanitizada) de qualquer futura tentativa externa; se a auditoria inicial
   **não** puder ser persistida, a operação **falha fechada** (fail-closed).

Esta fase cria uma **fronteira de comando segura** para futuras ações sandbox, mas
**NÃO executa** nenhuma chamada ao Stripe (para em `ready_for_external_execution`).

## Modelo herdado (reusar, não reinventar)

- `approval_requests` (`approvalRequestsRepository`): `id`, `actionType`,
  `targetEntityType/Id`, `payload`+`payloadHash` (hash canônico), `status`
  (`pending`/`approved`/`rejected`/`expired`), `expiresAt` (+ auto-expira pendentes),
  e o ciclo de execução `executionStatus` (`none`/`executing`/`executed`/`failed`)
  com `markExecutionStarted` (só avança de `none`/`failed`) e `markExecutionResult`.
  Acesso via `getById(context, id)` (tenant-scoped + role-checked).
- `recordPersistentAuditLog(db, input)` (`tenantRepository`): grava em `audit_logs`,
  **sanitizando** metadata via `sanitizeAuditDetails`.
- `stripeProvisioningService` (B.2): hoje valida aprovação por **truthiness**
  (`isApprovalValid`) e tem audit **opcional no-op** — as 2 lacunas.
- `stripeProvider`: gates de escrita já existem (não mudam).

## Escopo funcional (in)

- **Contrato de comando** sanitizado `StripeSandboxProvisioningCommand`.
- **ApprovalResolver** confiável: busca persistida + valida e **vincula ao comando**.
- Tabela aditiva **`billing_provisioning_operations`** (chave por idempotency key) +
  repositório idempotente.
- **Auditoria persistente obrigatória** (fail-closed) antes da futura escrita; modelo
  de auditoria do resultado/falha depois.
- **Fronteira de execução futura desabilitada** `executeApprovedStripeSandboxOperation`
  (para em `ready_for_external_execution`; **nunca** chama Stripe).
- Testes/smokes **offline**; contrato de wiring futuro documentado.

## Fora de escopo (proibido)

Executar **qualquer** chamada ao Stripe; criar Customer/Subscription/Invoice (real ou
sandbox); habilitar `STRIPE_SANDBOX_WRITE_ENABLED`; rodar smoke remoto; ligar webhook
em `server.ts`; montar endpoint de produção; checkout/Stripe.js/cartão; alterar
preço/plano/MRR/acesso/suspensão; tocar Roomix Direct/Mercado Pago/Infinite Pay/
Domínio B; persistir payload bruto; registrar segredo/assinatura/e-mail/telefone/CPF/
CNPJ/endereço/PII; **commit/push/deploy**; editar `server.ts`/`server/security.ts`/
`src/App.tsx`.

## Regras obrigatórias (FASE 1)

1. **Nenhuma escrita externa pode confiar apenas no objeto de aprovação do caller.**
2. A aprovação deve ser **buscada e validada pelo backend** em fonte persistente.
3. A aprovação deve estar **vinculada ao comando exato** que pretende autorizar.
4. Validar, no mínimo (quando aplicável): **ação**, **status**, **ambiente**,
   **billing account**, **subscription**, **plano**, **provider**, **idempotency key**,
   **ator solicitante**, **expiração**, **ausência de revogação**, **ausência de
   consumo incompatível**.
5. Uma aprovação válida para uma operação **não autoriza outra operação diferente**.
6. Repetir a **mesma** operação com a **mesma** idempotency key **pode** ser permitido
   idempotentemente.
7. **Reutilizar** aprovação em operação **diferente** deve **falhar**.
8. **Auditoria persistente** deve ocorrer **antes** de qualquer futura escrita externa.
9. **Auditoria persistente** deve registrar resultado final ou falha sanitizada **após**
   a tentativa (modelado para a B.4).
10. Se a auditoria inicial **não** puder ser persistida, a futura escrita externa
    **falha fechada**.
11. Sucesso externo + falha de persistência local posterior → **recuperação idempotente**
    (sem criar duplicidade no Stripe), via correlação por idempotency key.
12. A camada de comando **não** altera plano, MRR, acesso ou status de pagamento.
13. A camada **não** chama Stripe nesta fase.
14. A camada **não** toca o Domínio B.

## Vínculo aprovação × comando (como)

- **operationType** (`create_customer`/`create_subscription`) → **actionType**
  esperado (ex.: `billing.stripe.customer.provision` / `billing.stripe.subscription.provision`).
- **targetEntityType/Id** da aprovação ↔ `billingAccountId`/`subscriptionId` do comando.
- **payload** da aprovação carrega `{provider:'stripe', environment:'sandbox',
  operationType, billingAccountId, subscriptionId?, planCode?, idempotencyKey}` — o
  resolver **recomputa** a idempotency key determinística do comando e exige igualdade;
  o `payloadHash` canônico detecta payload adulterado.
- **status='approved'** + **não expirada** + **executionStatus** compatível (consumo).

## Critérios de aceitação (mensuráveis)

- **CA-B3-1** (resolver confiável): approval **inexistente/pendente/negada/expirada/
  revogada** → rejeitada (erro tipado); o resolver **busca** do store, não confia no caller.
- **CA-B3-2** (binding): approval de **ação/billing account/subscription/ambiente/
  provider/idempotency key diferente** → rejeitada.
- **CA-B3-3** (replay): **mesma** approval+comando+idempotency key → **retry idempotente**;
  **mesma** approval em operação **diferente** → rejeitada.
- **CA-B3-4** (audit fail-closed): falha ao persistir a auditoria **inicial** → operação
  **bloqueada** antes de qualquer (futura) escrita; auditoria é **sanitizada** (sem PII/
  segredo/payload).
- **CA-B3-5** (recovery): estado de **recuperação** pós-sucesso externo é modelado de
  forma idempotente (correlação por idempotency key), sem nova criação.
- **CA-B3-6** (sem efeito): a camada **não** chama Stripe, **não** altera plano/MRR/
  acesso/invoice paid, **não** habilita flags de escrita.
- **CA-B3-7** (segregação): **zero** referência ao Domínio B; `server.ts` intocado;
  migrations **aditivas** aplicam em SQLite temp.

## Fronteiras

- **Sempre:** validar aprovação na fonte persistente; vincular ao comando exato;
  auditar antes; idempotência por chave determinística; sandbox + Domínio A.
- **Perguntar antes:** qualquer live/escrita; wiring de endpoint; habilitar flags;
  editar arquivos protegidos.
- **Nunca:** confiar em proof do caller; chamar Stripe nesta fase; PII/segredo/payload
  em log/DB; deploy/commit/push.

## Clarify (FASE 2)

- **DP-B3-1:** sem clientes reais; **nenhuma** escrita Stripe nesta fase.
- **DP-B3-2:** wiring em `server.ts` segue **bloqueado** (WIP protegido).
- **DP-B3-3:** validação de aprovação fica num **serviço confiável do backend**, mesmo
  quando a rota futura fornecer um `approvalRequestId`.
- **DP-B3-4:** aprovação **vinculada ao comando + idempotency key** (anti-replay).
- **DP-B3-5:** auditoria persistente é **pré-condição** para futuras escritas.
- **DP-B3-6:** falha de persistência pós-sucesso externo → **retry idempotente**, nunca
  nova criação sem correlação.
- **DP-B3-7:** nenhuma decisão comercial derivada automaticamente do Stripe.

## Success Criteria

Pronto para Checkpoint B3 quando: ApprovalResolver valida da fonte persistente e bloqueia
todos os casos inválidos/replay; `billing_provisioning_operations` (aditiva) suporta
idempotência + estados + recuperação; auditoria persistente obrigatória fail-closed;
fronteira de execução **para em ready** (zero Stripe); smoke B.3 offline verde + smokes
anteriores verdes; tsc sem erros **novos**; árvore limpa; **sem** commit/push/deploy.

## Open Questions

O modelo de `approval_requests` não tem estado **`revoked`** nativo — "revogação" é
tratada como `status != 'approved'` no momento da resolução (rejected/expired/pending) e
como estado `cancelled` na operação. Um estado de revogação dedicado pode ser avaliado
numa fase futura se necessário.
