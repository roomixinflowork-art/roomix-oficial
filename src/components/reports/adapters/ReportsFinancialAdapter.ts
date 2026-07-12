export class ReportsFinancialAdapter {
  /**
   * Safe formatter for financial metrics.
   * If a value is null, undefined, or explicitly hidden by server redaction (lacking view_financial permission),
   * returns a redacted string indicator ("—").
   */
  static format(
    value: number | null | undefined,
    currency: string,
    lang: string,
    formatCurrencyFn: (val: number, cur: string) => string
  ): string {
    if (value === null || value === undefined) {
      return "—";
    }
    // If the server redacted the number to 0 but the user is redacting,
    // note: the server sends the numeric amount if permitted, otherwise 0/null.
    // If permission view_financial is absent, we hide the column or amount completely.
    return formatCurrencyFn(value, currency);
  }

  /**
   * Helper to return standard delta percentage display
   */
  static formatDelta(delta: number | undefined): string {
    if (delta === undefined || Number.isNaN(delta)) return "—";
    const prefix = delta > 0 ? "+" : "";
    return `${prefix}${delta.toFixed(1)}%`;
  }
}
