// Roomix Billing & Payments Production Delivery (006) — Incremento I3.
// BTG Pactual — Domínio A (assinatura Roomix). GREENFIELD.
//
// OAuth 2.0 STANDARDS-BASED (§10): Authorization Code (RFC 6749) + PKCE S256
// (RFC 7636). TODAS as URLs vêm de CONFIG (BTG_AUTH_BASE_URL / BTG_REDIRECT_URI /
// BTG_API_BASE_URL) — NADA é hardcoded e NADA é inventado. Isto é o protocolo
// OAuth padrão, não um endpoint proprietário do BTG.
//
// Fluxo:
//   buildAuthorizationUrl({tenantId}) → gera state CSPRNG + PKCE (code_verifier
//     aleatório, code_challenge=S256(verifier)); persiste state + verifier cifrado
//     com TTL; devolve a URL de autorização montada a partir de BTG_AUTH_BASE_URL.
//   handleCallback({code,state}) → valida state (rejeita ausente/expirado/
//     divergente/já-usado), recupera o verifier, troca code→token via POST ao
//     token endpoint (config-driven, fetch injetável, gated), persiste tokens
//     cifrados via btgTokenStore. NUNCA devolve/loga token.
//   refreshTokens({tenantId}) → grant refresh_token (config-driven, gated).
//   disconnect({tenantId}) → clearTokens.
//
// Segurança (§16): state nunca reaproveitável; PKCE obrigatório; segredos só
// backend; erros sanitizados; NUNCA token/secret/PII em retorno/log/UI.
//
// Domínio A apenas — NUNCA toca Domínio B.

import crypto from "node:crypto";
import {
  getDatabaseProvider,
  openPostgresPool,
  openRoomixDatabase,
  type RoomixDatabase,
  type RoomixPostgresPool,
} from "../../db/database.ts";
import {
  isBtgConfigured,
  loadBtgConfig,
  BtgConfigError,
  type BtgConfig,
} from "./btgConfig.ts";
import {
  createConfiguredBtgTokenStore,
  encryptTokenValue,
  decryptTokenValue,
  type BtgConnectionRecord,
  type BtgEnvironment,
  type BtgTokenStore,
} from "./btgTokenStore.ts";

// ---------------------------------------------------------------------------
// Erros tipados/sanitizados
// ---------------------------------------------------------------------------

export type BtgOAuthErrorCode =
  | "BTG_OAUTH_NOT_CONFIGURED"
  | "BTG_OAUTH_STATE_MISSING"
  | "BTG_OAUTH_STATE_INVALID"
  | "BTG_OAUTH_STATE_EXPIRED"
  | "BTG_OAUTH_CODE_MISSING"
  | "BTG_OAUTH_TOKEN_EXCHANGE_FAILED"
  | "BTG_OAUTH_TOKEN_RESPONSE_INVALID"
  | "BTG_OAUTH_NO_REFRESH_TOKEN";

/** Erro OAuth já SANITIZADO (sem corpo cru de resposta, sem token, sem segredo). */
export class BtgOAuthError extends Error {
  constructor(
    readonly code: BtgOAuthErrorCode,
    message?: string,
  ) {
    super(message ? `${code}: ${message}` : code);
    this.name = "BtgOAuthError";
  }
}

// ---------------------------------------------------------------------------
// PKCE + state (RFC 7636 / RFC 6749)
// ---------------------------------------------------------------------------

const STATE_TTL_MS = 10 * 60 * 1000; // 10 min — janela curta para o callback.

const base64url = (buf: Buffer): string => buf.toString("base64url");

/** code_verifier: 32 bytes CSPRNG → 43 chars base64url (dentro de 43–128 do RFC). */
const generateCodeVerifier = (): string => base64url(crypto.randomBytes(32));

/** code_challenge = BASE64URL(SHA256(code_verifier)) — método S256. */
const deriveCodeChallengeS256 = (verifier: string): string =>
  base64url(crypto.createHash("sha256").update(verifier, "ascii").digest());

/** state opaco e imprevisível (CSPRNG). */
const generateState = (): string => base64url(crypto.randomBytes(32));

