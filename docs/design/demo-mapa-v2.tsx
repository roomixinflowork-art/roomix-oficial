/**
 * Standalone demo page for ReservationMapV2 — visual validation only.
 * Mounts the V2 component with mock data mirroring the original Claude Design
 * deliverable (docs/design/mapa-reservas-design.html). Not shipped to
 * production; vite dev serves it at /docs/design/demo-mapa-v2.html for design
 * QA without needing the backend.
 */
import React from "react";
import { createRoot } from "react-dom/client";
import { ReservationMapV2 } from "../../src/components/ReservationMapV2";
import type {
  ReservationMapV2Booking,
  ReservationMapV2Room,
  ReservationMapV2RoomType,
  ReservationMapV2Cell,
} from "../../src/components/ReservationMapV2";

const START = new Date("2026-05-21T00:00:00");
const NOW = new Date("2026-05-23T12:00:00");

const dayDate = (offset: number) => {
  const d = new Date(START);
  d.setDate(d.getDate() + offset);
  return d;
};

const rooms: ReservationMapV2Room[] = [
  { id: "r1", number: "01", name: "Suíte Master", roomTypeId: "t-suite-master", active: true },
  { id: "r10", number: "10", name: "Quarto Família", roomTypeId: "t-familia", active: true },
  { id: "r11", number: "11", name: "Suíte Júnior", roomTypeId: "t-suite-junior", active: true },
  { id: "r12", number: "12", name: "Quarto Duplo", roomTypeId: "t-duplo", active: true },
  { id: "r13", number: "13", name: "Suíte Varanda", roomTypeId: "t-suite-varanda", active: true },
  { id: "r14", number: "14", name: "Quarto Solteiro", roomTypeId: "t-solteiro", active: true },
  { id: "r15", number: "15", name: "Suíte Presidencial", roomTypeId: "t-suite-pres", active: true },
  { id: "r16", number: "16", name: "Quarto Triplo", roomTypeId: "t-triplo", active: true },
  { id: "r17", number: "17", name: "Quarto Duplo", roomTypeId: "t-duplo", active: true },
];

const roomTypes: ReservationMapV2RoomType[] = [
  { id: "t-suite-master", name: "Vista mar", capacity: 2, isSuite: true },
  { id: "t-familia", name: "Standard", capacity: 4 },
  { id: "t-suite-junior", name: "Premium", capacity: 2, isSuite: true },
  { id: "t-duplo", name: "Standard", capacity: 2 },
  { id: "t-suite-varanda", name: "Premium", capacity: 2, isSuite: true },
  { id: "t-solteiro", name: "Econômico", capacity: 1 },
  { id: "t-suite-pres", name: "Top", capacity: 4, isSuite: true },
  { id: "t-triplo", name: "Standard", capacity: 3 },
];

const bookings: ReservationMapV2Booking[] = [
  // Room 1
  { id: "b1", roomId: "r1", guest: "Marina Saldanha", status: "confirmed", paymentStatus: "fully-paid", start: dayDate(1), duration: 5, totalPrice: 320 * 5, channel: "direct" },
  { id: "b2", roomId: "r1", guest: "Daniel Almeida", status: "confirmed", paymentStatus: "partial", start: dayDate(8), duration: 4, totalPrice: 340 * 4, channel: "booking.com" },
  // Room 10
  { id: "b3", roomId: "r10", guest: "Helena Coleman", status: "in-house", paymentStatus: "partial", start: dayDate(0), duration: 3, totalPrice: 280 * 3, channel: "booking.com" },
  { id: "b4", roomId: "r10", guest: "Rafael Tanaka", status: "confirmed", paymentStatus: "unpaid", start: dayDate(5), duration: 4, totalPrice: 295 * 4, channel: "airbnb" },
  { id: "b5", roomId: "r10", guest: "Família Schmidt", status: "confirmed", paymentStatus: "fully-paid", start: dayDate(11), duration: 3, totalPrice: 280 * 3, channel: "direct" },
  // Room 11
  { id: "b6", roomId: "r11", guest: "Sofia Reis", status: "confirmed", paymentStatus: "fully-paid", start: dayDate(2), duration: 3, totalPrice: 360 * 3, channel: "direct" },
  { id: "b7", roomId: "r11", guest: "Lucas Brennan", status: "confirmed", paymentStatus: "fully-paid", start: dayDate(7), duration: 4, totalPrice: 370 * 4, channel: "expedia" },
  // Room 12
  { id: "b8", roomId: "r12", guest: "André Pereira +2", status: "confirmed", paymentStatus: "fully-paid", start: dayDate(3), duration: 5, totalPrice: 290 * 5, channel: "booking.com" },
  // Room 13
  { id: "b9", roomId: "r13", guest: "Beatriz Ribeiro", status: "confirmed", paymentStatus: "fully-paid", start: dayDate(2), duration: 5, totalPrice: 360 * 5, channel: "direct" },
  { id: "b10", roomId: "r13", guest: "Castelli, V.", status: "confirmed", paymentStatus: "partial", start: dayDate(9), duration: 5, totalPrice: 380 * 5, channel: "airbnb" },
  // Room 14
  { id: "b11", roomId: "r14", guest: "Igor Vasquez", status: "confirmed", paymentStatus: "unpaid", start: dayDate(10), duration: 3, totalPrice: 220 * 3, channel: "booking.com" },
  // Room 15
  { id: "b12", roomId: "r15", guest: "Família Brennan +3", status: "confirmed", paymentStatus: "overdue", start: dayDate(0), duration: 7, totalPrice: 540 * 7, channel: "booking.com" },
  { id: "b13", roomId: "r15", guest: "Carolina Yamamoto", status: "confirmed", paymentStatus: "fully-paid", start: dayDate(8), duration: 6, totalPrice: 560 * 6, channel: "direct" },
  // Room 16
  { id: "b14", roomId: "r16", guest: "Tiago Mendes", status: "in-house", paymentStatus: "fully-paid", start: dayDate(1), duration: 3, totalPrice: 250 * 3, channel: "airbnb" },
  { id: "b15", roomId: "r16", guest: "Patrícia Oda", status: "confirmed", paymentStatus: "partial", start: dayDate(9), duration: 5, totalPrice: 270 * 5, channel: "booking.com" },
  // Room 17
  { id: "b16", roomId: "r17", guest: "Reserva express", status: "confirmed", paymentStatus: "fully-paid", start: dayDate(6), duration: 2, totalPrice: 260 * 2, channel: "direct" },
];

