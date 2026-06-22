# Auditoria Técnica — Roomix (base para Billing & Payments Core)

> FASE 2 do Spec Kit. **Somente leitura** — nenhuma lógica de negócio foi
> alterada. Baseada em auditoria automatizada (4 leitores paralelos) do checkout
> `remix_-roomix-v6.7.1-github-v1.0` (branch `feature/roomix-direct-trust-metadata`)
> e do repo do Console (`roomix-platform-console`). Referência da constituição:
> [`.specify/memory/constitution.md`](../../.specify/memory/constitution.md).

## 1. Stack atual

| Camada | Tecnologia |
|---|---|
| Frontend | React 19, Vite 6, TypeScript 5.8, Tailwind 4, Lucide, Motion |
| Backend | Express 4.21 (monólito TS), Node ≥ 22 |
| Banco | **Dual-provider**: PostgreSQL (`pg` 8.20, produção) e SQLite (`node:sqlite`, dev/QA). Detecção por `DATABASE_URL`/`ROOMIX_DATABASE_PROVIDER` |
| ORM | **Nenhum** — SQL cru parametrizado via repositórios `server/db/*Repository.ts` |
| Migrations | `server/db/migrations/{postgres,sqlite}/NNN_*.sql` (035+). RLS em Postgres p/ isolamento tenant/property |
| Auth | JWT + cookie de sessão (TTL 8h), hashing scrypt, MFA (`mfaEnabled`), rate-limit (login 8/15min) |
| Autorização | RBAC (roles legados + v2: `SUPER_ADMIN_ROOMIX`, `TENANT_OWNER`, `FINANCE`, …), 51+ permissões, `requireDbPermission()`, `requirePlatformSuperadmin()`, service principals (`x-roomix-service-token`) |
| Jobs/filas | Workers in-process (ChannelManagerOutbox, CommunicationAutomation) + **outbox pattern** (dead-letter, locks). Sem fila externa |
| E-mail | Abstração `server/email/emailProvider.ts` (log/smtp/resend/postmark/sendgrid/disabled) |
| Observabilidade | `console.*` + **audit trail persistente** (`audit_logs`, `recordPersistentAudit`) |
| Testes | Smokes TS custom (sem Jest/Vitest), rodam contra DB real; seed QA (prop-qa-alpha/beta) |
| CI/CD | GitHub Actions (`staging-deploy.yml`) |

> ⚠️ **Discrepância de hospedagem (Decisão Pendente DP-1):** o CI deste checkout
> aponta para **Docker + VPS (SSH/Traefik)**, mas a realidade **publicada** do
> produto é **Vercel (serverless) + Supabase (Postgres)** — a migração foi feita
> em outra branch (`gate-railway-exit-*` / `feature/reports-pulse`). O Billing
> deve assumir o ambiente **serverless+Supabase** (cold starts, pooler IPv4,
> sem worker always-on garantido) como alvo de produção.

## 2. Mapa dos módulos

- **Roomix SaaS** (este repo, `server.ts` + `src/`): produto do cliente — plano,
  faturas da assinatura, billing summary, e (futuro) conexão de gateway próprio.
- **Roomix Console** (`roomix-platform-console`): operação interna — clientes,
  planos, MRR, faturas (somente leitura), solicitações, logs, agentes.
- **Roomix Channel Manager** (repo próprio): canais/OTAs. **Não** cobra assinatura.
- **Roomix Direct**: motor de reservas / venda direta — processa **dinheiro dos
  hotéis** (Domínio B). Deve permanecer separado do faturamento da assinatura.

## 3. Mapa financeiro atual

### Domínio A — Cobrança da Assinatura Roomix (Inflowork recebe) — REAL

| Entidade | Tabela | Migração | Observação |
|---|---|---|---|
| Planos | `plans` | postgres/sqlite `001` | Catálogo: Starter R$199 / Growth R$299 / Evolution R$499 / Enterprise R$899 (`billingRepository.ts`) |
| Assinaturas | `subscriptions` | `001` | status: `trial/active/pending/past_due/suspended/cancelled` |
| Faturas | `billing_invoices` | `021/022_billing_invoices` | status: `draft/open/paid/overdue/cancelled/void`; `amount`, `due_at`, `paid_at`, `external_reference`, `gateway_provider` |
| Solicitações comerciais | `commercial_requests` | `018/019` | add-ons/upgrade → fila de aprovação humana |

**Endpoints:** `GET /api/properties/:id/billing/summary`, `…/billing/invoices`,
`…/billing/invoices/:invoiceId`, `…/billing/add-ons`, `POST …/billing/add-ons/:addonId/request`.
**Console:** `GET /api/platform/console/overview` → `ConsoleOverview { clients: ClientSummary[]{mrr,status,plan,next,last}, source }`.

### Domínio B — Pagamentos dos Hotéis (gateways próprios) — REAL, JÁ SEPARADO

