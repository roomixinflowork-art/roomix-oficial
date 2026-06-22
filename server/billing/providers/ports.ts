// Billing & Payments Core Foundation (Fase A) — Domínio A (assinatura Roomix).
//
// PORTAS (interfaces) dos provedores de cobrança da ASSINATURA Roomix. São o
// "seam" mínimo para integrar Stripe (cartão) e BTG (Pix) nas Fases B–D, SEM
// adicionar complexidade agora. NENHUMA implementação real, NENHUMA credencial,
// NENHUMA chamada de rede nesta fase. Toda comunicação real com provedor será
// no backend (constituição Art. II).
//
// Estas portas pertencem exclusivamente ao Domínio A. NUNCA devem ser
// implementadas pelos gateways dos hotéis (Mercado Pago / Infinite Pay = Domínio B).

import type { PaymentEvidence } from "../invoiceState.ts";

export type BillingProviderId = "manual" | "stripe" | "btg";

export interface ProviderConnectionStatus {
  provider: BillingProviderId;
  connected: boolean;
  mode: "manual" | "sandbox" | "production";
  detail?: string;
}

/** Leitura de assinatura no provedor externo (Fase B). */
export interface SubscriptionProvider {
  readonly id: BillingProviderId;
  status(): Promise<ProviderConnectionStatus>;
  /** Lê o estado de uma assinatura externa. Não muta nada. */
  getSubscription(externalId: string): Promise<{ externalId: string; status: string } | null>;
}

/** Emissão/leitura de fatura no provedor externo (Fases B–C). */
export interface InvoiceProvider {
  readonly id: BillingProviderId;
  status(): Promise<ProviderConnectionStatus>;
  /** Lê uma fatura externa. Não muta nada. */
  getInvoice(externalReference: string): Promise<{ externalReference: string; status: string } | null>;
}

/**
 * Sink IDEMPOTENTE de eventos de pagamento do Domínio A (webhooks Stripe/BTG).
 * A implementação real (Fase B+) deve deduplicar por id de evento e só então
 * produzir uma `PaymentEvidence` para a máquina de estados de fatura.
 */
export interface PaymentEventSink {
  readonly id: BillingProviderId;
  /** Ingestão idempotente. Retorna a evidência derivada, ou null se já processado/irrelevante. */
  ingest(event: { id: string; type: string; payload: unknown }): Promise<PaymentEvidence | null>;
}

export interface BillingProvider extends SubscriptionProvider, InvoiceProvider, PaymentEventSink {}
