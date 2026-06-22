# Spec: Stripe Sandbox Controlled Execution Wiring Readiness — Roomix Billing

> Feature `005`. Hierarquia: [Constituição](../../.specify/memory/constitution.md)
> → [001](../001-billing-payments-core-foundation/spec.md) → [002](../002-stripe-sandbox-subscription-sync/spec.md)
> → [003](../003-stripe-sandbox-controlled-provisioning/spec.md) → [004](../004-stripe-sandbox-approval-audit-boundary/spec.md)
> → **esta spec** → [plan](./plan.md) → [tasks](./tasks.md) → [analysis](./analysis.md)
> → [ADR-008](./adr-008-execution-endpoint-and-dry-run.md).
>
> **Domínio A apenas.** **Sandbox-only, DRY-RUN-ONLY, ZERO chamada ao Stripe.**
> **NÃO** monta rota em `server.ts` (WIP protegido). **NUNCA** toca o Domínio B
> (`payment_gateway_connections`/`payment_records`/`payment_webhook_events`/Mercado
> Pago/Infinite Pay/Roomix Direct).

## Objetivo

Preparar a **camada de execução controlada** para operações Stripe sandbox **já
aprovadas e prontas** (`ready_for_external_execution`, produzidas pela B.3), de forma
**testável e segura**, **sem** escrita externa real e **sem** montar rota em produção:
contrato HTTP seguro · autorização administrativa (RBAC existente) · carga da operação
**persistida** · validação de estado no banco · auditoria persistente de **intenção**
(fail-closed) · **executor dry-run** (sem SDK/fetch) · resposta sanitizada · registrador
de rota **isolado** + app Express de teste · **dry-run obrigatório por padrão**.

A B.4 **reutiliza** a fronteira/validação da B.3 (DP-B4-13) — **não** duplica o
`ApprovalResolver` nem cria caminho paralelo de aprovação.

## Estado herdado (reusar, não reinventar)

- `billing_provisioning_operations` + `billingProvisioningOperationsRepository`
  (`getByIdempotencyKey`, `transitionState`, máquina de estados ADR-007). **Falta** um
  `getById(operationId)` público → **adição aditiva** (sem schema novo, sem migration).
- B.3: `stripeSandboxExecutionBoundary` (chega a `ready_for_external_execution`),
  `approvalResolver` (autoridade da aprovação), auditoria persistente fail-closed.
- Auth: middleware anexa `req.security: AuthContext` (`buildAuthContext`); admin =
  `securityRole === 'SUPER_ADMIN_ROOMIX'`; `SecurityError(status, code)`.
- `recordPersistentAuditLog` (sanitiza via `sanitizeAuditDetails`).

## Escopo funcional (in)

- **Contrato HTTP** `POST /internal/billing/stripe/sandbox/operations/:operationId/execute`
  (conceitual; **não montado** em `server.ts`). Body vazio ou só `{ "mode": "dry_run" }`.
- **Porta de autorização administrativa** (reusa RBAC/owner-access existente; injetável).
- **Carga + validação** da operação persistida (por ID; fonte de verdade).
- **Auditoria de intenção** persistente (fail-closed).
- **Executor dry-run** (valida gates; **não** chama SDK/fetch/Stripe; retorna plano
  sanitizado; **não** avança estado para `external_*`).
- **Registrador de rota isolado** `registerStripeSandboxExecutionRoutes(app, deps)`.
- **App Express de teste** isolado + smoke offline.

## Fora de escopo (proibido)

Alterar `server.ts`/`server/security.ts`/`src/App.tsx`; montar endpoint em produção/
staging real; deploy/commit/push; **chamar Stripe**; habilitar escrita Stripe; rodar
smoke remoto; criar Customer/Subscription/Invoice/Product/Price/PaymentIntent; checkout/
portal; alterar preço/plano/MRR/acesso; marcar invoice paid; tocar Roomix Direct/Domínio
B; persistir payload bruto; registrar segredo/token/assinatura/e-mail/CPF/CNPJ/telefone/
endereço/cartão.

## Regras obrigatórias (FASE 1)

1. Uma requisição HTTP **nunca** fornece `ValidatedApproval` como autoridade.
2. Uma requisição **nunca** fornece idempotency key livremente para alterar o comando
   persistido.
3. A operação é carregada **exclusivamente** pelo identificador persistido (`:operationId`).
4. O **estado** da operação é validado **no banco**.
5. **Apenas** operações em `ready_for_external_execution` avançam para tentativa de execução.
6. Operações concluídas/canceladas/finalizadas/em recovery **não** podem ser executadas
   sem fluxo explícito.