| Entidade | Tabela | Migração | Observação |
|---|---|---|---|
| Conexões de gateway | `payment_gateway_connections` | `008/009_payment_gateways` | `provider` = `mercado_pago`/`infinitepay`; `mode` sandbox/production; tokens **AES-256-GCM** (`*_encrypted`); `UNIQUE(property_id, provider)` |
| Pagamentos | `payment_records` | `009` | `type` reservation/direct_booking/service/manual/…; `status` pending/approved/rejected/cancelled/refunded |
| Webhooks | `payment_webhook_events` | `009` | idempotência por evento |
| Pagamento manual em reserva | colunas em `reservations` | `007/008` | — |

### Métricas (Console, somente leitura)
- **Faturado** = soma de `billing_invoices` emitidas no período.
- **Recebido** = invoices `paid`. **Em aberto** = `pending`/`open` não vencidas.
- **Vencidas** = `overdue`. **MRR** = receita recorrente ativa (de `subscriptions`).

### Presença de provedores
- **Stripe:** ❌ **ausente** (planejado p/ Domínio A — cartão recorrente).
- **BTG:** ❌ ausente (planejado p/ Domínio A — Pix/cobrança).
- **Mercado Pago / Infinite Pay:** ✅ presentes como **estrutura do Domínio B**
  (conexões + tokens criptografados), não integrados de fato nesta etapa.
- **Telas do Console:** "Disparar fatura", "Dunning", "Ver detalhe" = **desabilitados**
  ("ainda não conectado · exige aprovação humana").

## 4. Fundação de Aprovação / Auditoria / Ownership (JÁ EXISTE — reutilizar)

- **`approval_requests`** (`034/035_approval_requests`) + `approvalDispatcher.ts`:
  ciclo `pending→approved/rejected/expired`, `execution_status`, dedup por hash,
  TTL, isolamento `(property_id, tenant_id, organization_id)`, trilha
  (`decided_by_actor`, `decision_note`, `execution_result_json`). Catálogo
  wired/deferred; **re-valida `approved` antes de executar**; **bloqueia
  self-approval**; proposers = service principals/SUPER_ADMIN_ROOMIX, approvers =
  SUPER_ADMIN_ROOMIX. **→ É a espinha dorsal para as ações financeiras sensíveis.**
- **`owner_access_invites`** (`034`) + `ownerAccessService.ts`: convites por token.
- **`audit_logs`** (`013`) + `recordPersistentAudit`: trilha persistente.
- **Service principals** (`agentServicePrincipal.ts`): agentes com `permissions:[]`
  → toda mutação é gated por aprovação.

## 5. Lacunas e riscos

| # | Sev. | Risco | Detalhe |
|---|---|---|---|
| R1 | **Alta** | Duplicidade `subscriptions` × `billing_invoices` | Sem FK/sync; sem "fatura corrente como fonte de verdade"; múltiplos invoices abertos de planos diferentes sem resolução; reconciliação manual |
| R2 | **Alta** | Inconsistência Console × SaaS | Métricas/estados podem divergir entre `/console/overview` e `/billing/*` |
| R3 | Média | Pagamento sem fonte de verdade de liquidação | `billing_invoices.paid_at` pode ser setado sem evidência de evento/conciliação (viola Constituição Art. III) |
| R4 | Média | Acoplamento Domínio A × B | `gateway_provider` aparece em invoices (A) e em conexões (B); nomear/separar para nunca cruzar |
| R5 | Média | Ambiente serverless sem worker garantido | Dunning/conciliação/retentativas precisam de cron/queue compatível com Vercel/Supabase (não worker always-on) |
| R6 | Baixa | Segredos | Tokens de gateway já criptografados (bom). **Sinalizar** no relatório final se `.env`/connection string aparecer versionado — não reproduzir |
| R7 | Baixa | Migrations | Numeração postgres × sqlite difere; manter sequencial por diretório; aplicar de forma não-destrutiva |

## 6. Recomendação de domínio futuro (sem implementar)

Reaproveitar o que existe e completar com adaptadores. Modelo mínimo proposto
(nomes alinhados às convenções atuais; preferir reutilizar tabelas existentes):

| Conceito proposto | Reutiliza / Novo |
|---|---|
| `BillingAccount` | **Novo** (1 por org/tenant pagante) — consolida quem é o recebível |
| `Subscription` | **Existe** (`subscriptions`) — adicionar FK p/ BillingAccount |
| `Invoice` | **Existe** (`billing_invoices`) — adicionar `subscription_id`, regra de "corrente" |
| `InvoiceLine` | **Novo** — quebra do valor (plano + add-ons) |
| `PaymentAttempt` | **Novo** (Domínio A) — tentativa via Stripe/BTG, idempotente |
| `PaymentProviderConnection` | **Novo p/ Domínio A** (Stripe/BTG) — espelha `payment_gateway_connections` (B) mas SEPARADO |
| `PaymentEvent` / `WebhookEvent` | **Novo p/ A** (idempotente) — espelha `payment_webhook_events` (B), separado |
| `PaymentReconciliation` | **Novo** — fonte de verdade de "recebido" |
| `ApprovalRequest` | **Existe** (`approval_requests`) — registrar ações de billing no catálogo |
| `AuditLog` | **Existe** (`audit_logs`) |

**Regra de ouro:** as entidades do Domínio A (Stripe/BTG, assinatura Roomix)
**nunca** compartilham tabela/conta/métrica com as do Domínio B
(`payment_gateway_connections`/`payment_records` dos hotéis).
