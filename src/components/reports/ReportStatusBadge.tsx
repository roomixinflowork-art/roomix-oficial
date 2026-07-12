import React from "react";

type BadgeTone = "blue" | "green" | "amber" | "red" | "purple" | "neutral";

const toneClasses: Record<BadgeTone, string> = {
  blue: "border-blue-200 bg-blue-50 text-blue-700",
  green: "border-emerald-200 bg-emerald-50 text-emerald-700",
  amber: "border-amber-200 bg-amber-50 text-amber-700",
  red: "border-red-200 bg-red-50 text-red-700",
  purple: "border-purple-200 bg-purple-50 text-purple-700",
  neutral: "border-border-subtle bg-surface-muted/60 text-text-muted",
};

const statusLabels: Record<string, string> = {
  pending: "Pendente",
  manual_pending: "Pendente manual",
  confirmed: "Confirmada",
  pre_checkin: "Pré-check-in",
  checked_in: "Check-in realizado",
  in_stay: "Em estadia",
  checked_out: "Check-out realizado",
  paid: "Pago",
  expired: "Expirado",
  cancelled: "Cancelada",
  no_show: "No-show",
  direct: "Direto",
};

export const reportStatusTone = (status?: string | null): BadgeTone => {
  const value = String(status || "").toLowerCase();
  if (["cancelled", "no_show", "expired", "unpaid"].includes(value)) return "red";
  if (["pending", "manual_pending", "pre_checkin"].includes(value)) return "amber";
  if (["paid", "confirmed", "checked_in", "in_stay", "checked_out"].includes(value)) return "green";
  if (["booking", "booking.com", "airbnb", "expedia"].includes(value)) return "purple";
  if (["direct", "site"].includes(value)) return "blue";
  return "neutral";
};

interface ReportStatusBadgeProps {
  value?: string | null;
  label?: string;
  tone?: BadgeTone;
}

export const ReportStatusBadge: React.FC<ReportStatusBadgeProps> = ({ value, label, tone }) => {
  const normalized = String(value || "");
  return (
    <span className={`inline-flex h-6 max-w-full items-center whitespace-nowrap rounded-full border px-2.5 text-[10px] font-bold ${toneClasses[tone || reportStatusTone(normalized)]}`}>
      {label || statusLabels[normalized.toLowerCase()] || normalized || "Não informado"}
    </span>
  );
};

export default ReportStatusBadge;
