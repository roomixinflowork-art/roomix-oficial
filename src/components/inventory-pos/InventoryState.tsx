import React from "react";
import { AlertTriangle, Inbox, RefreshCw } from "lucide-react";

export const InventoryLoadingState = () => (
  <div className="space-y-4" aria-label="Carregando inventário">
    <div className="grid grid-cols-4 gap-3">
      {Array.from({ length: 4 }).map((_, index) => <div key={index} className="h-24 animate-pulse rounded-lg bg-surface-muted" />)}
    </div>
    <div className="h-72 animate-pulse rounded-lg bg-surface-muted" />
  </div>
);
export const InventoryEmptyState = ({ title, description, action }: { title: string; description: string; action?: React.ReactNode }) => (
  <div className="flex min-h-[260px] flex-col items-center justify-center px-6 py-12 text-center">
    <span className="flex h-12 w-12 items-center justify-center rounded-lg bg-surface-muted text-text-muted"><Inbox size={22} /></span>
    <h3 className="mt-4 text-[15px] font-extrabold text-text-main">{title}</h3>
    <p className="mt-2 max-w-lg text-[11px] font-medium leading-relaxed text-text-muted">{description}</p>
    {action && <div className="mt-5">{action}</div>}
  </div>
);

export const InventoryErrorState = ({ onRetry }: { onRetry: () => void }) => (
  <div className="flex min-h-[280px] flex-col items-center justify-center rounded-lg border border-red-200 bg-red-50 px-6 text-center text-red-800">
    <AlertTriangle size={24} />
    <h3 className="mt-3 text-[15px] font-extrabold">Não foi possível carregar o Inventário &amp; POS</h3>
    <p className="mt-2 text-[11px] font-medium">Os dados não foram convertidos em valores zerados. Tente novamente.</p>
    <button type="button" onClick={onRetry} className="mt-5 inline-flex h-9 items-center gap-2 rounded-lg bg-red-700 px-4 text-[11px] font-bold text-white">
      <RefreshCw size={14} /> Tentar novamente
    </button>
  </div>
);
