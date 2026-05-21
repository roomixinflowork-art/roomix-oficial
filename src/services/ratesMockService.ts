import type {
  ConfirmRatePreviewPayload,
  CopyRatePeriodPayload,
  GenerateRatePreviewPayload,
  RateApplication,
  RateCalendarCell,
  RateCalendarFilters,
  RateChangeHistory,
  RatePreview,
  RateRestriction,
  RateTemplate,
  RateWeekday,
  Season,
} from "../types/rates";

export interface RateTargetMock {
  id: string;
  name: string;
  kind: "Categoria" | "Quarto";
}

export interface RateTemplateMock {
  id: string;
  name: string;
  value: number;
  description: string;
  lastUsed: string;
}

export interface SeasonMock {
  id: string;
  name: string;
  color: string;
  period: string;
  rate: string;
  value: number;
  target: string;
  status: string;
}

export interface SpecialPeriodMock {
  id: string;
  label: string;
  start: string;
  end: string;
  display: string;
  minStay: number;
  packageName: string;
  tariff: string;
  value: number;
  restrictions: string;
  scope: string;
  status: string;
}

export interface CalendarDateMock {
  iso: string;
  label: string;
  dow: string;
}

export interface LaunchWeekdayMock {
  id: string;
  index: RateWeekday;
  short: string;
  label: string;
  defaultValue: string;
}

export interface RateHistoryMock {
  id: string;
  actor: string;
  when: string;
  action: string;
  period: string;
  target: string;
  origin: string;
}

const now = "2026-04-30T12:00:00.000Z";

export const isBetaRateMockProperty = (propertyId: string) =>
  propertyId.toLowerCase().includes("beta");

export const buildMockRateTemplates = (
  propertyId: string,
  currency: string,
): RateTemplate[] => {
  if (isBetaRateMockProperty(propertyId)) {
    return [
      {
        id: "beta-standard",
        propertyId,
        name: "Tarifa Padrao Beta",
        description: "Base recorrente usada pela propriedade Beta.",
        baseAmount: 179,
        currency,
        status: "active",
        lastUsedAt: "2026-06-30T00:00:00.000Z",
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "beta-event",
        propertyId,
        name: "Evento Beta",
        description: "Periodo local de maior demanda da Beta.",
        baseAmount: 280,
        currency,
        status: "active",
        lastUsedAt: "2026-08-20T00:00:00.000Z",
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "beta-weekend",
        propertyId,
        name: "Fim de semana Beta",
        description: "Ajuste leve para sexta e sabado.",
        baseAmount: 219,
        currency,
        status: "active",
        lastUsedAt: "2026-07-12T00:00:00.000Z",
        createdAt: now,
        updatedAt: now,
      },
    ];
  }

  return [
    {
      id: "standard",
      propertyId,
      name: "Tarifa Padrao",
      description: "Base recorrente usada fora de eventos.",
      baseAmount: 219,
      currency,
      status: "active",
      lastUsedAt: "2026-06-30T00:00:00.000Z",
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "high",
      propertyId,
      name: "Alta Temporada",
      description: "Periodo de maior demanda e ferias.",
      baseAmount: 320,
      currency,
      status: "active",
      lastUsedAt: "2026-08-31T00:00:00.000Z",
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "holiday",
      propertyId,
      name: "Feriado",
      description: "Datas pontuais acima da temporada.",
      baseAmount: 390,
      currency,
      status: "active",
      lastUsedAt: "2026-05-01T00:00:00.000Z",
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "newyear",
      propertyId,
      name: "Reveillon",
      description: "Noites especiais de fim de ano.",
      baseAmount: 650,
      currency,
      status: "active",
      lastUsedAt: "2027-01-02T00:00:00.000Z",
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "low",
      propertyId,
      name: "Baixa Temporada",
      description: "Periodo de baixa demanda.",
      baseAmount: 189,
      currency,
      status: "active",
      lastUsedAt: "2026-03-31T00:00:00.000Z",
      createdAt: now,
      updatedAt: now,
    },
  ];
};

