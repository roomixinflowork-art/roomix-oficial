import React from "react";
import { BarChart3 } from "lucide-react";

interface ReportsHeaderProps {
  propertyName?: string;
  actions?: React.ReactNode;
}

export const ReportsHeader: React.FC<ReportsHeaderProps> = ({ propertyName, actions }) => (
  <header className="flex min-w-0 flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
    <div className="flex min-w-0 items-center gap-4">
      <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-[18px] bg-text-vibrant text-white shadow-lg shadow-blue-500/15">
        <BarChart3 size={27} strokeWidth={2.1} />
      </span>
      <div className="min-w-0">
        <h1 className="text-[26px] font-black leading-tight text-text-main">Relatórios</h1>
        <p className="mt-1 truncate text-[12px] font-semibold text-text-muted">
          {propertyName ? `${propertyName} · ` : ""}Desempenho e operação da propriedade
        </p>
      </div>
    </div>
    {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
  </header>
);

export default ReportsHeader;
