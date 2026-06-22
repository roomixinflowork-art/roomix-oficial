# Plano Técnico — Stripe Sandbox Controlled Provisioning & Reconciliation

> FASE 3. Deriva de [spec.md](./spec.md). Incremental e **gated**. **Domínio A,
> sandbox-only.** Migrations **aditivas/reversíveis**. Sem rede em teste padrão.
> Reaproveita as primitivas da Fase B.1/B.1.1 (`stripeProvider`, `stripeClient`,
> `billingExternalRefsRepository`, `billingExternalEventsRepository`, `invoiceState`,
> aprovação da Fase A) — **sem** reabrir o core.

## Estado herdado (não reimplementar)

- `stripeProvider.ts` já expõe o caminho de escrita **gated**:
  `prepareCreateCustomer` / `prepareCreateSubscription` (lançam
  `StripeWriteDisabledError` / `StripeApprovalRequiredError`) + `executeGatedWrite`
  (revalida gates e só então chama a API sandbox) + `buildIdempotencyKey`
  determinística + `HumanApprovalProof`. **Esta fase orquestra**, não recria.
- `billing_plan_price_map` já existe (id, plan_code, provider, environment,
  external_price_id, active) com `UNIQUE(plan_code, provider, environment)` e
  `mapPlanToPrice` (read). **Falta** write/validação/metadados esperados.
- `plans` (001) **não tem preço** (só code/name/limits_json) → os valores esperados
  (moeda/valor/intervalo) são **declarados no mapeamento** (ADR-004).

## Camada B2.1 — Preflight e endurecimento

- Validar dependência Stripe **exata** (`"stripe": "22.2.2"`) + lockfile coerente.
- Reafirmar (por teste): Stripe desabilitado por padrão; `sk_live` rejeitada; toda
  escrita remota exige flags + aprovação; **sem** network call em boot/import/
  migration/teste padrão; isolamento A × B por análise estática (grep Domínio B).
- Documentar o limite entre "sandbox padrão" e "sandbox dedicado `roomix-prelaunch`"
  (label + ACK; `sk_test` prova não-live, não identifica o sandbox).
- **Arquivos:** `package.json` (cirúrgico, já feito), `.env.example` (append B.2),
  reforço no smoke offline.

## Camada B2.2 — Catálogo e mapeamento de planos (Plan → Price)

- Estender `billing_plan_price_map` (migration **aditiva**) com colunas **nullable**:
  `expected_currency`, `expected_unit_amount_cents`, `expected_interval`,
  `last_validated_at`, `validation_status`, `validation_note`. **Sem** DROP/RENAME/
  backfill. PG + SQLite.
- Contrato de mapeamento **explícito** (ADR-004): só Price IDs `price_…` sandbox;
  validar que o Price **existe** e **não é livemode**; validar moeda/valor/intervalo
  contra os **esperados** declarados; registrar divergência **sem** sobrescrever
  local; **um Price ativo** por `(plan_code, provider, environment)` (UNIQUE
  existente); impedir mesmo Price em planos **incompatíveis**; **audit** em criar/
  alterar/desativar/exclusão lógica; **nunca** criar Product/Price automaticamente.
- **Arquivos:** `migrations/postgres/039_*`, `migrations/sqlite/040_*`,
  estender `billingExternalRefsRepository.ts` (write/validate do price map) **ou**
  módulo novo `server/billing/stripe/stripePlanPriceMap.ts` (validação pura) +
  `billingPlanPriceMapRepository.ts` (write/audit). Preferir módulo novo p/ não
  inchar o repo de refs.

## Camada B2.3 — Provisionamento sandbox controlado

- **Serviço novo** `server/billing/stripe/stripeProvisioningService.ts`: orquestra
  as primitivas do `stripeProvider`. Pré-condições (todas obrigatórias): Stripe on +
  sandbox + `sk_test` + `STRIPE_SANDBOX_WRITE_ENABLED` + **aprovação humana válida**
  + `BillingAccount` local válido + plano ativo + Price mapeado e validado +
  identidade **sintética** + idempotency key + ausência de live.
- **Customer**: criar **só** se não houver ref externa **ativa**; metadata mínima
  rastreável (`roomix_billing_account_id`, `roomix_environment=sandbox`,
  `roomix_provisioning_run_id`, e `roomix_subscription_id` quando aplicável);
  **nunca** nome/telefone/CPF/CNPJ/endereço/PII; e-mail sintético em domínio
  reservado (`sandbox-<id>@example.invalid`) **apenas** no caminho remoto.
