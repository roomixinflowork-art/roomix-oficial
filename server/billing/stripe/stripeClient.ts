// Stripe Sandbox Subscription Sync (Fase B.1.1) — Domínio A (assinatura Roomix).
//
// Cliente OFICIAL Stripe (SDK), criado SOMENTE no backend e de forma LAZY: este
// módulo NUNCA instancia o cliente em import/boot/migration/seed/teste padrão.
// `getStripeClient(config)` só constrói `new Stripe(...)` quando explicitamente
// chamado E quando a config sandbox está válida (assertSandboxReady).
//
// Garantias inegociáveis (spec 002 / plan B1.1 / constituição Art. II):
//   • Desabilitado por padrão: sem config sandbox-pronta => LANÇA, não instancia.
//   • Sandbox-only: a validação reaproveita assertSandboxReady do stripeConfig
//     (exige STRIPE_ENABLED=true + sandbox + sk_test_ + webhook secret). sk_live
//     já é rejeitado lá com erro tipado — aqui nunca chega chave live.
//   • NUNCA loga/expõe a chave: o erro tipado não inclui o valor do segredo.
//   • Nenhuma chamada de rede ocorre só por construir o cliente; a verificação
//     de assinatura de webhook (constructEvent) é OFFLINE (HMAC interno do SDK).
//   • Domínio A apenas — nunca toca o Domínio B.
//
// Por que LAZY: importar este módulo não deve carregar/instanciar nada do SDK no
// caminho crítico de boot. O webhook injeta `constructEvent` (ver stripeWebhook)
// cujo default chama getStripeClient() apenas quando um evento chega.

import Stripe from "stripe";
import { StripeConfigError, type StripeConfig } from "./stripeConfig.ts";

/**
 * Tipo da versão de API aceita pelo construtor do SDK, extraído da assinatura do
 * próprio `new Stripe(...)` — evita depender de um símbolo de namespace que não é
 * reexportado (Stripe.LatestApiVersion não está disponível neste pacote). Mantém
 * tipagem forte sem `any`.
 */
type StripeCtorConfig = NonNullable<ConstructorParameters<typeof Stripe>[1]>;
type StripeApiVersion = NonNullable<StripeCtorConfig["apiVersion"]>;

export type StripeClientErrorCode = "STRIPE_CLIENT_NOT_READY" | "STRIPE_CLIENT_INIT_FAILED";

/** Erro tipado/sanitizado da fábrica do cliente — NUNCA contém a chave/segredo. */
export class StripeClientError extends Error {
  constructor(
    public readonly code: StripeClientErrorCode,
    message?: string,
  ) {
    super(message ? `${code}: ${message}` : code);
    this.name = "StripeClientError";
  }
}

/**
 * Constrói (LAZY) o cliente Stripe oficial a partir de uma config sandbox válida.
 *
 * Fluxo:
 *   1. `config.assertSandboxReady()` — lança StripeConfigError tipado se a config
 *      não estiver pronta (disabled / não-sandbox / sk_live / sem webhook secret).
 *   2. obtém a secret key via getSecretKey() (somente backend, nunca logada).
 *   3. retorna `new Stripe(secretKey, { apiVersion, typescript: true })`.
 *
 * NUNCA é chamado em import/boot/seed/teste padrão; o caller decide o momento.
 * Construir o cliente NÃO faz chamada de rede.
 *
 * @throws StripeConfigError se a config sandbox não estiver pronta (re-lançado).
 * @throws StripeClientError se, pós-assert, a chave não estiver disponível ou a
 *         construção do SDK falhar — sempre sanitizado, sem expor a chave.
 */
export const getStripeClient = (config: StripeConfig): Stripe => {
  // (1) Gate de sandbox: reaproveita a única fonte de regras de falha segura.
  config.assertSandboxReady(); // lança StripeConfigError se não-pronto

  // (2) chave de teste (sk_test_...) — nunca logada; só usada para o SDK.
  const secretKey = config.getSecretKey();
  if (!secretKey) {
    // Teoricamente inalcançável após assertSandboxReady — defensivo.
    throw new StripeClientError("STRIPE_CLIENT_NOT_READY", "secret unavailable post-assert");
  }

  // (3) cast mínimo: a config fixa a API em "2024-06-20", enquanto os tipos do SDK
  // só refletem a "latest". O cast restringe o valor (string) ao tipo aceito pelo
  // construtor sem `any` nem `@ts-ignore`. Construir o cliente é offline.
  try {
    return new Stripe(secretKey, {
      apiVersion: config.apiVersion as StripeApiVersion,
      typescript: true,
    });
  } catch (error) {
    // NUNCA propaga detalhe cru (pode conter fragmento de config/chave em libs).
    const detail = error instanceof Error ? error.name : "unknown";
    throw new StripeClientError("STRIPE_CLIENT_INIT_FAILED", `sdk init failed (${detail})`);
  }
};

/**
 * Constrói (LAZY) um `constructEvent` ligado ao cliente oficial: verifica a
 * assinatura E parseia o corpo bruto num passo (HMAC interno do SDK, OFFLINE).
 * Lança `Stripe.errors.StripeSignatureVerificationError` quando a assinatura é
 * inválida — o webhook traduz isso em 400. NUNCA loga corpo/assinatura/segredo.
 *
 * O cliente é instanciado SOMENTE quando esta função é invocada (no primeiro
 * evento real), nunca no registro da rota.
 */
export const createSdkConstructEvent = (
  config: StripeConfig,
): ((rawBody: Buffer | string, signature: string, secret: string) => Stripe.Event) => {
  return (rawBody, signature, secret) => {
    const client = getStripeClient(config);
    // O SDK aceita Buffer/string como payload; mantemos os bytes EXATOS recebidos.
    return client.webhooks.constructEvent(rawBody, signature, secret);
  };
};

/** Re-export do tipo de evento do SDK para tipagem nas fronteiras (sem PII). */
export type { Stripe };
