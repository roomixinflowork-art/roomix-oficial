# Runbook — Provisionamento controlado Stripe (sandbox `roomix-prelaunch`)

> Fase B.2 · Domínio A (assinatura Roomix). Sandbox-only. NUNCA live, NUNCA
> checkout, NUNCA PII, NUNCA commit de segredo. Relacionado: [spec 003](./spec.md),
> [ADR-004](./adr-004-plan-price-mapping-and-validation.md),
> [ADR-005](./adr-005-controlled-provisioning-and-remote-smoke-gating.md).

Este runbook descreve a operação MANUAL e segura do provisionamento controlado de
Customer/Subscription no sandbox dedicado da Stripe. Tudo é fail-safe por padrão:
sem os 7 sinais de opt-in, nada remoto roda.

## 0. Princípios (leia antes de tudo)

- **sk_test prova "não-live", mas NÃO identifica qual sandbox está ativo** (ADR-005
  D6). A seleção do sandbox `roomix-prelaunch` é **confirmação manual** sua, reforçada
  por `STRIPE_SANDBOX_LABEL=roomix-prelaunch` + `ROOMIX_STRIPE_REMOTE_SMOKE_ACK`.
- O serviço **não fabrica** aprovação humana nem credencial. A aprovação vem de um
  `approval_request` aprovado (ações `billing.*` deferred).
- O provisionamento **nunca** marca Invoice paid, **nunca** altera MRR/acesso/plano.
- **NUNCA** cole `STRIPE_SECRET_KEY` no repositório, em commit, em log ou em issue.

## 1. Selecionar o sandbox `roomix-prelaunch`

No **Dashboard** Stripe:

1. Faça login na conta correta.
2. Ative o modo de **teste** (toggle "Test mode" / sandbox).
3. Se a conta tiver múltiplos sandboxes, selecione explicitamente o sandbox
   **`roomix-prelaunch`** no seletor de ambiente.
4. Em **Developers → API keys**, copie a **Secret key de teste** (`sk_test_…`) do
   sandbox selecionado. (Ela começa com `sk_test_`; jamais use `sk_live_`.)

Via **Stripe CLI** (opcional, reforço): autentique com `stripe login` e confirme que
o ambiente ativo corresponde ao sandbox esperado antes de qualquer operação.

## 2. Validação MANUAL do ambiente (obrigatória)

Como `sk_test_` não identifica o sandbox, **valide manualmente** antes do smoke
remoto:

- Confirme no Dashboard que está no sandbox **`roomix-prelaunch`** (nome visível no
  seletor de ambiente).
- Confirme que a Secret key copiada pertence a esse sandbox.
- Exporte as variáveis **no seu shell local** (NUNCA no repo):

```bash
export STRIPE_ENABLED=true
export STRIPE_MODE=sandbox
export STRIPE_SECRET_KEY=sk_test_...        # do sandbox roomix-prelaunch
export STRIPE_WEBHOOK_SECRET=whsec_...      # do sandbox (presença exigida)
export STRIPE_SANDBOX_WRITE_ENABLED=true
export STRIPE_SANDBOX_SMOKE_ENABLED=true
export ROOMIX_STRIPE_REMOTE_SMOKE_ACK=I_UNDERSTAND_SANDBOX_WRITES
export STRIPE_SANDBOX_LABEL=roomix-prelaunch
```

Sem **todos** os 7 sinais, o smoke remoto imprime `NÃO EXECUTADO` e sai 0 (bloqueio
seguro — não é falha).

## 3. Declarar e validar o mapeamento Plan → Price

1. Crie o **Price** no sandbox (recurring, moeda e valor desejados). Copie o
   `price_…`.
2. Declare o mapeamento + os **esperados** (moeda/valor/intervalo) via
   `BillingPlanPriceMapStore.upsertMapping({ planCode, externalPriceId, expectedCurrency,
   expectedUnitAmountCents, expectedInterval })`. Isso reseta a validação para
   `pending`.
3. Busque o Price no sandbox e valide com `validateStripePrice(expected, price)`:
   - `valid`     → registre com `recordValidation({ planCode, status: 'valid' })`.
   - `divergent` / `missing` / `livemode_rejected` → **corrija** o Price ou os
     esperados; o provisionamento de Subscription é **bloqueado** até `valid`.
4. Confirme via read model (`stripeSyncReadModel.planPriceViews()`) que
   `readyForProvisioning === true`.

## 4. Dry-run (padrão)

```bash
npx tsx scripts/stripe-provisioning-remote-smoke.ts
```

- Sem opt-in → `NÃO EXECUTADO` (exit 0).
- Com opt-in completo → imprime o **plano** (Customer sintético
  `sandbox-<id>@example.invalid`, metadata mínima `roomix_*`, pré-condição de Price
  validado). **Nenhuma escrita real.**

## 5. Executar o provisionamento controlado

Somente após dry-run revisado e aprovação humana válida:

- `provisionCustomer({ billingAccountId, approval, provisioningRunId })` — idempotente:
  se já houver ref de customer ativa, retorna a existente (não recria).
- `provisionSubscription({ subscriptionId, billingAccountId, planCode, approval })` —
  exige Customer mapeado + Price `valid` + plano ativo; idempotente por ref.

O `--execute` do smoke remoto é o gate explícito. A escrita real usa o
`stripeProvider.executeGatedWrite` (revalida todos os gates) com a `sk_test_` do
sandbox. IDs externos saem **sanitizados**.

## 6. Cleanup (subcomando separado e explícito)

```bash
npx tsx scripts/stripe-provisioning-remote-smoke.ts --cleanup            # dry-run
npx tsx scripts/stripe-provisioning-remote-smoke.ts --cleanup --execute  # efetiva
```

- Cancela a **Subscription sandbox** e **marca** as refs como encerradas (audit).
- **NÃO** apaga histórico de auditoria nem remove refs (ADR-005 D4: arquivar, não
  deletar).

## 7. O que NUNCA fazer

- **NUNCA** usar `sk_live_` / modo live / checkout / pagamentos reais.
- **NUNCA** enviar PII (nome, telefone, CPF, CNPJ, endereço, e-mail real) para a
  Stripe — só identidade sintética `sandbox-<id>@example.invalid` e metadata
  `roomix_*`.
- **NUNCA** rodar o smoke remoto em CI/deploy.
- **NUNCA** commitar/colar `STRIPE_SECRET_KEY`/`STRIPE_WEBHOOK_SECRET` no repo, log,
  PR ou issue.
- **NUNCA** marcar Invoice paid, alterar MRR/acesso/plano pelo provisionamento.
- **NUNCA** referenciar o Domínio B (pagamentos dos hotéis) neste fluxo.
```
