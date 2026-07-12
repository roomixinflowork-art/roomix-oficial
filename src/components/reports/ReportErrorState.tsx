import React from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";

interface ReportErrorStateProps {
  title?: string;
  description?: string;
  onRetry?: () => void;
}

export const ReportErrorState: React.FC<ReportErrorStateProps> = ({
  title = "Erro ao carregar o relatório",
  description = "Não foi possível recuperar os dados do servidor. Por favor, verifique a sua conexão e tente novamente.",
  onRetry,
}) => {
  return (
    <div className="flex min-h-52 flex-col items-center justify-center space-y-3 rounded-2xl border border-red-200 bg-red-50/45 p-8 text-center">
      <div className="w-12 h-12 rounded-full bg-state-unpaid/10 flex items-center justify-center text-state-unpaid">
        <AlertTriangle size={24} />
      </div>
      <p className="text-[14px] font-extrabold text-text-main">
        {title}
      </p>
      <p className="max-w-sm text-[11px] font-medium leading-relaxed text-text-muted">
        {description}
      </p>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="mt-3 flex h-9 items-center gap-2 rounded-xl bg-text-main px-4 text-[10px] font-extrabold text-white transition-opacity hover:opacity-90"
        >
          <RefreshCw size={12} />
          Tentar novamente
        </button>
      )}
    </div>
  );
};
export default ReportErrorState;
