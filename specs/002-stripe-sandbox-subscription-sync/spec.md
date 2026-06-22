# Spec: Stripe Sandbox Subscription Sync — Roomix Billing

> Feature `002`. Hierarquia: [Constituição](../../.specify/memory/constitution.md)
> → [feature 001 (fundação)](../001-billing-payments-core-foundation/spec.md)
> → **esta spec** → [plan](./plan.md) → [tasks](./tasks.md) → [analysis](./analysis.md)
> → [adr-002](./adr-002-stripe-mapping-and-no-raw-payload.md).
>
> **Domínio A apenas** (assinatura Roomix). **Sandbox-only.** Sem cobrança real,
> sem checkout, sem Stripe.js, sem deploy, sem commit. **NUNCA** toca o Domínio B
> (pagamentos dos hotéis: `payment_gateway_connections` / `payment_records` /
> `payment_webhook_events` / Mercado Pago / Infinite Pay).

## Objetivo

Integrar o **Stripe exclusivamente em sandbox** como provedor de **assinatura por
cartão** do Domínio A, preparado para o futuro mas **desabilitado por padrão**:
adaptador seguro no backend, ingestão idempotente de eventos por webhook com
verificação de assinatura, sincronização de **leitura** de customer/subscription/
invoice externos, e base para criação sandbox **gated por aprovação humana** —
sem habilitar nada real. O Roomix permanece a **fonte de verdade comercial**.

## Escopo funcional (in)

- Associar `billing_accounts` (Roomix) ↔ Stripe Customer (sandbox).
- Associar `subscriptions` (Roomix) ↔ Stripe Subscription (sandbox).
- Associar `billing_invoices` (Roomix) ↔ Stripe Invoice (sandbox).
- Ingestão de eventos Stripe por webhook: verificação de assinatura, dedup,
  rastreabilidade, atualização **segura** dos estados internos.
- Leitura dos dados sincronizados para SaaS e Console (read-only).
- Preparação de criação sandbox (customer/subscription) **gated por aprovação**.
- **Nenhuma cobrança real.**

## Fora de escopo (proibido)

`sk_live`/`pk_live`; cliente/produto/preço/customer/subscription/invoice/cobrança
real; checkout; Stripe.js/Payment Element/Checkout/Customer Portal no frontend;
troca de plano/cancelamento pelo cliente; mudança automática de acesso ao SaaS;
regras de carência/suspensão/cancelamento; BTG/Pix/Mercado Pago/Infinite Pay;
Roomix Direct; pagamentos dos hotéis; e-mail real; deploy; expor segredo;
**gravar corpo bruto de webhook em log ou banco**.

## Regras obrigatórias

1. **Roomix é a fonte de verdade comercial:** plano, preço aprovado, contrato,
   cliente, permissão de acesso, MRR, regras de cancelamento/carência/suspensão.
2. **Stripe é fonte de verdade apenas para:** estado externo de customer/
   subscription/invoice, evidência de pagamento, falha de pagamento, eventos
   autenticados.
3. **Um evento Stripe NUNCA** pode, sozinho, trocar plano local, alterar preço
   local, cancelar contrato, suspender/liberar acesso ou alterar MRR — sem regra
   local explícita e aprovação/human review quando aplicável.
4. **`invoice.paid`** validado e associado à fatura correta **pode** registrar
   evidência e marcar a BillingInvoice interna como paga (via `invoiceState`).
5. **`payment_intent.succeeded`, checkout concluído, redirect de frontend ou
   callback sem assinatura NUNCA** podem, isoladamente, marcar uma BillingInvoice
   interna como paga.
6. **Evento desconhecido:** não falha o webhook; registrado como `ignored`/não
   suportado; não altera financeiro.
7. **Evento duplicado:** aceito com segurança; **sem** duplicar PaymentAttempt,
   audit log ou alteração de fatura.
8. **Evento sem correspondência local:** fica `unresolved`; **não cria**
   automaticamente customer/plano/assinatura/fatura local; auditável e revisável.
9. **Todo evento é identificado por:** provider · ambiente · `external_event_id` ·
   tipo · timestamp de recebimento · estado de processamento · referência externa
   mínima · hash do payload · erro sanitizado (quando houver).
10. **Não persistir corpo bruto** do webhook.
11. **Não registrar** e-mail, cartão, endereço, token, segredo ou dado sensível
    desnecessário.
12. **Nunca** aceitar evento `livemode=true` em modo sandbox.

