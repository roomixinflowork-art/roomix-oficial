// Roomix Billing & Payments Production Delivery (006) — Incremento I3.
// BTG Pactual — Domínio A (assinatura Roomix). GREENFIELD.
//
// Provider BTG (id 'btg') implementando as portas relevantes (providers/ports.ts)
// + as capacidades de cobrança em CAPABILITY-DETECTION (§10).
//
//   • status() reflete a config OAuth (standards_ready quando configurado) e
//     reporta as demais capacidades como 'awaiting_btg_enablement' — NUNCA expõe
//     segredo/token.
//   • createPixCharge / createPaymentLink / getCharge / reconcile LANÇAM
//     BtgCapabilityUnavailableError('awaiting_btg_enablement') — domínio/tipos
//     reais prontos, mas SEM montar request a endpoint inventado (zero rede).
//   • getSubscription / getInvoice (portas de leitura) também aguardam
//     habilitação BTG — leitura de cobrança depende de endpoint oficial.
//
// O ÚNICO caminho que efetivamente fala com o BTG hoje é o OAuth standards-based
// (btgOAuth.ts), que é protocolo padrão e config-driven — não capability-detection.
//
// Domínio A apenas — NUNCA toca Domínio B.

import type {
  BillingProviderId,
  InvoiceProvider,
  ProviderConnectionStatus,
  SubscriptionProvider,
} from "../providers/ports.ts";
import { isBtgConfigured, isBtgWriteAllowed, loadBtgConfig, type BtgConfig } from "./btgConfig.ts";
import {
  AWAITING_BTG_ENABLEMENT,
  BtgCapabilityRoutedError,
  BtgCapabilityUnavailableError,
  type BtgCapabilitiesStatus,
  type BtgCapabilityState,
  type BtgChargeRef,
  type BtgReconciliationInput,
  type BtgReconciliationResult,
  type PaymentLink,
  type PixCharge,
} from "./btgCapabilities.ts";

export const BTG_PROVIDER_ID: Extract<BillingProviderId, "btg"> = "btg";

export interface BtgProvider extends SubscriptionProvider, InvoiceProvider {
  readonly id: Extract<BillingProviderId, "btg">;
  status(): Promise<ProviderConnectionStatus>;
  /** Capacidades detalhadas (sem segredo/token) — para a tela Providers do Console. */
  capabilities(): BtgCapabilitiesStatus;
  /** CAPABILITY-DETECTION: LANÇA awaiting_btg_enablement (sem montar request). */
  createPixCharge(input: PixCharge): Promise<BtgChargeRef>;
  /** CAPABILITY-DETECTION: LANÇA awaiting_btg_enablement (sem montar request). */
  createPaymentLink(input: PaymentLink): Promise<BtgChargeRef>;
  /** CAPABILITY-DETECTION: LANÇA awaiting_btg_enablement (sem montar request). */
  getCharge(externalChargeId: string): Promise<BtgChargeRef | null>;
  /** CAPABILITY-DETECTION: LANÇA awaiting_btg_enablement (sem montar request). */
  reconcile(input: BtgReconciliationInput): Promise<BtgReconciliationResult>;
}

export interface BtgProviderDeps {
  readonly config?: BtgConfig;
}

/**
 * Capacidades REAIS contra o contrato oficial (btg-api-contract.md):
 *   • oauth — standards_ready quando a config OAuth está pronta.
 *   • pix_dynamic / payment_link / webhook / reconciliation — IMPLEMENTAÇÃO REAL,
 *     porém GATED ('gated_real') por config (flag específica + writes flag +
 *     aprovação no momento da escrita). Reportam 'disabled' enquanto a config
 *     OAuth não estiver pronta (sem base não há request possível).
 *   • pix_automatic — permanece awaiting_btg_enablement (não documentado no contrato).
 *
 * Este status reflete READINESS, NUNCA segredo. As flags só LIBERAM intenção; a
 * autorização efetiva de cada escrita é revalidada nos serviços (gates + approval).
 */
const computeCapabilities = (config: BtgConfig): BtgCapabilitiesStatus => {
  const configured = isBtgConfigured(config);
  const oauth: BtgCapabilityState = configured ? "standards_ready" : "disabled";
  // Real-but-gated quando a base OAuth está pronta; senão disabled.
  const real: BtgCapabilityState = configured ? "gated_real" : "disabled";
  return {
    oauth,
    pix_dynamic: real,
    payment_link: real,
    webhook: real,
    reconciliation: real,
    // Pix automático segue sem endpoint oficial documentado (§6.4 / contrato).
    pix_automatic: AWAITING_BTG_ENABLEMENT,
  };
};

export const createBtgProvider = (deps: BtgProviderDeps = {}): BtgProvider => {
  const config = deps.config ?? loadBtgConfig();

  const provider: BtgProvider = {
    id: BTG_PROVIDER_ID,

    async status(): Promise<ProviderConnectionStatus> {
      const configured = isBtgConfigured(config);
      return {
        provider: BTG_PROVIDER_ID,
        connected: configured,
        mode: config.mode,
        detail: configured
          ? isBtgWriteAllowed(config)
            ? "btg oauth standards-ready; charge capabilities awaiting_btg_enablement (writes flag on)"
            : "btg oauth standards-ready; charge capabilities awaiting_btg_enablement (read-only)"
          : "btg disabled or oauth config incomplete",
      };
    },

    capabilities(): BtgCapabilitiesStatus {
      return computeCapabilities(config);
    },

    // -- Portas de leitura (providers/ports.ts) ------------------------------
    // Leitura de assinatura/fatura externa no BTG depende de endpoint oficial;
    // capability-detection até a doc chegar.
    async getSubscription(_externalId: string) {
      throw new BtgCapabilityUnavailableError("subscription_read");
    },

    async getInvoice(_externalReference: string) {
      throw new BtgCapabilityUnavailableError("invoice_read");
    },

    // -- Capacidades de cobrança -------------------------------------------
    // As cobranças REAIS (Pix dinâmico / payment-link / conciliação) são entregues
    // pelos SERVIÇOS DEDICADOS (btgPixService / btgPaymentLinkService /
    // btgReconciliation), que carregam o contexto necessário (tenant, approval,
    // gates, fetch injetável). O provider continua sendo o ponto de status/leitura
    // de portas abstratas; estes métodos de porta direcionam ao serviço dedicado
    // em vez de montar um request sem contexto de tenant/aprovação. Exceção:
    // pix automático segue awaiting_btg_enablement (não documentado).
    async createPixCharge(_input: PixCharge): Promise<BtgChargeRef> {
      throw new BtgCapabilityRoutedError("pix_dynamic", "use createBtgPixService.createPixCharge");
    },

    async createPaymentLink(_input: PaymentLink): Promise<BtgChargeRef> {
      throw new BtgCapabilityRoutedError("payment_link", "use createBtgPaymentLinkService.createPaymentLink");
    },

    async getCharge(_externalChargeId: string): Promise<BtgChargeRef | null> {
      throw new BtgCapabilityRoutedError("charge_read", "use createBtgPixService.getPixChargeByTxId");
    },

    async reconcile(_input: BtgReconciliationInput): Promise<BtgReconciliationResult> {
      throw new BtgCapabilityRoutedError("reconciliation", "use createBtgReconciliationService.pollAndReconcile");
    },
  };

  return provider;
};
