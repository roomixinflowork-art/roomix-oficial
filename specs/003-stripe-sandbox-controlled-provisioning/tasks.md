# Tarefas — Stripe Sandbox Controlled Provisioning & Reconciliation

> FASE 4. Deriva de [plan.md](./plan.md). `[P]` = paralelizável (arquivos
> distintos; **nenhum** agente edita o mesmo arquivo em paralelo). **Nenhuma**
> tarefa usa credencial/rede real (exceto o smoke remoto, gated por opt-in).
> Domínio A, sandbox-only. **Sem** commit/push/deploy.

| # | Tarefa | Acceptance / Verify | Arquivos | Dep |
|---|---|---|---|---|
| B2-01 | Baseline Git + proteção WIP | git status/diff; baseline 46 registrado | — | — |
| B2-02 | Revisão specs/ADRs anteriores (001/002, ADR-001/002/003) | docs lidos; sem alterar constituição | — | 01 |
| B2-03 | Spec 003 | `spec.md` criado | spec.md | 02 |
| B2-04 | Clarify (DP-B2-1..8) | seção clarify na spec | spec.md | 03 |
| B2-05 | Plan técnico (B2.1–B2.5) | `plan.md` | plan.md | 03 |
| B2-06 | Tasks | `tasks.md` | tasks.md | 05 |
| B2-07 | Análise dependência Stripe exata | `"stripe":"22.2.2"`; sem range | package.json | 01 |
| B2-08 | Ajuste package.json + lockfile | lock root range = 22.2.2; node_modules = 22.2.2 | package.json, package-lock.json | 07 |
| B2-09 `[P]` | Auditoria de flags sandbox + `.env.example` | flags B.2 (ACK, LABEL) append; default-off | `.env.example` | 05 |
| B2-10 | Contrato de mapeamento Plan → Price (ADR-004) | regras explícitas; validação esperada | adr-004.md | 05 |
| B2-11 `[P]` | Migration Postgres (estende price map) | ADD COLUMN nullable; sem DROP/backfill; aplica | migrations/postgres/039_* | 10 |
| B2-12 `[P]` | Migration SQLite (espelho) | aplica no temp; espelho | migrations/sqlite/040_* | 10 |
| B2-13 | Repo de Price mappings (write + audit) | create/update/deactivate idempotente; unicidade; audit | billingPlanPriceMapRepository.ts | 11,12 |
| B2-14 | Validação remota de Price sandbox (gated, opt-in) | confere existência + livemode=false + moeda/valor/intervalo; offline by default | stripePriceValidation.ts | 13 |
| B2-15 | Serviço de provisionamento sandbox | orquestra prepare/execute; pré-condições; sem efeito comercial | stripeProvisioningService.ts | 13,14 |
| B2-16 | Integração com ApprovalRequest (Fase A) | escrita exige approval 'approved'; `HumanApprovalProof` | (usa approvalDispatcher/approvalRequestsRepository) | 15 |
| B2-17 | Customer sintético sandbox | metadata mínima (+run_id); sem PII; só se sem ref ativa | stripeProvisioningService.ts, stripeProvider.ts (metadata) | 15,16 |
| B2-18 | Subscription sintética sandbox | só após Customer+Price; sem dup; idempotency key | stripeProvisioningService.ts | 17 |
| B2-19 | Persistência de refs externas | grava ref **após** resposta; retry idempotente | stripeProvisioningService.ts (usa billingExternalRefsRepository) | 18 |
| B2-20 | Retry e idempotência | mesma key → mesmo objeto; sem duplicar | stripeProvisioningService.ts | 19 |
| B2-21 | Reconciliação somente-leitura | detecta divergências; não corrige; sem rede padrão | stripeReconciliation.ts | 15,19 |
| B2-22 `[P]` | Read model seguro | status sync sem segredo/payload | stripeSyncReadModel.ts | 19 |
| B2-23 | Smoke remoto opt-in (dry-run + cleanup) | exige todas as flags+ACK+label; bloqueio seguro; cleanup explícito | scripts/stripe-provisioning-remote-smoke.ts | 15..21 |
| B2-24 `[P]` | Smoke offline provisionamento | gates/identidade/idempotência/reconciliação; sem rede | scripts/stripe-provisioning-smoke.ts | 15..21 |
| B2-25 `[P]` | Testes unitários | price validation/mapping/gates puros | (no smoke offline) | 13,14 |
| B2-26 `[P]` | Testes de integração | provisioning→refs→reconciliação (DB temp) | (no smoke offline) | 19,21 |
| B2-27 `[P]` | Runbook operacional | seleção do sandbox; validação manual; remote smoke; cleanup | runbook-stripe-provisioning.md | 05 |
| B2-28 | Análise Spec Kit | `analysis.md` consistente | analysis.md | 23,24 |
| B2-29 | Limpeza + relatório final | sem temp/lixo; git status; SEM commit/push/deploy; relatório 19 pts | — | 28 |

## Regras transversais (toda tarefa)
- Domínio A só; **zero** ref a Domínio B; sandbox explícito; identidade sintética.
- Sem `sk_live`/`pk_live`/`livemode=true`/segredo real/chave no frontend.
- Migrations **aditivas** (ADD COLUMN nullable); sem DROP/RENAME/backfill.
- Escrita externa só com (Stripe on + sandbox + sk_test + flag + aprovação).
- Persistir ref **após** resposta válida; retry idempotente; **nunca** fingir sucesso.
- Não persistir/logar corpo bruto/segredo/PII; só dados sanitizados + audit.
- `tsc` + smokes antes de fechar; **sem** deploy/commit/push.
- Não editar amplo `server.ts`/`server/security.ts`/`src/App.tsx` protegidos.
- Provisionamento **nunca** marca Invoice paid, altera MRR, acesso ou plano.
