import React from "react";
import { Database } from "lucide-react";

interface ReportEmptyStateProps {
  title?: string;
  description?: string;
}

export const ReportEmptyState: React.FC<ReportEmptyStateProps> = ({
  title = "Sem dados para o período",
  description = "Não há registros correspondentes aos filtros selecionados nesta propriedade.",
}) => {
  return (
    <div className="flex min-h-44 flex-col items-center justify-center space-y-3 rounded-2xl border border-dashed border-border-subtle bg-surface-muted/25 p-8 text-center">
      <div className="w-12 h-12 rounded-full bg-surface-muted flex items-center justify-center text-text-muted opacity-60">
        <Database size={24} />
      </div>
      <p className="text-[14px] font-extrabold text-text-main">
        {title}
      </p>
      <p className="max-w-sm text-[11px] font-medium leading-relaxed text-text-muted">
        {description}
      </p>
    </div>
  );
};
export default ReportEmptyState;