// ---------------------------------------------------------------------------
// State store (btg_oauth_states) — verifier cifrado em repouso, TTL, single-use
// ---------------------------------------------------------------------------

type StateRow = {
  state: string;
  code_verifier_enc: string;
  code_verifier_iv: string;
  code_verifier_tag: string;
  tenant_id: string;
  environment: string;
  expires_at: string | Date;
  created_at: string | Date;
};

const nowIso = () => new Date().toISOString();
const toIsoString = (value: string | Date): string =>
  value instanceof Date ? value.toISOString() : String(value);
const defaultEnv = (environment?: BtgEnvironment): BtgEnvironment =>
  environment === "production" ? "production" : "sandbox";
const sanitizeTenantId = (value: unknown): string =>
  String(value ?? "")
    .replace(/[^A-Za-z0-9_.:-]/g, "")
    .slice(0, 120);

interface PersistedState {
  tenantId: string;
  environment: BtgEnvironment;
  codeVerifier: string;
}

interface BtgOAuthStateStore {
  putState(input: {
    state: string;
    codeVerifier: string;
    tenantId: string;
    environment: BtgEnvironment;
    rawKey: string;
  }): Promise<void>;
  /** Consome (single-use): valida TTL, decifra o verifier, e REMOVE a linha. */
  consumeState(state: string, rawKey: string): Promise<PersistedState | null>;
}