## Critérios de aceitação (mensuráveis)

- CA-B1: config **desabilitada por padrão**; falha segura sem sandbox/sk_test/
  webhook secret; rejeita `sk_live` e `livemode=true`.
- CA-B2: webhook com assinatura **válida** processa; **inválida** → rejeita; corpo
  bruto **preservado p/ validação** e **nunca persistido/logado**.
- CA-B3: dedup por `external_event_id` (replay → efeito único).
- CA-B4: `invoice.paid` com vínculo válido + evidência → fatura `paid`; sem
  vínculo → `unresolved` (não cria fatura); `payment_intent.succeeded` e
  `invoice.payment_failed` → **nunca** `paid`.
- CA-B5: transições inválidas de `invoiceState` bloqueadas.
- CA-B6: escrita externa bloqueada sem flags; escrita sandbox exige **aprovação**.
- CA-B7: **zero** referência ao Domínio B; reconciliação não muda preço/plano/
  acesso; nenhuma chamada Stripe nos testes padrão.

## Fronteiras

- **Sempre:** sandbox explícito; idempotência em escrita externa; dedup inbound;
  audit em ação sensível; tenant/domínio A.
- **Perguntar antes:** qualquer live; criação real; tocar Domínio B; editar amplo
  o `server.ts` protegido.
- **Nunca:** sk_live; chave no frontend; corpo bruto persistido/logado; `paid` sem
  evidência; deploy/commit nesta etapa.

## Decisões Pendentes (clarify — hipóteses reversíveis)

- **DP-B1:** sem clientes reais → integração **exclusivamente sandbox**.
- **DP-B2:** CNPJ recebedor definitivo indefinido → não bloqueia sandbox, **bloqueia
  ativação live**.
- **DP-B3:** sem checkout/portal/captura de cartão nesta etapa.
- **DP-B4:** sem regra automática de suspensão/cancelamento (carência/inadimplência
  pendentes).
- **DP-B5:** criação de Products/Prices Stripe **não** automática.
- **DP-B6:** mapeamento `plano Roomix → Stripe Price ID` **explícito, auditado e
  restrito a sandbox** (config, não código hardcoded).

## Open Questions

DP-B2/DP-B4/DP-B6 bloqueiam a **ativação live** e a escrita real — não a integração
sandbox de leitura desta fase.

## Adendo Fase B.1.1 — verificação de assinatura via SDK oficial

Na Fase B.1 a verificação de assinatura do webhook usava um **HMAC manual**
(`stripeSignature.ts`, replicando o esquema `t=…,v1=…`). Na **Fase B.1.1** isso foi
substituído pelo **SDK oficial** `stripe@22.2.2`: o webhook agora usa
`stripe.webhooks.constructEvent(rawBody, signatureHeader, webhookSecret)`, que
**verifica a assinatura E parseia o JSON num único passo** e **lança** em assinatura
inválida (→ 400). O HMAC manual (`stripeSignature.ts`) foi **removido**; os
geradores de assinatura de **teste** passaram a usar
`Stripe.webhooks.generateTestHeaderString` (offline, sem rede).

**Motivo:** eliminar criptografia caseira em favor da implementação oficial,
mantida e auditada pela Stripe (constant-time, replay, parsing canônico),
reduzindo superfície de bug/segurança. Todo o comportamento da B.1 é **preservado**
(rejeição de `livemode=true`, falha segura fora de sandbox, não persistir/logar
corpo bruto nem assinatura, dedup, estados `ignored`/`unresolved`, fix de retry,
audit trail e `invoice.paid` como única via automática de baixa via `invoiceState`).

O cliente Stripe é criado **LAZY** (`stripeClient.ts`): nunca instanciado em
import/boot/migration/seed/teste padrão; só no primeiro evento real. O verificador
é **injetável** (`constructEvent` em `StripeWebhookDeps`) para teste offline.

Um app Express mínimo e descartável (`scripts/stripe-webhook-integration-smoke.ts`)
**prova a ordem de middleware**: a rota Stripe registrada com
`express.raw({ type: 'application/json' })` **antes** do `express.json()` global
(o corpo cru chega intacto ao `constructEvent`), e o JSON global ativo apenas para
as demais rotas. O **wiring de PRODUÇÃO em `server.ts` permanece pendente** porque
`server.ts` é WIP protegido nesta etapa — ver
[ADR-003](./adr-003-stripe-sdk-and-webhook-wiring.md).
