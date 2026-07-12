import React, { useEffect, useMemo, useState } from "react";
import {
  BarChart3,
  BedDouble,
  CalendarX2,
  ChevronDown,
  CircleDollarSign,
  ClipboardList,
  Download,
  Globe2,
  RefreshCw,
  Users,
} from "lucide-react";
import {
  buildCsv,
  canUseOperationalPulseForPlan,
  canUseReportForPlan,
  downloadCsv,
  reportToCsvTable,
} from "../../services/reportsService";
import { ReportErrorState } from "./ReportErrorState";
import { ReportFilterBar } from "./ReportFilterBar";
import { ReportsHeader } from "./ReportsHeader";
import { ReportsNavigation, ReportsNavigationItem } from "./ReportsNavigation";
import { useLegacyReportQuery } from "./hooks/useLegacyReportQuery";
import { useOperationalPulseQuery } from "./hooks/useOperationalPulseQuery";
import { useReportFilters } from "./hooks/useReportFilters";
import { useReportPermissions } from "./hooks/useReportPermissions";
import { useReportQuery } from "./hooks/useReportQuery";
import { ReportsLegacySection } from "./sections/ReportsLegacySection";
import { ReportsOccupancySection } from "./sections/ReportsOccupancySection";
import { ReportsOverviewSection } from "./sections/ReportsOverviewSection";
import { ReportsReservationsSection } from "./sections/ReportsReservationsSection";
import { ReportTypeV2 } from "./types";

interface ReportsModuleV2Props {
  property: any;
  currentUser: any;
  roomTypes: { id: string; name: string }[];
  rooms: { id: string; name: string }[];
  currency: string;
  lang: string;
  formatCurrencyFn: (value: number, currency: string) => string;
  commercialGatesExempt?: boolean;
}

const SECTION_COPY: Record<ReportTypeV2, { title: string; description: string }> = {
  summary: { title: "Visão geral", description: "Indicadores consolidados e tendência do período selecionado." },
  reservations: { title: "Reservas", description: "Volume, origem, status e registros de reservas." },
  occupancy: { title: "Ocupação", description: "Capacidade, diárias vendidas e ocupação por unidade e categoria." },
  financial: { title: "Resumo financeiro", description: "Receitas e situação dos pagamentos conforme sua permissão." },
  channels: { title: "Canais", description: "Participação e desempenho das origens de reserva." },
  guests: { title: "Hóspedes", description: "Recorrência e distribuição dos hóspedes no período." },
  cancellations: { title: "Cancelamentos e no-show", description: "Ocorrências, motivos registrados e impacto do período." },
};

