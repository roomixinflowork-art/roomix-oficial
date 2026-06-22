# Tarefas — Billing & Payments Core Foundation

> FASE 5 do Spec Kit. Deriva de [plan.md](./plan.md). `[P]` = paralelizável.
> Categorias: `db` `backend` `frontend` `test` `security` `docs`. **Nenhuma tarefa
> aqui exige credencial real.** A Fase A é a próxima ação; B–E ficam como épicos.

## Fase A — Fundação de domínio (detalhada)

- [ ] **A1 · db** Migration aditiva `BillingAccount` (recebível Inflowork) + FK em `subscriptions`.
  - Acceptance: tabela `billing_accounts` criada (postgres+sqlite), `subscriptions.billing_account_id` nullable; nada removido.
  - Verify: `npm run db:migrate` em SQLite temp sem erro; `tsc`.
  - Files: `server/db/migrations/{postgres,sqlite}/*_billing_account.sql`. Depende de: —.
- [ ] **A2 · db** `subscription_id` em `billing_invoices` + `invoice_lines` (quebra plano+add-ons). `[P]` com A1.
  - Acceptance: colunas/tabela aditivas; índice por `subscription_id`.
  - Verify: migrate + `tsc`. Files: migrations `*_invoice_lines.sql`.
- [ ] **A3 · backend** Serviço único de métricas (`billingMetricsService`) com Faturado/Recebido/Em aberto/Vencidos/MRR conforme spec §Regras.
  - Acceptance: função pura testável; usada por Console **e** SaaS.
  - Verify: smoke de métricas. Files: `server/db/billingRepository.ts` (estender), novo `server/billing/billingMetrics.ts`. Depende de: A1,A2.
- [ ] **A4 · backend** Máquina de estados de invoice (`draft→open→paid|overdue|cancelled|void`), transições validadas, `paid` **só** com evidência.
  - Acceptance: transição inválida lança erro; `paid` exige `payment_event_id`/conciliação.
  - Verify: smoke de estados. Files: `server/billing/invoiceState.ts`. Depende de: A2.
- [ ] **A5 · backend** Portas de provedor (interfaces) `SubscriptionProvider`/`InvoiceProvider`/`PaymentEventSink` + provider `manual/noop` (sem rede). `[P]` com A1/A2.
  - Acceptance: interfaces tipadas; `manual` provider não faz I/O externo.
  - Verify: `tsc`. Files: `server/billing/providers/{ports.ts,manual.ts}`.
- [ ] **A6 · backend** Registrar ações de billing no `approvalDispatcher` como **deferred** (não executam) + audit em `audit_logs`.
  - Acceptance: `billing.invoice.issue`, `billing.plan.change`, `billing.refund`, `billing.writeoff` no catálogo como deferred; tentativa de executar → `ACTION_NOT_WIRED`.
  - Verify: smoke de approvals. Files: `server/approvalDispatcher.ts`. Depende de: —.
- [ ] **A7 · security** Gating de leitura de billing por permissão/tenant (Console `FINANCE`/`SUPER_ADMIN_ROOMIX`; SaaS `TENANT_OWNER` escopo próprio).
  - Acceptance: acesso indevido → 403; cross-tenant impossível.
  - Verify: smoke de permissões/isolamento. Files: rotas `server.ts`. Depende de: A3.
- [ ] **A8 · frontend** Console e SaaS lendo do serviço único; estados de fatura e métricas consistentes; "sem gateway" funciona em leitura.
  - Acceptance: CA-3 e CA-6 verdes; nenhuma ação de escrita nova.
  - Verify: `npm run build` + smoke console. Files: `src/...`, Console repo. Depende de: A3.
- [ ] **A9 · test** Suíte de smokes cobrindo CA-1..CA-9. `[P]` por área.
  - Acceptance: cada CA tem ≥1 asserção; idempotência via replay.
  - Verify: `npm test` verde. Files: `scripts/billing-*-smoke.ts`, `package.json`.
- [ ] **A10 · docs** Atualizar audit/spec se a Fase A revelar divergência; registrar decisões em [spec.md §Decisões Pendentes](./spec.md).
- [ ] **A11 · higiene (OBRIGATÓRIA)** Limpeza final da árvore Git.
  - Acceptance: remover **apenas** temporários criados nesta sessão; nenhum dump/script descartável/log/cópia/mocks/debug deixados; mudanças pré-existentes do usuário **intactas**; sem commit/push/deploy automático.
  - Verify: `git status` mostra só arquivos intencionais; revisão humana.

## Épicos futuros (não detalhar agora)

- [ ] **B · Stripe (leitura + webhooks idempotentes)** — depende do Checkpoint A + DP-4/DP-5. Categorias: backend, db (`PaymentEvent`/`WebhookEvent` Domínio A), security, test.
- [ ] **C · BTG Pix dinâmico** (fatura mensal, QR/copia-e-cola, conciliação).
- [ ] **D · BTG Pix Automático** (consentimento, agendamento, retentativas, auditoria).
- [ ] **E · Recuperação de inadimplência** (links, notificações, automações gated).

## Regras transversais (toda tarefa)

- Tenant-scoping obrigatório; Domínio A nunca toca Domínio B.
- Sem credencial/segredo real; sem chave no frontend; sem cartão bruto.
- Migrations aditivas e idempotentes; nada destrutivo.
- `tsc --noEmit` + smokes antes de qualquer commit; sem deploy nesta etapa.
