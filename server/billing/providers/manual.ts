// Billing & Payments Core Foundation (Fase A) — Domínio A (assinatura Roomix).
//
// Provider MANUAL — representa "nenhum provedor externo conectado". É o estado
// padrão e seguro da Fase A. IMPORTANTE: ele NÃO finge processar pagamento, NÃO
// faz rede, NÃO confirma liquidação e NÃO emite evidência. Qualquer operação que
// dependeria de um provedor real sinaliza que exige ação humana/manual via
// aprovação (constituição Art. III/IV). Assim, sem gateway conectado, todas as
// telas funcionam em leitura e nada vira "paid" sozinho (CA-6).

import type {
  BillingProvider,
  ProviderConnectionStatus,
} from "./ports.ts";

export class ManualBillingProvider implements BillingProvider {
  readonly id = "manual" as const;

  async status(): Promise<ProviderConnectionStatus> {
    return { provider: "manual", connected: false, mode: "manual", detail: "Nenhum provedor externo conectado." };
  }

  // Sem provedor externo: não há assinatura/fatura externa para ler. Devolve null
  // (estado honesto), nunca um objeto inventado.
  async getSubscription(): Promise<null> {
    return null;
  }

  async getInvoice(): Promise<null> {
    return null;
  }

  // NUNCA produz evidência de pagamento automaticamente. Sem evento confiável de
  // provedor, não há liquidação — retorna null. A baixa manual só ocorre por
  // ApprovalRequest aprovado (ação 'billing.invoice.mark_paid', deferred na Fase A).
  async ingest(): Promise<null> {
    return null;
  }
}

export const manualBillingProvider = new ManualBillingProvider();
