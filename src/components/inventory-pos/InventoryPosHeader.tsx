import React from "react";
import { Box, Search } from "lucide-react";

type Props = {
  propertyName: string;
  search: string;
  searchPlaceholder: string;
  onSearch: (value: string) => void;
  action?: React.ReactNode;
};

export const InventoryPosHeader: React.FC<Props> = ({
  propertyName,
  search,
  searchPlaceholder,
  onSearch,
  action,
}) => (
  <header className="border-b border-border-subtle bg-white px-6 py-5 lg:px-8">
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-5">
      <div className="flex min-w-0 items-center gap-4">
        <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-lg bg-blue-600 text-white shadow-lg shadow-blue-600/20">
          <Box size={29} strokeWidth={2.25} />
        </span>
        <div className="min-w-0">
          <h1 className="text-[24px] font-extrabold leading-tight text-text-main">INVENTÁRIO &amp; POS</h1>
          <p className="mt-1 flex min-w-0 items-center gap-2 text-[11px] font-semibold text-text-muted">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-blue-500" />
            <span className="truncate">{propertyName} · Ponto de venda e gestão de recursos</span>
          </p>
        </div>
      </div>

      <div className="flex min-w-0 flex-1 items-center justify-end gap-3 sm:flex-none">
        <label className="relative min-w-[210px] flex-1 sm:w-[300px] sm:flex-none">
          <Search className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-text-muted" size={17} />
          <input
            value={search}
            onChange={(event) => onSearch(event.target.value)}
            placeholder={searchPlaceholder}
            className="h-11 w-full rounded-lg border border-border-subtle bg-white pl-11 pr-4 text-[12px] font-semibold text-text-main shadow-sm outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
          />
        </label>
        {action}
      </div>
    </div>
  </header>
);
