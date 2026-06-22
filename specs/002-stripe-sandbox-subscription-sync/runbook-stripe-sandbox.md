# Runbook — Stripe Sandbox Subscription Sync (Fase B.1)

> Domínio A apenas (assinatura Roomix). **Sandbox-only, desabilitado por padrão.**
> Sem cobrança real, sem checkout, sem Stripe.js, sem deploy.
> **Nunca** versionar chave/segredo. **Nunca** usar `sk_live`/`pk_live`/`livemode=true`.
> Fonte de verdade comercial é o Roomix; o Stripe é só estado externo + evidência.

Este runbook é operacional e **sem segredos, URLs privadas ou PII**. Todos os
valores reais (chaves, secret de webhook) ficam **fora do Git**, só no ambiente
local de quem opera.

---

## 1. Variáveis necessárias

Lidas exclusivamente por `server/billing/stripe/stripeConfig.ts` (único ponto que
toca `process.env` para credenciais Stripe). Placeholders documentados em
`.env.example` (bloco "Stripe Sandbox Subscription Sync (Fase B.1)").

| Variável | Default seguro | Significado |
|---|---|---|
| `STRIPE_ENABLED` | `false` | Habilita a integração. **`false` = desligado** (falha segura). |
| `STRIPE_MODE` | `sandbox` | Único modo aceito nesta fase. Qualquer outro → `STRIPE_MODE_NOT_SANDBOX`. |
| `STRIPE_SECRET_KEY` | `sk_test_placeholder` | DEVE começar com `sk_test_`. `sk_live`/`pk_live` → `STRIPE_LIVE_KEY_REJECTED`. |
| `STRIPE_WEBHOOK_SECRET` | `whsec_placeholder` | Signing secret do webhook (presença obrigatória p/ "pronto"). |
| `STRIPE_API_VERSION` | `2024-06-20` | Versão fixa enviada em toda chamada. |
| `STRIPE_SANDBOX_WRITE_ENABLED` | `false` | Habilita **preparar** escrita externa sandbox. Ainda exige aprovação humana. |
| `STRIPE_SANDBOX_SMOKE_ENABLED` | `false` | Habilita smoke remoto opt-in (leitura sandbox real). |

A config nunca expõe o valor de chave/segredo: só booleans de presença
(`secretKeyPresent`, `webhookSecretPresent`). O valor sai apenas por
`getSecretKey()` / `getWebhookSecret()` no backend — **nunca** logado, **nunca**
no bundle/frontend.

---

## 2. Como pôr, por SO, as chaves de teste localmente (nunca versionar)

Defina as variáveis **na sessão do shell** (ou num `.env` local **não versionado**
— confirme que `.env` está no `.gitignore`). Use sempre chaves de **teste**
(`sk_test_…`) e o **webhook secret de teste** (`whsec_…`) do seu Stripe sandbox.

PowerShell (Windows) — só na sessão atual:

```powershell
$env:STRIPE_ENABLED = "true"
$env:STRIPE_MODE = "sandbox"
$env:STRIPE_SECRET_KEY = "sk_test_xxx"        # da sua conta sandbox
$env:STRIPE_WEBHOOK_SECRET = "whsec_xxx"       # do endpoint de teste
$env:STRIPE_SANDBOX_WRITE_ENABLED = "false"
$env:STRIPE_SANDBOX_SMOKE_ENABLED = "false"
```

bash / zsh (Linux/macOS / Git Bash):

```bash
export STRIPE_ENABLED=true
export STRIPE_MODE=sandbox
export STRIPE_SECRET_KEY=sk_test_xxx
export STRIPE_WEBHOOK_SECRET=whsec_xxx
export STRIPE_SANDBOX_WRITE_ENABLED=false
export STRIPE_SANDBOX_SMOKE_ENABLED=false
```

**Nunca** cole o valor real em `.env.example`, em commit, em PR, em log, em chat
ou em ticket. Se uma chave vazar, rotacione-a imediatamente no dashboard Stripe.

---

## 3. Como criar um webhook de teste (depois)

Esta fase **não** monta a rota no `server.ts` (protegido). O handler é isolado em
`server/billing/stripe/stripeWebhook.ts` e o wiring está **documentado** no
cabeçalho desse arquivo. Quando for ligar:

