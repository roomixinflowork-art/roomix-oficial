import React, { useCallback, useEffect, useMemo, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight, CircleX, PackageCheck, Receipt, RefreshCw, Trash2 } from "lucide-react";
import { inventoryPosApiService, type InventoryPosHistory, type InventoryPosHistoryEvent } from "../../../services/inventoryPosApiService";
import { InventoryField, InventoryModalShell, inventoryInputClass } from "../InventoryModalShell";
import { InventoryEmptyState, InventoryErrorState } from "../InventoryState";
import { InventoryKpiCard } from "../InventoryKpiCard";
import { InventoryStatusBadge } from "../InventoryStatusBadge";
import { inventoryPosErrorMessage } from "../inventoryPosErrorMessage";

type Props = {
  propertyId: string;
  search: string;
  canCancel: boolean;
  formatMoney: (cents: number) => string;
  refreshToken: number;
  onChanged: () => Promise<void> | void;
  showToast: (message: string, type?: string) => void;
};

const today = () => new Date().toISOString().slice(0, 10);
const daysAgo = (days: number) => { const date = new Date(); date.setDate(date.getDate() - days); return date.toISOString().slice(0, 10); };
const eventLabel: Record<InventoryPosHistoryEvent["type"], string> = { sale: "Venda", stay_charge: "Vínculo à hospedagem", stock_adjustment: "Ajuste de estoque", loss: "Perda / quebra", cancellation: "Cancelamento" };
const eventTone = (type: InventoryPosHistoryEvent["type"]) => type === "sale" ? "green" : type === "stay_charge" ? "blue" : type === "cancellation" ? "red" : type === "loss" ? "amber" : "purple";

