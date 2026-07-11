import React, { useEffect, useMemo, useState } from "react";
import {
  CalendarDays,
  Check,
  ChevronDown,
  Filter,
  RotateCcw,
  SlidersHorizontal,
  X,
} from "lucide-react";
import {
  ComparisonType,
  DateBasisType,
  GroupingType,
  ReportFiltersV2,
  ReportTypeV2,
} from "./types";

interface ReportFilterBarProps {
  activeReport: ReportTypeV2;
  filters: ReportFiltersV2;
  activePeriod: string;
  roomTypes: { id: string; name: string }[];
  rooms: { id: string; name: string }[];
  setPresetPeriod: (preset: string) => void;
  setCustomRange: (from: string, to: string) => void;
  setFilterField: (key: keyof ReportFiltersV2, value: any) => void;
  resetFilters: () => void;
}

const PRIMARY_PERIODS = [
  { id: "today", label: "Hoje" },
  { id: "7d", label: "7 dias" },
  { id: "30d", label: "30 dias" },
  { id: "month", label: "Este mês" },
];

const EXTRA_PERIODS = [
  { id: "yesterday", label: "Ontem" },
  { id: "last_month", label: "Mês passado" },
  { id: "year", label: "Este ano" },
];

const DATE_BASES: Array<{ id: DateBasisType; label: string }> = [
  { id: "stay", label: "Período de estadia" },
  { id: "created", label: "Data de criação" },
  { id: "checkin", label: "Data de check-in" },
  { id: "checkout", label: "Data de check-out" },
];

const COMPARISONS: Array<{ id: ComparisonType; label: string }> = [
  { id: "none", label: "Sem comparação" },
  { id: "previous", label: "Período anterior" },
  { id: "year", label: "Ano anterior" },
];

const GROUPINGS: Array<{ id: GroupingType; label: string }> = [
  { id: "daily", label: "Diário" },
  { id: "weekly", label: "Semanal" },
  { id: "monthly", label: "Mensal" },
];

const STATUSES = [
  ["pending", "Pendente"],
  ["confirmed", "Confirmada"],
  ["pre_checkin", "Pré-check-in"],
  ["checked_in", "Check-in realizado"],
  ["in_stay", "Em estadia"],
  ["checked_out", "Check-out realizado"],
  ["cancelled", "Cancelada"],
  ["no_show", "No-show"],
];

const SOURCES = [
  ["direct", "Direto / balcão"],
  ["booking", "Booking.com"],
  ["airbnb", "Airbnb"],
  ["expedia", "Expedia"],
  ["site", "Motor de reservas"],
  ["agency", "Agência de viagens"],
];

const PAYMENT_STATUSES = [
  ["pending", "Pendente"],
  ["manual_pending", "Pendente manual"],
  ["paid", "Pago"],
  ["expired", "Expirado"],
  ["cancelled", "Cancelado"],
];

const selectClass = "h-10 w-full rounded-xl border border-border-subtle bg-white px-3 text-[11px] font-semibold text-text-main outline-none transition focus:border-text-vibrant focus:ring-2 focus:ring-blue-100";

const formatDateLabel = (value: string) => {
  const date = new Date(`${value}T00:00:00`);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString("pt-BR", { day: "2-digit", month: "short", year: "numeric" });
};

const REPORT_LABELS: Record<ReportTypeV2, string> = {
  summary: "Visão geral",
  reservations: "Reservas",
  occupancy: "Ocupação",
  financial: "Financeiro",
  channels: "Canais",
  guests: "Hóspedes",
  cancellations: "Cancelamentos",
};

