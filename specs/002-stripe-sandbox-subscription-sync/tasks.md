# Tarefas — Stripe Sandbox Subscription Sync

> FASE 4. Deriva de [plan.md](./plan.md). `[P]` = paralelizável (arquivos
> distintos). **Nenhuma** tarefa usa credencial/rede real. Domínio A, sandbox-only.

| # | Tarefa | Acceptance / Verify | Arquivos | Dep |
|---|---|---|---|---|
| B1-01 | Baseline Git + proteção WIP | git status/diff; baseline 39 itens registrado | — | — |
| B1-02 | Revisão constitution + Fase A | docs lidos; sem alterar constituição (ou mínima justificada) | — | — |
| B1-03 | Spec 002 | `spec.md` criado | spec.md | 02 |
| B1-04 | Clarify + ADR-002 | DP-B1..B6 + ADR de mapeamento/no-raw-payload | adr-002.md | 03 |
| B1-05 | Plano técnico | `plan.md` | plan.md | 03 |
| B1-06 `[P]` | Migrations Postgres | aplica; aditiva; sem Domínio B/DROP | migrations/postgres/038_*, 039_* | 05 |
| B1-07 `[P]` | Migrations SQLite | aplica no temp; espelho | migrations/sqlite/039_*, 040_* | 05 |
| B1-08 `[P]` | Config segura `.env.example` + stripeConfig | falha segura (desab/≠sandbox/≠sk_test/sem secret/live); tsc | `.env.example` (cirúrgico), stripeConfig.ts | 05 |
| B1-09 | SDK Stripe (só se necessário) | dep `stripe` pin; sem chave; bundle não vaza | package.json (cirúrgico) | 05 |
| B1-10 | Portas + provider Stripe | implementa portas Fase A; não escreve por padrão; erros sanitizados | stripeProvider.ts | 08,09 |
| B1-11 `[P]` | Mapeamentos externos (refs + price map) repo | CRUD idempotente; unicidade | billingExternalRefsRepository.ts | 06,07 |
| B1-12 `[P]` | Repo de eventos idempotente | dedup por event id; envelope sanitizado | billingExternalEventsRepository.ts | 06,07 |
| B1-13 | Webhook raw-body + assinatura | valida sig; rejeita inválida/livemode; não persiste/loga raw | stripeWebhook.ts (+ registrador) | 08,12 |
| B1-14 | Processador de eventos | mapeia 10 eventos; transições permitidas; idempotente | stripeEventProcessor.ts | 13,11,12 |
| B1-15 | Evidence + regras `invoice.paid` | paid só com vínculo+evidência+invoiceState; pi.succeeded/failed nunca paid | stripeEventProcessor.ts | 14 |
| B1-16 `[P]` | Read model de sync | status sandbox no Domínio A; sem segredo/payload | billingSyncReadModel.ts | 11,12 |
| B1-17 | Reconciliação sandbox limitada | compara ext×int; registra divergência; não corrige auto; sem rede padrão | stripeReconciliation.ts | 10,11 |
| B1-18 | Aprovação humana p/ escrita sandbox | escrita exige approval (ações deferred da Fase A); audit | (usa approvalDispatcher Fase A) | 10 |
| B1-19 `[P]` | Testes unitários | config/adapter/processor puros | scripts/stripe-*-smoke.ts | 10,14 |
| B1-20 `[P]` | Testes de integração | webhook→processor→invoiceState (DB temp) | scripts/stripe-webhook-smoke.ts | 13,14 |
| B1-21 `[P]` | Smoke sem rede | assinatura de teste local; sem chave real | scripts/stripe-sandbox-smoke.ts | 19,20 |
| B1-22 `[P]` | Runbook sandbox | `runbook-stripe-sandbox.md` | runbook.md | 05 |
| B1-23 | Typecheck/lint/build/smokes | tsc 0 (meus); smokes verdes; migrations temp ok | — | todas |
| B1-24 | Análise Spec Kit | `analysis.md` consistente | analysis.md | 23 |
| B1-25 | Limpeza + relatório | sem temp/lixo; git status; SEM commit/push/deploy; relatório 18 pts | — | 24 |

## Regras transversais (toda tarefa)
- Domínio A só; **zero** ref a Domínio B; sandbox explícito.
- Sem `sk_live`/`pk_live`/`livemode=true`/segredo real/chave no frontend.
- Migrations aditivas; sem DROP/RENAME/backfill.
- Não escrita externa sem (Stripe on + sandbox + sk_test + flag escrita + aprovação).
- Não persistir/logar corpo bruto; só hash + envelope sanitizado.
- `tsc` + smokes antes de qualquer fecho; **sem deploy/commit**.
- Não editar amplo `server.ts`/`src/App.tsx` protegidos — módulo isolado + doc.
