// Stripe Sandbox Subscription Sync (Fase B.1) — Domínio A (assinatura Roomix).
//
// Carrega e VALIDA a configuração do Stripe com FALHA SEGURA. Este é o único
// ponto onde as variáveis STRIPE_* são lidas; nenhum outro módulo deve tocar
// process.env diretamente para credenciais Stripe.
//
// Garantias inegociáveis (spec 002 §Regras / plan B1.1 / constituição Art. II):
//   • Desabilitado por padrão: STRIPE_ENABLED !== 'true' => disabled.
//   • Sandbox-only: exige STRIPE_MODE === 'sandbox'.
//   • Chave DEVE começar com 'sk_test_'; 'sk_live' é REJEITADO com erro tipado.
//   • Webhook secret obrigatório (presença) para considerar pronto.
//   • Escrita externa exige, ALÉM de tudo acima, STRIPE_SANDBOX_WRITE_ENABLED.
//   • NUNCA loga/retorna o valor de chave/segredo — só booleans de presença.
//
// Puro: não faz I/O, não chama rede, não importa SDK. Recebe `env` injetável
// para teste sem segredo real. Domínio A apenas — nunca toca Domínio B.

/** Códigos de erro tipados e estáveis (sem PII, sem valor de segredo). */
export type StripeConfigErrorCode =
  | "STRIPE_DISABLED"
  | "STRIPE_MODE_NOT_SANDBOX"
  | "STRIPE_SECRET_KEY_MISSING"
  | "STRIPE_LIVE_KEY_REJECTED"
  | "STRIPE_SECRET_KEY_NOT_TEST"
  | "STRIPE_WEBHOOK_SECRET_MISSING"
  | "STRIPE_API_VERSION_MISSING"
  | "STRIPE_SANDBOX_WRITE_DISABLED"
  // Production Delivery (006) — gates de checkout/portal hosted.
  | "STRIPE_CHECKOUT_DISABLED"
  | "STRIPE_PORTAL_DISABLED";

export class StripeConfigError extends Error {
  constructor(
    public readonly code: StripeConfigErrorCode,
    message?: string,
  ) {
    super(message ? `${code}: ${message}` : code);
    this.name = "StripeConfigError";
  }
}

export type StripeMode = "sandbox";

/**
 * Visão SEGURA da config: somente flags e booleans de presença. NUNCA contém o
 * valor da chave secreta nem do webhook secret. É seguro logar/serializar este
 * objeto. A chave em si fica acessível apenas via `getSecretKey()` (somente
 * backend, nunca logada).
 */
export interface StripeConfig {
  /** STRIPE_ENABLED === 'true'. */
  readonly enabled: boolean;
  /** Sempre 'sandbox' quando válido (modo é a única opção nesta fase). */
  readonly mode: StripeMode;
  /** STRIPE_SECRET_KEY presente e começando com 'sk_test_'. */
  readonly secretKeyPresent: boolean;
  /** STRIPE_WEBHOOK_SECRET presente. */
  readonly webhookSecretPresent: boolean;
  /** Versão fixada da API Stripe (não-segredo). */
  readonly apiVersion: string;
  /** STRIPE_SANDBOX_WRITE_ENABLED === 'true'. */
  readonly sandboxWriteEnabled: boolean;
  /** STRIPE_SANDBOX_SMOKE_ENABLED === 'true' (habilita smoke remoto opt-in). */
  readonly sandboxSmokeEnabled: boolean;
  // -------------------------------------------------------------------------
  // Production Delivery (006) — campos de checkout/portal/escrita/webhook.
  // Todos são NÃO-SEGREDO (URLs públicas e flags booleanas) e portanto props
  // diretas (seguras em JSON.stringify). Defaults: flags FALSE, URLs vazias.
  // -------------------------------------------------------------------------
  /** STRIPE_CHECKOUT_ENABLED === 'true'. Habilita Checkout Session hosted. */
  readonly checkoutEnabled: boolean;
  /** STRIPE_PORTAL_ENABLED === 'true'. Habilita Customer Portal. */
  readonly portalEnabled: boolean;
  /** STRIPE_LIVE_WRITES_ENABLED === 'true'. Reservado p/ produção (não usado em sandbox). */
  readonly liveWritesEnabled: boolean;
  /** STRIPE_TEST_WRITES_ENABLED === 'true'. Habilita escrita externa em sandbox/test. */
  readonly testWritesEnabled: boolean;
  /** URL de sucesso do Checkout (pública). Vazia por padrão. */
  readonly successUrl: string;
  /** URL de cancelamento do Checkout (pública). Vazia por padrão. */
  readonly cancelUrl: string;
  /** URL de retorno do Customer Portal (pública). Vazia por padrão. */
  readonly portalReturnUrl: string;
  /** Tolerância (segundos) p/ verificação de assinatura de webhook. Default 300. */
  readonly webhookToleranceSeconds: number;
  /**
   * Acesso ao valor da chave secreta — SOMENTE backend, NUNCA logar/expor.
   * Retorna null se a config não estiver pronta (disabled/inválida). Função
   * (não propriedade) para evitar vazamento acidental em JSON.stringify/logs.
   */
  getSecretKey(): string | null;
  /** Idem para o webhook secret; null se ausente. NUNCA logar. */
  getWebhookSecret(): string | null;
  /** Lança StripeConfigError se sandbox não estiver pronto (ler/validar). */
  assertSandboxReady(): void;
  /** Lança se escrita externa não for permitida (sandbox pronto + flag escrita). */
  assertExternalWriteAllowed(): void;
}

