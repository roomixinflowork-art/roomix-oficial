import React from "react";
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  BedDouble,
  BrushCleaning,
  FileCheck2,
  LockKeyhole,
  WalletCards,
} from "lucide-react";
import { ReportSectionCard } from "./ReportSectionCard";

interface OperationalPulsePanelProps {
  data: any;
  loading: boolean;
  error?: string | null;
  locked?: boolean;
  canViewFinancial: boolean;
  formatCurrency: (value: number) => string;
}

const PulseMetric = ({ icon: Icon, label, value, context, tone = "blue" }: any) => {
  const tones: Record<string, string> = {
    blue: "bg-blue-50 text-blue-700",
    green: "bg-emerald-50 text-emerald-700",
    amber: "bg-amber-50 text-amber-700",
    red: "bg-red-50 text-red-700",
    purple: "bg-purple-50 text-purple-700",
  };
  return (
    <div className="min-w-0 rounded-2xl border border-border-subtle bg-surface-muted/20 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[11px] font-bold text-text-muted">{label}</p>
          <p className="mt-2 text-[22px] font-black leading-none text-text-main tabular-nums">{value}</p>
          {context && <p className="mt-2 truncate text-[10px] font-semibold text-text-muted" title={String(context)}>{context}</p>}
        </div>
        <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${tones[tone]}`}>
          <Icon size={17} />
        </span>
      </div>
    </div>
  );
};

export const OperationalPulsePanel: React.FC<OperationalPulsePanelProps> = ({
  data,
  loading,
  error,
  locked,
  canViewFinancial,
  formatCurrency,
}) => {
  if (locked) {
    return (
      <ReportSectionCard title="Pulso operacional" description="Resumo do dia para os planos com acompanhamento operacional." icon={BedDouble}>
        <div className="flex items-center gap-3 rounded-xl border border-border-subtle bg-surface-muted/40 px-4 py-5 text-text-muted">
          <LockKeyhole size={18} />
          <p className="text-[12px] font-semibold">Disponível conforme as regras comerciais do plano atual.</p>
        </div>
      </ReportSectionCard>
    );
  }

  if (loading) {
    return (
      <ReportSectionCard title="Pulso operacional" description="Situação real da operação de hoje." icon={BedDouble}>
        <div className="grid grid-cols-2 gap-3 xl:grid-cols-3">
          {Array.from({ length: 6 }).map((_, index) => <div key={index} className="h-28 animate-pulse rounded-2xl bg-surface-muted/60" />)}
        </div>
      </ReportSectionCard>
    );
  }

  if (error) {
    return (
      <ReportSectionCard title="Pulso operacional" description="Situação real da operação de hoje." icon={BedDouble}>
        <div className="flex items-center gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-5 text-red-700">
          <AlertTriangle size={18} />
          <p className="text-[12px] font-semibold">Não foi possível carregar o pulso operacional.</p>
        </div>
      </ReportSectionCard>
    );
  }

  if (!data) {
    return (
      <ReportSectionCard title="Pulso operacional" description="Situação real da operação de hoje." icon={BedDouble}>
        <div className="flex items-center gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-5 text-amber-800">
          <AlertTriangle size={18} />
          <p className="text-[12px] font-semibold">Os dados operacionais estão indisponíveis neste momento.</p>
        </div>
      </ReportSectionCard>
    );
  }

  const occupancy = data.occupancy || {};
  const arrivals = data.arrivals || {};
  const departures = data.departures || {};
  const housekeeping = data.housekeeping || {};
  const payments = data.payments || {};
  const fnrh = data.fnrh || {};
  const alerts = Array.isArray(data.alerts) ? data.alerts : [];

  return (
    <ReportSectionCard title="Pulso operacional" description="Situação real da operação de hoje." icon={BedDouble}>
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-3">
        <PulseMetric icon={BedDouble} label="Ocupação hoje" value={`${Math.round(occupancy.occupancyRate || 0)}%`} context={`${occupancy.occupiedRooms || 0} de ${occupancy.activeRooms || 0} unidades`} tone="blue" />
        <PulseMetric icon={ArrowDownToLine} label="Chegadas" value={arrivals.total || 0} context={`${arrivals.pending || 0} pendentes`} tone="green" />
        <PulseMetric icon={ArrowUpFromLine} label="Saídas" value={departures.total || 0} context={`${departures.pending || 0} pendentes`} tone="purple" />
        <PulseMetric icon={BrushCleaning} label="Governança" value={housekeeping.dirtyRooms || 0} context={`${housekeeping.pendingTasks || 0} tarefas pendentes`} tone="amber" />
        <PulseMetric icon={WalletCards} label="Pagamentos pendentes" value={payments.pendingReservations || 0} context={canViewFinancial ? formatCurrency(payments.pendingAmount || 0) : "Valores protegidos por permissão"} tone="red" />
        <PulseMetric icon={FileCheck2} label="FNRH pendente" value={fnrh.missingFnrh || 0} context="Reservas que exigem atenção" tone="amber" />
      </div>
      {alerts.length > 0 && (
        <div className="mt-4 flex flex-wrap gap-2 border-t border-border-subtle pt-4">
          {alerts.map((alert: any) => (
            <span key={alert.id} className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-[10px] font-bold ${
              alert.severity === "critical"
                ? "border-red-200 bg-red-50 text-red-700"
                : alert.severity === "warning"
                  ? "border-amber-200 bg-amber-50 text-amber-700"
                  : "border-blue-200 bg-blue-50 text-blue-700"
            }`}>
              <AlertTriangle size={12} />
              {alert.code}: {alert.count}
            </span>
          ))}
        </div>
      )}
    </ReportSectionCard>
  );
};

export default OperationalPulsePanel;
