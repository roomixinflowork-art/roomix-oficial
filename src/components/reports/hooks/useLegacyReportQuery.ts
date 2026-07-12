import { useCallback, useEffect, useRef, useState } from "react";
import { fetchReport, ReportType } from "../../../services/reportsService";
import { ReportFiltersV2 } from "../types";

export const useLegacyReportQuery = (
  propertyId: string,
  type: ReportType,
  filters: ReportFiltersV2,
  enabled = true,
) => {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestIdRef = useRef(0);

  const fetchData = useCallback(async () => {
    if (!propertyId || !enabled) return;
    const requestId = ++requestIdRef.current;
    setLoading(true);
    setError(null);
    try {
      const result = await fetchReport(
        propertyId,
        type,
        { from: filters.from, to: filters.to },
        { status: filters.status, source: filters.source },
      );
      if (requestId === requestIdRef.current) setData(result);
    } catch (err: any) {
      if (requestId === requestIdRef.current) {
        setError(err?.code || "reports.error");
      }
    } finally {
      if (requestId === requestIdRef.current) setLoading(false);
    }
  }, [enabled, filters.from, filters.source, filters.status, filters.to, propertyId, type]);

  useEffect(() => {
    if (!enabled) {
      requestIdRef.current += 1;
      setData(null);
      setError(null);
      setLoading(false);
      return;
    }
    void fetchData();
    return () => {
      requestIdRef.current += 1;
    };
  }, [enabled, fetchData]);

  return { data, loading, error, refetch: fetchData };
};
