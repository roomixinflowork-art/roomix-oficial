// Roomix product knowledge + guide layer.
//
// This module turns the agent backend from a thin "operational JSON" prompt
// into a system-aware GUIDE. It is the single source of truth for:
//   1) a concise description of Roomix's main areas/features and how to use them
//      (so the LLM can EXPLAIN features and walk a user through them),
//   2) a map from the screen/route the widget reports to a short human label +
//      the key things the user can do there (so answers are grounded in WHERE
//      the user is), and
//   3) a deterministic keyword-matched answer set so the GUIDE still helps when
//      the LLM is disabled/unavailable (no live LLM call required).
//
// It is read-only knowledge: nothing here triggers actions, touches the
// database, or exposes secrets / tenant data / internal-security details. It is
// intentionally compact (structured strings, not dumps) so it fits comfortably
// in the system prompt and keeps token cost low.

export type RoomixGuideLanguage = "pt-BR" | "en" | "es";

export const normalizeGuideLanguage = (value: string | undefined): RoomixGuideLanguage => {
  const normalized = String(value || "").trim().toLowerCase();
  if (normalized.startsWith("en")) return "en";
  if (normalized.startsWith("es")) return "es";
  return "pt-BR";
};

// --- Screen map -------------------------------------------------------------
// Keys are the `view` values the SaaS sends (src/App.tsx `View` union). We also
// accept a couple of common route fragments as fallbacks. Each entry is a short,
// plain-language description of the screen and the key things to do there.

type ScreenInfo = {
  label: Record<RoomixGuideLanguage, string>;
  whatYouCanDo: Record<RoomixGuideLanguage, string>;
};

