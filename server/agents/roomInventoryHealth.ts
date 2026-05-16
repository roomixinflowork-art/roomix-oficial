import type { HousekeepingTaskRecord } from "../db/housekeepingRepository.ts";

export type RoomInventoryHealthStatus =
  | "healthy"
  | "partial"
  | "at_risk"
  | "missing"
  | "unavailable";

export type RoomInventoryHealth = {
  status: RoomInventoryHealthStatus;
  summary: string;
  inventory: {
    roomsCount: number;
    activeRoomsCount: number;
    inactiveRoomsCount: number;
    roomTypesCount: number;
    activeRoomTypesCount: number;
    roomTypesWithoutRooms: string[];
    roomsWithoutRoomType: string[];
  };
  housekeeping: {
    available: boolean;
    cleanCount: number;
    dirtyCount: number;
    maintenanceCount: number;
    outOfServiceCount: number;
    unknownStatusCount: number;
    openTasksCount: number;
    urgentTasksCount: number;
    overdueTasksCount: number;
    pendingTasksCount: number;
  };
  operationalBlocks: string[];
  reservationAssignmentRisks: string[];
  availabilityImpact: string[];
  bookingEngineImpact: string[];
  goodSignals: string[];
  warnings: string[];
  blockingIssues: string[];
  recommendations: string[];
  evidence: string[];
  missingData: string[];
};

type RoomInventoryHealthInput = {
  property?: any;
  rooms: any[];
  roomTypes: any[];
  reservations: any[];
  housekeepingTasks?: HousekeepingTaskRecord[] | null;
};

const BLOCKING_RESERVATION_STATUSES = new Set([
  "pending",
  "confirmed",
  "pre_checkin",
  "checked_in",
  "in_stay",
  "blocked",
]);

const SELLABLE_HOUSEKEEPING_STATUSES = new Set(["clean", "inspected"]);
const KNOWN_ROOM_STATUSES = new Set(["active", "inactive", "maintenance", "blocked"]);
const KNOWN_HOUSEKEEPING_STATUSES = new Set(["clean", "dirty", "cleaning", "inspected"]);
const KNOWN_MAINTENANCE_STATUSES = new Set(["ok", "needs_attention", "out_of_order"]);

const unique = (items: string[]) =>
  Array.from(new Set(items.map((item) => item.trim()).filter(Boolean)));

const toIsoDate = (date: Date) => date.toISOString().slice(0, 10);

const addDays = (date: Date, days: number) => {
  const next = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  next.setUTCDate(next.getUTCDate() + days);
  return next;
};

const parseDate = (value: unknown) => {
  const date = new Date(String(value || ""));
  return Number.isFinite(date.getTime()) ? date : null;
};

const isActiveRoomType = (roomType: any) =>
  roomType?.status !== "inactive" && roomType?.isActive !== false;

const isActiveRoom = (room: any) =>
  room?.isActive !== false && String(room?.status || "") === "active";

const isOperationalRoom = (room: any) =>
  isActiveRoom(room) &&
  String(room?.maintenanceStatus || "ok") === "ok" &&
  SELLABLE_HOUSEKEEPING_STATUSES.has(String(room?.housekeepingStatus || "clean"));

const isOutOfServiceRoom = (room: any) =>
  String(room?.status || "") === "blocked" ||
  String(room?.maintenanceStatus || "") === "out_of_order";

const reservationBlocksInventory = (reservation: any) =>
  BLOCKING_RESERVATION_STATUSES.has(String(reservation?.status || ""));

const overlaps = (left: any, right: any) =>
  String(left?.checkInDate || "") < String(right?.checkOutDate || "") &&
  String(right?.checkInDate || "") < String(left?.checkOutDate || "");

const roomTypeLabel = (roomType: any) =>
  String(roomType?.name || roomType?.code || roomType?.id || "room_type");

const roomLabel = (room: any) =>
  String(room?.name || room?.number || room?.id || "room");

