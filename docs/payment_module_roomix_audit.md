# Auditoria do modulo de pagamentos - Roomix principal

Data: 2026-05-03

## Projeto confirmado

Implementado e validado na pasta:

`C:\Users\ADM\Documents\remix_-roomix-v6.7.1-github-v1.0`

Este e o projeto principal da Roomix/PMS/Rooms Direct. O Channel Manager nao e dono da logica de cobranca.

## Arquivos existentes encontrados

- `server/db/paymentGatewayRepository.ts`
- `server/paymentProviders.ts`
- `server/db/migrations/sqlite/009_payment_gateways.sql`
- `server/db/migrations/postgres/008_payment_gateways.sql`
- `src/components/PaymentGatewaySettings.tsx`
- `src/components/ReservationPaymentBlock.tsx`
- `src/services/paymentGatewayService.ts`
- `scripts/payment-gateway-smoke.ts`
- `docs/ROOMIX_DIRECT_MANUAL_PAYMENT_CONTRACT.md`

## Arquivos criados nesta camada

- `server/db/migrations/sqlite/010_payment_gateway_hardening.sql`
- `server/db/migrations/postgres/009_payment_gateway_hardening.sql`
- `docs/payment_module_roomix_audit.md`

## Arquivos alterados nesta camada

- `.env.example`
- `server.ts`
- `server/paymentProviders.ts`
- `server/db/paymentGatewayRepository.ts`
- `src/App.tsx`
- `src/components/PaymentGatewaySettings.tsx`
- `src/components/ReservationPaymentBlock.tsx`
- `src/services/paymentGatewayService.ts`
- `scripts/navigation-isolation-smoke.ts`

## Rotas backend ativas

Gateways:

- `GET /api/properties/:propertyId/payment-gateways`
- `POST /api/properties/:propertyId/payment-gateways/:provider/connect/start`
- `POST /api/properties/:propertyId/payment-gateways/:provider/connect`
- `PATCH /api/properties/:propertyId/payment-gateways/:provider`
- `DELETE /api/properties/:propertyId/payment-gateways/:provider/disconnect`

Pagamentos:

- `POST /api/properties/:propertyId/payments/create`
- `GET /api/properties/:propertyId/payments`
- `GET /api/properties/:propertyId/payments/:paymentId`
- `GET /api/properties/:propertyId/reservations/:reservationId/payments`
- `POST /api/properties/:propertyId/reservations/:reservationId/payments/create`
- `POST /api/properties/:propertyId/direct-booking/payment`

Webhooks:

- `POST /api/payments/webhooks/mercadopago`
- `POST /api/payments/webhooks/infinitepay`
- aliases legados mantidos: `/api/webhooks/payments/mercadopago` e `/api/webhooks/payments/infinitepay`

Diagnostico superadmin:

- `GET /api/payments/diagnostics/:propertyId/webhooks`
- `GET /api/payments/diagnostics/:propertyId/audit-logs`

## Migrations

As migrations `009_payment_gateways` criam a base de conexoes, pagamentos e webhooks.

As migrations `010/009_payment_gateway_hardening` adicionam:

- `secrets_encrypted`
- `external_reference`
- tipo `direct_booking`
- status `in_process` e `in_mediation`
- status de webhook `duplicate`
- indices unicos para idempotencia por provider + external payment/reference/event id

## Seguranca implementada

- Tokens de gateway sao criptografados server-side.
- Frontend recebe apenas flags `hasAccessToken`, `hasRefreshToken`, `hasPublicKey` e `hasSecrets`.
- Payloads de provider/webhook sao redigidos antes de persistir.
- `PAYMENT_TOKEN_ENCRYPTION_KEY` e obrigatoria fora de development.
- `tenantId` e `organizationId` nao sao aceitos do frontend para definir escopo.
- Todas as rotas de propriedade passam por sessao, permissao e property access.
- `payment_gateways_enabled` foi implementado como gate por plano: Evolution/Enterprise ou liberacao explicita por env.
- Superadmin tem diagnostico; cliente comum nao.
- Reservas OTA nao geram cobranca automatica de gateway.

## Mercado Pago

- OAuth por propriedade fica disponivel quando `MERCADO_PAGO_CLIENT_ID`, `MERCADO_PAGO_CLIENT_SECRET` e `MERCADO_PAGO_REDIRECT_URI` estiverem configurados.
- Em sandbox local/test sem credenciais reais, a conexao simulada e segura e nao inventa token.
- Criacao de preference/link usa `external_reference` rastreavel.
- Webhook em `/api/payments/webhooks/mercadopago` atualiza `PaymentRecord`.

## InfinitePay

- Configuracao e manual por propriedade.
- Nao ha OAuth falso.
- Handle/API token sao configurados server-side, com token criptografado.
- Link de pagamento usa handle quando nao ha API token.
- `order_nsu` usa referencia interna/externa para conciliacao.

## UI PMS principal

`Configuracoes da Propriedade > Pagamentos` mostra:

- card Mercado Pago;
- card InfinitePay;
- status conectado/desconectado;
- modo sandbox/producao;
- conectar/desconectar;
- estado de upgrade quando gateways nao estao no plano;
- aviso de que a Roomix nao recebe, retem ou intermedia valores.

Na ficha da reserva, o bloco financeiro mostra:

- cobrancas vinculadas;
- status;
- valor;
- gateway;
- link;
- copiar link;
- criar cobranca manual por gateway quando permitido;
- resumo cobrado, pendente, pago e reembolsado.

## Testes

O smoke `npm run security:test` inclui validacoes de:

- isolamento Property A/B;
- token criptografado e nunca exposto;
- Mercado Pago sandbox/mock;
- InfinitePay config manual;
- criacao de cobranca;
- Rooms Direct gerando link;
- webhook aprovado;
- webhook duplicado/idempotente;
- OTA bloqueada;
- cliente sem plano recebendo 403;
- superadmin vendo diagnostico;
- cliente comum sem diagnostico tecnico;
- propriedade nova sem herdar gateways.

## Confirmacao

O modulo de pagamentos foi implementado no projeto principal da Roomix. O Channel Manager nao foi alterado como dono e nao e dono da logica de cobranca.