1. No Stripe Dashboard, em modo **Test**, crie um endpoint de webhook apontando
   para a rota (default `/api/billing/stripe/webhook`).
2. Assine apenas os eventos suportados (lista fechada):
   `customer.subscription.created/updated/deleted`,
   `invoice.finalized`, `invoice.paid`, `invoice.payment_failed`,
   `invoice.payment_action_required`, `invoice.finalization_failed`,
   `invoice.voided`, `invoice.marked_uncollectible`.
3. Monte a rota **com `express.raw({ type: 'application/json' })` ANTES** do
   `express.json()` global — o corpo bruto é obrigatório para validar a assinatura.
   Sem o raw, o JSON global re-serializa o corpo e a verificação falha.
4. Localmente, prefira o Stripe CLI (`stripe listen --forward-to …`) em modo
   teste — ele entrega o `whsec_…` do listener.

O handler responde rápido, valida assinatura, rejeita `livemode=true`, deduplica
por `external_event_id`, persiste só o **envelope sanitizado** (`payload_hash`,
sem corpo bruto) e aplica `invoice.paid` exclusivamente via `invoiceState`.

---

## 4. Como obter o webhook secret sem versionar

- **Endpoint do Dashboard (test):** abra o endpoint → "Signing secret" → revele →
  copie o `whsec_…` direto para a variável de ambiente da sua sessão (passo 2).
- **Stripe CLI (test):** `stripe listen --forward-to <rota>` imprime o
  `whsec_…` do listener — use esse valor enquanto o `listen` estiver ativo.

Em ambos os casos o valor **só** vai para a variável de ambiente local. Nunca
para Git, log ou chat. Para CI/produção (futuro), use um secret manager.

---

## 5. Como rodar o smoke SEM rede

O smoke é 100% offline: gera a assinatura de teste localmente via **SDK oficial**
(`Stripe.webhooks.generateTestHeaderString`) e verifica com
`stripe.webhooks.constructEvent` (HMAC interno do SDK, offline — Fase B.1.1), usa
fixtures sintéticas e um SQLite **temporário** que ele mesmo migra e remove. **Não**
usa chave/segredo real nem chama a API Stripe.

```bash
npx tsx scripts/stripe-sandbox-smoke.ts
```

O smoke de **integração** (`scripts/stripe-webhook-integration-smoke.ts`) prova a
ordem de middleware (`express.raw` antes do `express.json()` global) num app Express
descartável em loopback efêmero — também sem rede externa:

```bash
npx tsx scripts/stripe-webhook-integration-smoke.ts
```

Saída esperada: `20/20 verificações passaram` e exit `0`. Os 20 casos cobrem
config desabilitada por padrão, rejeição de `sk_live`/`livemode`, assinatura
válida/inválida, ausência de corpo bruto, dedup, evento desconhecido/sem vínculo,
`invoice.paid` com e sem vínculo, `payment_intent.succeeded`/`payment_failed`
nunca paid, transição inválida bloqueada, segregação do Domínio B, escrita
gated por flag+aprovação, idempotency key estável, reconciliação read-only e
ausência de segredo/corpo bruto na persistência.

---

## 6. Como rodar smoke remoto SÓ com opt-in

Por padrão **nada** chama o Stripe. Uma reconciliação/leitura remota só é
permitida quando:

- `STRIPE_ENABLED=true`, `STRIPE_MODE=sandbox`, `STRIPE_SECRET_KEY=sk_test_…`,
  `STRIPE_WEBHOOK_SECRET` presente (sandbox pronto), **e**
- `STRIPE_SANDBOX_SMOKE_ENABLED=true`.

O guard é `isRemoteReconciliationAllowed(config)` em
`server/billing/stripe/stripeReconciliation.ts` — retorna `false` por padrão.
Só com a flag `true` + chaves sandbox válidas é que um caller de smoke remoto
pode decidir buscar estado do Stripe. O smoke offline padrão **não** depende
disso e nunca faz rede.

---

## 7. Como desabilitar o Stripe

