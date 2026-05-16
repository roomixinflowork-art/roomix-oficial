# Payments Financial Health

## Objetivo

`getPaymentsFinancialHealth(propertyId)` entrega uma leitura read-only da saude de pagamentos, prontidao de checkout direto e riscos financeiros operacionais de uma propriedade.

Ela existe para responder perguntas como:

- A propriedade consegue receber pagamento em reserva direta?
- Ha gateway conectado, ausente, com erro ou em sandbox?
- Existem metodos manuais configurados?
- Politicas de pagamento/cancelamento estao claras?
- Existem reservas recentes pagas, pendentes ou com falha?

## Fontes De Dados

Fontes reais usadas hoje:

- `booking_engine_settings.settings_json`: configuracao publica/comercial do Roomix Direct, incluindo metodos manuais, politicas, taxas e regras.
- `payment_gateway_connections`: conexoes de gateway em formato publico seguro, sem tokens descriptografados.
- `payment_records`: registros de pagamento por propriedade, somente contagens/status agregados.
- `reservations`: sinais de `paymentStatus`, `paidAmount`, `totalAmount` e vencimentos.
- `Booking Engine readiness`: consome a analise dedicada de pagamentos como requisito de checkout.

## Criterios

O status geral usa:

- `healthy`: checkout pronto, sem alertas relevantes.
- `partial`: ha metodo/gateway, mas ainda existem alertas.
- `at_risk`: ha erro de gateway, falhas ou risco operacional.
- `missing`: nao ha metodo/gateway suficiente para checkout direto.
- `unavailable`: stores/fontes nao ficaram disponiveis na leitura read-only.

O score de checkout considera:

- metodo manual ou gateway conectado;
- gateway em producao ou sandbox;
- politica de pagamento;
- politica de cancelamento;
- regra de deposito, quando habilitada;
- sinais recentes de pagamentos;
- ausencia de erro de gateway;
- metodos parciais.

## Campos Proibidos

A tool nunca deve retornar:

- tokens, access tokens, refresh tokens, public keys, secrets ou API keys;
- payload bruto de gateway;
- URLs completas de pagamento/recibo;
- numero completo de cartao, CVV ou credenciais;
- dados bancarios completos;
- chave Pix completa;
- documento completo de hospede;
- `paymentConfig` bruto.

Ela pode retornar apenas labels seguros, flags booleanas, status, modo, contagens e evidencias textuais.

## Permissoes

- Acesso sempre passa por guard de propriedade no backend.
- `roomix_property_ops_analyst` pode usar a tool para diagnostico operacional.
- `roomix_security_auditor` pode usar a tool somente como superadmin e com `propertyId`.
- `roomix_client_assistant` recebe apenas resposta segura/agregada, sem dados internos ou credenciais.
- Recomendacoes persistidas sao criadas apenas para `SUPER_ADMIN_ROOMIX`.

## Relacao Com Booking Engine

`getBookingEngineReadinessHealth` consome `getPaymentsFinancialHealth` para diferenciar:

- pagamento existe no sistema;
- metodo manual configurado;
- gateway conectado;
- gateway em sandbox;
- checkout direto pronto;
- politicas financeiras pendentes.

## Como Testar

Rodar:

```bash
node node_modules/tsx/dist/cli.mjs scripts/agent-payments-financial-smoke.ts
```

E a suite de seguranca:

```bash
npm run agent:security:gate
npm run agent:security:gate:self-test
```

## Limitacoes

- Nao executa conciliacao contabil profunda.
- Nao valida webhook ao vivo.
- Nao cria/captura/estorna/cancela pagamentos.
- Nao altera gateway, Pix, conta bancaria ou configuracao financeira.
- `plans_billing` de assinatura SaaS continua separado de checkout financeiro da propriedade.

## Proximos Passos

- Criar `getPaymentReconciliationHealth`.
- Criar leitura dedicada de webhooks/erros de gateway com redacao forte.
- Separar `plans_billing` SaaS de `property_payments`.
