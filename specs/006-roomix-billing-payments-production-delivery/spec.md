# Spec Mestre: Roomix Billing & Payments Production Delivery — Stripe and BTG Pactual

> Feature `006` (MESTRE). Consolida e leva à **produção** a fundação sandbox das
> features [001](../001-billing-payments-core-foundation/spec.md) (core) ·
> [002](../002-stripe-sandbox-subscription-sync/spec.md) (Stripe sync) ·
> [003](../003-stripe-sandbox-controlled-provisioning/spec.md) (provisioning) ·
> [004](../004-stripe-sandbox-approval-audit-boundary/spec.md) (approval/audit) ·
> [005](../005-stripe-sandbox-controlled-execution-wiring/spec.md) (execution wiring).
> Hierarquia: [Constituição](../../.specify/memory/constitution.md) → esta spec →
> [plan](./plan.md) → [tasks](./tasks.md) → [analysis](./analysis.md) → ADRs.
>
> **Domínio A apenas** (assinatura Roomix). **Domínio B INVIOLÁVEL.** **Providers
> desabilitados por padrão** até segredos válidos. **Sem commit/push/deploy.**

## Objetivo

Deixar o Roomix **pronto para operação comercial** da cobrança de assinatura (Domínio
A), com integração **real** (código de produção, SDK/OAuth reais, rotas/webhooks
montados, scheduler, telas, auditoria) — **gated/desabilitado por padrão**. Após este
programa, a atividade humana restante é apenas: conectar contas Stripe/BTG, inserir
segredos no ambiente seguro, registrar callbacks/webhooks nos painéis, autorizar OAuth
BTG, habilitar produtos contratuais BTG, e fazer deploy quando autorizado.

**Stripe** vai a fundo (checkout/portal/webhook montados, reconciliação). **BTG** entra
como **domínio real + config gated + capability-detection** ("aguardando habilitação
BTG") + doc de ativação — **sem inventar endpoint/payload** (a doc/sandbox oficial é um
input humano pendente; §10.5 da diretiva).

## Modelo de execução (decidido)

- **Coordenação:** Ruflo (swarm/memory/cost-tracking).
- **Execução:** subagentes nativos do Claude Code (créditos da sessão) = caminho-2 do
  Ruflo. `agent_execute` standalone (caminho-1) indisponível (sem chave no runtime ruflo).
- **Incremental e verificado:** cada trilha entrega código real + gated + testado;
  nada de mock fingindo processamento; nada "para fase futura" quando o wiring couber agora.

## Fundação herdada (REAL e gated — reutilizar, não recriar)

| Capacidade | Arquivo |
|---|---|
| Config Stripe (gated, sk_test/live, sem segredo no front) | `server/billing/stripe/stripeConfig.ts` |
| Cliente SDK oficial (lazy) | `server/billing/stripe/stripeClient.ts` |
| Provider (Customer/Subscription/Invoice read + escrita gated) | `server/billing/stripe/stripeProvider.ts` |
| Webhook (SDK `constructEvent`, raw body, dedup, estados) | `server/billing/stripe/stripeWebhook.ts` |
| Provisioning service (gated, idempotente, audit) | `server/billing/stripe/stripeProvisioningService.ts` |
| Approval resolver confiável + boundary fail-closed | `server/billing/stripe/{approvalResolver,stripeSandboxExecutionBoundary}.ts` |
| Execution wiring dry-run + registrador isolado | `server/billing/stripe/http/*` |
| Operações persistidas + estados | `server/db/billingProvisioningOperationsRepository.ts` |
| Price-map + validação | `server/db/billingPlanPriceMapRepository.ts`, `stripePriceValidation.ts` |
| Refs/events externos | `server/db/billingExternal{Refs,Events}Repository.ts` |
| Métricas/estados/portas (core) | `server/billing/{billingMetrics,invoiceState,providers/ports}.ts` |
| Aprovação/auditoria persistente | `approvalRequestsRepository.ts`, `recordPersistentAuditLog` |

## Regra inviolável — dois domínios

