/**
 * Reservation Map V2 — Inflowork dark theme.
 *
 * Ported from the Claude Design "Mapa de Reservas" deliverable
 * (tmp/mapa-design.html). This is a parallel implementation that consumes
 * the SAME props contract as the legacy ReservationMap so the surrounding
 * App.tsx wiring (cancel, reschedule, payment, view-full, etc.) keeps
 * working unchanged.
 *
 * Activation:
 *   - Build-time:    set VITE_NEW_MAP_ENABLED=1
 *   - Runtime opt-in: localStorage.setItem("roomix:new-map", "1") then reload
 *
 * V2 explicitly DOES NOT replace the legacy map. The feature flag chooses
 * between the two so we can A/B in staging without risking the P0/P1 work
 * already wired into the legacy component.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ReactDOM from "react-dom";
import "./ReservationMapV2.css";
import { aggregateDashboardFinance } from "../utils/bookingFinance";
import {
  evaluateMapDragTarget,
  type DragSource as MapDragSource,
} from "../utils/reservationMapDrag";
import {
  DEFAULT_PAST_DAYS_OFFSET,
  computeReservationMapStartDate,
  normalizePastDaysOffset,
} from "../utils/reservationMapDate";
import { getRoomDisplayName, getRoomShortCode } from "../utils/displayIdentity";
import {
  ReservationMapCalendarMode,
  getReservationMapCalendarMonthLabels,
  getReservationMapCalendarTitleParts,
  getReservationMapCalendarWeekdayLabels,
  getReservationMapCalendarYearBlock,
  shiftReservationMapCalendarViewDate,
} from "../utils/reservationMapCalendar";

const RMV2_LAYER_Z = {
  floatingMenu: 1000,
  popover: 1000,
} as const;

export interface ReservationMapV2Booking {
  id: string;
  roomId: string;
  guest: string;
  status: string;
  paymentStatus?: string;
  start: Date;
  duration: number;
  totalPrice?: number | null;
  price?: number | null;
  paidAmount?: number | null;
  channel?: string | null;
}

export interface ReservationMapV2Room {
  id: string;
  number?: string | number | null;
  unitNumber?: string | number | null;
  displayName?: string | null;
  name?: string | null;
  typeId?: string | null;
  roomTypeId?: string | null;
  capacity?: number | null;
  active?: boolean;
  isShared?: boolean;
}

export interface ReservationMapV2RoomType {
  id: string;
  name?: string | null;
  capacity?: number | null;
  defaultOccupancy?: number | null;
  isSuite?: boolean | null;
  isShared?: boolean | null;
}

export interface ReservationMapV2Cell {
  finalAmount?: number | null;
  minNights?: number | null;
  isMissingRate?: boolean | null;
  sourceLabel?: string | null;
}

export interface ReservationMapV2Props {
  rooms: ReservationMapV2Room[];
  roomTypes?: ReservationMapV2RoomType[];
  bookings: ReservationMapV2Booking[];
  /**
   * Property theme accent (hex / hsl / rgb). When provided, the map's
   * primary accent (`--rmv2-mint`) is overridden so dots, badges, and
   * "pago" highlights follow the property's brand color set in
   * Configurações → Marca → Tema do sistema. Defaults to the original
   * mint when omitted.
   */
  themeAccent?: string | null;
  startDate?: Date;
  daysCount?: number;
  /**
   * How many calendar days BEFORE today the map should render at initial open.
   * Default = 2 (today lands in the 3rd column). Clamped 0..7 by
   * normalizePastDaysOffset(). Configurable per property via the property
   * preferences (Configurações da Propriedade → Operação / Reservas).
   */
  pastDaysOffset?: number;
  /** Rate calendar lookup: keys "roomId|YYYY-MM-DD" → cell. */
  rateCells?: Record<string, ReservationMapV2Cell>;
  /** Fallback per-room base price (used when rateCells has no entry). */
  defaultPriceByRoom?: Record<string, number>;
  currency?: string;
  locale?: string;
  isReadOnly?: boolean;
  onOpenReservation?: (b: ReservationMapV2Booking) => void;
  /**
   * Fired when the user finishes selecting a stay in the grid.
   * `nights` is included when the user picked a range (two clicks);
   * undefined when only the start date was provided (e.g. keyboard shortcut).
   * Parent should open NewReservationFlow with these values pre-filled.
   */
  onCreateReservation?: (params: { roomId: string; date: Date; nights?: number }) => void;
  /**
   * Optional: fired when the user selects a range and chooses the "Bloquear
   * período" action from the selection menu. Parent decides whether to open
   * a block-creation modal or pass through to a backend mutation. When
   * undefined, the block action is hidden from the menu.
   */
  onCreateBlock?: (params: { roomId: string; startDate: Date; nights: number }) => void;
  /** Optional row actions — when provided, surface in the right-click menu. */
  onCheckIn?: (b: ReservationMapV2Booking) => void | Promise<unknown>;
  onCheckOut?: (b: ReservationMapV2Booking) => void | Promise<unknown>;
  onCollectPayment?: (b: ReservationMapV2Booking) => void | Promise<unknown>;
  /**
   * Remove an operational block (status="blocked"). When present, the block
   * detail panel shows a "Remover bloqueio" action. Implemented at the parent
   * by setting the reservation's status to "cancelled" (which removes it from
   * the grid via the existing cancellation filter in P0.4).
   */
  onRemoveBlock?: (b: ReservationMapV2Booking) => void | Promise<unknown>;
  onPrevPeriod?: () => void;
  onNextPeriod?: () => void;
  onStatusFilterClick?: () => void;
  /**
   * Bookings (by id) that have an OPEN overbooking incident. The map renders
   * an OVERBOOKING badge over the corresponding ResvBar. The list comes from
   * the parent (App.tsx) which fetches /api/.../overbooking/incidents.
   */
  overbookingBookingIds?: ReadonlySet<string>;
  /** Number of OPEN overbooking incidents for this property — drives the topbar chip. */
  overbookingOpenCount?: number;
  /** Fired when the user clicks the topbar overbooking chip. */
  onOpenOverbookingPanel?: () => void;
  /**
   * Active property id. Used by drag-to-relocate to refuse cross-property
   * drops at the UI layer. The backend re-validates regardless.
   */
  activePropertyId?: string | null;
  /**
   * Fired when the operator confirms a drag-to-relocate. The parent (App.tsx)
   * MUST call `reservationApiService.updateReservation` with the new roomId
   * (and unchanged dates). The backend re-runs `ensureNoReservationConflict`
   * server-side. On failure the parent shows an error toast and DOES NOT
   * mutate local state.
   *
   * Drag never changes the check-in/check-out dates. Date changes are
   * blocked by the map's drop classifier and must be done inside the
   * reservation via "Alterar datas".
   */
  onRelocateReservation?: (params: {
    booking: ReservationMapV2Booking;
    fromRoomId: string;
    toRoomId: string;
  }) => void | Promise<unknown>;
  /** Optional override for the "today" timestamp (useful in tests). */
  now?: Date;
}

type ResvStatusToken = "pago" | "parcial" | "pendente" | "vencido" | "checked" | "block";
type ChannelToken = "direto" | "booking" | "airbnb" | "expedia" | "block";

const toDateKey = (date: Date) => date.toISOString().slice(0, 10);
const startOfDay = (date: Date) => {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
};
const addDays = (date: Date, n: number) => {
  const d = startOfDay(date);
  d.setDate(d.getDate() + n);
  return d;
};
const isSameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() &&
  a.getMonth() === b.getMonth() &&
  a.getDate() === b.getDate();
const isWeekend = (d: Date) => d.getDay() === 0 || d.getDay() === 6;
const formatBRLNumber = (value: number) =>
  Math.round(value).toLocaleString("pt-BR");

const DOW_PT = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];
const MONTH_PT = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

const resolveStatus = (b: ReservationMapV2Booking): ResvStatusToken => {
  if (b.status === "cancelled" || b.status === "no_show") return "block";
  if (b.status === "in-house" || b.status === "checked_in" || b.status === "in_stay") return "checked";
  const pay = String(b.paymentStatus || "").toLowerCase();
  if (pay === "expired" || pay === "overdue" || pay === "past_due") return "vencido";
  if (pay === "fully-paid" || pay === "paid") return "pago";
  if (pay === "partial" || pay === "partially-paid" || pay === "partially_paid") return "parcial";
  return "pendente";
};

const STATUS_LABEL: Record<ResvStatusToken, string> = {
  pago: "pago",
  parcial: "parcial",
  pendente: "pendente",
  vencido: "vencido",
  checked: "em casa",
  block: "bloqueio",
};

const resolveChannel = (b: ReservationMapV2Booking): ChannelToken => {
  const raw = String(b.channel || "").toLowerCase();
  if (b.status === "cancelled" || b.status === "no_show") return "block";
  if (raw.includes("booking")) return "booking";
  if (raw.includes("airbnb")) return "airbnb";
  if (raw.includes("expedia")) return "expedia";
  return "direto";
};

const CHANNEL_META: Record<ChannelToken, { label: string; letter: string; cls: string }> = {
  direto: { label: "Direto", letter: "D", cls: "rmv2-ch-direto" },
  booking: { label: "Booking", letter: "B", cls: "rmv2-ch-booking" },
  airbnb: { label: "Airbnb", letter: "A", cls: "rmv2-ch-airbnb" },
  expedia: { label: "Expedia", letter: "E", cls: "rmv2-ch-expedia" },
  block: { label: "Bloqueio", letter: "⏸", cls: "rmv2-ch-direto" },
};

interface PreparedDay {
  date: Date;
  iso: string;
  dow: string;
  num: number;
  month: string;
  weekend: boolean;
  today: boolean;
}

interface PreparedResv {
  booking: ReservationMapV2Booking;
  startIdx: number;
  endIdx: number;
  status: ResvStatusToken;
  channel: ChannelToken;
  nightly: number;
  total: number;
  action: string | null;
}

interface PreparedRoom {
  room: ReservationMapV2Room;
  number: string;
  name: string;
  tag: string;
  occupancyPct: number;
  reservations: PreparedResv[];
  coveredDays: boolean[];
}

const buildDays = (start: Date, count: number, now: Date): PreparedDay[] => {
  const today = startOfDay(now);
  return Array.from({ length: count }, (_, i) => {
    const date = addDays(start, i);
    return {
      date,
      iso: toDateKey(date),
      dow: DOW_PT[date.getDay()],
      num: date.getDate(),
      month: MONTH_PT[date.getMonth()],
      weekend: isWeekend(date),
      today: isSameDay(date, today),
    };
  });
};

const computeAction = (b: ReservationMapV2Booking, now: Date): string | null => {
  const today = startOfDay(now);
  const checkIn = startOfDay(b.start);
  const checkOut = addDays(checkIn, Math.max(1, b.duration || 1));
  if (b.status === "in-house" || b.status === "checked_in" || b.status === "in_stay") {
    return "in-house";
  }
  if (isSameDay(checkIn, today)) return "check-in hoje";
  if (isSameDay(checkOut, today)) return "check-out hoje";
  // Tomorrow check-in flag
  const tomorrow = addDays(today, 1);
  if (isSameDay(checkIn, tomorrow)) return "check-in amanhã";
  return null;
};

