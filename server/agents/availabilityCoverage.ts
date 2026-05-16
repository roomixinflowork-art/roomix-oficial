import type { BookingRateCoverageSnapshot } from "./bookingEngineReadiness.ts";
import type { RoomInventoryHealth } from "./roomInventoryHealth.ts";

export type AvailabilityCoverageStatus =
  | "healthy"
  | "partial"
  | "at_risk"
  | "missing"
  | "unavailable";

export type AvailabilityDateSignal = {
  date: string;
  reason: string;
  affectedRoomTypes?: string[];
  affectedRoomsCount?: number;
};

export type AvailabilityRiskSignal = {
  date: string;
  roomId?: string;
  roomTypeId?: string;
  reservationCount?: number;
  reason: string;
};

export type AvailabilityCoverageHealth = {
  status: AvailabilityCoverageStatus;
  summary: string;
  coverage: {
    next30Days: number;
    next60Days: number;
    next90Days: number;
  };
  inventory: {
    roomsCount: number;
    roomTypesCount: number;
    activeRoomsCount: number;
    activeRoomTypesCount: number;
  };
  availabilitySignals: string[];
  missingDates: AvailabilityDateSignal[];
  blockedDates: AvailabilityDateSignal[];
  soldOutDates: AvailabilityDateSignal[];
  overbookingRisks: AvailabilityRiskSignal[];
  reservationConflicts: AvailabilityRiskSignal[];
  rateGapsImpact: AvailabilityDateSignal[];
  bookingEngineImpact: string[];
  goodSignals: string[];
  warnings: string[];
  blockingIssues: string[];
  recommendations: string[];
  evidence: string[];
  missingData: string[];
};

type AvailabilityCoverageInput = {
  property?: any;
  roomTypes: any[];
  rooms: any[];
  reservations: any[];
  rateCoverage: BookingRateCoverageSnapshot | null;
  rateCalendar: any[] | null;
  roomInventoryHealth?: RoomInventoryHealth | null;
};

const ROOMIX_DIRECT_BLOCKING_STATUSES = new Set([
  "pending",
  "confirmed",
  "pre_checkin",
  "checked_in",
  "in_stay",
  "blocked",
]);

const ROOMIX_DIRECT_SELLABLE_HOUSEKEEPING_STATUSES = new Set(["clean", "inspected"]);

const clamp = (value: number, min = 0, max = 100) =>
  Math.min(Math.max(Math.round(value), min), max);

const toIsoDate = (date: Date) => date.toISOString().slice(0, 10);

const addDays = (date: Date, days: number) => {
  const next = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  next.setUTCDate(next.getUTCDate() + days);
  return next;
};

const unique = (items: string[]) =>
  Array.from(new Set(items.map((item) => item.trim()).filter(Boolean)));

const dateRange = (startDate: string, days: number) =>
  Array.from({ length: days }, (_, index) =>
    toIsoDate(addDays(new Date(`${startDate}T00:00:00.000Z`), index)),
  );

const ratioScore = (passed: number, total: number) =>
  total > 0 ? clamp((passed / total) * 100) : 0;

const overlapsDate = (reservation: any, date: string) =>
  String(reservation.checkInDate || "") <= date && String(reservation.checkOutDate || "") > date;

const reservationBlocksAvailability = (reservation: any) =>
  ROOMIX_DIRECT_BLOCKING_STATUSES.has(String(reservation.status || ""));

const isActiveRoomType = (roomType: any) =>
  roomType?.status !== "inactive" && roomType?.isActive !== false;

const isActiveRoom = (room: any) =>
  room?.isActive !== false && room?.status === "active";

const isSellableRoom = (room: any) =>
  isActiveRoom(room) &&
  String(room.maintenanceStatus || "ok") === "ok" &&
  ROOMIX_DIRECT_SELLABLE_HOUSEKEEPING_STATUSES.has(String(room.housekeepingStatus || "clean"));

