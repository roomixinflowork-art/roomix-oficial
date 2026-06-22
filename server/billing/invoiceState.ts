// Billing & Payments Core Foundation (Fase A) — Domínio A (assinatura Roomix).
//
// Máquina de estados das faturas da ASSINATURA Roomix. Garante (constituição
// Art. III; spec §Regra 7) que uma fatura NUNCA vira "paid" por mera tentativa,
// clique, redirecionamento ou retorno de frontend — só com EVIDÊNCIA válida.
// Pura, sem I/O. Não conhece o Domínio B.

import type { InvoiceStatus } from "./billingMetrics.ts";

export type { InvoiceStatus };

/** Transições permitidas. paid/cancelled/void são terminais nesta fase
 * (reembolso é ação futura, gated por aprovação — não nesta máquina). */
const VALID_TRANSITIONS: Record<InvoiceStatus, ReadonlyArray<InvoiceStatus>> = {
  draft: ["open", "cancelled", "void"],
  open: ["paid", "overdue", "cancelled", "void"],
  overdue: ["paid", "cancelled", "void"],
  paid: [],
  cancelled: [],
  void: [],
};

export class InvalidInvoiceTransitionError extends Error {
  constructor(
    public readonly from: InvoiceStatus,
    public readonly to: InvoiceStatus,
  ) {
    super(`INVOICE_TRANSITION_INVALID: ${from} -> ${to}`);
    this.name = "InvalidInvoiceTransitionError";
  }
}

export class MissingPaymentEvidenceError extends Error {
  constructor(reason: string) {
    super(`INVOICE_PAID_REQUIRES_EVIDENCE: ${reason}`);
    this.name = "MissingPaymentEvidenceError";
  }
}

export const canTransition = (from: InvoiceStatus, to: InvoiceStatus): boolean =>
  VALID_TRANSITIONS[from]?.includes(to) ?? false;

export const assertTransition = (from: InvoiceStatus, to: InvoiceStatus): void => {
  if (!canTransition(from, to)) throw new InvalidInvoiceTransitionError(from, to);
};

/**
 * Evidência ACEITÁVEL de liquidação. Tentativa/checkout/redirect NÃO são tipos
 * válidos — apenas evento confiável de pagamento, conciliação ou baixa manual
 * por superadmin (esta última sempre via aprovação + auditoria).
 */
export type PaymentEvidenceKind = "payment_event" | "reconciliation" | "manual_admin";

export interface PaymentEvidence {
  kind: PaymentEvidenceKind;
  /** Referência rastreável (id do evento, da conciliação, ou da aprovação). */
  reference: string;
  /** ISO — momento da liquidação. */
  settledAt: string;
}

const VALID_EVIDENCE_KINDS: ReadonlySet<PaymentEvidenceKind> = new Set([
  "payment_event",
  "reconciliation",
  "manual_admin",
]);

/** Lança se a evidência for ausente, de tipo inválido, ou incompleta. */
export const assertPaidEvidence = (evidence: PaymentEvidence | null | undefined): void => {
  if (!evidence) throw new MissingPaymentEvidenceError("evidence_missing");
  if (!VALID_EVIDENCE_KINDS.has(evidence.kind)) {
    throw new MissingPaymentEvidenceError(`invalid_kind:${String(evidence.kind)}`);
  }
  if (!evidence.reference || !evidence.reference.trim()) {
    throw new MissingPaymentEvidenceError("reference_missing");
  }
  if (!evidence.settledAt || Number.isNaN(Date.parse(evidence.settledAt))) {
    throw new MissingPaymentEvidenceError("settledAt_invalid");
  }
};

/**
 * Transição segura para "paid": exige transição válida E evidência. Não muta
 * nada (puro) — devolve o próximo estado + o paidAt a persistir pelo chamador.
 */
export const transitionToPaid = (
  from: InvoiceStatus,
  evidence: PaymentEvidence,
): { status: "paid"; paidAt: string } => {
  assertTransition(from, "paid");
  assertPaidEvidence(evidence);
  return { status: "paid", paidAt: evidence.settledAt };
};

export const nextStatesFor = (from: InvoiceStatus): ReadonlyArray<InvoiceStatus> =>
  VALID_TRANSITIONS[from] ?? [];
