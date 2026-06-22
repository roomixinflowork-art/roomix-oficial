// Roomix Billing & Payments Production Delivery (006) — Incremento I3.
// BTG Pactual — Domínio A (assinatura Roomix). GREENFIELD.
//
// Carrega e VALIDA a configuração do BTG com FALHA SEGURA. Este é o único ponto
// onde as variáveis BTG_* são lidas; nenhum outro módulo deve tocar process.env
// diretamente para credenciais/segredos BTG.
//
// Garantias inegociáveis (spec 006 §7 / §16 / constituição Art. II):
//   • Desabilitado por padrão: BTG_ENABLED !== 'true' => disabled.
//   • loadBtgConfig NUNCA lança no load; a validação é PREGUIÇOSA (via assert*).
//   • NUNCA chama rede em import/boot/migration/teste — este módulo é puro.
//   • Segredos (client secret, chave de cripto de token, webhook secret) SÓ saem
//     por getters (funções), NUNCA por propriedades — assim JSON.stringify do
//     objeto config jamais vaza um segredo.
//   • Modo sandbox|production explícito (BTG_MODE); 'sandbox' por padrão.
//   • Erros tipados e estáveis (sem PII, sem valor de segredo).
//
// §10 (capability-detection): a config descreve URLs OAuth/API STANDARDS-BASED
// (RFC 6749 + RFC 7636) vindas SEMPRE de config — nada hardcoded, nada inventado.
// As flags de capability (pix dinâmico / link / webhook / conciliação / pix
// automático) apenas LIBERAM intenção; os adaptadores correspondentes seguem em
// capability-detection (lançam awaiting_btg_enablement) até a doc/endpoint oficial.
//
// Domínio A apenas — NUNCA toca Domínio B (pagamentos dos hotéis).

/** Códigos de erro tipados e estáveis (sem PII, sem valor de segredo). */
export type BtgConfigErrorCode =
  | "BTG_DISABLED"
  | "BTG_NOT_CONFIGURED"
  | "BTG_MODE_INVALID"
  | "BTG_CLIENT_ID_MISSING"
  | "BTG_CLIENT_SECRET_MISSING"
  | "BTG_REDIRECT_URI_MISSING"
  | "BTG_API_BASE_URL_MISSING"
  | "BTG_AUTH_BASE_URL_MISSING"
  | "BTG_TOKEN_ENCRYPTION_KEY_MISSING"
  | "BTG_WEBHOOK_SECRET_MISSING"
  | "BTG_COMPANY_ID_MISSING"
  | "BTG_PIX_KEY_MISSING"
  | "BTG_PAYMENT_LINK_ACCOUNT_MISSING"
  | "BTG_WRITE_DISABLED";

export class BtgConfigError extends Error {
  constructor(
    public readonly code: BtgConfigErrorCode,
    message?: string,
  ) {
    super(message ? `${code}: ${message}` : code);
    this.name = "BtgConfigError";
  }
}

export type BtgMode = "sandbox" | "production";

/**
 * Visão SEGURA da config: somente flags, modo e URLs públicas (não-segredo) e
 * booleans de presença. NUNCA contém o valor do client secret, da chave de
 * criptografia de token, nem do webhook secret. É seguro logar/serializar este
 * objeto. Os segredos saem APENAS via os getters abaixo (funções, nunca props),
 * e somente quando a config está pronta.
 */
