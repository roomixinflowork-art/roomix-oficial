import { useState, useCallback, useMemo } from "react";
import { ReportFiltersV2, DateBasisType, ComparisonType, GroupingType } from "../types";

export const computeReportRangeV2 = (preset: string): { from: string; to: string } => {
  const now = new Date();
  const toUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  let from = new Date(toUtc);

  switch (preset) {
    case "today":
      // from = to = today
      break;
    case "yesterday":
      from.setUTCDate(from.getUTCDate() - 1);
      toUtc.setUTCDate(toUtc.getUTCDate() - 1);
      break;
    case "7d":
      from.setUTCDate(from.getUTCDate() - 6);
      break;
    case "30d":
      from.setUTCDate(from.getUTCDate() - 29);
      break;
    case "month":
      from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
      break;
    case "last_month": {
      const year = now.getUTCMonth() === 0 ? now.getUTCFullYear() - 1 : now.getUTCFullYear();
      const month = now.getUTCMonth() === 0 ? 11 : now.getUTCMonth() - 1;
      from = new Date(Date.UTC(year, month, 1));
      const lastDay = new Date(Date.UTC(year, month + 1, 0));
      toUtc.setTime(lastDay.getTime());
      break;
    }
    case "year":
      from = new Date(Date.UTC(now.getUTCFullYear(), 0, 1));
      break;
    default:
      from.setUTCDate(from.getUTCDate() - 29); // fallback to 30d
  }

  return {
    from: from.toISOString().slice(0, 10),
    to: toUtc.toISOString().slice(0, 10),
  };
};

export const useReportFilters = (initialPropertyId?: string) => {
  const defaultRange = useMemo(() => computeReportRangeV2("30d"), []);
  const [activePeriod, setActivePeriod] = useState<string>("30d");

  const [filters, setFilters] = useState<ReportFiltersV2>(() => ({
    propertyId: initialPropertyId,
    from: defaultRange.from,
    to: defaultRange.to,
    dateBasis: "stay",
    comparison: "none",
    grouping: "daily",
    page: 1,
    pageSize: 10,
  }));

  const setPresetPeriod = useCallback((preset: string) => {
    setActivePeriod(preset);
    const range = computeReportRangeV2(preset);
    setFilters((prev) => ({
      ...prev,
      from: range.from,
      to: range.to,
      page: 1,
    }));
  }, []);

  const setCustomRange = useCallback((from: string, to: string) => {
    setActivePeriod("custom");
    setFilters((prev) => ({
      ...prev,
      from,
      to,
      page: 1,
    }));
  }, []);

  const setFilterField = useCallback((key: keyof ReportFiltersV2, value: any) => {
    setFilters((prev) => ({
      ...prev,
      [key]: value,
      // Reset page to 1 on filter changes
      ...(key !== "page" ? { page: 1 } : {}),
    }));
  }, []);

  const resetFilters = useCallback(() => {
    setActivePeriod("30d");
    setFilters({
      propertyId: initialPropertyId,
      from: defaultRange.from,
      to: defaultRange.to,
      dateBasis: "stay",
      comparison: "none",
      grouping: "daily",
      page: 1,
      pageSize: 10,
    });
  }, [initialPropertyId, defaultRange]);

  return {
    filters,
    activePeriod,
    setFilters,
    setPresetPeriod,
    setCustomRange,
    setFilterField,
    resetFilters,
  };
};
