// Roomix Billing & Payments Production Delivery (006) — BTG REAL. Domínio A.
//
// Cliente HTTP COMPARTILHADO das chamadas REST autenticadas à API do BTG
// (Pix cobrança, payment-link, conciliação). Centraliza, em UM lugar:
//   • GATES inegociáveis antes de QUALQUER request (config.assertWriteAllowed
//     para escrita; config.assertBtgReady para leitura) + companyId presente.
//   • Resolução do access token via btgTokenStore (decifra em repouso) e header
//     Authorization: Bearer <access_token> (contrato §2.5). NUNCA loga o token.
//   • Montagem de URL config-driven (BTG_API_BASE_URL + path EXATO do contrato).
//   • fetch INJETÁVEL (testes passam stub; em disabled/gated o fetch NUNCA roda).
//   • Erros TIPADOS e SANITIZADOS (sem corpo bruto/host/token/PII).
//
// NUNCA chama rede em import/boot/migration/teste: o construtor é puro; só os
// métodos (chamados explicitamente) tocam a rede, e só após passar os gates.
//
// Domínio A apenas — NUNCA toca o Domínio B.

import {
  isBtgConfigured,
  loadBtgConfig,
  BtgConfigError,
  type BtgConfig,
} from "./btgConfig.ts";
import {
  createConfiguredBtgTokenStore,
  type BtgEnvironment,
  type BtgTokenStore,
} from "./btgTokenStore.ts";

// ---------------------------------------------------------------------------
// Erros tipados / sanitizados
// ---------------------------------------------------------------------------

export type BtgApiErrorCode =
  | "BTG_NOT_CONFIGURED"
  | "BTG_WRITE_DISABLED"
  | "BTG_COMPANY_ID_MISSING"
  | "BTG_NO_ACCESS_TOKEN"
  | "BTG_API_REQUEST_FAILED"
  | "BTG_API_RESPONSE_INVALID";

/** Erro de chamada à API BTG — SANITIZADO (sem corpo cru, sem token, sem PII). */
export class BtgApiError extends Error {
  constructor(
    readonly code: BtgApiErrorCode,
    message?: string,
    /** status HTTP, quando aplicável (não-segredo). */
    readonly httpStatus?: number,
  ) {
    super(message ? `${code}: ${message}` : code);
    this.name = "BtgApiError";
  }
}

export type BtgApiMethod = "GET" | "POST" | "PUT" | "DELETE";

export interface BtgApiRequest {
  readonly method: BtgApiMethod;
  /** Path EXATO do contrato, já com companyId/ids substituídos (sem base). */
  readonly path: string;
  /** Query params (opcional). Valores undefined/null são omitidos. */
  readonly query?: Record<string, string | number | boolean | undefined | null>;
  /** Corpo JSON (POST/PUT). Serializado pelo cliente. */
  readonly body?: unknown;
  /**
   * Idempotency-Key (quando a operação é uma escrita idempotente). Header
   * 'Idempotency-Key'. Não-segredo; rastreável.
   */
  readonly idempotencyKey?: string;
  /** Se true, exige write gate (assertWriteAllowed). GET de leitura usa false. */
  readonly write: boolean;
}

export interface BtgApiResult<T> {
  readonly status: number;
  readonly data: T;
}

export interface BtgApiClient {
  /** companyId (CNPJ) resolvido da config (após gate). */
  readonly companyId: string;
  /** Executa a request autenticada (Bearer) após os gates. */
  request<T = unknown>(input: BtgApiRequest): Promise<BtgApiResult<T>>;
}

export interface BtgApiClientDeps {
  readonly config?: BtgConfig;
  readonly tokenStore?: BtgTokenStore;
  /** fetch injetável; NUNCA chamado em caminho disabled/gated. */
  readonly fetchImpl?: typeof fetch;
  /** tenant dono da conexão OAuth cujo token será usado. */
  readonly tenantId: string;
  readonly environment?: BtgEnvironment;
}