const limited = <T>(items: T[], limit = 30) => items.slice(0, limit);

const countTasks = (tasks: HousekeepingTaskRecord[] | null | undefined) => {
  const now = new Date();
  const safeTasks = Array.isArray(tasks) ? tasks : [];
  const openTasks = safeTasks.filter((task) => task.status === "pending" || task.status === "in_progress");
  return {
    openTasksCount: openTasks.length,
    urgentTasksCount: openTasks.filter((task) => task.priority === "urgent" || task.priority === "high").length,
    overdueTasksCount: openTasks.filter((task) => {
      const dueAt = parseDate(task.dueAt);
      return Boolean(dueAt && dueAt < now);
    }).length,
    pendingTasksCount: openTasks.filter((task) => task.status === "pending").length,
  };
};

export const buildRoomInventoryHealth = (
  input: RoomInventoryHealthInput,
): RoomInventoryHealth => {
  const rooms = Array.isArray(input.rooms) ? input.rooms : [];
  const roomTypes = Array.isArray(input.roomTypes) ? input.roomTypes : [];
  const reservations = Array.isArray(input.reservations) ? input.reservations : [];
  const housekeepingTasks = Array.isArray(input.housekeepingTasks) ? input.housekeepingTasks : null;

  const roomTypesById = new Map(roomTypes.map((roomType) => [String(roomType.id || ""), roomType]));
  const roomsById = new Map(rooms.map((room) => [String(room.id || ""), room]));
  const activeRoomTypes = roomTypes.filter(isActiveRoomType);
  const activeRooms = rooms.filter(isActiveRoom);
  const inactiveRooms = rooms.filter((room) => !isActiveRoom(room));
  const operationalRooms = rooms.filter(isOperationalRoom);
  const dirtyRooms = rooms.filter((room) => ["dirty", "cleaning"].includes(String(room.housekeepingStatus || "")));
  const maintenanceRooms = rooms.filter((room) =>
    String(room.status || "") === "maintenance" ||
    ["needs_attention", "out_of_order"].includes(String(room.maintenanceStatus || "")),
  );
  const outOfServiceRooms = rooms.filter(isOutOfServiceRoom);
  const unknownStatusRooms = rooms.filter((room) =>
    !KNOWN_ROOM_STATUSES.has(String(room.status || "")) ||
    !KNOWN_HOUSEKEEPING_STATUSES.has(String(room.housekeepingStatus || "")) ||
    !KNOWN_MAINTENANCE_STATUSES.has(String(room.maintenanceStatus || "")),
  );

  const activeRoomsByRoomType = activeRooms.reduce<Map<string, number>>((acc, room) => {
    const roomTypeId = String(room.roomTypeId || "");
    if (!roomTypeId) return acc;
    acc.set(roomTypeId, (acc.get(roomTypeId) || 0) + 1);
    return acc;
  }, new Map<string, number>());
  const roomTypesWithoutRooms = activeRoomTypes
    .filter((roomType) => (activeRoomsByRoomType.get(String(roomType.id || "")) || 0) === 0)
    .map(roomTypeLabel);
  const roomsWithoutRoomType = rooms
    .filter((room) => !room.roomTypeId || !roomTypesById.has(String(room.roomTypeId)))
    .map(roomLabel);

  const today = toIsoDate(new Date());
  const maxDate = toIsoDate(addDays(new Date(), 90));
  const futureBlockingReservations = reservations.filter((reservation) =>
    reservationBlocksInventory(reservation) &&
    String(reservation.checkOutDate || "") >= today &&
    String(reservation.checkInDate || "") <= maxDate,
  );
  const reservationAssignmentRisks: string[] = [];
  const reservationsByRoomId = new Map<string, any[]>();
  for (const reservation of futureBlockingReservations) {
    const roomId = String(reservation.roomId || "");
    const roomTypeId = String(reservation.roomTypeId || "");
    const room = roomId ? roomsById.get(roomId) : undefined;
    const roomType = roomTypeId ? roomTypesById.get(roomTypeId) : undefined;
    if (!roomId || !roomTypeId) {
      reservationAssignmentRisks.push("Reserva futura sem unidade ou categoria vinculada.");
    }
    if (roomId && !room) {
      reservationAssignmentRisks.push("Reserva futura vinculada a unidade nao encontrada.");
    }
    if (room && !isActiveRoom(room)) {
      reservationAssignmentRisks.push("Reserva futura vinculada a unidade inativa ou bloqueada.");
    }
    if (room && isOutOfServiceRoom(room)) {
      reservationAssignmentRisks.push("Reserva futura vinculada a unidade fora de servico/manutencao critica.");
    }
    if (room && roomTypeId && String(room.roomTypeId || "") !== roomTypeId) {
      reservationAssignmentRisks.push("Reserva futura com categoria diferente da unidade atribuida.");
    }
    if (roomTypeId && !roomType) {
      reservationAssignmentRisks.push("Reserva futura vinculada a categoria nao encontrada.");
    }
    if (roomType && !isActiveRoomType(roomType)) {
      reservationAssignmentRisks.push("Reserva futura vinculada a categoria inativa.");
    }
    if (roomId) {
      if (!reservationsByRoomId.has(roomId)) reservationsByRoomId.set(roomId, []);
      reservationsByRoomId.get(roomId)!.push(reservation);
    }
  }
  for (const sameRoomReservations of reservationsByRoomId.values()) {
    for (let index = 0; index < sameRoomReservations.length; index += 1) {
      for (let otherIndex = index + 1; otherIndex < sameRoomReservations.length; otherIndex += 1) {
        if (overlaps(sameRoomReservations[index], sameRoomReservations[otherIndex])) {
          reservationAssignmentRisks.push("Possivel conflito: mais de uma reserva bloqueante para a mesma unidade no mesmo periodo.");
        }
      }
    }
  }

  const taskCounts = countTasks(housekeepingTasks);
  const housekeepingAvailable =
    rooms.some((room) => room.housekeepingStatus !== undefined) || housekeepingTasks !== null;

  if (rooms.length === 0 && roomTypes.length === 0 && housekeepingTasks === null) {
    return {
      status: "unavailable",
      summary: "Inventario indisponivel nesta leitura: quartos, categorias e housekeeping nao retornaram dados.",
      inventory: {
        roomsCount: 0,
        activeRoomsCount: 0,
        inactiveRoomsCount: 0,
        roomTypesCount: 0,
        activeRoomTypesCount: 0,
        roomTypesWithoutRooms: [],
        roomsWithoutRoomType: [],
      },
      housekeeping: {
        available: false,
        cleanCount: 0,
        dirtyCount: 0,
        maintenanceCount: 0,
        outOfServiceCount: 0,
        unknownStatusCount: 0,
        openTasksCount: 0,
        urgentTasksCount: 0,
        overdueTasksCount: 0,
        pendingTasksCount: 0,
      },
      operationalBlocks: [],
      reservationAssignmentRisks: [],
      availabilityImpact: [],
      bookingEngineImpact: [],
      goodSignals: [],
      warnings: ["Nao foi possivel ler inventario fisico/operacional para esta propriedade."],
      blockingIssues: [],
      recommendations: ["Validar stores de inventario e housekeeping antes de afirmar saude operacional."],
      evidence: ["Sem dados de rooms, room_types ou housekeeping_tasks na leitura read-only."],
      missingData: ["rooms", "room_types", "housekeeping_tasks"],
    };
  }

  const operationalBlocks = unique([
    activeRoomTypes.length === 0 ? "Sem room types ativos para operar/vender." : "",
    activeRooms.length === 0 ? "Sem quartos/unidades ativos para operar/vender." : "",
    operationalRooms.length === 0 && activeRooms.length > 0
      ? "Unidades existem, mas nenhuma esta limpa e operacional para venda direta."
      : "",
    roomTypesWithoutRooms.length > 0
      ? `${roomTypesWithoutRooms.length} room type(s) ativo(s) sem unidade ativa vinculada.`
      : "",
    roomsWithoutRoomType.length > 0
      ? `${roomsWithoutRoomType.length} unidade(s) sem room type valido.`
      : "",
    outOfServiceRooms.length > 0
      ? `${outOfServiceRooms.length} unidade(s) fora de servico/bloqueada(s).`
      : "",
  ]);
  const warnings = unique([
    inactiveRooms.length > 0 ? `${inactiveRooms.length} unidade(s) inativa(s) ou nao vendavel(is).` : "",
    dirtyRooms.length > 0 ? `${dirtyRooms.length} unidade(s) com housekeeping sujo/em limpeza.` : "",
    maintenanceRooms.length > 0 ? `${maintenanceRooms.length} unidade(s) com manutencao/atencao.` : "",
    unknownStatusRooms.length > 0 ? `${unknownStatusRooms.length} unidade(s) com status desconhecido/inconsistente.` : "",
    taskCounts.openTasksCount > 0 ? `${taskCounts.openTasksCount} tarefa(s) de housekeeping aberta(s).` : "",
    taskCounts.overdueTasksCount > 0 ? `${taskCounts.overdueTasksCount} tarefa(s) de housekeeping vencida(s).` : "",
    reservationAssignmentRisks.length > 0
      ? `${unique(reservationAssignmentRisks).length} risco(s) de atribuicao de reserva detectado(s).`
      : "",
  ]);
  const blockingIssues = unique([
    ...operationalBlocks,
    reservationAssignmentRisks.some((risk) => /conflito|fora de servico|inativa|nao encontrada/i.test(risk))
      ? "Reservas futuras dependem de revisao de unidade/categoria antes da operacao."
      : "",
  ]);
  const availabilityImpact = unique([
    operationalRooms.length === 0 ? "Sem unidade operacional, a disponibilidade vendavel fica zerada." : "",
    roomTypesWithoutRooms.length > 0 ? "Categorias sem unidade ativa reduzem inventario vendavel por categoria." : "",
    outOfServiceRooms.length > 0 ? "Unidades fora de servico reduzem inventario disponivel." : "",
    dirtyRooms.length > 0 ? "Housekeeping sujo/em limpeza pode reduzir disponibilidade operacional imediata." : "",
    reservationAssignmentRisks.length > 0 ? "Riscos de atribuicao podem distorcer calendario e ocupacao." : "",
  ]);
  const bookingEngineImpact = unique([
    operationalRooms.length === 0 ? "Booking Engine pode nao ter inventario operacional para venda direta." : "",
    roomTypesWithoutRooms.length > 0 ? "Existem room types ativos sem quartos ativos para publicar com seguranca." : "",
    roomsWithoutRoomType.length > 0 ? "Unidades sem categoria valida nao ficam corretamente vendaveis por tipo." : "",
    outOfServiceRooms.length > 0 ? "Unidades fora de servico podem reduzir datas/categorias vendaveis." : "",
    reservationAssignmentRisks.length > 0 ? "Reservas mal atribuidas precisam de revisao antes de campanhas de venda direta." : "",
  ]);
  const goodSignals = unique([
    activeRoomTypes.length > 0 ? `${activeRoomTypes.length} room type(s) ativo(s).` : "",
    activeRooms.length > 0 ? `${activeRooms.length} unidade(s) ativa(s).` : "",
    operationalRooms.length > 0 ? `${operationalRooms.length} unidade(s) limpa(s)/operacional(is).` : "",
    roomTypesWithoutRooms.length === 0 && activeRoomTypes.length > 0
      ? "Todos os room types ativos possuem unidade ativa vinculada."
      : "",
    reservationAssignmentRisks.length === 0
      ? "Nenhum risco simples de atribuicao de reservas futuras detectado."
      : "",
  ]);
  const recommendations = unique([
    activeRoomTypes.length === 0 ? "Cadastrar ou ativar room types antes de vender." : "",
    activeRooms.length === 0 ? "Cadastrar ou ativar quartos/unidades operacionais." : "",
    roomTypesWithoutRooms.length > 0 ? "Vincular unidades ativas aos room types sem inventario." : "",
    roomsWithoutRoomType.length > 0 ? "Revisar unidades sem room type valido." : "",
    dirtyRooms.length > 0 ? "Revisar rotina de limpeza antes de ampliar disponibilidade vendavel." : "",
    maintenanceRooms.length > 0 ? "Resolver ou acompanhar unidades em manutencao antes de promover venda direta." : "",
    reservationAssignmentRisks.length > 0 ? "Revisar reservas futuras sem unidade/categoria consistente." : "",
    "Manter revisao semanal de inventario, housekeeping e atribuicao de reservas.",
  ]).slice(0, 10);

  const status: RoomInventoryHealthStatus =
    activeRoomTypes.length === 0 || activeRooms.length === 0
      ? "missing"
      : operationalRooms.length === 0 || blockingIssues.length > 0
        ? "at_risk"
        : warnings.length > 0
          ? "partial"
          : "healthy";

  return {
    status,
    summary:
      status === "healthy"
        ? "Inventario saudavel: ha categorias, unidades ativas e quartos operacionais para vender/operar."
        : status === "partial"
          ? "Inventario parcial: ha base operacional, mas housekeeping, manutencao ou cadastros precisam de revisao."
          : status === "at_risk"
            ? "Inventario em risco: bloqueios operacionais ou atribuicoes de reserva podem impactar disponibilidade."
            : status === "missing"
              ? "Inventario ausente: faltam categorias ou unidades ativas para operar."
              : "Inventario indisponivel nesta leitura.",
    inventory: {
      roomsCount: rooms.length,
      activeRoomsCount: activeRooms.length,
      inactiveRoomsCount: inactiveRooms.length,
      roomTypesCount: roomTypes.length,
      activeRoomTypesCount: activeRoomTypes.length,
      roomTypesWithoutRooms: limited(roomTypesWithoutRooms, 20),
      roomsWithoutRoomType: limited(roomsWithoutRoomType, 20),
    },
    housekeeping: {
      available: housekeepingAvailable,
      cleanCount: rooms.filter((room) => String(room.housekeepingStatus || "") === "clean").length,
      dirtyCount: dirtyRooms.length,
      maintenanceCount: maintenanceRooms.length,
      outOfServiceCount: outOfServiceRooms.length,
      unknownStatusCount: unknownStatusRooms.length,
      ...taskCounts,
    },
    operationalBlocks: limited(operationalBlocks, 12),
    reservationAssignmentRisks: limited(unique(reservationAssignmentRisks), 12),
    availabilityImpact: limited(availabilityImpact, 10),
    bookingEngineImpact: limited(bookingEngineImpact, 10),
    goodSignals,
    warnings: limited(warnings, 12),
    blockingIssues: limited(blockingIssues, 12),
    recommendations,
    evidence: unique([
      `${activeRooms.length}/${rooms.length} unidade(s) ativa(s); ${operationalRooms.length} operacional(is) para venda direta.`,
      `${activeRoomTypes.length}/${roomTypes.length} room type(s) ativo(s).`,
      housekeepingAvailable
        ? `Housekeeping lido: ${dirtyRooms.length} suja(s)/em limpeza, ${maintenanceRooms.length} manutencao/atencao, ${taskCounts.openTasksCount} tarefa(s) aberta(s).`
        : "Housekeeping nao ficou disponivel no modelo/store atual.",
      `${futureBlockingReservations.length} reserva(s) futura(s)/bloqueante(s) avaliadas sem expor hospedes.`,
    ]),
    missingData: unique([
      rooms.length === 0 ? "rooms" : "",
      roomTypes.length === 0 ? "room_types" : "",
      housekeepingTasks === null ? "housekeeping_tasks" : "",
    ]),
  };
};
