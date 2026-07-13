import React, { useMemo } from "react";
import { AlertTriangle, Boxes, MapPin, Pencil, Repeat2, WalletCards } from "lucide-react";
import type { InventoryPosBootstrap, InventoryPosItem } from "../../../services/inventoryPosApiService";
import { InventoryKpiCard } from "../InventoryKpiCard";
import { InventoryEmptyState } from "../InventoryState";
import { InventoryStatusBadge } from "../InventoryStatusBadge";

type Props = {
  inventory: InventoryPosBootstrap;
  search: string;
  formatMoney: (cents: number) => string;
  onAdjust: (item?: InventoryPosItem) => void;
};
const formatDateTime = (value: string | null) => value
  ? new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" }).format(new Date(value))
  : "Sem movimentação";

export const InventoryStockView: React.FC<Props> = ({ inventory, search, formatMoney, onAdjust }) => {
  const rows = useMemo(() => inventory.items.filter((item) => {
    if (!item.stockControlled) return false;
    const term = search.trim().toLocaleLowerCase("pt-BR");
    return !term || item.name.toLocaleLowerCase("pt-BR").includes(term) || (item.sku || "").toLocaleLowerCase("pt-BR").includes(term);
  }), [inventory.items, search]);
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <InventoryKpiCard label="Valor em estoque" value={inventory.summary.totalStockValueCents === null ? "Protegido" : formatMoney(inventory.summary.totalStockValueCents)} icon={WalletCards} tone="neutral" />
        <InventoryKpiCard label="Itens com alerta" value={`${inventory.summary.lowStockCount} ${inventory.summary.lowStockCount === 1 ? "item" : "itens"}`} icon={AlertTriangle} tone={inventory.summary.lowStockCount > 0 ? "amber" : "neutral"} />
        <InventoryKpiCard label="Movimentações no mês" value={inventory.summary.monthMovementCount} icon={Repeat2} tone="blue" />
        <InventoryKpiCard label="Locais ativos" value={inventory.summary.activeLocationCount} icon={MapPin} tone="blue" />
      </div>
      <section className="overflow-hidden rounded-lg border border-border-subtle bg-white shadow-sm">
        <div className="flex items-center justify-between gap-3 border-b border-border-subtle px-6 py-5">
          <div>
            <h2 className="text-[16px] font-extrabold text-text-main">Visão de estoque</h2>
            <p className="mt-1 text-[10px] font-medium text-text-muted">Saldo materializado a partir do ledger de movimentações.</p>
          </div>
          {inventory.summary.lowStockCount > 0 && <InventoryStatusBadge tone="amber"><AlertTriangle size={12} className="mr-1" /> {inventory.summary.lowStockCount} abaixo do mínimo</InventoryStatusBadge>}
        </div>
        {rows.length === 0 ? (
          <InventoryEmptyState title="Nenhum estoque controlado" description="Cadastre um produto com controle de estoque ou revise a busca atual." />
        ) : (
          <div className="overflow-x-auto custom-scrollbar">
            <table className="w-full min-w-[940px] border-collapse text-left">
              <thead className="bg-surface-muted/45 text-[10px] font-bold text-text-muted"><tr><th className="px-6 py-4">Item</th><th className="px-5 py-4 text-right">Atual</th><th className="px-5 py-4 text-right">Mínimo</th><th className="px-5 py-4">Situação</th><th className="px-5 py-4">Última movimentação</th><th className="px-6 py-4 text-right">Ações</th></tr></thead>
              <tbody className="divide-y divide-border-subtle text-[11px]">
                {rows.map((item) => {
                  const stock = item.stock || 0;
                  const critical = stock <= 0;
                  const low = stock <= item.minimumStock;
                  return <tr key={item.id} className="hover:bg-blue-50/25">
                    <td className="px-6 py-4"><div className="flex items-center gap-3"><span className="flex h-10 w-10 items-center justify-center rounded-lg border border-border-subtle bg-surface-muted font-extrabold">{item.name.slice(0, 1)}</span><div><p className="text-[13px] font-extrabold text-text-main">{item.name}</p><p className="mt-1 text-[10px] text-text-muted">SKU: {item.sku || "não informado"}</p></div></div></td>
                    <td className={`px-5 py-4 text-right text-[13px] font-extrabold tabular-nums ${low ? "text-amber-600" : "text-emerald-600"}`}>{stock} {item.saleUnit}</td>
                    <td className="px-5 py-4 text-right font-bold text-text-main tabular-nums">{item.minimumStock} {item.saleUnit}</td>
                    <td className="px-5 py-4"><InventoryStatusBadge tone={critical ? "red" : low ? "amber" : "green"}>{critical ? "Crítico" : low ? "Baixo estoque" : "Estável"}</InventoryStatusBadge></td>
                    <td className="px-5 py-4 font-medium text-text-muted">{formatDateTime(item.lastMovementAt)}</td>
                    <td className="px-6 py-4 text-right">{inventory.capabilities.adjustStock && <button type="button" onClick={() => onAdjust(item)} className="inline-flex h-9 items-center gap-2 rounded-lg border border-border-subtle px-3 text-[11px] font-bold text-text-main hover:text-blue-600"><Pencil size={14} /> Ajustar</button>}</td>
                  </tr>;
                })}
              </tbody>
            </table>
          </div>
        )}
        <footer className="flex items-center gap-2 border-t border-border-subtle px-6 py-3 text-[10px] font-semibold text-text-muted"><Boxes size={14} /> {rows.length} item(ns) com controle</footer>
      </section>
    </div>
  );
};
