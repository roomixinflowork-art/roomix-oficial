// Roomix Billing & Payments Production Delivery (006) — BTG REAL. Domínio A.
//
// Link de pagamento (banking/payment-link) contra o contrato REAL
// (btg-api-contract.md §5). Endpoints/payloads do contrato — NADA inventado.
//
//   createPaymentLink → POST   /{companyId}/banking/payment-link
//   listPaymentLinks  → GET    /{companyId}/banking/payment-link (status/datas/valor, pageSize/pageNumber)
//   updatePaymentLink → PUT    /{companyId}/banking/payment-link/{paymentLinkId}
//   cancelPaymentLink → DELETE /{companyId}/banking/payment-link/{paymentLinkId} (204)
//
// GATES (§16): BTG on + writes flag + approval + BTG_PAYMENT_LINK_ENABLED. Persiste
// billing_external_refs (provider 'btg') SÓ após resposta. NUNCA considera o link
// criado/redirect como pagamento (a verdade vem da conciliação/listagem status=PAID).
// Scope OAuth do payment-link NÃO é documentado (§3.3): vem de config (BTG_OAUTH_SCOPE).
// fetch injetável; NUNCA token/PII em log.
//
// Domínio A apenas — NUNCA toca o Domínio B.

import { loadBtgConfig, type BtgConfig } from "./btgConfig.ts";
import { createBtgApiClient, type BtgApiClient } from "./btgApiClient.ts";
import type { BtgWriteApproval } from "./btgPixService.ts";
import type { BtgEnvironment } from "./btgTokenStore.ts";
import {
  createConfiguredBillingExternalRefsStore,
  type BillingExternalRefsStore,
} from "../../db/billingExternalRefsRepository.ts";

export type BtgPaymentLinkErrorCode =
  | "BTG_LINK_DISABLED"
  | "BTG_LINK_APPROVAL_REQUIRED"
  | "BTG_LINK_INVOICE_REQUIRED"
  | "BTG_LINK_AMOUNT_INVALID"
  | "BTG_LINK_ACCOUNT_MISSING"
  | "BTG_LINK_ID_REQUIRED"
  | "BTG_LINK_RESPONSE_INVALID";

export class BtgPaymentLinkError extends Error {
  constructor(readonly code: BtgPaymentLinkErrorCode, message?: string) {
    super(message ? `${code}: ${message}` : code);
    this.name = "BtgPaymentLinkError";
  }
}

// ---------------------------------------------------------------------------
// Tipos do contrato (§5)
// ---------------------------------------------------------------------------

export type PaymentLinkMethod = "BANKSLIP" | "IMMEDIATE_QRCODE";
export type PaymentLinkType = "SINGLE" | "MULTIPLE";

export interface CreatePaymentLinkInput {
  readonly invoiceId: string;
  readonly name: string;
  readonly amount: number;
  readonly paymentMethods: PaymentLinkMethod[];
  readonly type: PaymentLinkType;
  readonly description?: string;
  readonly schedule?: { startAt?: string; endAt?: string };
  readonly approval: BtgWriteApproval;
  readonly idempotencyKey?: string;
}

export interface PaymentLinkResult {
  /** contrato §5.1: grafia literal 'paymentLnkId'. */
  readonly paymentLnkId: string;
  readonly status: string;
  readonly linkUrl: string | null;
}

export interface ListPaymentLinksInput {
  readonly pageSize: number;
  readonly pageNumber: number;
  readonly status?: string;
  readonly type?: PaymentLinkType;
  readonly name?: string;
  readonly minCreatedAt?: string;
  readonly maxCreatedAt?: string;
  readonly minAmount?: number;
  readonly maxAmount?: number;
}

export interface UpdatePaymentLinkInput {
  readonly paymentLinkId: string;
  readonly name?: string;
  readonly amount?: number;
  readonly description?: string;
  readonly paymentMethods?: PaymentLinkMethod[];
  readonly schedule?: { startAt?: string; endAt?: string };
  readonly approval: BtgWriteApproval;
  readonly idempotencyKey?: string;
}

export interface CancelPaymentLinkInput {
  readonly paymentLinkId: string;
  readonly approval: BtgWriteApproval;
  readonly idempotencyKey?: string;
}

