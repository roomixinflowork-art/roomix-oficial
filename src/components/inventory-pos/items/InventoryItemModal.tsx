import React, { useEffect, useMemo, useState } from "react";
import { Box, BriefcaseBusiness, ImageUp, Info, Package, Plus, Save } from "lucide-react";
import type { InventoryPosItem, InventoryPosLocation } from "../../../services/inventoryPosApiService";
import { InventoryField, InventoryModalShell, InventoryToggle, inventoryInputClass } from "../InventoryModalShell";

type FormTab = "basic" | "sale" | "availability";
type FormState = {
  type: "product" | "service";
  name: string;
  category: string;
  sku: string;
  description: string;
  price: string;
  cost: string;
  promotionalPrice: string;
  saleUnit: string;
  stockControlled: boolean;
  initialStock: string;
  minimumStock: string;
  active: boolean;
  allowDiscount: boolean;
  allowPriceOverride: boolean;
  requireAvailableStock: boolean;
  allowNegativeStock: boolean;
  stockDecrementMode: "automatic" | "manual";
  defaultLocationId: string;
  availability: { pos: boolean; minibar: boolean; reception: boolean; direct: boolean };
};

const moneyFromCents = (value: number | null) => value === null ? "" : (value / 100).toFixed(2).replace(".", ",");
const moneyToCents = (value: string) => {
  const clean = value.trim().replace(/\s/g, "");
  const normalized = clean.includes(",") ? clean.replace(/\./g, "").replace(",", ".") : clean;
  const amount = Number(normalized);
  return Number.isFinite(amount) ? Math.round(amount * 100) : Number.NaN;
};

const initialState = (item: InventoryPosItem | null, locations: InventoryPosLocation[]): FormState => ({
  type: item?.type || "product",
  name: item?.name || "",
  category: item?.category || "Consumo",
  sku: item?.sku || "",
  description: item?.description || "",
  price: moneyFromCents(item?.priceCents ?? 0),
  cost: moneyFromCents(item?.costCents ?? 0),
  promotionalPrice: moneyFromCents(item?.promotionalPriceCents ?? null),
  saleUnit: item?.saleUnit || "unid",
  stockControlled: item?.stockControlled ?? true,
  initialStock: "0",
  minimumStock: String(item?.minimumStock ?? 0),
  active: item?.active ?? true,
  allowDiscount: item?.allowDiscount ?? false,
  allowPriceOverride: item?.allowPriceOverride ?? false,
  requireAvailableStock: item?.requireAvailableStock ?? true,
  allowNegativeStock: item?.allowNegativeStock ?? false,
  stockDecrementMode: item?.stockDecrementMode || "automatic",
  defaultLocationId: item?.defaultLocationId || locations.find((location) => location.isDefault)?.id || locations[0]?.id || "",
  availability: item?.availability || { pos: true, minibar: false, reception: true, direct: false },
});

type Props = {
  item: InventoryPosItem | null;
  propertyName: string;
  locations: InventoryPosLocation[];
  canViewCost: boolean;
  onClose: () => void;
  onSubmit: (payload: Record<string, unknown>) => Promise<void>;
  onCreateLocation: (name: string) => Promise<InventoryPosLocation>;
};

