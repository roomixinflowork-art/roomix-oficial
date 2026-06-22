# Spec: Stripe Sandbox Controlled Provisioning & Reconciliation — Roomix Billing

> Feature `003`. Hierarquia: [Constituição](../../.specify/memory/constitution.md)
> → [feature 001 (fundação)](../001-billing-payments-core-foundation/spec.md)
> → [feature 002 (sync)](../002-stripe-sandbox-subscription-sync/spec.md)
> → **esta spec** → [plan](./plan.md) → [tasks](./tasks.md) → [analysis](./analysis.md)
> → [ADR-004](./adr-004-plan-price-mapping-and-validation.md)
> → [ADR-005](./adr-005-controlled-provisioning-and-remote-smoke-gating.md).
>
> **Domínio A apenas** (assinatura Roomix). **Sandbox-only.** Sem cobrança real,
> sem checkout, sem Stripe.js, sem deploy, sem commit. **NUNCA** toca o Domínio B
> (dinheiro dos hotéis: `payment_gateway_connections` / `payment_records` /
> `payment_webhook_events` / Mercado Pago / Infinite Pay).

## Objetivo

Preparar e **validar** o fluxo **controlado** de provisionamento Stripe em sandbox,
mantendo tudo **desabilitado por padrão** e **gated por aprovação humana + flags**:
(1) mapear planos Roomix → Stripe Price IDs sandbox com **validação** explícita;
(2) criar **Customer** sandbox com **identidade sintética** apenas sob opt-in;
(3) criar **Subscription** sandbox apenas mediante aprovação válida; (4) persistir
**referências externas** e rastreabilidade local; (5) sincronizar **leitura** de
Customer/Subscription/Invoice; (6) executar **reconciliação somente-leitura** para
**detectar divergências** — nunca corrigir plano, preço, acesso ou MRR
automaticamente. O Roomix permanece a **fonte de verdade comercial**; o Stripe é
fonte de verdade externa apenas para objetos Stripe e evidências externas.

## Escopo funcional (in)

- **Mapeamento Plan → Price** (`billing_plan_price_map`) com valores **esperados**
  (moeda/valor/intervalo) declarados pelo operador e **validados** contra o Stripe
  Price sandbox (opt-in remoto). Um Price ativo por `(plan_code, provider, environment)`.
- **Provisionamento sandbox controlado**: serviço interno que orquestra as
  primitivas já existentes do `stripeProvider` (prepare/execute gated) para criar
  **Customer** e **Subscription** sandbox a partir de `BillingAccount`/`subscription`
  locais válidos, com **identidade sintética**, idempotency key determinística e
  audit trail.
- **Persistência de referências externas** (`billing_external_refs`) **somente
  após** resposta válida da Stripe; retry idempotente sem duplicar objetos.
- **Leitura/sync** read-only de Customer/Subscription/Invoice mapeados.
- **Reconciliação somente-leitura**: compara externo × interno, registra
  divergências (valor, moeda, intervalo, status, existência, cancelamento, invoice
  associada); **não corrige**.
- **Smoke remoto opt-in** (dry-run por padrão; cleanup explícito e separado).
- **Nenhuma cobrança real.**

## Fora de escopo (proibido)

Qualquer modo **live**; `sk_live`/`pk_live`; cliente/e-mail/cartão/PII **reais**;
pagamento/cobrança real; **checkout**, Stripe.js, Payment Element, Customer Portal;
troca de plano/cancelamento pelo frontend; mudança **automática** de acesso ao
Roomix, de MRR, de plano, suspensão/cancelamento automáticos; alteração de **Roomix
Direct**; alteração de **Mercado Pago / Infinite Pay / Domínio B**; integração
**BTG**; persistir **corpo bruto** de webhook; registrar segredo/assinatura/cartão/
e-mail/endereço em log; **deploy/commit/push**; criar **Products/Prices** Stripe
automaticamente.

## Regras obrigatórias (FASE 1)

1. **Roomix é a fonte de verdade comercial** (plano, preço aprovado, contrato,
   cliente, acesso, MRR, regras de cancelamento/carência/suspensão).
2. **Stripe é fonte de verdade externa** apenas para objetos Stripe + evidências
   externas autenticadas.
3. **Nenhuma criação Stripe ocorre automaticamente** (nunca em boot/import/
   migration/seed/teste offline).
4. **Todo provisionamento externo exige SIMULTANEAMENTE:** Stripe habilitado ·
   modo sandbox · chave `sk_test_` · `STRIPE_SANDBOX_WRITE_ENABLED=true` ·
   **aprovação humana válida** (`approval_requests` 'approved', Fase A) ·
   `BillingAccount` local válido · plano Roomix ativo · mapeamento explícito para
   **Stripe Price sandbox** · idempotency key determinística · audit trail ·
   **identidade sintética** · ausência de live mode.
5. **Nenhuma Subscription** pode ser criada sem Customer local **e** Stripe Customer
   correspondente (referência externa ativa).
6. **Nenhuma Invoice interna** pode ser marcada **paga** por criação de Subscription
   (a única via automática de baixa continua sendo `invoice.paid` com evidência,
   via `invoiceState` — Fase B.1).
7. **Nenhum evento remoto** altera acesso, MRR, preço ou plano local
   automaticamente.
8. **Reconciliação apenas identifica divergências** (detect-only).
9. **Divergências ficam auditáveis e revisáveis** (sem PII/segredo/payload bruto).
10. **Criação de objetos remotos é reversível operacionalmente** — preferir
    **cancelamento/arquivamento** sandbox a apagar referências locais.

## Decisão de ambiente (sandbox dedicado)

