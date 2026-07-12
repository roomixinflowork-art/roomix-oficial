import { useState, useEffect, useCallback, useRef } from "react";
import { fetchReportV2 } from "../../../services/reportsService";
import { ReportFiltersV2 } from "../types";

export const useReportQuery = (
  propertyId: string,
  type: string,
  filters: ReportFiltersV2,
  enabled = true
) => {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const filterRef = useRef(filters);

  useEffect(() => {
    filterRef.current = filters;
  }, [filters]);

  const fetchData = useCallback(async (signal?: AbortSignal) => {
    if (!propertyId || !type) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetchReportV2(propertyId, type, filterRef.current, signal);
      setData(res);
    } catch (err: any) {
      if (err.name === "AbortError") {
        return; // cancelled
      }
      setError(err?.code || "reports.error");
    } finally {
      setLoading(false);
    }
  }, [propertyId, type]);

  useEffect(() => {
    if (!enabled) {
      setData(null);
      setError(null);
      setLoading(false);
      return;
    }

    const abortController = new AbortController();
    fetchData(abortController.signal);

    return () => {
      abortController.abort();
    };
  }, [propertyId, type, fetchData, enabled, filters.from, filters.to, filters.dateBasis, filters.comparison, filters.grouping, filters.status, filters.source, filters.channel, filters.roomTypeId, filters.roomId, filters.paymentStatus, filters.search, filters.page, filters.pageSize]);

  return {
    data,
    loading,
    error,
    refetch: () => fetchData(),
  };
};