const createSqliteStateStore = (db: RoomixDatabase): BtgOAuthStateStore => ({
  async putState({ state, codeVerifier, tenantId, environment, rawKey }) {
    const env = defaultEnv(environment);
    const enc = encryptTokenValue(codeVerifier, rawKey);
    const expiresAt = new Date(Date.now() + STATE_TTL_MS).toISOString();
    db.prepare(
      `INSERT INTO btg_oauth_states
         (state, code_verifier_enc, code_verifier_iv, code_verifier_tag, tenant_id, environment, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(state, enc.ciphertext, enc.iv, enc.tag, sanitizeTenantId(tenantId), env, expiresAt, nowIso());
  },
  async consumeState(state, rawKey) {
    const row = db
      .prepare(`SELECT * FROM btg_oauth_states WHERE state = ? LIMIT 1`)
      .get(state) as StateRow | undefined;
    if (!row) return null;
    // Single-use: remove sempre, mesmo se expirado (evita reuso/replay).
    db.prepare(`DELETE FROM btg_oauth_states WHERE state = ?`).run(state);
    const expires = new Date(toIsoString(row.expires_at));
    if (!Number.isFinite(expires.getTime()) || expires.getTime() < Date.now()) return null;
    try {
      const codeVerifier = decryptTokenValue(
        row.code_verifier_enc,
        row.code_verifier_iv,
        row.code_verifier_tag,
        rawKey,
      );
      return { tenantId: row.tenant_id, environment: row.environment as BtgEnvironment, codeVerifier };
    } catch {
      return null;
    }
  },
});

const createPostgresStateStore = (pool: RoomixPostgresPool): BtgOAuthStateStore => ({
  async putState({ state, codeVerifier, tenantId, environment, rawKey }) {
    const env = defaultEnv(environment);
    const enc = encryptTokenValue(codeVerifier, rawKey);
    const expiresAt = new Date(Date.now() + STATE_TTL_MS).toISOString();
    await pool.query(
      `INSERT INTO btg_oauth_states
         (state, code_verifier_enc, code_verifier_iv, code_verifier_tag, tenant_id, environment, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [state, enc.ciphertext, enc.iv, enc.tag, sanitizeTenantId(tenantId), env, expiresAt],
    );
  },
  async consumeState(state, rawKey) {
    // DELETE ... RETURNING garante single-use atômico.
    const result = await pool.query<StateRow>(`DELETE FROM btg_oauth_states WHERE state = $1 RETURNING *`, [
      state,
    ]);
    const row = result.rows[0];
    if (!row) return null;
    const expires = new Date(toIsoString(row.expires_at));
    if (!Number.isFinite(expires.getTime()) || expires.getTime() < Date.now()) return null;
    try {
      const codeVerifier = decryptTokenValue(
        row.code_verifier_enc,
        row.code_verifier_iv,
        row.code_verifier_tag,
        rawKey,
      );
      return { tenantId: row.tenant_id, environment: row.environment as BtgEnvironment, codeVerifier };
    } catch {
      return null;
    }
  },
});

const createConfiguredStateStore = (): BtgOAuthStateStore =>
  getDatabaseProvider() === "postgres"
    ? createPostgresStateStore(openPostgresPool())
    : createSqliteStateStore(openRoomixDatabase());

// ---------------------------------------------------------------------------
// URL building (config-driven)
// ---------------------------------------------------------------------------

/** Junta base + path sem barras duplicadas; base vem SEMPRE da config. */
const joinUrl = (base: string, path: string): string =>
  `${base.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;

// Paths OAuth do BTG Id (btg-api-contract.md §2.1): GET /oauth2/authorize e
// POST /oauth2/token, montados SOBRE BTG_AUTH_BASE_URL (config-driven). Podem ser
// sobrescritos por config se o servidor diferir. NÃO inventados — vêm do contrato.
const DEFAULT_AUTHORIZE_PATH = "oauth2/authorize";
const DEFAULT_TOKEN_PATH = "oauth2/token";
// Escopos OAuth são parametrizáveis; default vazio (vem de BTG_OAUTH_SCOPE/painel).
const DEFAULT_SCOPE = "";

// ---------------------------------------------------------------------------
// Token exchange (config-driven, fetch injetável, gated, sanitizado)
// ---------------------------------------------------------------------------

interface RawTokenResponse {
  access_token?: unknown;
  refresh_token?: unknown;
  expires_in?: unknown;
  scope?: unknown;
  token_type?: unknown;
}

interface NormalizedTokens {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: string | null;
  scopes: string | null;
}

const cleanScope = (value: unknown): string | null => {
  // Remove SOMENTE caracteres de controle (0x00–0x1F, 0x7F) — NUNCA uma faixa de
  // pontuação. A regex antiga `/[ -]/g` era uma FAIXA (0x20–0x2D) e apagava
  // hífen/barra/ponto legítimos do scope. Preserva '-', '/', '.', ':' para que
  // 'empresas.btgpactual.com/pix-cash-in' fique intacto; só normaliza espaços.
  const text = String(value ?? "")
    .replace(/[ -]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 500);
  return text.length > 0 ? text : null;
};

const normalizeTokenResponse = (body: RawTokenResponse): NormalizedTokens => {
  const accessToken = typeof body.access_token === "string" ? body.access_token : "";
  if (!accessToken) {
    throw new BtgOAuthError("BTG_OAUTH_TOKEN_RESPONSE_INVALID", "missing access_token");
  }
  const refreshToken = typeof body.refresh_token === "string" && body.refresh_token ? body.refresh_token : null;
  let expiresAt: string | null = null;
  const expiresIn = Number(body.expires_in);
  if (Number.isFinite(expiresIn) && expiresIn > 0) {
    expiresAt = new Date(Date.now() + Math.floor(expiresIn) * 1000).toISOString();
  }
  return { accessToken, refreshToken, expiresAt, scopes: cleanScope(body.scope) };
};

export interface BtgOAuthDeps {
  readonly config?: BtgConfig;
  readonly tokenStore?: BtgTokenStore;
  readonly stateStore?: BtgOAuthStateStore;
  /** fetch injetável: testes passam um stub que NUNCA é chamado no caminho gated/disabled. */
  readonly fetchImpl?: typeof fetch;
  /** Path do endpoint /authorize (default 'authorize'); raramente sobrescrito. */
  readonly authorizePath?: string;
  /** Path do endpoint /token (default 'token'); raramente sobrescrito. */
  readonly tokenPath?: string;
  /** Escopos OAuth solicitados (default vazio). */
  readonly scope?: string;
}

export interface BuildAuthorizationUrlInput {
  readonly tenantId: string;
  readonly environment?: BtgEnvironment;
}

export interface BuildAuthorizationUrlResult {
  /** URL de autorização montada a partir de BTG_AUTH_BASE_URL (sem segredo). */
  readonly authorizationUrl: string;
  /** state opaco (rastreável; sem segredo). */
  readonly state: string;
}

export interface HandleCallbackInput {
  readonly code: string;
  readonly state: string;
}

export interface BtgOAuthService {
  buildAuthorizationUrl(input: BuildAuthorizationUrlInput): Promise<BuildAuthorizationUrlResult>;
  /** Valida state, troca code→token, persiste cifrado. Retorna metadados públicos (sem token). */
  handleCallback(input: HandleCallbackInput): Promise<BtgConnectionRecord>;
  /** Renova via refresh_token (gated). Retorna metadados públicos (sem token). */
  refreshTokens(input: { tenantId: string; environment?: BtgEnvironment }): Promise<BtgConnectionRecord>;
  /** Desconecta o tenant (clearTokens). */
  disconnect(input: { tenantId: string; environment?: BtgEnvironment }): Promise<void>;
}

export const createBtgOAuthService = (deps: BtgOAuthDeps = {}): BtgOAuthService => {
  const config = deps.config ?? loadBtgConfig();
  const tokenStore = deps.tokenStore ?? createConfiguredBtgTokenStore(config);
  const stateStore = deps.stateStore ?? createConfiguredStateStore();
  const authorizePath = deps.authorizePath ?? DEFAULT_AUTHORIZE_PATH;
  const tokenPath = deps.tokenPath ?? DEFAULT_TOKEN_PATH;
  // Scope: deps.scope (teste) > BTG_OAUTH_SCOPE (config) > vazio. Nunca inventado.
  const scope = deps.scope ?? (config.oauthScope || DEFAULT_SCOPE);

  /**
   * Header Authorization: Basic base64(client_id:client_secret) — mecanismo
   * documentado no contrato §2.3/§2.4 para a troca e o refresh de token. Null se
   * o secret não estiver disponível (config não pronta). NUNCA logado.
   */
  const basicAuthHeader = (): string | null => {
    const secret = config.getClientSecret();
    if (!secret) return null;
    const token = Buffer.from(`${config.clientId}:${secret}`, "utf8").toString("base64");
    return `Basic ${token}`;
  };

  const getFetch = (): typeof fetch => {
    const impl = deps.fetchImpl ?? (globalThis.fetch as typeof fetch | undefined);
    if (!impl) throw new BtgOAuthError("BTG_OAUTH_TOKEN_EXCHANGE_FAILED", "no fetch implementation available");
    return impl;
  };

  /** Garante config OAuth pronta antes de qualquer operação. Lança tipado. */
  const ensureConfigured = (): { rawKey: string } => {
    if (!isBtgConfigured(config)) {
      // assertBtgReady relança o código tipado específico (BTG_DISABLED/...).
      try {
        config.assertBtgReady();
      } catch (e) {
        const code = e instanceof BtgConfigError ? e.code : "config";
        throw new BtgOAuthError("BTG_OAUTH_NOT_CONFIGURED", `btg not configured (${code})`);
      }
    }
    const rawKey = config.getTokenEncryptionKey();
    if (!rawKey) throw new BtgOAuthError("BTG_OAUTH_NOT_CONFIGURED", "token encryption key unavailable");
    return { rawKey };
  };

  /** POST ao token endpoint (config-driven). Sanitiza qualquer erro. */
  const exchangeAtTokenEndpoint = async (form: URLSearchParams): Promise<NormalizedTokens> => {
    const fetchImpl = getFetch();
    const url = joinUrl(config.authBaseUrl, tokenPath);
    // Contrato §2.3/§2.4: HTTP Basic com client_id:client_secret + form-urlencoded.
    const headers: Record<string, string> = {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    };
    const basic = basicAuthHeader();
    if (basic) headers.Authorization = basic;
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: "POST",
        headers,
        body: form.toString(),
      });
    } catch {
      // NUNCA propaga detalhe de rede cru (pode conter URL/host/segredo).
      throw new BtgOAuthError("BTG_OAUTH_TOKEN_EXCHANGE_FAILED", "token exchange failed (network)");
    }
    if (!response.ok) {
      throw new BtgOAuthError("BTG_OAUTH_TOKEN_EXCHANGE_FAILED", `token exchange failed (${response.status})`);
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new BtgOAuthError("BTG_OAUTH_TOKEN_RESPONSE_INVALID", "non-json token response");
    }
    if (!body || typeof body !== "object") {
      throw new BtgOAuthError("BTG_OAUTH_TOKEN_RESPONSE_INVALID", "non-object token response");
    }
    return normalizeTokenResponse(body as RawTokenResponse);
  };

  return {
    async buildAuthorizationUrl(input) {
      const { rawKey } = ensureConfigured();
      const tenantId = sanitizeTenantId(input.tenantId);
      const environment = defaultEnv(input.environment);
      const state = generateState();
      const codeVerifier = generateCodeVerifier();
      const codeChallenge = deriveCodeChallengeS256(codeVerifier);
      await stateStore.putState({ state, codeVerifier, tenantId, environment, rawKey });

      const params = new URLSearchParams({
        response_type: "code",
        client_id: config.clientId,
        redirect_uri: config.redirectUri,
        state,
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
      });
      if (scope) params.set("scope", scope);
      const authorizationUrl = `${joinUrl(config.authBaseUrl, authorizePath)}?${params.toString()}`;
      return { authorizationUrl, state };
    },

    async handleCallback(input) {
      const { rawKey } = ensureConfigured();
      const state = String(input.state ?? "").trim();
      if (!state) throw new BtgOAuthError("BTG_OAUTH_STATE_MISSING", "state is required");
      const code = String(input.code ?? "").trim();
      if (!code) throw new BtgOAuthError("BTG_OAUTH_CODE_MISSING", "code is required");

      // Consome o state (single-use). null => ausente/divergente OU expirado.
      const persisted = await stateStore.consumeState(state, rawKey);
      if (!persisted) {
        // Não dá para distinguir "inexistente" de "expirado" sem reler; o store
        // já removeu a linha. Tratamos ambos como inválidos (fail-closed). Para
        // o caso de TTL, o store devolve null quando expirado.
        throw new BtgOAuthError("BTG_OAUTH_STATE_INVALID", "state not found, expired, or already used");
      }

      // Contrato §2.3 (PKCE): grant_type, code, redirect_uri, client_id,
      // code_verifier no body; o client_secret vai no header Authorization: Basic
      // (NUNCA no body) — definido em exchangeAtTokenEndpoint.
      const form = new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: config.redirectUri,
        client_id: config.clientId,
        code_verifier: persisted.codeVerifier,
      });

      const tokens = await exchangeAtTokenEndpoint(form);
      return tokenStore.storeTokens({
        tenantId: persisted.tenantId,
        environment: persisted.environment,
        tokens,
        status: "connected",
      });
    },

    async refreshTokens(input) {
      ensureConfigured();
      const tenantId = sanitizeTenantId(input.tenantId);
      const environment = defaultEnv(input.environment);
      const current = await tokenStore.getTokens(tenantId, environment);
      if (!current?.refreshToken) {
        throw new BtgOAuthError("BTG_OAUTH_NO_REFRESH_TOKEN", "no refresh token stored for tenant");
      }
      // Contrato §2.4: grant_type=refresh_token + refresh_token; Basic auth no
      // header (NUNCA secret no body). 'scope' não é documentado no refresh — omitido.
      const form = new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: current.refreshToken,
      });

      const refreshed = await exchangeAtTokenEndpoint(form);
      // Alguns servidores não reemitem refresh_token; preserva o anterior.
      const tokens = {
        accessToken: refreshed.accessToken,
        refreshToken: refreshed.refreshToken ?? current.refreshToken,
        expiresAt: refreshed.expiresAt,
        scopes: refreshed.scopes ?? current.scopes,
      };
      return tokenStore.storeTokens({ tenantId, environment, tokens, status: "connected" });
    },

    async disconnect(input) {
      await tokenStore.clearTokens(sanitizeTenantId(input.tenantId), defaultEnv(input.environment));
    },
  };
};

// Reexport p/ callers/smoke que precisam só das primitivas PKCE (offline).
export const _internals = {
  generateCodeVerifier,
  deriveCodeChallengeS256,
  generateState,
};
