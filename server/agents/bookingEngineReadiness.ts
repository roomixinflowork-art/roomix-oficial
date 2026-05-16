import type {
  BookingEngineSettings,
  ReadinessReport,
} from "../db/bookingEngineRepository.ts";
import type { AvailabilityCoverageHealth } from "./availabilityCoverage.ts";
import type { PaymentsFinancialHealth } from "./paymentsFinancialHealth.ts";
import type { RoomInventoryHealth } from "./roomInventoryHealth.ts";

export type BookingEngineReadinessStatus =
  | "ready"
  | "partially_ready"
  | "not_ready"
  | "unavailable";

export type BookingEngineRequirementStatus =
  | "complete"
  | "partial"
  | "missing"
  | "unavailable";

export type BookingEngineRequirement = {
  key: string;
  label: string;
  status: BookingEngineRequirementStatus;
  evidence: string[];
  risk: string;
  recommendation: string;
};

export type BookingRateCoverageSnapshot = {
  status: "configured" | "partially_configured" | "missing" | "unavailable";
  coverage: {
    next30Days: number;
    next60Days: number;
    next90Days: number;
  };
  missingDates: string[];
  missingRanges: Array<{
    startDate: string;
    endDate: string;
    days: number;
  }>;
  affectedRoomTypes: string[];
  evidence: string[];
  risk: string;
  recommendation: string;
};

export type BookingEngineReadinessHealth = {
  status: BookingEngineReadinessStatus;
  score: number;
  summary: string;
  publicStatus: {
    enabled: boolean;
    published: boolean;
    publicationStatus?: string;
    publicUrl: string | null;
    slug: string | null;
  };
  requirements: BookingEngineRequirement[];
  blockingIssues: string[];
  warnings: string[];
  goodSignals: string[];
  missingData: string[];
  recommendations: string[];
  evidence: string[];
};

type BookingEngineReadinessInput = {
  property: any;
  roomTypes: any[];
  rooms: any[];
  settings: BookingEngineSettings | null;
  readiness: ReadinessReport | null;
  rateCoverage: BookingRateCoverageSnapshot | null;
  roomInventoryHealth?: RoomInventoryHealth | null;
  availabilityHealth?: AvailabilityCoverageHealth | null;
  paymentsFinancialHealth?: PaymentsFinancialHealth | null;
  paymentConnections?: any[] | null;
};

const clamp = (value: number, min = 0, max = 100) =>
  Math.min(Math.max(Math.round(value), min), max);

const unique = (items: string[]) =>
  Array.from(new Set(items.map((item) => item.trim()).filter(Boolean)));

const asArray = <T = any>(value: unknown): T[] => {
  if (Array.isArray(value)) return value as T[];
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    for (const key of ["items", "rooms", "images", "values"]) {
      if (Array.isArray(record[key])) return record[key] as T[];
    }
  }
  return [];
};

const hasText = (value: unknown) => String(value || "").trim().length > 0;

const requirement = (
  key: string,
  label: string,
  status: BookingEngineRequirementStatus,
  evidence: string[],
  risk: string,
  recommendation: string,
): BookingEngineRequirement => ({
  key,
  label,
  status,
  evidence: unique(evidence),
  risk,
  recommendation,
});

const statusScore = (status: BookingEngineRequirementStatus) => {
  if (status === "complete") return 100;
  if (status === "partial") return 55;
  if (status === "missing") return 0;
  return null;
};

const toIsoDate = (date: Date) => date.toISOString().slice(0, 10);

const addDays = (date: Date, days: number) => {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
};

const daysBetween = (startDate: string, endDate: string) => {
  const start = new Date(`${startDate}T00:00:00.000Z`).getTime();
  const end = new Date(`${endDate}T00:00:00.000Z`).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return 1;
  return Math.round((end - start) / 86_400_000) + 1;
};

const buildMissingRanges = (missingDates: string[]) => {
  const sorted = unique(missingDates).sort();
  const ranges: BookingRateCoverageSnapshot["missingRanges"] = [];
  for (const date of sorted) {
    const last = ranges[ranges.length - 1];
    if (!last) {
      ranges.push({ startDate: date, endDate: date, days: 1 });
      continue;
    }
    const nextAfterLast = toIsoDate(addDays(new Date(`${last.endDate}T00:00:00.000Z`), 1));
    if (date === nextAfterLast) {
      last.endDate = date;
      last.days = daysBetween(last.startDate, last.endDate);
    } else {
      ranges.push({ startDate: date, endDate: date, days: 1 });
    }
  }
  return ranges;
};