7. O operador deve ter **permissão administrativa apropriada** (RBAC existente).
8. O handler usa o **actor autenticado do backend** (`req.security`), **nunca** um actor
   do body.
9. A ação gera **auditoria persistente** antes de qualquer futura chamada externa.
10. Nesta fase, o resultado é **dry-run** e **não** chama o provider Stripe.
11. O response **não** contém segredo/payload/preço sensível/PII/IDs desnecessários.
12. O módulo está **pronto para montagem futura** em `server.ts`, mas **não** é montado.
13. A **validação de approval da B.3 permanece autoridade** (não duplicar).
14. **Nenhum** dado comercial é alterado.
15. **Nenhum** dado do Domínio B é acessado.

## Critérios de aceitação (mensuráveis)

- **CA-B4-1** (body-locked): o endpoint **rejeita** `approvalRequestId`/`idempotencyKey`/
  `actor`/`provider`/`environment`/`billingAccountId`/`subscriptionId`/`planCode`/Stripe
  ID/flags/URLs no body; aceita só `{ mode: 'dry_run' }` (ou vazio).
- **CA-B4-2** (actor confiável): autorização usa `req.security` (autenticado); actor do
  body é ignorado; sem permissão → rejeitado (sanitizado).
- **CA-B4-3** (operação fonte de verdade): carrega por `:operationId`; rejeita
  inexistente/provider≠stripe/ambiente≠sandbox/estado≠ready/cancelada/terminal/
  inconsistente; usa **só** a idempotency key persistida.
- **CA-B4-4** (audit fail-closed): auditoria de intenção persistida **antes** do dry-run;
  falha de auditoria **bloqueia** (não avança); auditoria **sanitizada**.
- **CA-B4-5** (dry-run): **não** chama Stripe/SDK/fetch; **não** cria Customer/
  Subscription/Invoice; **não** altera plano/MRR/acesso/invoice paid/refs externas;
  **não** avança estado para `external_*`; retorna **plano sanitizado**.
- **CA-B4-6** (response limpo): **sem** segredo/PII/payload/IDs desnecessários; sem stack.
- **CA-B4-7** (isolado): registrador montável em app de teste isolado (sem porta pública/
  rede); **não** monta em `server.ts`; smokes anteriores verdes.

## Fronteiras

- **Sempre:** actor de `req.security`; operação persistida como fonte de verdade; RBAC
  existente; auditoria fail-closed; dry-run; Domínio A.
- **Perguntar antes:** montar em `server.ts`; habilitar escrita; staging real; qualquer
  chamada Stripe.
- **Nunca:** approval/idempotency-key/actor do body; chamar Stripe; alterar comercial;
  Domínio B; segredo/PII/payload em response/log/audit; deploy/commit/push.

## Clarify (FASE 2)

- **DP-B4-1:** `server.ts` não é alterado (WIP protegido).
- **DP-B4-2:** a rota é comprovada em **app Express isolado**, sem porta pública/deploy.
- **DP-B4-3:** B.4 é **dry-run-only**; nenhuma chamada Stripe.
- **DP-B4-4:** o actor vem da autenticação/middleware confiável (`req.security`), nunca do body.
- **DP-B4-5:** a **operação persistida** é fonte de verdade para approval/contexto/
  provider/ambiente/idempotency key.
- **DP-B4-6:** a futura **B.5** poderá habilitar **uma** operação sandbox sob flags
  explícitas, só após o wiring real + revisão humana.
- **DP-B4-7:** a montagem futura **não** elimina a revalidação de permissão administrativa
  na entrada.

## Success Criteria

Pronto para Checkpoint B4 quando: contrato HTTP rejeita tudo do body exceto `mode`; RBAC
reusado via `req.security`; operação carregada por ID e validada no banco (só ready
avança); auditoria de intenção fail-closed; executor dry-run sem Stripe/efeito comercial;
registrador isolado provado em app Express de teste; smoke B.4 offline verde + anteriores
verdes; tsc sem erros **novos**; `server.ts` intocado; árvore limpa; **sem** commit/deploy.

## Open Questions

A montagem real em `server.ts` (acima do `express.json()` global, com o middleware de
auth real) e a habilitação de **uma** execução sandbox ficam para a **B.5**, após
consolidação do WIP de `server.ts` e revisão humana.