const roomTypeLabelFor = (roomTypes: any[], roomTypeId?: string) => {
  const roomType = roomTypes.find((item) => item.id === roomTypeId);
  return roomType?.name ? `${roomType.name} (${roomType.id})` : roomTypeId || "property";
};

const rateCellHasPrice = (cell: any) =>
  Boolean(cell) && !cell.isMissingRate && cell.finalAmount !== null && cell.finalAmount !== undefined;

const limited = <T>(items: T[], limit = 30) => items.slice(0, limit);

export const buildAvailabilityCoverageHealth = (
  input: AvailabilityCoverageInput,
): AvailabilityCoverageHealth => {
  const today = toIsoDate(new Date());
  const days = dateRange(today, 90);
  const roomTypes = Array.isArray(input.roomTypes) ? input.roomTypes : [];
  const rooms = Array.isArray(input.rooms) ? input.rooms : [];
  const reservations = Array.isArray(input.reservations) ? input.reservations : [];
  const rateCalendar = Array.isArray(input.rateCalendar) ? input.rateCalendar : null;
  const roomInventoryHealth = input.roomInventoryHealth || null;
  const activeRoomTypes = roomTypes.filter(isActiveRoomType);
  const activeRooms = rooms.filter(isActiveRoom);
  const sellableRooms = rooms.filter(isSellableRoom);
  const activeRoomTypeIds = new Set(activeRoomTypes.map((roomType) => String(roomType.id)));
  const sellableRoomIds = new Set(sellableRooms.map((room) => String(room.id)));

  if (roomTypes.length === 0 && rooms.length === 0 && !rateCalendar) {
    return {
      status: "unavailable",
      summary: "Disponibilidade indisponivel nesta leitura: inventario e calendario nao retornaram dados.",
      coverage: { next30Days: 0, next60Days: 0, next90Days: 0 },
      inventory: {
        roomsCount: 0,
        roomTypesCount: 0,
        activeRoomsCount: 0,
        activeRoomTypesCount: 0,
      },
      availabilitySignals: [],
      missingDates: [],
      blockedDates: [],
      soldOutDates: [],
      overbookingRisks: [],
      reservationConflicts: [],
      rateGapsImpact: [],
      bookingEngineImpact: [],
      goodSignals: [],
      warnings: ["Nao foi possivel ler inventario/calendario para inferir disponibilidade."],
      blockingIssues: [],
      recommendations: ["Validar stores de inventario e calendario antes de afirmar disponibilidade."],
      evidence: ["Sem room types, rooms ou rateCalendar disponiveis na janela read-only."],
      missingData: ["inventory", "rate_calendar"],
    };
  }

  const cellsByDate = new Map<string, any[]>();
  if (rateCalendar) {
    for (const cell of rateCalendar) {
      const date = String(cell?.date || "");
      if (!date || date < today) continue;
      if (!cellsByDate.has(date)) cellsByDate.set(date, []);
      cellsByDate.get(date)!.push(cell);
    }
  }

  const activeReservations = reservations.filter(reservationBlocksAvailability);
  const missingDates: AvailabilityDateSignal[] = [];
  const blockedDates: AvailabilityDateSignal[] = [];
  const soldOutDates: AvailabilityDateSignal[] = [];
  const overbookingRisks: AvailabilityRiskSignal[] = [];
  const reservationConflicts: AvailabilityRiskSignal[] = [];
  const rateGapsImpact: AvailabilityDateSignal[] = [];
  const sellableDates = new Set<string>();
  const availabilitySignals: string[] = [];

  for (const date of days) {
    const dateCells = cellsByDate.get(date) || [];
    const activeReservationsForDate = activeReservations.filter((reservation) => overlapsDate(reservation, date));
    const occupiedSellableRoomIds = new Set(
      activeReservationsForDate
        .map((reservation) => String(reservation.roomId || ""))
        .filter((roomId) => sellableRoomIds.has(roomId)),
    );
    const availableSellableRooms = sellableRooms.filter((room) => !occupiedSellableRoomIds.has(String(room.id)));
    const cellsForActiveTypes = dateCells.filter((cell) =>
      !cell.roomTypeId || activeRoomTypeIds.has(String(cell.roomTypeId)),
    );
    const pricedCells = cellsForActiveTypes.filter(rateCellHasPrice);
    const stoppedCells = cellsForActiveTypes.filter((cell) => Boolean(cell?.restrictions?.stopSell));
    const hasAnyRate = pricedCells.length > 0;
    const allPricedCellsStopped = pricedCells.length > 0 && pricedCells.every((cell) => Boolean(cell?.restrictions?.stopSell));
    const allKnownCellsStopped = cellsForActiveTypes.length > 0 && cellsForActiveTypes.every((cell) => Boolean(cell?.restrictions?.stopSell));
    const dateBlocked = allPricedCellsStopped || allKnownCellsStopped;
    const dateSoldOut = sellableRooms.length > 0 && availableSellableRooms.length === 0;
    const dateSellable = sellableRooms.length > 0 && availableSellableRooms.length > 0 && hasAnyRate && !dateBlocked;

    const reservationsByRoom = new Map<string, any[]>();
    for (const reservation of activeReservationsForDate) {
      const roomId = String(reservation.roomId || "");
      if (!roomId) continue;
      if (!reservationsByRoom.has(roomId)) reservationsByRoom.set(roomId, []);
      reservationsByRoom.get(roomId)!.push(reservation);
    }

    for (const [roomId, roomReservations] of reservationsByRoom.entries()) {
      if (roomReservations.length > 1) {
        reservationConflicts.push({
          date,
          roomId,
          reservationCount: roomReservations.length,
          reason: "Mais de uma reserva bloqueante na mesma unidade e data.",
        });
      }
    }

    if (activeReservationsForDate.length > activeRooms.length && activeRooms.length > 0) {
      overbookingRisks.push({
        date,
        reservationCount: activeReservationsForDate.length,
        reason: "Reservas bloqueantes excedem o numero de unidades ativas nesta data.",
      });
    }

    if (dateBlocked) {
      blockedDates.push({
        date,
        reason: "Stop sell/restricao comercial cobre a disponibilidade conhecida da data.",
        affectedRoomTypes: unique(stoppedCells.map((cell) => roomTypeLabelFor(roomTypes, cell.roomTypeId))).slice(0, 6),
      });
    }

    if (dateSoldOut) {
      soldOutDates.push({
        date,
        reason: "Todas as unidades vendaveis estao ocupadas por reservas bloqueantes.",
        affectedRoomsCount: sellableRooms.length,
      });
    }

    if (availableSellableRooms.length > 0 && !hasAnyRate) {
      rateGapsImpact.push({
        date,
        reason: "Ha unidade operacional disponivel, mas nenhuma tarifa vendavel foi encontrada.",
        affectedRoomTypes: unique(
          activeRoomTypes.map((roomType) => roomTypeLabelFor(roomTypes, roomType.id)),
        ).slice(0, 6),
      });
    }

    if (!dateSellable) {
      missingDates.push({
        date,
        reason:
          sellableRooms.length === 0
            ? "Sem unidades limpas/operacionais para venda."
            : dateBlocked
              ? "Data bloqueada por stop sell/restricao comercial."
              : dateSoldOut
                ? "Data sem unidade livre."
                : !hasAnyRate
                  ? "Data sem tarifa vendavel."
                  : "Data sem disponibilidade vendavel confirmada.",
      });
    } else {
      sellableDates.add(date);
    }
  }

  const coverage = {
    next30Days: ratioScore(days.slice(0, 30).filter((date) => sellableDates.has(date)).length, 30),
    next60Days: ratioScore(days.slice(0, 60).filter((date) => sellableDates.has(date)).length, 60),
    next90Days: ratioScore(days.filter((date) => sellableDates.has(date)).length, 90),
  };

  const blockingIssues = unique([
    activeRoomTypes.length === 0 ? "Sem room types ativos para disponibilidade." : "",
    activeRooms.length === 0 ? "Sem unidades ativas para disponibilidade." : "",
    sellableRooms.length === 0 && activeRooms.length > 0 ? "Unidades existem, mas nenhuma esta limpa/operacional para venda direta." : "",
    ...(roomInventoryHealth?.blockingIssues || []).slice(0, 4),
    coverage.next30Days === 0 ? "Sem datas vendaveis confirmadas nos proximos 30 dias." : "",
    overbookingRisks.length > 0 ? "Ha risco de overbooking em datas futuras." : "",
    reservationConflicts.length > 0 ? "Ha possiveis conflitos de reserva por unidade/data." : "",
  ]);

  const warnings = unique([
    coverage.next90Days < 85 && coverage.next90Days > 0
      ? `Cobertura vendavel de 90 dias esta em ${coverage.next90Days}%.`
      : "",
    rateGapsImpact.length > 0
      ? `${rateGapsImpact.length} data(s) com unidade disponivel, mas sem tarifa vendavel.`
      : "",
    blockedDates.length > 0 ? `${blockedDates.length} data(s) com stop sell/restricao comercial detectada.` : "",
    soldOutDates.length > 0 ? `${soldOutDates.length} data(s) esgotada(s) por ocupacao.` : "",
    ...(roomInventoryHealth?.availabilityImpact || []).slice(0, 4),
    input.rateCoverage?.status === "partially_configured"
      ? "Cobertura de tarifa parcial impacta disponibilidade vendavel."
      : "",
  ]);

  const goodSignals = unique([
    activeRoomTypes.length > 0 ? `${activeRoomTypes.length} room type(s) ativo(s).` : "",
    activeRooms.length > 0 ? `${activeRooms.length} unidade(s) ativa(s).` : "",
    sellableRooms.length > 0 ? `${sellableRooms.length} unidade(s) limpa(s)/operacional(is) para venda.` : "",
    roomInventoryHealth?.status === "healthy" ? "Inventario e housekeeping saudaveis para disponibilidade." : "",
    coverage.next90Days >= 85 ? "Ha disponibilidade vendavel consistente nos proximos 90 dias." : "",
    overbookingRisks.length === 0 && reservationConflicts.length === 0
      ? "Nenhum conflito simples de ocupacao detectado na janela analisada."
      : "",
  ]);

  const bookingEngineImpact = unique([
    coverage.next30Days === 0 ? "Booking Engine pode nao exibir datas vendaveis nos proximos 30 dias." : "",
    rateGapsImpact.length > 0 ? "Lacunas de tarifa reduzem datas vendaveis no motor de reservas." : "",
    blockedDates.length > 0 ? "Stop sell/restricoes podem ocultar datas ou categorias no motor." : "",
    ...(roomInventoryHealth?.bookingEngineImpact || []).slice(0, 4),
    overbookingRisks.length > 0 || reservationConflicts.length > 0
      ? "Conflitos/overbooking exigem revisao humana antes de promover venda direta."
      : "",
  ]);

  const status: AvailabilityCoverageStatus =
    rateCalendar === null
      ? "unavailable"
      : activeRoomTypes.length === 0 || activeRooms.length === 0 || sellableRooms.length === 0
        ? "missing"
        : roomInventoryHealth?.status === "at_risk" ||
          overbookingRisks.length > 0 ||
          reservationConflicts.length > 0 ||
          coverage.next30Days === 0
          ? "at_risk"
          : coverage.next90Days >= 85 && warnings.length === 0
            ? "healthy"
            : "partial";

  const recommendations = unique([
    blockingIssues.length > 0 ? "Resolver bloqueios de inventario/conflitos antes de promover disponibilidade." : "",
    rateGapsImpact.length > 0 ? "Preencher tarifas das datas com unidade disponivel antes de vender direto." : "",
    blockedDates.length > 0 ? "Revisar stop sell/restricoes comerciais na janela dos proximos 90 dias." : "",
    soldOutDates.length > 0 ? "Monitorar datas esgotadas e avaliar disponibilidade adicional apenas com revisao humana." : "",
    coverage.next90Days < 85 ? "Completar calendario vendavel para os proximos 90 dias." : "",
    "Manter revisao semanal entre reservas, tarifas e disponibilidade vendavel.",
  ]).slice(0, 10);

  availabilitySignals.push(
    `Cobertura vendavel: 30d ${coverage.next30Days}%, 60d ${coverage.next60Days}%, 90d ${coverage.next90Days}%.`,
    `${sellableRooms.length}/${rooms.length} unidade(s) limpas/operacionais para venda direta.`,
    `${activeReservations.length} reserva(s) bloqueante(s) consideradas na janela.`,
  );
  if (roomInventoryHealth) {
    availabilitySignals.push(
      `Inventario dedicado: ${roomInventoryHealth.status}; ${roomInventoryHealth.inventory.activeRoomsCount} unidade(s) ativa(s), ${roomInventoryHealth.housekeeping.dirtyCount} suja(s)/limpeza.`,
    );
  }
  if (rateCalendar === null) availabilitySignals.push("Calendario de tarifas indisponivel; cobertura vendavel fica inconclusiva.");
  if (rateGapsImpact.length > 0) availabilitySignals.push("Ha datas com disponibilidade operacional sem tarifa vendavel.");

  return {
    status,
    summary:
      status === "healthy"
        ? "Disponibilidade saudavel: ha inventario operacional e datas vendaveis na janela de 90 dias."
        : status === "partial"
          ? "Disponibilidade parcial: ha datas vendaveis, mas existem lacunas ou alertas na janela analisada."
          : status === "at_risk"
            ? "Disponibilidade em risco: ha bloqueios, lacunas ou conflitos que podem afetar venda direta."
            : status === "missing"
              ? "Disponibilidade ausente: faltam unidades ativas/operacionais ou datas vendaveis."
              : "Disponibilidade indisponivel: nao foi possivel confirmar calendario vendavel nesta leitura.",
    coverage,
    inventory: {
      roomsCount: rooms.length,
      roomTypesCount: roomTypes.length,
      activeRoomsCount: activeRooms.length,
      activeRoomTypesCount: activeRoomTypes.length,
    },
    availabilitySignals,
    missingDates: limited(missingDates),
    blockedDates: limited(blockedDates),
    soldOutDates: limited(soldOutDates),
    overbookingRisks: limited(overbookingRisks, 20),
    reservationConflicts: limited(reservationConflicts, 20),
    rateGapsImpact: limited(rateGapsImpact),
    bookingEngineImpact,
    goodSignals,
    warnings,
    blockingIssues,
    recommendations,
    evidence: unique([
      `${activeRoomTypes.length}/${roomTypes.length} room type(s) ativo(s).`,
      `${activeRooms.length}/${rooms.length} unidade(s) ativa(s); ${sellableRooms.length} unidade(s) limpas/operacionais.`,
      roomInventoryHealth
        ? `Inventario/housekeeping dedicado: ${roomInventoryHealth.status}; ${roomInventoryHealth.housekeeping.openTasksCount} tarefa(s) aberta(s).`
        : "Inventario/housekeeping dedicado indisponivel.",
      rateCalendar
        ? `${rateCalendar.length} celula(s) de calendario de tarifas lida(s) para 90 dias.`
        : "Calendario de tarifas indisponivel.",
      `${activeReservations.length} reserva(s) bloqueante(s) avaliadas sem expor dados de hospede.`,
      input.rateCoverage
        ? `Tarifas: 30d ${input.rateCoverage.coverage.next30Days}%, 60d ${input.rateCoverage.coverage.next60Days}%, 90d ${input.rateCoverage.coverage.next90Days}%.`
        : "",
    ]),
    missingData: unique([
      rateCalendar === null ? "rate_calendar" : "",
      roomTypes.length === 0 ? "room_types" : "",
      rooms.length === 0 ? "rooms" : "",
      roomInventoryHealth?.missingData.includes("housekeeping_tasks") ? "housekeeping_tasks" : "",
    ]),
  };
};
