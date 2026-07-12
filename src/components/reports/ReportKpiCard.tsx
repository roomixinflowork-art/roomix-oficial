import React from "react";
import { ArrowUpRight, ArrowDownRight, Minus } from "lucide-react";
import { KpiCardData } from "./types";
import { ReportMetricTooltip } from "./ReportMetricTooltip";

interface ReportKpiCardProps {
  card: KpiCardData;
  onDrillDown?: (section: string) => void;
}

export const ReportKpiCard: React.FC<ReportKpiCardProps> = ({ card, onDrillDown }) => {
  const Icon = card.icon;
  const isClickable = Boolean(card.drillDownSection && onDrillDown);

  const renderDelta = () => {
    if (card.comparisonDelta === undefined || Number.isNaN(card.comparisonDelta)) {
      return null;
    }

    const state = card.comparisonState || "neutral";
    const deltaVal = Math.abs(card.comparisonDelta);
    const deltaStr = `${deltaVal.toFixed(1)}%`;

    let colorClass = "text-text-muted bg-surface-muted";
    let ArrowIcon = Minus;

    if (state === "positive") {
      colorClass = "text-state-inhouse bg-state-inhouse/10";
      ArrowIcon = ArrowUpRight;
    } else if (state === "negative") {
      colorClass = "text-state-unpaid bg-state-unpaid/10";
      ArrowIcon = ArrowDownRight;
    }

    return (
      <div className={`flex items-center gap-1 rounded-full px-2 py-1 text-[9px] font-extrabold ${colorClass}`}>
        <ArrowIcon size={10} />
        <span>{deltaStr}</span>
      </div>
    );
  };

  return (
    <div
      onClick={() => isClickable && onDrillDown && onDrillDown(card.drillDownSection!)}
      onKeyDown={(event) => {
        if (isClickable && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          onDrillDown?.(card.drillDownSection!);
        }
      }}
      role={isClickable ? "button" : undefined}
      tabIndex={isClickable ? 0 : undefined}
      className={`min-w-0 rounded-[18px] border border-border-subtle bg-white p-4 shadow-sm transition-all duration-200 ${
        card.prominence === "primary" ? "lg:p-5" : ""
      } ${
        isClickable ? "cursor-pointer hover:border-blue-200 hover:shadow-md" : ""
      }`}
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-surface-muted/60 ${card.accentClass || "text-text-main"}`}>
          <Icon size={17} />
        </div>
        {renderDelta()}
      </div>
      <div className="flex min-w-0 items-center">
        <p className="min-h-7 break-words text-[11px] font-bold leading-snug text-text-muted" title={card.label}>
          {card.label}
        </p>
        <ReportMetricTooltip metricKey={card.tooltipKey} />
      </div>
      <p className={`${card.prominence === "primary" ? "text-[24px]" : "text-[20px]"} mt-2 min-w-0 break-words font-black leading-tight text-text-main tabular-nums`} title={String(card.value)}>
        {card.value}
      </p>
      {card.comparisonLabel && (
        <p className="mt-2 text-[10px] font-semibold text-text-muted">
          vs. {card.comparisonLabel}
        </p>
      )}
    </div>
  );
};
export default ReportKpiCard;