Defina `STRIPE_ENABLED=false` (ou simplesmente não defina nenhuma `STRIPE_*`).
A config entra em falha segura: `isStripeSandboxReady` → `false`, leituras e o
webhook rejeitam (`STRIPE_NOT_SANDBOX_READY` / `STRIPE_DISABLED`), escrita
bloqueada. Nenhuma credencial é exposta. Para desligar a escrita mantendo a
leitura, basta `STRIPE_SANDBOX_WRITE_ENABLED=false` (default).

---

## 8. Como revisar eventos `unresolved`

Eventos sem vínculo local, com valor incompatível, ou que falharam ficam
auditáveis (sem PII) em `billing_external_events` com `processing_state` em
`unresolved` ou `failed`. Liste-os pelo repositório:

```ts
import { createConfiguredBillingExternalEventsStore } from "../server/db/billingExternalEventsRepository.ts";
const store = createConfiguredBillingExternalEventsStore();
const pending = await store.listUnresolved({ provider: "stripe", environment: "sandbox" });
// pending: [{ externalEventId, type, processingState, externalRefMin, payloadHash, sanitizedError, ... }]
```

Cada linha traz só o `external_event_id`, tipo, `payload_hash`, referência externa
mínima e erro sanitizado — **nunca** o corpo bruto. Para inspecionar o conteúdo
de um evento, consulte o **Dashboard Stripe (sandbox)** pelo `external_event_id`
(o Roomix não retém PII de terceiros, por ADR-002). Causas comuns:

- `INVOICE_PAID_NO_LOCAL_LINK`: falta mapear a invoice externa em
  `billing_external_refs` (crie o vínculo e reprocesse).
- `INVOICE_PAID_AMOUNT_MISMATCH`: valor externo difere do interno (revisar plano/
  fatura interna; **nunca** ajustar automaticamente).
- `failed`: erro transitório/permanente sanitizado em `sanitized_error`.

---

## 9. Como preparar o mapeamento Plano Roomix → Stripe Price ID (sandbox)

O mapa é **explícito, auditável e restrito a `environment='sandbox'`** (DP-B6),
na tabela `billing_plan_price_map` (`plan_code, provider, environment,
external_price_id, active`). **Nunca** hardcode Price ID em código. Crie o
Product/Price manualmente no Dashboard Stripe **sandbox** (a automação de
criação de Product/Price está fora de escopo) e registre o vínculo:

```sql
INSERT INTO billing_plan_price_map
  (id, plan_code, provider, environment, external_price_id, active)
VALUES
  ('bppm-...', '<plan_code_roomix>', 'stripe', 'sandbox', 'price_<sandbox>', 1);
```

Resolução em runtime: `refsStore.mapPlanToPrice({ planCode, provider: 'stripe',
environment: 'sandbox' })` devolve o Price ativo. Sem mapeamento, a preparação de
escrita lança `StripePriceNotMappedError` — nunca finge nem inventa preço.

---

## 10. Como confirmar que nada live foi usado

- **Chave:** `STRIPE_SECRET_KEY` começa com `sk_test_`. A config **rejeita**
  `sk_live`/`pk_live` com `STRIPE_LIVE_KEY_REJECTED` (caso 02 do smoke).
- **Eventos:** qualquer `livemode=true` é rejeitado pelo webhook com
  `LIVEMODE_REJECTED` (400) e **não** é persistido (caso 03 do smoke).
- **Ambiente:** todas as linhas de `billing_external_refs` e
  `billing_external_events` têm `environment='sandbox'`. Verifique:

  ```sql
  SELECT DISTINCT environment FROM billing_external_events; -- esperado: só 'sandbox'
  SELECT DISTINCT environment FROM billing_external_refs;   -- esperado: só 'sandbox'
  ```

- **Escrita:** nenhuma escrita externa ocorre sem
  `STRIPE_SANDBOX_WRITE_ENABLED=true` **e** aprovação humana válida (ações
  `billing.*` deferred do `approvalDispatcher`). Por padrão, leitura apenas.
- **Sem segredo vazado:** a config serializada (`JSON.stringify`) contém só
  booleans de presença; chave/segredo nunca aparecem em log/bundle/persistência
  (caso 20 do smoke).
