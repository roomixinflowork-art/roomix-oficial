# Roomix Billing — Checklist de Ativação dos Provedores (Stripe + BTG)

> Todo o código de billing (Domínio A — assinatura Roomix) está **implementado, gated e
> testado**, e **desabilitado por padrão**. As tarefas abaixo são **humanas** (credenciais,
> OAuth, painéis, deploy) — nenhuma exige novo código. Domínio B (dinheiro dos hotéis) é
> **inviolável** e não é tocado. **Nunca** versione segredos; insira-os só no ambiente seguro.

## Resumo do estado

- **Stripe:** integração real completa (SDK, config, checkout hosted, customer portal,
  webhook montado com raw-body, price-mapping, reconciliação, provisioning gated por
  aprovação). Só falta conectar conta + segredos.
- **BTG Pactual:** domínio real + OAuth (Authorization Code + PKCE, config-driven) +
  tokens criptografados + **capability-detection** para Pix/link/webhook/conciliação
  (`awaiting_btg_enablement`). Pix/link **só ligam** quando a **documentação/sandbox
  oficial do BTG Empresas** for fornecida (input humano) — o código não inventa endpoint.
- **UI:** área de **plano/faturas do cliente (SaaS)** montada no app. O **Console
  administrativo de billing** está pronto como componente (`src/components/billing/console`),
  mas pertence ao **app Console standalone** (os módulos internos foram movidos para lá);
  o backend `/internal/billing/*` já está montado para o Console consumir.

---

## 1. Stripe

1. Criar/selecionar a conta Stripe da empresa.
2. Criar uma **restricted key** (ou secret key) adequada (`sk_test_…` para teste; `sk_live_…`
   para produção).
3. Configurar variáveis no ambiente seguro:
   `STRIPE_ENABLED=true`, `STRIPE_MODE=sandbox|live`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`,
   `STRIPE_API_VERSION=2024-06-20`, `STRIPE_SUCCESS_URL`, `STRIPE_CANCEL_URL`,
   `STRIPE_PORTAL_RETURN_URL`, `STRIPE_CHECKOUT_ENABLED=true`, `STRIPE_PORTAL_ENABLED=true`,
   `STRIPE_TEST_WRITES_ENABLED=true` (sandbox) e/ou `STRIPE_LIVE_WRITES_ENABLED=true` (live),
   `STRIPE_SANDBOX_WRITE_ENABLED=true` (para provisioning sandbox).
4. Criar/validar os Products/Prices — ou usar o comando administrativo aprovado de
   `stripePriceProvisioningService` (gera Product→Price e mapeia em `billing_plan_price_map`).
5. Registrar o **webhook endpoint** no Dashboard Stripe apontando para `POST /webhooks/stripe`.
6. Copiar o **webhook secret** (`whsec_…`) para `STRIPE_WEBHOOK_SECRET`.
7. Configurar as URLs de retorno (success/cancel/portal).
8. Validar em **modo test** (provisioning → checkout → webhook `invoice.paid` → fatura paga).
9. Ativar **live** quando desejar (chave live + `STRIPE_MODE=live` + `STRIPE_LIVE_WRITES_ENABLED=true`).
10. Health check: `GET /internal/billing/stripe/status` (mostra readiness sem expor segredo).
11. Primeiro provisioning de Customer/Subscription via aprovação humana (Console/operação).
12. Validar a primeira cobrança e o **Customer Portal**.

## 2. BTG Pactual

> **BTG implementado de VERDADE** contra a doc oficial (developers.empresas.btgpactual.com —
> ver `specs/006-.../btg-api-contract.md`): OAuth Authorization Code+PKCE+refresh, Pix
> Cobrança Dinâmica (emv/QR), Link de Pagamento, webhook Bearer, conciliação/polling — tudo
> **gated/desabilitado por padrão**. Só falta conectar conta + credenciais + scopes. Dois
> itens precisam de **confirmação no Developer Area/sandbox** (não código): os **nomes dos
> eventos** de webhook de pagamento (hoje a autoridade do "pago" é a **conciliação/polling**
> `status=PAID`) e a **unidade** de `paidAmount` (reais vs centavos; comportamento fail-safe).

1. Criar/selecionar a conta **PJ BTG**.
2. Habilitar as APIs necessárias (OAuth, Pix, link) junto ao BTG.
3. Criar a **aplicação BTG** (client).
4. Cadastrar o **redirect URI** (`BTG_REDIRECT_URI`) → `GET /internal/billing/btg/callback`.
5. Cadastrar o **webhook** → `POST /webhooks/btg`.
6. Configurar os **scopes** exigidos.
7. Inserir no ambiente seguro: `BTG_ENABLED=true`, `BTG_MODE`, `BTG_CLIENT_ID`,
   `BTG_CLIENT_SECRET`, `BTG_REDIRECT_URI`, `BTG_API_BASE_URL`, `BTG_AUTH_BASE_URL`,
   `BTG_TOKEN_ENCRYPTION_KEY`, `BTG_WEBHOOK_SECRET`, e as flags
   `BTG_PIX_DYNAMIC_ENABLED`/`BTG_PAYMENT_LINK_ENABLED`/`BTG_RECONCILIATION_ENABLED`/
   `BTG_SANDBOX_WRITES_ENABLED`/`BTG_LIVE_WRITES_ENABLED` conforme o contrato.
8. Executar o **OAuth**: `GET /internal/billing/btg/connect` (Console/admin) → autorizar no BTG.
9. Validar o **token** (`GET …/btg/status`; tokens ficam criptografados em repouso).
10. Validar **Pix cobrança** (após a doc/endpoint oficial + `BTG_PIX_DYNAMIC_ENABLED`).
11. Validar **link de pagamento**.
12. Validar o **webhook** (mecanismo de assinatura conforme a doc BTG).
13. Validar a **conciliação**.
14. Habilitar **Pix Automático** se contratado (capability dedicada).
15. Migrar **sandbox → produção** quando autorizado.

## 3. Deploy

1. Configurar todas as env vars no ambiente seguro (Vercel/Supabase).
2. Aplicar as **migrations** (Postgres): `036`–`042` (billing/stripe/approval/provisioning/
   btg/invoice-periods) — aditivas, revisadas para Postgres/Supabase.
3. Configurar o **cron** do scheduler de fatura mensal (Vercel Cron / Supabase pg_cron /
   endpoint protegido por segredo) — o job é idempotente e seguro para múltiplas instâncias.
4. Configurar as **URLs públicas** (success/cancel/portal/redirect/webhooks).
5. Validar **logs** (sanitizados — sem segredo/PII/payload), **métricas** (Console),
   **fallback** (provider indisponível → estados claros) e **rollback operacional**
   (providers `*_ENABLED=false` desativam escrita externa imediatamente).

## Nunca

`sk_live`/`pk_live`/client_secret/token versionados ou no frontend; cobrança sem conta
conectada; marcar invoice paga sem evidência; inventar endpoint BTG; tocar o Domínio B
(Mercado Pago/Infinite Pay/pagamentos de hotéis/Roomix Direct).
