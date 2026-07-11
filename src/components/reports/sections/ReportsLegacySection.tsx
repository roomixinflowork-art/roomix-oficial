import React from "react";
import {
  AlertTriangle,
  Banknote,
  CalendarX2,
  CircleDollarSign,
  Clock3,
  CreditCard,
  Globe2,
  Percent,
  ReceiptText,
  RefreshCcw,
  Users,
  UserRoundCheck,
  WalletCards,
} from "lucide-react";
import { ReportEmptyState } from "../ReportEmptyState";
import { ReportKpiCard } from "../ReportKpiCard";
import { ReportSectionCard } from "../ReportSectionCard";
import { ReportSkeleton } from "../ReportSkeleton";
import { ReportStatusBadge } from "../ReportStatusBadge";
import { KpiCardData, ReportTypeV2 } from "../types";

interface ReportsLegacySectionProps {
  type: ReportTypeV2;
  data: any;
  loading: boolean;
  currency: string;
  formatCurrencyFn: (value: number, currency: string) => string;
  canViewFinancial: boolean;
}

const formatDate = (value?: string | null) => {
  if (!value) return "—";
  const date = new Date(`${value}T00:00:00`);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString("pt-BR");
};

const MetricGrid = ({ cards }: { cards: KpiCardData[] }) => (
  <div className="grid grid-cols-2 gap-3 xl:grid-cols-4 2xl:grid-cols-5">
    {cards.map((card) => <ReportKpiCard key={card.id} card={card} />)}
  </div>
);

const BreakdownBars = ({ rows, total }: { rows: Array<{ label: string; value: number; context?: string }>; total: number }) => {
  if (rows.length === 0) {
    return <ReportEmptyState title="Sem distribuição disponível" description="Não há registros agrupados para o período selecionado." />;
  }
  return (
    <div className="space-y-4">
      {rows.map((row) => {
        const pct = total > 0 ? Math.min(100, (row.value / total) * 100) : 0;
        return (
          <div key={row.label} className="space-y-2">
            <div className="flex min-w-0 items-center justify-between gap-3 text-[11px]">
              <span className="truncate font-bold text-text-main" title={row.label}>{row.label || "Não informado"}</span>
              <span className="shrink-0 font-extrabold text-text-main tabular-nums">{row.context || row.value}</span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-surface-muted">
              <div className="h-full rounded-full bg-text-vibrant" style={{ width: `${Math.max(row.value > 0 ? 3 : 0, pct)}%` }} />
            </div>
          </div>
        );
      })}
    </div>
  );
};

