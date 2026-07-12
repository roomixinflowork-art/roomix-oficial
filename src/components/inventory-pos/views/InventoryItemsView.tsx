import React, { useMemo, useState } from "react";
import { Edit3, MoreVertical, Package, Plus, Settings2 } from "lucide-react";
import type { InventoryPosBootstrap, InventoryPosItem } from "../../../services/inventoryPosApiService";
import { InventoryEmptyState } from "../InventoryState";
import { InventoryStatusBadge } from "../InventoryStatusBadge";

type Props = {
  items: InventoryPosItem[];
  search: string;
  capabilities: InventoryPosBootstrap["capabilities"];
  formatMoney: (cents: number) => string;
  onNew: () => void;
  onEdit: (item: InventoryPosItem) => void;
  onToggleActive: (item: InventoryPosItem) => void;
};

export const InventoryItemsView: React.FC<Props> = ({
  items,
  search,
  capabilities,
  formatMoney,
  onNew,
  onEdit,
  onToggleActive,
}) => {
  const [type, setType] = useState<"all" | "product" | "service">("all");
  const [menuId, setMenuId] = useState<string | null>(null);
  const visible = useMemo(() => {
    const term = search.trim().toLocaleLowerCase("pt-BR");
    return items.filter((item) => {
      if (type !== "all" && item.type !== type) return false;
      if (!term) return true;
      return [item.name, item.sku || "", item.category].some((value) => value.toLocaleLowerCase("pt-BR").includes(term));
    });
  }, [items, search, type]);

  return (
    <section className="overflow-hidden rounded-lg border border-border-subtle bg-white shadow-sm">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 border-b border-border-subtle px-5 py-4">
        <div className="flex flex-wrap items-center gap-2">
          {[
            ["all", "Todos"],
            ["product", "Produtos"],
            ["service", "Serviços"],
          ].map(([value, label]) => (
            <button
              key={value}
              type="button"
              onClick={() => setType(value as typeof type)}
              className={`h-9 rounded-lg border px-4 text-[11px] font-bold transition ${
                type === value ? "border-blue-600 bg-blue-600 text-white" : "border-border-subtle bg-white text-text-muted hover:text-text-main"
              }`}
            >
              {label}
            </button>
          ))}
          <span className="ml-1 inline-flex h-9 items-center gap-2 rounded-lg border border-border-subtle bg-surface-muted/60 px-3 text-[11px] font-bold text-text-main">
            <span className="h-2 w-2 rounded-full bg-emerald-500" />
            {items.filter((item) => item.active).length} ativos
          </span>
        </div>
        <button type="button" title="Opções de visualização" aria-label="Opções de visualização" className="flex h-9 w-9 items-center justify-center rounded-lg border border-border-subtle text-text-muted hover:text-text-main">
          <Settings2 size={16} />
        </button>
      </div>

      {visible.length === 0 ? (
        <InventoryEmptyState
          title={items.length === 0 ? "Nenhum item cadastrado" : "Nenhum item encontrado"}
          description={items.length === 0 ? "Cadastre o primeiro produto ou serviço desta propriedade." : "Revise a busca ou os filtros aplicados."}
          action={capabilities.manageItems ? (
            <button type="button" onClick={onNew} className="inline-flex h-10 items-center gap-2 rounded-lg bg-blue-600 px-4 text-[11px] font-bold text-white">
              <Plus size={16} /> Novo item
            </button>
          ) : undefined}
        />
      ) : (
        <div className="overflow-x-auto custom-scrollbar">
          <table className="w-full min-w-[930px] border-collapse text-left">
            <thead className="bg-surface-muted/45 text-[10px] font-bold text-text-muted">
              <tr>
                <th className="px-6 py-4">Item</th>
                <th className="px-5 py-4">Tipo</th>
                <th className="px-5 py-4">Categoria</th>
                <th className="px-5 py-4 text-right">Preço</th>
                <th className="px-5 py-4">Estoque</th>
                <th className="px-5 py-4">Disponibilidade</th>
                <th className="px-6 py-4 text-right">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle text-[11px]">
              {visible.map((item) => (
                <tr key={item.id} className="hover:bg-blue-50/25">
                  <td className="px-6 py-4">
                    <div className="flex items-center gap-3">
                      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-border-subtle bg-surface-muted text-[15px] font-extrabold text-text-main">
                        {item.name.slice(0, 1).toUpperCase() || <Package size={18} />}
                      </span>
                      <div className="min-w-0">
                        <p className="max-w-[260px] truncate text-[13px] font-extrabold text-text-main" title={item.name}>{item.name}</p>
                        <p className="mt-1 text-[10px] font-medium text-text-muted">SKU: {item.sku || "não informado"}</p>
                        {!item.active && <span className="mt-1 inline-block text-[9px] font-bold text-red-600">Inativo</span>}
                      </div>
                    </div>
                  </td>
                  <td className="px-5 py-4"><InventoryStatusBadge tone={item.type === "product" ? "blue" : "green"}>{item.type === "product" ? "Produto" : "Serviço"}</InventoryStatusBadge></td>
                  <td className="px-5 py-4"><InventoryStatusBadge>{item.category}</InventoryStatusBadge></td>
                  <td className="px-5 py-4 text-right text-[13px] font-extrabold text-text-main tabular-nums">{formatMoney(item.promotionalPriceCents ?? item.priceCents)}</td>
                  <td className="px-5 py-4">
                    {item.stockControlled ? (
                      <div>
                        <p className={`font-extrabold tabular-nums ${(item.stock || 0) <= item.minimumStock ? "text-amber-600" : "text-emerald-600"}`}>{item.stock ?? 0} {item.saleUnit}</p>
                        <p className="mt-1 text-[10px] text-text-muted">Mínimo {item.minimumStock}</p>
                      </div>
                    ) : <span className="text-[10px] font-semibold text-text-muted">Não controlado</span>}
                  </td>
                  <td className="px-5 py-4">
                    <div className="flex max-w-[260px] flex-wrap gap-1.5">
                      {item.availability.pos && <InventoryStatusBadge tone="blue">PDV</InventoryStatusBadge>}
                      {item.availability.minibar && <InventoryStatusBadge tone="purple">Frigobar</InventoryStatusBadge>}
                      {item.availability.reception && <InventoryStatusBadge tone="amber">Recepção</InventoryStatusBadge>}
                      {!item.availability.pos && !item.availability.minibar && !item.availability.reception && <span className="text-[10px] text-text-muted">Sem canal ativo</span>}
                    </div>
                  </td>
                  <td className="relative px-6 py-4 text-right">
                    <div className="inline-flex items-center gap-2">
                      {capabilities.manageItems && (
                        <button type="button" onClick={() => onEdit(item)} className="inline-flex h-9 items-center gap-2 rounded-lg border border-border-subtle px-3 text-[11px] font-bold text-text-main hover:border-blue-300 hover:text-blue-600">
                          <Edit3 size={14} /> Editar
                        </button>
                      )}
                      <button type="button" onClick={() => setMenuId((current) => current === item.id ? null : item.id)} title="Mais ações" aria-label={`Mais ações para ${item.name}`} className="flex h-9 w-9 items-center justify-center rounded-lg border border-border-subtle text-text-muted hover:text-text-main">
                        <MoreVertical size={16} />
                      </button>
                    </div>
                    {menuId === item.id && (
                      <div className="absolute right-6 top-14 z-20 w-44 rounded-lg border border-border-subtle bg-white p-1.5 text-left shadow-xl">
                        {capabilities.manageItems ? (
                          <button type="button" onClick={() => { setMenuId(null); onToggleActive(item); }} className="w-full rounded-md px-3 py-2 text-[11px] font-bold text-text-main hover:bg-surface-muted">
                            {item.active ? "Desativar item" : "Ativar item"}
                          </button>
                        ) : <p className="px-3 py-2 text-[10px] text-text-muted">Somente consulta</p>}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <footer className="flex items-center justify-between border-t border-border-subtle px-6 py-3 text-[10px] font-semibold text-text-muted">
        <span>Mostrando {visible.length} de {items.length} itens</span>
        <span>Página 1</span>
      </footer>
    </section>
  );
};