export const buildMockSeasons = (propertyId: string): Season[] => {
  if (isBetaRateMockProperty(propertyId)) {
    return [
      {
        id: "beta-event",
        propertyId,
        name: "Evento Beta Agosto",
        startDate: "2026-08-10",
        endDate: "2026-08-20",
        rateTemplateId: "beta-event",
        color: "bg-emerald-600",
        status: "active",
        scopeType: "property",
        roomTypeIds: [],
        roomIds: [],
      },
      {
        id: "beta-weekend",
        propertyId,
        name: "Finais de semana Beta",
        startDate: "2026-07-01",
        endDate: "2026-09-30",
        rateTemplateId: "beta-weekend",
        color: "bg-cyan-600",
        status: "draft",
        scopeType: "property",
        roomTypeIds: [],
        roomIds: [],
      },
    ];
  }

  return [
    {
      id: "low",
      propertyId,
      name: "Baixa temporada",
      startDate: "2026-03-01",
      endDate: "2026-04-29",
      rateTemplateId: "low",
      color: "bg-cyan-500",
      status: "active",
      scopeType: "property",
      roomTypeIds: [],
      roomIds: [],
    },
    {
      id: "high",
      propertyId,
      name: "Alta temporada",
      startDate: "2026-07-01",
      endDate: "2026-08-31",
      rateTemplateId: "high",
      color: "bg-text-vibrant",
      status: "active",
      scopeType: "room_type",
      roomTypeIds: ["suite", "duplo"],
      roomIds: [],
    },
    {
      id: "holiday",
      propertyId,
      name: "Feriado nacional",
      startDate: "2026-09-07",
      endDate: "2026-09-08",
      rateTemplateId: "holiday",
      color: "bg-state-pending",
      status: "active",
      scopeType: "property",
      roomTypeIds: [],
      roomIds: [],
    },
    {
      id: "carnival",
      propertyId,
      name: "Carnaval",
      startDate: "2027-02-13",
      endDate: "2027-02-18",
      rateTemplateId: "holiday",
      color: "bg-fuchsia-500",
      status: "inactive",
      scopeType: "room_type",
      roomTypeIds: ["shared"],
      roomIds: [],
    },
    {
      id: "newyear",
      propertyId,
      name: "Reveillon",
      startDate: "2026-12-31",
      endDate: "2027-01-02",
      rateTemplateId: "newyear",
      color: "bg-state-unpaid",
      status: "active",
      scopeType: "property",
      roomTypeIds: [],
      roomIds: [],
    },
    {
      id: "event",
      propertyId,
      name: "Evento local",
      startDate: "2026-11-14",
      endDate: "2026-11-16",
      rateTemplateId: "high",
      color: "bg-emerald-500",
      status: "draft",
      scopeType: "room_type",
      roomTypeIds: ["duplo"],
      roomIds: [],
    },
  ];
};

export const buildMockRestrictions = (propertyId: string): RateRestriction[] => {
  if (isBetaRateMockProperty(propertyId)) {
    return [
      {
        id: "beta-event",
        propertyId,
        startDate: "2026-08-10",
        endDate: "2026-08-20",
        minNights: 2,
        closedToArrival: false,
        closedToDeparture: false,
        stopSell: true,
        packageName: "Evento Beta",
        holidayName: "Evento Beta",
        scopeType: "property",
        roomTypeIds: [],
        roomIds: [],
      },
    ];
  }

  return [
    {
      id: "independence",
      propertyId,
      startDate: "2026-09-03",
      endDate: "2026-09-07",
      minNights: 3,
      closedToArrival: false,
      closedToDeparture: true,
      stopSell: false,
      packageName: "Feriado nacional",
      holidayName: "Independencia",
      scopeType: "property",
      roomTypeIds: [],
      roomIds: [],
    },
    {
      id: "christmas",
      propertyId,
      startDate: "2026-12-19",
      endDate: "2026-12-27",
      minNights: 3,
      closedToArrival: false,
      closedToDeparture: true,
      stopSell: false,
      packageName: "Pacote Natal",
      holidayName: "Natal",
      scopeType: "room_type",
      roomTypeIds: ["suite", "duplo"],
      roomIds: [],
    },
    {
      id: "newyear",
      propertyId,
      startDate: "2026-12-28",
      endDate: "2027-01-03",
      minNights: 4,
      closedToArrival: false,
      closedToDeparture: false,
      stopSell: true,
      packageName: "Pacote Ano Novo",
      holidayName: "Ano Novo",
      scopeType: "property",
      roomTypeIds: [],
      roomIds: [],
    },
  ];
};

