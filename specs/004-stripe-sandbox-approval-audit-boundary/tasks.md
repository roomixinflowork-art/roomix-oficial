# Tarefas — Approval & Audit Boundary Hardening

> FASE 4. Deriva de [plan.md](./plan.md). `[P]` = paralelizável (arquivos distintos;
> **nenhum** agente edita o mesmo arquivo em paralelo). **Nenhuma** chamada ao Stripe.
> Domínio A, sandbox-only. **Sem** commit/push/deploy. Sem editar protegidos.

| # | Tarefa | Acceptance / Verify | Arquivos | Dep |
|---|---|---|---|---|
| B3-01 | Baseline Git + proteção WIP | git status/diff; baseline 51 | — | — |
| B3-02 | Revisão specs/ADRs A..B.2 | docs/código lidos | — | 01 |
| B3-03 | Spec 004 | `spec.md` | spec.md | 02 |
| B3-04 | Clarify (DP-B3-1..7) | seção clarify | spec.md | 03 |
| B3-05 | Plan (B3.1–B3.5) | `plan.md` | plan.md | 03 |
| B3-06 | Tasks | `tasks.md` | tasks.md | 05 |
| B3-07 | Análise de approvals existentes | mapa de status/exec/expiração/consumo | (notas no analysis) | 02 |
| B3-08 | Análise de audit trail existente | `recordPersistentAuditLog`/`sanitizeAuditDetails` mapeados | (notas) | 02 |
| B3-09 `[P]` | Contrato de comando confiável | `StripeSandboxProvisioningCommand` + builders puros | stripeProvisioningCommand.ts | 05 |
| B3-10 | ApprovalResolver persistente | busca via getById; valida status/ação/escopo/expiração | approvalResolver.ts | 09 |
| B3-11 | Validação de vínculo approval × comando | actionType+entity+provider+env+idempotency key | approvalResolver.ts | 10 |
| B3-12 | Proteção contra replay incompatível | mesma op idempotente; op diferente rejeitada | approvalResolver.ts + repo | 11,15 |
| B3-13 `[P]` | Migration Postgres | `billing_provisioning_operations` aditiva; UNIQUE/índices | migrations/postgres/040_* | 05 |
| B3-14 `[P]` | Migration SQLite | espelho | migrations/sqlite/041_* | 05 |
| B3-15 | Repositório de operações | upsert idempotente; transições; recovery; dual DB | billingProvisioningOperationsRepository.ts | 13,14 |
| B3-16 | Audit trail obrigatório pré-execução | persistAudit obrigatório; fail-closed | stripeSandboxExecutionBoundary.ts | 15 |
| B3-17 | Estado recuperável pós-execução | `persistence_recovery_required` idempotente (modelo B.4) | repo + boundary | 15,16 |
| B3-18 | Fronteira de execução desabilitada | para em `ready_for_external_execution`; 0 Stripe | stripeSandboxExecutionBoundary.ts | 11,15,16 |
| B3-19 | Integração c/ provisioning service (sem Stripe) — **DIFERIDO p/ B.4** | A fronteira (B.3) é a camada confiável e PARA em `ready_for_external_execution`; o `stripeProvisioningService` da B.2 fica **intocado** p/ preservar 30/30. A B.4 conecta provider+endpoint recebendo `{operation 'ready_for_external_execution', ValidatedApproval}` **sem re-resolver/re-auditar**. Não é escopo não-implementado da B.3 — é handoff intencional. | stripeProvisioningService.ts (intocado na B.3) | 18 |
| B3-20 `[P]` | Testes unitários | resolver/command/repo puros | (no smoke) | 11,15 |
| B3-21 `[P]` | Testes de integração offline | boundary→resolver→repo→audit (DB temp) | (no smoke) | 16,18 |
| B3-22 `[P]` | Smoke sem rede | os 26 checks obrigatórios (inclui retry pós-falha de audit, estado terminal `cancelled`, invariante `state===operation.state`, `PAYLOAD_TAMPERED`, `ACTOR_MISMATCH`); 0 Stripe | scripts/stripe-approval-boundary-smoke.ts | 18,19 |
| B3-23 `[P]` | ADR/runbook | ADR-006, ADR-007, contrato de wiring B.4 | adr-006/007.md, runbook | 05 |
| B3-24 | Análise Spec Kit | `analysis.md` consistente | analysis.md | 22,23 |
| B3-25 | Limpeza + relatório | sem temp; git status; SEM commit/deploy; relatório 18 pts | — | 24 |

## Regras transversais (toda tarefa)
- Domínio A só; **zero** ref a Domínio B; sandbox; **sem** chamada Stripe.
- Aprovação SEMPRE validada da fonte persistente (`getById`); nunca confia no caller.
- Auditoria persistente obrigatória **antes** da futura escrita; fail-closed.
- Idempotência por chave determinística; replay incompatível bloqueado.
- Migrations **aditivas** (CREATE TABLE IF NOT EXISTS); sem DROP/RENAME/backfill.
- Erros tipados/sanitizados; **nunca** segredo/PII/payload em log/DB.
- Não editar `server.ts`/`server/security.ts`/`src/App.tsx` (só **importar** tipos/helpers).
- `tsc` + smokes antes de fechar; **sem** deploy/commit/push.
