# ADR-008 — Endpoint de execução interna, fonte-de-verdade persistida e dry-run-only

- **Status:** Aceito (Fase B.4)
- **Data:** 2026-06-21
- **Relacionado:** [spec 005](./spec.md) · [ADR-006](../004-stripe-sandbox-approval-audit-boundary/adr-006-trusted-approval-resolution.md) · [ADR-007](../004-stripe-sandbox-approval-audit-boundary/adr-007-provisioning-operations-and-mandatory-audit.md) · Constituição Art. II/IV

## Contexto

A B.4 prepara a camada HTTP que, no futuro (B.5), disparará uma operação Stripe sandbox
**já aprovada e pronta** (`ready_for_external_execution`, B.3). O risco central de um
endpoint de execução é a **superfície de entrada**: um caller poderia tentar fornecer a
própria aprovação, idempotency key, actor, provider ou ambiente para forçar/alterar uma
execução. A B.4 fecha isso **antes** de existir qualquer rota real ou escrita.

## Decisão

### D1 — A operação persistida é a ÚNICA fonte de verdade

O handler carrega a operação por `:operationId` (path param sanitizado) via
`operationsStore.getById` e deriva **tudo** dela: approvalRequestId, provider, environment,
operationType, billingAccountId, subscriptionId, planCode e a **idempotency key persistida**.
O **request body não fornece** nenhum desses dados. O body é aceito **apenas** como
`{ mode?: 'dry_run' }`; qualquer outra chave → `REQUEST_FIELD_FORBIDDEN`. (CA-B4-1/3.)

### D2 — Actor do backend confiável, RBAC reusado

O actor vem de `req.security: AuthContext` (anexado pelo middleware confiável,
`buildAuthContext`), **nunca** do body. A autorização reusa a convenção existente
(`securityRole === 'SUPER_ADMIN_ROOMIX'`) via uma **porta injetável** `ExecutionAuthorizer`
— **não** um RBAC paralelo. Sem permissão → `SecurityError(403, 'EXECUTION_FORBIDDEN')`.
A montagem futura (B.5) **não** elimina essa revalidação na entrada (DP-B4-7). (CA-B4-2.)

### D3 — A autoridade da aprovação é da B.3 (não duplicar)

A B.4 **não** re-resolve a aprovação: a prova de que a aprovação foi validada é o **estado
persistido** `ready_for_external_execution` (produzido pela B.3, que validou approval +
auditou). A B.4 só executa operações nesse estado; concluídas/canceladas/finalizadas/em
recovery são rejeitadas (`OPERATION_NOT_READY`). (DP-B4-13; CA-B4-3.)

### D4 — Dry-run-only (nenhuma chamada Stripe nesta fase)

O executor valida os gates e produz um **plano de execução sanitizado** a partir do
registro local — **sem** SDK/fetch/API, **sem** criar objetos, **sem** alterar refs
externas/fatura/MRR/acesso/plano. **Não** transiciona a operação para `external_*` (fica
`ready_for_external_execution`). O response marca `mode: 'dry_run'` e `executed: false` —
dry-run **nunca** parece execução real. (CA-B4-5.)

### D5 — Auditoria de intenção fail-closed

Antes do dry-run, persiste auditoria sanitizada (actor, operationId, operationType,
provider, environment, mode, correlationId, timestamp, outcome). Se a auditoria **não**
persistir, a ação **falha fechada** (`AUDIT_PERSISTENCE_FAILED`) e nada avança. **Nunca**
grava segredo/token/assinatura/e-mail/CPF/CNPJ/telefone/endereço/cartão/payload. (CA-B4-4.)

### D6 — Registrador isolado, montagem futura documentada

`registerStripeSandboxExecutionRoutes(app, deps)` é **interno**, com `express.json`
**escopado à rota** (não toca o JSON global), middleware de auth + `ExecutionAuthorizer`
**injetados**, respostas **sanitizadas** (sem stack/detalhe de approval). **Não** monta
sozinho, **não** escuta porta, **não** dispara provider. A montagem real em `server.ts`
(acima do `express.json()` global, com o middleware de auth real) fica documentada para a
**B.5**, após consolidação do WIP. Provado em **app Express isolado** de teste. (CA-B4-7.)

## Consequências

- A superfície de entrada é mínima: só `operationId` (path) + `mode` (body). Nada
  sensível é aceito do cliente.
- Reuso total da B.3 (operações/auditoria/aprovação) e da auth existente — sem caminhos
  paralelos.
- Reversível: módulos novos + um `getById` aditivo (leitura) no store da B.3; **sem**
  migration; `server.ts` intocado.
- B.5 só precisa montar o registrador + ligar o provider real sob flags + revisão humana,
  sem reescrever regra de entrada/aprovação/auditoria.

## Alternativas rejeitadas

- **Aceitar approval/idempotencyKey/actor no body** → era o risco principal; rejeitado (D1/D2).
- **Re-resolver a aprovação na B.4** → duplicaria a autoridade da B.3; rejeitado (D3).
- **Executar (não dry-run) já** → violaria o escopo sandbox/sem-Stripe; rejeitado (D4).
- **Montar em `server.ts` agora** → arquivo protegido (WIP); rejeitado (D6, fica p/ B.5).
