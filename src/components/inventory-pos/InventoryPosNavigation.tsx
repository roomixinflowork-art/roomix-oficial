import React from "react";
import { Lock } from "lucide-react";
import type { InventoryPosTab, InventoryTabDefinition } from "./types";

type Props = {
  tabs: InventoryTabDefinition[];
  active: InventoryPosTab;
  onChange: (tab: InventoryPosTab) => void;
};

export const InventoryPosNavigation: React.FC<Props> = ({ tabs, active, onChange }) => (
  <nav className="border-b border-border-subtle bg-white px-4 lg:px-7" aria-label="Seções do Inventário e POS">
    <div className="flex min-w-max items-center gap-1 overflow-x-auto custom-scrollbar">
      {tabs.map((tab) => {
        const selected = active === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            onClick={() => !tab.locked && onChange(tab.id)}
            disabled={tab.locked}
            title={tab.locked ? tab.lockLabel || "Sem permissão para esta seção" : undefined}
            aria-current={selected ? "page" : undefined}
            className={`relative flex h-14 items-center gap-2.5 px-4 text-[11px] font-bold transition-colors ${
              selected ? "text-blue-600" : tab.locked ? "cursor-not-allowed text-text-muted/45" : "text-text-muted hover:text-text-main"
            }`}
          >
            <tab.icon size={17} strokeWidth={selected ? 2.4 : 2} />
            <span>{tab.label}</span>
            {tab.locked && <Lock size={12} />}
            {selected && <span className="absolute inset-x-3 bottom-0 h-[3px] rounded-t bg-blue-600" />}
          </button>
        );
      })}
    </div>
  </nav>
);
