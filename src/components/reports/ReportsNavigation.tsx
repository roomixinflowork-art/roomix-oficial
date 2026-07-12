import React from "react";
import { LockKeyhole, LucideIcon } from "lucide-react";
import { ReportTypeV2 } from "./types";

export interface ReportsNavigationItem {
  id: ReportTypeV2;
  label: string;
  icon: LucideIcon;
  locked?: boolean;
}

interface ReportsNavigationProps {
  items: ReportsNavigationItem[];
  active: ReportTypeV2;
  onChange: (id: ReportTypeV2) => void;
}

export const ReportsNavigation: React.FC<ReportsNavigationProps> = ({ items, active, onChange }) => (
  <nav className="overflow-x-auto border-b border-border-subtle bg-white px-2 custom-scrollbar" aria-label="Seções de relatórios">
    <div className="flex min-w-max items-stretch gap-1">
      {items.map((item) => {
        const Icon = item.icon;
        const selected = item.id === active && !item.locked;
        return (
          <button
            key={item.id}
            type="button"
            disabled={item.locked}
            onClick={() => onChange(item.id)}
            title={item.locked ? "Disponível em um plano superior" : item.label}
            aria-current={selected ? "page" : undefined}
            className={`relative flex h-16 items-center gap-2.5 whitespace-nowrap px-4 text-[11px] font-extrabold transition-colors ${
              selected
                ? "text-text-vibrant"
                : item.locked
                  ? "cursor-not-allowed text-text-muted/55"
                  : "text-text-muted hover:bg-surface-muted/40 hover:text-text-main"
            }`}
          >
            <Icon size={17} strokeWidth={2} />
            <span>{item.label}</span>
            {item.locked && <LockKeyhole size={12} aria-hidden="true" />}
            {selected && <span className="absolute inset-x-3 bottom-0 h-[3px] rounded-t-full bg-text-vibrant" />}
          </button>
        );
      })}
    </div>
  </nav>
);

export default ReportsNavigation;
