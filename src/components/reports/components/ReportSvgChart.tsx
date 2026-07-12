import React, { useId, useState } from "react";

interface DataPoint {
  label: string;
  value: number;
  comparisonValue?: number;
}

interface ReportSvgChartProps {
  data: DataPoint[];
  type?: "line" | "area" | "bar";
  height?: number;
  currencySymbol?: string;
  valueType?: "currency" | "percentage" | "number";
  formatCurrencyFn: (val: number, cur: string) => string;
}

export const ReportSvgChart: React.FC<ReportSvgChartProps> = ({
  data,
  type = "line",
  height = 220,
  currencySymbol = "BRL",
  valueType = "number",
  formatCurrencyFn,
}) => {
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const gradientId = useId().replace(/:/g, "");

  if (!data || data.length === 0) {
    return (
      <div className="flex h-56 w-full items-center justify-center rounded-xl border border-dashed border-border-subtle bg-surface-muted/20 px-6 text-center text-[11px] font-medium text-text-muted">
        Nenhum dado encontrado para o período selecionado.
      </div>
    );
  }

  const width = 600;
  const paddingLeft = 60;
  const paddingRight = 20;
  const paddingTop = 20;
  const paddingBottom = 30;

  const chartWidth = width - paddingLeft - paddingRight;
  const chartHeight = height - paddingTop - paddingBottom;

  // Find max value to scale Y axis
  const vals = data.flatMap((d) => [d.value, d.comparisonValue ?? 0]);
  let maxVal = Math.max(...vals);
  if (maxVal <= 0) maxVal = 100; // avoid divide-by-zero

  // Round max value to nice interval
  const magnitude = Math.pow(10, Math.floor(Math.log10(maxVal)));
  const yAxisMax = Math.ceil(maxVal / (magnitude / 2)) * (magnitude / 2) || maxVal;

  const getCoordinates = (val: number, index: number) => {
    const x = paddingLeft + (index / Math.max(1, data.length - 1)) * chartWidth;
    const y = paddingTop + chartHeight - (val / yAxisMax) * chartHeight;
    return { x, y };
  };

  const formatYValue = (val: number) => {
    if (valueType === "currency") {
      return formatCurrencyFn(val, currencySymbol);
    }
    if (valueType === "percentage") {
      return `${val.toFixed(0)}%`;
    }
    return val.toLocaleString("pt-BR", { maximumFractionDigits: 0 });
  };

  // Generate paths
  let primaryPath = "";
  let primaryArea = "";
  let comparisonPath = "";

  data.forEach((d, index) => {
    const { x, y } = getCoordinates(d.value, index);
    if (index === 0) {
      primaryPath = `M ${x} ${y}`;
      primaryArea = `M ${x} ${paddingTop + chartHeight} L ${x} ${y}`;
    } else {
      primaryPath += ` L ${x} ${y}`;
      primaryArea += ` L ${x} ${y}`;
    }
    if (index === data.length - 1) {
      primaryArea += ` L ${x} ${paddingTop + chartHeight} Z`;
    }

    if (d.comparisonValue !== undefined) {
      const compCoords = getCoordinates(d.comparisonValue, index);
      if (index === 0) {
        comparisonPath = `M ${compCoords.x} ${compCoords.y}`;
      } else {
        comparisonPath += ` L ${compCoords.x} ${compCoords.y}`;
      }
    }
  });

  // Calculate ticks
  const ticksCount = 4;
  const yTicks = Array.from({ length: ticksCount + 1 }, (_, i) => (yAxisMax / ticksCount) * i);

  return (
    <div className="relative w-full">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-auto overflow-visible select-none"
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#1478ff" stopOpacity="0.18" />
            <stop offset="100%" stopColor="#1478ff" stopOpacity="0.01" />
          </linearGradient>
        </defs>

        {/* Horizontal grid lines */}
        {yTicks.map((tick, index) => {
          const y = paddingTop + chartHeight - (tick / yAxisMax) * chartHeight;
          return (
            <g key={index}>
              <line
                x1={paddingLeft}
                y1={y}
                x2={width - paddingRight}
                y2={y}
                stroke="#e8edf5"
                strokeWidth={1}
              />
              <text
                x={paddingLeft - 8}
                y={y + 3}
                textAnchor="end"
                className="text-[9px] font-black text-text-muted/60 tracking-wider fill-current"
              >
                {formatYValue(tick)}
              </text>
            </g>
          );
        })}

        {/* Comparison Line (Dashed) */}
        {comparisonPath && (
          <path
            d={comparisonPath}
            fill="none"
            stroke="#8b95a7"
            strokeWidth={1.5}
            strokeDasharray="4 4"
            opacity={0.6}
          />
        )}

        {/* Primary Line and Area */}
        {primaryPath && (
          <>
            <path
              d={primaryArea}
              fill={`url(#${gradientId})`}
            />
            <path
              d={primaryPath}
              fill="none"
              stroke="#1478ff"
              strokeWidth={2.5}
            />
          </>
        )}

        {/* Render markers and hover columns */}
        {data.map((d, index) => {
          const { x, y } = getCoordinates(d.value, index);
          const isHovered = hoveredIndex === index;

          return (
            <g key={index}>
              {/* Vertical line indicator on hover */}
              {isHovered && (
                <line
                  x1={x}
                  y1={paddingTop}
                  x2={x}
                  y2={paddingTop + chartHeight}
                  stroke="#1478ff"
                  strokeWidth={1}
                  strokeDasharray="2 2"
                  opacity={0.3}
                />
              )}

              {/* Data points */}
              {isHovered && (
                <circle
                  cx={x}
                  cy={y}
                  r={4}
                  className="fill-text-vibrant stroke-white stroke-2"
                />
              )}

              {/* Transparent columns for hover trigger */}
              <rect
                x={x - (chartWidth / data.length) / 2}
                y={paddingTop}
                width={chartWidth / data.length}
                height={chartHeight}
                fill="transparent"
                onMouseEnter={() => setHoveredIndex(index)}
                onMouseLeave={() => setHoveredIndex(null)}
                className="cursor-pointer"
              />
            </g>
          );
        })}

        {/* X Axis Labels (Render start, middle, end ticks) */}
        {data.length > 0 && (
          <g>
            {/* Start label */}
            <text
              x={paddingLeft}
              y={height - 6}
              textAnchor="start"
              className="text-[9px] font-black text-text-muted fill-current"
            >
              {data[0].label}
            </text>

            {/* Middle label */}
            {data.length > 2 && (
              <text
                x={paddingLeft + chartWidth / 2}
                y={height - 6}
                textAnchor="middle"
                className="text-[9px] font-black text-text-muted fill-current"
              >
                {data[Math.floor(data.length / 2)].label}
              </text>
            )}

            {/* End label */}
            <text
              x={width - paddingRight}
              y={height - 6}
              textAnchor="end"
              className="text-[9px] font-black text-text-muted fill-current"
            >
              {data[data.length - 1].label}
            </text>
          </g>
        )}
      </svg>

      {/* Floating HTML HTML Tooltip */}
      {hoveredIndex !== null && data[hoveredIndex] && (
        <div
          className="pointer-events-none absolute z-20 rounded-xl bg-text-main p-3 text-[10px] text-white shadow-xl transition-all duration-100"
          style={{
            left: `${((getCoordinates(data[hoveredIndex].value, hoveredIndex).x - paddingLeft) / chartWidth) * 80 + 10}%`,
            top: "10%",
          }}
        >
          <p className="font-black uppercase tracking-wider mb-1 opacity-70">
            {data[hoveredIndex].label}
          </p>
          <p className="font-bold flex items-center gap-1">
            <span>Período atual:</span>
            <span className="text-white font-black">{formatYValue(data[hoveredIndex].value)}</span>
          </p>
          {data[hoveredIndex].comparisonValue !== undefined && (
            <p className="font-medium text-white/70 flex items-center gap-1 mt-0.5">
              <span>Comparado:</span>
              <span className="font-bold">{formatYValue(data[hoveredIndex].comparisonValue!)}</span>
            </p>
          )}
        </div>
      )}
    </div>
  );
};
export default ReportSvgChart;
