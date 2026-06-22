// Roomix Billing & Payments Production Delivery (006) — BTG REAL. Domínio A.
//
// Pix cobrança DINÂMICA (pix-cash-in) contra o contrato REAL
// (btg-api-contract.md §4). Endpoints e payloads vêm do contrato — NADA inventado.
//
//   createPixCharge  → POST /companies/{companyId}/pix-cash-in/instant-collections
//   getPixCharge     → (não há get-by-id documentado; ver §4.2) usa listInstant-
//                      Collections filtrando por txId para conciliação pontual.
//   listInstantCollections → GET .../instant-collections (filtros initialDate/
//                      finalDate/onlyActive/locationId) p/ conciliação.
//   createLocation   → POST /companies/{companyId}/pix-cash-in/locations (QR).
//   getLocations     → GET  .../pix-cash-in/locations.
//
// GATES (§16): BTG on + sandbox/prod coerente + writes flag (escrita) + approval +
// BTG_PIX_DYNAMIC_ENABLED. Persiste billing_external_refs (provider 'btg') SÓ após
// resposta de sucesso. NUNCA marca paid (a verdade vem da conciliação/aplicador).
// fetch injetável; NUNCA token/emv/PII em log.
//
// Domínio A apenas — NUNCA toca o Domínio B.

import {
  loadBtgConfig,
  BtgConfigError,
  type BtgConfig,
} from "./btgConfig.ts";
import { createBtgApiClient, BtgApiError, type BtgApiClient } from "./btgApiClient.ts";
import type { BtgEnvironment } from "./btgTokenStore.ts";
import {
  createConfiguredBillingExternalRefsStore,
  type BillingExternalRefsStore,
} from "../../db/billingExternalRefsRepository.ts";

// ---------------------------------------------------------------------------
// Approval gate (provedor-agnóstico, confiável: o caller fornece apenas o objeto
// já validado a montante; este serviço NÃO é autoridade de aprovação, mas EXIGE
// a presença de uma aprovação aprovada antes de qualquer escrita externa).
// ---------------------------------------------------------------------------

/** Prova mínima de aprovação para uma escrita externa BTG. */
export interface BtgWriteApproval {
  readonly approvalRequestId: string;
  readonly approved: true;
}

export type BtgPixErrorCode =
  | "BTG_PIX_DISABLED"
  | "BTG_PIX_APPROVAL_REQUIRED"
  | "BTG_PIX_INVOICE_REQUIRED"
  | "BTG_PIX_AMOUNT_INVALID"
  | "BTG_PIX_PIXKEY_MISSING"
  | "BTG_PIX_RESPONSE_INVALID";

export class BtgPixError extends Error {
  constructor(readonly code: BtgPixErrorCode, message?: string) {
    super(message ? `${code}: ${message}` : code);
    this.name = "BtgPixError";
  }
}

// ---------------------------------------------------------------------------
// Tipos do contrato (§4.1 / §4.2 / §4.3)
// ---------------------------------------------------------------------------

export interface CreatePixChargeInput {
  /** id interno da billing_invoice (Domínio A) que origina a cobrança. */
  readonly invoiceId: string;
  /** id da billing_account (escopo/correlação). */
  readonly billingAccountId?: string;
  /** valor original em reais (contrato usa amount.original numérico). */
  readonly amountOriginal: number;
  /** permite o pagador alterar o valor (contrato §4.1). Default false. */
  readonly allowCustomerChangeValue?: boolean;
  /** expiração em segundos (contrato §4.1 expiresIn; default BTG 86400). */
  readonly expiresInSeconds?: number;
  /** texto de exibição (sanitizado pelo caller). */
  readonly displayText?: string;
  /** location/QR já criado (opcional). */
  readonly locationId?: string;
  /** aprovação obrigatória (gate). */
  readonly approval: BtgWriteApproval;
  /** idempotency key determinística (rastreável; não-segredo). */
  readonly idempotencyKey?: string;
}

/** Resposta NORMALIZADA da cobrança (§4.1) — pública, sem segredo. */
export interface PixChargeResult {
  readonly id: string;
  readonly txId: string;
  readonly status: string;
  /** copia-e-cola Pix (emv). Útil ao caller; NUNCA logado pelo serviço. */
  readonly emv: string | null;
  /** URL da imagem do QR (location.url). */
  readonly qrUrl: string | null;
}