export interface BtgPaymentLinkService {
  createPaymentLink(input: CreatePaymentLinkInput): Promise<PaymentLinkResult>;
  listPaymentLinks(input: ListPaymentLinksInput): Promise<PaymentLinkResult[]>;
  updatePaymentLink(input: UpdatePaymentLinkInput): Promise<PaymentLinkResult>;
  /** DELETE → 204. true se cancelado. */
  cancelPaymentLink(input: CancelPaymentLinkInput): Promise<boolean>;
}

export interface BtgPaymentLinkServiceDeps {
  readonly config?: BtgConfig;
  readonly apiClient?: BtgApiClient;
  readonly refsStore?: BillingExternalRefsStore;
  readonly fetchImpl?: typeof fetch;
  readonly tenantId: string;
  readonly environment?: BtgEnvironment;
}

const asString = (value: unknown): string => (value === null || value === undefined ? "" : String(value));
const asOptionalString = (value: unknown): string | null => {
  const text = asString(value).trim();
  return text.length > 0 ? text : null;
};
const asOptionalNumber = (value: unknown): number | null => {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
};
const sanitizeLinkId = (value: unknown): string =>
  asString(value).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64);

export const createBtgPaymentLinkService = (deps: BtgPaymentLinkServiceDeps): BtgPaymentLinkService => {
  const config = deps.config ?? loadBtgConfig();
  const refsStore = deps.refsStore ?? createConfiguredBillingExternalRefsStore();
  // Eixo único de verdade: environment de persistência segue config.mode quando
  // não há override explícito (deps.environment, usado em teste). Assim refs
  // persistidas em produção são resolvidas em produção; sandbox/prod não se cruzam.
  const environment: BtgEnvironment =
    (deps.environment ?? config.mode) === "production" ? "production" : "sandbox";
  const apiClient =
    deps.apiClient ??
    createBtgApiClient({ config, fetchImpl: deps.fetchImpl, tenantId: deps.tenantId, environment });

  const ensureLinkWriteAllowed = (approval: BtgWriteApproval | undefined): void => {
    if (!config.paymentLinkEnabled) {
      throw new BtgPaymentLinkError("BTG_LINK_DISABLED", "BTG_PAYMENT_LINK_ENABLED must be 'true'");
    }
    if (!approval || approval.approved !== true || !asString(approval.approvalRequestId).trim()) {
      throw new BtgPaymentLinkError("BTG_LINK_APPROVAL_REQUIRED", "an approved BtgWriteApproval is required");
    }
  };

  /** Path /{companyId}/banking/payment-link[/{id}] (contrato §5). */
  const linkPath = (id?: string): string =>
    id
      ? `${apiClient.companyId}/banking/payment-link/${id}`
      : `${apiClient.companyId}/banking/payment-link`;

  const normalize = (data: Record<string, unknown> | null | undefined): PaymentLinkResult => {
    const paymentLnkId = asString(data?.paymentLnkId).trim();
    if (!paymentLnkId) {
      throw new BtgPaymentLinkError("BTG_LINK_RESPONSE_INVALID", "missing paymentLnkId in response");
    }
    return {
      paymentLnkId,
      status: asString(data?.status) || "unknown",
      linkUrl: asOptionalString(data?.linkUrl),
    };
  };

  return {
    async createPaymentLink(input) {
      ensureLinkWriteAllowed(input.approval);
      const invoiceId = asString(input.invoiceId).trim();
      if (!invoiceId) throw new BtgPaymentLinkError("BTG_LINK_INVOICE_REQUIRED", "invoiceId is required");
      const amount = asOptionalNumber(input.amount);
      if (amount === null || amount <= 0) {
        throw new BtgPaymentLinkError("BTG_LINK_AMOUNT_INVALID", "amount must be a positive number");
      }
      const number = config.paymentLinkAccountNumber.trim();
      const branch = config.paymentLinkAccountBranch.trim();
      if (!number || !branch) {
        throw new BtgPaymentLinkError("BTG_LINK_ACCOUNT_MISSING", "BTG_PAYMENT_LINK_ACCOUNT_NUMBER/BRANCH required");
      }

      // Payload EXATO do contrato §5.1 (CreatePaymentLinkRequest). account vem da
      // config. NÃO inventa campos de vencimento/payer.
      const body: Record<string, unknown> = {
        name: String(input.name).slice(0, 140),
        amount,
        account: { number, branch },
        paymentMethods: input.paymentMethods,
        type: input.type,
      };
      if (input.description) body.description = String(input.description).slice(0, 280);
      if (input.schedule && (input.schedule.startAt || input.schedule.endAt)) {
        body.schedule = {
          ...(input.schedule.startAt ? { startAt: input.schedule.startAt } : {}),
          ...(input.schedule.endAt ? { endAt: input.schedule.endAt } : {}),
        };
      }

      const { data } = await apiClient.request<Record<string, unknown>>({
        method: "POST",
        path: linkPath(),
        body,
        write: true,
        idempotencyKey: input.idempotencyKey ?? `btg-link-${invoiceId}`,
      });
      const result = normalize(data);

      // Ref SÓ após sucesso. NÃO marca paid — link criado != pagamento.
      await refsStore.upsertRef({
        provider: "btg",
        environment,
        internalType: "billing_invoice",
        internalId: invoiceId,
        externalObjectType: "invoice",
        externalObjectId: result.paymentLnkId,
      });
      return result;
    },

    async listPaymentLinks(input) {
      const { data } = await apiClient.request<unknown>({
        method: "GET",
        path: linkPath(),
        query: {
          pageSize: input.pageSize,
          pageNumber: input.pageNumber,
          status: input.status,
          type: input.type,
          name: input.name,
          minCreatedAt: input.minCreatedAt,
          maxCreatedAt: input.maxCreatedAt,
          minAmount: input.minAmount,
          maxAmount: input.maxAmount,
        },
        write: false,
      });
      // Resposta é array (contrato §5.2) ou { data: [...] } — aceita ambos.
      const rows: Record<string, unknown>[] = Array.isArray(data)
        ? (data as Record<string, unknown>[])
        : Array.isArray((data as { data?: unknown[] })?.data)
          ? ((data as { data: unknown[] }).data as Record<string, unknown>[])
          : [];
      return rows
        .map((row) => ({
          paymentLnkId: asString(row?.paymentLnkId).trim(),
          status: asString(row?.status) || "unknown",
          linkUrl: asOptionalString(row?.linkUrl),
        }))
        .filter((r) => r.paymentLnkId.length > 0);
    },

    async updatePaymentLink(input) {
      ensureLinkWriteAllowed(input.approval);
      const id = sanitizeLinkId(input.paymentLinkId);
      if (!id) throw new BtgPaymentLinkError("BTG_LINK_ID_REQUIRED", "paymentLinkId is required");
      const body: Record<string, unknown> = {};
      if (input.name !== undefined) body.name = String(input.name).slice(0, 140);
      if (input.amount !== undefined) {
        const amount = asOptionalNumber(input.amount);
        if (amount === null || amount <= 0) {
          throw new BtgPaymentLinkError("BTG_LINK_AMOUNT_INVALID", "amount must be a positive number");
        }
        body.amount = amount;
      }
      if (input.description !== undefined) body.description = String(input.description).slice(0, 280);
      if (input.paymentMethods !== undefined) body.paymentMethods = input.paymentMethods;
      if (input.schedule && (input.schedule.startAt || input.schedule.endAt)) {
        body.schedule = {
          ...(input.schedule.startAt ? { startAt: input.schedule.startAt } : {}),
          ...(input.schedule.endAt ? { endAt: input.schedule.endAt } : {}),
        };
      }
      const { data } = await apiClient.request<Record<string, unknown>>({
        method: "PUT",
        path: linkPath(id),
        body,
        write: true,
        idempotencyKey: input.idempotencyKey,
      });
      return normalize(data);
    },

    async cancelPaymentLink(input) {
      ensureLinkWriteAllowed(input.approval);
      const id = sanitizeLinkId(input.paymentLinkId);
      if (!id) throw new BtgPaymentLinkError("BTG_LINK_ID_REQUIRED", "paymentLinkId is required");
      const { status } = await apiClient.request<unknown>({
        method: "DELETE",
        path: linkPath(id),
        write: true,
        idempotencyKey: input.idempotencyKey,
      });
      return status === 204;
    },
  };
};
