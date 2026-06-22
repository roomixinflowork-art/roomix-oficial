# Tarefas — Controlled Execution Wiring Readiness

> FASE 4. Deriva de [plan.md](./plan.md). `[P]` = paralelizável (arquivos distintos).
> **DRY-RUN-ONLY, ZERO Stripe.** Sem editar protegidos. Sem migration. Sem commit/deploy.

| # | Tarefa | Acceptance / Verify | Arquivos | Dep |
|---|---|---|---|---|
| B4-01 | Baseline Git + proteção WIP | git status/diff; baseline 55 | — | — |
| B4-02 | Revisão fases/ADRs A..B.3 | docs/código lidos | — | 01 |
| B4-03 | Spec 005 | `spec.md` | spec.md | 02 |
| B4-04 | Clarify (DP-B4-1..7) | seção clarify | spec.md | 03 |
| B4-05 | Plan (B4.1–B4.7) | `plan.md` | plan.md | 03 |
| B4-06 | Tasks | `tasks.md` | tasks.md | 05 |
| B4-07 | Mapeamento auth/RBAC existente | `req.security`/`SUPER_ADMIN_ROOMIX`/`SecurityError`/erro HTTP mapeados | (notas) | 02 |
| B4-08 `[P]` | Contrato HTTP seguro | parser estrito; só `mode`; rejeita campos proibidos | executionRequestContract.ts | 05 |
| B4-09 `[P]` | Porta de autorização admin | reusa `req.security`+superadmin; injetável; sem actor do body | executionAuthorization.ts | 05 |
| B4-10 | `getById` no store de operações | adição aditiva pública; dual DB | billingProvisioningOperationsRepository.ts | 05 |
| B4-11 | Carregamento + validação da operação | por ID; rejeita inexistente/provider/env/estado/inconsistente | stripeSandboxExecutionService.ts | 10 |
| B4-12 | Auditoria de intenção (fail-closed) | persistAudit antes do dry-run; bloqueia em falha | stripeSandboxExecutionService.ts | 11 |
| B4-13 | Executor dry-run | sem SDK/fetch; plano sanitizado; não avança estado | stripeSandboxDryRunExecutor.ts | 11 |
| B4-14 | Resposta sanitizada | sem segredo/PII/payload/stack; `mode:dry_run`, `executed:false` | executionRequestContract.ts + registrador | 13 |
| B4-15 | Registrador de rota isolado | rota interna; JSON escopado; auth/RBAC injetados; não monta sozinho | registerStripeSandboxExecutionRoutes.ts | 08,09,11,12,13 |
| B4-16 | App Express de integração local | injeta auth/RBAC sintéticos; provider fake; SQLite temp | scripts/stripe-execution-wiring-smoke.ts | 15 |
| B4-17 `[P]` | Testes unitários | parser/auth/service/executor puros | (no smoke) | 08..13 |
| B4-18 `[P]` | Testes integração offline | app Express → handler → service → audit (DB temp) | (no smoke) | 15,16 |
| B4-19 `[P]` | Smoke B4 sem rede | os 28 testes obrigatórios; 0 Stripe | scripts/stripe-execution-wiring-smoke.ts | 16 |
| B4-20 | Revisão segurança + separação A×B | zero Domínio B; nada do body como autoridade | (verify) | 19 |
| B4-21 `[P]` | ADR/runbook | ADR-008 + contrato de montagem B.5 | adr-008.md | 05 |
| B4-22 | Análise Spec Kit | `analysis.md` consistente | analysis.md | 19,21 |
| B4-23 | Limpeza + relatório | sem temp; git status; SEM commit/deploy; relatório 18 pts | — | 22 |

## Regras transversais (toda tarefa)
- Domínio A só; **zero** ref a Domínio B; sandbox; **DRY-RUN-ONLY**; **0** chamada Stripe.
- Actor de `req.security`; approval/idempotency-key/actor **nunca** do body.
- Operação persistida = fonte de verdade; carregada por `:operationId`; só `ready` avança.
- Auditoria persistente **obrigatória** antes do dry-run; fail-closed.
- Erros tipados/sanitizados; **nunca** segredo/PII/payload/stack em response/log/audit.
- **Não** editar `server.ts`/`server/security.ts`/`src/App.tsx`; **não** montar rota neles.
- Sem migration destrutiva (esta fase não precisa de migration); `getById` é só leitura.
- `tsc` + smokes antes de fechar; **sem** deploy/commit/push.
