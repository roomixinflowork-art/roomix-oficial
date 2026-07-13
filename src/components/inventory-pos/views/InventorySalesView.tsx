import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Banknote, BedDouble, Check, CreditCard, Minus, PackagePlus, Plus, QrCode, ReceiptText, ShoppingCart, Trash2, UserRound } from "lucide-react";
import type { InventoryPosBootstrap, InventoryPosItem, InventoryPosStay } from "../../../services/inventoryPosApiService";
import { inventoryPosApiService } from "../../../services/inventoryPosApiService";
import { InventoryField, InventoryModalShell, inventoryInputClass } from "../InventoryModalShell";
import { InventoryEmptyState } from "../InventoryState";
import { inventoryPosErrorMessage } from "../inventoryPosErrorMessage";

type CartLine = { item: InventoryPosItem; quantity: number };
type PaymentMethod = "pix" | "credit" | "debit" | "cash";

type Props = {
  propertyId: string;
  inventory: InventoryPosBootstrap;
  search: string;
  formatMoney: (cents: number) => string;
  checkoutSignal: number;
  onCartSummary: (totalCents: number, count: number) => void;
  onCompleted: () => Promise<void> | void;
  showToast: (message: string, type?: string) => void;
};

const newIdempotencyKey = () => globalThis.crypto?.randomUUID?.() || `sale-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const centsFromMoney = (value: string) => {
  const normalized = value.trim().includes(",") ? value.trim().replace(/\./g, "").replace(",", ".") : value.trim();
  const number = Number(normalized);
  return Number.isFinite(number) ? Math.max(0, Math.round(number * 100)) : 0;
};

export const InventorySalesView: React.FC<Props> = ({ propertyId, inventory, search, formatMoney, checkoutSignal, onCartSummary, onCompleted, showToast }) => {
  const [cart, setCart] = useState<CartLine[]>([]);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>("pix");
  const [chargeMode, setChargeMode] = useState<"direct" | "stay">("direct");
  const [discount, setDiscount] = useState("0,00");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [stayModal, setStayModal] = useState(false);
  const [stays, setStays] = useState<InventoryPosStay[]>([]);
  const [staysLoading, setStaysLoading] = useState(false);
  const [selectedStayId, setSelectedStayId] = useState("");
  const idempotencyKey = useRef(newIdempotencyKey());
  const lastCheckoutSignal = useRef(0);

  const sellableItems = useMemo(() => inventory.items.filter((item) => {
    if (!item.active || !item.availability.pos) return false;
    const term = search.trim().toLocaleLowerCase("pt-BR");
    return !term || [item.name, item.sku || "", item.category].some((value) => value.toLocaleLowerCase("pt-BR").includes(term));
  }), [inventory.items, search]);
  const subtotalCents = useMemo(() => cart.reduce((sum, line) => sum + (line.item.promotionalPriceCents ?? line.item.priceCents) * line.quantity, 0), [cart]);
  const discountCents = centsFromMoney(discount);
  const totalCents = Math.max(0, subtotalCents - discountCents);
  const selectedStay = stays.find((stay) => stay.id === selectedStayId) || null;
  const canDiscountCart = inventory.capabilities.applyDiscount && cart.every((line) => line.item.allowDiscount);

  useEffect(() => onCartSummary(totalCents, cart.reduce((sum, line) => sum + line.quantity, 0)), [cart, totalCents, onCartSummary]);

  const mutateCart = (updater: (current: CartLine[]) => CartLine[]) => {
    idempotencyKey.current = newIdempotencyKey();
    setError("");
    setCart(updater);
  };
  const addItem = (item: InventoryPosItem) => mutateCart((current) => {
    const line = current.find((entry) => entry.item.id === item.id);
    if (line) return current.map((entry) => entry.item.id === item.id ? { ...entry, quantity: entry.quantity + 1 } : entry);
    return [...current, { item, quantity: 1 }];
  });
  const changeQuantity = (itemId: string, delta: number) => mutateCart((current) => current
    .map((entry) => entry.item.id === itemId ? { ...entry, quantity: entry.quantity + delta } : entry)
    .filter((entry) => entry.quantity > 0));

  const loadStays = async () => {
    setStaysLoading(true);
    setError("");
    try {
      setStays(await inventoryPosApiService.getEligibleStays(propertyId));
      setStayModal(true);
    } catch (cause) {
      setError(inventoryPosErrorMessage(cause, "Não foi possível consultar as hospedagens elegíveis."));
    } finally {
      setStaysLoading(false);
    }
  };

  const finalize = useCallback(async () => {
    if (cart.length === 0 || submitting) return;
    if (chargeMode === "stay" && !selectedStayId) {
      setError("Selecione uma hospedagem antes de finalizar.");
      return;
    }
    if (discountCents > subtotalCents) {
      setError("O desconto não pode superar o subtotal.");
      return;
    }
    if (discountCents > 0 && !canDiscountCart) {
      setError("O desconto não está disponível para todos os itens do carrinho.");
      return;
    }
    setSubmitting(true);
    setError("");
    try {
      const result = await inventoryPosApiService.createSale(propertyId, {
        idempotencyKey: idempotencyKey.current,
        items: cart.map((line) => ({ itemId: line.item.id, quantity: line.quantity })),
        chargeMode,
        paymentMethod: chargeMode === "stay" ? "stay_folio" : paymentMethod,
        reservationId: chargeMode === "stay" ? selectedStayId : null,
        discountCents,
      });
      setCart([]);
      setDiscount("0,00");
      setChargeMode("direct");
      setSelectedStayId("");
      idempotencyKey.current = newIdempotencyKey();
      showToast(result.replayed ? "Venda já confirmada anteriormente." : "Venda concluída com sucesso.", "success");
      await onCompleted();
    } catch (cause) {
      setError(inventoryPosErrorMessage(cause, "Não foi possível concluir a venda."));
    } finally {
      setSubmitting(false);
    }
  }, [canDiscountCart, cart, chargeMode, discountCents, onCompleted, paymentMethod, propertyId, selectedStayId, showToast, submitting, subtotalCents]);

  useEffect(() => {
    if (checkoutSignal > 0 && checkoutSignal !== lastCheckoutSignal.current) {
      lastCheckoutSignal.current = checkoutSignal;
      void finalize();
    }
  }, [checkoutSignal, finalize]);

  const paymentOptions: Array<{ id: PaymentMethod; label: string; icon: React.ElementType; tone: string }> = [
    { id: "pix", label: "PIX", icon: QrCode, tone: "text-emerald-600" },
    { id: "credit", label: "Crédito", icon: CreditCard, tone: "text-blue-600" },
    { id: "debit", label: "Débito", icon: CreditCard, tone: "text-blue-600" },
    { id: "cash", label: "Dinheiro", icon: Banknote, tone: "text-emerald-600" },
  ];

  return (
    <div className="grid min-h-[590px] gap-5 xl:grid-cols-[minmax(0,1fr)_390px]">
      <section className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-border-subtle bg-white shadow-sm">
        <div className="border-b border-border-subtle px-6 py-5"><h2 className="text-[18px] font-extrabold text-text-main">Venda rápida</h2><p className="mt-1 text-[10px] font-medium text-text-muted">Selecione itens ativos e disponíveis no ponto de venda.</p></div>
        <div className="border-b border-border-subtle px-6 py-4">
          <p className="mb-3 text-[10px] font-bold text-text-muted">Adicionar itens</p>
          {sellableItems.length === 0 ? <p className="rounded-lg bg-surface-muted px-4 py-3 text-[11px] font-semibold text-text-muted">Nenhum item disponível para a busca atual.</p> : <div className="grid grid-cols-2 gap-2 2xl:grid-cols-3">{sellableItems.map((item) => {
            const unavailable = Boolean(item.stockControlled && item.requireAvailableStock && (item.stock ?? 0) <= 0);
            return <button key={item.id} type="button" disabled={unavailable} onClick={() => addItem(item)} className="flex min-w-0 items-center gap-3 rounded-lg border border-border-subtle px-3 py-3 text-left transition hover:border-blue-300 hover:bg-blue-50/35 disabled:cursor-not-allowed disabled:opacity-45"><span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-blue-50 font-extrabold text-blue-700">{item.name.slice(0, 1)}</span><span className="min-w-0 flex-1"><span className="block truncate text-[11px] font-extrabold text-text-main">{item.name}</span><span className="mt-1 block text-[10px] font-semibold text-text-muted">{formatMoney(item.promotionalPriceCents ?? item.priceCents)}</span></span><PackagePlus size={15} className="shrink-0 text-blue-600" /></button>;
          })}</div>}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto custom-scrollbar">
          {cart.length === 0 ? <InventoryEmptyState title="Carrinho vazio" description="Adicione produtos ou serviços para iniciar uma venda." /> : <div className="divide-y divide-border-subtle">{cart.map((line) => <div key={line.item.id} className="grid grid-cols-[minmax(0,1fr)_120px_110px_36px] items-center gap-4 px-6 py-5"><div className="min-w-0"><p className="truncate text-[13px] font-extrabold text-text-main">{line.item.name}</p><p className="mt-1 text-[10px] font-semibold text-text-muted">{formatMoney(line.item.promotionalPriceCents ?? line.item.priceCents)} / {line.item.saleUnit}</p></div><div className="flex h-9 items-center justify-between rounded-lg border border-border-subtle px-2"><button type="button" title="Diminuir" aria-label={`Diminuir ${line.item.name}`} onClick={() => changeQuantity(line.item.id, -1)} className="p-1 text-text-muted"><Minus size={14} /></button><span className="text-[11px] font-extrabold tabular-nums">{line.quantity}</span><button type="button" title="Aumentar" aria-label={`Aumentar ${line.item.name}`} onClick={() => changeQuantity(line.item.id, 1)} className="p-1 text-text-muted"><Plus size={14} /></button></div><p className="text-right text-[13px] font-extrabold text-text-main tabular-nums">{formatMoney((line.item.promotionalPriceCents ?? line.item.priceCents) * line.quantity)}</p><button type="button" title="Remover" aria-label={`Remover ${line.item.name}`} onClick={() => mutateCart((current) => current.filter((entry) => entry.item.id !== line.item.id))} className="flex h-8 w-8 items-center justify-center text-text-muted hover:text-red-600"><Trash2 size={16} /></button></div>)}</div>}
        </div>
        {cart.length > 0 && <div className="grid grid-cols-2 gap-3 border-t border-border-subtle p-5"><button type="button" onClick={() => mutateCart(() => [])} className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-border-subtle text-[11px] font-bold text-text-muted"><Trash2 size={15} /> Limpar carrinho</button><button type="button" onClick={() => document.querySelector<HTMLElement>("[data-inventory-add-items]")?.focus()} className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-blue-200 text-[11px] font-bold text-blue-700"><Plus size={15} /> Adicionar itens</button></div>}
      </section>

      <aside className="space-y-4">
        <section className="rounded-lg bg-slate-950 p-6 text-white shadow-lg">
          <div className="flex items-center gap-2 text-[10px] font-bold text-slate-300"><ReceiptText size={15} /> Resumo do pedido</div>
          <p className="mt-3 text-[34px] font-extrabold leading-none tabular-nums">{formatMoney(totalCents)}</p>
          <div className="mt-5 space-y-3 border-t border-slate-700 pt-4 text-[11px]"><div className="flex justify-between text-slate-300"><span>Subtotal</span><strong className="text-white">{formatMoney(subtotalCents)}</strong></div><div className="flex justify-between text-slate-300"><span>Desconto</span><strong className="text-white">{formatMoney(discountCents)}</strong></div><div className="flex justify-between border-t border-slate-700 pt-3 text-[13px]"><strong>Total</strong><strong className="text-blue-400">{formatMoney(totalCents)}</strong></div></div>
        </section>
        <section className="rounded-lg border border-border-subtle bg-white p-5 shadow-sm">
          <h3 className="text-[13px] font-extrabold text-text-main">Pagamento</h3>
          <button type="button" disabled={staysLoading} onClick={loadStays} className={`mt-4 flex w-full items-center gap-3 rounded-lg border px-4 py-3 text-left ${chargeMode === "stay" ? "border-blue-500 bg-blue-50" : "border-border-subtle"}`}><UserRound size={19} className="text-blue-600" /><span className="min-w-0 flex-1"><span className="block text-[11px] font-bold text-text-main">Vincular à hospedagem</span><span className="mt-1 block truncate text-[10px] font-medium text-text-muted">{selectedStay ? `${selectedStay.guestName} · ${selectedStay.roomName}` : "Selecionar hóspede ou quarto"}</span></span>{chargeMode === "stay" && <Check size={16} className="text-blue-600" />}</button>
          <div className="mt-3 grid grid-cols-2 gap-2">{paymentOptions.map((option) => <button key={option.id} type="button" onClick={() => { setChargeMode("direct"); setPaymentMethod(option.id); }} className={`flex h-12 items-center justify-center gap-2 rounded-lg border text-[11px] font-bold ${chargeMode === "direct" && paymentMethod === option.id ? "border-blue-500 bg-blue-50 text-blue-700" : "border-border-subtle text-text-main"}`}><option.icon size={17} className={option.tone} /> {option.label}</button>)}</div>
          {inventory.capabilities.applyDiscount && <div className="mt-4"><InventoryField label="Desconto (R$)" hint={!canDiscountCart && cart.length > 0 ? "Um item do carrinho não permite desconto." : undefined}><input inputMode="decimal" disabled={!canDiscountCart || cart.length === 0} value={discount} onChange={(event) => setDiscount(event.target.value)} className={inventoryInputClass} /></InventoryField></div>}
          {chargeMode === "stay" && <p className="mt-4 rounded-lg bg-amber-50 px-3 py-2 text-[9px] font-semibold leading-relaxed text-amber-800">O consumo fica vinculado à reserva no histórico do Inventário &amp; POS. Não há lançamento automático no financeiro da hospedagem.</p>}
          {error && <p role="alert" className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[10px] font-semibold text-red-700">{error}</p>}
          <button type="button" disabled={cart.length === 0 || submitting || (chargeMode === "stay" && !selectedStayId)} onClick={() => void finalize()} className="mt-4 inline-flex h-12 w-full items-center justify-center gap-2 rounded-lg bg-slate-950 text-[11px] font-extrabold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-45"><ShoppingCart size={17} /> {submitting ? "Finalizando" : "Finalizar venda"}</button>
        </section>
      </aside>

      {stayModal && <InventoryModalShell title="SELECIONAR HOSPEDAGEM" eyebrow="Hospedagens elegíveis desta propriedade" onClose={() => setStayModal(false)} widthClass="max-w-[680px]" footer={<button type="button" onClick={() => setStayModal(false)} className="h-10 rounded-lg border border-border-subtle px-5 text-[11px] font-bold text-text-muted">Fechar</button>}>
        <div className="p-6">{stays.length === 0 ? <InventoryEmptyState title="Nenhuma hospedagem elegível" description="Não há reservas ativas disponíveis para vínculo neste momento." /> : <div className="space-y-2">{stays.map((stay) => <button key={stay.id} type="button" onClick={() => { setSelectedStayId(stay.id); setChargeMode("stay"); setStayModal(false); }} className={`flex w-full items-center gap-4 rounded-lg border px-4 py-4 text-left transition hover:border-blue-300 ${selectedStayId === stay.id ? "border-blue-500 bg-blue-50" : "border-border-subtle"}`}><span className="flex h-10 w-10 items-center justify-center rounded-lg bg-surface-muted text-blue-600"><BedDouble size={19} /></span><span className="min-w-0 flex-1"><span className="block truncate text-[12px] font-extrabold text-text-main">{stay.guestName}</span><span className="mt-1 block text-[10px] font-medium text-text-muted">{stay.reservationCode} · {stay.roomName} · saída {new Intl.DateTimeFormat("pt-BR").format(new Date(`${stay.checkOutDate}T12:00:00`))}</span></span></button>)}</div>}</div>
      </InventoryModalShell>}
    </div>
  );
};