const SCREEN_MAP: Record<string, ScreenInfo> = {
  dashboard: {
    label: { "pt-BR": "Painel (Dashboard)", en: "Dashboard", es: "Panel (Dashboard)" },
    whatYouCanDo: {
      "pt-BR": "visão geral da operação: ocupação, chegadas/saídas do dia, pendências e atalhos para reservas, tarifas e mensagens.",
      en: "operational overview: occupancy, today's arrivals/departures, pending items and shortcuts to reservations, rates and messages.",
      es: "visión general de la operación: ocupación, llegadas/salidas del día, pendientes y atajos a reservas, tarifas y mensajes.",
    },
  },
  map: {
    label: { "pt-BR": "Mapa de Reservas", en: "Reservation Map", es: "Mapa de Reservas" },
    whatYouCanDo: {
      "pt-BR": "ver o calendário visual de quartos x datas, identificar disponibilidade e conflitos, e abrir uma reserva para ver detalhes.",
      en: "see the visual rooms x dates calendar, spot availability and conflicts, and open a reservation to view details.",
      es: "ver el calendario visual de habitaciones x fechas, identificar disponibilidad y conflictos, y abrir una reserva.",
    },
  },
  list: {
    label: { "pt-BR": "Lista de Reservas", en: "Reservations List", es: "Lista de Reservas" },
    whatYouCanDo: {
      "pt-BR": "buscar e filtrar reservas, conferir status (confirmada, pendente, cancelada) e abrir uma reserva específica.",
      en: "search and filter reservations, check status (confirmed, pending, cancelled) and open a specific reservation.",
      es: "buscar y filtrar reservas, verificar estado (confirmada, pendiente, cancelada) y abrir una reserva.",
    },
  },
  analytics: {
    label: { "pt-BR": "Análises", en: "Analytics", es: "Analíticas" },
    whatYouCanDo: {
      "pt-BR": "acompanhar indicadores de ocupação, receita e desempenho ao longo do tempo.",
      en: "track occupancy, revenue and performance indicators over time.",
      es: "seguir indicadores de ocupación, ingresos y desempeño a lo largo del tiempo.",
    },
  },
  crm: {
    label: { "pt-BR": "CRM de Hóspedes", en: "Guest CRM", es: "CRM de Huéspedes" },
    whatYouCanDo: {
      "pt-BR": "consultar o histórico e os dados dos hóspedes para personalizar o atendimento.",
      en: "review guest history and profiles to personalize service.",
      es: "consultar el historial y los datos de los huéspedes para personalizar la atención.",
    },
  },
  inbox: {
    label: { "pt-BR": "Caixa de Mensagens", en: "Inbox", es: "Bandeja de Mensajes" },
    whatYouCanDo: {
      "pt-BR": "responder mensagens de hóspedes e canais em um só lugar.",
      en: "reply to guest and channel messages in one place.",
      es: "responder mensajes de huéspedes y canales en un solo lugar.",
    },
  },
  messages: {
    label: { "pt-BR": "Mensagens e Automações", en: "Messages & Automations", es: "Mensajes y Automatizaciones" },
    whatYouCanDo: {
      "pt-BR": "criar modelos de mensagem e automações (pré check-in, confirmação, pós-estadia) para o hóspede receber comunicações na hora certa.",
      en: "create message templates and automations (pre check-in, confirmation, post-stay) so guests get the right message at the right time.",
      es: "crear plantillas de mensajes y automatizaciones (pre check-in, confirmación, post-estadía).",
    },
  },
  housekeeping: {
    label: { "pt-BR": "Governança (Housekeeping)", en: "Housekeeping", es: "Limpieza (Housekeeping)" },
    whatYouCanDo: {
      "pt-BR": "ver e atualizar o status de limpeza dos quartos (limpo, sujo, manutenção, fora de operação) e organizar as tarefas da equipe.",
      en: "view and update room cleaning status (clean, dirty, maintenance, out of service) and organize the team's tasks.",
      es: "ver y actualizar el estado de limpieza de las habitaciones y organizar las tareas del equipo.",
    },
  },
  finance: {
    label: { "pt-BR": "Financeiro", en: "Finance", es: "Finanzas" },
    whatYouCanDo: {
      "pt-BR": "acompanhar pagamentos, cobranças e o status financeiro das reservas.",
      en: "track payments, charges and the financial status of reservations.",
      es: "seguir pagos, cobros y el estado financiero de las reservas.",
    },
  },
  inventory: {
    label: { "pt-BR": "Inventário (Quartos e Tipos)", en: "Inventory (Rooms & Types)", es: "Inventario (Habitaciones y Tipos)" },
    whatYouCanDo: {
      "pt-BR": "cadastrar tipos de quarto (room types), quartos/unidades, camas, ocupação e os canais associados ao inventário.",
      en: "set up room types, rooms/units, beds, occupancy and the channels associated with inventory.",
      es: "configurar tipos de habitación, habitaciones/unidades, camas, ocupación y los canales asociados.",
    },
  },
  rates: {
    label: { "pt-BR": "Tarifas", en: "Rates", es: "Tarifas" },
    whatYouCanDo: {
      "pt-BR": "definir preços por tipo de quarto e período, cobrir as próximas datas e evitar lacunas (datas sem tarifa não vendem).",
      en: "set prices per room type and period, cover upcoming dates and avoid gaps (dates without a rate cannot be sold).",
      es: "definir precios por tipo de habitación y período, cubrir las próximas fechas y evitar huecos (fechas sin tarifa no se venden).",
    },
  },
  integrations: {
    label: { "pt-BR": "Integrações / Channel Manager", en: "Integrations / Channel Manager", es: "Integraciones / Channel Manager" },
    whatYouCanDo: {
      "pt-BR": "conectar canais (OTAs como Booking.com, Airbnb), mapear tipos de quarto e tarifas para cada canal e acompanhar a sincronização de disponibilidade e preços.",
      en: "connect channels (OTAs like Booking.com, Airbnb), map room types and rates to each channel and follow availability/price sync.",
      es: "conectar canales (OTAs como Booking.com, Airbnb), mapear tipos de habitación y tarifas y seguir la sincronización.",
    },
  },
  automations: {
    label: { "pt-BR": "Automações", en: "Automations", es: "Automatizaciones" },
    whatYouCanDo: {
      "pt-BR": "configurar fluxos automáticos (mensagens, tarefas, lembretes) disparados por eventos da reserva.",
      en: "configure automatic flows (messages, tasks, reminders) triggered by reservation events.",
      es: "configurar flujos automáticos (mensajes, tareas, recordatorios) disparados por eventos de la reserva.",
    },
  },
  reports: {
    label: { "pt-BR": "Relatórios", en: "Reports", es: "Informes" },
    whatYouCanDo: {
      "pt-BR": "gerar e exportar relatórios operacionais e financeiros.",
      en: "generate and export operational and financial reports.",
      es: "generar y exportar informes operativos y financieros.",
    },
  },
  setup: {
    label: { "pt-BR": "Configuração da Propriedade", en: "Property Setup", es: "Configuración de la Propiedad" },
    whatYouCanDo: {
      "pt-BR": "ajustar dados da propriedade, políticas, e as configurações base necessárias para operar e vender.",
      en: "adjust property data, policies and the base settings needed to operate and sell.",
      es: "ajustar datos de la propiedad, políticas y la configuración base para operar y vender.",
    },
  },
  "booking-engine": {
    label: { "pt-BR": "Booking Engine (Venda Direta)", en: "Booking Engine (Direct Sales)", es: "Booking Engine (Venta Directa)" },
    whatYouCanDo: {
      "pt-BR": "preparar e publicar o motor de reservas do seu site: requer tipos de quarto, tarifas futuras, disponibilidade e pagamento configurados. É por onde o hóspede reserva direto, sem comissão de OTA.",
      en: "prepare and publish your website's booking engine: it needs room types, future rates, availability and payment set up. This is where guests book directly, with no OTA commission.",
      es: "preparar y publicar el motor de reservas de su sitio: requiere tipos de habitación, tarifas, disponibilidad y pago configurados. Es donde el huésped reserva directo, sin comisión de OTA.",
    },
  },
  "checkin-queue": {
    label: { "pt-BR": "Fila de Check-in / FNRH", en: "Check-in Queue / FNRH", es: "Cola de Check-in / FNRH" },
    whatYouCanDo: {
      "pt-BR": "gerenciar check-ins e a ficha de hóspede (FNRH): registro obrigatório de hóspedes para conformidade legal no Brasil.",
      en: "manage check-ins and the guest record (FNRH): the mandatory guest registration for legal compliance in Brazil.",
      es: "gestionar check-ins y la ficha de huésped (FNRH): registro obligatorio para conformidad legal en Brasil.",
    },
  },
  "full-reservation": {
    label: { "pt-BR": "Detalhe da Reserva", en: "Reservation Detail", es: "Detalle de la Reserva" },
    whatYouCanDo: {
      "pt-BR": "ver e gerenciar uma reserva específica: datas, hóspede, quarto, pagamento, mensagens e histórico.",
      en: "view and manage a specific reservation: dates, guest, room, payment, messages and history.",
      es: "ver y gestionar una reserva específica: fechas, huésped, habitación, pago, mensajes e historial.",
    },
  },
  "agent-center": {
    label: { "pt-BR": "Central de Agentes", en: "Agent Center", es: "Central de Agentes" },
    whatYouCanDo: {
      "pt-BR": "acompanhar diagnósticos dos agentes Roomix, recomendações e saúde das propriedades.",
      en: "follow Roomix agent diagnostics, recommendations and property health.",
      es: "seguir diagnósticos de los agentes Roomix, recomendaciones y salud de las propiedades.",
    },
  },
  "roomix-agents": {
    label: { "pt-BR": "Agentes Roomix", en: "Roomix Agents", es: "Agentes Roomix" },
    whatYouCanDo: {
      "pt-BR": "ver e acionar os agentes de IA da propriedade (em modo somente leitura/diagnóstico).",
      en: "view and trigger the property's AI agents (in read-only/diagnostic mode).",
      es: "ver y accionar los agentes de IA de la propiedad (en modo solo lectura/diagnóstico).",
    },
  },
  "platform-admin": {
    label: { "pt-BR": "Administração da Plataforma", en: "Platform Administration", es: "Administración de la Plataforma" },
    whatYouCanDo: {
      "pt-BR": "área administrativa da plataforma.",
      en: "platform administration area.",
      es: "área de administración de la plataforma.",
    },
  },
};

