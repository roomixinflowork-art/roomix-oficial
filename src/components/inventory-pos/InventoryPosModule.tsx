import React, { useCallback, useEffect, useMemo, useState } from "react";
import { BarChart3, Boxes, Download, History, Package, Plus, RefreshCw, ShoppingCart, SlidersHorizontal } from "lucide-react";
import { inventoryPosApiService, type InventoryPosBootstrap, type InventoryPosItem, type InventoryPosLocation } from "../../services/inventoryPosApiService";
import { InventoryPosHeader } from "./InventoryPosHeader";
import { InventoryPosNavigation } from "./InventoryPosNavigation";
import { InventoryErrorState, InventoryLoadingState } from "./InventoryState";
import { InventoryItemModal } from "./items/InventoryItemModal";
import { StockAdjustmentModal } from "./stock/StockAdjustmentModal";
import type { InventoryPosTab, InventoryTabDefinition } from "./types";
import { InventoryHistoryView } from "./views/InventoryHistoryView";
import { InventoryItemsView } from "./views/InventoryItemsView";
import { InventoryReportsView } from "./views/InventoryReportsView";
import { InventorySalesView } from "./views/InventorySalesView";
import { InventoryStockView } from "./views/InventoryStockView";
import { inventoryPosErrorMessage } from "./inventoryPosErrorMessage";

type Props = {
  property: { id: string; name?: string; currency?: string; [key: string]: unknown };
  showToast: (message: string, type?: string) => void;
  isReadOnly?: boolean;
  guardAction?: (name: string, moduleId: string, severity: string, callback: () => void) => void;
};

const actionClass = "inline-flex h-11 items-center gap-2 rounded-lg bg-blue-600 px-5 text-[11px] font-extrabold text-white shadow-sm transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-45";