const roomTypeLabelFor = (roomTypes: any[], rooms: any[], roomTypeId?: string, roomId?: string) => {
  const roomType = roomTypes.find((item) => item.id === roomTypeId);
  if (roomType?.name) return `${roomType.name} (${roomType.id})`;
  const room = rooms.find((item) => item.id === roomId);
  if (room?.name || room?.number) return `${room.name || room.number} (${room.id})`;
  return roomTypeId || roomId || "property";
};

export const buildBookingRateCoverageSnapshot = ({
  rateCalendar,
  roomTypes,
  rooms,
  ratesExist,
}: {
  rateCalendar: any[] | null;
  roomTypes: any[];
  rooms: any[];
  ratesExist: boolean;
}): BookingRateCoverageSnapshot => {
  if (!Array.isArray(rateCalendar)) {
    return {
      status: "unavailable",
      coverage: { next30Days: 0, next60Days: 0, next90Days: 0 },
      missingDates: [],
      missingRanges: [],
      affectedRoomTypes: [],
      evidence: ["Calendario de tarifas nao ficou disponivel para leitura read-only."],
      risk: "Sem leitura do calendario, o agente nao consegue confirmar cobertura futura.",
      recommendation: "Validar a leitura de tarifas antes de afirmar prontidao do motor de reservas.",
    };
  }

  const today = toIsoDate(new Date());
  const cells = rateCalendar.filter((cell) => String(cell.date || "") >= today);
  const isPriced = (cell: any) =>
    !cell.isMissingRate && cell.finalAmount !== null && cell.finalAmount !== undefined;
  const coverageFor = (days: number) => {
    const endDate = toIsoDate(addDays(new Date(`${today}T00:00:00.000Z`), days - 1));
    const windowCells = cells.filter((cell) => String(cell.date || "") <= endDate);
    return windowCells.length > 0
      ? clamp((windowCells.filter(isPriced).length / windowCells.length) * 100)
      : 0;
  };

  const missingCells = cells.filter((cell) => !isPriced(cell));
  const missingDates = unique(missingCells.map((cell) => String(cell.date || ""))).sort();
  const pricedCells = cells.filter(isPriced).length;
  const coverage = {
    next30Days: coverageFor(30),
    next60Days: coverageFor(60),
    next90Days: coverageFor(90),
  };
  const status =
    cells.length === 0
      ? ratesExist
        ? "partially_configured"
        : "missing"
      : missingCells.length === 0 && coverage.next90Days >= 98
        ? "configured"
        : pricedCells > 0
          ? "partially_configured"
          : "missing";

  return {
    status,
    coverage,
    missingDates: missingDates.slice(0, 30),
    missingRanges: buildMissingRanges(missingDates).slice(0, 12),
    affectedRoomTypes: unique(
      missingCells.map((cell) =>
        roomTypeLabelFor(roomTypes, rooms, cell.roomTypeId, cell.roomId),
      ),
    ).slice(0, 20),
    evidence: [
      `${pricedCells}/${cells.length} celula(s) futuras com tarifa no calendario de 90 dias.`,
      `Cobertura: 30d ${coverage.next30Days}%, 60d ${coverage.next60Days}%, 90d ${coverage.next90Days}%.`,
      ratesExist
        ? "Existem tarifas/templates/temporadas ou historico cadastrados."
        : "Nao ha tarifa/template/temporada ou historico detectado.",
      missingDates.length > 0
        ? `${missingDates.length} data(s) com lacuna total ou parcial de tarifa.`
        : "Nenhuma data com lacuna de tarifa detectada na janela lida.",
    ],
    risk:
      status === "configured"
        ? "Cobertura de tarifas futura consistente na janela analisada."
        : "Existem lacunas de tarifa no calendario futuro; isso pode bloquear venda direta.",
    recommendation:
      status === "configured"
        ? "Manter revisao semanal da cobertura de tarifas dos proximos 90 dias."
        : "Revisar datas e categorias afetadas antes de liberar venda direta.",
  };
};

