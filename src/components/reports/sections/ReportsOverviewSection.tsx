import React from "react";
import {
  AlertTriangle,
  CalendarDays,
  CheckCircle2,
  CircleDollarSign,
  Clock3,
  Coins,
  CreditCard,
  Moon,
  Percent,
  ReceiptText,
  TrendingUp,
  XCircle,
} from "lucide-react";
import { OperationalPulsePanel } from "../OperationalPulsePanel";
import { ReportEmptyState } from "../ReportEmptyState";
import { ReportKpiCard } from "../ReportKpiCard";
import { ReportSectionCard } from "../ReportSectionCard";
import { ReportSkeleton } from "../ReportSkeleton";
import { ReportStatusBadge } from "../ReportStatusBadge";
import { ReportsFinancialAdapter } from "../adapters/ReportsFinancialAdapter";
import { ReportSvgChart } from "../components/ReportSvgChart";
import { KpiCardData } from "../types";

interface ReportsOverviewSectionProps {
  data: any;
  loading: boolean;
  filters: any;
  currency: string;
  lang: string;
  formatCurrencyFn: (value: number, currency: string) => string;
  onDrillDown: (section: string) => void;
  canViewFinancial: boolean;
  pulse: any;
  pulseLoading: boolean;
  pulseError?: string | null;
  pulseLocked?: boolean;
}