export interface StripeConfigEnv {
  STRIPE_ENABLED?: string;
  STRIPE_MODE?: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_API_VERSION?: string;
  STRIPE_SANDBOX_WRITE_ENABLED?: string;
  STRIPE_SANDBOX_SMOKE_ENABLED?: string;
  // Production Delivery (006) — todas opcionais; defaults FALSE/vazio.
  STRIPE_SUCCESS_URL?: string;
  STRIPE_CANCEL_URL?: string;
  STRIPE_PORTAL_RETURN_URL?: string;
  STRIPE_CHECKOUT_ENABLED?: string;
  STRIPE_PORTAL_ENABLED?: string;
  STRIPE_LIVE_WRITES_ENABLED?: string;
  STRIPE_TEST_WRITES_ENABLED?: string;
  STRIPE_WEBHOOK_TOLERANCE_SECONDS?: string;
}

const DEFAULT_API_VERSION = "2024-06-20";
const TEST_KEY_PREFIX = "sk_test_";
const LIVE_KEY_PREFIX = "sk_live_";
/** Tolerância padrão do SDK Stripe p/ assinatura de webhook (300s). */
const DEFAULT_WEBHOOK_TOLERANCE_SECONDS = 300;

const isTrue = (value: string | undefined): boolean => String(value ?? "").trim().toLowerCase() === "true";

const trimmed = (value: string | undefined): string => String(value ?? "").trim();

/**
 * Lê uma tolerância de webhook positiva e finita; default 300s quando ausente
 * ou inválida (nunca lança, nunca aceita valor <= 0). Não-segredo.
 */
const parseToleranceSeconds = (value: string | undefined): number => {
  const parsed = Number(trimmed(value));
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : DEFAULT_WEBHOOK_TOLERANCE_SECONDS;
};

/**
 * Executa a cadeia de validação sandbox e, se tudo válido, devolve a chave
 * normalizada. Lança StripeConfigError no primeiro problema. Esta função é a
 * única fonte das regras de falha segura; `assertSandboxReady` a reusa.
 */
const validateSandbox = (env: StripeConfigEnv): { secretKey: string; webhookSecret: string } => {
  if (!isTrue(env.STRIPE_ENABLED)) {
    throw new StripeConfigError("STRIPE_DISABLED", "STRIPE_ENABLED is not 'true'");
  }
  if (trimmed(env.STRIPE_MODE).toLowerCase() !== "sandbox") {
    throw new StripeConfigError("STRIPE_MODE_NOT_SANDBOX", "STRIPE_MODE must be 'sandbox'");
  }
  const secretKey = trimmed(env.STRIPE_SECRET_KEY);
  if (!secretKey) {
    throw new StripeConfigError("STRIPE_SECRET_KEY_MISSING", "STRIPE_SECRET_KEY is required");
  }
  // Rejeição explícita de chave live ANTES da exigência de sk_test_, para
  // produzir o código dedicado STRIPE_LIVE_KEY_REJECTED (sandbox-only).
  if (secretKey.startsWith(LIVE_KEY_PREFIX) || secretKey.startsWith("pk_live_")) {
    throw new StripeConfigError("STRIPE_LIVE_KEY_REJECTED", "live keys are forbidden in sandbox mode");
  }
  if (!secretKey.startsWith(TEST_KEY_PREFIX)) {
    throw new StripeConfigError("STRIPE_SECRET_KEY_NOT_TEST", "STRIPE_SECRET_KEY must start with 'sk_test_'");
  }
  const webhookSecret = trimmed(env.STRIPE_WEBHOOK_SECRET);
  if (!webhookSecret) {
    throw new StripeConfigError("STRIPE_WEBHOOK_SECRET_MISSING", "STRIPE_WEBHOOK_SECRET is required");
  }
  return { secretKey, webhookSecret };
};

/**
 * Carrega a config Stripe a partir do ambiente. NUNCA lança: a validação é
 * preguiçosa (via assert*). O objeto resultante expõe apenas booleans de
 * presença; o valor das chaves só sai por getSecretKey()/getWebhookSecret()
 * e somente quando a config sandbox está válida.
 */