export const InventoryPosModule: React.FC<Props> = ({ property, showToast, isReadOnly = false, guardAction }) => {
  const [activeTab, setActiveTab] = useState<InventoryPosTab>("items");
  const [search, setSearch] = useState("");
  const [inventory, setInventory] = useState<InventoryPosBootstrap | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [editingItem, setEditingItem] = useState<InventoryPosItem | null | undefined>(undefined);
  const [adjustingItem, setAdjustingItem] = useState<InventoryPosItem | null | undefined>(undefined);
  const [checkoutSignal, setCheckoutSignal] = useState(0);
  const [salesSummary, setSalesSummary] = useState({ totalCents: 0, count: 0 });
  const [refreshToken, setRefreshToken] = useState(0);
  const propertyName = property.name || "Propriedade";

  const formatMoney = useCallback((cents: number) => new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: typeof property.currency === "string" ? property.currency : "BRL",
  }).format(cents / 100), [property.currency]);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    setFailed(false);
    try {
      setInventory(await inventoryPosApiService.getBootstrap(property.id));
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, [property.id]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { setSearch(""); }, [activeTab]);

  const capabilities = useMemo(() => inventory ? {
    ...inventory.capabilities,
    manageItems: inventory.capabilities.manageItems && !isReadOnly,
    adjustStock: inventory.capabilities.adjustStock && !isReadOnly,
    createSale: inventory.capabilities.createSale && !isReadOnly,
    applyDiscount: inventory.capabilities.applyDiscount && !isReadOnly,
    cancelSale: inventory.capabilities.cancelSale && !isReadOnly,
  } : null, [inventory, isReadOnly]);

  const guarded = (name: string, severity: "operational" | "financial" | "structural", callback: () => void) => {
    if (guardAction) guardAction(name, "inventory", severity, callback);
    else callback();
  };

  const notifyChanged = useCallback(async () => {
    await load(true);
    setRefreshToken((value) => value + 1);
  }, [load]);

  const createLocation = async (name: string): Promise<InventoryPosLocation> => {
    try {
      const location = await inventoryPosApiService.createLocation(property.id, { name, isDefault: !inventory?.locations.length });
      setInventory((current) => current ? {
        ...current,
        locations: [...current.locations, location],
        summary: { ...current.summary, activeLocationCount: current.summary.activeLocationCount + 1 },
      } : current);
      showToast("Local de estoque criado.", "success");
      return location;
    } catch (cause) {
      throw new Error(inventoryPosErrorMessage(cause, "Não foi possível criar o local."));
    }
  };

  const saveItem = async (payload: Record<string, unknown>) => {
    try {
      if (editingItem) await inventoryPosApiService.updateItem(property.id, editingItem.id, payload);
      else await inventoryPosApiService.createItem(property.id, payload);
      showToast(editingItem ? "Item atualizado com sucesso." : "Item criado com sucesso.", "success");
      setEditingItem(undefined);
      await notifyChanged();
    } catch (cause) {
      throw new Error(inventoryPosErrorMessage(cause, "Não foi possível salvar o item."));
    }
  };

  const toggleItem = async (item: InventoryPosItem) => {
    try {
      await inventoryPosApiService.updateItem(property.id, item.id, { active: !item.active });
      showToast(item.active ? "Item desativado." : "Item ativado.", "success");
      await notifyChanged();
    } catch (cause) {
      showToast(inventoryPosErrorMessage(cause, "Não foi possível alterar o item."), "error");
    }
  };

  const adjustStock = async (payload: Record<string, unknown>) => {
    try {
      await inventoryPosApiService.adjustStock(property.id, payload);
      showToast("Movimentação registrada com sucesso.", "success");
      setAdjustingItem(undefined);
      await notifyChanged();
    } catch (cause) {
      throw new Error(inventoryPosErrorMessage(cause, "Não foi possível registrar a movimentação."));
    }
  };

  const tabs: InventoryTabDefinition[] = [
    { id: "items", label: "Produtos & serviços", icon: Package },
    { id: "stock", label: "Estoque", icon: Boxes },
    { id: "sales", label: "Vendas & consumos", icon: ShoppingCart, locked: !capabilities?.createSale, lockLabel: "Seu perfil não permite criar vendas" },
    { id: "history", label: "Histórico", icon: History, locked: !inventory?.capabilities.viewHistory, lockLabel: "Seu perfil não permite consultar o histórico" },
    { id: "reports", label: "Relatórios", icon: BarChart3, locked: !inventory?.capabilities.viewReports, lockLabel: "Seu perfil não permite consultar relatórios" },
  ];

  const exportData = () => window.location.assign(inventoryPosApiService.exportUrl(property.id, {}));
  const searchPlaceholder = activeTab === "items" ? "Buscar item ou SKU" : activeTab === "stock" ? "Buscar no estoque" : activeTab === "sales" ? "Buscar para vender" : "Buscar nos registros";
  let action: React.ReactNode = null;
  if (activeTab === "items" && capabilities?.manageItems) action = <button type="button" onClick={() => guarded("Criar item", "operational", () => setEditingItem(null))} className={actionClass}><Plus size={17} /> Novo item</button>;
  if (activeTab === "stock" && capabilities?.adjustStock) action = <button type="button" onClick={() => guarded("Ajustar estoque", "operational", () => setAdjustingItem(null))} className={actionClass}><Plus size={17} /> Ajustar estoque</button>;
  if (activeTab === "sales" && capabilities?.createSale) action = <button type="button" disabled={salesSummary.count === 0} onClick={() => guarded("Finalizar venda", "financial", () => setCheckoutSignal((value) => value + 1))} className={actionClass}><ShoppingCart size={17} /> Checkout {salesSummary.count > 0 ? formatMoney(salesSummary.totalCents) : ""}</button>;
  if ((activeTab === "history" || activeTab === "reports") && inventory?.capabilities.exportData) action = <button type="button" onClick={exportData} className={actionClass}><Download size={17} /> Exportar</button>;

  return <div className="min-h-full bg-slate-50/75">
    <InventoryPosHeader propertyName={propertyName} search={search} searchPlaceholder={searchPlaceholder} onSearch={setSearch} action={<div className="flex items-center gap-2"><button type="button" onClick={() => void notifyChanged()} title="Atualizar" aria-label="Atualizar" className="flex h-11 w-11 items-center justify-center rounded-lg border border-border-subtle bg-white text-text-muted hover:text-blue-600"><RefreshCw size={17} /></button>{action}</div>} />
    <InventoryPosNavigation tabs={tabs} active={activeTab} onChange={setActiveTab} />
    <main className="w-full p-5 lg:p-7">
      {loading && !inventory ? <InventoryLoadingState /> : failed || !inventory || !capabilities ? <InventoryErrorState onRetry={() => void load()} /> : <>
        {activeTab === "items" && <InventoryItemsView items={inventory.items} search={search} capabilities={capabilities} formatMoney={formatMoney} onNew={() => guarded("Criar item", "operational", () => setEditingItem(null))} onEdit={(item) => guarded("Editar item", "operational", () => setEditingItem(item))} onToggleActive={(item) => guarded(item.active ? "Desativar item" : "Ativar item", "operational", () => void toggleItem(item))} />}
        {activeTab === "stock" && <InventoryStockView inventory={{ ...inventory, capabilities }} search={search} formatMoney={formatMoney} onAdjust={(item) => guarded("Ajustar estoque", "operational", () => setAdjustingItem(item || null))} />}
        {activeTab === "sales" && <InventorySalesView propertyId={property.id} inventory={{ ...inventory, capabilities }} search={search} formatMoney={formatMoney} checkoutSignal={checkoutSignal} onCartSummary={(totalCents, count) => setSalesSummary((current) => current.totalCents === totalCents && current.count === count ? current : { totalCents, count })} onCompleted={notifyChanged} showToast={showToast} />}
        {activeTab === "history" && <InventoryHistoryView propertyId={property.id} search={search} canCancel={capabilities.cancelSale} formatMoney={formatMoney} refreshToken={refreshToken} onChanged={notifyChanged} showToast={showToast} />}
        {activeTab === "reports" && <InventoryReportsView propertyId={property.id} search={search} formatMoney={formatMoney} refreshToken={refreshToken} />}
      </>}
    </main>
    {editingItem !== undefined && <InventoryItemModal item={editingItem} propertyName={propertyName} locations={inventory?.locations || []} canViewCost={Boolean(inventory?.capabilities.viewCost)} onClose={() => setEditingItem(undefined)} onSubmit={saveItem} onCreateLocation={createLocation} />}
    {adjustingItem !== undefined && <StockAdjustmentModal propertyName={propertyName} items={inventory?.items || []} locations={inventory?.locations || []} initialItem={adjustingItem} onClose={() => setAdjustingItem(undefined)} onSubmit={adjustStock} onCreateLocation={createLocation} />}
  </div>;
};
