import React from "react";

export const ReportSkeleton: React.FC<{ table?: boolean }> = ({ table = false }) => (
  <div className="space-y-5" aria-label="Carregando relatório">
    <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
      {Array.from({ length: 4 }).map((_, index) => (
        <div key={index} className="h-28 animate-pulse rounded-[18px] border border-border-subtle bg-surface-muted/50" />
      ))}
    </div>
    <div className="animate-pulse rounded-[20px] border border-border-subtle bg-white p-5">
      <div className="mb-5 h-5 w-48 rounded bg-surface-muted" />
      <div className={`${table ? "h-72" : "h-64"} rounded-xl bg-surface-muted/50`} />
    </div>
  </div>
);

export default ReportSkeleton;