export interface PixInstantCollectionRecord {
  readonly id: string;
  readonly txId: string;
  readonly status: string;
  readonly paidAmount: number | null;
  readonly endToEndId: string | null;
  readonly paymentDate: string | null;
}

export interface ListInstantCollectionsInput {
  readonly initialDate?: string;
  readonly finalDate?: string;
  readonly onlyActive?: boolean;
  readonly locationId?: string;
}

export interface CreateLocationInput {
  /** contrato §4.3: type 'cob'. */
  readonly type?: string;
  readonly description?: string;
  readonly approval: BtgWriteApproval;
  readonly idempotencyKey?: string;
}

export interface PixLocationRecord {
  readonly id: string;
  readonly type: string;
  readonly url: string | null;
}

export interface BtgPixService {
  createPixCharge(input: CreatePixChargeInput): Promise<PixChargeResult>;
  listInstantCollections(input?: ListInstantCollectionsInput): Promise<PixInstantCollectionRecord[]>;
  /** Conciliação pontual: busca por txId via listagem (não há get-by-id, §4.2). */
  getPixChargeByTxId(txId: string, input?: ListInstantCollectionsInput): Promise<PixInstantCollectionRecord | null>;
  createLocation(input: CreateLocationInput): Promise<PixLocationRecord>;
  getLocations(): Promise<PixLocationRecord[]>;
}