const ROUTE_FRAGMENT_ALIASES: Array<{ test: RegExp; view: string }> = [
  { test: /booking[-_]?engine|venda[-_]?direta/i, view: "booking-engine" },
  { test: /channel|integrac|integrat/i, view: "integrations" },
  { test: /\brate|tarifa/i, view: "rates" },
  { test: /invent|quarto|room/i, view: "inventory" },
  { test: /housekeep|limpeza|governanca/i, view: "housekeeping" },
  { test: /checkin|check-in|fnrh/i, view: "checkin-queue" },
  { test: /finance|financeiro|pagamento|payment/i, view: "finance" },
  { test: /message|mensagem|automac|automation/i, view: "messages" },
  { test: /\bmap\b|mapa/i, view: "map" },
  { test: /dashboard|painel/i, view: "dashboard" },
];

const resolveScreenKey = (view?: string, route?: string): string | null => {
  const normalizedView = String(view || "").trim().toLowerCase();
  if (normalizedView && SCREEN_MAP[normalizedView]) return normalizedView;
  const haystack = `${view || ""} ${route || ""}`;
  for (const alias of ROUTE_FRAGMENT_ALIASES) {
    if (alias.test.test(haystack) && SCREEN_MAP[alias.view]) return alias.view;
  }
  return null;
};

// Returns a one-line, language-aware description of the current screen, or null
// when the screen is unknown (so we never invent a screen the user isn't on).
export const describeScreenContext = (
  language: string | undefined,
  view?: string,
  route?: string,
): string | null => {
  const lang = normalizeGuideLanguage(language);
  const key = resolveScreenKey(view, route);
  if (!key) return null;
  const screen = SCREEN_MAP[key];
  const prefix =
    lang === "en" ? "Current screen" : lang === "es" ? "Pantalla actual" : "Tela atual";
  return `${prefix}: ${screen.label[lang]} — ${screen.whatYouCanDo[lang]}`;
};

// --- Feature knowledge ------------------------------------------------------
// A compact, structured map of Roomix's main areas. Kept terse on purpose so it
// fits the system prompt cheaply. Grounded in what the product actually does.