export const buildMockRateHistory = (
  propertyId: string,
  actorName: string,
): RateChangeHistory[] => {
  if (isBetaRateMockProperty(propertyId)) {
    return [
      {
        id: "hist-beta-1",
        propertyId,
        actionType: "apply_rate",
        actorName,
        actorRole: "PROPERTY_ADMIN",
        createdAt: "2026-04-30T10:15:00.000Z",
        period: { startDate: "2026-06-01", endDate: "2026-12-31" },
        scope: { scopeType: "property", roomTypeIds: [], roomIds: [] },
        summary: "Lancamento usando Tarifa Padrao Beta.",
        metadata: { origin: "Tarifa Padrao Beta" },
      },
      {
        id: "hist-beta-2",
        propertyId,
        actionType: "create_season",
        actorName: "ROOMIX Ops",
        actorRole: "PLATFORM_SUPPORT",
        createdAt: "2026-04-28T16:00:00.000Z",
        period: { startDate: "2026-08-10", endDate: "2026-08-20" },
        scope: { scopeType: "property", roomTypeIds: [], roomIds: [] },
        summary: "Evento Beta Agosto aplicado no seed visual.",
        metadata: { origin: "Evento Beta" },
      },
    ];
  }

  return [
    {
      id: "hist-1",
      propertyId,
      actionType: "apply_rate",
      actorName,
      actorRole: "PROPERTY_ADMIN",
      createdAt: "2026-04-30T09:42:00.000Z",
      period: { startDate: "2026-04-30", endDate: "2026-06-30" },
      scope: { scopeType: "property", roomTypeIds: [], roomIds: [] },
      summary: "Lancamento rapido usando Tarifa Padrao.",
      metadata: { origin: "Tarifa Padrao" },
    },
    {
      id: "hist-2",
      propertyId,
      actionType: "create_season",
      actorName: "ROOMIX Ops",
      actorRole: "PLATFORM_SUPPORT",
      createdAt: "2026-04-29T17:10:00.000Z",
      period: { startDate: "2026-07-01", endDate: "2026-08-31" },
      scope: { scopeType: "room_type", roomTypeIds: ["suite", "duplo"], roomIds: [] },
      summary: "Temporada Alta Temporada aplicada em suites e privados.",
      metadata: { origin: "Alta Temporada" },
    },
    {
      id: "hist-3",
      propertyId,
      actionType: "create_exception",
      actorName,
      actorRole: "PROPERTY_ADMIN",
      createdAt: "2026-04-22T14:20:00.000Z",
      period: { startDate: "2026-05-01", endDate: "2026-05-01" },
      scope: { scopeType: "property", roomTypeIds: [], roomIds: [] },
      summary: "Excecao manual de feriado.",
      metadata: { origin: "Feriado" },
    },
  ];
};

export const calendarDatesMock: CalendarDateMock[] = [
  { iso: "2026-04-30", label: "30/04", dow: "Qui" },
  { iso: "2026-05-01", label: "01/05", dow: "Sex" },
  { iso: "2026-06-15", label: "15/06", dow: "Seg" },
  { iso: "2026-06-30", label: "30/06", dow: "Ter" },
  { iso: "2026-07-01", label: "01/07", dow: "Qua" },
  { iso: "2026-07-12", label: "12/07", dow: "Dom" },
  { iso: "2026-09-07", label: "07/09", dow: "Seg" },
  { iso: "2026-11-15", label: "15/11", dow: "Dom" },
  { iso: "2026-12-31", label: "31/12", dow: "Qui" },
  { iso: "2027-01-01", label: "01/01", dow: "Sex" },
];

export const launchWeekdaysMock: LaunchWeekdayMock[] = [
  { id: "sun", index: 0, short: "Dom", label: "Domingo", defaultValue: "250" },
  { id: "mon", index: 1, short: "Seg", label: "Segunda", defaultValue: "219" },
  { id: "tue", index: 2, short: "Ter", label: "Terca", defaultValue: "219" },
  { id: "wed", index: 3, short: "Qua", label: "Quarta", defaultValue: "219" },
  { id: "thu", index: 4, short: "Qui", label: "Quinta", defaultValue: "239" },
  { id: "fri", index: 5, short: "Sex", label: "Sexta", defaultValue: "320" },
  { id: "sat", index: 6, short: "Sab", label: "Sabado", defaultValue: "320" },
];

const FALLBACK_RATE_LABEL = "Tarifa nao configurada";

const safeDateKey = (value: string | null | undefined, fallback = "2026-01-01") => {
  if (typeof value !== "string") return fallback;
  const match = value.match(/^\d{4}-\d{2}-\d{2}/);
  return match ? match[0] : fallback;
};

