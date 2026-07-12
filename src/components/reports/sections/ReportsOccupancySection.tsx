import React from "react";
import {
  BedDouble,
  CalendarRange,
  CircleDollarSign,
  Moon,
  Percent,
  TrendingUp,
} from "lucide-react";
import { ReportEmptyState } from "../ReportEmptyState";
import { ReportKpiCard } from "../ReportKpiCard";
import { ReportSectionCard } from "../ReportSectionCard";
import { ReportSkeleton } from "../ReportSkeleton";
import { ReportsFinancialAdapter } from "../adapters/ReportsFinancialAdapter";
import { KpiCardData } from "../types";

interface ReportsOccupancySectionProps {
  data: any;
  loading: boolean;
  filters: any;
  currency: string;
  lang: string;
  formatCurrencyFn: (value: number, currency: string) => string;
  canViewFinancial: boolean;
}

const formatDate = (value?: string | null) => {
  if (!value) return "—";
  const date = new Date(`${value}T00:00:00`);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString("pt-BR", { day: "2-digit", month: "short" });
};

const ForecastCard = ({ days, value }: { days: number; value: number }) => {
  const safeValue = Math.max(0, Math.min(100, Number(value || 0)));
  const tone = safeValue >= 80 ? "bg-emerald-500" : safeValue >= 50 ? "bg-text-vibrant" : "bg-amber-500";
  return (
    <div className="min-w-0 rounded-[18px] border border-border-subtle bg-white p-4 shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[11px] font-bold text-text-muted">Ocupação confirmada</p>
          <p className="mt-1 text-[10px] font-semibold text-text-muted">Próximos {days} dias</p>
        </div>
        <CalendarRange size={17} className="text-text-vibrant" />
      </div>
      <p className="mt-4 text-[22px] font-black leading-none text-text-main tabular-nums">{safeValue.toFixed(1)}%</p>
      <div className="mt-3 h-2 overflow-hidden rounded-full bg-surface-muted"><div className={`h-full rounded-full ${tone}`} style={{ width: `${safeValue}%` }} /></div>
    </div>
  );
};