export interface BtgConfig {
  /** BTG_ENABLED === 'true'. Desabilitado por padrão. */
  readonly enabled: boolean;
  /** 'sandbox' (default) | 'production'. */
  readonly mode: BtgMode;
  /** BTG_CLIENT_ID (público — identifica o app OAuth; não é segredo). */
  readonly clientId: string;
  /** BTG_REDIRECT_URI (público — callback OAuth registrado no painel BTG). */
  readonly redirectUri: string;
  /** BTG_API_BASE_URL (público — base REST da API BTG; config-driven). */
  readonly apiBaseUrl: string;
  /** BTG_AUTH_BASE_URL (público — base do Authorization Server OAuth; config-driven). */
  readonly authBaseUrl: string;
  /**
   * BTG_COMPANY_ID (público — CNPJ da empresa, usado nos paths da API
   * /companies/{companyId}/... e /{companyId}/banking/...). Vazio quando não
   * configurado; exigido apenas para chamadas de cobrança (não para OAuth).
   */
  readonly companyId: string;
  /**
   * BTG_PIX_KEY (público — chave Pix recebedora da empresa, do contrato §4.1).
   * Não é segredo; é a chave de recebimento. Exigida só para criar cobrança Pix.
   */
  readonly pixKey: string;
  /** BTG_PAYMENT_LINK_ACCOUNT_NUMBER (público — conta do payment-link, contrato §5.1). */
  readonly paymentLinkAccountNumber: string;
  /** BTG_PAYMENT_LINK_ACCOUNT_BRANCH (público — agência do payment-link, contrato §5.1). */
  readonly paymentLinkAccountBranch: string;
  /**
   * BTG_OAUTH_SCOPE — escopos OAuth solicitados no /authorize (separados por
   * espaço). Default vazio (operador define no painel). Pix usa
   * 'openid empresas.btgpactual.com/pix-cash-in'; payment-link NÃO documentado
   * (vem por config). NÃO inventado pelo código.
   */
  readonly oauthScope: string;
  /** BTG_CLIENT_SECRET presente (boolean; NUNCA o valor). */
  readonly clientSecretPresent: boolean;
  /** BTG_TOKEN_ENCRYPTION_KEY presente (boolean; NUNCA o valor). */
  readonly tokenEncryptionKeyPresent: boolean;
  /** BTG_WEBHOOK_SECRET presente (boolean; NUNCA o valor). */
  readonly webhookSecretPresent: boolean;
  // -- Capability flags (capability-detection §10) — não-segredo, default false.
  /** BTG_PIX_DYNAMIC_ENABLED === 'true'. */
  readonly pixDynamicEnabled: boolean;
  /** BTG_PAYMENT_LINK_ENABLED === 'true'. */
  readonly paymentLinkEnabled: boolean;
  /** BTG_PIX_AUTOMATIC_ENABLED === 'true'. */
  readonly pixAutomaticEnabled: boolean;
  /** BTG_RECONCILIATION_ENABLED === 'true'. */
  readonly reconciliationEnabled: boolean;
  /** BTG_LIVE_WRITES_ENABLED === 'true'. Escrita externa em produção. */
  readonly liveWritesEnabled: boolean;
  /** BTG_SANDBOX_WRITES_ENABLED === 'true'. Escrita externa em sandbox. */
  readonly sandboxWritesEnabled: boolean;
  /**
   * Valor do client secret — SOMENTE backend, NUNCA logar/expor. Função (não
   * propriedade) para evitar vazamento em JSON.stringify/logs. null se a config
   * não estiver pronta (disabled/inválida).
   */
  getClientSecret(): string | null;
  /** Valor da chave de criptografia de token; null se ausente. NUNCA logar. */
  getTokenEncryptionKey(): string | null;
  /** Valor do webhook secret; null se ausente. NUNCA logar. */
  getWebhookSecret(): string | null;
  /** Lança BtgConfigError se a config OAuth não estiver pronta (ler/validar). */
  assertBtgReady(): void;
  /**
   * Lança se escrita externa não for permitida para o modo atual (sandbox exige
   * BTG_SANDBOX_WRITES_ENABLED; production exige BTG_LIVE_WRITES_ENABLED), além
   * da config OAuth pronta.
   */
  assertWriteAllowed(): void;
  /** Lança BTG_COMPANY_ID_MISSING se o companyId (CNPJ) não estiver configurado. */
  assertCompanyId(): void;
}

export interface BtgConfigEnv {
  BTG_ENABLED?: string;
  BTG_MODE?: string;
  BTG_CLIENT_ID?: string;
  BTG_CLIENT_SECRET?: string;
  BTG_REDIRECT_URI?: string;
  BTG_API_BASE_URL?: string;
  BTG_AUTH_BASE_URL?: string;
  BTG_TOKEN_ENCRYPTION_KEY?: string;
  BTG_WEBHOOK_SECRET?: string;
  BTG_COMPANY_ID?: string;
  BTG_PIX_KEY?: string;
  BTG_PAYMENT_LINK_ACCOUNT_NUMBER?: string;
  BTG_PAYMENT_LINK_ACCOUNT_BRANCH?: string;
  BTG_OAUTH_SCOPE?: string;
  BTG_PIX_DYNAMIC_ENABLED?: string;
  BTG_PAYMENT_LINK_ENABLED?: string;
  BTG_PIX_AUTOMATIC_ENABLED?: string;
  BTG_RECONCILIATION_ENABLED?: string;
  BTG_LIVE_WRITES_ENABLED?: string;
  BTG_SANDBOX_WRITES_ENABLED?: string;
}

