# Plano Técnico — Controlled Execution Wiring Readiness

> FASE 3. Deriva de [spec.md](./spec.md). **Domínio A, sandbox-only, DRY-RUN-ONLY, ZERO
> Stripe.** **Sem** migration (reusa `billing_provisioning_operations`). **Sem** editar
> arquivos protegidos. Reusa B.3 (operações, auditoria, autoridade de aprovação).

## Camada B4.1 — Contrato HTTP seguro

`server/billing/stripe/http/executionRequestContract.ts` (NOVO): tipos + parser
**estrito** do request. `parseExecutionRequest(body)`:
- aceita **só** `{ mode?: 'dry_run' }` (default `'dry_run'`; nesta fase **só** `'dry_run'`
  é permitido — qualquer outro valor → erro `EXECUTION_MODE_NOT_ALLOWED`).
- **rejeita** (erro tipado `REQUEST_FIELD_FORBIDDEN`) qualquer chave extra:
  `approvalRequestId`, `idempotencyKey`, `provider`, `environment`, `billingAccountId`,
  `subscriptionId`, `planCode`, `actor`, `customer*`, Stripe IDs, `payload`, flags, URLs.
- `operationId` vem **só** do path param (sanitizado), nunca do body.
Response tipado `ExecutionDryRunResponse` (sanitizado).

## Camada B4.2 — Autorização administrativa (reusa RBAC)

`server/billing/stripe/http/executionAuthorization.ts` (NOVO): porta injetável
`ExecutionAuthorizer`. Default `superadminAuthorizer`: lê `req.security: AuthContext`
(anexado pelo middleware confiável) e exige `securityRole === 'SUPER_ADMIN_ROOMIX'`;
sem isso → `SecurityError(403, 'EXECUTION_FORBIDDEN')`. **Nunca** role/actor do body/
frontend. Injetável p/ teste (autorizador sintético). **Não** cria RBAC paralelo —
espelha a convenção existente.

## Camada B4.3 — Carregamento e validação da operação

`server/billing/stripe/stripeSandboxExecutionService.ts` (NOVO):
`loadAndValidateOperation(deps, operationId)`:
1. `operationsStore.getById(operationId)` (**adicionar** `getById` público ao store da
   B.3 — aditivo, sem schema); 2. inexistente → `OPERATION_NOT_FOUND`; 3. provider≠
   `stripe` → `PROVIDER_NOT_SUPPORTED`; 4. ambiente≠`sandbox` → `ENVIRONMENT_NOT_SANDBOX`;
   5. estado≠`ready_for_external_execution` → `OPERATION_NOT_READY` (cobre cancelled/
   terminal/recovery/não-pronta); 6. inconsistências (sem idempotencyKey/approvalRequestId/
   billingAccountId; subscription sem subscriptionId/planCode) → `OPERATION_INCONSISTENT`;
   7. usa **só** a idempotency key persistida; **nunca** approval/key do request. A
   operação permanece a fonte de verdade.

## Camada B4.4 — Auditoria de intenção (fail-closed)

`persistAudit` **obrigatório**. Antes do dry-run, registra (sanitizado): `actor`
(autenticado), `operationId`, `operationType`, `provider`, `environment`, `mode='dry_run'`,
`correlationId`, `timestamp`, `outcome` (`allowed`/`blocked`/`failed`). **Se a auditoria
não persistir → erro `AUDIT_PERSISTENCE_FAILED` e a ação NÃO avança** (fail-closed). Nada
de segredo/PII/payload.

## Camada B4.5 — Executor dry-run

`server/billing/stripe/stripeSandboxDryRunExecutor.ts` (NOVO): `dryRun(operation)`:
- valida **todos** os gates; consulta o provider **só por contrato local** (descreve o
  que SERIA feito a partir do registro da operação + mapping local) — **não** chama
  SDK/fetch/API; **não** cria objetos; **não** altera refs externas/status comercial/
  fatura/MRR/acesso;
- retorna **plano de execução sanitizado** (`operationType`, resumo do que seria
  executado, sem segredo/PII/Stripe IDs desnecessários);
- **não** transiciona para `external_succeeded`/`external_failed_*` (a operação fica em
  `ready_for_external_execution`); registra que foi **validada p/ execução futura**;
- idempotente por `correlationId` quando aplicável (evita duplicar audit de execução).
- **Dry-run NUNCA parece execução real** (response marca `mode:'dry_run'` + `executed:false`).

## Camada B4.6 — Registrador de rota reutilizável

`server/billing/stripe/http/registerStripeSandboxExecutionRoutes.ts` (NOVO):
`registerStripeSandboxExecutionRoutes(app, deps)`. Registra
`POST /internal/billing/stripe/sandbox/operations/:operationId/execute` com `express.json`
**escopado à rota** (não mexe no JSON global), o **middleware de auth injetado** +
o `ExecutionAuthorizer`, e o handler. Fluxo do handler: auth → RBAC → `parseExecutionRequest`
→ `loadAndValidateOperation` → auditoria de intenção (fail-closed) → `dryRun` → resposta
**sanitizada** (sem stack, sem detalhes de approval, sem payload). Erros tipados → JSON
sanitizado `{ ok:false, error: <code> }` com status coerente (espelha a convenção de
`SecurityError`/erros HTTP do projeto). **Não** monta sozinho; **não** escuta porta;
**não** dispara provider; **não** modifica o JSON global. Cabeçalho documenta o contrato
de montagem futura (B.5) em `server.ts` (acima do `express.json()` global).

## Camada B4.7 — App Express de integração local

`scripts/stripe-execution-wiring-smoke.ts` (NOVO, OFFLINE): app Express mínimo que (1)
monta `express.json()` p/ rotas comuns; (2) injeta **auth sintética** (anexa
`req.security` superadmin/role variável); (3) injeta **RBAC sintético**; (4) monta o
registrador; (5) usa **SQLite temp** (semeia uma operação `ready` + casos negativos);
(6) **provider fake** sem rede; (7) `persistAudit` real no temp SQLite (+ variante que
lança p/ fail-closed); (8) **sem** porta pública (injeção em memória ou loopback efêmero);
(9) fecha recursos; (10) prova que o endpoint funciona **só** em dry-run. Cobre os 28
testes obrigatórios. Remove o temp ao fim.

## Paralelizável vs sequencial

| Paralelo (arquivos distintos) | Sequencial |
|---|---|
| contract ∥ authorization ∥ ADR-008/runbook | service depois do `getById` no store |
| dry-run executor ∥ (após service) | registrador depois de contract+auth+service+executor |
| | smoke depois do registrador |

## Riscos & mitigação

- **Confiar no body** → parser estrito rejeita tudo exceto `mode`; actor de `req.security`.
- **Executar sem querer** → dry-run não importa/chama provider de escrita/fetch; guard de
  fetch no smoke; estado nunca vira `external_*`.
- **Auditoria perdida** → fail-closed.
- **Editar protegido** → tudo em módulos novos; auth/RBAC **injetados**; `getById` é
  adição aditiva ao store da B.3 (untracked), não a um protegido.
- **Sem migration** → reusa a tabela da B.3; `getById` é só leitura nova.