const FEATURE_KNOWLEDGE: Record<RoomixGuideLanguage, string> = {
  "pt-BR": [
    "CONHECIMENTO DO PRODUTO ROOMIX (use para explicar e guiar; nunca invente recursos que não estão aqui):",
    "- Reservas: Mapa de Reservas (calendário visual quartos x datas), Lista de Reservas e o Detalhe da Reserva. É onde se acompanha ocupação, status e conflitos.",
    "- Inventário: tipos de quarto (room types) e quartos/unidades, camas e ocupação. Tudo se apoia no inventário — sem ele não há tarifa nem disponibilidade.",
    "- Tarifas: preços por tipo de quarto e período. Datas sem tarifa não vendem; o ideal é manter cobertura para as próximas datas (ex.: 90 dias).",
    "- Disponibilidade: calendário do que está vendável; depende de inventário + tarifas + ausência de bloqueios/overbooking.",
    "- Channel Manager (Integrações): conecta canais/OTAs (Booking.com, Airbnb, etc.), mapeia tipos de quarto e tarifas para cada canal e sincroniza disponibilidade e preços para evitar overbooking.",
    "- Booking Engine (venda direta): motor de reservas do site do hotel, sem comissão de OTA. Para publicar precisa de tipos de quarto, tarifas futuras, disponibilidade e pagamento configurados.",
    "- Pagamentos/Checkout: métodos (Pix, cartão, etc.) e gateway para receber em reservas diretas; políticas de pagamento e cancelamento.",
    "- Mensagens e Automações: modelos de mensagem e fluxos automáticos (pré check-in, confirmação, pós-estadia) para falar com o hóspede na hora certa.",
    "- Governança (Housekeeping): status de limpeza dos quartos e tarefas da equipe.",
    "- Check-in / FNRH: fila de check-in e a Ficha Nacional de Registro de Hóspedes (obrigatória no Brasil).",
    "- Financeiro e Relatórios: pagamentos, cobranças e exportações operacionais/financeiras.",
    "- Configuração e Propriedades: dados da propriedade, políticas e ajustes base.",
    "FLUXO TÍPICO PARA VENDER: cadastrar inventário → definir tarifas → checar disponibilidade → conectar canais (Channel Manager) e/ou publicar a Booking Engine → configurar pagamento → ativar mensagens/automações.",
  ].join("\n"),
  en: [
    "ROOMIX PRODUCT KNOWLEDGE (use to explain and guide; never invent features not listed here):",
    "- Reservations: Reservation Map (visual rooms x dates calendar), Reservations List and the Reservation Detail. Where you track occupancy, status and conflicts.",
    "- Inventory: room types and rooms/units, beds and occupancy. Everything builds on inventory — no inventory means no rates or availability.",
    "- Rates: prices per room type and period. Dates without a rate cannot be sold; keep coverage for upcoming dates (e.g. 90 days).",
    "- Availability: the sellable calendar; depends on inventory + rates + no blocks/overbooking.",
    "- Channel Manager (Integrations): connects channels/OTAs (Booking.com, Airbnb, etc.), maps room types and rates per channel and syncs availability and prices to avoid overbooking.",
    "- Booking Engine (direct sales): the hotel website's booking engine, no OTA commission. Publishing requires room types, future rates, availability and payment configured.",
    "- Payments/Checkout: methods (Pix, card, etc.) and gateway to charge direct bookings; payment and cancellation policies.",
    "- Messages & Automations: message templates and automatic flows (pre check-in, confirmation, post-stay) to reach the guest at the right time.",
    "- Housekeeping: room cleaning status and team tasks.",
    "- Check-in / FNRH: check-in queue and the National Guest Registration record (mandatory in Brazil).",
    "- Finance & Reports: payments, charges and operational/financial exports.",
    "- Setup & Properties: property data, policies and base settings.",
    "TYPICAL SELLING FLOW: set up inventory → define rates → check availability → connect channels (Channel Manager) and/or publish the Booking Engine → configure payment → enable messages/automations.",
  ].join("\n"),
  es: [
    "CONOCIMIENTO DEL PRODUCTO ROOMIX (úsalo para explicar y guiar; nunca inventes funciones que no estén aquí):",
    "- Reservas: Mapa de Reservas (calendario visual habitaciones x fechas), Lista de Reservas y el Detalle de la Reserva.",
    "- Inventario: tipos de habitación y habitaciones/unidades, camas y ocupación. Todo se apoya en el inventario.",
    "- Tarifas: precios por tipo de habitación y período. Las fechas sin tarifa no se venden; mantén cobertura para las próximas fechas (ej.: 90 días).",
    "- Disponibilidad: el calendario vendible; depende de inventario + tarifas + ausencia de bloqueos/overbooking.",
    "- Channel Manager (Integraciones): conecta canales/OTAs (Booking.com, Airbnb, etc.), mapea tipos y tarifas por canal y sincroniza disponibilidad y precios.",
    "- Booking Engine (venta directa): motor de reservas del sitio del hotel, sin comisión de OTA. Para publicar requiere tipos de habitación, tarifas, disponibilidad y pago configurados.",
    "- Pagos/Checkout: métodos (Pix, tarjeta, etc.) y gateway para cobrar reservas directas; políticas de pago y cancelación.",
    "- Mensajes y Automatizaciones: plantillas y flujos automáticos (pre check-in, confirmación, post-estadía).",
    "- Housekeeping: estado de limpieza de las habitaciones y tareas del equipo.",
    "- Check-in / FNRH: cola de check-in y la ficha de registro de huéspedes (obligatoria en Brasil).",
    "- Finanzas e Informes: pagos, cobros y exportaciones operativas/financieras.",
    "- Configuración y Propiedades: datos de la propiedad, políticas y ajustes base.",
    "FLUJO TÍPICO PARA VENDER: configurar inventario → definir tarifas → revisar disponibilidad → conectar canales (Channel Manager) y/o publicar el Booking Engine → configurar pago → activar mensajes/automatizaciones.",
  ].join("\n"),
};