const defaultPriceByRoom: Record<string, number> = {
  r1: 320, r10: 280, r11: 350, r12: 290, r13: 360, r14: 220, r15: 560, r16: 270, r17: 260,
};

// Mock rate cells: a few "no-rate" entries and a few weekend-premium prices.
const rateCells: Record<string, ReservationMapV2Cell> = {};
const fmtKey = (roomId: string, dayIso: string) => `${roomId}|${dayIso}`;
const asIso = (offset: number) => dayDate(offset).toISOString().slice(0, 10);
// Sem tarifa cells
rateCells[fmtKey("r1", asIso(0))] = { isMissingRate: true };
rateCells[fmtKey("r11", asIso(0))] = { isMissingRate: true };
rateCells[fmtKey("r11", asIso(1))] = { isMissingRate: true };
rateCells[fmtKey("r14", asIso(13))] = { isMissingRate: true };
rateCells[fmtKey("r16", asIso(5))] = { isMissingRate: true };
rateCells[fmtKey("r16", asIso(6))] = { isMissingRate: true };
rateCells[fmtKey("r17", asIso(11))] = { isMissingRate: true };
rateCells[fmtKey("r17", asIso(12))] = { isMissingRate: true };
rateCells[fmtKey("r17", asIso(13))] = { isMissingRate: true };
// Min-stay = 3 on a few weekends
rateCells[fmtKey("r1", asIso(7))] = { finalAmount: 360, minNights: 3 };
rateCells[fmtKey("r10", asIso(9))] = { finalAmount: 310, minNights: 3 };
rateCells[fmtKey("r10", asIso(10))] = { finalAmount: 310, minNights: 3 };
rateCells[fmtKey("r12", asIso(9))] = { finalAmount: 340, minNights: 3 };
rateCells[fmtKey("r12", asIso(10))] = { finalAmount: 340, minNights: 3 };
rateCells[fmtKey("r17", asIso(2))] = { finalAmount: 280, minNights: 3 };
rateCells[fmtKey("r17", asIso(3))] = { finalAmount: 280, minNights: 3 };
rateCells[fmtKey("r17", asIso(9))] = { finalAmount: 290, minNights: 3 };
rateCells[fmtKey("r17", asIso(10))] = { finalAmount: 290, minNights: 3 };

const App: React.FC = () => (
  <ReservationMapV2
    rooms={rooms}
    roomTypes={roomTypes}
    bookings={bookings}
    startDate={START}
    daysCount={14}
    rateCells={rateCells}
    defaultPriceByRoom={defaultPriceByRoom}
    now={NOW}
    onOpenReservation={(b) => console.log("open", b.id)}
    onCreateReservation={(p) => console.log("create", p)}
    onPrevPeriod={() => console.log("prev")}
    onNextPeriod={() => console.log("next")}
    onStatusFilterClick={() => console.log("filter")}
  />
);

const rootEl = document.getElementById("root");
if (rootEl) createRoot(rootEl).render(<App />);
