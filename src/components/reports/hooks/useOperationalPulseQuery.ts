import { useCallback, useEffect, useRef, useState } from "react";
import { fetchOperationalPulse } from "../../../services/reportsService";

export const useOperationalPulseQuery = (propertyId: string, enabled = true) => {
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
      const result = await fetchOperationalPulse(propertyId);
      if (requestId === requestIdRef.current) setData(result);
    } catch (err: any) {
      if (requestId === requestIdRef.current) setError(err?.code || "pulse.error");
    } finally {
      if (requestId === requestIdRef.current) setLoading(false);
    }
  }, [enabled, propertyId]);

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