const formatDateRange = (startDate: string | null | undefined, endDate: string | null | undefined) => {
  const safeStartDate = safeDateKey(startDate);
  const safeEndDate = safeDateKey(endDate, safeStartDate);
  return `${safeStartDate.slice(8, 10)}/${safeStartDate.slice(5, 7)} a ${safeEndDate.slice(8, 10)}/${safeEndDate.slice(5, 7)}`;
};

const seasonStatusLabel = (status: Season["status"]) => {
  if (status === "active") return "Ativa";
  if (status === "inactive") return "Inativa";
  return "Rascunho";
};

const scopeLabel = (scopeType: "property" | "room_type" | "room", fallback = "Todas as categorias") => {
  if (scopeType === "property") return "Todas as categorias";
  if (scopeType === "room") return "Unidades selecionadas";
  return fallback;
};

export const toRateTemplateMock = (template: RateTemplate): RateTemplateMock => ({
  id: template.id,
  name: template.name,
  value: template.baseAmount,
  description: template.description,
  lastUsed:
    template.id.includes("standard")
      ? "30/04 a 30/06"
      : template.id.includes("high")
        ? "01/07 a 31/08"
        : template.id.includes("holiday")
          ? "01/05"
          : template.id.includes("newyear")
            ? "31/12 a 02/01"
            : template.id.includes("low")
              ? "Marco"
              : template.id.includes("event")
                ? "10/08 a 20/08"
              : "Nunca",
});

export const toSeasonMock = (
  season: Season,
  templates: RateTemplate[],
): SeasonMock => {
  const template = templates.find((item) => item.id === season.rateTemplateId) || templates[0];
  const roomTypeIds = Array.isArray(season.roomTypeIds) ? season.roomTypeIds : [];
  return {
    id: season.id,
    name: season.name,
    color: season.color,
    period: formatDateRange(season.startDate, season.endDate).replace(" a ", " - "),
    rate: template?.name || FALLBACK_RATE_LABEL,
    value: template?.baseAmount ?? 0,
    target: scopeLabel(season.scopeType, roomTypeIds.includes("shared") ? "Compartilhados" : "Suites e privados"),
    status: seasonStatusLabel(season.status),
  };
};

export const toSpecialPeriodMock = (
  restriction: RateRestriction,
  templates: RateTemplate[],
): SpecialPeriodMock => {
  const normalizedId = restriction.id.toLowerCase();
  const templateId =
    normalizedId.includes("newyear") || normalizedId.includes("ano-novo")
      ? "newyear"
      : normalizedId.includes("beta")
        ? "beta-event"
        : normalizedId.includes("christmas") || normalizedId.includes("natal")
          ? "holiday"
          : "holiday";
  const template =
    templates.find((item) => item.id.includes(templateId)) ||
    templates.find((item) => item.id === templateId) ||
    templates[0];
  const rateLabel = template?.name || FALLBACK_RATE_LABEL;
  const rateValue = template?.baseAmount ?? 0;
  return {
    id: restriction.id,
    label: restriction.holidayName || restriction.packageName || restriction.id,
    start: restriction.startDate,
    end: restriction.endDate,
    display: formatDateRange(restriction.startDate, restriction.endDate),
    minStay: Number.isFinite(restriction.minNights) ? restriction.minNights : 1,
    packageName: restriction.packageName || "",
    tariff: normalizedId.includes("christmas") || normalizedId.includes("natal") ? "Natal" : rateLabel,
    value: normalizedId.includes("christmas") || normalizedId.includes("natal") ? 430 : rateValue,
    restrictions: restriction.stopSell
      ? "Stop sell manual preservado"
      : restriction.closedToDeparture
        ? normalizedId.includes("christmas") || normalizedId.includes("natal")
          ? "Fechado para checkout em 25/12"
          : "Chegada liberada, saida controlada"
        : "Disponivel",
    scope: scopeLabel(restriction.scopeType, "Suites e privados"),
    status: normalizedId.includes("christmas") || normalizedId.includes("natal") ? "Rascunho" : "Ativo",
  };
};

export const toRateHistoryMock = (entry: RateChangeHistory): RateHistoryMock => {
  const createdAt = new Date(entry.createdAt);
  const metadata = entry.metadata && typeof entry.metadata === "object" ? entry.metadata : {};
  const origin = typeof metadata.origin === "string" ? metadata.origin : "Operacional";
  const actionLabel =
    entry.actionType === "apply_rate"
      ? "Lancamento rapido"
      : entry.actionType === "create_season"
        ? "Temporada"
        : entry.actionType === "create_exception"
          ? "Excecao manual"
          : entry.actionType;

  return {
    id: entry.id,
    actor: entry.actorName,
    when:
      entry.id === "hist-1"
        ? "Hoje, 09:42"
        : entry.id === "hist-2"
          ? "Ontem, 17:10"
          : Number.isNaN(createdAt.getTime())
            ? "Data indisponivel"
            : `${createdAt.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })}, 14:20`,
    action: actionLabel,
    period: formatDateRange(entry.period?.startDate, entry.period?.endDate).replace(" a ", " - "),
    target: scopeLabel(entry.scope?.scopeType || "property", "Suites e privados"),
    origin,
  };
};

