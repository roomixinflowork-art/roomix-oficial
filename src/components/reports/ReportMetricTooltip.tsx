import React, { useState } from "react";
import { HelpCircle } from "lucide-react";

interface ReportMetricTooltipProps {
  metricKey: string;
}

const TOOLTIP_DICTIONARY: Record<string, { title: string; text: string }> = {
  totalReservations: {
    title: "Total de Reservas",
    text: "Quantidade total de reservas no período selecionado, excluindo as removidas.",
  },
  confirmedReservations: {
    title: "Reservas Confirmadas",
    text: "Quantidade de reservas garantidas ou ativas (Confirmadas, Checked-in, In-house, Checked-out).",
  },
  pendingReservations: {
    title: "Reservas Pendentes",
    text: "Reservas criadas mas que ainda dependem de confirmação ou pagamento inicial.",
  },
  cancellations: {
    title: "Cancelamentos",
    text: "Quantidade de reservas com status de Cancelada.",
  },
  noShows: {
    title: "No-Shows",
    text: "Quantidade de reservas com status de No-show (não comparecimento).",
  },
  roomNightsSold: {
    title: "Diárias Vendidas",
    text: "Soma das diárias ocupadas por reservas confirmadas dentro da janela selecionada.",
  },
  roomNightsAvailable: {
    title: "Diárias Disponíveis",
    text: "Capacidade total da propriedade (Quartos ativos × Dias do período). Exclui quartos em manutenção/bloqueados.",
  },
  occupancyRate: {
    title: "Taxa de Ocupação",
    text: "Porcentagem de quartos vendidos em relação ao total de quartos disponíveis para venda.",
  },
  expectedRevenue: {
    title: "Receita Prevista",
    text: "Valor financeiro total esperado para as reservas confirmadas e pendentes (exclui cancelamentos).",
  },
  receivedRevenue: {
    title: "Receita Recebida",
    text: "Soma de todos os valores financeiros efetivamente pagos das reservas.",
  },
  pendingRevenue: {
    title: "Saldo Pendente",
    text: "Valor financeiro previsto que ainda não foi quitado pelas reservas ativas.",
  },
  adr: {
    title: "ADR (Diária Média)",
    text: "Faturamento médio gerado por quarto ocupado. Receita Prevista dividida pelas Diárias Vendidas.",
  },
  revpar: {
    title: "RevPAR",
    text: "Faturamento médio gerado por quarto disponível. Receita Prevista dividida pelas Diárias Disponíveis.",
  },
  averageLengthOfStay: {
    title: "Permanência Média (ALOS)",
    text: "Número médio de noites que os hóspedes passam na propriedade. Diárias vendidas / Reservas confirmadas.",
  },
  averageLeadTime: {
    title: "Antecedência Média",
    text: "Tempo médio (em dias) entre o momento da criação da reserva e a data de check-in.",
  },
  cancellationRate: {
    title: "Taxa de Cancelamento",
    text: "Porcentagem de reservas canceladas em relação ao total acumulado no período.",
  },
  noShowRate: {
    title: "Taxa de No-Show",
    text: "Porcentagem de reservas marcadas como no-show em relação ao total no período.",
  },
};

export const ReportMetricTooltip: React.FC<ReportMetricTooltipProps> = ({ metricKey }) => {
  const [visible, setVisible] = useState(false);
  const def = TOOLTIP_DICTIONARY[metricKey];

  if (!def) return null;

  return (
    <div className="relative inline-flex items-center ml-1 z-10">
      <button
        type="button"
        onMouseEnter={() => setVisible(true)}
        onMouseLeave={() => setVisible(false)}
        onClick={() => setVisible(!visible)}
        className="text-text-muted hover:text-text-main focus:outline-none opacity-50 hover:opacity-100 transition-opacity"
        aria-label={`Explicação sobre ${def.title}`}
      >
        <HelpCircle size={12} />
      </button>
      {visible && (
        <div className="absolute bottom-6 left-1/2 -translate-x-1/2 w-48 p-3 bg-text-main text-white rounded-xl shadow-xl text-[10px] pointer-events-none animate-in fade-in slide-in-from-bottom-1 duration-200">
          <p className="font-black uppercase tracking-wider mb-1 text-white opacity-95">
            {def.title}
          </p>
          <p className="font-medium text-white/80 leading-normal">
            {def.text}
          </p>
        </div>
      )}
    </div>
  );
};
export default ReportMetricTooltip;