const ReservationsDetailTable = ({ rows, currency, formatCurrencyFn, canViewFinancial }: any) => (
  <div className="overflow-x-auto rounded-xl border border-border-subtle custom-scrollbar">
    <table className="min-w-[1040px] w-full border-collapse text-left">
      <thead className="bg-surface-muted/55 text-[10px] font-extrabold text-text-muted">
        <tr>
          <th className="px-4 py-3">Reserva / hóspede</th>
          <th className="px-4 py-3">Período</th>
          <th className="px-4 py-3">Categoria</th>
          <th className="px-4 py-3">Origem</th>
          <th className="px-4 py-3">Status</th>
          <th className="px-4 py-3">Pagamento</th>
          {canViewFinancial && <th className="px-4 py-3 text-right">Total</th>}
          {canViewFinancial && <th className="px-4 py-3 text-right">Recebido</th>}
        </tr>
      </thead>
      <tbody className="divide-y divide-border-subtle bg-white text-[11px]">
        {rows.map((row: any) => (
          <tr key={row.id} className="transition-colors hover:bg-blue-50/35">
            <td className="px-4 py-3.5">
              <p className="font-extrabold text-text-main">{row.guestName || "Hóspede não informado"}</p>
              <p className="mt-1 text-[10px] font-semibold text-text-muted">{row.reservationCode || "Sem código"}</p>
            </td>
            <td className="px-4 py-3.5">
              <p className="font-bold text-text-main tabular-nums">{formatDate(row.checkInDate)} – {formatDate(row.checkOutDate)}</p>
              <p className="mt-1 text-[10px] text-text-muted">{row.nights || 0} diária(s)</p>
            </td>
            <td className="px-4 py-3.5 font-semibold text-text-muted">{row.roomTypeName || "—"}</td>
            <td className="px-4 py-3.5"><ReportStatusBadge value={row.source} /></td>
            <td className="px-4 py-3.5"><ReportStatusBadge value={row.status} /></td>
            <td className="px-4 py-3.5"><ReportStatusBadge value={row.paymentStatus} /></td>
            {canViewFinancial && <td className="px-4 py-3.5 text-right font-extrabold text-text-main tabular-nums">{formatCurrencyFn(row.totalAmount || 0, currency)}</td>}
            {canViewFinancial && <td className="px-4 py-3.5 text-right font-bold text-text-muted tabular-nums">{formatCurrencyFn(row.paidAmount || 0, currency)}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);

export const ReportsLegacySection: React.FC<ReportsLegacySectionProps> = ({
  type,
  data,
  loading,
  currency,
  formatCurrencyFn,
  canViewFinancial,
}) => {
  if (loading) return <ReportSkeleton table />;
  if (!data) return <ReportEmptyState />;

  const totals = data.totals || {};
  const money = (value: number) => formatCurrencyFn(value || 0, currency);

  if (type === "financial") {
    const cards: KpiCardData[] = [
      { id: "expectedRevenue", label: "Receita prevista", value: money(totals.expectedRevenue), tooltipKey: "expectedRevenue", icon: CircleDollarSign, accentClass: "text-text-vibrant" },
      { id: "receivedRevenue", label: "Receita recebida", value: money(totals.receivedRevenue), tooltipKey: "receivedRevenue", icon: CreditCard, accentClass: "text-state-inhouse" },
      { id: "pendingRevenue", label: "Saldo pendente", value: money(totals.pendingRevenue), tooltipKey: "pendingRevenue", icon: WalletCards, accentClass: "text-state-unpaid" },
      { id: "adr", label: "ADR", value: money(totals.adr), tooltipKey: "adr", icon: Banknote, accentClass: "text-purple-600" },
      { id: "revpar", label: "RevPAR", value: money(totals.revpar), tooltipKey: "revpar", icon: Percent, accentClass: "text-text-vibrant" },
      { id: "roomNightsSold", label: "Diárias vendidas", value: totals.roomNightsSold || 0, tooltipKey: "roomNightsSold", icon: ReceiptText },
      { id: "roomNightsAvailable", label: "Diárias disponíveis", value: totals.roomNightsAvailable || 0, tooltipKey: "roomNightsAvailable", icon: Clock3 },
      { id: "paidReservations", label: "Reservas pagas", value: totals.paidReservations || 0, tooltipKey: "receivedRevenue", icon: CreditCard, accentClass: "text-state-inhouse" },
      { id: "pendingReservations", label: "Reservas pendentes", value: totals.pendingReservations || 0, tooltipKey: "pendingReservations", icon: AlertTriangle, accentClass: "text-amber-600" },
    ];
    const byStatus = Array.isArray(data.byStatus) ? data.byStatus : [];
    return (
      <div className="space-y-5">
        <MetricGrid cards={cards} />
        <ReportSectionCard title="Distribuição financeira" description="Valores reais agrupados pelo status de pagamento." icon={WalletCards} bodyClassName="p-0 lg:p-0">
          {byStatus.length === 0 ? <div className="p-6"><ReportEmptyState /></div> : (
            <div className="overflow-x-auto custom-scrollbar">
              <table className="min-w-[720px] w-full text-left text-[11px]">
                <thead className="bg-surface-muted/55 text-[10px] font-extrabold text-text-muted"><tr><th className="px-5 py-3">Status</th><th className="px-5 py-3 text-right">Reservas</th><th className="px-5 py-3 text-right">Previsto</th><th className="px-5 py-3 text-right">Recebido</th></tr></thead>
                <tbody className="divide-y divide-border-subtle">{byStatus.map((row: any) => <tr key={row.paymentStatus} className="hover:bg-blue-50/35"><td className="px-5 py-4"><ReportStatusBadge value={row.paymentStatus} /></td><td className="px-5 py-4 text-right font-bold tabular-nums">{row.count}</td><td className="px-5 py-4 text-right font-extrabold tabular-nums">{money(row.expected)}</td><td className="px-5 py-4 text-right font-bold text-text-muted tabular-nums">{money(row.received)}</td></tr>)}</tbody>
              </table>
            </div>
          )}
        </ReportSectionCard>
      </div>
    );
  }

  if (type === "channels") {
    const bySource = Array.isArray(data.bySource) ? data.bySource : [];
    const cards: KpiCardData[] = [
      { id: "channelReservations", label: "Reservas por canais", value: totals.reservations || 0, tooltipKey: "totalReservations", icon: Globe2, accentClass: "text-text-vibrant" },
      ...(canViewFinancial ? [{ id: "channelRevenue", label: "Receita prevista", value: money(totals.expectedRevenue), tooltipKey: "expectedRevenue", icon: CircleDollarSign, accentClass: "text-state-inhouse" } as KpiCardData] : []),
    ];
    return (
      <div className="space-y-5">
        <MetricGrid cards={cards} />
        <div className="grid min-w-0 gap-5 xl:grid-cols-[minmax(300px,0.8fr)_minmax(0,1.7fr)]">
          <ReportSectionCard title="Participação por origem" description="Distribuição das reservas no período." icon={Globe2}>
            <BreakdownBars rows={bySource.map((row: any) => ({ label: row.source, value: row.reservations, context: `${Number(row.sharePct || 0).toFixed(1)}%` }))} total={totals.reservations || 0} />
          </ReportSectionCard>
          <ReportSectionCard title="Desempenho dos canais" description="Volume e receita por origem de reserva." icon={RefreshCcw} bodyClassName="p-0 lg:p-0">
            {bySource.length === 0 ? <div className="p-6"><ReportEmptyState /></div> : <div className="overflow-x-auto custom-scrollbar"><table className="min-w-[720px] w-full text-left text-[11px]"><thead className="bg-surface-muted/55 text-[10px] font-extrabold text-text-muted"><tr><th className="px-5 py-3">Canal</th><th className="px-5 py-3 text-right">Reservas</th><th className="px-5 py-3 text-right">Participação</th>{canViewFinancial && <th className="px-5 py-3 text-right">Previsto</th>}{canViewFinancial && <th className="px-5 py-3 text-right">Recebido</th>}</tr></thead><tbody className="divide-y divide-border-subtle">{bySource.map((row: any) => <tr key={row.source} className="hover:bg-blue-50/35"><td className="px-5 py-4"><ReportStatusBadge value={row.source} /></td><td className="px-5 py-4 text-right font-extrabold tabular-nums">{row.reservations}</td><td className="px-5 py-4 text-right font-bold text-text-muted tabular-nums">{Number(row.sharePct || 0).toFixed(1)}%</td>{canViewFinancial && <td className="px-5 py-4 text-right font-bold tabular-nums">{money(row.expectedRevenue)}</td>}{canViewFinancial && <td className="px-5 py-4 text-right font-bold text-text-muted tabular-nums">{money(row.receivedRevenue)}</td>}</tr>)}</tbody></table></div>}
          </ReportSectionCard>
        </div>
      </div>
    );
  }

  if (type === "guests") {
    const topGuests = Array.isArray(data.topGuests) ? data.topGuests : [];
    const byCountry = Array.isArray(data.byCountry) ? data.byCountry : [];
    const cards: KpiCardData[] = [
      { id: "uniqueGuests", label: "Hóspedes únicos", value: totals.uniqueGuests || 0, tooltipKey: "totalReservations", icon: Users, accentClass: "text-text-vibrant" },
      { id: "returningGuests", label: "Hóspedes recorrentes", value: totals.returningGuests || 0, tooltipKey: "confirmedReservations", icon: UserRoundCheck, accentClass: "text-state-inhouse" },
      { id: "guestReservations", label: "Reservas relacionadas", value: totals.reservations || 0, tooltipKey: "totalReservations", icon: ReceiptText },
    ];
    return (
      <div className="space-y-5">
        <MetricGrid cards={cards} />
        <div className="grid min-w-0 gap-5 xl:grid-cols-[minmax(0,1.6fr)_minmax(280px,0.7fr)]">
          <ReportSectionCard title="Hóspedes com maior recorrência" description="Ranking construído com os dados do período selecionado." icon={Users} bodyClassName="p-0 lg:p-0">
            {topGuests.length === 0 ? <div className="p-6"><ReportEmptyState title="Nenhum hóspede encontrado" /></div> : <div className="overflow-x-auto custom-scrollbar"><table className="min-w-[650px] w-full text-left text-[11px]"><thead className="bg-surface-muted/55 text-[10px] font-extrabold text-text-muted"><tr><th className="px-5 py-3">Hóspede</th><th className="px-5 py-3 text-right">Reservas</th><th className="px-5 py-3 text-right">Diárias</th>{canViewFinancial && <th className="px-5 py-3 text-right">Valor total</th>}</tr></thead><tbody className="divide-y divide-border-subtle">{topGuests.map((row: any) => <tr key={row.guestId} className="hover:bg-blue-50/35"><td className="px-5 py-4 font-extrabold text-text-main">{row.guestName || "Hóspede não informado"}</td><td className="px-5 py-4 text-right font-bold tabular-nums">{row.reservations}</td><td className="px-5 py-4 text-right font-bold text-text-muted tabular-nums">{row.nights}</td>{canViewFinancial && <td className="px-5 py-4 text-right font-extrabold tabular-nums">{money(row.totalSpent)}</td>}</tr>)}</tbody></table></div>}
          </ReportSectionCard>
          <ReportSectionCard title="País de origem" description="Reservas agrupadas pelo país informado." icon={Globe2}>
            <BreakdownBars rows={byCountry.map((row: any) => ({ label: row.country, value: row.reservations }))} total={totals.reservations || 0} />
          </ReportSectionCard>
        </div>
      </div>
    );
  }

  if (type === "cancellations") {
    const rows = Array.isArray(data.rows) ? data.rows : [];
    const reasons = Array.isArray(data.byReason) ? data.byReason : [];
    const cards: KpiCardData[] = [
      { id: "cancellations", label: "Cancelamentos", value: totals.cancellations || 0, tooltipKey: "cancellations", icon: CalendarX2, accentClass: "text-state-unpaid" },
      { id: "noShows", label: "No-shows", value: totals.noShows || 0, tooltipKey: "noShows", icon: AlertTriangle, accentClass: "text-amber-600" },
      ...(canViewFinancial ? [{ id: "lostRevenue", label: "Receita perdida", value: money(totals.lostRevenue), tooltipKey: "pendingRevenue", icon: CircleDollarSign, accentClass: "text-state-unpaid" } as KpiCardData] : []),
      { id: "cancellationRate", label: "Taxa de cancelamento", value: `${Number(totals.cancellationRate || 0).toFixed(1)}%`, tooltipKey: "cancellationRate", icon: Percent, accentClass: "text-purple-600" },
    ];
    return (
      <div className="space-y-5">
        <MetricGrid cards={cards} />
        <ReportSectionCard title="Motivos registrados" description="Distribuição dos cancelamentos e no-shows por motivo informado." icon={AlertTriangle}>
          <BreakdownBars rows={reasons.map((row: any) => ({ label: row.reason, value: row.count }))} total={(totals.cancellations || 0) + (totals.noShows || 0)} />
        </ReportSectionCard>
        <ReportSectionCard title="Reservas canceladas e no-show" description="Detalhamento dos registros encontrados no período." icon={CalendarX2} bodyClassName="p-0 lg:p-0">
          {rows.length === 0 ? <div className="p-6"><ReportEmptyState title="Nenhum cancelamento encontrado" /></div> : <ReservationsDetailTable rows={rows} currency={currency} formatCurrencyFn={formatCurrencyFn} canViewFinancial={canViewFinancial} />}
        </ReportSectionCard>
      </div>
    );
  }

  return <ReportEmptyState />;
};

export default ReportsLegacySection;