export const ReportFilterBar: React.FC<ReportFilterBarProps> = ({
  activeReport,
  filters,
  activePeriod,
  roomTypes,
  rooms,
  setPresetPeriod,
  setCustomRange,
  setFilterField,
  resetFilters,
}) => {
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [customFrom, setCustomFrom] = useState(filters.from);
  const [customTo, setCustomTo] = useState(filters.to);
  const [dateError, setDateError] = useState<string | null>(null);

  useEffect(() => {
    setCustomFrom(filters.from);
    setCustomTo(filters.to);
  }, [filters.from, filters.to]);

  const hasExtendedFilters = ["summary", "reservations", "occupancy"].includes(activeReport);

  const activeChips = useMemo(() => {
    const chips: Array<{ key: keyof ReportFiltersV2; label: string }> = [];
    const findLabel = (items: string[][], value?: string) => items.find(([id]) => id === value)?.[1];
    if (filters.status) chips.push({ key: "status", label: findLabel(STATUSES, filters.status) || filters.status });
    if (filters.source) chips.push({ key: "source", label: findLabel(SOURCES, filters.source) || filters.source });
    if (hasExtendedFilters && filters.roomTypeId) chips.push({ key: "roomTypeId", label: roomTypes.find((item) => item.id === filters.roomTypeId)?.name || "Categoria" });
    if (hasExtendedFilters && filters.roomId) chips.push({ key: "roomId", label: rooms.find((item) => item.id === filters.roomId)?.name || "Unidade" });
    if (hasExtendedFilters && filters.paymentStatus) chips.push({ key: "paymentStatus", label: findLabel(PAYMENT_STATUSES, filters.paymentStatus) || filters.paymentStatus });
    return chips;
  }, [filters.paymentStatus, filters.roomId, filters.roomTypeId, filters.source, filters.status, hasExtendedFilters, roomTypes, rooms]);

  const applyCustomDates = () => {
    if (!customFrom || !customTo || new Date(customFrom) > new Date(customTo)) {
      setDateError("Revise o intervalo: a data inicial deve ser anterior ou igual à data final.");
      return;
    }
    setDateError(null);
    setCustomRange(customFrom, customTo);
  };

  return (
    <section className="border-b border-border-subtle bg-surface-muted/25 px-5 py-4 lg:px-6">
      <div className="flex min-w-0 flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <div className="flex min-w-0 items-center gap-2 text-text-main">
            <CalendarDays size={17} className="shrink-0 text-text-vibrant" />
            <div className="min-w-0">
              <p className="text-[11px] font-extrabold">Período analisado</p>
              <p className="truncate text-[10px] font-semibold text-text-muted">
                {formatDateLabel(filters.from)} a {formatDateLabel(filters.to)}
              </p>
            </div>
          </div>
          <div className="flex overflow-x-auto rounded-xl border border-border-subtle bg-white p-1 custom-scrollbar">
            {PRIMARY_PERIODS.map((period) => (
              <button
                key={period.id}
                type="button"
                onClick={() => setPresetPeriod(period.id)}
                className={`h-8 whitespace-nowrap rounded-lg px-3 text-[10px] font-bold transition-colors ${
                  activePeriod === period.id
                    ? "bg-text-vibrant text-white shadow-sm"
                    : "text-text-muted hover:bg-surface-muted hover:text-text-main"
                }`}
              >
                {period.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex h-9 items-center gap-2 rounded-xl border border-border-subtle bg-white px-3 text-[10px] font-semibold text-text-muted">
            <SlidersHorizontal size={13} />
            {hasExtendedFilters ? DATE_BASES.find((item) => item.id === filters.dateBasis)?.label : "Período por estadia"}
          </span>
          <button
            type="button"
            onClick={resetFilters}
            title="Limpar filtros"
            aria-label="Limpar filtros"
            className="flex h-9 w-9 items-center justify-center rounded-xl border border-border-subtle bg-white text-text-muted transition-colors hover:text-text-main"
          >
            <RotateCcw size={15} />
          </button>
          <button
            type="button"
            onClick={() => setShowAdvanced((value) => !value)}
            aria-expanded={showAdvanced}
            className={`flex h-9 items-center gap-2 rounded-xl border px-3 text-[10px] font-extrabold transition-colors ${
              showAdvanced || activeChips.length > 0
                ? "border-blue-200 bg-blue-50 text-blue-700"
                : "border-border-subtle bg-white text-text-main hover:border-blue-200"
            }`}
          >
            <Filter size={15} />
            Filtros
            {activeChips.length > 0 && <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-text-vibrant px-1 text-[9px] text-white">{activeChips.length}</span>}
            <ChevronDown size={14} className={`transition-transform ${showAdvanced ? "rotate-180" : ""}`} />
          </button>
        </div>
      </div>

      {activeChips.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border-subtle pt-3">
          <span className="text-[10px] font-bold text-text-muted">Filtros ativos:</span>
          {activeChips.map((chip) => (
            <span key={chip.key} className="inline-flex h-7 items-center gap-1.5 rounded-full border border-blue-200 bg-blue-50 px-2.5 text-[10px] font-bold text-blue-700">
              {chip.label}
              <button type="button" onClick={() => setFilterField(chip.key, undefined)} aria-label={`Remover filtro ${chip.label}`} className="rounded-full p-0.5 hover:bg-blue-100">
                <X size={11} />
              </button>
            </span>
          ))}
        </div>
      )}

      {showAdvanced && (
        <div className="mt-4 border-t border-border-subtle pt-4">
          <div className="grid gap-4 lg:grid-cols-3 2xl:grid-cols-4">
            <div className="space-y-2 lg:col-span-2">
              <label className="text-[10px] font-extrabold text-text-main">Intervalo personalizado</label>
              <div className="flex flex-wrap items-center gap-2">
                <input type="date" value={customFrom} onChange={(event) => setCustomFrom(event.target.value)} className={`${selectClass} w-[150px]`} />
                <span className="text-[10px] font-semibold text-text-muted">até</span>
                <input type="date" value={customTo} onChange={(event) => setCustomTo(event.target.value)} className={`${selectClass} w-[150px]`} />
                <button type="button" onClick={applyCustomDates} className="flex h-10 items-center gap-2 rounded-xl bg-text-main px-4 text-[10px] font-extrabold text-white transition-opacity hover:opacity-90">
                  <Check size={14} /> Aplicar
                </button>
              </div>
              {dateError && <p className="text-[10px] font-semibold text-red-600">{dateError}</p>}
            </div>
            <label className="space-y-2"><span className="text-[10px] font-extrabold text-text-main">Atalhos adicionais</span><select value={EXTRA_PERIODS.some((item) => item.id === activePeriod) ? activePeriod : ""} onChange={(event) => event.target.value && setPresetPeriod(event.target.value)} className={selectClass}><option value="">Selecionar período</option>{EXTRA_PERIODS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
            {hasExtendedFilters && (
              <>
                <label className="space-y-2"><span className="text-[10px] font-extrabold text-text-main">Base de data</span><select value={filters.dateBasis} onChange={(event) => setFilterField("dateBasis", event.target.value as DateBasisType)} className={selectClass}>{DATE_BASES.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
                <label className="space-y-2"><span className="text-[10px] font-extrabold text-text-main">Comparação</span><select value={filters.comparison} onChange={(event) => setFilterField("comparison", event.target.value as ComparisonType)} className={selectClass}>{COMPARISONS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
                <label className="space-y-2"><span className="text-[10px] font-extrabold text-text-main">Agrupamento</span><select value={filters.grouping} onChange={(event) => setFilterField("grouping", event.target.value as GroupingType)} className={selectClass}>{GROUPINGS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
              </>
            )}
            <label className="space-y-2"><span className="text-[10px] font-extrabold text-text-main">Status da reserva</span><select value={filters.status || ""} onChange={(event) => setFilterField("status", event.target.value || undefined)} className={selectClass}><option value="">Todos</option>{STATUSES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
            <label className="space-y-2"><span className="text-[10px] font-extrabold text-text-main">Origem / canal</span><select value={filters.source || ""} onChange={(event) => setFilterField("source", event.target.value || undefined)} className={selectClass}><option value="">Todas</option>{SOURCES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
            {hasExtendedFilters && (
              <>
                <label className="space-y-2"><span className="text-[10px] font-extrabold text-text-main">Categoria de quarto</span><select value={filters.roomTypeId || ""} onChange={(event) => setFilterField("roomTypeId", event.target.value || undefined)} className={selectClass}><option value="">Todas</option>{roomTypes.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
                <label className="space-y-2"><span className="text-[10px] font-extrabold text-text-main">Quarto / unidade</span><select value={filters.roomId || ""} onChange={(event) => setFilterField("roomId", event.target.value || undefined)} className={selectClass}><option value="">Todos</option>{rooms.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
                <label className="space-y-2"><span className="text-[10px] font-extrabold text-text-main">Status de pagamento</span><select value={filters.paymentStatus || ""} onChange={(event) => setFilterField("paymentStatus", event.target.value || undefined)} className={selectClass}><option value="">Todos</option>{PAYMENT_STATUSES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
              </>
            )}
          </div>
          <p className="mt-4 text-[10px] font-medium text-text-muted">Os controles são aplicados à seção {REPORT_LABELS[activeReport]} conforme o contrato disponível.</p>
        </div>
      )}
    </section>
  );
};

export default ReportFilterBar;