export const getRoomixFeatureKnowledge = (language: string | undefined): string =>
  FEATURE_KNOWLEDGE[normalizeGuideLanguage(language)];

// --- Guide persona ----------------------------------------------------------
// The warm, specific, actionable persona used for general/how-to questions.

const GUIDE_PERSONA: Record<RoomixGuideLanguage, string> = {
  "pt-BR": [
    "PERSONA — GUIA ROOMIX: você é um guia simpático e prático do Roomix que ajuda o usuário a USAR o sistema.",
    "Explique recursos em linguagem simples, dê passos numerados quando fizer sentido e seja específico (cite a tela e o caminho).",
    "Quando souber em qual tela o usuário está, conecte a resposta a ela ('nesta tela de X você pode...').",
    "Responda no idioma do usuário. Seja acolhedor e direto, sem jargão desnecessário.",
    "Você é somente leitura: explique COMO fazer, mas nunca afirme que executou ou alterou algo.",
    "Se não souber, diga com franqueza e sugira onde a pessoa encontra a informação no Roomix.",
  ].join("\n"),
  en: [
    "PERSONA — ROOMIX GUIDE: you are a friendly, practical Roomix guide who helps the user USE the system.",
    "Explain features in plain language, give numbered steps when it helps, and be specific (name the screen and the path).",
    "When you know which screen the user is on, connect the answer to it ('on this X screen you can...').",
    "Answer in the user's language. Be warm and direct, no needless jargon.",
    "You are read-only: explain HOW to do it, but never claim you executed or changed anything.",
    "If you don't know, say so honestly and suggest where in Roomix the person can find it.",
  ].join("\n"),
  es: [
    "PERSONA — GUÍA ROOMIX: eres un guía amable y práctico de Roomix que ayuda al usuario a USAR el sistema.",
    "Explica las funciones en lenguaje simple, da pasos numerados cuando ayude y sé específico (nombra la pantalla y el camino).",
    "Cuando sepas en qué pantalla está el usuario, conecta la respuesta a ella ('en esta pantalla de X puedes...').",
    "Responde en el idioma del usuario. Sé cercano y directo, sin jerga innecesaria.",
    "Eres solo lectura: explica CÓMO hacerlo, pero nunca afirmes que ejecutaste o cambiaste algo.",
    "Si no lo sabes, dilo con honestidad y sugiere dónde encontrarlo en Roomix.",
  ].join("\n"),
};

export const getRoomixGuidePersona = (language: string | undefined): string =>
  GUIDE_PERSONA[normalizeGuideLanguage(language)];

// --- Guide intent heuristic -------------------------------------------------
// Is this a general "explain / how do I / what can I do / where is / what is"
// question (GUIDE behavior) rather than a property-DATA/diagnostic request?
//
// IMPORTANT: this only detects the how-to/explain *shape*. The router pairs it
// with a DATA-intent guard (see agentRegistry.ts) so questions about occupancy,
// reservations, rates, billing, pending items or specific dates still reach the
// property ops analyst even when phrased as "how is my occupancy?".
const GUIDE_INTENT_PATTERN =
  /(\bcomo\b|\bhow\b|c[oó]mo|explica|explique|explain|o que (é|e|posso|faço|fazer|sao|são|significa)|what (is|are|can|do|does)|qu[eé] (es|son|puedo|hago|significa)|para que serve|para qu[eé] sirve|what.?s the point|tutorial|passo a passo|step by step|onde (fica|encontro|configuro|vejo|acho|esta|está)|where (is|do i|can i)|d[oó]nde (esta|está|puedo|configuro|encuentro)|me ajuda|help me|ajuda com|ayuda con|\bguia\b|\bguide\b|me ensina|teach me|como usar|how to use|how do i)/i;

export const looksLikeGuideQuestion = (message: string): boolean =>
  GUIDE_INTENT_PATTERN.test(String(message || ""));

