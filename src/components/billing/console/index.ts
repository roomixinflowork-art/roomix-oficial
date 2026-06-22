// Roomix Billing & Payments Production Delivery (006) — Incremento I7. Domínio A.
//
// Ponto de montagem ÚNICO do CONSOLE de billing (painel interno SUPER_ADMIN_ROOMIX).
// Re-exporta os componentes e expõe um container `BillingConsole` com as 3 abas
// (Dashboard / Faturas / Providers) já organizadas, pronto para o App.tsx montar
// num único ponto. NÃO toca o App.tsx (a fiação é etapa separada).
//
// Domínio A only. Sem segredo no front (ver billingConsoleApi / componentes).

export { BillingConsole, default } from "./BillingConsoleContainer";
export type { BillingConsoleProps, BillingConsoleTab } from "./BillingConsoleContainer";

export { BillingDashboard } from "./BillingDashboard";
export type { BillingDashboardProps } from "./BillingDashboard";

export { BillingInvoices } from "./BillingInvoices";
export type { BillingInvoicesProps } from "./BillingInvoices";

export { BillingProviders } from "./BillingProviders";
export type { BillingProvidersProps } from "./BillingProviders";

export { billingConsoleApi, BillingConsoleApiError } from "./billingConsoleApi";
export type {
  BillingConsoleApi,
  BillingSummaryView,
  InvoiceListItemView,
  InvoiceDetailView,
  OperationView,
  DivergenceView,
  StripeStatusView,
  BtgStatusView,
} from "./billingConsoleApi";
