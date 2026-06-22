# Tasks Mestre — Production Delivery (006)

> FASE 4. Deriva de [plan.md](./plan.md). Tasks por **workstream/incremento**. `[P]` =
> paralelizável (donos distintos). Execução: subagentes nativos + Ruflo coord. **Sem
> commit/push/deploy.** Providers disabled por padrão; Domínio B inviolável.

## I0 — Spec Kit mestre (coordenador)
- B6-01 Spec mestre 006 ✅ · B6-02 Plan mestre ✅ · B6-03 Tasks (este) · B6-04 Analysis · B6-05 Memory/coord Ruflo ✅ · B6-06 Mapa de propriedade de arquivos ✅ (no plan).

## I1 — Stripe prod services (T2) `[P]`
- B6-10 Config estendida (success/cancel/portal URLs, checkout/portal/writes flags, tolerância) + .env.example append.
- B6-11 `stripeCheckoutService` (subscription hosted, gated, idempotente).
- B6-12 `stripeCustomerPortalService` (gated, vínculo customer/tenant).
- B6-13 `stripePriceProvisioningService` (Plan→Product→Price por approval, idempotente).
- B6-14 Smoke offline `stripe-prod-services-smoke` (gates/idempotência/sanitização/A×B).

## I2 — Stripe prod webhook + registradores (T2/T4)
- B6-20 Webhook prod (estende B.1.1 `constructEvent`; eventos §9.5; dedup; estados).
- B6-21 Reconciliação prod (Customer/Subscription/Invoice; divergência; sem auto-fix).
- B6-22 Registradores de rota isolados (`/webhooks/stripe`, `/internal/billing/stripe/*`).
- B6-23 Smoke Express isolado (raw body antes do JSON; assinatura; dedup).

## I3 — BTG (T3) `[P]`
- B6-30 Config BTG gated + token cripto (padrão existente). B6-31 OAuth Authorization Code/PKCE (start/callback/state/refresh/disconnect). B6-32 Capability-detection (Pix/link/webhook/reconc — domínio real, sem endpoint inventado). B6-33 Migrations BTG (refs/eventos/tokens). B6-34 Smoke offline BTG (OAuth state/token cripto/capability gating/A×B).

## I4 — Scheduler (T5) `[P]`
- B6-40 Job fatura mensal idempotente (snapshot, sem duplicar período/cron). B6-41 Outbox + notificação (abstração existente). B6-42 Provider selection (Stripe/BTG por método). B6-43 Reprocessamento admin + retry. B6-44 Smoke scheduler.

## I5 — Billing read-models + rotas gerais (T4)
- B6-50 Read-models (summary/invoices/subscription/divergences/operations). B6-51 Registradores de rota billing (summary/invoices/payments). B6-52 Smoke.

## I6 — server.ts wiring cirúrgico (T4) — PROTEGIDO
- B6-60 Subagente de leitura mapeia hunks de `server.ts`. B6-61 Plano de inserção mínimo (raw body webhooks antes do `express.json()` global + montar registradores). B6-62 Edição cirúrgica. B6-63 tsc/build validam; sem ts-ignore.

## I7 — Console UI (T6) — PROTEGIDO `App.tsx`
- B6-70 Componentes `src/components/billing/console/**` (dashboard/faturas/providers). B6-71 Wiring cirúrgico em `App.tsx`. B6-72 Sem segredo no front; tenant/RBAC.

## I8 — SaaS UI (T6) — PROTEGIDO `App.tsx`
- B6-80 Componentes `src/components/billing/saas/**` (plano/faturas/Pix/checkout/portal). B6-81 Wiring cirúrgico. B6-82 Isolamento de tenant; sem segredo; sem marcar paid.

## I9 — Convergência (T0/T7)
- B6-90 Verificação adversarial (segredo/PII/A×B/idempotência/webhook/auth/duplicate). B6-91 `docs/roomix-billing-provider-activation.md`. B6-92 tsc/lint/build; migrations SQLite temp + revisão Postgres; todos os smokes; higiene. B6-93 Relatório único.

## Regras transversais
- Domínio A só; zero Domínio B; providers disabled por padrão; escrita gated por flag+approval.
- Actor de `req.security`; approval/idempotency-key **nunca** do body; audit fail-closed.
- Webhooks: raw body antes do JSON global; sem payload/segredo em log/DB.
- BTG: sem endpoint inventado; capability-detection até doc/sandbox oficial (input humano).
- Protegidos sob protocolo §5; um editor por vez; sem ts-ignore; tsc/build verdes.
- `tsc` + smokes por incremento; **sem commit/push/deploy**.
