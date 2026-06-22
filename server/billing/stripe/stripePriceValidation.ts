// Stripe Sandbox Controlled Provisioning (Fase B.2) — Domínio A (assinatura Roomix).
//
// Validação PURA do Stripe Price contra os ESPERADOS declarados pelo operador
// (ADR-004, D2). Sem rede, sem efeito colateral: recebe um objeto Price já
// buscado (injetado) e devolve um veredito + notas sanitizadas.
//
// A BUSCA REMOTA do Price NÃO acontece aqui — fica no serviço gated da próxima
// camada (sob as flags de smoke remoto, ADR-005). Esta função é determinística e
// testável offline com fixtures.
//
// Garantias:
//   • Roomix é a fonte de verdade comercial: comparamos o Stripe CONTRA o
//     esperado (decisão humana), nunca o contrário.
//   • Rejeita Price em livemode (livemode === true => 'livemode_rejected').
//   • Price ausente/null => 'missing'.
//   • notes NUNCA contém segredo nem PII — só nomes de campo e valores esperados
//     declarados pelo próprio operador (moeda/centavos/intervalo).
//   • Domínio A apenas. NUNCA referencia o Domínio B.

/** Intervalo de recorrência suportado nesta fase. */
export type StripeBillingInterval = "month" | "year";

/** Veredito da validação de Price (espelha billing_plan_price_map.validation_status). */
export type StripePriceValidationStatus =
  | "valid"
  | "divergent"
  | "missing"
  | "livemode_rejected";

/** Esperados declarados pelo operador (verdade comercial Roomix). */
export interface ExpectedStripePrice {
  /** Código ISO da moeda (ex.: 'brl'); comparação case-insensitive. */
  readonly currency: string;
  /** Valor unitário em centavos (ex.: 9900 = R$ 99,00). */
  readonly unitAmountCents: number;
  /** Intervalo de recorrência esperado. */
  readonly interval: StripeBillingInterval;
}

/**
 * Subconjunto MÍNIMO do objeto Stripe Price relevante à validação. Aceita o
 * shape do SDK (campos opcionais/desconhecidos) sem acoplar à versão exata.
 */
export interface StripePriceLike {
  readonly id?: string | null;
  readonly livemode?: boolean | null;
  readonly currency?: string | null;
  readonly unit_amount?: number | null;
  readonly recurring?: {
    readonly interval?: string | null;
  } | null;
}

export interface StripePriceValidationResult {
  readonly status: StripePriceValidationStatus;
  /** Notas descritivas e SANITIZADAS da divergência (sem PII/segredo). Pode ser vazio. */
  readonly notes: readonly string[];
}

/**
 * Valida um Stripe Price (já buscado) contra os esperados declarados.
 *
 * Regras (ADR-004, D2):
 *   • price ausente/null            -> 'missing'
 *   • price.livemode === true       -> 'livemode_rejected'
 *   • moeda (case-insensitive) +
 *     unit_amount + recurring.interval
 *     batem com o esperado          -> 'valid'
 *   • qualquer divergência          -> 'divergent' (notes descrevem o que difere)
 *
 * Função PURA: não acessa rede, relógio ou ambiente.
 */
export const validateStripePrice = (
  expected: ExpectedStripePrice,
  price: StripePriceLike | null | undefined,
): StripePriceValidationResult => {
  if (price === null || price === undefined) {
    return { status: "missing", notes: ["price not found"] };
  }

  if (price.livemode === true) {
    // Defesa: um Price live JAMAIS é aceito nesta fase sandbox-only.
    return { status: "livemode_rejected", notes: ["price is in livemode; rejected (sandbox-only)"] };
  }

  const notes: string[] = [];

  const expectedCurrency = String(expected.currency ?? "").trim().toLowerCase();
  const actualCurrency = String(price.currency ?? "").trim().toLowerCase();
  if (actualCurrency !== expectedCurrency) {
    notes.push(`currency mismatch: expected '${expectedCurrency}', got '${actualCurrency || "(none)"}'`);
  }

  const actualUnitAmount = typeof price.unit_amount === "number" ? price.unit_amount : null;
  if (actualUnitAmount !== expected.unitAmountCents) {
    notes.push(
      `unit_amount mismatch: expected ${expected.unitAmountCents}, got ${
        actualUnitAmount === null ? "(none)" : actualUnitAmount
      }`,
    );
  }

  const actualInterval = String(price.recurring?.interval ?? "").trim().toLowerCase();
  if (actualInterval !== expected.interval) {
    notes.push(`interval mismatch: expected '${expected.interval}', got '${actualInterval || "(none)"}'`);
  }

  if (notes.length === 0) {
    return { status: "valid", notes: [] };
  }
  return { status: "divergent", notes };
};