export interface BtgPixServiceDeps {
  readonly config?: BtgConfig;
  readonly apiClient?: BtgApiClient;
  readonly refsStore?: BillingExternalRefsStore;
  readonly fetchImpl?: typeof fetch;
  readonly tenantId: string;
  readonly environment?: BtgEnvironment;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const asString = (value: unknown): string => (value === null || value === undefined ? "" : String(value));
const asOptionalString = (value: unknown): string | null => {
  const text = asString(value).trim();
  return text.length > 0 ? text : null;
};
const asOptionalNumber = (value: unknown): number | null => {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
};

const PIX_PATH = "instant-collections";

export const createBtgPixService = (deps: BtgPixServiceDeps): BtgPixService => {
  const config = deps.config ?? loadBtgConfig();
  const refsStore = deps.refsStore ?? createConfiguredBillingExternalRefsStore();
  // Eixo único de verdade: o environment usado para PERSISTIR billing_external_refs
  // segue config.mode quando não há override explícito, de modo que a resolução
  // (applier/conciliação, também em config.mode) bata em produção e sandbox/prod
  // nunca se cruzem. deps.environment (teste) tem prioridade.
  const environment: BtgEnvironment =
    (deps.environment ?? config.mode) === "production" ? "production" : "sandbox";
  const apiClient =
    deps.apiClient ??
    createBtgApiClient({
      config,
      fetchImpl: deps.fetchImpl,
      tenantId: deps.tenantId,
      environment,
    });

  /** Gate de capability Pix dinâmico + aprovação. Lança ANTES de qualquer rede. */
  const ensurePixWriteAllowed = (approval: BtgWriteApproval | undefined): void => {
    if (!config.pixDynamicEnabled) {
      throw new BtgPixError("BTG_PIX_DISABLED", "BTG_PIX_DYNAMIC_ENABLED must be 'true'");
    }
    if (!approval || approval.approved !== true || !asString(approval.approvalRequestId).trim()) {
      throw new BtgPixError("BTG_PIX_APPROVAL_REQUIRED", "an approved BtgWriteApproval is required");
    }
  };

  /** Path base /companies/{companyId}/pix-cash-in/<suffix> (contrato §4). */
  const pixPath = (suffix: string): string => `companies/${apiClient.companyId}/pix-cash-in/${suffix}`;

  return {
    async createPixCharge(input) {
      ensurePixWriteAllowed(input.approval);
      const invoiceId = asString(input.invoiceId).trim();
      if (!invoiceId) throw new BtgPixError("BTG_PIX_INVOICE_REQUIRED", "invoiceId is required");
      const amount = asOptionalNumber(input.amountOriginal);
      if (amount === null || amount <= 0) {
        throw new BtgPixError("BTG_PIX_AMOUNT_INVALID", "amountOriginal must be a positive number");
      }
      const pixKey = config.pixKey.trim();
      if (!pixKey) throw new BtgPixError("BTG_PIX_PIXKEY_MISSING", "BTG_PIX_KEY is required");

      // Payload EXATO do contrato §4.1 (PostInstantCollections). tags carrega a
      // correlação com a invoice interna (propagada no webhook, §6.3).
      const body: Record<string, unknown> = {
        pixKey,
        amount: {
          original: amount,
          allowCustomerChangeValue: input.allowCustomerChangeValue === true,
        },
        tags: { invoiceId, billingAccountId: input.billingAccountId ?? "" },
      };
      if (input.expiresInSeconds && input.expiresInSeconds > 0) body.expiresIn = Math.floor(input.expiresInSeconds);
      if (input.displayText) body.displayText = String(input.displayText).slice(0, 140);
      if (input.locationId) body.locationId = String(input.locationId);

      const { data } = await apiClient.request<Record<string, unknown>>({
        method: "POST",
        path: pixPath(PIX_PATH),
        body,
        write: true,
        idempotencyKey: input.idempotencyKey ?? `btg-pix-${invoiceId}`,
      });

      const id = asString(data?.id).trim();
      const txId = asString(data?.txId).trim();
      if (!id || !txId) {
        throw new BtgPixError("BTG_PIX_RESPONSE_INVALID", "missing id/txId in pix charge response");
      }
      const location = (data?.location ?? null) as Record<string, unknown> | null;

      // Persiste a referência SÓ APÓS resposta de sucesso. Idempotente por chave
      // externa (provider 'btg', invoice). NÃO marca paid.
      await refsStore.upsertRef({
        provider: "btg",
        environment,
        internalType: "billing_invoice",
        internalId: invoiceId,
        externalObjectType: "invoice",
        externalObjectId: txId,
      });

      return {
        id,
        txId,
        status: asString(data?.status) || "unknown",
        emv: asOptionalString(data?.emv),
        qrUrl: location ? asOptionalString(location.url) : null,
      };
    },

    async listInstantCollections(input = {}) {
      const { data } = await apiClient.request<{ data?: unknown[] }>({
        method: "GET",
        path: pixPath(PIX_PATH),
        query: {
          initialDate: input.initialDate,
          finalDate: input.finalDate,
          onlyActive: input.onlyActive,
          locationId: input.locationId,
        },
        write: false,
      });
      const rows = Array.isArray(data?.data) ? (data!.data as Record<string, unknown>[]) : [];
      return rows.map((row) => {
        const paymentInfo = (row?.paymentInfo ?? null) as Record<string, unknown> | null;
        // UNIDADE de paymentInfo.paidAmount (reais vs. centavos) NÃO é documentada
        // (contrato §4.2 / §8.3b): a confirmar no sandbox. Aqui é repassado cru; o
        // aplicador trata como REAIS e converte p/ centavos. Divergência de unidade
        // => InvoiceAmountMismatchError (fail-safe), NUNCA paid falso.
        return {
          id: asString(row?.id),
          txId: asString(row?.txId),
          status: asString(row?.status) || "unknown",
          paidAmount: paymentInfo ? asOptionalNumber(paymentInfo.paidAmount) : null,
          endToEndId: paymentInfo ? asOptionalString(paymentInfo.endToEndId) : null,
          paymentDate: paymentInfo ? asOptionalString(paymentInfo.paymentDate) : null,
        };
      });
    },

    async getPixChargeByTxId(txId, input = {}) {
      const target = asString(txId).trim();
      if (!target) return null;
      const list = await this.listInstantCollections(input);
      return list.find((r) => r.txId === target) ?? null;
    },

    async createLocation(input) {
      ensurePixWriteAllowed(input.approval);
      const { data } = await apiClient.request<Record<string, unknown>>({
        method: "POST",
        path: pixPath("locations"),
        body: {
          type: input.type ?? "cob",
          ...(input.description ? { description: String(input.description).slice(0, 140) } : {}),
        },
        write: true,
        idempotencyKey: input.idempotencyKey,
      });
      const id = asString(data?.id).trim();
      if (!id) throw new BtgPixError("BTG_PIX_RESPONSE_INVALID", "missing id in location response");
      return { id, type: asString(data?.type) || "cob", url: asOptionalString(data?.url) };
    },

    async getLocations() {
      const { data } = await apiClient.request<{ data?: unknown[] }>({
        method: "GET",
        path: pixPath("locations"),
        write: false,
      });
      const rows = Array.isArray(data?.data) ? (data!.data as Record<string, unknown>[]) : [];
      return rows.map((row) => ({
        id: asString(row?.id),
        type: asString(row?.type) || "cob",
        url: asOptionalString(row?.url),
      }));
    },
  };
};

// Reexport p/ callers/testes.
export { BtgApiError, BtgConfigError };