const isTrue = (value: string | undefined): boolean =>
  String(value ?? "").trim().toLowerCase() === "true";

const trimmed = (value: string | undefined): string => String(value ?? "").trim();

const normalizeMode = (value: string | undefined): BtgMode =>
  trimmed(value).toLowerCase() === "production" ? "production" : "sandbox";

/**
 * Executa a cadeia de validação OAuth e devolve os segredos normalizados se tudo
 * estiver válido. Lança BtgConfigError no primeiro problema. Esta função é a
 * única fonte das regras de falha segura; os getters e asserts a reusam.
 *
 * Exige (config OAuth standards-based pronta):
 *   enabled + clientId + clientSecret + redirectUri + apiBaseUrl + authBaseUrl +
 *   tokenEncryptionKey. (webhook secret é exigido só quando o webhook é exercido.)
 */
const validateOAuthReady = (
  env: BtgConfigEnv,
): { clientSecret: string; tokenEncryptionKey: string } => {
  if (!isTrue(env.BTG_ENABLED)) {
    throw new BtgConfigError("BTG_DISABLED", "BTG_ENABLED is not 'true'");
  }
  const mode = trimmed(env.BTG_MODE).toLowerCase();
  if (mode && mode !== "sandbox" && mode !== "production") {
    throw new BtgConfigError("BTG_MODE_INVALID", "BTG_MODE must be 'sandbox' or 'production'");
  }
  if (!trimmed(env.BTG_CLIENT_ID)) {
    throw new BtgConfigError("BTG_CLIENT_ID_MISSING", "BTG_CLIENT_ID is required");
  }
  const clientSecret = trimmed(env.BTG_CLIENT_SECRET);
  if (!clientSecret) {
    throw new BtgConfigError("BTG_CLIENT_SECRET_MISSING", "BTG_CLIENT_SECRET is required");
  }
  if (!trimmed(env.BTG_REDIRECT_URI)) {
    throw new BtgConfigError("BTG_REDIRECT_URI_MISSING", "BTG_REDIRECT_URI is required");
  }
  if (!trimmed(env.BTG_API_BASE_URL)) {
    throw new BtgConfigError("BTG_API_BASE_URL_MISSING", "BTG_API_BASE_URL is required");
  }
  if (!trimmed(env.BTG_AUTH_BASE_URL)) {
    throw new BtgConfigError("BTG_AUTH_BASE_URL_MISSING", "BTG_AUTH_BASE_URL is required");
  }
  const tokenEncryptionKey = trimmed(env.BTG_TOKEN_ENCRYPTION_KEY);
  if (!tokenEncryptionKey) {
    throw new BtgConfigError(
      "BTG_TOKEN_ENCRYPTION_KEY_MISSING",
      "BTG_TOKEN_ENCRYPTION_KEY is required for token encryption at rest",
    );
  }
  return { clientSecret, tokenEncryptionKey };
};

/**
 * Carrega a config BTG a partir do ambiente. NUNCA lança: a validação é
 * preguiçosa (via assert*). O objeto resultante expõe apenas flags/URLs públicas
 * e booleans de presença; o valor dos segredos só sai pelos getters e somente
 * quando a config OAuth está válida.
 */