const readinessPassed = (readiness: ReadinessReport | null, id: string) =>
  Boolean(readiness?.items?.some((item) => item.id === id && item.passed));

const readinessItem = (readiness: ReadinessReport | null, id: string) =>
  readiness?.items?.find((item) => item.id === id);

const buildPublicUrl = (settings: BookingEngineSettings) => {
  const slug = String(settings.linkIntegration?.slug || "").trim();
  const domain = String(settings.linkIntegration?.customDomain || "").trim();
  if (domain) return `https://${domain.replace(/^https?:\/\//i, "").replace(/\/+$/g, "")}`;
  if (slug) return `https://roomixdirect.com.br/${encodeURIComponent(slug)}`;
  return null;
};

const paymentConfigured = (settings: BookingEngineSettings, paymentConnections?: any[] | null) => {
  const payment = settings.paymentConfig as Record<string, any>;
  const manualMethods = asArray<string>(payment.manualMethods);
  const manualConfigured = Boolean(
    payment.payAtProperty ||
      payment.pixManual ||
      payment.cardAtProperty ||
      payment.bankTransfer ||
      manualMethods.length > 0,
  );
  const gatewayConnected =
    Array.isArray(paymentConnections) &&
    paymentConnections.some((connection) => connection.status === "connected");
  return {
    manualConfigured,
    gatewayConnected,
    gatewayRequested: Boolean(payment.gatewayRequested || payment.gatewayStatus === "requested"),
  };
};