**Domínio A** (receita Roomix): planos, subscriptions, billing_accounts, billing_invoices,
invoice_lines, MRR, Stripe, BTG, Pix, links, cartão recorrente, conciliação, auditoria,
aprovações. **Único domínio permitido.**
**Domínio B** (dinheiro dos hotéis): `payment_gateway_connections`, `payment_records`,
`payment_webhook_events`, Mercado Pago, Infinite Pay, Roomix Direct. **NÃO importar,
consultar, alterar, reutilizar.** Nenhuma receita de hotel em MRR/faturamento Roomix.

## Regras financeiras (§8)

- **Fonte de verdade Roomix:** cliente, plano, preço aprovado, contrato, billing account,
  subscription, invoice interna, MRR, acesso, cancelamento, carência, aprovação, auditoria.
- **Stripe/BTG = fontes externas:** customer/subscription/invoice externos, cobrança,
  pagamento, falha, liquidação, evento assinado, conciliação.
- **Nenhum evento externo** troca plano/preço/cancelamento/acesso/MRR/`paid` sem regra
  interna explícita + evidência válida + autorização + auditoria + transição permitida.
- **Métricas:** Faturado=invoices emitidas no período; Recebido=só liquidado/confirmado com
  evidência externa válida; Em aberto=emitida+não paga+não vencida; Vencidos=emitida+não
  paga+vencida; MRR=recorrente contratada ativa (atraso não remove auto; perda exige regra
  auditável).
- **Invoice `paid`** só com: evento/consulta externa autenticada + provider conectado +
  ambiente correspondente + vínculo inequívoco + valor/moeda compatíveis (ou divergência
  tratada) + evidência persistida + transição permitida + auditoria + não-duplicado +
  origem ≠ só frontend/redirect/checkout-iniciado/payment_intent isolado.

## Escopo — STRIPE (real, a fundo)

1. **Config**: estender `stripeConfig` com `STRIPE_SUCCESS_URL`, `STRIPE_CANCEL_URL`,
   `STRIPE_PORTAL_RETURN_URL`, `STRIPE_CHECKOUT_ENABLED`, `STRIPE_PORTAL_ENABLED`,
   `STRIPE_LIVE_WRITES_ENABLED`, `STRIPE_TEST_WRITES_ENABLED`,
   `STRIPE_WEBHOOK_TOLERANCE_SECONDS` (+ os de B.1). Segredo só backend; rejeita config
   inconsistente; sem chamada externa em import/boot/migration/teste.
2. **Price mapping** (Plan→Product→Price) por comando admin aprovado; idempotency key;
   refs após resposta; valida moeda/valor/intervalo/active; Roomix dono do preço.
3. **Assinatura cartão** via **Checkout Session hosted** (não coletar cartão no Roomix;
   sem Payment Element se hosted basta; não armazenar cartão).
4. **Customer Portal** por backend, vinculado ao customer/tenant correto, retorno seguro,
   auditado.
5. **Webhook montado** (raw body antes do JSON global; `constructEvent`; dedup; estados
   ignored/unresolved; retry transitório; sem payload/headers em log/DB) — eventos do §9.5;
   `payment_intent.succeeded` isolado **nunca** marca paid.
6. **Reconciliação** (Customer/Subscription/Invoice; divergência/ausência; manual no
   Console; agendada; sem mudar plano/MRR/acesso sem regra).

## Escopo — BTG (real domínio + capability-detection)

7. **Config BTG gated** (`BTG_ENABLED=false` default; `BTG_MODE`, `BTG_CLIENT_ID/SECRET`,
   `BTG_REDIRECT_URI`, `BTG_API_BASE_URL`, `BTG_AUTH_BASE_URL`, `BTG_TOKEN_ENCRYPTION_KEY`,
   `BTG_PIX_DYNAMIC_ENABLED`, `BTG_PAYMENT_LINK_ENABLED`, `BTG_PIX_AUTOMATIC_ENABLED`,
   `BTG_RECONCILIATION_ENABLED`, `BTG_LIVE/SANDBOX_WRITES_ENABLED`, `BTG_WEBHOOK_SECRET`).
   Segredos só backend; tokens criptografados (padrão existente); sem chamada em boot.
8. **OAuth Authorization Code (+PKCE se exigido)**: rota admin de início, state seguro,
   callback, validação de state, troca code→token, storage criptografado, refresh,
   desconexão, health, status no Console, auditoria, RBAC. **Endpoints OAuth implementados
   contra config (`BTG_AUTH_BASE_URL`)** — não hardcoded.
