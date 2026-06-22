# ADR-003 — SDK oficial Stripe para `constructEvent` e wiring testável do webhook

- **Status:** Aceito (Fase B.1.1)
- **Data:** 2026-06-21
- **Relacionado:** [spec 002](./spec.md) · [ADR-002](./adr-002-stripe-mapping-and-no-raw-payload.md) · Constituição Art. II/III

## Contexto

Na Fase B.1, a verificação de assinatura do webhook Stripe foi implementada com um
**HMAC manual** (`server/billing/stripe/stripeSignature.ts`), replicando o esquema
oficial (`Stripe-Signature: t=<unix>,v1=<hex>`, HMAC-SHA256 de `${t}.${rawBody}`)
com comparação constant-time e proteção de replay. O SDK oficial
`stripe@22.2.2` **já estava instalado** (`package.json` / `node_modules`), porém não
era usado no caminho de verificação.

Manter criptografia caseira para verificação de assinatura é um passivo: qualquer
divergência sutil do esquema canônico da Stripe (parsing do header, múltiplos
schemes `v1`, normalização do corpo, janela de tolerância) vira bug de segurança ou
de compatibilidade. A implementação oficial é mantida, auditada e evolui junto com a
plataforma.

## Decisão

1. **Usar o SDK oficial para verificar+parsear o webhook.** O handler passa a usar
   `stripe.webhooks.constructEvent(rawBody, signatureHeader, webhookSecret)`, que
   **verifica a assinatura E parseia o JSON num único passo** e **lança** em
   assinatura inválida (traduzido para **400**). Substitui `verifyStripeSignature` +
   `JSON.parse` manual.

2. **Remover o HMAC manual.** `stripeSignature.ts` foi **excluído** após atualizar
   todos os importadores. Os geradores de assinatura de **teste** passaram a usar
   `Stripe.webhooks.generateTestHeaderString({ payload, secret, timestamp })`
   (offline, sem rede).

3. **Cliente Stripe LAZY e isolado** (`server/billing/stripe/stripeClient.ts`).
   `getStripeClient(config)` valida a config sandbox (`assertSandboxReady`) e retorna
   `new Stripe(secretKey, { apiVersion })`. **Nunca** instancia em
   import/boot/migration/seed/teste padrão — só quando um evento real chega. A chave
   nunca é logada; erros são tipados e sanitizados. O cast mínimo
   `apiVersion as <tipo do construtor>` é necessário porque os tipos do SDK só
   refletem a API "latest" enquanto a config fixa `2024-06-20` (sem `any`/`ts-ignore`).

4. **Verificador injetável para testabilidade.** `StripeWebhookDeps.constructEvent`
   permite injetar a função de verificação; o **default** (em `registerStripeWebhook`)
   é `createSdkConstructEvent(config)` (SDK, lazy). Os testes injetam a sua própria,
   também via SDK + secret de teste, com `receivedAt` determinístico.

5. **Wiring de produção testado em isolamento; produção pendente.** Um app Express
   mínimo e descartável (`scripts/stripe-webhook-integration-smoke.ts`) **prova a
   ordem de middleware**: rota Stripe com `express.raw({ type: 'application/json' })`
   **antes** do `express.json()` global, JSON global ativo só para as demais rotas, e
   o `rawBody` chegando **intacto** ao `constructEvent`. O servidor usa
   `http.createServer(app).listen(0)` em **127.0.0.1** (loopback efêmero), fechado ao
   fim; **nenhuma chamada externa ao Stripe**. O **wiring real em `server.ts`
   permanece pendente** porque `server.ts` é **WIP protegido** nesta etapa — o
   registrador (`registerStripeWebhook`) já está pronto e documentado para ser
   montado acima do `app.use(express.json(...))` quando o `server.ts` for liberado.

## Consequências

- **Segurança:** verificação de assinatura delegada à implementação oficial
  (constant-time, replay, parsing canônico) — sem criptografia caseira.
- **Preservação:** todo o comportamento da B.1 é mantido — rejeição de
  `livemode=true` (400), falha segura fora de sandbox, **não** persistir/logar corpo
  bruto nem assinatura (ADR-002), dedup por `external_event_id`, estados
  `ignored`/`unresolved`, fix de retry (transitória→5xx, permanente→200, reentrega
  reprocessa estado incompleto), audit trail, e `invoice.paid` como **única** via
  automática de baixa (vínculo + valor compatível + evidência + transição via
  `invoiceState`).
- **Lazy/seguro por padrão:** importar os módulos não instancia o SDK; desabilitado
  por padrão; `sk_live`/`livemode` rejeitados; segredo nunca logado.
- **Reversível:** mudança localizada em `server/billing/stripe/*` e scripts; o
  Domínio A/B permanece intocado; nada de live/rede/commit nesta etapa.
- **Pendência explícita:** ativar o webhook em produção exige montar
  `registerStripeWebhook` no `server.ts` (acima do `express.json()` global), o que
  fica para quando `server.ts` sair do estado WIP protegido.

## Alternativas rejeitadas

- **Manter o HMAC manual:** passivo de segurança/manutenção; reinventa o que o SDK
  oficial já entrega.
- **Instanciar o cliente Stripe no boot/singleton de módulo:** violaria "desabilitado
  por padrão" e carregaria o SDK no caminho crítico mesmo sem Stripe configurado.
- **Editar `server.ts` agora para o wiring de produção:** proibido nesta etapa
  (`server.ts` é WIP protegido); o wiring é provado em app isolado.
