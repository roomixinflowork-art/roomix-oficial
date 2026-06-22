# ADR-005 — Provisionamento controlado, identidade sintética e gating do smoke remoto

- **Status:** Aceito (Fase B.2)
- **Data:** 2026-06-21
- **Relacionado:** [spec 003](./spec.md) · [ADR-003](../002-stripe-sandbox-subscription-sync/adr-003-stripe-sdk-and-webhook-wiring.md) · Constituição Art. II/IV

## Contexto

A Fase B.2 pode, sob opt-in explícito, criar objetos **reais de sandbox** (Customer,
Subscription) no ambiente dedicado `roomix-prelaunch`. Isso exige: (1) orquestrar as
primitivas gated já existentes sem recriá-las; (2) garantir **identidade sintética**
e zero PII; (3) impedir execução acidental (CI/boot/teste); (4) lidar com a limitação
de que `sk_test_` **prova não-live** mas **não identifica** qual sandbox está ativo.

## Decisão

### D1 — Serviço de provisionamento orquestra primitivas existentes

`stripeProvisioningService` **não** reimplementa escrita: usa
`stripeProvider.prepareCreateCustomer/prepareCreateSubscription` (gates) +
`executeGatedWrite` (revalida e chama a API sandbox) + `buildIdempotencyKey`. O
serviço adiciona apenas a **orquestração de pré-condições** e a **persistência de
referências** (`billing_external_refs`) **após** resposta válida.

**Pré-condições (todas):** Stripe on · sandbox · `sk_test` ·
`STRIPE_SANDBOX_WRITE_ENABLED=true` · **aprovação humana válida** · `BillingAccount`
local válido · plano ativo · Price mapeado **e validado** (ADR-004) · idempotency key
· identidade sintética · ausência de live.

### D2 — Identidade sintética e metadata mínima

Customer sandbox usa **identificador local não sensível** + e-mail sintético em
domínio reservado (`sandbox-<id>@example.invalid`) **apenas** no caminho remoto.
Metadata mínima: `roomix_billing_account_id`, `roomix_subscription_id` (quando
aplicável), `roomix_environment=sandbox`, `roomix_provisioning_run_id`. **Nunca**
nome real, telefone, CPF, CNPJ, endereço ou qualquer PII. (O `stripeProvider` é
estendido cirurgicamente para incluir `roomix_provisioning_run_id`.)

### D3 — Persistência após resposta + retry idempotente

`billing_external_refs` é gravado **somente após** a Stripe confirmar o objeto.
Falha parcial (Customer ok, Subscription falha) deixa **estado claro** e é
**reprocessável**: a idempotency key determinística (`roomix:stripe:sandbox:<op>:<id>`)
garante que o retry **não duplica** Customer nem Subscription. Criar Customer **só**
se não houver ref externa **ativa**; criar Subscription **só** após Customer + Price.
**Nunca** fingir sucesso; **nunca** marcar Invoice paid, alterar MRR/acesso/plano.

### D4 — Reversibilidade operacional

Preferir **cancelar/arquivar** o objeto sandbox a **apagar** a referência local. O
cleanup do smoke cancela a Subscription sandbox e **marca** as refs como encerradas;
**não** apaga histórico de auditoria nem remove refs sem registro.

### D5 — Gating do smoke remoto (opt-in fail-safe)

`scripts/stripe-provisioning-remote-smoke.ts` exige **simultaneamente**:
`STRIPE_ENABLED=true`, `STRIPE_MODE=sandbox`, `STRIPE_SECRET_KEY=sk_test_…`,
`STRIPE_SANDBOX_WRITE_ENABLED=true`, `STRIPE_SANDBOX_SMOKE_ENABLED=true`,
`ROOMIX_STRIPE_REMOTE_SMOKE_ACK=I_UNDERSTAND_SANDBOX_WRITES`,
`STRIPE_SANDBOX_LABEL=roomix-prelaunch`. **Dry-run por padrão**; **cleanup** é um
comando **separado** e explícito. Sem opt-in/credencial → **bloqueio seguro**:
registra "não executado por falta de opt-in/configuração" (não é falha). **Nunca**
roda em CI/deploy; **nunca** sem todas as flags. **Nunca** inventa credencial nem
pede para o usuário colar segredo no repositório.

### D6 — Limite de identificação do ambiente

`sk_test_` prova **não-live**, mas **não** identifica o sandbox selecionado. A
aplicação **não assume** que qualquer `sk_test` é o `roomix-prelaunch`. Confirmação
via `STRIPE_SANDBOX_LABEL` (sem segredo) + ACK + **validação manual no runbook**
antes do smoke remoto. Se houver endpoint da API compatível para confirmar conta/
ambiente, usá-lo como reforço; **enquanto não houver**, o limite é documentado e a
confirmação operacional é **obrigatória**.

## Consequências

- **Seguro por padrão:** nada remoto roda sem 7 sinais explícitos + ACK + label.
- **Auditável e reversível:** refs após resposta; cancelamento preferido a deleção.
- **Honesto:** o wiring real do webhook em `server.ts` segue **pendente** (ADR-003) —
  esta fase não simula entrega remota de webhook em ambiente real (DP-B2-6).
- **Custo:** confiança parcial na seleção manual do sandbox (mitigada por label+ACK).

## Alternativas rejeitadas

- **Assumir que `sk_test` = sandbox esperado** → inseguro; rejeitado (D6).
- **Reimplementar a escrita Stripe no serviço** → duplicaria gates já testados;
  rejeitado (D1 reusa o provider).
- **Apagar refs no cleanup** → perde rastreabilidade; rejeitado (D4 arquiva).