- `STRIPE_MODE=sandbox` significa **ambiente não-live**. A aplicação só aceita
  chaves `sk_test_` (sk_live é rejeitada pela `stripeConfig`).
- O prefixo `sk_test_` **prova não-live, mas NÃO identifica sozinho** qual sandbox
  está selecionado. O operador deve selecionar o sandbox correto
  (**`roomix-prelaunch`**) no Dashboard/CLI da Stripe.
- Confirmação operacional **explícita** via variável **sem segredo**:
  `STRIPE_SANDBOX_LABEL=roomix-prelaunch`. A aplicação **não assume** que qualquer
  `sk_test` pertence ao sandbox esperado; o runbook exige validação manual do
  ambiente antes de qualquer smoke remoto.
- Se a API oferecer verificação segura de conta/ambiente compatível com o SDK,
  usá-la como confirmação adicional; **se não**, documentar o limite e **exigir**
  confirmação operacional explícita (label + ACK). Ver [ADR-005](./adr-005-controlled-provisioning-and-remote-smoke-gating.md).

## Clarify — decisões explícitas (FASE 2)

- **DP-B2-1:** Não existem clientes reais → **todos** os objetos Stripe desta fase
  usam **identidade sintética**.
- **DP-B2-2:** CNPJ recebedor definitivo indefinido → sandbox **não** representa
  ativação comercial (não bloqueia sandbox; bloqueia live).
- **DP-B2-3:** **Sem** checkout/coleta de cartão nesta fase.
- **DP-B2-4:** Products/Prices Stripe **não** são criados automaticamente pelo Roomix.
- **DP-B2-5:** Mapeamento Plan → Price é **explícito, aprovado manualmente e validado**.
- **DP-B2-6:** Wiring de **produção** do webhook segue **bloqueado** pelo WIP de
  `server.ts`; esta fase **não finge** entrega remota de webhook em ambiente real.
- **DP-B2-7:** Teste remoto **pode** criar objetos sandbox reais — **só** com flags
  explícitas + dados sintéticos + aprovação humana.
- **DP-B2-8:** O sandbox dedicado `roomix-prelaunch` deve ser **confirmado
  operacionalmente**; `sk_test_` prova não-live mas não identifica o sandbox.

## Critérios de aceitação (mensuráveis)

- **CA-B2-1** (default-off): Stripe desabilitado por padrão; `sk_live` rejeitada;
  versão `stripe` **exata** (`22.2.2`) em `package.json`; **nenhum** request externo
  em import/boot/migration/seed/teste offline.
- **CA-B2-2** (mapping): mapeamento exige Price `price_…` sandbox; um **ativo** por
  plano/ambiente; mesmo Price não pode mapear planos incompatíveis; criar/alterar/
  desativar gera **audit**; **não** sobrescreve dados locais ao registrar divergência.
- **CA-B2-3** (price validation): valida moeda/valor/intervalo do Price contra os
  **esperados** declarados; rejeita Price em **livemode**; valida que o Price existe.
- **CA-B2-4** (customer gating): Customer sandbox **não** é criado sem approval, sem
  flags, com e-mail real, ou sem idempotency key; usa **metadata mínima** sintética.
- **CA-B2-5** (subscription gating): Subscription **não** é criada sem Price mapping
  válido, com Price live, sem Customer mapeado, ou sem approval.
- **CA-B2-6** (idempotência): idempotency key estável em retry; retry **não duplica**
  Customer nem Subscription.
- **CA-B2-7** (no side-effects): criação de Subscription **não** marca Invoice paid,
  **não** altera MRR, **não** libera acesso, **não** altera plano local.
- **CA-B2-8** (reconciliação): detecta divergência **sem corrigir**; **não toca**
  Domínio B; reprocessável; **sem rede** por padrão.
- **CA-B2-9** (remote smoke): exige **todas** as flags + ACK + label; usa **só**
  identidade sintética; inicia em **dry-run**; **cleanup** exige comando explícito;
  bloqueio seguro quando falta opt-in/credencial (registrado como "não executado",
  não como falha).
- **CA-B2-10** (privacidade): **nenhum** segredo, payload bruto ou PII em log,
  snapshot ou banco.
- **CA-B2-11** (segregação): **zero** referência ao Domínio B no código Stripe Billing.
- **CA-B2-12** (wiring honesto): o wiring real do webhook em `server.ts` permanece
  **explicitamente pendente** — não é apresentado como concluído.

## Fronteiras

- **Sempre:** sandbox explícito; identidade sintética; idempotência em escrita
  externa; audit em ação sensível; tenant/Domínio A; persistir ref **após** resposta.
- **Perguntar antes:** qualquer live; ativação comercial; tocar Domínio B; editar
  amplo `server.ts`/`security.ts`/`App.tsx` protegidos; rodar smoke remoto real.
- **Nunca:** `sk_live`/`pk_live`; chave no frontend; corpo bruto/segredo em log/DB;
  `paid` sem evidência; criar Product/Price automático; deploy/commit/push.

## Success Criteria

Esta fase está "pronta para revisão humana (Checkpoint B2)" quando: dependência
Stripe exata + lockfile coerente; mapeamento Plan→Price com validação e audit;
serviço de provisionamento gated (Customer/Subscription sintéticos) com refs
persistidas após resposta e retry idempotente; reconciliação detect-only; smoke
offline verde; smoke remoto **bloqueado com segurança** sem opt-in; tsc sem erros
**novos**; árvore limpa; **sem** commit/push/deploy.

## Open Questions

DP-B2-2/DP-B2-6/DP-B2-8 bloqueiam **ativação live** e o wiring real do webhook —
não a preparação sandbox desta fase. A verificação programática de conta/ambiente
Stripe (além do label + ACK) fica como melhoria futura se houver endpoint compatível.