export const loadBtgConfig = (env: BtgConfigEnv = process.env as BtgConfigEnv): BtgConfig => {
  const enabled = isTrue(env.BTG_ENABLED);
  const mode = normalizeMode(env.BTG_MODE);
  const clientId = trimmed(env.BTG_CLIENT_ID);
  const redirectUri = trimmed(env.BTG_REDIRECT_URI);
  const apiBaseUrl = trimmed(env.BTG_API_BASE_URL);
  const authBaseUrl = trimmed(env.BTG_AUTH_BASE_URL);
  const companyId = trimmed(env.BTG_COMPANY_ID);
  const pixKey = trimmed(env.BTG_PIX_KEY);
  const paymentLinkAccountNumber = trimmed(env.BTG_PAYMENT_LINK_ACCOUNT_NUMBER);
  const paymentLinkAccountBranch = trimmed(env.BTG_PAYMENT_LINK_ACCOUNT_BRANCH);
  const oauthScope = trimmed(env.BTG_OAUTH_SCOPE);
  const clientSecretPresent = trimmed(env.BTG_CLIENT_SECRET).length > 0;
  const tokenEncryptionKeyPresent = trimmed(env.BTG_TOKEN_ENCRYPTION_KEY).length > 0;
  const webhookSecretPresent = trimmed(env.BTG_WEBHOOK_SECRET).length > 0;
  const pixDynamicEnabled = isTrue(env.BTG_PIX_DYNAMIC_ENABLED);
  const paymentLinkEnabled = isTrue(env.BTG_PAYMENT_LINK_ENABLED);
  const pixAutomaticEnabled = isTrue(env.BTG_PIX_AUTOMATIC_ENABLED);
  const reconciliationEnabled = isTrue(env.BTG_RECONCILIATION_ENABLED);
  const liveWritesEnabled = isTrue(env.BTG_LIVE_WRITES_ENABLED);
  const sandboxWritesEnabled = isTrue(env.BTG_SANDBOX_WRITES_ENABLED);

  const config: BtgConfig = {
    enabled,
    mode,
    clientId,
    redirectUri,
    apiBaseUrl,
    authBaseUrl,
    companyId,
    pixKey,
    paymentLinkAccountNumber,
    paymentLinkAccountBranch,
    oauthScope,
    clientSecretPresent,
    tokenEncryptionKeyPresent,
    webhookSecretPresent,
    pixDynamicEnabled,
    paymentLinkEnabled,
    pixAutomaticEnabled,
    reconciliationEnabled,
    liveWritesEnabled,
    sandboxWritesEnabled,
    getClientSecret() {
      try {
        return validateOAuthReady(env).clientSecret;
      } catch {
        return null;
      }
    },
    getTokenEncryptionKey() {
      // A chave de cripto é exigida pela validação OAuth; só sai quando pronta.
      try {
        return validateOAuthReady(env).tokenEncryptionKey;
      } catch {
        return null;
      }
    },
    getWebhookSecret() {
      const secret = trimmed(env.BTG_WEBHOOK_SECRET);
      return secret.length > 0 ? secret : null;
    },
    assertBtgReady() {
      validateOAuthReady(env);
    },
    assertWriteAllowed() {
      validateOAuthReady(env);
      const writeFlagOn =
        mode === "production" ? isTrue(env.BTG_LIVE_WRITES_ENABLED) : isTrue(env.BTG_SANDBOX_WRITES_ENABLED);
      if (!writeFlagOn) {
        throw new BtgConfigError(
          "BTG_WRITE_DISABLED",
          mode === "production"
            ? "BTG_LIVE_WRITES_ENABLED must be 'true' for production external writes"
            : "BTG_SANDBOX_WRITES_ENABLED must be 'true' for sandbox external writes",
        );
      }
    },
    assertCompanyId() {
      if (!companyId) {
        throw new BtgConfigError("BTG_COMPANY_ID_MISSING", "BTG_COMPANY_ID (CNPJ) is required for charge operations");
      }
    },
  };

  return config;
};

/** True se a config OAuth BTG está pronta (sem lançar) — útil para read models/status. */
export const isBtgConfigured = (config: BtgConfig): boolean => {
  try {
    config.assertBtgReady();
    return true;
  } catch {
    return false;
  }
};

/** True se escrita externa está permitida para o modo atual (sem lançar). */
export const isBtgWriteAllowed = (config: BtgConfig): boolean => {
  try {
    config.assertWriteAllowed();
    return true;
  } catch {
    return false;
  }
};

/**
 * Lança BtgConfigError se a config OAuth não estiver pronta. Açúcar de chamada
 * para callers que preferem uma função livre em vez do método do objeto.
 */
export const assertBtgReady = (config: BtgConfig): void => {
  config.assertBtgReady();
};
