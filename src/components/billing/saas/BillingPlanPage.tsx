// Roomix Billing & Payments Production Delivery (006) — Incremento I8. Domínio A.
//
// Container da ÁREA DE PLANO/FATURAS do CLIENTE (SaaS): organiza Plano (PlanArea)
// + Faturas (InvoicesArea) numa página única, pronta para montar no App.tsx.
//
// Tenant-scoped por desenho: NÃO recebe tenantId; consome rotas que filtram pela
// sessão no servidor (cookie httpOnly -> req.security). NUNCA segredo no front.

import { PlanArea } from "./PlanArea";
import { InvoicesArea } from "./InvoicesArea";

export interface BillingPlanPageProps {
  /** Liga o CTA de mudança de plano ao fluxo comercial existente (opcional). */
  readonly onRequestPlanChange?: () => void;
  /** Locale opcional (default pt-BR). */
  readonly locale?: string;
  /** Quantidade máxima de faturas por página (default 50). */
  readonly invoicesPageSize?: number;
}

export const BillingPlanPage = ({
  onRequestPlanChange,
  locale,
  invoicesPageSize,
}: BillingPlanPageProps) => (
  <div className="mx-auto w-full max-w-4xl space-y-8 px-4 py-6">
    <PlanArea onRequestPlanChange={onRequestPlanChange} locale={locale} />
    <InvoicesArea locale={locale} pageSize={invoicesPageSize} />
  </div>
);

export default BillingPlanPage;
