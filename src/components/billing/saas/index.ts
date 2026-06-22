// Roomix Billing & Payments Production Delivery (006) — Incremento I8. Domínio A.
//
// Barrel da ÁREA DE PLANO/FATURAS do CLIENTE (SaaS), tenant-scoped. Re-exporta os
// componentes + o container <BillingPlanPage> pronto para montar no App.tsx (a
// FIAÇÃO é etapa separada; este barrel NÃO toca App.tsx).
//
// PONTO DE MONTAGEM SUGERIDO (App.tsx, área do CLIENTE — aba "Plano"/"Cobrança"):
//
//   import { BillingPlanPage } from "./components/billing/saas";
//   ...
//   <BillingPlanPage onRequestPlanChange={() => openCommercialRequest("plan")} />
//
// Não requer props de auth/tenant: a sessão (cookie httpOnly) define req.security no
// servidor e TODA rota é tenant-scoped. `onRequestPlanChange` (opcional) liga ao
// fluxo comercial existente (mudança de plano NUNCA é mutação direta no cliente).

export { BillingPlanPage } from "./BillingPlanPage";
export type { BillingPlanPageProps } from "./BillingPlanPage";

export { PlanArea } from "./PlanArea";
export type { PlanAreaProps } from "./PlanArea";

export { InvoicesArea } from "./InvoicesArea";
export type { InvoicesAreaProps } from "./InvoicesArea";

export { PaymentActions } from "./PaymentActions";
export type { PaymentActionsProps } from "./PaymentActions";

export { billingSaasApi, BillingSaasApiError, AWAITING_BTG_ENABLEMENT } from "./billingSaasApi";
export type {
  SaasBillingSummary,
  SaasSubscriptionView,
  SaasInvoiceListItem,
  SaasInvoiceDetail,
  SaasInvoiceLineView,
  SaasExternalRefView,
  SaasInvoiceStatus,
  SaasBillingCycle,
  SaasListInvoicesResult,
  SaasCheckoutResult,
  SaasPixCharge,
  SaasPaymentLink,
  ListInvoicesQuery,
} from "./billingSaasApi";

export {
  formatCurrencyBRL,
  formatDate,
  invoiceStatusLabel,
  invoiceStatusTone,
  subscriptionStatusLabel,
  subscriptionStatusTone,
  billingCycleLabel,
  billingErrorMessage,
} from "./billingSaasFormat";