// --- Deterministic fallback answers -----------------------------------------
// When the LLM is disabled or fails, the GUIDE still helps via keyword match
// against this curated set. Each topic returns a short answer + numbered steps,
// in the user's language. This keeps the guide useful with ZERO LLM/DB calls.

type GuideTopic = {
  // Keyword/synonym matcher for the user's message.
  test: RegExp;
  answer: Record<RoomixGuideLanguage, string>;
  steps: Record<RoomixGuideLanguage, string[]>;
};

const GUIDE_TOPICS: GuideTopic[] = [
  {
    test: /tarifa|\brate\b|\brates\b|pre[cç]o|precio|pricing/i,
    answer: {
      "pt-BR": "Tarifas são os preços por tipo de quarto e período. Datas sem tarifa não vendem, então mantenha cobertura para as próximas datas.",
      en: "Rates are the prices per room type and period. Dates without a rate cannot be sold, so keep coverage for upcoming dates.",
      es: "Las tarifas son los precios por tipo de habitación y período. Las fechas sin tarifa no se venden, así que mantén cobertura para las próximas fechas.",
    },
    steps: {
      "pt-BR": [
        "Abra a tela de Tarifas.",
        "Escolha o tipo de quarto e o período que quer precificar.",
        "Defina o preço e salve.",
        "Confira se não há datas futuras sem tarifa (lacunas não vendem).",
      ],
      en: [
        "Open the Rates screen.",
        "Pick the room type and the period to price.",
        "Set the price and save.",
        "Check there are no future dates without a rate (gaps don't sell).",
      ],
      es: [
        "Abre la pantalla de Tarifas.",
        "Elige el tipo de habitación y el período a precificar.",
        "Define el precio y guarda.",
        "Verifica que no haya fechas futuras sin tarifa (los huecos no venden).",
      ],
    },
  },
  {
    test: /channel|canal|canais|\bota\b|otas|booking\.com|airbnb|integrac|integrat/i,
    answer: {
      "pt-BR": "O Channel Manager (Integrações) conecta seus canais/OTAs e sincroniza disponibilidade e preços para evitar overbooking.",
      en: "The Channel Manager (Integrations) connects your channels/OTAs and syncs availability and prices to avoid overbooking.",
      es: "El Channel Manager (Integraciones) conecta tus canales/OTAs y sincroniza disponibilidad y precios para evitar overbooking.",
    },
    steps: {
      "pt-BR": [
        "Abra Integrações / Channel Manager.",
        "Conecte o canal desejado (ex.: Booking.com, Airbnb).",
        "Mapeie cada tipo de quarto e tarifa para o canal.",
        "Acompanhe a sincronização de disponibilidade e preços.",
      ],
      en: [
        "Open Integrations / Channel Manager.",
        "Connect the channel you want (e.g. Booking.com, Airbnb).",
        "Map each room type and rate to the channel.",
        "Follow the availability and price sync.",
      ],
      es: [
        "Abre Integraciones / Channel Manager.",
        "Conecta el canal deseado (ej.: Booking.com, Airbnb).",
        "Mapea cada tipo de habitación y tarifa al canal.",
        "Sigue la sincronización de disponibilidad y precios.",
      ],
    },
  },
  {
    test: /booking\s*engine|motor de reserva|venda direta|venta directa|direct (sales|booking)|site/i,
    answer: {
      "pt-BR": "A Booking Engine é o motor de reservas do seu site, sem comissão de OTA. Para publicar você precisa de inventário, tarifas futuras, disponibilidade e pagamento configurados.",
      en: "The Booking Engine is your website's booking engine, with no OTA commission. To publish it you need inventory, future rates, availability and payment configured.",
      es: "La Booking Engine es el motor de reservas de tu sitio, sin comisión de OTA. Para publicarla necesitas inventario, tarifas futuras, disponibilidad y pago configurados.",
    },
    steps: {
      "pt-BR": [
        "Garanta tipos de quarto cadastrados no Inventário.",
        "Defina tarifas para as datas futuras.",
        "Verifique a disponibilidade vendável.",
        "Configure o pagamento/checkout.",
        "Publique a Booking Engine na tela de venda direta.",
      ],
      en: [
        "Make sure room types exist in Inventory.",
        "Set rates for future dates.",
        "Check the sellable availability.",
        "Configure payment/checkout.",
        "Publish the Booking Engine on the direct-sales screen.",
      ],
      es: [
        "Asegura tipos de habitación en el Inventario.",
        "Define tarifas para las fechas futuras.",
        "Verifica la disponibilidad vendible.",
        "Configura el pago/checkout.",
        "Publica la Booking Engine en la pantalla de venta directa.",
      ],
    },
  },
  {
    test: /reserva|booking|calend[aá]rio|calendar|mapa|\bmap\b|ocupac|occupanc/i,
    answer: {
      "pt-BR": "As reservas aparecem no Mapa de Reservas (calendário quartos x datas) e na Lista de Reservas. Lá você acompanha ocupação, status e conflitos.",
      en: "Reservations live in the Reservation Map (rooms x dates calendar) and the Reservations List. There you track occupancy, status and conflicts.",
      es: "Las reservas están en el Mapa de Reservas (calendario habitaciones x fechas) y en la Lista de Reservas. Allí sigues ocupación, estado y conflictos.",
    },
    steps: {
      "pt-BR": [
        "Abra o Mapa de Reservas para a visão de calendário.",
        "Use a Lista de Reservas para buscar e filtrar por status.",
        "Clique numa reserva para abrir o Detalhe da Reserva.",
      ],
      en: [
        "Open the Reservation Map for the calendar view.",
        "Use the Reservations List to search and filter by status.",
        "Click a reservation to open the Reservation Detail.",
      ],
      es: [
        "Abre el Mapa de Reservas para la vista de calendario.",
        "Usa la Lista de Reservas para buscar y filtrar por estado.",
        "Haz clic en una reserva para abrir el Detalle de la Reserva.",
      ],
    },
  },
  {
    test: /fnrh|check-?in|ficha|registro de h[oó]sped|guest registration/i,
    answer: {
      "pt-BR": "A FNRH (Ficha Nacional de Registro de Hóspedes) é o registro obrigatório de hóspedes no Brasil. Ela é gerenciada na Fila de Check-in.",
      en: "The FNRH (National Guest Registration) is the mandatory guest record in Brazil. It is managed in the Check-in Queue.",
      es: "La FNRH (Ficha Nacional de Registro de Huéspedes) es el registro obligatorio de huéspedes en Brasil. Se gestiona en la Cola de Check-in.",
    },
    steps: {
      "pt-BR": [
        "Abra a Fila de Check-in / FNRH.",
        "Selecione o hóspede que está chegando.",
        "Preencha/valide os dados da ficha de hóspede.",
        "Conclua o check-in.",
      ],
      en: [
        "Open the Check-in Queue / FNRH.",
        "Select the arriving guest.",
        "Fill in/validate the guest record fields.",
        "Complete the check-in.",
      ],
      es: [
        "Abre la Cola de Check-in / FNRH.",
        "Selecciona al huésped que llega.",
        "Completa/valida los datos de la ficha de huésped.",
        "Concluye el check-in.",
      ],
    },
  },
  {
    test: /pagamento|payment|checkout|pix|cart[aã]o|tarjeta|gateway|cobran/i,
    answer: {
      "pt-BR": "Pagamentos cobrem os métodos (Pix, cartão, etc.) e o gateway para receber em reservas diretas, além das políticas de pagamento e cancelamento.",
      en: "Payments cover the methods (Pix, card, etc.) and the gateway to charge direct bookings, plus payment and cancellation policies.",
      es: "Los pagos cubren los métodos (Pix, tarjeta, etc.) y el gateway para cobrar reservas directas, además de las políticas de pago y cancelación.",
    },
    steps: {
      "pt-BR": [
        "Abra a área de Pagamentos/Financeiro.",
        "Configure o gateway e os métodos aceitos.",
        "Defina as políticas de pagamento e cancelamento.",
        "Teste um checkout para confirmar.",
      ],
      en: [
        "Open the Payments/Finance area.",
        "Configure the gateway and accepted methods.",
        "Set the payment and cancellation policies.",
        "Test a checkout to confirm.",
      ],
      es: [
        "Abre el área de Pagos/Finanzas.",
        "Configura el gateway y los métodos aceptados.",
        "Define las políticas de pago y cancelación.",
        "Prueba un checkout para confirmar.",
      ],
    },
  },
  {
    test: /mensagem|message|automac|automation|template|modelo|comunicac|communication/i,
    answer: {
      "pt-BR": "Em Mensagens e Automações você cria modelos e fluxos automáticos (pré check-in, confirmação, pós-estadia) para falar com o hóspede na hora certa.",
      en: "In Messages & Automations you create templates and automatic flows (pre check-in, confirmation, post-stay) to reach the guest at the right time.",
      es: "En Mensajes y Automatizaciones creas plantillas y flujos automáticos (pre check-in, confirmación, post-estadía) para hablar con el huésped en el momento justo.",
    },
    steps: {
      "pt-BR": [
        "Abra Mensagens e Automações.",
        "Crie um modelo de mensagem.",
        "Associe-o a um gatilho (ex.: pré check-in, confirmação, pós-estadia).",
        "Ative a automação.",
      ],
      en: [
        "Open Messages & Automations.",
        "Create a message template.",
        "Attach it to a trigger (e.g. pre check-in, confirmation, post-stay).",
        "Enable the automation.",
      ],
      es: [
        "Abre Mensajes y Automatizaciones.",
        "Crea una plantilla de mensaje.",
        "Asóciala a un disparador (ej.: pre check-in, confirmación, post-estadía).",
        "Activa la automatización.",
      ],
    },
  },
  {
    test: /invent[aá]rio|inventory|tipo de quarto|room type|quarto|habitac|unidade|\bbed\b|cama/i,
    answer: {
      "pt-BR": "O Inventário guarda os tipos de quarto, quartos/unidades, camas e ocupação. Tudo se apoia nele — sem inventário não há tarifa nem disponibilidade.",
      en: "Inventory holds your room types, rooms/units, beds and occupancy. Everything builds on it — no inventory means no rates or availability.",
      es: "El Inventario guarda los tipos de habitación, habitaciones/unidades, camas y ocupación. Todo se apoya en él — sin inventario no hay tarifa ni disponibilidad.",
    },
    steps: {
      "pt-BR": [
        "Abra o Inventário.",
        "Cadastre os tipos de quarto (room types).",
        "Adicione os quartos/unidades e as camas.",
        "Defina a ocupação e os canais associados.",
      ],
      en: [
        "Open Inventory.",
        "Create the room types.",
        "Add rooms/units and beds.",
        "Set the occupancy and associated channels.",
      ],
      es: [
        "Abre el Inventario.",
        "Crea los tipos de habitación.",
        "Agrega habitaciones/unidades y camas.",
        "Define la ocupación y los canales asociados.",
      ],
    },
  },
  {
    test: /housekeep|limpeza|governanca|governança|cleaning/i,
    answer: {
      "pt-BR": "Em Governança (Housekeeping) você acompanha o status de limpeza dos quartos e organiza as tarefas da equipe.",
      en: "In Housekeeping you track room cleaning status and organize the team's tasks.",
      es: "En Housekeeping sigues el estado de limpieza de las habitaciones y organizas las tareas del equipo.",
    },
    steps: {
      "pt-BR": [
        "Abra a tela de Governança (Housekeeping).",
        "Veja o status de cada quarto (limpo, sujo, manutenção, fora de operação).",
        "Atualize o status conforme a equipe trabalha.",
      ],
      en: [
        "Open the Housekeeping screen.",
        "See each room's status (clean, dirty, maintenance, out of service).",
        "Update the status as the team works.",
      ],
      es: [
        "Abre la pantalla de Housekeeping.",
        "Mira el estado de cada habitación (limpia, sucia, mantenimiento, fuera de servicio).",
        "Actualiza el estado mientras el equipo trabaja.",
      ],
    },
  },
];

