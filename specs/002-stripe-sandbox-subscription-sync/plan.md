# Plano Técnico — Stripe Sandbox Subscription Sync

> FASE 3. Deriva de [spec.md](./spec.md). Incremental e gated. **Domínio A,
> sandbox-only.** Migrations aditivas/reversíveis. Sem rede em teste padrão.

## B1.1 — Configuração segura

- Variáveis **apenas em `.env.example`** (não tocar `.env` real): `STRIPE_ENABLED=false`,
  `STRIPE_MODE=sandbox`, `STRIPE_SECRET_KEY=sk_test_placeholder`,
  `STRIPE_WEBHOOK_SECRET=whsec_placeholder`, `STRIPE_API_VERSION=<fixa>`,
  `STRIPE_SANDBOX_WRITE_ENABLED=false`, `STRIPE_SANDBOX_SMOKE_ENABLED=false`.
- Config central (`server/billing/stripe/stripeConfig.ts`) — **desabilitada por
  padrão**. **Falha segura** quando: Stripe desabilitado · modo ≠ sandbox · chave
  ≠ `sk_test_` · webhook secret ausente · chave live detectada · operação externa
  sem flag de escrita sandbox. Nunca expõe segredo; nunca no bundle/log/frontend.

## B1.2 — Persistência mínima (aditiva, PG+SQLite)

Analisar Fase A antes. Adicionar o **mínimo**, genérico para futuros provedores
sem abstração excessiva:
- `billing_external_refs` — mapeamento `(provider, environment, internal_type,
  internal_id) ↔ (external_object_type, external_object_id)`. Escopo Domínio A.
- `billing_external_events` — envelope **sanitizado** de evento:
  `provider, environment, external_event_id, type, received_at, processing_state
  (received/processed/ignored/unresolved/failed), external_ref_min, payload_hash,
  sanitized_error`. **Sem corpo bruto.**
- `billing_plan_price_map` — `plano Roomix → Stripe Price ID` **sandbox** (DP-B6),
  explícito e auditável.
- Unicidade: `(provider, environment, external_event_id)` e
  `(provider, environment, external_object_type, external_object_id)`.
- Índices por billing_account/subscription/invoice. **Zero** ref ao Domínio B,
  sem FK destrutiva, sem backfill, sem DROP/RENAME.

## B1.3 — Stripe provider adapter

`server/billing/stripe/stripeProvider.ts`, obedecendo às **portas da Fase A**.
Capacidades mínimas: validar config sandbox · consultar Customer/Subscription/
Invoice · normalizar Stripe → contratos internos · **preparar** criação sandbox de
Customer/Subscription · idempotency key em toda escrita · **não escreve por
padrão** · falha segura se escrita desabilitada · erros tipados e **sanitizados**
· **nunca finge** que uma chamada ocorreu. **Não cria Product/Price** nem
customer/subscription em boot/migration/seed/startup/teste/sync. Criação sandbox
exige simultaneamente: Stripe habilitado · sandbox · `sk_test` · flag de escrita ·
**aprovação humana válida** · plano com Price ID sandbox mapeado · idempotency key
determinística · audit trail · sem dependência de frontend.

## B1.4 — Webhook seguro

Rota dedicada (módulo isolado `server/billing/stripe/stripeWebhook.ts` + registrador;
**wiring do raw-body em `server.ts` documentado**, não editado amplo). Requisitos:
corpo **bruto preservado** p/ validação · valida `Stripe-Signature` via SDK · JSON
middleware **não** altera o corpo antes da validação · resposta rápida · **não
persiste/loga corpo bruto nem headers completos** · só sandbox · rejeita
`livemode=true` · persiste **envelope sanitizado** · dedup por event id · idempotente
· transação curta + estado de processamento (sem worker longo no endpoint).

Eventos suportados: `customer.subscription.created/updated/deleted`,
`invoice.finalized/paid/payment_failed/payment_action_required/finalization_failed/
voided/marked_uncollectible`. Para cada: mapear estado externo · registrar correlação
· aplicar **só** transições internas permitidas (`invoiceState`) · audit · sem
duplicidade · **nunca** alterar Domínio B · **nunca** liberar/revogar acesso.

Regras: `invoice.paid` → `paid` **só** com assinatura válida + sandbox + invoice
Stripe correspondente + vínculo local inequívoco + valor compatível (ou divergência
registrada) + evidência persistida + transição permitida. `invoice.payment_failed`
e `payment_intent.succeeded` → nunca `paid`. Desconhecido → `ignored` (sem 5xx).
Sem vínculo → `unresolved` (não cria entidade). Duplicado → sem duplicar efeito.
Falha transitória → reprocessável. Falha permanente → auditável, erro sanitizado.

## B1.5 — Leitura e reconciliação

- Ampliar **read models** do Domínio A com status de sync sandbox (só dados
  internos; nunca segredo/metadata/payload). Não alterar telas sem endpoint seguro
  pronto; preservar read-only; **não** editar `server.ts` protegido amplo — se o
  wiring do Console depender de WIP ambíguo, **módulo isolado + documentar bloqueio**.
- Reconciliação sandbox **manual/interna**: consultar objetos já mapeados · comparar
  externo × interno · registrar divergências · **não** criar/corrigir
  automaticamente · **nunca** mudar plano/preço/acesso · **nunca** chamar Stripe em
  teste padrão · smoke remoto **só** com flag explícita + chaves sandbox.

## Paralelizável vs sequencial

| Paralelo (arquivos distintos) | Sequencial |
|---|---|
| migrations PG ∥ SQLite ∥ `.env.example` ∥ stripeConfig | adapter depois de config; processor depois de adapter+repo |
| events-repo ∥ external-refs-repo | webhook depois de config+repo+SDK |
| testes por área ∥ runbook | reconciliação depois de adapter+refs |

## Riscos & mitigação

- Vazar segredo → config nunca loga/expõe; testes sem chave real; `.env` intocado.
- Corpo bruto → nunca persistido/logado (CA-B2); só hash.
- `paid` sem evidência → gating em B1.4 + `invoiceState`.
- Tocar Domínio B → CA-B7 (teste de segregação) + revisão.
- Editar `server.ts` protegido → handler isolado + wiring documentado.