export const ReportsModuleV2: React.FC<ReportsModuleV2Props> = ({
  property,
  currentUser,
  roomTypes,
  rooms,
  currency,
  lang,
  formatCurrencyFn,
  commercialGatesExempt = false,
}) => {
  const [activeReport, setActiveReport] = useState<ReportTypeV2>("summary");
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const { filters, activePeriod, setPresetPeriod, setCustomRange, setFilterField, resetFilters } = useReportFilters(property?.id);
  const {
    canView: roleCanView,
    canExport: roleCanExport,
    canViewFinancial: roleCanViewFinancial,
  } = useReportPermissions(currentUser);
  const canView = roleCanView || commercialGatesExempt;
  const canExport = roleCanExport || commercialGatesExempt;
  const canViewFinancial = roleCanViewFinancial || commercialGatesExempt;
  const planTier = String(property?.planTier || "Starter");

  useEffect(() => {
    if (property?.id) setFilterField("propertyId", property.id);
  }, [property?.id, setFilterField]);

  const isUnlocked = (type: ReportTypeV2) => {
    if (type === "financial" && !canViewFinancial) return false;
    return commercialGatesExempt || canUseReportForPlan(type, planTier);
  };

  const navigationItems = useMemo<ReportsNavigationItem[]>(() => [
    { id: "summary", label: "Visão geral", icon: BarChart3, locked: !isUnlocked("summary") },
    { id: "reservations", label: "Reservas", icon: ClipboardList, locked: !isUnlocked("reservations") },
    { id: "occupancy", label: "Ocupação", icon: BedDouble, locked: !isUnlocked("occupancy") },
    { id: "financial", label: "Financeiro", icon: CircleDollarSign, locked: !isUnlocked("financial") },
    { id: "channels", label: "Canais", icon: Globe2, locked: !isUnlocked("channels") },
    { id: "guests", label: "Hóspedes", icon: Users, locked: !isUnlocked("guests") },
    { id: "cancellations", label: "Cancelamentos", icon: CalendarX2, locked: !isUnlocked("cancellations") },
  ], [canViewFinancial, commercialGatesExempt, planTier]);

  useEffect(() => {
    const activeItem = navigationItems.find((item) => item.id === activeReport);
    if (activeItem?.locked) setActiveReport("summary");
  }, [activeReport, navigationItems]);

  const overviewQuery = useReportQuery(property?.id, "v2/overview", filters, activeReport === "summary" && canView && isUnlocked("summary"));
  const reservationsQuery = useReportQuery(property?.id, "v2/reservations", filters, activeReport === "reservations" && canView && isUnlocked("reservations"));
  const occupancyQuery = useReportQuery(property?.id, "v2/occupancy", filters, activeReport === "occupancy" && canView && isUnlocked("occupancy"));
  const financialQuery = useLegacyReportQuery(property?.id, "financial", filters, activeReport === "financial" && canView && isUnlocked("financial"));
  const channelsQuery = useLegacyReportQuery(property?.id, "channels", filters, activeReport === "channels" && canView && isUnlocked("channels"));
  const guestsQuery = useLegacyReportQuery(property?.id, "guests", filters, activeReport === "guests" && canView && isUnlocked("guests"));
  const cancellationsQuery = useLegacyReportQuery(property?.id, "cancellations", filters, activeReport === "cancellations" && canView && isUnlocked("cancellations"));
  const pulseUnlocked = commercialGatesExempt || canUseOperationalPulseForPlan(planTier);
  const pulseQuery = useOperationalPulseQuery(property?.id, activeReport === "summary" && canView && pulseUnlocked);

  const activeQuery = useMemo(() => {
    if (activeReport === "summary") return overviewQuery;
    if (activeReport === "reservations") return reservationsQuery;
    if (activeReport === "occupancy") return occupancyQuery;
    if (activeReport === "financial") return financialQuery;
    if (activeReport === "channels") return channelsQuery;
    if (activeReport === "guests") return guestsQuery;
    return cancellationsQuery;
  }, [activeReport, cancellationsQuery, channelsQuery, financialQuery, guestsQuery, occupancyQuery, overviewQuery, reservationsQuery]);

  const handleRefresh = () => {
    void activeQuery.refetch();
    if (activeReport === "summary" && pulseUnlocked) void pulseQuery.refetch();
  };

  const handleExport = (format: "csv" | "xlsx") => {
    setExportMenuOpen(false);
    if (!canExport || !property?.id || !activeQuery.data) return;
    if (activeReport === "reservations") {
      const params = new URLSearchParams({
        format,
        from: filters.from,
        to: filters.to,
        dateBasis: filters.dateBasis,
        ...(filters.status ? { status: filters.status } : {}),
        ...(filters.source ? { source: filters.source } : {}),
        ...(filters.roomTypeId ? { roomTypeId: filters.roomTypeId } : {}),
        ...(filters.roomId ? { roomId: filters.roomId } : {}),
        ...(filters.paymentStatus ? { paymentStatus: filters.paymentStatus } : {}),
        ...(filters.search ? { search: filters.search } : {}),
      });
      window.open(`/api/properties/${encodeURIComponent(property.id)}/reports/v2/export?${params.toString()}`, "_blank", "noopener,noreferrer");
      return;
    }
    if (activeReport === "summary") {
      const totals = activeQuery.data?.totals || {};
      const rows = Object.entries(totals).map(([metric, value]) => [metric, value]);
      downloadCsv(`roomix-visao-geral-${filters.from}_${filters.to}.csv`, buildCsv(["Métrica", "Valor"], rows));
      return;
    }
    if (activeReport === "occupancy") {
      const rows = (activeQuery.data?.dailyBreakdown || []).map((row: any) => [
        row.date,
        row.totalUnits,
        row.availableUnits,
        row.occupiedUnits,
        row.blockedUnits,
        row.oosUnits,
        row.occupancy,
        ...(canViewFinancial ? [row.adr, row.revpar] : []),
      ]);
      const headers = ["Data", "Unidades", "Vendáveis", "Vendidas", "Bloqueadas", "Manutenção", "Ocupação (%)"];
      if (canViewFinancial) headers.push("ADR", "RevPAR");
      downloadCsv(`roomix-ocupacao-${filters.from}_${filters.to}.csv`, buildCsv(headers, rows));
      return;
    }
    const table = reportToCsvTable(activeQuery.data);
    downloadCsv(`roomix-${activeReport}-${filters.from}_${filters.to}.csv`, buildCsv(table.headers, table.rows));
  };

  if (!canView) {
    return (
      <div className="h-full overflow-y-auto bg-surface-muted/30 p-6 lg:p-8">
        <div className="mx-auto max-w-3xl rounded-[20px] border border-border-subtle bg-white p-10 text-center shadow-sm">
          <h1 className="text-[18px] font-extrabold text-text-main">Relatórios indisponíveis</h1>
          <p className="mt-2 text-[12px] font-medium text-text-muted">Seu perfil não possui permissão para visualizar os relatórios desta propriedade.</p>
        </div>
      </div>
    );
  }

  const section = SECTION_COPY[activeReport];
  const exportingDisabled = !canExport || !activeQuery.data || activeQuery.loading;

  return (
    <div className="h-full min-w-0 overflow-y-auto bg-surface-muted/30 p-5 custom-scrollbar lg:p-7 2xl:p-8">
      <div className="mx-auto w-full max-w-[1800px] min-w-0 space-y-5">
        <ReportsHeader
          propertyName={property?.name}
          actions={(
            <>
              <button type="button" onClick={handleRefresh} disabled={activeQuery.loading} title="Atualizar relatório" aria-label="Atualizar relatório" className="flex h-10 w-10 items-center justify-center rounded-xl border border-border-subtle bg-white text-text-muted shadow-sm transition-colors hover:text-text-main disabled:opacity-50">
                <RefreshCw size={16} className={activeQuery.loading ? "animate-spin" : ""} />
              </button>
              {canExport && (
                <div className="relative">
                  <button type="button" disabled={exportingDisabled} onClick={() => setExportMenuOpen((value) => !value)} className="flex h-10 items-center gap-2 rounded-xl bg-text-vibrant px-4 text-[11px] font-extrabold text-white shadow-sm transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50">
                    <Download size={16} /> Exportar <ChevronDown size={14} />
                  </button>
                  {exportMenuOpen && !exportingDisabled && (
                    <div className="absolute right-0 top-12 z-30 w-44 overflow-hidden rounded-xl border border-border-subtle bg-white p-1.5 shadow-xl">
                      <button type="button" onClick={() => handleExport("csv")} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[11px] font-bold text-text-main hover:bg-surface-muted">Arquivo CSV</button>
                      {activeReport === "reservations" && <button type="button" onClick={() => handleExport("xlsx")} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[11px] font-bold text-text-main hover:bg-surface-muted">Planilha Excel</button>}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        />

        <main className="min-w-0 overflow-hidden rounded-[24px] border border-border-subtle bg-white shadow-sm">
          <ReportsNavigation items={navigationItems} active={activeReport} onChange={setActiveReport} />
          <ReportFilterBar activeReport={activeReport} filters={filters} activePeriod={activePeriod} roomTypes={roomTypes} rooms={rooms} setPresetPeriod={setPresetPeriod} setCustomRange={setCustomRange} setFilterField={setFilterField} resetFilters={resetFilters} />

          <div className="min-w-0 p-5 lg:p-6 2xl:p-7">
            <div className="mb-5 flex min-w-0 flex-wrap items-end justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-[18px] font-extrabold text-text-main">{section.title}</h2>
                <p className="mt-1 text-[11px] font-medium text-text-muted">{section.description}</p>
              </div>
              <span className="rounded-full border border-border-subtle bg-surface-muted/40 px-3 py-1.5 text-[10px] font-bold text-text-muted">
                {filters.from} a {filters.to}
              </span>
            </div>

            {activeQuery.error ? (
              <ReportErrorState onRetry={activeQuery.refetch} />
            ) : activeReport === "summary" ? (
              <ReportsOverviewSection data={overviewQuery.data} loading={overviewQuery.loading} filters={filters} currency={currency} lang={lang} formatCurrencyFn={formatCurrencyFn} onDrillDown={(target) => setActiveReport(target as ReportTypeV2)} canViewFinancial={canViewFinancial} pulse={pulseQuery.data} pulseLoading={pulseQuery.loading} pulseError={pulseQuery.error} pulseLocked={!pulseUnlocked} />
            ) : activeReport === "reservations" ? (
              <ReportsReservationsSection data={reservationsQuery.data} loading={reservationsQuery.loading} filters={filters} currency={currency} lang={lang} formatCurrencyFn={formatCurrencyFn} setFilterField={setFilterField} canViewFinancial={canViewFinancial} />
            ) : activeReport === "occupancy" ? (
              <ReportsOccupancySection data={occupancyQuery.data} loading={occupancyQuery.loading} filters={filters} currency={currency} lang={lang} formatCurrencyFn={formatCurrencyFn} canViewFinancial={canViewFinancial} />
            ) : (
              <ReportsLegacySection type={activeReport} data={activeQuery.data} loading={activeQuery.loading} currency={currency} formatCurrencyFn={formatCurrencyFn} canViewFinancial={canViewFinancial} />
            )}
          </div>
        </main>
      </div>
    </div>
  );
};

export default ReportsModuleV2;
