// Roomix Billing & Payments Production Delivery (006) — Incremento I3.
// BTG Pactual — Domínio A (assinatura Roomix). GREENFIELD.
//
// CAPABILITY-DETECTION (§10): este módulo declara o DOMÍNIO REAL das capacidades
// de cobrança BTG (Pix dinâmico / link de pagamento / webhook / conciliação /
// Pix Automático) — tipos, estados e referências PRONTOS — mas NÃO inventa
// endpoint/payload/assinatura. Enquanto não houver doc/sandbox oficial do BTG +
// flag de capacidade ligada, os métodos do provider LANÇAM
// BtgCapabilityUnavailableError('awaiting_btg_enablement'); NUNCA montam um
// request a um endpoint inventado.
//
// O OAuth (btgOAuth.ts) é STANDARDS-BASED e portanto NÃO é capability-detection:
// seu status é 'standards_ready'.
//
// Domínio A apenas — NUNCA toca Domínio B.

/**
 * Estado de uma capacidade BTG reportado por status():
 *   • standards_ready — protocolo padrão pronto (OAuth) quando configurado.
 *   • gated_real — IMPLEMENTAÇÃO REAL contra o contrato oficial, porém GATED por
 *     config (disabled até credenciais + flags + aprovação). É o estado de Pix
 *     dinâmico / payment-link / webhook / conciliação após a entrega real.
 *   • awaiting_btg_enablement — domínio/tipos prontos, SEM endpoint oficial ainda
 *     (ex.: pix automático). Os adaptadores LANÇAM em vez de montar request.
 *   • disabled — BTG off / config incompleta.
 */
export type BtgCapabilityState =
  | "standards_ready"
  | "gated_real"
  | "awaiting_btg_enablement"
  | "disabled";

/** Razão padrão para capacidades que aguardam habilitação oficial do BTG. */
export const AWAITING_BTG_ENABLEMENT = "awaiting_btg_enablement" as const;
export type AwaitingBtgEnablement = typeof AWAITING_BTG_ENABLEMENT;

/**
 * Lançada por qualquer adaptador de capacidade BTG ainda não habilitado (Pix/
 * link/webhook/conciliação/Pix Automático). Sinaliza capability-detection — NÃO
 * é uma falha de rede e NUNCA acompanha um request a endpoint inventado.
 */
export class BtgCapabilityUnavailableError extends Error {
  readonly reason: AwaitingBtgEnablement = AWAITING_BTG_ENABLEMENT;
  constructor(
    /** Nome da capacidade indisponível (ex.: 'pix_dynamic', 'payment_link'). */
    readonly capability: string,
    message?: string,
  ) {
    super(
      message
        ? `${AWAITING_BTG_ENABLEMENT}: ${capability}: ${message}`
        : `${AWAITING_BTG_ENABLEMENT}: ${capability} (no official BTG endpoint/doc yet)`,
    );
    this.name = "BtgCapabilityUnavailableError";
  }
}

/**
 * Lançada por um método de PORTA ABSTRATA do provider cuja capacidade já é REAL
 * (gated_real), mas que deve ser exercida via SERVIÇO DEDICADO (que carrega
 * tenant/approval/gates). NÃO é capability-detection (a capacidade existe) e NÃO
 * acompanha request a endpoint inventado — apenas direciona ao serviço correto.
 */
export class BtgCapabilityRoutedError extends Error {
  readonly reason = "use_dedicated_service" as const;
  constructor(
    readonly capability: string,
    message?: string,
  ) {
    super(message ? `use_dedicated_service: ${capability}: ${message}` : `use_dedicated_service: ${capability}`);
    this.name = "BtgCapabilityRoutedError";
  }
}

// ---------------------------------------------------------------------------
// Tipos de domínio REAIS (prontos para ligar quando a doc/endpoint chegar)
// ---------------------------------------------------------------------------

/** Moeda — Domínio A opera em BRL para cobranças BTG. */
export type BtgCurrency = "BRL";

/** Estado lógico interno de uma cobrança BTG (Domínio A). */
export type BtgChargeStatus = "pending" | "paid" | "expired" | "canceled" | "unknown";

/** Cobrança Pix dinâmica (estrutura real; sem campos inventados de endpoint). */
export interface PixCharge {
  /** id interno (Domínio A) da fatura/cobrança que origina o Pix. */
  readonly internalChargeId: string;
  readonly amountCents: number;
  readonly currency: BtgCurrency;
  /** descrição curta sanitizada (sem PII obrigatória). */
  readonly description?: string;
  /** expiração desejada (ISO), quando aplicável. */
  readonly expiresAt?: string;
}

/** Link de pagamento (estrutura real). */
export interface PaymentLink {
  readonly internalChargeId: string;
  readonly amountCents: number;
  readonly currency: BtgCurrency;
  readonly description?: string;
  readonly expiresAt?: string;
}

/** Referência externa de uma cobrança BTG, mapeada via billing_external_refs (provider 'btg'). */
export interface BtgChargeRef {
  /** id no provedor BTG (preenchido só quando a capacidade estiver habilitada). */
  readonly externalChargeId: string;
  readonly status: BtgChargeStatus;
  /** payload do QR Pix / copia-e-cola — só preenchido quando habilitado. */
  readonly pixCopyPaste?: string;
  /** URL do link de pagamento — só preenchido quando habilitado. */
  readonly paymentUrl?: string;
}

/** Snapshot de conciliação (estrutura real; o motor só liga quando habilitado). */
export interface BtgReconciliationInput {
  readonly internalChargeId: string;
}

export interface BtgReconciliationResult {
  readonly inSync: boolean;
  readonly divergences: ReadonlyArray<{ kind: string; detail: string }>;
}

/** Capacidades reportadas por status() — sem segredo, sem token. */
export interface BtgCapabilitiesStatus {
  readonly oauth: BtgCapabilityState;
  readonly pix_dynamic: BtgCapabilityState;
  readonly payment_link: BtgCapabilityState;
  readonly webhook: BtgCapabilityState;
  readonly reconciliation: BtgCapabilityState;
  readonly pix_automatic: BtgCapabilityState;
}