export const ReportsOverviewSection: React.FC<ReportsOverviewSectionProps> = ({
  data,
  loading,
  filters,
  currency,
  lang,
  formatCurrencyFn,
  onDrillDown,
  canViewFinancial,
  pulse,
  pulseLoading,
  pulseError,
  pulseLocked,
}) => {
  if (loading) return <ReportSkeleton />;
  if (!data) return <ReportEmptyState />;

  const totals = data.totals || {};
  const deltas = data.deltas || {};
  const comparisonLabel = filters.comparison === "previous" ? "período anterior" : filters.comparison === "year" ? "ano anterior" : undefined;
  const stateFor = (delta: number | undefined, inverse = false) => {
    if (!delta) return "neutral" as const;
    if (inverse) return delta < 0 ? "positive" as const : "negative" as const;
    return delta > 0 ? "positive" as const : "negative" as const;
  };
  const money = (value: number) => ReportsFinancialAdapter.format(value, currency, lang, formatCurrencyFn);

  const volumeKpis: KpiCardData[] = [
    { id: "totalReservations", label: "Total de reservas", value: totals.totalReservations ?? 0, comparisonLabel, comparisonDelta: deltas.totalReservationsDelta, comparisonState: stateFor(deltas.totalReservationsDelta), tooltipKey: "totalReservations", icon: CalendarDays, accentClass: "text-text-vibrant", drillDownSection: "reservations", prominence: "primary" },
    { id: "occupancyRate", label: "Ocupação média", value: `${Number(totals.occupancyRate || 0).toFixed(1)}%`, comparisonLabel, comparisonDelta: deltas.occupancyRateDelta, comparisonState: stateFor(deltas.occupancyRateDelta), tooltipKey: "occupancyRate", icon: Percent, accentClass: "text-purple-600", drillDownSection: "occupancy", prominence: "primary" },
    { id: "confirmedReservations", label: "Reservas confirmadas", value: totals.confirmedReservations ?? 0, comparisonLabel, comparisonDelta: deltas.confirmedReservationsDelta, comparisonState: stateFor(deltas.confirmedReservationsDelta), tooltipKey: "confirmedReservations", icon: CheckCircle2, accentClass: "text-state-inhouse", drillDownSection: "reservations" },
    { id: "roomNightsSold", label: "Diárias vendidas", value: totals.roomNightsSold ?? 0, comparisonLabel, comparisonDelta: deltas.roomNightsSoldDelta, comparisonState: stateFor(deltas.roomNightsSoldDelta), tooltipKey: "roomNightsSold", icon: Moon, accentClass: "text-text-vibrant", drillDownSection: "occupancy" },
    { id: "cancellations", label: "Cancelamentos", value: totals.cancellations ?? 0, comparisonLabel, comparisonDelta: deltas.cancellationsDelta, comparisonState: stateFor(deltas.cancellationsDelta, true), tooltipKey: "cancellations", icon: XCircle, accentClass: "text-state-unpaid", drillDownSection: "cancellations" },
    { id: "noShows", label: "No-shows", value: totals.noShows ?? 0, comparisonLabel, comparisonDelta: deltas.noShowsDelta, comparisonState: stateFor(deltas.noShowsDelta, true), tooltipKey: "noShows", icon: AlertTriangle, accentClass: "text-amber-600", drillDownSection: "cancellations" },
    { id: "averageLengthOfStay", label: "Permanência média", value: `${Number(totals.averageLengthOfStay || 0).toFixed(1)} noites`, comparisonLabel, comparisonDelta: deltas.averageLengthOfStayDelta, comparisonState: stateFor(deltas.averageLengthOfStayDelta), tooltipKey: "averageLengthOfStay", icon: Clock3 },
  ];

  const financialKpis: KpiCardData[] = canViewFinancial ? [
    { id: "expectedRevenue", label: "Receita prevista", value: money(totals.expectedRevenue), comparisonLabel, comparisonDelta: deltas.expectedRevenueDelta, comparisonState: stateFor(deltas.expectedRevenueDelta), tooltipKey: "expectedRevenue", icon: CircleDollarSign, accentClass: "text-text-vibrant", prominence: "primary", drillDownSection: "financial" },
    { id: "receivedRevenue", label: "Receita recebida", value: money(totals.receivedRevenue), comparisonLabel, comparisonDelta: deltas.receivedRevenueDelta, comparisonState: stateFor(deltas.receivedRevenueDelta), tooltipKey: "receivedRevenue", icon: CreditCard, accentClass: "text-state-inhouse", prominence: "primary", drillDownSection: "financial" },
    { id: "pendingRevenue", label: "Saldo pendente", value: money(totals.pendingRevenue), comparisonLabel, comparisonDelta: deltas.pendingRevenueDelta, comparisonState: stateFor(deltas.pendingRevenueDelta, true), tooltipKey: "pendingRevenue", icon: ReceiptText, accentClass: "text-state-unpaid", drillDownSection: "financial" },
    { id: "adr", label: "ADR", value: money(totals.adr), comparisonLabel, comparisonDelta: deltas.adrDelta, comparisonState: stateFor(deltas.adrDelta), tooltipKey: "adr", icon: Coins, accentClass: "text-purple-600", drillDownSection: "financial" },
    { id: "revpar", label: "RevPAR", value: money(totals.revpar), comparisonLabel, comparisonDelta: deltas.revparDelta, comparisonState: stateFor(deltas.revparDelta), tooltipKey: "revpar", icon: TrendingUp, accentClass: "text-text-vibrant", drillDownSection: "financial" },
  ] : [];

  const primaryIds = canViewFinancial
    ? ["totalReservations", "occupancyRate", "expectedRevenue", "receivedRevenue"]
    : ["totalReservations", "occupancyRate", "confirmedReservations", "roomNightsSold"];
  const allKpis = [...volumeKpis, ...financialKpis];
  const primaryKpis = primaryIds.map((id) => allKpis.find((item) => item.id === id)).filter(Boolean) as KpiCardData[];
  const secondaryKpis = allKpis.filter((item) => !primaryIds.includes(item.id));
  const origins = Array.isArray(data.byOrigin) ? data.byOrigin : [];
  const statuses = Array.isArray(data.byStatus) ? data.byStatus : [];

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {primaryKpis.map((kpi) => <ReportKpiCard key={kpi.id} card={kpi} onDrillDown={onDrillDown} />)}
      </div>
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4 2xl:grid-cols-5">
        {secondaryKpis.map((kpi) => <ReportKpiCard key={kpi.id} card={kpi} onDrillDown={onDrillDown} />)}
      </div>

      <div className="grid min-w-0 gap-5 xl:grid-cols-[minmax(0,1.7fr)_minmax(300px,0.75fr)]">
        <ReportSectionCard title="Evolução da receita prevista" description="Série real do período, agrupada conforme os filtros selecionados." icon={TrendingUp}>
          {canViewFinancial ? (
            <ReportSvgChart data={data.timeSeries || []} type="area" valueType="currency" currencySymbol={currency} formatCurrencyFn={formatCurrencyFn} />
          ) : (
            <ReportEmptyState title="Visualização financeira restrita" description="Os valores deste gráfico dependem da permissão financeira do seu perfil." />
          )}
        </ReportSectionCard>
        <ReportSectionCard title="Origem das reservas" description="Participação dos canais de entrada no período." icon={CalendarDays}>
          {origins.length === 0 ? <ReportEmptyState title="Sem origens no período" /> : (
            <div className="space-y-4">
              {origins.map((origin: any) => {
                const pct = totals.totalReservations > 0 ? (Number(origin.value || 0) / totals.totalReservations) * 100 : 0;
                return <div key={origin.label} className="space-y-2"><div className="flex items-center justify-between gap-3"><ReportStatusBadge value={origin.label} /><span className="text-[11px] font-extrabold text-text-main tabular-nums">{origin.value} · {pct.toFixed(0)}%</span></div><div className="h-2 overflow-hidden rounded-full bg-surface-muted"><div className="h-full rounded-full bg-text-vibrant" style={{ width: `${pct}%` }} /></div></div>;
              })}
            </div>
          )}
        </ReportSectionCard>
      </div>

      {statuses.length > 0 && (
        <ReportSectionCard title="Situação das reservas" description="Distribuição pelos status registrados no período." icon={CheckCircle2}>
          <div className="flex flex-wrap gap-2">
            {statuses.map((status: any) => <span key={status.label} className="inline-flex items-center gap-2 rounded-xl border border-border-subtle bg-surface-muted/25 px-3 py-2"><ReportStatusBadge value={status.label} /><strong className="text-[12px] text-text-main tabular-nums">{status.value}</strong></span>)}
          </div>
        </ReportSectionCard>
      )}

      <OperationalPulsePanel data={pulse} loading={pulseLoading} error={pulseError} locked={pulseLocked} canViewFinancial={canViewFinancial} formatCurrency={(value) => money(value)} />
    </div>
  );
};

export default ReportsOverviewSection;