const prepareRoom = (
  room: ReservationMapV2Room,
  bookings: ReservationMapV2Booking[],
  days: PreparedDay[],
  rangeStart: Date,
  rangeEnd: Date,
  roomTypes: ReservationMapV2RoomType[],
  now: Date,
): PreparedRoom => {
  const typeId = room.roomTypeId || room.typeId || null;
  const type = typeId ? roomTypes.find((rt) => rt.id === typeId) : undefined;
  const capacity = Number(type?.capacity ?? type?.defaultOccupancy ?? room.capacity ?? 0);
  const isSuite = Boolean(type?.isSuite);
  const tagParts: string[] = [];
  if (type?.name) tagParts.push(type.name);
  else if (isSuite) tagParts.push("Suíte");
  else if (room.isShared) tagParts.push("Compartilhado");
  else tagParts.push("Standard");
  if (capacity > 0) tagParts.push(`${capacity} hósp.`);
  const tag = tagParts.join(" · ");
  const number = getRoomShortCode(room);
  const name = getRoomDisplayName(room);

  const myBookings = bookings.filter(
    (b) => b.roomId === room.id && b.status !== "cancelled" && b.status !== "no_show",
  );
  const reservations: PreparedResv[] = [];
  const coveredDays = new Array(days.length).fill(false);
  let coveredNights = 0;

  myBookings.forEach((b) => {
    const checkIn = startOfDay(b.start);
    const checkOut = addDays(checkIn, Math.max(1, b.duration || 1));
    if (checkOut <= rangeStart) return;
    if (checkIn >= rangeEnd) return;
    const startIdx = Math.max(0, Math.floor((checkIn.getTime() - rangeStart.getTime()) / 86400000));
    const endIdx = Math.min(days.length, Math.ceil((checkOut.getTime() - rangeStart.getTime()) / 86400000));
    if (endIdx <= startIdx) return;
    for (let i = startIdx; i < endIdx; i += 1) {
      if (!coveredDays[i]) {
        coveredDays[i] = true;
        coveredNights += 1;
      }
    }
    const totalNights = Math.max(1, b.duration || 1);
    const totalPrice = Number(b.totalPrice ?? 0);
    const nightly = totalPrice > 0
      ? Math.round(totalPrice / totalNights)
      : Math.round(Number(b.price ?? 0));
    const total = totalPrice > 0 ? Math.round(totalPrice) : nightly * (endIdx - startIdx);
    reservations.push({
      booking: b,
      startIdx,
      endIdx,
      status: resolveStatus(b),
      channel: resolveChannel(b),
      nightly,
      total,
      action: computeAction(b, now),
    });
  });

  const occupancyPct = days.length > 0 ? Math.round((coveredNights / days.length) * 100) : 0;
  return { room, number, name, tag, occupancyPct, reservations, coveredDays };
};

const KpiArrowUp = () => (
  <svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor"><path d="M5 1l4 5H1z" /></svg>
);

const KpiArrowDown = () => (
  <svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor" style={{ transform: "rotate(180deg)" }}><path d="M5 1l4 5H1z" /></svg>
);

const ChannelBadge: React.FC<{ channel: ChannelToken }> = ({ channel }) => {
  const meta = CHANNEL_META[channel];
  return (
    <span className={`rmv2-resv__channel ${meta.cls}`} title={meta.label}>
      {meta.letter}
    </span>
  );
};

const HeaderRow: React.FC<{ days: PreparedDay[]; stats: { ins: number; outs: number }[] }> = ({ days, stats }) => (
  <div className="rmv2-map__head">
    <div className="rmv2-head-label">
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
        <rect x="2" y="3" width="12" height="11" rx="1.5" />
        <path d="M2 6h12M5 1.5v3M11 1.5v3" />
      </svg>
      Alocação de estadia
    </div>
    {days.map((d, i) => {
      const stat = stats[i] || { ins: 0, outs: 0 };
      const hasAction = stat.ins || stat.outs;
      return (
        <div
          key={d.iso}
          className={`rmv2-day ${d.weekend ? "is-weekend" : ""} ${d.today ? "is-today" : ""}`}
        >
          <div className="rmv2-day__dow">{d.dow}</div>
          <div className="rmv2-day__num">{d.num}</div>
          <div className="rmv2-day__month">{d.month}</div>
          <div className={`rmv2-day__count ${hasAction ? "has-action" : ""}`}>
            {stat.ins > 0 && <span className="pill in">↘ {stat.ins}</span>}
            {stat.outs > 0 && <span className="pill out">↗ {stat.outs}</span>}
          </div>
        </div>
      );
    })}
  </div>
);

/**
 * Hover popover with full reservation detail. Portaled to document.body so
 * it never gets clipped by the grid's overflow / sticky cells. Reads its
 * data from `resv` and positions itself via the anchor rect captured on
 * mouse enter. Closing has a small delay so the user can move the cursor
 * onto the popover (e.g., to click the "Abrir reserva" action) without
 * flicker.
 */
const ResvHoverPopover: React.FC<{
  resv: PreparedResv;
  anchorRect: DOMRect;
  hasOverbooking?: boolean;
  onClose: () => void;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
  onOpenReservation?: (b: ReservationMapV2Booking) => void;
}> = ({ resv, anchorRect, hasOverbooking, onClose, onPointerEnter, onPointerLeave, onOpenReservation }) => {
  const { booking, status, startIdx, endIdx, nightly, total } = resv;
  const guest = booking.guest || "Sem hóspede";
  const nights = endIdx - startIdx;
  // Position: prefer below the anchor; flip above if it would clip the
  // viewport bottom. Right-align with the anchor's right edge so long
  // popovers extend to the left rather than off-screen.
  const popoverWidth = 320;
  const viewportH = typeof window !== "undefined" ? window.innerHeight : 800;
  const viewportW = typeof window !== "undefined" ? window.innerWidth : 1200;
  const spaceBelow = viewportH - anchorRect.bottom;
  const preferBelow = spaceBelow >= 220;
  const top = preferBelow ? anchorRect.bottom + 8 : Math.max(8, anchorRect.top - 220);
  const rawLeft = anchorRect.left;
  const left = Math.min(Math.max(8, rawLeft), Math.max(8, viewportW - popoverWidth - 8));
  const checkInStr = booking.start.toLocaleDateString("pt-BR", { day: "2-digit", month: "short" });
  const checkOutDate = new Date(booking.start);
  checkOutDate.setDate(checkOutDate.getDate() + booking.duration);
  const checkOutStr = checkOutDate.toLocaleDateString("pt-BR", { day: "2-digit", month: "short" });
  const channelLabel = resv.channel === "block" ? "Bloqueio" : resv.channel.charAt(0).toUpperCase() + resv.channel.slice(1);
  return ReactDOM.createPortal(
    <div
      className={`rmv2-resv-popover ${preferBelow ? "rmv2-resv-popover--below" : "rmv2-resv-popover--above"}`}
      style={{ position: "fixed", top, left, width: popoverWidth, zIndex: RMV2_LAYER_Z.popover }}
      role="tooltip"
      onMouseEnter={onPointerEnter}
      onMouseLeave={onPointerLeave}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="rmv2-resv-popover__head">
        <div className="rmv2-resv-popover__title">{guest}</div>
        <div className="rmv2-resv-popover__badges">
          {hasOverbooking ? <span className="rmv2-resv-popover__badge is-critical">OVERBOOKING</span> : null}
          <span className="rmv2-resv-popover__badge">{STATUS_LABEL[status]}</span>
          <span className="rmv2-resv-popover__badge">{channelLabel}</span>
        </div>
      </div>
      <div className="rmv2-resv-popover__body">
        <div className="rmv2-resv-popover__row">
          <span className="label">Check-in</span>
          <span className="value">{checkInStr}</span>
        </div>
        <div className="rmv2-resv-popover__row">
          <span className="label">Check-out</span>
          <span className="value">{checkOutStr}</span>
        </div>
        <div className="rmv2-resv-popover__row">
          <span className="label">Noites</span>
          <span className="value">{nights}</span>
        </div>
        <div className="rmv2-resv-popover__row">
          <span className="label">Diária</span>
          <span className="value">R$ {formatBRLNumber(nightly)}</span>
        </div>
        <div className="rmv2-resv-popover__row is-total">
          <span className="label">Total</span>
          <span className="value">R$ {formatBRLNumber(total)}</span>
        </div>
        {booking.paymentStatus ? (
          <div className="rmv2-resv-popover__row">
            <span className="label">Pagamento</span>
            <span className="value">{booking.paymentStatus}</span>
          </div>
        ) : null}
        {resv.action ? (
          <div className="rmv2-resv-popover__row">
            <span className="label">Ação</span>
            <span className="value">{resv.action}</span>
          </div>
        ) : null}
      </div>
      {onOpenReservation && status !== "block" ? (
        <div className="rmv2-resv-popover__actions">
          <button
            type="button"
            className="rmv2-resv-popover__btn"
            onClick={() => {
              onOpenReservation(booking);
              onClose();
            }}
          >
            Abrir reserva
          </button>
        </div>
      ) : null}
    </div>,
    document.body,
  );
};

const ResvBar: React.FC<{
  resv: PreparedResv;
  hasOverbooking?: boolean;
  /** True when this bar is currently being dragged for relocation. */
  isDragSource?: boolean;
  /** True when a horizontal-only drag (date-change attempt) is in-flight. */
  dragIsInvalid?: boolean;
  onClick?: (b: ReservationMapV2Booking) => void;
  onContextMenu?: (event: React.MouseEvent, b: ReservationMapV2Booking) => void;
  onOpenReservation?: (b: ReservationMapV2Booking) => void;
  /** Mouse enter on the card (parent uses it to open the popover with a delay). */
  onCardEnter?: (b: ReservationMapV2Booking, anchor: DOMRect) => void;
  /** Mouse leave on the card. */
  onCardLeave?: (b: ReservationMapV2Booking) => void;
  /** Drag handle started a drag — parent registers the source. */
  onDragStartHandle?: (b: ReservationMapV2Booking, source: MapDragSource) => void;
  onDragEndHandle?: () => void;
  /** Active property id — used to populate the drag source. */
  activePropertyId?: string | null;
}> = ({
  resv,
  hasOverbooking,
  isDragSource,
  dragIsInvalid,
  onClick,
  onContextMenu,
  onCardEnter,
  onCardLeave,
  onDragStartHandle,
  onDragEndHandle,
  activePropertyId,
}) => {
  const { booking, status, startIdx, endIdx, nightly, total, action } = resv;
  const guest = booking.guest || "Sem hóspede";
  const nights = endIdx - startIdx;
  const barRef = useRef<HTMLButtonElement | null>(null);
  const className = [
    "rmv2-resv",
    `rmv2-resv--${status}`,
    hasOverbooking ? "rmv2-resv--overbooking" : null,
    isDragSource ? "rmv2-resv--dragging" : null,
    dragIsInvalid ? "rmv2-resv--drag-invalid" : null,
  ]
    .filter(Boolean)
    .join(" ");
  const handleMouseEnter = () => {
    if (!onCardEnter) return;
    const rect = barRef.current?.getBoundingClientRect();
    if (rect) onCardEnter(booking, rect);
  };
  const handleMouseLeave = () => {
    onCardLeave?.(booking);
  };
  const isBlocked = status === "block";
  return (
    <button
      ref={barRef}
      type="button"
      className={className}
      style={{ gridColumn: `${startIdx + 2} / ${endIdx + 2}` }}
      onClick={() => onClick?.(booking)}
      onContextMenu={(event) => {
        if (!onContextMenu) return;
        event.preventDefault();
        onContextMenu(event, booking);
      }}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      aria-label={
        hasOverbooking
          ? `Reserva ${guest} (OVERBOOKING ABERTO)`
          : `Reserva ${guest}`
      }
    >
      <ChannelBadge channel={resv.channel} />
      {hasOverbooking ? (
        <span
          className="rmv2-resv__overbooking-badge"
          title="Conflito de disponibilidade aberto (overbooking)"
        >
          OVERBOOKING
        </span>
      ) : null}
      <div className="rmv2-resv__main">
        <span className="rmv2-resv__guest" title={guest}>{guest}</span>
        <span className="rmv2-resv__meta">
          <span className="status">{STATUS_LABEL[status]}</span>
          <span className="sep">·</span>
          <span>{nights}n</span>
          <span className="sep">·</span>
          <span>R$ {formatBRLNumber(nightly)}/noite</span>
        </span>
      </div>
      <div className="rmv2-resv__price">
        <span><span className="currency">R$</span>{formatBRLNumber(total)}</span>
        <span className="per-night">total</span>
      </div>
      {action && <div className="rmv2-resv__action">{action}</div>}
      {onDragStartHandle && !isBlocked ? (
        <span
          className="rmv2-resv__drag-handle"
          draggable
          role="button"
          aria-label="Arrastar reserva para outro quarto"
          title="Arrastar para outro quarto (mesma data)"
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          onDragStart={(e) => {
            e.stopPropagation();
            const source: MapDragSource = {
              reservationId: booking.id,
              propertyId: activePropertyId || "",
              currentRoomId: booking.roomId,
              startDayIndex: startIdx,
              endDayIndex: endIdx,
            };
            try {
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData("text/plain", booking.id);
            } catch {
              // Some browsers throw on setData in synthetic tests — ignore.
            }
            onDragStartHandle(booking, source);
          }}
          onDragEnd={(e) => {
            e.stopPropagation();
            onDragEndHandle?.();
          }}
        >
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
            <circle cx="6" cy="4" r="0.9" fill="currentColor" />
            <circle cx="6" cy="8" r="0.9" fill="currentColor" />
            <circle cx="6" cy="12" r="0.9" fill="currentColor" />
            <circle cx="10" cy="4" r="0.9" fill="currentColor" />
            <circle cx="10" cy="8" r="0.9" fill="currentColor" />
            <circle cx="10" cy="12" r="0.9" fill="currentColor" />
          </svg>
        </span>
      ) : null}
    </button>
  );
};