const joinUrl = (base: string, path: string): string =>
  `${base.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;

const defaultEnv = (environment?: BtgEnvironment): BtgEnvironment =>
  environment === "production" ? "production" : "sandbox";

const sanitizeTenantId = (value: unknown): string =>
  String(value ?? "").replace(/[^A-Za-z0-9_.:-]/g, "").slice(0, 120);

export const createBtgApiClient = (deps: BtgApiClientDeps): BtgApiClient => {
  const config = deps.config ?? loadBtgConfig();
  const tokenStore = deps.tokenStore ?? createConfiguredBtgTokenStore(config);
  const tenantId = sanitizeTenantId(deps.tenantId);
  const environment = defaultEnv(deps.environment);

  const getFetch = (): typeof fetch => {
    const impl = deps.fetchImpl ?? (globalThis.fetch as typeof fetch | undefined);
    if (!impl) throw new BtgApiError("BTG_API_REQUEST_FAILED", "no fetch implementation available");
    return impl;
  };

  /** GATES (§16): config pronta + (escrita => write flag) + companyId presente. */
  const ensureGates = (write: boolean): void => {
    try {
      if (write) config.assertWriteAllowed();
      else config.assertBtgReady();
      config.assertCompanyId();
    } catch (e) {
      if (e instanceof BtgConfigError) {
        if (e.code === "BTG_COMPANY_ID_MISSING") {
          throw new BtgApiError("BTG_COMPANY_ID_MISSING", "btg company id not configured");
        }
        if (e.code === "BTG_WRITE_DISABLED") {
          throw new BtgApiError("BTG_WRITE_DISABLED", "btg external writes not enabled");
        }
        throw new BtgApiError("BTG_NOT_CONFIGURED", `btg not configured (${e.code})`);
      }
      throw new BtgApiError("BTG_NOT_CONFIGURED", "btg not configured");
    }
    // Defensivo: nunca prossegue se a config OAuth não estiver pronta.
    if (!isBtgConfigured(config)) {
      throw new BtgApiError("BTG_NOT_CONFIGURED", "btg oauth config incomplete");
    }
  };

  const resolveAccessToken = async (): Promise<string> => {
    const tokens = await tokenStore.getTokens(tenantId, environment);
    if (!tokens?.accessToken) {
      throw new BtgApiError("BTG_NO_ACCESS_TOKEN", "no btg access token for tenant");
    }
    return tokens.accessToken;
  };

  const buildUrl = (path: string, query?: BtgApiRequest["query"]): string => {
    const base = joinUrl(config.apiBaseUrl, path);
    if (!query) return base;
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null) continue;
      params.set(key, String(value));
    }
    const qs = params.toString();
    return qs ? `${base}?${qs}` : base;
  };

  return {
    get companyId() {
      return config.companyId;
    },

    async request<T = unknown>(input: BtgApiRequest): Promise<BtgApiResult<T>> {
      ensureGates(input.write);
      const accessToken = await resolveAccessToken();
      const fetchImpl = getFetch();
      const url = buildUrl(input.path, input.query);

      const headers: Record<string, string> = {
        // Contrato §2.5: Bearer com o access token. NUNCA logado.
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
      };
      let bodyText: string | undefined;
      if (input.body !== undefined && input.method !== "GET" && input.method !== "DELETE") {
        headers["Content-Type"] = "application/json";
        bodyText = JSON.stringify(input.body);
      }
      if (input.idempotencyKey) {
        headers["Idempotency-Key"] = input.idempotencyKey;
      }

      let response: Response;
      try {
        response = await fetchImpl(url, { method: input.method, headers, body: bodyText });
      } catch {
        // NUNCA propaga detalhe de rede cru (host/url/token).
        throw new BtgApiError("BTG_API_REQUEST_FAILED", "btg api request failed (network)");
      }

      const status = response.status;
      if (status < 200 || status >= 300) {
        throw new BtgApiError("BTG_API_REQUEST_FAILED", `btg api error (${status})`, status);
      }

      // 204 No Content (ex.: DELETE payment-link) => sem corpo.
      if (status === 204) {
        return { status, data: undefined as unknown as T };
      }

      let data: unknown;
      try {
        const text = await response.text();
        data = text ? JSON.parse(text) : undefined;
      } catch {
        throw new BtgApiError("BTG_API_RESPONSE_INVALID", "non-json btg api response", status);
      }
      return { status, data: data as T };
    },
  };
};