export const loadStripeConfig = (env: StripeConfigEnv = process.env as StripeConfigEnv): StripeConfig => {
  const enabled = isTrue(env.STRIPE_ENABLED);
  const rawSecret = trimmed(env.STRIPE_SECRET_KEY);
  const rawWebhook = trimmed(env.STRIPE_WEBHOOK_SECRET);
  const apiVersion = trimmed(env.STRIPE_API_VERSION) || DEFAULT_API_VERSION;
  const sandboxWriteEnabled = isTrue(env.STRIPE_SANDBOX_WRITE_ENABLED);
  const sandboxSmokeEnabled = isTrue(env.STRIPE_SANDBOX_SMOKE_ENABLED);
  // Production Delivery (006) — flags e URLs não-segredo (defaults FALSE/vazio).
  const checkoutEnabled = isTrue(env.STRIPE_CHECKOUT_ENABLED);
  const portalEnabled = isTrue(env.STRIPE_PORTAL_ENABLED);
  const liveWritesEnabled = isTrue(env.STRIPE_LIVE_WRITES_ENABLED);
  const testWritesEnabled = isTrue(env.STRIPE_TEST_WRITES_ENABLED);
  const successUrl = trimmed(env.STRIPE_SUCCESS_URL);
  const cancelUrl = trimmed(env.STRIPE_CANCEL_URL);
  const portalReturnUrl = trimmed(env.STRIPE_PORTAL_RETURN_URL);
  const webhookToleranceSeconds = parseToleranceSeconds(env.STRIPE_WEBHOOK_TOLERANCE_SECONDS);

  // Presença de chave de TESTE (não live) — boolean, nunca o valor.
  const secretKeyPresent = rawSecret.startsWith(TEST_KEY_PREFIX);
  const webhookSecretPresent = rawWebhook.length > 0;

  const config: StripeConfig = {
    enabled,
    mode: "sandbox",
    secretKeyPresent,
    webhookSecretPresent,
    apiVersion,
    sandboxWriteEnabled,
    sandboxSmokeEnabled,
    checkoutEnabled,
    portalEnabled,
    liveWritesEnabled,
    testWritesEnabled,
    successUrl,
    cancelUrl,
    portalReturnUrl,
    webhookToleranceSeconds,
    getSecretKey() {
      try {
        return validateSandbox(env).secretKey;
      } catch {
        return null;
      }
    },
    getWebhookSecret() {
      try {
        return validateSandbox(env).webhookSecret;
      } catch {
        return null;
      }
    },
    assertSandboxReady() {
      validateSandbox(env);
    },
    assertExternalWriteAllowed() {
      validateSandbox(env);
      if (!isTrue(env.STRIPE_SANDBOX_WRITE_ENABLED)) {
        throw new StripeConfigError(
          "STRIPE_SANDBOX_WRITE_DISABLED",
          "STRIPE_SANDBOX_WRITE_ENABLED must be 'true' for external writes",
        );
      }
    },
  };

  return config;
};

/** True se a config sandbox está pronta (sem lançar) — útil para read models. */
export const isStripeSandboxReady = (config: StripeConfig): boolean => {
  try {
    config.assertSandboxReady();
    return true;
  } catch {
    return false;
  }
};

/** True se escrita externa sandbox está permitida (sem lançar). */
export const isStripeExternalWriteAllowed = (config: StripeConfig): boolean => {
  try {
    config.assertExternalWriteAllowed();
    return true;
  } catch {
    return false;
  }
};

// ---------------------------------------------------------------------------
// Production Delivery (006) — gates de checkout/portal hosted.
//
// Ambos exigem, ALÉM da flag específica (checkout/portal), que o sandbox esteja
// pronto (enabled + sk_test + webhook secret) E que a flag de ESCRITA esteja
// ligada — criar uma Checkout Session ou um Portal Session é uma escrita externa
// efetiva. Nesta fase sandbox-only a flag de escrita é a sandbox/test write flag
// (assertExternalWriteAllowed). NUNCA chamam a Stripe; só decidem permissão.
// ---------------------------------------------------------------------------

/**
 * True se a criação de Checkout Session é permitida (sem lançar). Exige:
 * enabled + sandbox pronto + escrita externa permitida + STRIPE_CHECKOUT_ENABLED.
 */
export const isStripeCheckoutAllowed = (config: StripeConfig): boolean =>
  config.enabled &&
  isStripeSandboxReady(config) &&
  isStripeExternalWriteAllowed(config) &&
  config.checkoutEnabled === true;

/**
 * True se a criação de Customer Portal Session é permitida (sem lançar). Exige:
 * enabled + sandbox pronto + escrita externa permitida + STRIPE_PORTAL_ENABLED.
 */
export const isStripePortalAllowed = (config: StripeConfig): boolean =>
  config.enabled &&
  isStripeSandboxReady(config) &&
  isStripeExternalWriteAllowed(config) &&
  config.portalEnabled === true;
