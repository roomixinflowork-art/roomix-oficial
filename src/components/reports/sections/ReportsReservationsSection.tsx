import React, { useEffect, useState } from "react";
import {
  CalendarCheck2,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleDollarSign,
  Clock3,
  Search,
} from "lucide-react";
import { ReportEmptyState } from "../ReportEmptyState";
import { ReportKpiCard } from "../ReportKpiCard";
import { ReportSectionCard } from "../ReportSectionCard";
import { ReportSkeleton } from "../ReportSkeleton";
import { ReportStatusBadge } from "../ReportStatusBadge";
import { ReportsFinancialAdapter } from "../adapters/ReportsFinancialAdapter";
import { KpiCardData } from "../types";

interface ReportsReservationsSectionProps {
  data: any;
  loading: boolean;
  filters: any;
  currency: string;
  lang: string;
  formatCurrencyFn: (value: number, currency: string) => string;
  setFilterField: (key: string, value: any) => void;
  canViewFinancial: boolean;
}

const formatDate = (value?: string | null) => {
  if (!value) return "—";
  const date = new Date(`${value}T00:00:00`);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString("pt-BR");
};

export const ReportsReservationsSection: React.FC<ReportsReservationsSectionProps> = ({
  data,
  loading,
  filters,
  currency,
  lang,
  formatCurrencyFn,
  setFilterField,
  canViewFinancial,
}) => {
  const [searchValue, setSearchValue] = useState(filters.search || "");

  useEffect(() => setSearchValue(filters.search || ""), [filters.search]);

  if (loading) return <ReportSkeleton table />;
  if (!data) {
    return (
      <ReportEmptyState
        title="Dados de reservas indisponíveis"
        description="Não foi possível obter os dados deste relatório. Atualize a página para tentar novamente."
      />
    );
  }

  const rows = Array.isArray(data?.rows) ? data.rows : [];
  const totals = data?.totals || {};
  const totalCount = Number(data?.totalCount || 0);
  const page = Number(filters.page || 1);
  const pageSize = Number(filters.pageSize || 10);
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const money = (value: number) => ReportsFinancialAdapter.format(value, currency, lang, formatCurrencyFn);
  const cards: KpiCardData[] = [
    { id: "reservationsTotal", label: "Reservas no período", value: totals.totalReservations ?? totalCount, tooltipKey: "totalReservations", icon: CalendarCheck2, accentClass: "text-text-vibrant", prominence: "primary" },
    { id: "reservationsConfirmed", label: "Confirmadas", value: totals.confirmedReservations ?? 0, tooltipKey: "confirmedReservations", icon: CheckCircle2, accentClass: "text-state-inhouse" },
    { id: "reservationsPending", label: "Pendentes", value: totals.pendingReservations ?? 0, tooltipKey: "pendingReservations", icon: Clock3, accentClass: "text-amber-600" },
    ...(canViewFinancial ? [{ id: "reservationsRevenue", label: "Receita prevista", value: money(totals.expectedRevenue), tooltipKey: "expectedRevenue", icon: CircleDollarSign, accentClass: "text-purple-600", prominence: "primary" as const }] : []),
  ];

  const handleSearchSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    setFilterField("search", searchValue.trim() || undefined);
  };

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {cards.map((card) => <ReportKpiCard key={card.id} card={card} />)}
      </div>

      <ReportSectionCard
        title="Detalhamento de reservas"
        description={`${totalCount} registro(s) encontrado(s) com os filtros atuais.`}
        icon={CalendarCheck2}
        action={(
          <form onSubmit={handleSearchSubmit} className="relative w-[280px] max-w-full">
            <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" />
            <input value={searchValue} onChange={(event) => setSearchValue(event.target.value)} placeholder="Buscar reserva ou hóspede" className="h-9 w-full rounded-xl border border-border-subtle bg-white pl-9 pr-3 text-[11px] font-semibold text-text-main outline-none focus:border-text-vibrant focus:ring-2 focus:ring-blue-100" />
          </form>
        )}
        bodyClassName="p-0 lg:p-0"
      >
        {rows.length === 0 ? (
          <div className="p-6"><ReportEmptyState title="Nenhuma reserva encontrada" description="Não há reservas correspondentes ao período e aos filtros selecionados." /></div>
        ) : (
          <div className="overflow-x-auto custom-scrollbar">
            <table className="min-w-[1080px] w-full border-collapse text-left">
              <thead className="bg-surface-muted/55 text-[10px] font-extrabold text-text-muted">
                <tr>
                  <th className="px-5 py-3">Hóspede / reserva</th>
                  <th className="px-5 py-3">Estadia</th>
                  <th className="px-5 py-3">Acomodação</th>
                  <th className="px-5 py-3">Origem</th>
                  <th className="px-5 py-3">Status</th>
                  <th className="px-5 py-3">Pagamento</th>
                  {canViewFinancial && <th className="px-5 py-3 text-right">Total</th>}
                  {canViewFinancial && <th className="px-5 py-3 text-right">Recebido</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle bg-white text-[11px]">
                {rows.map((row: any) => (
                  <tr key={row.id} className="transition-colors hover:bg-blue-50/35">
                    <td className="px-5 py-4">
                      <p className="font-extrabold text-text-main">{row.guestName || "Hóspede não informado"}</p>
                      <p className="mt-1 text-[10px] font-semibold text-text-muted">{row.reservationCode || "Sem código"}</p>
                    </td>
                    <td className="px-5 py-4">
                      <p className="font-bold text-text-main tabular-nums">{formatDate(row.checkInDate)} – {formatDate(row.checkOutDate)}</p>
                      <p className="mt-1 text-[10px] font-medium text-text-muted">{row.nights || 0} diária(s)</p>
                    </td>
                    <td className="px-5 py-4">
                      <p className="font-bold text-text-main">{row.roomTypeName || "Categoria não informada"}</p>
                      <p className="mt-1 text-[10px] font-medium text-text-muted">{row.unitName || "Unidade não definida"}</p>
                    </td>
                    <td className="px-5 py-4"><ReportStatusBadge value={row.source} /></td>
                    <td className="px-5 py-4"><ReportStatusBadge value={row.status} /></td>
                    <td className="px-5 py-4"><ReportStatusBadge value={row.paymentStatus} /></td>
                    {canViewFinancial && <td className="px-5 py-4 text-right font-extrabold text-text-main tabular-nums">{money(row.totalAmount)}</td>}
                    {canViewFinancial && <td className="px-5 py-4 text-right font-bold text-text-muted tabular-nums">{money(row.paidAmount)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <footer className="flex min-w-0 flex-wrap items-center justify-between gap-3 border-t border-border-subtle px-5 py-3.5">
          <p className="text-[10px] font-semibold text-text-muted">
            Página <strong className="text-text-main">{page}</strong> de <strong className="text-text-main">{totalPages}</strong>
          </p>
          <div className="flex items-center gap-2">
            <button type="button" disabled={page <= 1} onClick={() => setFilterField("page", page - 1)} title="Página anterior" aria-label="Página anterior" className="flex h-8 w-8 items-center justify-center rounded-lg border border-border-subtle bg-white text-text-muted hover:text-text-main disabled:cursor-not-allowed disabled:opacity-35"><ChevronLeft size={15} /></button>
            <span className="flex h-8 min-w-8 items-center justify-center rounded-lg border border-blue-300 bg-blue-50 px-2 text-[11px] font-extrabold text-blue-700">{page}</span>
            <button type="button" disabled={page >= totalPages} onClick={() => setFilterField("page", page + 1)} title="Próxima página" aria-label="Próxima página" className="flex h-8 w-8 items-center justify-center rounded-lg border border-border-subtle bg-white text-text-muted hover:text-text-main disabled:cursor-not-allowed disabled:opacity-35"><ChevronRight size={15} /></button>
          </div>
        </footer>
      </ReportSectionCard>
    </div>
  );
};

export default ReportsReservationsSection;