export const getMockAvailabilityOverlay = (dateIso: string) => {
  if (dateIso >= "2026-09-03" && dateIso <= "2026-09-07") {
    return { minStay: 3, label: "Independencia", kind: "Feriado" };
  }
  if (dateIso >= "2026-12-19" && dateIso <= "2026-12-27") {
    return { minStay: 3, label: "Natal", kind: "Pacote" };
  }
  if (dateIso >= "2026-12-28" && dateIso <= "2027-01-03") {
    return { minStay: 4, label: "Ano Novo", kind: "Pacote" };
  }
  if (dateIso >= "2026-07-01" && dateIso <= "2026-08-31") {
    return { minStay: 2, label: "Alta demanda", kind: "Minimo" };
  }
  return null;
};

export const getPropertyScopedMockAvailabilityOverlay = (propertyId: string, dateIso: string) => {
  if (isBetaRateMockProperty(propertyId)) {
    if (dateIso >= "2026-08-10" && dateIso <= "2026-08-20") {
      return { minStay: 2, label: "Evento Beta", kind: "Stop sell" };
    }
    return null;
  }
  return getMockAvailabilityOverlay(dateIso);
};

export const getMockCalendarCell = (
  propertyId: string,
  targetIndex: number,
  dateIso: string,
): RateCalendarCell => {
  if (isBetaRateMockProperty(propertyId)) {
    if (targetIndex === 1 && dateIso === "2026-06-15") {
      return {
        date: dateIso,
        propertyId,
        finalAmount: null,
        sourceType: "missing",
        sourceLabel: "Sem tarifa",
        minNights: 1,
        restrictions: { labels: [] },
        hasException: false,
        hasConflict: true,
        isMissingRate: true,
      };
    }
    if (dateIso >= "2026-08-10" && dateIso <= "2026-08-20") {
      return {
        date: dateIso,
        propertyId,
        finalAmount: dateIso === "2026-08-15" ? 310 : 280,
        sourceType: dateIso === "2026-08-15" ? "exception" : "season",
        sourceLabel: dateIso === "2026-08-15" ? "Evento local Beta" : "Evento Beta",
        minNights: 2,
        restrictions: { stopSell: true, labels: ["Evento Beta"] },
        hasException: dateIso === "2026-08-15",
        hasConflict: false,
        isMissingRate: false,
      };
    }
    return {
      date: dateIso,
      propertyId,
      finalAmount: dateIso.endsWith("-06") || dateIso.endsWith("-07") ? 219 : 179,
      sourceType: "template",
      sourceLabel: "Tarifa Padrao Beta",
      minNights: 1,
      restrictions: { labels: [] },
      hasException: false,
      hasConflict: false,
      isMissingRate: false,
    };
  }

  if (targetIndex === 2 && dateIso === "2026-06-15") {
    return {
      date: dateIso,
      propertyId,
      finalAmount: null,
      sourceType: "missing",
      sourceLabel: "Sem tarifa",
      minNights: 1,
      restrictions: { labels: [] },
      hasException: false,
      hasConflict: true,
      isMissingRate: true,
    };
  }
  if (dateIso === "2026-05-01" || dateIso === "2026-09-07") {
    return {
      date: dateIso,
      propertyId,
      finalAmount: 390,
      sourceType: "exception",
      sourceLabel: "Feriado",
      minNights: 3,
      restrictions: { closedToDeparture: true, labels: ["Feriado"] },
      hasException: true,
      hasConflict: false,
      isMissingRate: false,
    };
  }
  if (dateIso === "2026-12-31" || dateIso === "2027-01-01") {
    return {
      date: dateIso,
      propertyId,
      finalAmount: 650,
      sourceType: "exception",
      sourceLabel: "Reveillon",
      minNights: 4,
      restrictions: { stopSell: true, labels: ["Pacote"] },
      hasException: true,
      hasConflict: false,
      isMissingRate: false,
    };
  }
  if (dateIso >= "2026-07-01" && dateIso <= "2026-08-31") {
    return {
      date: dateIso,
      propertyId,
      finalAmount: 320,
      sourceType: "season",
      sourceLabel: "Alta Temporada",
      minNights: 2,
      restrictions: { labels: ["Minimo"] },
      hasException: false,
      hasConflict: false,
      isMissingRate: false,
    };
  }
  return {
    date: dateIso,
    propertyId,
    finalAmount: 219,
    sourceType: "template",
    sourceLabel: "Tarifa Padrao",
    minNights: 1,
    restrictions: { labels: [] },
    hasException: false,
    hasConflict: false,
    isMissingRate: false,
  };
};