- **Subscription**: criar **só após** Customer + Price mapeado; idempotency key
  determinística; **nenhuma** Subscription Stripe ativa equivalente já existente.
- **Persistência**: gravar `billing_external_refs` **somente após** resposta válida
  da Stripe; em falha parcial, registrar estado claro + permitir **retry idempotente**
  (a mesma key não duplica). **Nunca** fingir sucesso; **nunca** criar em boot/
  migration/seed/teste offline. **Não** marcar Invoice paid; **não** liberar acesso;
  **não** alterar MRR/plano; registrar estado externo inicial.
- Estender o `stripeProvider` (cirúrgico) para incluir `roomix_provisioning_run_id`
  na metadata do Customer (hoje só 2 chaves) — preservando o resto.
- **Arquivos:** `stripeProvisioningService.ts` (novo), `stripeProvider.ts`
  (metadata cirúrgica), integração com aprovação (Fase A) via `HumanApprovalProof`.

## Camada B2.4 — Leitura e reconciliação (detect-only)

- Estender `stripeReconciliation.ts`: consultar Customer/Subscription/Invoice
  **mapeados**; normalizar estados externos; comparar com interno; registrar
  divergências de **valor, moeda, intervalo, status, existência, cancelamento,
  invoice associada**. **Não corrige**; **não** altera plano/acesso/MRR; **não**
  marca paid (exceto a regra já aprovada de `invoice.paid` com evidência —
  inalterada); reprocessável; **sem** API externa por padrão (opt-in).
- Read model seguro (Domínio A): status de sync **sem** segredo/metadata/payload.
- **Arquivos:** `stripeReconciliation.ts` (estender), `stripeSyncReadModel.ts`
  (novo, opcional/só dados internos).

## Camada B2.5 — Smoke remoto opt-in

- Script **separado** `scripts/stripe-provisioning-remote-smoke.ts`. Exige **todas**:
  `STRIPE_ENABLED=true`, `STRIPE_MODE=sandbox`, `STRIPE_SECRET_KEY=sk_test_…`,
  `STRIPE_SANDBOX_WRITE_ENABLED=true`, `STRIPE_SANDBOX_SMOKE_ENABLED=true`,
  `ROOMIX_STRIPE_REMOTE_SMOKE_ACK=I_UNDERSTAND_SANDBOX_WRITES`,
  `STRIPE_SANDBOX_LABEL=roomix-prelaunch`. Identidade sintética
  (`sandbox-<id>@example.invalid`); **nunca** e-mail/cartão real; cria **mínimo**;
  registra IDs externos **sanitizados**; **dry-run por padrão**; **cleanup** explícito
  e separado (cancela Subscription sandbox + marca refs como encerradas; **não**
  apaga histórico de auditoria nem refs sem registro; **não** roda automaticamente).
- **Bloqueio seguro**: sem opt-in/credencial → registra "não executado por falta de
  opt-in/configuração" (não é falha de implementação). **Nunca** roda em CI/deploy;
  **nunca** sem todas as flags.
- **Arquivos:** `scripts/stripe-provisioning-remote-smoke.ts` (novo),
  `scripts/stripe-provisioning-smoke.ts` (offline, novo).

## Paralelizável vs sequencial

| Paralelo (arquivos distintos) | Sequencial |
|---|---|
| migration PG ∥ SQLite ∥ `.env.example` | repo price-map depois das migrations |
| validação pura de Price ∥ runbook | provisioning depois de price-map + provider |
| smoke offline ∥ análise | reconciliação depois de provisioning + refs |
| | remote smoke depois de tudo (gated) |

**Regra de orquestração:** agentes paralelos **não** editam o mesmo arquivo.

## Riscos & mitigação

- **Falsa sensação de "sandbox certo"** → label + ACK + runbook de validação manual
  (sk_test não identifica o sandbox).
- **Vazar segredo/PII** → metadata mínima sintética; nada logado; `.env` intocado.
- **Duplicar Customer/Subscription** → idempotency key determinística + checar ref
  ativa antes de criar.
- **Efeito colateral comercial** → provisioning **nunca** toca paid/MRR/acesso/plano.
- **Editar `server.ts` protegido** → serviço isolado; wiring real do webhook segue
  documentado/pendente (ADR-003).
- **Migration destrutiva** → só ADD COLUMN nullable; sem DROP/RENAME/backfill.
