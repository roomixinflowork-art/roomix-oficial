// Roomix Billing & Payments Production Delivery (006) — Incremento I7. Domínio A.
//
// Container do CONSOLE de billing: organiza as 3 seções (Dashboard / Faturas /
// Providers) num único ponto de montagem para o App.tsx. Auto-contido: gerencia a
// aba ativa internamente (com aba inicial e callback opcionais para integrar à
// navegação do Console). NÃO toca App.tsx.
//
// O RBAC SUPER_ADMIN_ROOMIX é garantido no SERVIDOR (todas as rotas Console
// exigem-no). Este container não reimplementa RBAC; se uma rota responder 401/403,
// cada seção exibe o estado "Acesso restrito" sanitizado. Domínio A only.

import React, { useState } from "react";
import { Banknote, FileText, PlugZap } from "lucide-react";
import { BillingDashboard } from "./BillingDashboard";
import { BillingInvoices } from "./BillingInvoices";
import { BillingProviders } from "./BillingProviders";

export type BillingConsoleTab = "dashboard" | "invoices" | "providers";

export interface BillingConsoleProps {
  /** Aba inicial. Default: "dashboard". */
  initialTab?: BillingConsoleTab;
  /** Notificado quando o usuário troca de aba (para sincronizar com a navegação do Console). */
  onTabChange?: (tab: BillingConsoleTab) => void;
  /** Toast do app (mesmo contrato dos painéis Console existentes). Opcional. */
  showToast?: (message: string, type?: "success" | "error" | "info" | "warning") => void;
}

const TABS: ReadonlyArray<{
  id: BillingConsoleTab;
  label: string;
  icon: React.ComponentType<{ size?: number; className?: string }>;
}> = [
  { id: "dashboard", label: "Painel", icon: Banknote },
  { id: "invoices", label: "Faturas", icon: FileText },
  { id: "providers", label: "Providers", icon: PlugZap },
];

export const BillingConsole = ({
  initialTab = "dashboard",
  onTabChange,
  showToast,
}: BillingConsoleProps) => {
  const [tab, setTab] = useState<BillingConsoleTab>(initialTab);

  const selectTab = (next: BillingConsoleTab) => {
    setTab(next);
    onTabChange?.(next);
  };

  return (
    <div className="h-full min-h-0 flex flex-col bg-surface-muted/20 text-text-main overflow-hidden">
      <nav className="bg-white border-b border-border-subtle px-6 pt-4">
        <div className="flex items-center gap-1">
          {TABS.map(({ id, label, icon: Icon }) => {
            const active = tab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => selectTab(id)}
                className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-t-xl text-[10px] font-black uppercase tracking-widest border-b-2 transition-colors ${
                  active
                    ? "border-text-main text-text-main"
                    : "border-transparent text-text-muted hover:text-text-main"
                }`}
                aria-current={active ? "page" : undefined}
              >
                <Icon size={14} />
                {label}
              </button>
            );
          })}
        </div>
      </nav>

      <div className="flex-1 min-h-0 overflow-auto custom-scrollbar">
        {tab === "dashboard" && <BillingDashboard showToast={showToast} />}
        {tab === "invoices" && <BillingInvoices showToast={showToast} />}
        {tab === "providers" && <BillingProviders showToast={showToast} />}
      </div>
    </div>
  );
};

export default BillingConsole;
