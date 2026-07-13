import React from "react";
import type { LucideIcon } from "lucide-react";

type Props = {
  label: string;
  value: React.ReactNode;
  icon: LucideIcon;
  tone?: "blue" | "green" | "amber" | "red" | "purple" | "neutral";
};

const tones = {
  blue: "bg-blue-50 text-blue-600",
  green: "bg-emerald-50 text-emerald-600",
  amber: "bg-amber-50 text-amber-600",
  red: "bg-red-50 text-red-600",
  purple: "bg-purple-50 text-purple-600",
  neutral: "bg-surface-muted text-text-muted",
};

export const InventoryKpiCard: React.FC<Props> = ({ label, value, icon: Icon, tone = "blue" }) => (
  <div className="flex min-h-[104px] min-w-0 items-center justify-between gap-4 rounded-lg border border-border-subtle bg-white px-5 py-4 shadow-sm">
    <div className="min-w-0">
      <p className="truncate text-[10px] font-bold text-text-muted" title={label}>{label}</p>
      <p className="mt-2 truncate text-[23px] font-extrabold leading-none text-text-main tabular-nums" title={String(value)}>{value}</p>
    </div>
    <span className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-lg ${tones[tone]}`}>
      <Icon size={22} strokeWidth={2} />
    </span>
  </div>
);