export const buildBookingEngineReadinessHealth = (
  input: BookingEngineReadinessInput,
): BookingEngineReadinessHealth => {
  const {
    property,
    settings,
    readiness,
    rateCoverage,
    roomInventoryHealth,
    availabilityHealth,
    paymentsFinancialHealth,
    paymentConnections,
  } = input;
  if (!settings) {
    return {
      status: "unavailable",
      score: 0,
      summary: "Booking Engine indisponivel nesta leitura.",
      publicStatus: { enabled: false, published: false, publicUrl: null, slug: null },
      requirements: [],
      blockingIssues: [],
      warnings: ["Store de Booking Engine nao ficou disponivel para leitura read-only."],
      goodSignals: [],
      missingData: ["booking_engine_settings"],
      recommendations: ["Validar store de Booking Engine antes de afirmar readiness."],
      evidence: ["Nao foi possivel ler settings/readiness do Booking Engine."],
    };
  }

  const roomDisplays = asArray(settings.roomsDisplay);
  const gallery = asArray(settings.gallery);
  const activeRoomDisplays = roomDisplays.filter((room: any) => room.enabled !== false);
  const activeRooms = input.rooms.filter((room) => room.isActive && room.status === "active");
  const activeRoomTypes = input.roomTypes.filter((roomType) => roomType.status !== "inactive" && roomType.isActive !== false);
  const policies = settings.policies || {};
  const content = settings.content || {};
  const languages = Array.isArray(settings.languages) ? settings.languages : [];
  const publicUrl = buildPublicUrl(settings);
  const payment = paymentConfigured(settings, paymentConnections);
  const paymentRequirementStatus: BookingEngineRequirementStatus = paymentsFinancialHealth
    ? paymentsFinancialHealth.checkoutReadiness.status === "ready"
      ? "complete"
      : paymentsFinancialHealth.checkoutReadiness.status === "partially_ready"
        ? "partial"
        : paymentsFinancialHealth.checkoutReadiness.status === "unavailable"
          ? "unavailable"
          : "missing"
    : payment.manualConfigured || payment.gatewayConnected
      ? "complete"
      : payment.gatewayRequested
        ? "partial"
        : "missing";
  const requiredReadiness = readiness?.items?.filter((item) => item.required) || [];
  const missingRequiredReadiness = requiredReadiness.filter((item) => !item.passed);

  const requirements: BookingEngineRequirement[] = [
    requirement(
      "property_profile",
      "Perfil da propriedade",
      property?.name && property?.status && property?.currency && property?.timezone ? "complete" : "partial",
      [
        `Cadastro: nome ${property?.name ? "presente" : "ausente"}, status ${property?.status || "unknown"}.`,
        `Moeda ${property?.currency || "nao informada"}; timezone ${property?.timezone || "nao informado"}.`,
      ],
      "Cadastro incompleto reduz confiabilidade da venda direta.",
      "Revisar nome, status, moeda, timezone e dados basicos da propriedade.",
    ),
    requirement(
      "public_content",
      "Conteudo publico",
      hasText(content.commercialName) && hasText(content.shortDescription)
        ? "complete"
        : hasText(content.commercialName) || hasText(content.shortDescription) || hasText(content.fullDescription)
          ? "partial"
          : "missing",
      [
        readinessPassed(readiness, "commercial_name") ? "Nome comercial configurado." : "Nome comercial pendente.",
        readinessPassed(readiness, "short_description") ? "Descricao curta configurada." : "Descricao curta pendente.",
        hasText(content.contactEmail) || hasText(content.contactPhone) || readinessPassed(readiness, "contact")
          ? "Contato publico configurado."
          : "Contato publico pendente.",
      ],
      "Conteudo publico incompleto reduz conversao e clareza para hospedes.",
      "Completar nome comercial, descricao curta e contato publico.",
    ),
    requirement(
      "rooms_or_units",
      "Quartos/unidades ativos",
      roomInventoryHealth
        ? roomInventoryHealth.status === "healthy"
          ? "complete"
          : roomInventoryHealth.status === "partial"
            ? "partial"
            : roomInventoryHealth.status === "unavailable"
              ? "unavailable"
              : "missing"
        : activeRooms.length > 0 ? "complete" : input.rooms.length > 0 ? "partial" : "missing",
      roomInventoryHealth
        ? roomInventoryHealth.evidence.slice(0, 4)
        : [`${activeRooms.length} unidade(s) ativa(s) de ${input.rooms.length} unidade(s) lida(s).`],
      roomInventoryHealth?.bookingEngineImpact[0] || "Sem unidade ativa, o motor nao tem inventario operacional para vender.",
      roomInventoryHealth?.recommendations[0] || "Ativar ou cadastrar unidades antes de publicar venda direta.",
    ),
    requirement(
      "room_types",
      "Categorias publicaveis",
      activeRoomTypes.length > 0 && activeRoomDisplays.length > 0
        ? "complete"
        : activeRoomTypes.length > 0 || activeRoomDisplays.length > 0
          ? "partial"
          : "missing",
      [
        `${activeRoomTypes.length} categoria(s) ativa(s).`,
        `${activeRoomDisplays.length} categoria(s) configurada(s) para exibicao publica.`,
        roomInventoryHealth?.inventory.roomTypesWithoutRooms.length
          ? `${roomInventoryHealth.inventory.roomTypesWithoutRooms.length} categoria(s) ativa(s) sem unidade ativa.`
          : "",
      ],
      roomInventoryHealth?.bookingEngineImpact.find((item) => item.includes("room types")) ||
        "Categorias sem exibicao publica podem impedir conversao mesmo com inventario cadastrado.",
      roomInventoryHealth?.inventory.roomTypesWithoutRooms.length
        ? "Cadastrar ou vincular unidades ativas aos room types antes de promover venda direta."
        : "Configurar categorias exibidas no motor e confirmar nomes publicos.",
    ),
    requirement(
      "rate_coverage",
      "Cobertura de tarifas",
      !rateCoverage || rateCoverage.status === "unavailable"
        ? "unavailable"
        : rateCoverage.status === "configured"
          ? "complete"
          : rateCoverage.status === "partially_configured"
            ? "partial"
            : "missing",
      rateCoverage?.evidence || ["Calendario de tarifas indisponivel."],
      rateCoverage?.risk || "Sem leitura de tarifas, nao ha como confirmar venda futura.",
      rateCoverage?.recommendation || "Validar store de tarifas/calendario.",
    ),
    requirement(
      "availability",
      "Disponibilidade futura",
      availabilityHealth
        ? availabilityHealth.status === "healthy"
          ? "complete"
          : availabilityHealth.status === "partial"
            ? "partial"
            : availabilityHealth.status === "at_risk" || availabilityHealth.status === "missing"
              ? "missing"
              : "unavailable"
        : !rateCoverage || rateCoverage.status === "unavailable"
        ? "unavailable"
        : rateCoverage.coverage.next30Days >= 95
          ? "complete"
          : rateCoverage.coverage.next30Days > 0
            ? "partial"
            : "missing",
      [
        availabilityHealth
          ? `Cobertura vendavel nos proximos 30 dias: ${availabilityHealth.coverage.next30Days}%.`
          : rateCoverage
          ? `Cobertura de venda nos proximos 30 dias: ${rateCoverage.coverage.next30Days}%.`
          : "Disponibilidade futura indisponivel.",
        ...(availabilityHealth?.bookingEngineImpact || []).slice(0, 3),
      ],
      availabilityHealth?.bookingEngineImpact[0] ||
        "Sem disponibilidade/tarifa futura suficiente, reservas diretas podem falhar ou esconder categorias.",
      availabilityHealth?.recommendations[0] ||
        "Resolver lacunas dos proximos 30 dias antes de promover o link publico.",
    ),
    requirement(
      "policies",
      "Politicas comerciais",
      readinessPassed(readiness, "cancellation_policy") ? "complete" : hasText(policies.cancellationPolicy) ? "partial" : "missing",
      [
        readinessPassed(readiness, "cancellation_policy")
          ? "Politica de cancelamento configurada."
          : "Politica de cancelamento pendente.",
        Array.isArray(policies.houseRules) && policies.houseRules.length > 0
          ? "Regras da casa configuradas."
          : "Regras da casa ausentes ou opcionais.",
      ],
      "Sem politica de cancelamento, o hospede nao tem regra comercial clara.",
      "Adicionar politica de cancelamento e revisar regras publicas.",
    ),
    requirement(
      "checkin_checkout",
      "Check-in e check-out",
      (readinessPassed(readiness, "checkin_time") && readinessPassed(readiness, "checkout_time")) ||
      (hasText(policies.checkInTime) && hasText(policies.checkOutTime))
        ? "complete"
        : hasText(property?.checkInTime) && hasText(property?.checkOutTime)
          ? "partial"
          : "missing",
      [
        `Check-in ${policies.checkInTime || property?.checkInTime || "nao informado"}.`,
        `Check-out ${policies.checkOutTime || property?.checkOutTime || "nao informado"}.`,
      ],
      "Horarios ausentes geram duvida para hospede e mensagens pre-stay.",
      "Definir horarios e instrucoes de check-in/check-out.",
    ),
    requirement(
      "payment",
      "Pagamento",
      paymentRequirementStatus,
      paymentsFinancialHealth
        ? paymentsFinancialHealth.evidence.slice(0, 5)
        : [
            payment.gatewayConnected ? "Gateway conectado." : "Gateway conectado nao detectado.",
            payment.manualConfigured ? "Metodo manual de pagamento configurado." : "Metodo manual de pagamento nao detectado.",
          ],
      paymentsFinancialHealth?.blockingIssues[0] ||
        paymentsFinancialHealth?.warnings[0] ||
        "Sem metodo de pagamento, a reserva direta pode depender de processo manual fora do fluxo.",
      paymentsFinancialHealth?.recommendations[0] ||
        "Configurar pagamento manual claro ou gateway antes de promover o motor.",
    ),
    requirement(
      "public_link",
      "Link publico",
      publicUrl ? "complete" : settings.linkIntegration?.widgetEnabled ? "partial" : "missing",
      [
        settings.linkIntegration?.slug ? "Slug configurado." : "Slug pendente.",
        settings.linkIntegration?.customDomain ? "Dominio customizado configurado." : "Dominio customizado nao configurado.",
      ],
      "Sem slug/link, o time nao consegue divulgar o motor de reservas.",
      "Definir slug publico e validar o link antes de campanha.",
    ),
    requirement(
      "images",
      "Fotos e galeria",
      gallery.length > 0 || activeRoomDisplays.some((room: any) => asArray(room.photos).length > 0)
        ? "complete"
        : "missing",
      [`${gallery.length} imagem(ns) de galeria lida(s).`],
      "Sem imagens, a conversao do motor tende a ser menor.",
      "Adicionar fotos de capa e das principais categorias.",
    ),
    requirement(
      "languages",
      "Idioma padrao",
      languages.some((language) => language.enabled && language.isDefault) ? "complete" : "missing",
      [
        languages.some((language) => language.enabled && language.isDefault)
          ? "Idioma padrao ativo."
          : "Idioma padrao nao confirmado.",
      ],
      "Sem idioma padrao, conteudo publico pode ficar inconsistente.",
      "Configurar idioma padrao e revisar conteudo publico.",
    ),
    requirement(
      "publication",
      "Publicacao",
      settings.publicationStatus === "published"
        ? "complete"
        : settings.publicationStatus === "ready_to_publish" || settings.previewEnabled
          ? "partial"
          : "missing",
      [
        `Status de publicacao: ${settings.publicationStatus}.`,
        settings.previewEnabled ? "Preview habilitado." : "Preview nao habilitado.",
        settings.publicationBlockedReason ? "Ha motivo de bloqueio de publicacao registrado." : "",
      ],
      "Motor nao publicado ainda nao vende diretamente em producao.",
      "Manter como proposta read-only ate liberacao/publicacao com aprovacao humana.",
    ),
  ];

  const weights: Record<string, number> = {
    property_profile: 8,
    public_content: 10,
    rooms_or_units: 12,
    room_types: 10,
    rate_coverage: 16,
    availability: 12,
    policies: 9,
    checkin_checkout: 7,
    payment: 8,
    public_link: 5,
    images: 4,
    languages: 3,
    publication: 6,
  };

  let weighted = 0;
  let weightTotal = 0;
  for (const item of requirements) {
    const score = statusScore(item.status);
    if (score === null) continue;
    const weight = weights[item.key] || 5;
    weighted += score * weight;
    weightTotal += weight;
  }
  const score = weightTotal > 0 ? clamp(weighted / weightTotal) : 0;

  const blockingIssues = unique([
    activeRooms.length === 0 ? "Sem quartos/unidades ativos para venda direta." : "",
    activeRoomTypes.length === 0 ? "Sem categorias ativas para exibir no motor." : "",
    roomInventoryHealth?.blockingIssues[0] || "",
    availabilityHealth?.blockingIssues[0] || "",
    availabilityHealth && availabilityHealth.coverage.next30Days === 0
      ? "Sem disponibilidade vendavel nos proximos 30 dias."
      : "",
    paymentsFinancialHealth?.checkoutReadiness.status === "not_ready"
      ? paymentsFinancialHealth.blockingIssues[0] || "Checkout direto nao esta pronto para pagamento."
      : "",
    rateCoverage && rateCoverage.status !== "unavailable" && rateCoverage.coverage.next30Days === 0
      ? "Sem cobertura de tarifas nos proximos 30 dias."
      : "",
    ...missingRequiredReadiness.map((item) => `${item.label} pendente.`),
  ]);
  const warnings = unique([
    rateCoverage && rateCoverage.status === "partially_configured"
      ? `Tarifas existem, mas a cobertura 90d esta em ${rateCoverage.coverage.next90Days}%.`
      : "",
    rateCoverage?.missingRanges?.[0]
      ? `Primeira lacuna de tarifa: ${rateCoverage.missingRanges[0].startDate} a ${rateCoverage.missingRanges[0].endDate}.`
      : "",
    ...(availabilityHealth?.warnings || []).slice(0, 3),
    ...(roomInventoryHealth?.warnings || []).slice(0, 3),
    ...(paymentsFinancialHealth?.warnings || []).slice(0, 3),
    settings.publicationStatus !== "published" ? "Booking Engine ainda nao esta publicado." : "",
    !publicUrl ? "Link publico/slug ainda nao esta definido." : "",
    gallery.length === 0 ? "Galeria publica sem imagens detectaveis." : "",
  ]);
  const goodSignals = unique([
    readiness?.ready ? "Readiness nativa da Booking Engine passou nos itens obrigatorios." : "",
    activeRooms.length > 0 ? `${activeRooms.length} unidade(s) ativa(s) para vender.` : "",
    roomInventoryHealth?.status === "healthy" ? "Inventario e housekeeping saudaveis para venda direta." : "",
    activeRoomTypes.length > 0 ? `${activeRoomTypes.length} categoria(s) ativa(s).` : "",
    rateCoverage?.status === "configured" ? "Tarifas cobrem a janela futura analisada." : "",
    availabilityHealth?.status === "healthy" ? "Disponibilidade vendavel consistente nos proximos 90 dias." : "",
    paymentsFinancialHealth?.checkoutReadiness.status === "ready"
      ? "Checkout direto pronto para receber pagamento."
      : paymentsFinancialHealth?.goodSignals[0] ||
        (payment.manualConfigured || payment.gatewayConnected ? "Pagamento configurado para reserva direta." : ""),
    publicUrl ? "Link publico/slug configurado." : "",
  ]);
  const missingData = requirements
    .filter((item) => item.status === "unavailable")
    .map((item) => item.key);
  const recommendations = unique([
    blockingIssues.length > 0 ? "Resolver bloqueios antes de promover venda direta." : "",
    ...requirements
      .filter((item) => item.status === "missing" || item.status === "partial")
      .map((item) => item.recommendation),
    rateCoverage && rateCoverage.status !== "configured" ? rateCoverage.recommendation : "",
    availabilityHealth && availabilityHealth.status !== "healthy" ? availabilityHealth.recommendations[0] : "",
    roomInventoryHealth && roomInventoryHealth.status !== "healthy" ? roomInventoryHealth.recommendations[0] : "",
    paymentsFinancialHealth && paymentsFinancialHealth.status !== "healthy" ? paymentsFinancialHealth.recommendations[0] : "",
  ]).slice(0, 10);

  const published = settings.publicationStatus === "published";
  const nativeReady = Boolean(readiness?.ready);
  const status: BookingEngineReadinessStatus =
    score >= 85 && blockingIssues.length === 0 && nativeReady && published
      ? "ready"
      : score >= 50 || nativeReady || goodSignals.length > 2
        ? "partially_ready"
        : "not_ready";

  const summary =
    status === "ready"
      ? "Booking Engine pronta para venda direta nesta leitura."
      : status === "partially_ready"
        ? "Booking Engine parcialmente pronta: ha configuracoes importantes, mas ainda existem pendencias antes de vender com seguranca."
        : "Booking Engine nao pronta: existem bloqueios ou configuracoes essenciais ausentes.";

  return {
    status,
    score,
    summary,
    publicStatus: {
      enabled: Boolean(settings.previewEnabled || settings.linkIntegration?.widgetEnabled || settings.publicationStatus !== "not_published"),
      published,
      publicationStatus: settings.publicationStatus,
      publicUrl,
      slug: settings.linkIntegration?.slug || null,
    },
    requirements,
    blockingIssues,
    warnings,
    goodSignals,
    missingData,
    recommendations,
    evidence: unique([
      readiness
        ? `Readiness nativa: ${readiness.passed}/${readiness.total} checks; obrigatorios pendentes ${missingRequiredReadiness.length}.`
        : "Readiness nativa indisponivel.",
      rateCoverage
        ? `Cobertura tarifaria: 30d ${rateCoverage.coverage.next30Days}%, 60d ${rateCoverage.coverage.next60Days}%, 90d ${rateCoverage.coverage.next90Days}%.`
        : "Cobertura tarifaria indisponivel.",
      availabilityHealth
        ? `Disponibilidade vendavel: 30d ${availabilityHealth.coverage.next30Days}%, 60d ${availabilityHealth.coverage.next60Days}%, 90d ${availabilityHealth.coverage.next90Days}%.`
        : "Disponibilidade vendavel dedicada indisponivel.",
      roomInventoryHealth
        ? `Inventario/housekeeping: ${roomInventoryHealth.status}; ${roomInventoryHealth.inventory.activeRoomsCount} unidade(s) ativa(s), ${roomInventoryHealth.housekeeping.openTasksCount} tarefa(s) aberta(s).`
        : "Inventario/housekeeping dedicado indisponivel.",
      paymentsFinancialHealth
        ? `Pagamentos/checkout: ${paymentsFinancialHealth.checkoutReadiness.status}; score ${paymentsFinancialHealth.checkoutReadiness.score}/100.`
        : "Pagamentos/checkout dedicado indisponivel.",
      `Publicacao: ${settings.publicationStatus}.`,
      publicUrl ? "Link publico derivado de slug/dominio seguro." : "Link publico nao configurado.",
      readinessItem(readiness, "payment_method")?.passed ? "Metodo de pagamento passou no readiness nativo." : "",
    ]),
  };
};