9. **Pix dinâmico / link / webhook / conciliação / Pix Automático**: **domínio real +
   capability-detection**. Sem a doc/sandbox oficial, os adaptadores expõem
   `capability: 'awaiting_btg_enablement'` e **não** chamam endpoints inventados; a
   estrutura (entidades, refs, estados, fluxo scheduler→provider→evidência) é real e
   pronta para ligar quando a doc/credencial chegar. Doc de ativação lista a ação humana.

## Escopo — Plataforma

10. **Scheduler** (§11): faturas mensais idempotentes (snapshot de valor, sem duplicar por
    período/cron, seleciona provider por método, outbox, notificação via abstração
    existente, retry, reprocessamento admin, nunca toca Domínio B). Compatível com o deploy
    detectado (cron/Vercel/Supabase), protegido por segredo.
11. **Approvals/RBAC/Audit** (§12): **reusar** o existente (`req.security`,
    `SUPER_ADMIN_ROOMIX`, `approval_requests`, `recordPersistentAuditLog`). Ações sensíveis
    (price map, conectar/desconectar/habilitar provider, criar customer/subscription,
    cobrança/link manual, cancelar, reembolso, baixa, reconciliação corretiva, Pix
    Automático, mudar ambiente) exigem approval persistida + actor de `req.security` +
    idempotency key persistida + audit fail-closed.
12. **Console** (§13): dashboard financeiro real (faturado/recebido/em aberto/vencidos/MRR/
    inadimplência/próximas cobranças/divergências/providers/sync/última reconciliação/
    unresolved/aprovações); clientes&planos; faturas (QR/copia-cola/link/evidência/
    reprocessamento); tela Providers (Stripe/BTG status, ambiente, health, readiness,
    checklist, botões OAuth/verificar/sincronizar/reconciliar; **sem segredo no front**).
13. **SaaS** (§14): área de plano do cliente (plano/valor/ciclo/próxima/status/método/
    histórico/faturas/vencidas/QR Pix/copia-cola/link/checkout/portal/mensagens claras),
    com isolamento de tenant rígido; nunca segredo, nunca dado de outro cliente, nunca
    marcar paid, nunca acessar Console.
14. **Rotas** (§15): montar reais (Stripe webhook/checkout/portal/operations/reconcile/
    status; BTG connect/callback/webhook/pix/links/reconcile/status/disconnect; billing
    summary/invoices/subscription/payments/operations/divergences/reconcile), adaptadas ao
    padrão, preservando separação SaaS/Console/internas. Webhooks com raw body antes do JSON.
15. **Segurança** (§16): secret scanning, env validation, criptografia de token BTG, logs
    sanitizados, RBAC/ownership/tenant isolation, idempotência, assinatura Stripe, raw body,
    state OAuth/PKCE, anti-replay/duplicate (event/invoice/subscription/charge), livemode/
    ambiente; nunca logar segredo/token/assinatura/payload/PII.

## Critérios de aceitação (mapeiam §19)

- **CA-1** Providers **desabilitados por padrão**; config rejeita inconsistência; sem chamada
  externa em import/boot/migration/teste; nenhum segredo no front/versionado.
- **CA-2** Stripe: checkout, portal, webhook **montados** no servidor real (raw body antes
  do JSON), price mapping, reconciliação — tudo gated.
- **CA-3** BTG: OAuth real (gated) + Pix/link/webhook/conciliação como domínio real +
  capability-detection; **zero endpoint inventado**; activation-doc.
- **CA-4** Scheduler idempotente de fatura mensal; não duplica; não toca Domínio B.
- **CA-5** Console e SaaS conectados a dados reais do Domínio A; sem segredo no front.
- **CA-6** Approval/RBAC/audit reusados; actor/idempotency-key/approval **nunca** do body;
  audit fail-closed; invoice `paid` só com evidência.
- **CA-7** Domínio A×B isolados; Roomix Direct intacto; zero ref a Domínio B no código novo.
- **CA-8** tsc/lint/build conforme scripts; migrations aplicam em SQLite temp + revisadas p/
  Postgres; smokes (anteriores + novos) verdes; verificação adversarial passa.