export const ReportsOccupancySection: React.FC<ReportsOccupancySectionProps> = ({
  data,
  loading,
  currency,
  lang,
  formatCurrencyFn,
  canViewFinancial,
}) => {
  if (loading) return <ReportSkeleton table />;
  if (!data) return <ReportEmptyState title="Sem dados de ocupação" description="Não há informações de ocupação disponíveis para o período selecionado." />;

  const totals = data.totals || {};
  const forecast = data.forecast || {};
  const dailyBreakdown = Array.isArray(data.dailyBreakdown) ? data.dailyBreakdown : [];
  const categoryOccupancy = Array.isArray(data.categoryOccupancy) ? data.categoryOccupancy : [];
  const money = (value: number) => ReportsFinancialAdapter.format(value, currency, lang, formatCurrencyFn);
  const cards: KpiCardData[] = [
    { id: "occupancyRate", label: "Ocupação média", value: `${Number(totals.occupancyRate || 0).toFixed(1)}%`, tooltipKey: "occupancyRate", icon: Percent, accentClass: "text-text-vibrant", prominence: "primary" },
    { id: "roomNightsSold", label: "Diárias vendidas", value: totals.roomNightsSold || 0, tooltipKey: "roomNightsSold", icon: Moon, accentClass: "text-purple-600", prominence: "primary" },
    { id: "roomNightsAvailable", label: "Diárias disponíveis", value: totals.roomNightsAvailable || 0, tooltipKey: "roomNightsAvailable", icon: BedDouble },
    ...(canViewFinancial ? [
      { id: "occupancyAdr", label: "ADR", value: money(totals.adr), tooltipKey: "adr", icon: CircleDollarSign, accentClass: "text-state-inhouse" },
      { id: "occupancyRevpar", label: "RevPAR", value: money(totals.revpar), tooltipKey: "revpar", icon: TrendingUp, accentClass: "text-text-vibrant" },
    ] as KpiCardData[] : []),
  ];

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4 2xl:grid-cols-5">
        {cards.map((card) => <ReportKpiCard key={card.id} card={card} />)}
      </div>

      <div className="grid grid-cols-3 gap-3">
        <ForecastCard days={7} value={forecast.forecast7} />
        <ForecastCard days={15} value={forecast.forecast15} />
        <ForecastCard days={30} value={forecast.forecast30} />
      </div>

      <div className="grid min-w-0 gap-5 xl:grid-cols-[minmax(0,1.65fr)_minmax(300px,0.7fr)]">
        <ReportSectionCard title="Ocupação diária" description="Capacidade e ocupação confirmada por dia do período." icon={BedDouble} bodyClassName="p-0 lg:p-0">
          {dailyBreakdown.length === 0 ? <div className="p-6"><ReportEmptyState title="Sem dados diários" /></div> : (
            <div className="max-h-[520px] overflow-auto custom-scrollbar">
              <table className="min-w-[920px] w-full border-collapse text-left">
                <thead className="sticky top-0 z-10 bg-surface-muted text-[10px] font-extrabold text-text-muted shadow-[0_1px_0_var(--color-border-subtle)]">
                  <tr><th className="px-4 py-3">Data</th><th className="px-4 py-3 text-right">Unidades</th><th className="px-4 py-3 text-right">Vendáveis</th><th className="px-4 py-3 text-right">Vendidas</th><th className="px-4 py-3 text-right">Bloqueadas</th><th className="px-4 py-3 text-right">Manutenção</th><th className="px-4 py-3 text-right">Ocupação</th>{canViewFinancial && <th className="px-4 py-3 text-right">ADR</th>}{canViewFinancial && <th className="px-4 py-3 text-right">RevPAR</th>}</tr>
                </thead>
                <tbody className="divide-y divide-border-subtle bg-white text-[11px]">
                  {dailyBreakdown.map((row: any) => (
                    <tr key={row.date} className="hover:bg-blue-50/35">
                      <td className="px-4 py-3.5 font-extrabold text-text-main tabular-nums">{formatDate(row.date)}</td>
                      <td className="px-4 py-3.5 text-right font-semibold text-text-muted tabular-nums">{row.totalUnits}</td>
                      <td className="px-4 py-3.5 text-right font-semibold text-text-muted tabular-nums">{row.availableUnits}</td>
                      <td className="px-4 py-3.5 text-right font-extrabold text-text-main tabular-nums">{row.occupiedUnits}</td>
                      <td className="px-4 py-3.5 text-right font-semibold text-text-muted tabular-nums">{row.blockedUnits}</td>
                      <td className="px-4 py-3.5 text-right font-semibold text-text-muted tabular-nums">{row.oosUnits}</td>
                      <td className="px-4 py-3.5 text-right"><span className={`inline-flex h-6 items-center rounded-full px-2.5 text-[10px] font-extrabold ${Number(row.occupancy) >= 80 ? "bg-emerald-50 text-emerald-700" : Number(row.occupancy) >= 50 ? "bg-blue-50 text-blue-700" : "bg-amber-50 text-amber-700"}`}>{Number(row.occupancy || 0).toFixed(1)}%</span></td>
                      {canViewFinancial && <td className="px-4 py-3.5 text-right font-bold tabular-nums">{money(row.adr)}</td>}
                      {canViewFinancial && <td className="px-4 py-3.5 text-right font-bold tabular-nums">{money(row.revpar)}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </ReportSectionCard>

        <ReportSectionCard title="Desempenho por categoria" description="Diárias e reservas agrupadas por categoria." icon={Moon}>
          {categoryOccupancy.length === 0 ? <ReportEmptyState title="Sem categorias no período" /> : (
            <div className="space-y-4">
              {categoryOccupancy.map((category: any) => {
                const pct = totals.roomNightsSold > 0 ? Math.min(100, (Number(category.roomNightsSold || 0) / totals.roomNightsSold) * 100) : 0;
                return (
                  <div key={category.roomTypeId} className="rounded-xl border border-border-subtle bg-surface-muted/20 p-3.5">
                    <div className="flex items-start justify-between gap-3"><div className="min-w-0"><p className="truncate text-[11px] font-extrabold text-text-main" title={category.roomTypeName}>{category.roomTypeName || "Categoria não informada"}</p><p className="mt-1 text-[10px] font-medium text-text-muted">{category.reservations || 0} reserva(s)</p></div><strong className="shrink-0 text-[11px] text-text-main tabular-nums">{category.roomNightsSold || 0} diárias</strong></div>
                    <div className="mt-3 h-2 overflow-hidden rounded-full bg-surface-muted"><div className="h-full rounded-full bg-text-vibrant" style={{ width: `${pct}%` }} /></div>
                  </div>
                );
              })}
            </div>
          )}
        </ReportSectionCard>
      </div>
    </div>
  );
};

export default ReportsOccupancySection;