export const InventoryItemModal: React.FC<Props> = ({ item, propertyName, locations, canViewCost, onClose, onSubmit, onCreateLocation }) => {
  const [tab, setTab] = useState<FormTab>("basic");
  const [form, setForm] = useState<FormState>(() => initialState(item, locations));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [newLocation, setNewLocation] = useState("");
  const [creatingLocation, setCreatingLocation] = useState(false);

  useEffect(() => setForm(initialState(item, locations)), [item]);
  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((current) => ({ ...current, [key]: value }));
  const stockEnabled = form.type === "product" && form.stockControlled;
  const priceCents = moneyToCents(form.price);
  const costCents = canViewCost ? moneyToCents(form.cost || "0") : item?.costCents ?? 0;
  const estimatedProfit = Number.isFinite(priceCents) && Number.isFinite(costCents) ? priceCents - costCents : 0;
  const margin = priceCents > 0 ? Math.round((estimatedProfit / priceCents) * 100) : 0;

  const validateBasic = () => {
    if (!form.name.trim()) return "Informe o nome do item.";
    if (!form.category.trim()) return "Informe a categoria.";
    if (!Number.isFinite(priceCents) || priceCents < 0) return "Informe um preço válido.";
    if (canViewCost && (!Number.isFinite(costCents) || costCents < 0)) return "Informe um custo válido.";
    return "";
  };

  const submit = async () => {
    const validation = validateBasic();
    if (validation) {
      setError(validation);
      setTab("basic");
      return;
    }
    if (stockEnabled && !form.defaultLocationId) {
      setError("Selecione ou crie um local padrão para controlar o estoque.");
      setTab("sale");
      return;
    }
    const promo = form.promotionalPrice.trim() ? moneyToCents(form.promotionalPrice) : null;
    if (promo !== null && (!Number.isFinite(promo) || promo < 0 || promo > priceCents)) {
      setError("O preço promocional precisa ser válido e não pode superar o preço de venda.");
      setTab("sale");
      return;
    }
    setSaving(true);
    setError("");
    try {
      await onSubmit({
        type: form.type,
        name: form.name.trim(),
        category: form.category.trim(),
        sku: form.sku.trim() || null,
        description: form.description.trim() || null,
        priceCents,
        ...(canViewCost ? { costCents } : {}),
        promotionalPriceCents: promo,
        saleUnit: form.saleUnit.trim() || "unid",
        stockControlled: stockEnabled,
        initialStock: item ? 0 : Math.max(0, Number.parseInt(form.initialStock || "0", 10) || 0),
        minimumStock: stockEnabled ? Math.max(0, Number.parseInt(form.minimumStock || "0", 10) || 0) : 0,
        active: form.active,
        allowDiscount: form.allowDiscount,
        allowPriceOverride: form.allowPriceOverride,
        requireAvailableStock: stockEnabled && form.requireAvailableStock,
        allowNegativeStock: stockEnabled && form.allowNegativeStock,
        stockDecrementMode: stockEnabled ? form.stockDecrementMode : "manual",
        defaultLocationId: stockEnabled ? form.defaultLocationId : null,
        availability: { ...form.availability, direct: false },
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível salvar o item.");
    } finally {
      setSaving(false);
    }
  };

  const createLocation = async () => {
    if (!newLocation.trim()) return;
    setCreatingLocation(true);
    setError("");
    try {
      const location = await onCreateLocation(newLocation.trim());
      set("defaultLocationId", location.id);
      setNewLocation("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível criar o local.");
    } finally {
      setCreatingLocation(false);
    }
  };

  const tabs: Array<{ id: FormTab; label: string }> = [
    { id: "basic", label: "Informações básicas" },
    { id: "sale", label: "Venda & estoque" },
    { id: "availability", label: "Disponibilidade" },
  ];
  const tabIndex = tabs.findIndex((entry) => entry.id === tab);

  return (
    <InventoryModalShell
      title={item ? "EDITAR ITEM" : "NOVO ITEM"}
      eyebrow={propertyName}
      onClose={onClose}
      footer={<>
        <button type="button" onClick={onClose} className="h-10 rounded-lg border border-border-subtle px-6 text-[11px] font-bold text-text-muted hover:text-text-main">Cancelar</button>
        {tabIndex > 0 && <button type="button" onClick={() => setTab(tabs[tabIndex - 1].id)} className="h-10 rounded-lg border border-border-subtle px-6 text-[11px] font-bold text-text-main">Voltar</button>}
        {tabIndex < tabs.length - 1 ? (
          <button type="button" onClick={() => { const validation = validateBasic(); if (tab === "basic" && validation) setError(validation); else { setError(""); setTab(tabs[tabIndex + 1].id); } }} className="h-10 rounded-lg bg-blue-600 px-7 text-[11px] font-bold text-white hover:bg-blue-700">Continuar</button>
        ) : (
          <button type="button" disabled={saving} onClick={submit} className="inline-flex h-10 items-center gap-2 rounded-lg bg-blue-600 px-7 text-[11px] font-bold text-white hover:bg-blue-700 disabled:opacity-50"><Save size={15} /> {saving ? "Salvando" : "Salvar item"}</button>
        )}
      </>}
    >
      <div className="flex items-center justify-between gap-5 border-b border-border-subtle px-7 py-4">
        <div className="flex overflow-hidden rounded-lg border border-border-subtle">
          <button type="button" disabled={Boolean(item)} onClick={() => set("type", "product")} className={`inline-flex h-10 items-center gap-2 px-5 text-[11px] font-bold disabled:cursor-not-allowed disabled:opacity-65 ${form.type === "product" ? "bg-blue-50 text-blue-700 ring-1 ring-inset ring-blue-500" : "text-text-muted"}`}><Box size={15} /> Produto</button>
          <button type="button" disabled={Boolean(item)} onClick={() => { set("type", "service"); set("stockControlled", false); }} className={`inline-flex h-10 items-center gap-2 border-l border-border-subtle px-5 text-[11px] font-bold disabled:cursor-not-allowed disabled:opacity-65 ${form.type === "service" ? "bg-blue-50 text-blue-700 ring-1 ring-inset ring-blue-500" : "text-text-muted"}`}><BriefcaseBusiness size={15} /> Serviço</button>
        </div>
      </div>
      <nav className="flex border-b border-border-subtle px-7" aria-label="Etapas do item">
        {tabs.map((entry) => <button key={entry.id} type="button" onClick={() => setTab(entry.id)} className={`relative h-12 px-4 text-[11px] font-bold ${entry.id === tab ? "text-blue-600" : "text-text-muted"}`}>{entry.label}{entry.id === tab && <span className="absolute inset-x-3 bottom-0 h-0.5 bg-blue-600" />}</button>)}
      </nav>
      {error && <div role="alert" className="mx-7 mt-5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-[11px] font-semibold text-red-700">{error}</div>}

      {tab === "basic" && <div className="space-y-5 p-7">
        <InventoryField label="Nome do item"><input autoFocus value={form.name} onChange={(event) => set("name", event.target.value)} maxLength={120} placeholder="Digite o nome do item" className={inventoryInputClass} /></InventoryField>
        <div className="grid grid-cols-2 gap-5">
          <InventoryField label="Categoria"><input value={form.category} onChange={(event) => set("category", event.target.value)} maxLength={80} className={inventoryInputClass} /></InventoryField>
          <InventoryField label="Preço de venda (R$)"><input inputMode="decimal" value={form.price} onChange={(event) => set("price", event.target.value)} className={inventoryInputClass} /></InventoryField>
          {canViewCost && <InventoryField label="Custo opcional (R$)" hint="Visível somente para perfis autorizados."><input inputMode="decimal" value={form.cost} onChange={(event) => set("cost", event.target.value)} className={inventoryInputClass} /></InventoryField>}
          <InventoryField label="SKU / código interno"><input value={form.sku} onChange={(event) => set("sku", event.target.value)} maxLength={80} placeholder="Ex.: BARRA-CHOC-100G" className={inventoryInputClass} /></InventoryField>
        </div>
        <InventoryField label="Descrição curta"><div className="relative"><textarea value={form.description} onChange={(event) => set("description", event.target.value.slice(0, 160))} rows={3} placeholder="Descreva brevemente o item" className={`${inventoryInputClass} h-auto min-h-[82px] resize-none py-3 pr-14`} /><span className="absolute bottom-3 right-3 text-[9px] font-semibold text-text-muted">{form.description.length}/160</span></div></InventoryField>
        <div className="grid grid-cols-2 gap-4">
          <div className="rounded-lg border border-border-subtle p-4"><InventoryToggle checked={form.active} onChange={(value) => set("active", value)} label="Item ativo" description="Disponível para uso e venda conforme os canais selecionados." /></div>
          <div className="rounded-lg border border-border-subtle p-4"><InventoryToggle checked={stockEnabled} disabled={form.type === "service" || Boolean(item)} onChange={(value) => set("stockControlled", value)} label="Controla estoque" description={form.type === "service" ? "Serviços não utilizam saldo físico." : item ? "A estrutura de estoque é preservada após o cadastro." : "Mantém saldo e movimentações por local."} /></div>
        </div>
        <div className="grid grid-cols-[1fr_1fr_1.15fr] gap-5">
          <InventoryField label="Estoque inicial" hint={item ? "Use Ajustar estoque após salvar." : "Saldo registrado no local padrão."}><input type="number" min="0" disabled={!stockEnabled || Boolean(item)} value={form.initialStock} onChange={(event) => set("initialStock", event.target.value)} className={inventoryInputClass} /></InventoryField>
          <InventoryField label="Estoque mínimo"><input type="number" min="0" disabled={!stockEnabled} value={form.minimumStock} onChange={(event) => set("minimumStock", event.target.value)} className={inventoryInputClass} /></InventoryField>
          <InventoryField label="Imagem / foto do item"><div className="flex h-11 items-center gap-3 rounded-lg border border-dashed border-border-subtle bg-surface-muted px-3 text-[10px] font-semibold text-text-muted"><ImageUp size={18} /> Envio indisponível neste ambiente</div></InventoryField>
        </div>
      </div>}

      {tab === "sale" && <div className="space-y-6 p-7">
        <section>
          <h3 className="mb-4 text-[14px] font-extrabold text-text-main">1. Configuração de venda</h3>
          <div className={`grid gap-5 ${canViewCost ? "grid-cols-4" : "grid-cols-3"}`}>
            <InventoryField label="Preço de venda (R$)"><input inputMode="decimal" value={form.price} onChange={(event) => set("price", event.target.value)} className={inventoryInputClass} /></InventoryField>
            {canViewCost && <InventoryField label="Custo opcional (R$)"><input inputMode="decimal" value={form.cost} onChange={(event) => set("cost", event.target.value)} className={inventoryInputClass} /></InventoryField>}
            <InventoryField label="Preço promocional (R$)"><input inputMode="decimal" value={form.promotionalPrice} onChange={(event) => set("promotionalPrice", event.target.value)} placeholder="Opcional" className={inventoryInputClass} /></InventoryField>
            <InventoryField label="Unidade de venda"><input value={form.saleUnit} onChange={(event) => set("saleUnit", event.target.value)} maxLength={20} className={inventoryInputClass} /></InventoryField>
          </div>
          {canViewCost && <div className="mt-4 grid grid-cols-2 gap-4"><div className="rounded-lg border border-border-subtle px-4 py-3"><p className="text-[10px] font-bold text-text-muted">Lucro estimado</p><p className="mt-1 text-[18px] font-extrabold text-text-main">{moneyFromCents(estimatedProfit)}</p></div><div className="rounded-lg border border-border-subtle px-4 py-3"><p className="text-[10px] font-bold text-text-muted">Margem</p><p className="mt-1 text-[18px] font-extrabold text-text-main">{margin}%</p></div></div>}
          <div className="mt-5 grid grid-cols-2 gap-5"><InventoryToggle checked={form.allowDiscount} onChange={(value) => set("allowDiscount", value)} label="Permitir desconto" description="Perfis autorizados poderão aplicar desconto na venda." /><InventoryToggle checked={form.allowPriceOverride} onChange={(value) => set("allowPriceOverride", value)} label="Permitir alterar preço na venda" description="A alteração continua sujeita à permissão do usuário." /></div>
        </section>
        <section className="border-t border-border-subtle pt-6">
          <h3 className="mb-4 text-[14px] font-extrabold text-text-main">2. Controle de estoque</h3>
          <div className="grid grid-cols-4 gap-5">
            <div className="pt-1"><InventoryToggle checked={stockEnabled} disabled={form.type === "service" || Boolean(item)} onChange={(value) => set("stockControlled", value)} label="Controla estoque" /></div>
            <InventoryField label="Estoque inicial"><input type="number" min="0" disabled={!stockEnabled || Boolean(item)} value={form.initialStock} onChange={(event) => set("initialStock", event.target.value)} className={inventoryInputClass} /></InventoryField>
            <InventoryField label="Estoque mínimo"><input type="number" min="0" disabled={!stockEnabled} value={form.minimumStock} onChange={(event) => set("minimumStock", event.target.value)} className={inventoryInputClass} /></InventoryField>
            <InventoryField label="Local padrão" hint={item?.defaultLocationId ? "A troca exige uma transferência de estoque." : undefined}><select disabled={!stockEnabled || Boolean(item?.defaultLocationId)} value={form.defaultLocationId} onChange={(event) => set("defaultLocationId", event.target.value)} className={inventoryInputClass}><option value="">Selecione</option>{locations.filter((location) => location.status === "active").map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}</select></InventoryField>
          </div>
          {stockEnabled && !item?.defaultLocationId && <div className="mt-4 flex items-end gap-3 rounded-lg border border-border-subtle bg-surface-muted/40 p-4"><div className="flex-1"><InventoryField label="Criar novo local"><input value={newLocation} onChange={(event) => setNewLocation(event.target.value)} placeholder="Ex.: Recepção" className={inventoryInputClass} /></InventoryField></div><button type="button" disabled={!newLocation.trim() || creatingLocation} onClick={createLocation} className="inline-flex h-11 items-center gap-2 rounded-lg border border-blue-200 bg-white px-4 text-[11px] font-bold text-blue-700 disabled:opacity-50"><Plus size={15} /> Criar local</button></div>}
          <div className="mt-5 grid grid-cols-2 gap-5"><InventoryField label="Tipo de baixa"><select disabled={!stockEnabled} value={form.stockDecrementMode} onChange={(event) => set("stockDecrementMode", event.target.value as FormState["stockDecrementMode"])} className={inventoryInputClass}><option value="automatic">Automática ao vender</option><option value="manual">Manual</option></select></InventoryField><div className="flex items-center rounded-lg bg-blue-50 px-4 text-[10px] font-semibold leading-relaxed text-blue-700"><Info className="mr-2 shrink-0" size={16} /> A baixa automática e a venda são confirmadas na mesma transação.</div></div>
        </section>
        <section className="border-t border-border-subtle pt-6"><h3 className="mb-4 text-[14px] font-extrabold text-text-main">3. Regras operacionais</h3><div className="grid grid-cols-3 gap-5"><InventoryToggle checked={form.active} onChange={(value) => set("active", value)} label="Venda ativa" description="Item liberado para venda imediata." /><InventoryToggle checked={form.requireAvailableStock} disabled={!stockEnabled} onChange={(value) => set("requireAvailableStock", value)} label="Exigir estoque disponível" description="Bloqueia a venda quando não houver saldo." /><InventoryToggle checked={form.allowNegativeStock} disabled={!stockEnabled} onChange={(value) => set("allowNegativeStock", value)} label="Permitir estoque negativo" description="Use apenas quando a operação exigir." /></div></section>
      </div>}

      {tab === "availability" && <div className="p-7">
        <div className="mb-6"><h3 className="text-[15px] font-extrabold text-text-main">Onde este item pode ser utilizado</h3><p className="mt-1 text-[11px] font-medium text-text-muted">Os canais abaixo controlam a disponibilidade operacional do cadastro.</p></div>
        <div className="grid grid-cols-2 gap-4">
          <div className="rounded-lg border border-border-subtle p-5"><InventoryToggle checked={form.availability.pos} onChange={(value) => set("availability", { ...form.availability, pos: value })} label="Ponto de venda" description="Permite incluir o item em vendas do PDV." /></div>
          <div className="rounded-lg border border-border-subtle p-5"><InventoryToggle checked={form.availability.minibar} onChange={(value) => set("availability", { ...form.availability, minibar: value })} label="Frigobar" description="Identifica itens disponíveis para consumo em hospedagens." /></div>
          <div className="rounded-lg border border-border-subtle p-5"><InventoryToggle checked={form.availability.reception} onChange={(value) => set("availability", { ...form.availability, reception: value })} label="Recepção" description="Disponível para operação no balcão da propriedade." /></div>
          <div className="rounded-lg border border-border-subtle bg-surface-muted/45 p-5"><InventoryToggle checked={false} disabled onChange={() => undefined} label="Roomix Direct" description="A publicação no canal direto ainda não possui integração aprovada." /></div>
        </div>
        <div className="mt-6 flex items-start gap-3 rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-[10px] font-semibold leading-relaxed text-blue-800"><Package size={17} className="mt-0.5 shrink-0" /> O cadastro permanece real e scoped à propriedade. Canais indisponíveis não são simulados.</div>
      </div>}
    </InventoryModalShell>
  );
};