// Returns a deterministic, language-aware guide answer (intro + numbered steps)
// for the best-matching topic, or null when nothing matches confidently. Used as
// the LLM-off fallback so the guide still helps without any LLM/DB call.
export const buildGuideFallbackAnswer = (
  message: string,
  language: string | undefined,
): { summary: string; steps: string[] } | null => {
  const lang = normalizeGuideLanguage(language);
  const text = String(message || "");
  const topic = GUIDE_TOPICS.find((entry) => entry.test.test(text));
  if (!topic) return null;
  return { summary: topic.answer[lang], steps: topic.steps[lang] };
};

// A short, friendly default when no topic matches — still guide-shaped and
// language-aware, pointing the user at what the guide can help with.
export const getGuideDefaultAnswer = (
  language: string | undefined,
): { summary: string; steps: string[] } => {
  const lang = normalizeGuideLanguage(language);
  if (lang === "en") {
    return {
      summary:
        "I'm your Roomix guide — I can explain how to use the system and walk you through the steps. Ask me, for example, how to publish rates, connect channels or turn on direct sales.",
      steps: [
        "Tell me which feature you want to use (rates, channels, booking engine, messages...).",
        "I'll explain what it does and the steps to get there.",
        "I'll point to the right screen so you can do it yourself.",
      ],
    };
  }
  if (lang === "es") {
    return {
      summary:
        "Soy tu guía de Roomix — puedo explicar cómo usar el sistema y guiarte paso a paso. Pregúntame, por ejemplo, cómo publicar tarifas, conectar canales o activar la venta directa.",
      steps: [
        "Dime qué función quieres usar (tarifas, canales, booking engine, mensajes...).",
        "Te explico qué hace y los pasos para llegar.",
        "Te indico la pantalla correcta para que lo hagas tú mismo.",
      ],
    };
  }
  return {
    summary:
      "Sou o seu guia do Roomix — posso explicar como usar o sistema e te guiar passo a passo. Pergunte, por exemplo, como publicar tarifas, conectar canais ou ativar a venda direta.",
    steps: [
      "Me diga qual recurso você quer usar (tarifas, canais, booking engine, mensagens...).",
      "Eu explico o que ele faz e o passo a passo para chegar lá.",
      "Eu aponto a tela certa para você fazer sozinho.",
    ],
  };
};