export const getMockCellTone = (cell: RateCalendarCell) => {
  if (cell.isMissingRate) {
    return "border-state-unpaid/30 bg-state-unpaid/5 text-state-unpaid";
  }
  if (cell.sourceType === "exception" && cell.sourceLabel === "Reveillon") {
    return "border-state-unpaid/30 bg-state-unpaid/10 text-state-unpaid";
  }
  if (cell.sourceType === "exception") {
    return "border-state-pending/30 bg-state-pending/10 text-state-pending";
  }
  if (cell.sourceType === "season") {
    return "border-text-vibrant/20 bg-text-vibrant/5 text-text-vibrant";
  }
  return "border-border-subtle bg-white text-text-main";
};

export const buildRatesMockWorkspace = (
  propertyId: string,
  currency: string,
  actorName: string,
) => {
  const templates = buildMockRateTemplates(propertyId, currency);
  const seasons = buildMockSeasons(propertyId);
  const restrictions = buildMockRestrictions(propertyId);
  const history = buildMockRateHistory(propertyId, actorName);

  return {
    templates,
    seasons,
    restrictions,
    history,
    rateTemplates: templates.map(toRateTemplateMock),
    seasonCards: seasons.map((season) => toSeasonMock(season, templates)),
    specialPeriods: restrictions.map((restriction) => toSpecialPeriodMock(restriction, templates)),
    historyRows: history.map(toRateHistoryMock),
    calendarDates: calendarDatesMock,
    launchWeekdays: launchWeekdaysMock,
  };
};

export const generateMockRatePreview = (
  payload: GenerateRatePreviewPayload,
): RatePreview => ({
  id: `preview-${Date.now()}`,
  propertyId: payload.propertyId,
  actionType: payload.actionType,
  affectedDatesCount: "targetStartDate" in payload ? 91 : 31,
  affectedRoomsCount: payload.roomIds?.length || 0,
  affectedRoomTypesCount: payload.roomTypeIds?.length || 0,
  currentValues: [],
  newValues: [],
  conflicts: [
    {
      id: "mock-reservation-overlap",
      severity: "warning",
      message: "2 reservas existentes usam datas dentro do periodo.",
    },
  ],
  warnings: ["Preview mockado; nenhuma alteracao foi persistida."],
  options: {
    applyPrice: true,
    copyMinNights: "includeMinNights" in payload ? payload.includeMinNights : false,
    copyRestrictions: "includeRestrictions" in payload ? payload.includeRestrictions : false,
    preserveExceptions: "preserveExceptions" in payload ? payload.preserveExceptions : true,
    replaceExceptions: "replaceExisting" in payload ? payload.replaceExisting : false,
  },
  summary: "Preview operacional mockado para validacao antes da confirmacao.",
});

export const applyMockRate = (payload: Pick<RateApplication, "propertyId">) => ({
  ok: true,
  propertyId: payload.propertyId,
  appliedAt: new Date().toISOString(),
});

export const copyMockRatePeriod = (payload: CopyRatePeriodPayload) => ({
  ok: true,
  propertyId: payload.propertyId,
  copiedFrom: `${payload.sourceStartDate} - ${payload.sourceEndDate}`,
  copiedTo: `${payload.targetStartDate} - ${payload.targetEndDate}`,
});

export const confirmMockRatePreview = (payload: ConfirmRatePreviewPayload) => ({
  ok: true,
  propertyId: payload.propertyId,
  previewId: payload.previewId,
  confirmedAt: new Date().toISOString(),
});

export const getMockRateCalendar = (
  propertyId: string,
  filters: RateCalendarFilters,
) =>
  calendarDatesMock
    .filter((date) => date.iso >= filters.startDate && date.iso <= filters.endDate)
    .map((date, index) => getMockCalendarCell(propertyId, index, date.iso));