interface ResvContextMenuState {
  booking: ReservationMapV2Booking;
  status: ResvStatusToken;
  x: number;
  y: number;
}

const ResvContextMenu: React.FC<{
  state: ResvContextMenuState;
  onClose: () => void;
  onOpen: (b: ReservationMapV2Booking) => void;
  onCheckIn?: (b: ReservationMapV2Booking) => void | Promise<unknown>;
  onCheckOut?: (b: ReservationMapV2Booking) => void | Promise<unknown>;
  onCollectPayment?: (b: ReservationMapV2Booking) => void | Promise<unknown>;
}> = ({ state, onClose, onOpen, onCheckIn, onCheckOut, onCollectPayment }) => {
  useEffect(() => {
    const handle = () => onClose();
    window.addEventListener("mousedown", handle);
    window.addEventListener("scroll", handle, true);
    window.addEventListener("resize", handle);
    return () => {
      window.removeEventListener("mousedown", handle);
      window.removeEventListener("scroll", handle, true);
      window.removeEventListener("resize", handle);
    };
  }, [onClose]);
  const { booking, status } = state;
  const isCheckedIn = status === "checked";
  const canCheckIn = !isCheckedIn && status !== "block";
  const canCheckOut = isCheckedIn;
  const canCollect = status === "parcial" || status === "pendente" || status === "vencido";
  return (
    <div
      className="rmv2-context-menu"
      style={{ position: "fixed", left: state.x, top: state.y, zIndex: 50 }}
      onMouseDown={(event) => event.stopPropagation()}
    >
      <button
        type="button"
        className="rmv2-context-menu__item"
        onClick={() => {
          onOpen(booking);
          onClose();
        }}
      >
        Abrir reserva
      </button>
      {onCheckIn && canCheckIn && (
        <button
          type="button"
          className="rmv2-context-menu__item"
          onClick={() => {
            void onCheckIn(booking);
            onClose();
          }}
        >
          Realizar check-in
        </button>
      )}
      {onCheckOut && canCheckOut && (
        <button
          type="button"
          className="rmv2-context-menu__item"
          onClick={() => {
            void onCheckOut(booking);
            onClose();
          }}
        >
          Realizar check-out
        </button>
      )}
      {onCollectPayment && canCollect && (
        <button
          type="button"
          className="rmv2-context-menu__item"
          onClick={() => {
            void onCollectPayment(booking);
            onClose();
          }}
        >
          Cobrar pendência
        </button>
      )}
    </div>
  );
};

interface FreeCellSelectionState {
  isSelectionStart: boolean;
  isInSelectionRange: boolean;
  isHoverTarget: boolean;
  awaitingCheckout: boolean;
}

const FreeCell: React.FC<{
  dayIndex: number;
  day: PreparedDay;
  price: number | null;
  minNights: number;
  noRate: boolean;
  basePrice: number;
  selection: FreeCellSelectionState;
  onClick?: (event: React.MouseEvent) => void;
  onMouseEnter?: () => void;
  onDragOver?: (event: React.DragEvent) => void;
  onDrop?: (event: React.DragEvent) => void;
}> = ({ dayIndex, day, price, minNights, noRate, basePrice, selection, onClick, onMouseEnter, onDragOver, onDrop }) => {
  const isPremium = day.weekend && price !== null && price >= basePrice * 1.1;
  const minClass = minNights >= 3 ? "min-3" : "";
  const selectionClasses = [
    selection.isSelectionStart ? "is-selection-start" : "",
    selection.isInSelectionRange ? "is-in-selection" : "",
    selection.isHoverTarget ? "is-selection-target" : "",
  ]
    .filter(Boolean)
    .join(" ");
  if (noRate) {
    return (
      <button
        type="button"
        className={`rmv2-cell rmv2-cell--no-rate ${day.weekend ? "is-weekend" : ""} ${day.today ? "is-today-col" : ""} ${selectionClasses}`}
        style={{ gridColumn: dayIndex + 2 }}
        onClick={onClick}
        onMouseEnter={onMouseEnter}
        onDragOver={onDragOver}
        onDrop={onDrop}
        title="Sem tarifa configurada para esta data"
      >
        <span className="rmv2-cell__no-rate">
          <svg width="9" height="9" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
            <circle cx="6" cy="6" r="4.5" />
            <path d="M3.5 8.5L8.5 3.5" />
          </svg>
          Sem tarifa
        </span>
        <span className="rmv2-cell__min">Configure a diária</span>
      </button>
    );
  }
  const priceLabel = price !== null ? `R$ ${price}` : "—";
  const tooltip = `${priceLabel} · Mín. ${minNights} ${minNights === 1 ? "noite" : "noites"}`;
  return (
    <button
      type="button"
      className={`rmv2-cell ${day.weekend ? "is-weekend" : ""} ${day.today ? "is-today-col" : ""} ${selectionClasses}`}
      style={{ gridColumn: dayIndex + 2 }}
      onClick={onClick}
      onMouseEnter={onMouseEnter}
      onDragOver={onDragOver}
      onDrop={onDrop}
      title={tooltip}
    >
      {selection.isSelectionStart && (
        <span className="rmv2-cell__selection-tag">Início</span>
      )}
      {selection.isHoverTarget && !selection.isSelectionStart && (
        <span className="rmv2-cell__selection-tag rmv2-cell__selection-tag--end">Check-out</span>
      )}
      <span className={`rmv2-cell__price ${isPremium ? "is-premium" : ""}`}>
        <span className="currency">R$</span>{price !== null ? formatBRLNumber(price) : "—"}
      </span>
      <span className={`rmv2-cell__min ${minClass}`}>
        <svg width="9" height="9" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
          <path d="M5 1v4l2.5 1.5" />
          <circle cx="5" cy="5" r="4" />
        </svg>
        Mín. {minNights} {minNights === 1 ? "noite" : "noites"}
      </span>
    </button>
  );
};

const RoomRow: React.FC<{
  prepared: PreparedRoom;
  days: PreparedDay[];
  rateCells?: Record<string, ReservationMapV2Cell>;
  defaultPriceByRoom?: Record<string, number>;
  pendingSelection: { roomId: string; startDayIndex: number; startDate: Date } | null;
  hoverPreview: { roomId: string; endDayIndex: number } | null;
  overbookingBookingIds?: ReadonlySet<string>;
  onResvClick?: (b: ReservationMapV2Booking) => void;
  onResvContextMenu?: (event: React.MouseEvent, b: ReservationMapV2Booking, resv: PreparedResv) => void;
  onCellClick?: (params: { roomId: string; date: Date; dayIndex: number; event: React.MouseEvent }) => void;
  onCellHover?: (params: { roomId: string; dayIndex: number }) => void;
  // Drag/hover wiring from the parent.
  onResvCardEnter?: (b: ReservationMapV2Booking, anchor: DOMRect) => void;
  onResvCardLeave?: (b: ReservationMapV2Booking) => void;
  onResvDragStart?: (b: ReservationMapV2Booking, source: MapDragSource) => void;
  onResvDragEnd?: () => void;
  onResvDragOverRoom?: (params: { roomId: string; dayIndex: number; event: React.DragEvent }) => void;
  onResvDropOnRoom?: (params: { roomId: string; dayIndex: number; event: React.DragEvent }) => void;
  draggingReservationId?: string | null;
  dragInvalid?: boolean;
  activePropertyId?: string | null;
  onResvOpen?: (b: ReservationMapV2Booking) => void;
}> = ({
  prepared,
  days,
  rateCells,
  defaultPriceByRoom,
  pendingSelection,
  hoverPreview,
  overbookingBookingIds,
  onResvClick,
  onResvContextMenu,
  onCellClick,
  onCellHover,
  onResvCardEnter,
  onResvCardLeave,
  onResvDragStart,
  onResvDragEnd,
  onResvDragOverRoom,
  onResvDropOnRoom,
  draggingReservationId,
  dragInvalid,
  activePropertyId,
  onResvOpen: _onResvOpenUnused,
}) => {
  const basePrice = defaultPriceByRoom?.[prepared.room.id] ?? 0;
  return (
    <div className="rmv2-row">
      <div className="rmv2-room">
        <span className="rmv2-room__num">{prepared.number}</span>
        <span className="rmv2-room__dot" />
        <span className="rmv2-room__divider" />
        <div className="rmv2-room__body">
          <span className="rmv2-room__name">{prepared.name}</span>
          <span className="rmv2-room__tag">{prepared.tag}</span>
        </div>
        <div className="rmv2-room__meta">
          <span className={`rmv2-room__occ ${prepared.occupancyPct >= 75 ? "high" : ""}`}>{prepared.occupancyPct}%</span>
          <span className="rmv2-room__bar"><i style={{ width: `${prepared.occupancyPct}%` }} /></span>
        </div>
      </div>

      {days.map((day, i) => {
        if (prepared.coveredDays[i]) return null;
        const key = `${prepared.room.id}|${day.iso}`;
        const cell = rateCells?.[key];
        const noRate = Boolean(cell?.isMissingRate) || (!cell && basePrice <= 0);
        const price = cell && !cell.isMissingRate
          ? Number(cell.finalAmount ?? basePrice)
          : basePrice > 0
            ? basePrice
            : null;
        const minNights = Math.max(1, Number(cell?.minNights || 1));
        // Selection visual state for this cell. Only highlights when the
        // pending selection belongs to THIS room; switching rooms during a
        // selection silently resets the highlight in the abandoned row.
        const isMyRoom = pendingSelection?.roomId === prepared.room.id;
        const startIdx = isMyRoom ? pendingSelection!.startDayIndex : null;
        const hoverIdx = hoverPreview?.roomId === prepared.room.id ? hoverPreview.endDayIndex : null;
        const rangeEnd = startIdx !== null && hoverIdx !== null ? Math.max(startIdx, hoverIdx) : startIdx;
        const selection: FreeCellSelectionState = {
          isSelectionStart: startIdx === i,
          isInSelectionRange:
            startIdx !== null && rangeEnd !== null && i > startIdx && i <= rangeEnd,
          isHoverTarget: hoverIdx === i && startIdx !== null && i > startIdx,
          awaitingCheckout: startIdx !== null,
        };
        return (
          <FreeCell
            key={key}
            dayIndex={i}
            day={day}
            price={noRate ? null : price}
            minNights={minNights}
            noRate={noRate}
            basePrice={basePrice}
            selection={selection}
            onClick={(event) =>
              onCellClick?.({ roomId: prepared.room.id, date: day.date, dayIndex: i, event })
            }
            onMouseEnter={() => onCellHover?.({ roomId: prepared.room.id, dayIndex: i })}
            onDragOver={
              onResvDragOverRoom
                ? (event) => onResvDragOverRoom({ roomId: prepared.room.id, dayIndex: i, event })
                : undefined
            }
            onDrop={
              onResvDropOnRoom
                ? (event) => onResvDropOnRoom({ roomId: prepared.room.id, dayIndex: i, event })
                : undefined
            }
          />
        );
      })}

      {prepared.reservations.map((resv) => (
        <ResvBar
          key={resv.booking.id}
          resv={resv}
          hasOverbooking={overbookingBookingIds?.has(resv.booking.id)}
          isDragSource={draggingReservationId === resv.booking.id}
          dragIsInvalid={dragInvalid && draggingReservationId === resv.booking.id}
          activePropertyId={activePropertyId}
          onClick={onResvClick}
          onContextMenu={
            onResvContextMenu ? (event, b) => onResvContextMenu(event, b, resv) : undefined
          }
          onCardEnter={onResvCardEnter}
          onCardLeave={onResvCardLeave}
          onDragStartHandle={onResvDragStart}
          onDragEndHandle={onResvDragEnd}
        />
      ))}
    </div>
  );
};