export const InventoryHistoryView: React.FC<Props> = ({ propertyId, search, canCancel, formatMoney, refreshToken, onChanged, showToast }) => {
  const [range, setRange] = useState<"today" | "7" | "30">("today");
  const [type, setType] = useState("all");
  const [userId, setUserId] = useState("all");
  const [page, setPage] = useState(1);
  const [history, setHistory] = useState<InventoryPosHistory | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [cancelEvent, setCancelEvent] = useState<InventoryPosHistoryEvent | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  const [cancelling, setCancelling] = useState(false);

  const filters = useMemo(() => ({ from: range === "today" ? today() : daysAgo(range === "7" ? 6 : 29), to: today(), type, userId, page, pageSize: 10 }), [page, range, type, userId]);
  const load = useCallback(async () => {
    setLoading(true); setFailed(false);
    try { setHistory(await inventoryPosApiService.getHistory(propertyId, filters)); }
    catch { setFailed(true); }
    finally { setLoading(false); }
  }, [filters, propertyId]);
  useEffect(() => { void load(); }, [load, refreshToken]);
  useEffect(() => setPage(1), [range, type, userId]);

  const rows = useMemo(() => {
    const term = search.trim().toLocaleLowerCase("pt-BR");
    return (history?.rows || []).filter((row) => !term || [row.description, row.reservationCode || "", row.roomName || "", row.actorName].some((value) => value.toLocaleLowerCase("pt-BR").includes(term)));
  }, [history, search]);
  const totalPages = Math.max(1, Math.ceil((history?.totalCount || 0) / (history?.pageSize || 10)));

  const cancelSale = async () => {
    if (!cancelEvent?.saleId || !cancelReason.trim()) return;
    setCancelling(true);
    try {
      await inventoryPosApiService.cancelSale(propertyId, cancelEvent.saleId, cancelReason.trim());
      setCancelEvent(null); setCancelReason(""); showToast("Venda cancelada e estoque revertido.", "success"); await load(); await onChanged();
    } catch (cause) { showToast(inventoryPosErrorMessage(cause, "Não foi possível cancelar a venda."), "error"); }
    finally { setCancelling(false); }
  };

  if (failed) return <InventoryErrorState onRetry={() => void load()} />;
  return <div className="space-y-5">
    <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
      <InventoryKpiCard label="Vendas no período" value={loading ? "..." : formatMoney(history?.summary.salesCents || 0)} icon={Receipt} tone="blue" />
      <InventoryKpiCard label="Consumos vinculados" value={loading ? "..." : history?.summary.stayCharges || 0} icon={PackageCheck} tone="purple" />
      <InventoryKpiCard label="Ajustes de estoque" value={loading ? "..." : history?.summary.stockAdjustments || 0} icon={RefreshCw} tone="amber" />
      <InventoryKpiCard label="Cancelamentos" value={loading ? "..." : history?.summary.cancellations || 0} icon={CircleX} tone="red" />
    </div>
    <section className="overflow-hidden rounded-lg border border-border-subtle bg-white shadow-sm">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-border-subtle px-6 py-5"><div><h2 className="flex items-center gap-2 text-[15px] font-extrabold text-text-main"><CalendarDays size={18} className="text-blue-600" /> Movimentações recentes</h2><p className="mt-1 text-[10px] font-medium text-text-muted">Histórico consolidado de vendas e estoque.</p></div><div className="flex flex-wrap justify-end gap-2"><div className="w-[130px]"><select value={range} onChange={(event) => setRange(event.target.value as typeof range)} className={inventoryInputClass}><option value="today">Hoje</option><option value="7">7 dias</option><option value="30">30 dias</option></select></div><div className="w-[180px]"><select value={type} onChange={(event) => setType(event.target.value)} className={inventoryInputClass}><option value="all">Todos os tipos</option><option value="sale">Vendas</option><option value="stay_charge">Hospedagens</option><option value="stock_adjustment">Ajustes</option><option value="loss">Perdas</option><option value="cancellation">Cancelamentos</option></select></div><div className="w-[180px]"><select value={userId} onChange={(event) => setUserId(event.target.value)} className={inventoryInputClass}><option value="all">Todos os usuários</option>{history?.users.map((user) => <option key={user.id} value={user.id}>{user.name}</option>)}</select></div></div></div>
      {loading && !history ? <div className="space-y-2 p-6">{Array.from({ length: 5 }).map((_, index) => <div key={index} className="h-14 animate-pulse rounded-lg bg-surface-muted" />)}</div> : rows.length === 0 ? <InventoryEmptyState title="Nenhuma movimentação encontrada" description="Não há registros para o período e filtros selecionados." /> : <div className="overflow-x-auto custom-scrollbar"><table className="w-full min-w-[1030px] border-collapse text-left"><thead className="bg-surface-muted/45 text-[10px] font-bold text-text-muted"><tr><th className="px-6 py-4">Data/hora</th><th className="px-5 py-4">Tipo</th><th className="px-5 py-4">Descrição</th><th className="px-5 py-4">Reserva / quarto</th><th className="px-5 py-4 text-right">Valor</th><th className="px-5 py-4">Usuário</th><th className="px-6 py-4">Status</th></tr></thead><tbody className="divide-y divide-border-subtle text-[11px]">{rows.map((row) => <tr key={row.id} className="hover:bg-blue-50/25"><td className="whitespace-nowrap px-6 py-4 font-semibold text-text-muted">{new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" }).format(new Date(row.occurredAt))}</td><td className="px-5 py-4"><InventoryStatusBadge tone={eventTone(row.type)}>{eventLabel[row.type]}</InventoryStatusBadge></td><td className="max-w-[300px] px-5 py-4"><p className="truncate font-bold text-text-main" title={row.description}>{row.description}</p></td><td className="px-5 py-4 text-text-muted">{row.reservationCode ? `${row.reservationCode}${row.roomName ? ` · ${row.roomName}` : ""}` : "Balcão"}</td><td className={`px-5 py-4 text-right font-extrabold tabular-nums ${row.valueCents !== null && row.valueCents < 0 ? "text-red-600" : "text-text-main"}`}>{row.valueCents === null ? "-" : formatMoney(row.valueCents)}</td><td className="px-5 py-4 font-semibold text-text-main">{row.actorName}</td><td className="px-6 py-4"><div className="flex items-center gap-2"><InventoryStatusBadge tone={row.status === "cancelled" ? "red" : row.status === "completed" ? "green" : "neutral"}>{row.status === "completed" ? "Concluído" : row.status === "cancelled" ? "Cancelado" : row.status === "confirmed" ? "Confirmado" : "Registrado"}</InventoryStatusBadge>{canCancel && row.saleId && row.status === "completed" && <button type="button" onClick={() => setCancelEvent(row)} title="Cancelar venda" aria-label="Cancelar venda" className="flex h-7 w-7 items-center justify-center rounded-lg text-text-muted hover:bg-red-50 hover:text-red-600"><Trash2 size={14} /></button>}</div></td></tr>)}</tbody></table></div>}
      <footer className="flex items-center justify-between border-t border-border-subtle px-6 py-3 text-[10px] font-semibold text-text-muted"><span>Mostrando {rows.length} de {history?.totalCount || 0} registros</span><div className="flex items-center gap-2"><button type="button" disabled={page <= 1} onClick={() => setPage((value) => value - 1)} title="Página anterior" aria-label="Página anterior" className="flex h-8 w-8 items-center justify-center rounded-lg border border-border-subtle disabled:opacity-35"><ChevronLeft size={14} /></button><span className="flex h-8 min-w-8 items-center justify-center rounded-lg border border-blue-500 px-2 font-bold text-blue-700">{page}</span><button type="button" disabled={page >= totalPages} onClick={() => setPage((value) => value + 1)} title="Próxima página" aria-label="Próxima página" className="flex h-8 w-8 items-center justify-center rounded-lg border border-border-subtle disabled:opacity-35"><ChevronRight size={14} /></button></div></footer>
    </section>
    {cancelEvent && <InventoryModalShell title="CANCELAR VENDA" eyebrow="A reversão de estoque será registrada no histórico" onClose={() => setCancelEvent(null)} widthClass="max-w-[560px]" footer={<><button type="button" onClick={() => setCancelEvent(null)} className="h-10 rounded-lg border border-border-subtle px-5 text-[11px] font-bold text-text-muted">Voltar</button><button type="button" disabled={cancelling || !cancelReason.trim()} onClick={() => void cancelSale()} className="h-10 rounded-lg bg-red-600 px-5 text-[11px] font-bold text-white disabled:opacity-50">Confirmar cancelamento</button></>}><div className="space-y-4 p-6"><p className="text-[11px] font-medium leading-relaxed text-text-muted">{cancelEvent.description} · {cancelEvent.valueCents === null ? "Sem valor" : formatMoney(cancelEvent.valueCents)}</p><InventoryField label="Motivo do cancelamento"><textarea autoFocus value={cancelReason} onChange={(event) => setCancelReason(event.target.value.slice(0, 240))} rows={4} className={`${inventoryInputClass} h-auto resize-none py-3`} /></InventoryField></div></InventoryModalShell>}
  </div>;
};
