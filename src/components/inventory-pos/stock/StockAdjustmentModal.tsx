import React, { useMemo, useState } from "react";
import { ArrowDownToLine, ArrowUpFromLine, Plus, Save } from "lucide-react";
import type { InventoryPosItem, InventoryPosLocation } from "../../../services/inventoryPosApiService";
import { InventoryField, InventoryModalShell, inventoryInputClass } from "../InventoryModalShell";

type Props = {
  propertyName: string;
  items: InventoryPosItem[];
  locations: InventoryPosLocation[];
  initialItem: InventoryPosItem | null;
  onClose: () => void;
  onSubmit: (payload: Record<string, unknown>) => Promise<void>;
  onCreateLocation: (name: string) => Promise<InventoryPosLocation>;
};

export const StockAdjustmentModal: React.FC<Props> = ({ propertyName, items, locations, initialItem, onClose, onSubmit, onCreateLocation }) => {
  const stockItems = useMemo(() => items.filter((item) => item.active && item.stockControlled), [items]);
  const [itemId, setItemId] = useState(initialItem?.id || stockItems[0]?.id || "");
  const selectedItem = stockItems.find((item) => item.id === itemId) || null;
  const [locationId, setLocationId] = useState(initialItem?.defaultLocationId || locations.find((location) => location.isDefault)?.id || locations[0]?.id || "");
  const [type, setType] = useState("entry");
  const [direction, setDirection] = useState<"in" | "out">("in");
  const [quantity, setQuantity] = useState("1");
  const [reason, setReason] = useState("");
  const [newLocation, setNewLocation] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const chooseType = (next: string) => {
    setType(next);
    if (next === "entry" || next === "replenishment") setDirection("in");
    if (next === "exit" || next === "loss") setDirection("out");
  };

  const submit = async () => {
    const parsedQuantity = Number.parseInt(quantity, 10);
    if (!itemId || !locationId || !Number.isFinite(parsedQuantity) || parsedQuantity < 1 || !reason.trim()) {
      setError("Preencha item, local, quantidade e motivo.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      await onSubmit({ itemId, locationId, type, direction, quantity: parsedQuantity, reason: reason.trim() });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível registrar o ajuste.");
    } finally {
      setSaving(false);
    }
  };

  const createLocation = async () => {
    if (!newLocation.trim()) return;
    setSaving(true);
    setError("");
    try {
      const location = await onCreateLocation(newLocation.trim());
      setLocationId(location.id);
      setNewLocation("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível criar o local.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <InventoryModalShell
      title="AJUSTAR ESTOQUE"
      eyebrow={propertyName}
      onClose={onClose}
      widthClass="max-w-[720px]"
      footer={<><button type="button" onClick={onClose} className="h-10 rounded-lg border border-border-subtle px-6 text-[11px] font-bold text-text-muted">Cancelar</button><button type="button" disabled={saving || stockItems.length === 0} onClick={submit} className="inline-flex h-10 items-center gap-2 rounded-lg bg-blue-600 px-6 text-[11px] font-bold text-white disabled:opacity-50"><Save size={15} /> Registrar ajuste</button></>}
    >
      <div className="space-y-5 p-7">
        {error && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-[11px] font-semibold text-red-700">{error}</div>}
        <div className="grid grid-cols-2 gap-5">
          <InventoryField label="Item"><select value={itemId} onChange={(event) => { const id = event.target.value; setItemId(id); const item = stockItems.find((entry) => entry.id === id); if (item?.defaultLocationId) setLocationId(item.defaultLocationId); }} className={inventoryInputClass}><option value="">Selecione</option>{stockItems.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></InventoryField>
          <InventoryField label="Local"><select value={locationId} onChange={(event) => setLocationId(event.target.value)} className={inventoryInputClass}><option value="">Selecione</option>{locations.filter((location) => location.status === "active").map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}</select></InventoryField>
        </div>
        <div className="flex items-end gap-3 rounded-lg border border-border-subtle bg-surface-muted/40 p-4"><div className="flex-1"><InventoryField label="Novo local"><input value={newLocation} onChange={(event) => setNewLocation(event.target.value)} placeholder="Ex.: Frigobar" className={inventoryInputClass} /></InventoryField></div><button type="button" disabled={saving || !newLocation.trim()} onClick={createLocation} className="inline-flex h-11 items-center gap-2 rounded-lg border border-blue-200 bg-white px-4 text-[11px] font-bold text-blue-700 disabled:opacity-50"><Plus size={15} /> Criar</button></div>
        <InventoryField label="Tipo de movimentação"><select value={type} onChange={(event) => chooseType(event.target.value)} className={inventoryInputClass}><option value="entry">Entrada</option><option value="replenishment">Reposição</option><option value="exit">Saída</option><option value="loss">Perda / quebra</option><option value="correction">Correção</option></select></InventoryField>
        {type === "correction" && <div className="grid grid-cols-2 gap-3"><button type="button" onClick={() => setDirection("in")} className={`inline-flex h-11 items-center justify-center gap-2 rounded-lg border text-[11px] font-bold ${direction === "in" ? "border-emerald-500 bg-emerald-50 text-emerald-700" : "border-border-subtle text-text-muted"}`}><ArrowDownToLine size={16} /> Somar saldo</button><button type="button" onClick={() => setDirection("out")} className={`inline-flex h-11 items-center justify-center gap-2 rounded-lg border text-[11px] font-bold ${direction === "out" ? "border-amber-500 bg-amber-50 text-amber-700" : "border-border-subtle text-text-muted"}`}><ArrowUpFromLine size={16} /> Reduzir saldo</button></div>}
        <div className="grid grid-cols-[180px_1fr] gap-5"><InventoryField label={`Quantidade${selectedItem ? ` (${selectedItem.saleUnit})` : ""}`}><input type="number" min="1" value={quantity} onChange={(event) => setQuantity(event.target.value)} className={inventoryInputClass} /></InventoryField><InventoryField label="Motivo"><input value={reason} onChange={(event) => setReason(event.target.value)} maxLength={240} placeholder="Descreva o motivo da movimentação" className={inventoryInputClass} /></InventoryField></div>
        {selectedItem && <div className="rounded-lg border border-border-subtle bg-surface-muted/45 px-4 py-3 text-[10px] font-semibold text-text-muted">Saldo consolidado atual: <strong className="text-text-main">{selectedItem.stock ?? 0} {selectedItem.saleUnit}</strong></div>}
      </div>
    </InventoryModalShell>
  );
};