const RANGE_OPTIONS = [7, 14, 30, 60] as const;

const STATUS_FILTER_OPTIONS: Array<{ value: ResvStatusToken | "all"; label: string; dotColor: string }> = [
  { value: "all", label: "Todos os status", dotColor: "#eceef1" },
  { value: "pago", label: "Totalmente pago", dotColor: "var(--rmv2-mint)" },
  { value: "parcial", label: "Parcialmente pago", dotColor: "#ffb13d" },
  { value: "pendente", label: "Pagamento pendente", dotColor: "#f4c947" },
  { value: "vencido", label: "Vencido", dotColor: "#ef4f5e" },
  { value: "checked", label: "Em casa", dotColor: "#56b7ff" },
  { value: "block", label: "Bloqueio", dotColor: "#6e727a" },
];

const Topbar: React.FC<{
  rangeLabel: string;
  daysCount: number;
  effectiveStart: Date;
  statusFilter: ResvStatusToken | "all";
  onStatusFilterChange: (filter: ResvStatusToken | "all") => void;
  onRangeChange: (days: number) => void;
  onPrev?: () => void;
  onNext?: () => void;
  onSetStartDate: (date: Date) => void;
  onCreate?: () => void;
  locale?: string;
  viewMode: "timeline" | "list";
  onViewModeChange: (mode: "timeline" | "list") => void;
  overbookingOpenCount?: number;
  onOpenOverbookingPanel?: () => void;
  /** Property theme accent (forwarded to the calendar popover so the
   *  themed `--rmv2-mint` carries through into the portaled element). */
  themeAccent?: string | null;
}> = ({
  rangeLabel,
  daysCount,
  effectiveStart,
  statusFilter,
  onStatusFilterChange,
  onRangeChange,
  onPrev,
  onNext,
  onSetStartDate,
  onCreate,
  locale,
  viewMode,
  onViewModeChange,
  overbookingOpenCount,
  onOpenOverbookingPanel,
  themeAccent,
}) => {
  const [calendarOpen, setCalendarOpen] = useState(false);
  const calendarWrapRef = React.useRef<HTMLDivElement | null>(null);
  const datePillBtnRef = React.useRef<HTMLButtonElement | null>(null);
  // Anchor rect for the portaled calendar popover. Captured every time the
  // popover opens (and on viewport resize, so the popover keeps its alignment
  // if the topbar layout shifts).
  const [calendarAnchorRect, setCalendarAnchorRect] = useState<DOMRect | null>(null);
  const syncCalendarAnchor = useCallback(() => {
    const rect =
      datePillBtnRef.current?.getBoundingClientRect() ||
      calendarWrapRef.current?.getBoundingClientRect() ||
      null;
    setCalendarAnchorRect(rect);
    return rect;
  }, []);
  useEffect(() => {
    if (!calendarOpen) {
      setCalendarAnchorRect(null);
      return;
    }
    syncCalendarAnchor();
    window.addEventListener("resize", syncCalendarAnchor);
    window.addEventListener("scroll", syncCalendarAnchor, true);
    return () => {
      window.removeEventListener("resize", syncCalendarAnchor);
      window.removeEventListener("scroll", syncCalendarAnchor, true);
    };
  }, [calendarOpen, syncCalendarAnchor]);
  const [rangeOpen, setRangeOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  // Close any open menu when the user clicks outside the topbar.
  const rangeRef = React.useRef<HTMLDivElement | null>(null);
  const filterRef = React.useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!rangeOpen && !filterOpen) return;
    const handle = (event: MouseEvent) => {
      if (rangeRef.current && rangeRef.current.contains(event.target as Node)) return;
      if (filterRef.current && filterRef.current.contains(event.target as Node)) return;
      setRangeOpen(false);
      setFilterOpen(false);
    };
    document.addEventListener("mousedown", handle);
    return () => document.removeEventListener("mousedown", handle);
  }, [rangeOpen, filterOpen]);

  return (
    <div className="rmv2-topbar">
      <div className="rmv2-topbar__group">
        <div className="rmv2-seg" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "timeline"}
            className={`rmv2-seg__btn ${viewMode === "timeline" ? "is-active" : ""}`}
            onClick={() => onViewModeChange("timeline")}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
              <path d="M2 4h12M2 8h12M2 12h12" />
              <circle cx="5" cy="4" r="1.5" fill="currentColor" />
              <circle cx="10" cy="8" r="1.5" fill="currentColor" />
              <circle cx="7" cy="12" r="1.5" fill="currentColor" />
            </svg>
            Linha do Tempo
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "list"}
            className={`rmv2-seg__btn ${viewMode === "list" ? "is-active" : ""}`}
            onClick={() => onViewModeChange("list")}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
              <rect x="2" y="3" width="12" height="2.5" rx=".5" />
              <rect x="2" y="7" width="12" height="2.5" rx=".5" />
              <rect x="2" y="11" width="12" height="2.5" rx=".5" />
            </svg>
            Visualização em Lista
          </button>
        </div>
        <button type="button" className="rmv2-icon-btn" aria-label="Período anterior" onClick={onPrev}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="10 4 6 8 10 12" />
          </svg>
        </button>
        <div className="rmv2-date-pill-wrap" ref={calendarWrapRef}>
          <button
            ref={datePillBtnRef}
            type="button"
            className="rmv2-date-pill"
            aria-haspopup="dialog"
            aria-expanded={calendarOpen}
            onClick={() => {
              setRangeOpen(false);
              setFilterOpen(false);
              setCalendarOpen((current) => {
                if (current) {
                  setCalendarAnchorRect(null);
                  return false;
                }
                syncCalendarAnchor();
                return true;
              });
            }}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="mint">
              <rect x="2" y="3" width="12" height="11" rx="1.5" />
              <path d="M2 6h12M5 1.5v3M11 1.5v3" />
            </svg>
            <span>{rangeLabel}</span>
            <svg className="caret" width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="3 5 6 8 9 5" />
            </svg>
          </button>
          {calendarOpen && calendarAnchorRect && (
            <RmvCalendarPopover
              selectedDate={effectiveStart}
              anchorRect={calendarAnchorRect}
              onSelect={(date) => {
                onSetStartDate(date);
              }}
              onClose={() => setCalendarOpen(false)}
              locale={locale}
              themeAccent={themeAccent}
            />
          )}
        </div>
        <button type="button" className="rmv2-icon-btn" aria-label="Próximo período" onClick={onNext}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="6 4 10 8 6 12" />
          </svg>
        </button>
        <div className="rmv2-menu-wrap" ref={rangeRef}>
          <button
            type="button"
            className="rmv2-range-pill"
            aria-haspopup="menu"
            aria-expanded={rangeOpen}
            onClick={() => {
              setFilterOpen(false);
              setRangeOpen((current) => !current);
            }}
          >
            <span>{daysCount} dias</span>
            <svg className="caret" width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="3 5 6 8 9 5" />
            </svg>
          </button>
          {rangeOpen && (
            <div className="rmv2-menu" role="menu">
              {RANGE_OPTIONS.map((days) => (
                <button
                  key={days}
                  type="button"
                  role="menuitemradio"
                  aria-checked={daysCount === days}
                  className={`rmv2-menu__item ${daysCount === days ? "is-active" : ""}`}
                  onClick={() => {
                    onRangeChange(days);
                    setRangeOpen(false);
                  }}
                >
                  <span>{days} dias</span>
                  {daysCount === days && (
                    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="2 7 5 10 10 3" />
                    </svg>
                  )}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
      <div className="rmv2-topbar__group">
        <div className="rmv2-menu-wrap" ref={filterRef}>
          <button
            type="button"
            className={`rmv2-btn rmv2-btn--ghost ${statusFilter !== "all" ? "is-active" : ""}`}
            aria-haspopup="menu"
            aria-expanded={filterOpen}
            onClick={() => {
              setRangeOpen(false);
              setFilterOpen((current) => !current);
            }}
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
              <polygon points="2 3 14 3 9.5 9 9.5 13 6.5 13 6.5 9" />
            </svg>
            {statusFilter === "all"
              ? "Filtrar por status"
              : STATUS_FILTER_OPTIONS.find((o) => o.value === statusFilter)?.label || "Filtrar por status"}
            {statusFilter !== "all" && (
              <span
                role="button"
                aria-label="Limpar filtro"
                onClick={(event) => {
                  event.stopPropagation();
                  onStatusFilterChange("all");
                }}
                className="rmv2-btn__clear"
              >
                ×
              </span>
            )}
          </button>
          {filterOpen && (
            <div className="rmv2-menu rmv2-menu--right" role="menu">
              {STATUS_FILTER_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  role="menuitemradio"
                  aria-checked={statusFilter === opt.value}
                  className={`rmv2-menu__item ${statusFilter === opt.value ? "is-active" : ""}`}
                  onClick={() => {
                    onStatusFilterChange(opt.value);
                    setFilterOpen(false);
                  }}
                >
                  <span className="rmv2-menu__dot" style={{ background: opt.dotColor }} />
                  <span>{opt.label}</span>
                  {statusFilter === opt.value && (
                    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="2 7 5 10 10 3" />
                    </svg>
                  )}
                </button>
              ))}
            </div>
          )}
        </div>
        {overbookingOpenCount && overbookingOpenCount > 0 && onOpenOverbookingPanel ? (
          <button
            type="button"
            className="rmv2-btn rmv2-btn--overbooking"
            onClick={onOpenOverbookingPanel}
            aria-label={`${overbookingOpenCount} overbooking abertos. Abrir lista de incidentes.`}
            title="Conflitos de disponibilidade pendentes"
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M8 1.5l6.5 11.5h-13z" />
              <line x1="8" y1="6" x2="8" y2="9.5" />
              <circle cx="8" cy="11.5" r="0.7" fill="currentColor" />
            </svg>
            {overbookingOpenCount} overbooking{overbookingOpenCount > 1 ? "s" : ""}
          </button>
        ) : null}
        <button
          type="button"
          className="rmv2-btn rmv2-btn--primary"
          onClick={() => {
            setCalendarOpen(false);
            setRangeOpen(false);
            setFilterOpen(false);
            onCreate?.();
          }}
        >
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M8 3v10M3 8h10" />
          </svg>
          Nova Reserva
        </button>
      </div>
    </div>
  );
};

const KpiBar: React.FC<{
  daysCount: number;
  occupancyPct: number;
  occupiedNights: number;
  totalNights: number;
  expectedRevenue: number;
  receivedRevenue: number;
  avgDaily: number;
  revPar: number;
  checkInsToday: number;
  checkOutsToday: number;
}> = ({ daysCount, occupancyPct, occupiedNights, totalNights, expectedRevenue, receivedRevenue, avgDaily, revPar, checkInsToday, checkOutsToday }) => (
  <div className="rmv2-kpi-bar">
    <div className="rmv2-kpi">
      <div className="rmv2-kpi__label">
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M2 13L6 8l3 3 5-7" /></svg>
        Ocupação · {daysCount} dias
      </div>
      <div className="rmv2-kpi__value">{occupancyPct}<span className="unit">%</span>
        <span className="small" style={{ marginLeft: "auto", color: "var(--rmv2-text-faint)" }}>{occupiedNights} / {totalNights} noites</span>
      </div>
      <div className="rmv2-occ-bar"><i style={{ width: `${occupancyPct}%` }} /></div>
      <div className="rmv2-kpi__delta">
        <KpiArrowUp />
        ocupação ativa <span className="muted">no período</span>
      </div>
    </div>
    <div className="rmv2-kpi">
      <div className="rmv2-kpi__label">
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M8 1v14M11 4H6.5a2 2 0 100 4h3a2 2 0 110 4H5" /></svg>
        Receita prevista
      </div>
      <div className="rmv2-kpi__value"><span className="currency">R$</span>{formatBRLNumber(expectedRevenue)}</div>
      <div className="rmv2-kpi__delta">
        <KpiArrowUp />
        R$ {formatBRLNumber(receivedRevenue)} <span className="muted">recebido</span>
      </div>
    </div>
    <div className="rmv2-kpi">
      <div className="rmv2-kpi__label">
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6"><circle cx="8" cy="8" r="6" /><path d="M8 4v4l3 2" /></svg>
        Diária média
      </div>
      <div className="rmv2-kpi__value"><span className="currency">R$</span>{formatBRLNumber(avgDaily)}<span className="small">/noite</span></div>
      <div className="rmv2-kpi__delta">
        <span className="muted">média ponderada</span>
      </div>
    </div>
    <div className="rmv2-kpi">
      <div className="rmv2-kpi__label">
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M2 13a6 6 0 0112 0" /><circle cx="8" cy="5" r="2.5" /></svg>
        RevPAR
      </div>
      <div className="rmv2-kpi__value"><span className="currency">R$</span>{formatBRLNumber(revPar)}<span className="small">/uh</span></div>
      <div className={`rmv2-kpi__delta ${revPar < avgDaily ? "down" : ""}`}>
        {revPar < avgDaily ? <KpiArrowDown /> : <KpiArrowUp />}
        <span className="muted">por unidade habitacional</span>
      </div>
    </div>
    <div className="rmv2-kpi rmv2-kpi--split">
      <div className="rmv2-kpi__label">
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M3 8h10M10 5l3 3-3 3" /></svg>
        Movimentação · hoje
      </div>
      <div className="rmv2-kpi__split-row">
        <span className="label rmv2-arrow-in">
          <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M2 6h8" /><polyline points="7 3 10 6 7 9" /></svg>
          Check-ins
        </span>
        <span className="value">{checkInsToday}</span>
      </div>
      <div className="rmv2-kpi__split-row">
        <span className="label rmv2-arrow-out">
          <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M10 6H2" /><polyline points="5 3 2 6 5 9" /></svg>
          Check-outs
        </span>
        <span className="value">{checkOutsToday}</span>
      </div>
    </div>
  </div>
);

/**
 * Block detail panel.
 *
 * Shown when the user clicks a status="blocked" bar on the map. Critical
 * design decision: blocks are NOT reservations and must never reach
 * FullReservationView (which surfaces guest, payment, FNRH, chat, folio,
 * invoice — all irrelevant for an availability block). This panel
 * deliberately shows only the data that exists on a block: room, dates,
 * reason. The optional "Remover bloqueio" action calls the parent so the
 * reservation gets transitioned to status="cancelled" (and disappears
 * from the grid via the P0.4 cancellation filter).
 */
const BlockDetailPanel: React.FC<{
  booking: ReservationMapV2Booking;
  resv: PreparedResv;
  onClose: () => void;
  onRemove?: () => void | Promise<unknown>;
}> = ({ booking, resv, onClose, onRemove }) => {
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onClose]);
  const start = startOfDay(booking.start);
  const nights = Math.max(1, resv.endIdx - resv.startIdx);
  const end = addDays(start, nights);
  const reason = (booking.guest || "").trim();
  const fmt = (d: Date) =>
    d.toLocaleDateString("pt-BR", { day: "2-digit", month: "short", year: "numeric" });
  return ReactDOM.createPortal(
    <div
      className="fixed inset-0 z-[2000] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="rmv2-block-detail-title"
      onClick={onClose}
    >
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" />
      <div
        className="relative z-10 w-full max-w-md rounded-2xl bg-white border border-border-subtle shadow-2xl p-6"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start gap-3 mb-4">
          <div className="w-10 h-10 rounded-xl bg-surface-muted border border-border-subtle flex items-center justify-center text-text-muted">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="11" width="18" height="11" rx="2" />
              <path d="M7 11V7a5 5 0 0110 0v4" />
            </svg>
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-[10px] font-bold uppercase tracking-widest text-text-muted">
              Bloqueio operacional
            </p>
            <h3 id="rmv2-block-detail-title" className="text-lg font-bold text-text-main leading-tight">
              {reason && !reason.toLowerCase().includes("bloqueio") ? reason : "Período indisponível"}
            </h3>
          </div>
          <button
            type="button"
            className="text-text-muted hover:text-text-main p-1 -mr-1 -mt-1"
            onClick={onClose}
            aria-label="Fechar"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
        <dl className="space-y-3 text-sm">
          <div className="flex items-baseline justify-between gap-4">
            <dt className="text-text-muted text-[12px] uppercase tracking-wider font-semibold">Unidade</dt>
            <dd className="text-text-main font-semibold truncate">
              {getRoomDisplayName({ id: booking.roomId })}
            </dd>
          </div>
          <div className="flex items-baseline justify-between gap-4">
            <dt className="text-text-muted text-[12px] uppercase tracking-wider font-semibold">Período</dt>
            <dd className="text-text-main font-semibold">
              {fmt(start)} → {fmt(end)}
            </dd>
          </div>
          <div className="flex items-baseline justify-between gap-4">
            <dt className="text-text-muted text-[12px] uppercase tracking-wider font-semibold">Duração</dt>
            <dd className="text-text-main font-semibold">
              {nights} {nights === 1 ? "noite" : "noites"}
            </dd>
          </div>
          {reason && (
            <div className="flex items-baseline justify-between gap-4">
              <dt className="text-text-muted text-[12px] uppercase tracking-wider font-semibold">Motivo</dt>
              <dd className="text-text-main font-semibold text-right truncate max-w-[60%]">{reason}</dd>
            </div>
          )}
        </dl>
        <p className="text-[11px] text-text-muted leading-relaxed mt-5">
          Bloqueios não geram hóspede, fatura, pagamento ou check-in. Servem
          apenas para marcar a unidade como indisponível no período.
        </p>
        <div className="mt-6 flex gap-2 justify-end">
          <button
            type="button"
            className="px-4 py-2 rounded-xl text-[12px] font-semibold text-text-muted hover:text-text-main border border-border-subtle hover:border-text-main transition-colors"
            onClick={onClose}
          >
            Fechar
          </button>
          {onRemove && (
            <button
              type="button"
              disabled={busy}
              className="px-4 py-2 rounded-xl text-[12px] font-bold bg-state-unpaid text-white hover:bg-red-600 transition-colors disabled:opacity-60"
              onClick={async () => {
                setBusy(true);
                try {
                  await onRemove();
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? "Removendo…" : "Remover bloqueio"}
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
};

/**
 * Compact month calendar styled with V2 tokens. Used inside the date-pill
 * popover. Single-date selection only — the user picks a "start of period"
 * and the grid jumps to that date.
 *
 * Anchored to the date pill via absolute positioning on its parent wrapper.
 * Dark + light themes are handled by the CSS variables on .roomix-map-v2.
 */
const RmvCalendarPopover: React.FC<{
  selectedDate: Date;
  onSelect: (date: Date) => void;
  onClose: () => void;
  locale?: string;
  /** DOMRect of the anchor element (the date pill). We use it to position
   *  the calendar via fixed coords once it's portaled out of the topbar — this
   *  is what fixes the "popover hidden behind the grid" bug: the popover no
   *  longer lives inside any container that creates a stacking context. */
  anchorRect?: DOMRect | null;
  /** Property theme accent. Since the popover is portaled to document.body,
   *  the inline style on `.roomix-map-v2` root does NOT cascade into it.
   *  We re-apply the `--rmv2-mint` override on the popover's own root so
   *  today-dot / selected-date / "Hoje" button all follow the property's
   *  brand color. */
  themeAccent?: string | null;
}> = ({ selectedDate, onSelect, onClose, locale, anchorRect, themeAccent }) => {
  const [viewDate, setViewDate] = useState<Date>(() => startOfDay(selectedDate));
  const [calendarMode, setCalendarMode] = useState<ReservationMapCalendarMode>("day");
  const ref = React.useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    const handleClick = (event: MouseEvent) => {
      if (!ref.current) return;
      if (ref.current.contains(event.target as Node)) return;
      if (event.target instanceof Element && event.target.closest(".rmv2-date-pill")) return;
      onClose();
    };
    window.addEventListener("keydown", handleKey);
    document.addEventListener("mousedown", handleClick);
    return () => {
      window.removeEventListener("keydown", handleKey);
      document.removeEventListener("mousedown", handleClick);
    };
  }, [onClose]);

  // Resolve absolute position from the anchor rect. Caps to viewport bounds so
  // the calendar never renders off-screen (right-edge case on mobile). Merges
  // the property theme accent so the portaled popover follows the brand color
  // even though it's outside the `.roomix-map-v2` root.
  const positionStyle: React.CSSProperties = useMemo(() => {
    const baseStyle: React.CSSProperties = anchorRect
      ? (() => {
          const calendarWidth = 296;
          const left = Math.max(8, Math.min(anchorRect.left, window.innerWidth - calendarWidth - 8));
          const top = anchorRect.bottom + 6;
          return { position: "fixed", top, left, zIndex: RMV2_LAYER_Z.popover, width: calendarWidth };
        })()
      : { position: "fixed", top: 8, left: 8, zIndex: RMV2_LAYER_Z.popover, width: 296 };
    if (themeAccent) {
      return { ...baseStyle, ["--rmv2-mint" as never]: themeAccent };
    }
    return baseStyle;
  }, [anchorRect, themeAccent]);

  const year = viewDate.getFullYear();
  const month = viewDate.getMonth();
  const today = startOfDay(new Date());
  const titleParts = getReservationMapCalendarTitleParts(viewDate, locale);
  const monthLabels = getReservationMapCalendarMonthLabels(locale);
  const yearBlock = getReservationMapCalendarYearBlock(year);
  const firstDayOfMonth = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const padding = Array.from({ length: firstDayOfMonth }, (_, i) => i);
  const days = Array.from({ length: daysInMonth }, (_, i) => i + 1);
  const dowLabels = getReservationMapCalendarWeekdayLabels(locale);

  const isSameDate = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

  const calendarNode = (
    <div ref={ref} className="rmv2-calendar-popover roomix-map-v2" role="dialog" aria-label="Selecionar data" style={positionStyle}>
      <div className="rmv2-calendar-popover__head">
        <button
          type="button"
          className="rmv2-calendar-popover__nav"
          aria-label="Período anterior"
          onClick={() =>
            setViewDate((current) => shiftReservationMapCalendarViewDate(current, calendarMode, -1))
          }
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="10 4 6 8 10 12" />
          </svg>
        </button>
        <div className="rmv2-calendar-popover__month" aria-live="polite">
          {calendarMode === "day" &&
            titleParts.map((part, index) => {
              if (part.type === "month") {
                return (
                  <button
                    key={`${part.type}-${index}`}
                    type="button"
                    className="rmv2-calendar-popover__title-btn"
                    onClick={() => setCalendarMode("month")}
                  >
                    {part.value}
                  </button>
                );
              }
              if (part.type === "year") {
                return (
                  <button
                    key={`${part.type}-${index}`}
                    type="button"
                    className="rmv2-calendar-popover__title-btn"
                    onClick={() => setCalendarMode("year")}
                  >
                    {part.value}
                  </button>
                );
              }
              return <span key={`${part.type}-${index}`}>{part.value}</span>;
            })}
          {calendarMode === "month" && (
            <button
              type="button"
              className="rmv2-calendar-popover__title-btn"
              onClick={() => setCalendarMode("year")}
            >
              {year}
            </button>
          )}
          {calendarMode === "year" && `${yearBlock[0]} - ${yearBlock[yearBlock.length - 1]}`}
        </div>
        <button
          type="button"
          className="rmv2-calendar-popover__nav"
          aria-label="Próximo período"
          onClick={() =>
            setViewDate((current) => shiftReservationMapCalendarViewDate(current, calendarMode, 1))
          }
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="6 4 10 8 6 12" />
          </svg>
        </button>
      </div>
      {calendarMode === "day" && (
        <>
          <div className="rmv2-calendar-popover__dow-row">
            {dowLabels.map((d) => (
              <span key={d} className="rmv2-calendar-popover__dow">{d}</span>
            ))}
          </div>
          <div className="rmv2-calendar-popover__grid">
            {padding.map((p) => (
              <span key={`pad-${p}`} className="rmv2-calendar-popover__cell rmv2-calendar-popover__cell--blank" />
            ))}
            {days.map((day) => {
              const date = new Date(year, month, day);
              const isToday = isSameDate(date, today);
              const isSelected = isSameDate(date, selectedDate);
              return (
                <button
                  key={day}
                  type="button"
                  className={`rmv2-calendar-popover__cell ${isToday ? "is-today" : ""} ${isSelected ? "is-selected" : ""}`}
                  onClick={() => {
                    onSelect(date);
                    onClose();
                  }}
                >
                  {day}
                </button>
              );
            })}
          </div>
        </>
      )}
      {calendarMode === "month" && (
        <div className="rmv2-calendar-popover__choice-grid" role="grid" aria-label="Selecionar mes">
          {monthLabels.map((label, index) => (
            <button
              key={label}
              type="button"
              className={`rmv2-calendar-popover__choice ${index === month ? "is-selected" : ""}`}
              onClick={() => {
                setViewDate(new Date(year, index, 1));
                setCalendarMode("day");
              }}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {calendarMode === "year" && (
        <div className="rmv2-calendar-popover__choice-grid" role="grid" aria-label="Selecionar ano">
          {yearBlock.map((candidateYear) => (
            <button
              key={candidateYear}
              type="button"
              className={`rmv2-calendar-popover__choice ${candidateYear === year ? "is-selected" : ""}`}
              onClick={() => {
                setViewDate(new Date(candidateYear, month, 1));
                setCalendarMode("month");
              }}
            >
              {candidateYear}
            </button>
          ))}
        </div>
      )}
      <div className="rmv2-calendar-popover__foot">
        <button
          type="button"
          className="rmv2-calendar-popover__today"
          onClick={() => {
            onSelect(today);
            onClose();
          }}
        >
          Hoje
        </button>
        <span className="rmv2-calendar-popover__hint">Pressione <kbd>ESC</kbd> para fechar</span>
      </div>
    </div>
  );
  // Portal the popover to document.body so it escapes any ancestor that has
  // overflow:hidden or creates a stacking context (the .rmv2-map-wrap grid
  // does both). Without this, the calendar was painted UNDER the grid.
  return anchorRect && typeof document !== "undefined"
    ? ReactDOM.createPortal(calendarNode, document.body)
    : calendarNode;
};

const ListView: React.FC<{
  preparedRooms: PreparedRoom[];
  statusFilter: ResvStatusToken | "all";
  onOpenReservation?: (b: ReservationMapV2Booking) => void;
}> = ({ preparedRooms, statusFilter, onOpenReservation }) => {
  const rows = useMemo(() => {
    const all: Array<PreparedResv & { roomNumber: string; roomName: string }> = [];
    preparedRooms.forEach((room) => {
      room.reservations.forEach((resv) => {
        if (statusFilter !== "all" && resv.status !== statusFilter) return;
        all.push({ ...resv, roomNumber: room.number, roomName: room.name });
      });
    });
    return all.sort((a, b) => a.booking.start.getTime() - b.booking.start.getTime());
  }, [preparedRooms, statusFilter]);

  return (
    <div className="rmv2-list-wrap">
      <table className="rmv2-list">
        <thead>
          <tr>
            <th>Hóspede</th>
            <th>Quarto</th>
            <th>Check-in</th>
            <th>Check-out</th>
            <th>Noites</th>
            <th>Canal</th>
            <th>Status</th>
            <th>Total</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const checkIn = startOfDay(row.booking.start);
            const nights = row.endIdx - row.startIdx;
            const checkOut = addDays(checkIn, Math.max(1, row.booking.duration || nights || 1));
            return (
              <tr
                key={row.booking.id}
                className={`rmv2-list__row rmv2-list__row--${row.status}`}
                onClick={() => onOpenReservation?.(row.booking)}
              >
                <td className="rmv2-list__guest">
                  <ChannelBadge channel={row.channel} />
                  <span>{row.booking.guest}</span>
                </td>
                <td>
                  <span className="rmv2-list__room-num">{row.roomNumber}</span>
                  <span className="rmv2-list__room-name">{row.roomName}</span>
                </td>
                <td className="rmv2-list__date">{checkIn.toLocaleDateString("pt-BR", { day: "2-digit", month: "short" })}</td>
                <td className="rmv2-list__date">{checkOut.toLocaleDateString("pt-BR", { day: "2-digit", month: "short" })}</td>
                <td className="rmv2-list__nights">{nights}n</td>
                <td className="rmv2-list__channel">{CHANNEL_META[row.channel].label}</td>
                <td>
                  <span className={`rmv2-list__status rmv2-list__status--${row.status}`}>
                    {STATUS_LABEL[row.status]}
                  </span>
                </td>
                <td className="rmv2-list__total">
                  <span className="currency">R$</span>{formatBRLNumber(row.total)}
                </td>
              </tr>
            );
          })}
          {rows.length === 0 && (
            <tr>
              <td colSpan={8} className="rmv2-list__empty">
                Nenhuma reserva encontrada para este filtro.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
};

const Legend: React.FC = () => (
  <div className="rmv2-legend">
    <div className="rmv2-legend__group">
      <span className="rmv2-legend__title">Status</span>
      <span className="rmv2-chip"><span className="dot" style={{ background: "var(--rmv2-mint)" }} />Totalmente pago</span>
      <span className="rmv2-chip"><span className="dot" style={{ background: "#FFB13D" }} />Parcial</span>
      <span className="rmv2-chip"><span className="dot" style={{ background: "#F4C947" }} />Pendente</span>
      <span className="rmv2-chip"><span className="dot" style={{ background: "#EF4F5E" }} />Vencido</span>
      <span className="rmv2-chip"><span className="dot" style={{ background: "#56B7FF" }} />Em casa</span>
    </div>
    <span className="rmv2-legend-sep" />
    <div className="rmv2-legend__group">
      <span className="rmv2-legend__title">Diária</span>
      <span className="rmv2-chip"><span className="dot" style={{ background: "#ECEEF1", opacity: 0.9 }} />Disponível</span>
      <span className="rmv2-chip"><span className="stripe" />Sem tarifa</span>
    </div>
    <span className="rmv2-legend-sep" />
    <div className="rmv2-legend__group">
      <span className="rmv2-legend__title">Canais</span>
      <span className="rmv2-chip"><span className="swatch" style={{ background: "#1B221C", color: "var(--rmv2-mint)", border: "1px solid rgba(34,209,143,0.35)" }}>D</span>Direto</span>
      <span className="rmv2-chip"><span className="swatch" style={{ background: "#003580" }}>B</span>Booking</span>
      <span className="rmv2-chip"><span className="swatch" style={{ background: "#FF385C" }}>A</span>Airbnb</span>
      <span className="rmv2-chip"><span className="swatch" style={{ background: "#FFC72C", color: "#102E5C" }}>E</span>Expedia</span>
    </div>
  </div>
);

export const ReservationMapV2: React.FC<ReservationMapV2Props> = ({
  rooms,
  roomTypes = [],
  bookings,
  themeAccent,
  startDate,
  daysCount: daysCountProp = 14,
  pastDaysOffset = DEFAULT_PAST_DAYS_OFFSET,
  rateCells,
  defaultPriceByRoom,
  locale,
  onOpenReservation,
  onCreateReservation,
  onPrevPeriod,
  onNextPeriod,
  onStatusFilterClick: _onStatusFilterClickUnused,
  onCheckIn,
  onCheckOut,
  onCollectPayment,
  onCreateBlock,
  onRemoveBlock,
  overbookingBookingIds,
  overbookingOpenCount,
  onOpenOverbookingPanel,
  activePropertyId,
  onRelocateReservation,
  now,
}) => {
  const referenceNow = useMemo(() => now ?? new Date(), [now]);
  const safePastDaysOffset = useMemo(
    () => normalizePastDaysOffset(pastDaysOffset),
    [pastDaysOffset],
  );

  // Initial visible start: if the parent passed an explicit startDate we honor
  // it; otherwise we anchor on today and shift back by pastDaysOffset so today
  // lands at column (pastDaysOffset + 1). Computed via the centralized helper
  // to keep timezone math out of React.
  const initialStart = useMemo(
    () =>
      startDate
        ? startOfDay(startDate)
        : computeReservationMapStartDate(referenceNow, safePastDaysOffset),
    [startDate, referenceNow, safePastDaysOffset],
  );

  // Internal nav state — period start and range size are owned by V2 so the
  // prev/next/range pill work without the parent rewiring anything. If parent
  // passes onPrevPeriod/onNextPeriod we still call them (lift handlers) but
  // we also shift our own state so the UI updates immediately. Manual
  // prev/next does NOT re-apply the past-days offset — that only fires on
  // initial open, on property switch (initialStart changes) and on the
  // explicit "Hoje" reset (handleJumpToToday).
  const [internalStart, setInternalStart] = useState<Date>(initialStart);
  const [daysCount, setDaysCount] = useState<number>(daysCountProp);
  useEffect(() => {
    setInternalStart(initialStart);
  }, [initialStart]);
  useEffect(() => {
    setDaysCount(daysCountProp);
  }, [daysCountProp]);

  const effectiveStart = internalStart;
  const rangeEnd = useMemo(() => addDays(effectiveStart, daysCount), [effectiveStart, daysCount]);
  const days = useMemo(
    () => buildDays(effectiveStart, daysCount, referenceNow),
    [effectiveStart, daysCount, referenceNow],
  );

  const [viewMode, setViewMode] = useState<"timeline" | "list">("timeline");
  const [statusFilter, setStatusFilter] = useState<ResvStatusToken | "all">("all");
  const [contextMenu, setContextMenu] = useState<ResvContextMenuState | null>(null);
  // Block detail panel — opens when the user clicks a status="blocked" bar.
  // Critical: blocks must NEVER route through onOpenReservation (which leads
  // to FullReservationView with guest/payment/FNRH/chat). They have their own
  // minimal detail UI with only room/dates/reason/remove action.
  const [blockDetail, setBlockDetail] = useState<{
    booking: ReservationMapV2Booking;
    resv: PreparedResv;
  } | null>(null);
  // Two-click range selection state. Lives inside V2 so the parent never
  // has to know about it. When set, the next free-cell click on the SAME
  // room finishes the range and fires onCreateReservation with nights.
  const [pendingSelection, setPendingSelection] = useState<
    | { roomId: string; startDayIndex: number; startDate: Date }
    | null
  >(null);
  // Hover preview — only renders when the user is mid-selection and hovers
  // over a later cell in the same room.
  const [hoverPreview, setHoverPreview] = useState<
    | { roomId: string; endDayIndex: number }
    | null
  >(null);
  // Tiny confirmation popover that appears after the second click and lets
  // the user pick between "Nova reserva" and "Bloquear período" (when
  // onCreateBlock is wired). Auto-dismisses on outside click / ESC.
  const [selectionMenu, setSelectionMenu] = useState<
    | { roomId: string; startDate: Date; nights: number; x: number; y: number }
    | null
  >(null);

  // Hover popover — shows full reservation details on mouse-over. Portaled
  // to document.body so it never gets clipped by the grid stacking context.
  const [hoverPopover, setHoverPopover] = useState<
    | { resv: PreparedResv; anchor: DOMRect }
    | null
  >(null);
  const hoverCloseTimerRef = useRef<number | null>(null);
  const hoverOpenTimerRef = useRef<number | null>(null);
  const openHoverPopover = useCallback((resv: PreparedResv, anchor: DOMRect) => {
    if (hoverCloseTimerRef.current !== null) {
      window.clearTimeout(hoverCloseTimerRef.current);
      hoverCloseTimerRef.current = null;
    }
    if (hoverOpenTimerRef.current !== null) {
      window.clearTimeout(hoverOpenTimerRef.current);
    }
    hoverOpenTimerRef.current = window.setTimeout(() => {
      setHoverPopover({ resv, anchor });
    }, 350);
  }, []);
  const scheduleHoverClose = useCallback(() => {
    if (hoverOpenTimerRef.current !== null) {
      window.clearTimeout(hoverOpenTimerRef.current);
      hoverOpenTimerRef.current = null;
    }
    if (hoverCloseTimerRef.current !== null) {
      window.clearTimeout(hoverCloseTimerRef.current);
    }
    hoverCloseTimerRef.current = window.setTimeout(() => {
      setHoverPopover(null);
    }, 200);
  }, []);
  const cancelHoverClose = useCallback(() => {
    if (hoverCloseTimerRef.current !== null) {
      window.clearTimeout(hoverCloseTimerRef.current);
      hoverCloseTimerRef.current = null;
    }
  }, []);
  useEffect(() => {
    return () => {
      if (hoverCloseTimerRef.current !== null) window.clearTimeout(hoverCloseTimerRef.current);
      if (hoverOpenTimerRef.current !== null) window.clearTimeout(hoverOpenTimerRef.current);
    };
  }, []);

  // Drag-to-relocate state. The source is set when the operator starts
  // dragging from a reservation's handle. dragInvalid flips to true when the
  // current drop candidate would change the date (different column outside
  // the stay span) — drives the red visual feedback. pendingRelocate triggers
  // the confirmation modal; it commits via onRelocateReservation (parent
  // calls reservationApiService.updateReservation server-side).
  const [dragSource, setDragSource] = useState<MapDragSource | null>(null);
  const [dragInvalidReason, setDragInvalidReason] = useState<string | null>(null);
  const [pendingRelocate, setPendingRelocate] = useState<
    | { booking: ReservationMapV2Booking; fromRoomId: string; toRoomId: string; fromRoomLabel: string; toRoomLabel: string }
    | null
  >(null);
  const dragSourceBookingRef = useRef<ReservationMapV2Booking | null>(null);

  // Auto-clear the drag-invalid banner ~2s after the operator releases.
  useEffect(() => {
    if (!dragInvalidReason) return;
    const timeoutId = window.setTimeout(() => setDragInvalidReason(null), 2200);
    return () => window.clearTimeout(timeoutId);
  }, [dragInvalidReason]);

  const handleResvDragStart = useCallback(
    (b: ReservationMapV2Booking, source: MapDragSource) => {
      dragSourceBookingRef.current = b;
      setDragSource(source);
      setDragInvalidReason(null);
      setHoverPopover(null);
    },
    [],
  );
  const handleResvDragEnd = useCallback(() => {
    dragSourceBookingRef.current = null;
    setDragSource(null);
    setDragInvalidReason(null);
  }, []);
  const handleResvDragOverRoom = useCallback(
    ({ roomId, dayIndex, event }: { roomId: string; dayIndex: number; event: React.DragEvent }) => {
      if (!dragSource) return;
      const evaluation = evaluateMapDragTarget(dragSource, {
        propertyId: dragSource.propertyId,
        roomId,
        dayIndex,
      });
      if (evaluation.kind === "relocate") {
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        setDragInvalidReason(null);
      } else if (evaluation.kind === "invalid-date") {
        setDragInvalidReason("MAP_DRAG_DATE_CHANGE_BLOCKED");
        // Do NOT preventDefault → drop is refused, cursor shows not-allowed.
      } else if (evaluation.kind === "invalid-property") {
        setDragInvalidReason("MAP_DRAG_PROPERTY_MISMATCH");
      } else {
        setDragInvalidReason(null);
      }
    },
    [dragSource],
  );
  const handleResvDropOnRoom = useCallback(
    ({ roomId, dayIndex, event }: { roomId: string; dayIndex: number; event: React.DragEvent }) => {
      if (!dragSource) return;
      const evaluation = evaluateMapDragTarget(dragSource, {
        propertyId: dragSource.propertyId,
        roomId,
        dayIndex,
      });
      if (evaluation.kind !== "relocate") {
        // Visible feedback is handled by dragInvalidReason; the date-change
        // attempt also flashes the bar red. Do not commit anything.
        event.preventDefault();
        handleResvDragEnd();
        return;
      }
      event.preventDefault();
      const sourceBooking = dragSourceBookingRef.current;
      if (!sourceBooking) {
        handleResvDragEnd();
        return;
      }
      const fromRoom = rooms.find((r) => r.id === dragSource.currentRoomId);
      const toRoom = rooms.find((r) => r.id === evaluation.newRoomId);
      setPendingRelocate({
        booking: sourceBooking,
        fromRoomId: dragSource.currentRoomId,
        toRoomId: evaluation.newRoomId,
        fromRoomLabel: getRoomDisplayName(fromRoom as never) || dragSource.currentRoomId.slice(0, 8),
        toRoomLabel: getRoomDisplayName(toRoom as never) || evaluation.newRoomId.slice(0, 8),
      });
      handleResvDragEnd();
    },
    [dragSource, handleResvDragEnd, rooms],
  );

  const preparedRoomsAll = useMemo(
    () =>
      rooms
        .filter((r) => r.active !== false)
        .map((room) => prepareRoom(room, bookings, days, effectiveStart, rangeEnd, roomTypes, referenceNow)),
    [rooms, bookings, days, effectiveStart, rangeEnd, roomTypes, referenceNow],
  );
  // Apply status filter to the reservation bars (keep free cells visible
  // regardless — the user is filtering the bars, not hiding empty inventory).
  const preparedRooms = useMemo(() => {
    if (statusFilter === "all") return preparedRoomsAll;
    return preparedRoomsAll.map((room) => ({
      ...room,
      reservations: room.reservations.filter((resv) => resv.status === statusFilter),
    }));
  }, [preparedRoomsAll, statusFilter]);

  const dayStats = useMemo(
    () =>
      days.map((d) => {
        let ins = 0;
        let outs = 0;
        bookings.forEach((b) => {
          if (b.status === "cancelled" || b.status === "no_show") return;
          const checkIn = startOfDay(b.start);
          const checkOut = addDays(checkIn, Math.max(1, b.duration || 1));
          if (isSameDay(checkIn, d.date)) ins += 1;
          if (isSameDay(checkOut, d.date)) outs += 1;
        });
        return { ins, outs };
      }),
    [days, bookings],
  );

  const totalCapacityNights = preparedRoomsAll.length * days.length;
  const occupiedNights = preparedRoomsAll.reduce(
    (sum, r) => sum + r.coveredDays.filter(Boolean).length,
    0,
  );
  const occupancyPct = totalCapacityNights > 0
    ? Math.round((occupiedNights / totalCapacityNights) * 100)
    : 0;

  const periodBookings = useMemo(
    () =>
      bookings.filter((b) => {
        if (b.status === "cancelled" || b.status === "no_show") return false;
        const checkIn = startOfDay(b.start);
        const checkOut = addDays(checkIn, Math.max(1, b.duration || 1));
        return checkOut > effectiveStart && checkIn < rangeEnd;
      }),
    [bookings, effectiveStart, rangeEnd],
  );

  const financeSummary = useMemo(() => aggregateDashboardFinance(periodBookings), [periodBookings]);
  const avgDaily = occupiedNights > 0
    ? Math.round(financeSummary.expectedRevenue / occupiedNights)
    : 0;
  const revPar = totalCapacityNights > 0
    ? Math.round(financeSummary.expectedRevenue / totalCapacityNights)
    : 0;

  const checkInsToday = dayStats.find((_, i) => days[i].today)?.ins ?? 0;
  const checkOutsToday = dayStats.find((_, i) => days[i].today)?.outs ?? 0;

  const firstDay = days[0];
  const lastDay = days[days.length - 1];
  const sameYear = firstDay && lastDay && firstDay.date.getFullYear() === lastDay.date.getFullYear();
  const rangeLabel = firstDay && lastDay
    ? sameYear
      ? `${firstDay.num} de ${firstDay.month}. – ${lastDay.num} de ${lastDay.month}. de ${lastDay.date.getFullYear()}`
      : `${firstDay.num} ${firstDay.month}. ${firstDay.date.getFullYear()} – ${lastDay.num} ${lastDay.month}. ${lastDay.date.getFullYear()}`
    : "";
  const todayDate = days.find((d) => d.today);
  const todayLabel = todayDate
    ? `${DOW_PT[todayDate.date.getDay()]} ${todayDate.num} de ${todayDate.month}. · hoje`
    : "";

  const mapStyle = { ["--rmv2-days" as unknown as string]: String(daysCount) } as React.CSSProperties;

  const clearSelection = useCallback(() => {
    setPendingSelection(null);
    setHoverPreview(null);
    setSelectionMenu(null);
  }, []);

  // Free-cell click is the engine of the two-step range selection.
  //   click 1 on a free cell  →  marker on that cell, wait for second click
  //   click 2 on the SAME room, on a later date  →  open NewReservationFlow
  //   click 2 on the same cell  →  treat as 1-night reservation
  //   click 2 on a different room  →  reset selection to the new cell
  //   click on a busy cell (handled elsewhere)  →  open detail
  const handleFreeCellClick = useCallback(
    (params: { roomId: string; date: Date; dayIndex: number; event?: React.MouseEvent }) => {
      const { roomId, date, dayIndex, event } = params;
      // No selection in flight → start one.
      if (!pendingSelection || pendingSelection.roomId !== roomId) {
        setPendingSelection({ roomId, startDayIndex: dayIndex, startDate: date });
        setHoverPreview({ roomId, endDayIndex: dayIndex });
        setSelectionMenu(null);
        return;
      }
      // Selection in flight, same room.
      const startIdx = pendingSelection.startDayIndex;
      const endIdx = dayIndex;
      if (endIdx < startIdx) {
        // User clicked BEFORE the start — restart selection at that cell.
        setPendingSelection({ roomId, startDayIndex: endIdx, startDate: date });
        setHoverPreview({ roomId, endDayIndex: endIdx });
        return;
      }
      const nights = Math.max(1, endIdx - startIdx);
      // If onCreateBlock is wired we show a small menu; otherwise we go
      // straight to the create-reservation flow (faster for the common case).
      if (onCreateBlock) {
        setSelectionMenu({
          roomId,
          startDate: pendingSelection.startDate,
          nights,
          x: event?.clientX ?? 0,
          y: event?.clientY ?? 0,
        });
      } else {
        onCreateReservation?.({ roomId, date: pendingSelection.startDate, nights });
        clearSelection();
      }
    },
    [pendingSelection, onCreateReservation, onCreateBlock, clearSelection],
  );

  // ESC anywhere clears selection.
  useEffect(() => {
    const handle = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (pendingSelection || selectionMenu) {
        event.preventDefault();
        clearSelection();
      }
    };
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  }, [pendingSelection, selectionMenu, clearSelection]);

  // Click outside any cell / popover clears the selection.
  useEffect(() => {
    if (!pendingSelection && !selectionMenu) return;
    const handle = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (target.closest(".rmv2-cell")) return;
      if (target.closest(".rmv2-selection-menu")) return;
      clearSelection();
    };
    document.addEventListener("mousedown", handle);
    return () => document.removeEventListener("mousedown", handle);
  }, [pendingSelection, selectionMenu, clearSelection]);

  const shiftPeriod = useCallback(
    (delta: number) => {
      setInternalStart((current) => addDays(current, delta));
    },
    [],
  );
  const handlePrev = useCallback(() => {
    shiftPeriod(-daysCount);
    onPrevPeriod?.();
  }, [shiftPeriod, daysCount, onPrevPeriod]);
  const handleNext = useCallback(() => {
    shiftPeriod(daysCount);
    onNextPeriod?.();
  }, [shiftPeriod, daysCount, onNextPeriod]);

  // Setter for the date-pill calendar popover (jumps the visible range to any
  // start date the user picks). Lives at parent level so the popover and the
  // grid stay in sync.
  const handleSetStartDate = useCallback((date: Date) => {
    setInternalStart(startOfDay(date));
  }, []);

  // Keyboard shortcuts: ← → navigate; N opens create.
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        handlePrev();
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        handleNext();
      } else if ((event.key === "n" || event.key === "N") && onCreateReservation && firstDay) {
        const firstRoom = preparedRoomsAll[0]?.room.id;
        if (firstRoom) {
          event.preventDefault();
          onCreateReservation({ roomId: firstRoom, date: firstDay.date });
        }
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [handlePrev, handleNext, onCreateReservation, firstDay, preparedRoomsAll]);

  // Apply the property's theme accent by overriding the `--rmv2-mint`
  // CSS variable on the map root. All accent-colored elements that
  // reference `var(--rmv2-mint)` (chips, dots, paid-status badges,
  // "Direto" swatch) follow this color. When no themeAccent is passed
  // we leave the original CSS default in place.
  const rootStyle = themeAccent
    ? ({ "--rmv2-mint": themeAccent } as React.CSSProperties)
    : undefined;
  return (
    <div className="roomix-map-v2" style={rootStyle}>
      <Topbar
        rangeLabel={rangeLabel}
        daysCount={daysCount}
        effectiveStart={effectiveStart}
        statusFilter={statusFilter}
        onStatusFilterChange={setStatusFilter}
        onRangeChange={(d) => setDaysCount(d)}
        onPrev={handlePrev}
        onNext={handleNext}
        onSetStartDate={handleSetStartDate}
        onCreate={() => {
          if (preparedRoomsAll[0] && firstDay && onCreateReservation) {
            onCreateReservation({ roomId: preparedRoomsAll[0].room.id, date: firstDay.date });
          }
        }}
        locale={locale}
        viewMode={viewMode}
        onViewModeChange={setViewMode}
        overbookingOpenCount={overbookingOpenCount}
        onOpenOverbookingPanel={onOpenOverbookingPanel}
        themeAccent={themeAccent}
      />

      <KpiBar
        daysCount={daysCount}
        occupancyPct={occupancyPct}
        occupiedNights={occupiedNights}
        totalNights={totalCapacityNights}
        expectedRevenue={financeSummary.expectedRevenue}
        receivedRevenue={financeSummary.receivedRevenue}
        avgDaily={avgDaily}
        revPar={revPar}
        checkInsToday={checkInsToday}
        checkOutsToday={checkOutsToday}
      />

      <Legend />

      {viewMode === "timeline" ? (
        <div className="rmv2-map-wrap">
          <div className="rmv2-map" style={mapStyle}>
            <HeaderRow days={days} stats={dayStats} />
            {preparedRooms.map((prepared) => (
              <RoomRow
                key={prepared.room.id}
                prepared={prepared}
                days={days}
                rateCells={rateCells}
                defaultPriceByRoom={defaultPriceByRoom}
                pendingSelection={pendingSelection}
                hoverPreview={hoverPreview}
                overbookingBookingIds={overbookingBookingIds}
                onResvClick={(b) => {
                  // Block bars never reach FullReservationView — they have
                  // their own minimal detail panel (no guest, no payment,
                  // no FNRH, no chat). Reservations keep the existing path.
                  if (b.status === "blocked") {
                    const resv = prepared.reservations.find((r) => r.booking.id === b.id);
                    if (resv) setBlockDetail({ booking: b, resv });
                    return;
                  }
                  onOpenReservation?.(b);
                }}
                onResvContextMenu={(event, booking, resv) => {
                  if (booking.status === "blocked") {
                    setBlockDetail({ booking, resv });
                    return;
                  }
                  setContextMenu({
                    booking,
                    status: resv.status,
                    x: event.clientX,
                    y: event.clientY,
                  });
                }}
                onCellClick={handleFreeCellClick}
                onCellHover={(params) => {
                  if (!pendingSelection) return;
                  if (pendingSelection.roomId !== params.roomId) return;
                  setHoverPreview({ roomId: params.roomId, endDayIndex: params.dayIndex });
                }}
                onResvCardEnter={(b, anchor) => {
                  if (dragSource) return; // never open popover during drag
                  const resv = prepared.reservations.find((r) => r.booking.id === b.id);
                  if (resv) openHoverPopover(resv, anchor);
                }}
                onResvCardLeave={() => scheduleHoverClose()}
                onResvDragStart={onRelocateReservation ? handleResvDragStart : undefined}
                onResvDragEnd={handleResvDragEnd}
                onResvDragOverRoom={onRelocateReservation ? handleResvDragOverRoom : undefined}
                onResvDropOnRoom={onRelocateReservation ? handleResvDropOnRoom : undefined}
                draggingReservationId={dragSource?.reservationId || null}
                dragInvalid={Boolean(dragInvalidReason)}
                activePropertyId={activePropertyId}
              />
            ))}
            {preparedRooms.length === 0 && (
              <div style={{ padding: "60px 24px", textAlign: "center", color: "var(--rmv2-text-faint)" }}>
                Nenhum quarto cadastrado nesta propriedade.
              </div>
            )}
          </div>
        </div>
      ) : (
        <ListView
          preparedRooms={preparedRoomsAll}
          statusFilter={statusFilter}
          onOpenReservation={onOpenReservation}
        />
      )}

      {todayLabel && (
        <div className="rmv2-note">
          <span>{todayLabel}</span>
          <span>
            <kbd>←</kbd> <kbd>→</kbd> navegar &nbsp;·&nbsp; <kbd>N</kbd> nova reserva &nbsp;·&nbsp; <kbd>botão direito</kbd> em uma reserva: ações rápidas
          </span>
        </div>
      )}
      {contextMenu && (
        <ResvContextMenu
          state={contextMenu}
          onClose={() => setContextMenu(null)}
          onOpen={(b) => onOpenReservation?.(b)}
          onCheckIn={onCheckIn}
          onCheckOut={onCheckOut}
          onCollectPayment={onCollectPayment}
        />
      )}
      {blockDetail && (
        <BlockDetailPanel
          booking={blockDetail.booking}
          resv={blockDetail.resv}
          onClose={() => setBlockDetail(null)}
          onRemove={
            onRemoveBlock
              ? async () => {
                  await onRemoveBlock(blockDetail.booking);
                  setBlockDetail(null);
                }
              : undefined
          }
        />
      )}
      {hoverPopover && !dragSource && !pendingRelocate ? (
        <ResvHoverPopover
          resv={hoverPopover.resv}
          anchorRect={hoverPopover.anchor}
          hasOverbooking={overbookingBookingIds?.has(hoverPopover.resv.booking.id)}
          onClose={() => setHoverPopover(null)}
          onPointerEnter={cancelHoverClose}
          onPointerLeave={scheduleHoverClose}
          onOpenReservation={(b) => {
            if (b.status === "blocked") {
              const r = hoverPopover.resv;
              setBlockDetail({ booking: b, resv: r });
            } else {
              onOpenReservation?.(b);
            }
          }}
        />
      ) : null}
      {dragInvalidReason ? (
        <div className="rmv2-drag-error">
          {dragInvalidReason === "MAP_DRAG_DATE_CHANGE_BLOCKED"
            ? "Não é possível alterar datas arrastando no mapa. Abra a reserva e use Alterar datas."
            : "Não é possível mover reservas entre propriedades diferentes."}
        </div>
      ) : null}
      {pendingRelocate && onRelocateReservation ? (
        <div
          className="rmv2-relocate-backdrop"
          role="dialog"
          aria-label="Confirmar realocação"
          onClick={() => setPendingRelocate(null)}
        >
          <div className="rmv2-relocate-modal" onClick={(e) => e.stopPropagation()}>
            <h3 className="rmv2-relocate-modal__title">Mover reserva para outro quarto?</h3>
            <p className="rmv2-relocate-modal__body">
              A reserva de <strong>{pendingRelocate.booking.guest || "hóspede"}</strong> será movida
              de <strong>{pendingRelocate.fromRoomLabel}</strong> para{" "}
              <strong>{pendingRelocate.toRoomLabel}</strong>{" "}
              mantendo exatamente as mesmas datas.
            </p>
            <p className="rmv2-relocate-modal__hint">
              O backend valida disponibilidade do novo quarto antes de salvar.
            </p>
            <div className="rmv2-relocate-modal__actions">
              <button
                type="button"
                className="rmv2-relocate-modal__btn"
                onClick={() => setPendingRelocate(null)}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="rmv2-relocate-modal__btn rmv2-relocate-modal__btn--primary"
                onClick={async () => {
                  const params = pendingRelocate;
                  setPendingRelocate(null);
                  try {
                    await onRelocateReservation({
                      booking: params.booking,
                      fromRoomId: params.fromRoomId,
                      toRoomId: params.toRoomId,
                    });
                  } catch {
                    // Parent surfaces error via toast.
                  }
                }}
              >
                Confirmar realocação
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {pendingSelection && !selectionMenu && (
        <div className="rmv2-selection-hint" role="status" aria-live="polite">
          <span className="rmv2-selection-hint__pulse" />
          <span>Agora escolha a data de check-out · pressione <kbd>ESC</kbd> para cancelar</span>
        </div>
      )}
      {selectionMenu && (
        <div
          className="rmv2-selection-menu"
          style={{ position: "fixed", left: selectionMenu.x, top: selectionMenu.y, zIndex: RMV2_LAYER_Z.floatingMenu }}
          onMouseDown={(event) => event.stopPropagation()}
        >
          <div className="rmv2-selection-menu__title">
            {selectionMenu.nights} {selectionMenu.nights === 1 ? "noite" : "noites"}
          </div>
          <button
            type="button"
            className="rmv2-selection-menu__item rmv2-selection-menu__item--primary"
            onClick={() => {
              onCreateReservation?.({
                roomId: selectionMenu.roomId,
                date: selectionMenu.startDate,
                nights: selectionMenu.nights,
              });
              clearSelection();
            }}
          >
            Nova reserva
          </button>
          {onCreateBlock && (
            <button
              type="button"
              className="rmv2-selection-menu__item"
              onClick={() => {
                onCreateBlock({
                  roomId: selectionMenu.roomId,
                  startDate: selectionMenu.startDate,
                  nights: selectionMenu.nights,
                });
                clearSelection();
              }}
            >
              Bloquear período
            </button>
          )}
          <button
            type="button"
            className="rmv2-selection-menu__item rmv2-selection-menu__item--muted"
            onClick={clearSelection}
          >
            Cancelar
          </button>
        </div>
      )}
    </div>
  );
};

export default ReservationMapV2;

/**
 * Map V2 is now the DEFAULT for every user. The legacy ReservationMap is
 * kept in the codebase as an emergency-only fallback: if anyone reports a
 * blocker in the new map, they (or support) can opt them back into the
 * legacy view via `?old-map=1` in the URL or
 * `localStorage.setItem("roomix:old-map","1")`. After a successful
 * production validation cycle the legacy map will be deleted entirely.
 */
export const isReservationMapV2Enabled = (): boolean => {
  if (typeof window === "undefined") return true;
  try {
    const ls = window.localStorage?.getItem("roomix:old-map");
    if (ls === "1" || ls === "true") return false;
  } catch {
    // localStorage may throw in sandboxed iframes; ignore.
  }
  try {
    const params = new URLSearchParams(window.location?.search || "");
    if (params.get("old-map") === "1") return false;
  } catch {
    // ignore
  }
  // Build-time emergency kill switch (set VITE_NEW_MAP_DISABLED=1 to ship
  // legacy as default again — only flip this if production explodes).
  const env = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env;
  if (env?.VITE_NEW_MAP_DISABLED === "1" || env?.VITE_NEW_MAP_DISABLED === "true") return false;
  return true;
};