- **CA-9** Higiene: sem lixo/temp; **sem commit/push/deploy**; relatório único + activation-doc.

## Mapa de propriedade de arquivos (§6 — sem edição concorrente)

| Trilha | Arquivos (dono exclusivo) |
|---|---|
| T1 Arquitetura/migrations | `server/db/migrations/**` novas, `server/db/billing*Repository.ts` extensões |
| T2 Stripe | `server/billing/stripe/**` (checkout/portal/reconcile/webhook prod) |
| T3 BTG | `server/billing/btg/**` (novo), migrations BTG |
| T4 Servidor/rotas | `server.ts` (cirúrgico), registradores de rota em `server/billing/**/http/**` |
| T5 Scheduler | `server/billing/scheduler/**` (novo), outbox |
| T6 UI | `src/components/billing/**` (novo) + `src/App.tsx` (cirúrgico) |
| T7 Testes | `scripts/*smoke*.ts` novos |

## Fronteiras

- **Sempre:** Domínio A; gated/disabled por padrão; idempotência; audit fail-closed; actor
  de `req.security`; operação persistida fonte de verdade; raw body webhook.
- **Perguntar antes:** habilitar live writes; mover dinheiro; alterar amplo `App.tsx` além do
  necessário; qualquer endpoint BTG não documentado.
- **Nunca:** segredo no front/versionado; inventar endpoint BTG; tocar Domínio B/Roomix
  Direct; marcar paid sem evidência; commit/push/deploy.

## Inputs humanos (não-código) que permanecem

Conta Stripe + chaves; conta/app BTG Empresas + doc/sandbox oficial (pendente → BTG fica
capability-detection); segredos no ambiente seguro; callbacks/webhooks nos painéis;
autorização OAuth BTG; produtos contratuais BTG; deploy. (Detalhe no
`docs/roomix-billing-provider-activation.md`.)

## Open Questions

~~A doc/sandbox oficial do BTG é o único bloqueio para o BTG sair de capability-detection
para escrita real~~ — **RESOLVIDO**.

## Fechamento definitivo (BTG real + contrato Console)

A documentação **oficial** do BTG Empresas (developers.empresas.btgpactual.com) foi
consultada e o contrato real extraído em [btg-api-contract.md](./btg-api-contract.md) (16
fontes citadas). O BTG deixou de ser capability-detection e passou a **implementação REAL,
gated**, **sem inventar endpoint/payload/scope**:
- **OAuth** Authorization Code **+ PKCE S256 + refresh** (`/oauth2/authorize`, `/oauth2/token`,
  Basic client auth) — não Client Credentials para banking.
- **Pix Cobrança Dinâmica** (`POST /companies/{id}/pix-cash-in/instant-collections` →
  `emv` copia-e-cola + `txId` + QR; listagem para conciliação) — `btgPixService.ts`.
- **Link de Pagamento** (`POST/GET/PUT/DELETE /{id}/banking/payment-link`) — `btgPaymentLinkService.ts`.
- **Webhook** `Authorization: Bearer <secret>` + dedup + envelope sanitizado; **conciliação/
  polling** (`status=PAID`) é a **autoridade do pagamento** (nomes de evento de pagamento
  **não documentados** pelo BTG) — `btgReconciliation.ts`, `btgInvoiceApplier.ts`.
- `environment` derivado de `config.mode` (sandbox/produção, eixo único); paid **só com
  evidência** (txId/endToEndId + valor compatível, via `invoiceState`); disabled por padrão.

**Itens que dependem de confirmação no Developer Area/sandbox do operador (não de código):**
(1) os **nomes dos eventos** de webhook de pagamento Pix/link; (2) a **unidade** de
`paymentInfo.paidAmount` (reais vs centavos) — comportamento atual é fail-safe. Detalhe em
[btg-api-contract.md](./btg-api-contract.md) §8.

**Console standalone:** o app Console NÃO está neste checkout; o contrato completo (rotas,
read models, payloads, RBAC, exemplos, arquivos a portar) está em
[docs/roomix-console-billing-integration-contract.md](../../docs/roomix-console-billing-integration-contract.md)
— **dependência externa de repositório**, não fase de backend.
