import fs from "node:fs";
import path from "node:path";
import { ROOMIX_AGENT_PERMISSION_MATRIX, ROOMIX_AGENT_REGISTRY } from "./agentRegistry.ts";
import type { RoomixAgentToolName } from "./types.ts";

export type AgentModuleCoverageDepth = "none" | "basic" | "partial" | "good" | "complete";

export type AgentModuleCoverageItem = {
  module: string;
  label: string;
  exists: boolean;
  agentAware: boolean;
  readOnlyTool: boolean;
  tools: RoomixAgentToolName[];
  realData: boolean;
  coverage: AgentModuleCoverageDepth;
  tenantGuard: boolean;
  sanitized: boolean;
  tested: boolean;
  limitations: string[];
  nextToolNeeded: string;
  sourceEvidence: string[];
};

export type AgentModuleCoverageReport = {
  generatedAt: string;
  reportPath: string;
  summary: {
    totalModules: number;
    complete: number;
    good: number;
    partial: number;
    basic: number;
    none: number;
    withoutTool: number;
    withoutSmoke: number;
    incompleteAccessRisk: number;
  };
  modules: AgentModuleCoverageItem[];
};

type CoverageCatalogItem = Omit<AgentModuleCoverageItem, "exists" | "sourceEvidence"> & {
  detection: Array<{
    file: string;
    patterns: string[];
  }>;
  testPatterns: string[];
};

const REPORT_PATH = path.join("tmp", "agent-module-coverage-report.json");

const readText = (root: string, relativePath: string) => {
  const absolutePath = path.join(root, relativePath);
  if (!fs.existsSync(absolutePath)) return "";
  return fs.readFileSync(absolutePath, "utf8");
};

const containsAny = (body: string, patterns: string[]) =>
  patterns.some((pattern) => body.toLowerCase().includes(pattern.toLowerCase()));

const unique = (items: string[]) =>
  Array.from(new Set(items.map((item) => item.trim()).filter(Boolean)));

const allAgentTools = unique(
  Object.values(ROOMIX_AGENT_REGISTRY).flatMap((agent) => agent.allowedTools),
) as RoomixAgentToolName[];

const permissionMatrixText = JSON.stringify(ROOMIX_AGENT_PERMISSION_MATRIX);

const toolKnown = (toolName: RoomixAgentToolName) => allAgentTools.includes(toolName);

const toolHasTenantGuard = (toolName: RoomixAgentToolName) =>
  permissionMatrixText.includes(toolName) && toolName !== "getTenantIsolationReport";

const internalToolHasGuard = (toolName: RoomixAgentToolName) =>
  permissionMatrixText.includes(toolName) && permissionMatrixText.includes("superadmin_only");

const coverageCatalog: CoverageCatalogItem[] = [
  {
    module: "dashboard",
    label: "Dashboard",
    detection: [{ file: "src/App.tsx", patterns: ["dashboard"] }],
    agentAware: true,
    readOnlyTool: true,
    tools: ["getPropertyOverview", "getPropertyUsageScore"],
    realData: true,
    coverage: "basic",
    tenantGuard: true,
    sanitized: true,
    tested: true,
    testPatterns: ["agent-orchestrator-smoke", "getPropertyUsageScore"],
    limitations: ["Nao ha tool dedicada para KPIs visuais do dashboard; o agente usa overview e score operacional."],
    nextToolNeeded: "getDashboardKpiSnapshot",
  },
  {
    module: "properties",
    label: "Propriedades",
    detection: [
      { file: "server/db/inventoryRepository.ts", patterns: ["listProperties", "getProperty"] },
      { file: "src/App.tsx", patterns: ["propertyName", "properties"] },
    ],
    agentAware: true,
    readOnlyTool: true,
    tools: ["getPropertyOverview", "getPropertyConfigurationHealth"],
    realData: true,
    coverage: "good",
    tenantGuard: true,
    sanitized: true,
    tested: true,
    testPatterns: ["prop-qa-alpha", "PROPERTY_FORBIDDEN"],
    limitations: ["Nao lista historico completo de alteracoes da propriedade."],
    nextToolNeeded: "getPropertySettingsDrilldown",
  },
  {
    module: "accounts_organizations",
    label: "Contas/organizacoes",
    detection: [
      { file: "server/db/authRepository.ts", patterns: ["organizations", "organization_id"] },
      { file: "src/App.tsx", patterns: ["organization", "account"] },
    ],
    agentAware: true,
    readOnlyTool: true,
    tools: ["getPropertyOverview"],
    realData: true,
    coverage: "basic",
    tenantGuard: true,
    sanitized: true,
    tested: true,
    testPatterns: ["accountId", "AGENT_CONTEXT_SCOPE_MISMATCH"],
    limitations: ["A tool atual mostra conta vinculada a propriedade, mas nao analisa saude da conta inteira."],
    nextToolNeeded: "getAccountPortfolioOverview",
  },
  {
    module: "users_permissions",
    label: "Usuarios/permissoes",
    detection: [
      { file: "server/security.ts", patterns: ["permissionsForRole", "users:manage"] },
      { file: "server/db/authRepository.ts", patterns: ["user_property_access", "assertUserPropertyAccess"] },
    ],
    agentAware: true,
    readOnlyTool: true,
    tools: ["getPropertyUsersPermissionsHealth"],
    realData: true,
    coverage: "good",
    tenantGuard: true,
    sanitized: true,
    tested: true,
    testPatterns: ["agent-users-permissions-smoke", "getPropertyUsersPermissionsHealth"],
    limitations: ["A tool e read-only e mascarada; ainda nao faz drill-down de historico de alteracoes de permissoes."],
    nextToolNeeded: "getPropertyUsersPermissionAuditHistory",
  },
  {
    module: "rooms_units",
    label: "Quartos/unidades",
    detection: [
      { file: "server/db/inventoryRepository.ts", patterns: ["listRooms", "rooms"] },
      { file: "src/App.tsx", patterns: ["roomInventory", "Quartos"] },
    ],
    agentAware: true,
    readOnlyTool: true,
    tools: ["getRoomInventoryHealth", "getPropertyOverview", "getPropertyConfigurationHealth"],
    realData: true,
    coverage: "good",
    tenantGuard: true,
    sanitized: true,
    tested: true,
    testPatterns: ["agent-room-inventory-smoke", "getRoomInventoryHealth"],
    limitations: ["A tool e read-only e agrega riscos; nao altera status de unidade nem reproduz todo o mapa visual."],
    nextToolNeeded: "getRoomInventoryDrilldown",
  },
  {
    module: "room_types",
    label: "Room types",
    detection: [
      { file: "server/db/inventoryRepository.ts", patterns: ["listRoomTypes", "room_types"] },
      { file: "src/App.tsx", patterns: ["roomTypes", "Tipo de quarto"] },
    ],
    agentAware: true,
    readOnlyTool: true,
    tools: ["getRoomInventoryHealth", "getPropertyOverview", "getPropertyConfigurationHealth", "getRateCoverageHealth"],
    realData: true,
    coverage: "good",
    tenantGuard: true,
    sanitized: true,
    tested: true,
    testPatterns: ["agent-room-inventory-smoke", "getRoomInventoryHealth"],
    limitations: ["A tool identifica categorias sem unidade ativa, mas ainda nao calcula capacidade detalhada por categoria."],
    nextToolNeeded: "getRoomTypeCapacityHealth",
  },
  {
    module: "reservations",
    label: "Reservas",
    detection: [
      { file: "server/db/guestReservationRepository.ts", patterns: ["listReservations", "reservations"] },
      { file: "src/App.tsx", patterns: ["reservations", "Reservas"] },
    ],
    agentAware: true,
    readOnlyTool: true,
    tools: ["getReservationsHealth", "getPropertyOverview"],
    realData: true,
    coverage: "good",
    tenantGuard: true,
    sanitized: true,
    tested: true,
    testPatterns: ["getReservationsHealth", "sem hospede"],
    limitations: ["Nao analisa todos os detalhes de pagamento/operacionais por reserva individual."],
    nextToolNeeded: "getReservationDetailHealth",
  },
  {
    module: "guests",
    label: "Hospedes",
    detection: [
      { file: "server/db/guestReservationRepository.ts", patterns: ["listGuests", "guests"] },
      { file: "src/App.tsx", patterns: ["guests", "Hospede"] },
    ],
    agentAware: true,
    readOnlyTool: true,
    tools: ["getReservationsHealth", "getPropertyOverview"],
    realData: true,
    coverage: "partial",
    tenantGuard: true,
    sanitized: true,
    tested: true,
    testPatterns: ["guestInitials", "EMAIL_REDACTED"],
    limitations: ["PII e mascarada; o agente usa iniciais e contagens, sem perfil detalhado de hospede."],
    nextToolNeeded: "getGuestDataQualityHealth",
  },
  {
    module: "rates",
    label: "Tarifas",
    detection: [
      { file: "server/db/ratesRepository.ts", patterns: ["listRateTemplates", "rate_templates"] },
      { file: "src/App.tsx", patterns: ["rates", "Tarifas"] },
    ],
    agentAware: true,
    readOnlyTool: true,
    tools: ["getRateCoverageHealth", "getPropertyConfigurationHealth", "getPropertyUsageScore"],
    realData: true,
    coverage: "good",
    tenantGuard: true,
    sanitized: true,
    tested: true,
    testPatterns: ["agent-rate-coverage-smoke", "getRateCoverageHealth"],
    limitations: ["A cobertura diferencia lacunas, mas ainda nao audita plano tarifario, ocupacao dinamica e conflitos em detalhe."],
    nextToolNeeded: "getRatePlanDetailHealth",
  },
  {
    module: "reservation_calendar",
    label: "Calendario/mapa de reservas",
    detection: [
      { file: "src/App.tsx", patterns: ["mapRateCells", "RoomixCalendar", "mapa"] },
      { file: "server/db/ratesRepository.ts", patterns: ["getRateCalendar", "RateCalendarCell"] },
    ],
    agentAware: true,
    readOnlyTool: true,
    tools: ["getAvailabilityCoverageHealth", "getRateCoverageHealth", "getReservationsHealth"],
    realData: true,
    coverage: "good",
    tenantGuard: true,
    sanitized: true,
    tested: true,
    testPatterns: ["agent-availability-smoke", "getAvailabilityCoverageHealth"],
    limitations: ["A leitura reconstruiu calendario por inventario/reservas/tarifas, mas ainda nao reproduz todos os detalhes visuais do mapa de reservas."],
    nextToolNeeded: "getReservationMapVisualDrilldown",
  },
  {
    module: "availability",
    label: "Disponibilidade",
    detection: [
      { file: "server.ts", patterns: ["availabilityEndpoint", "roomixDirectAvailability"] },
      { file: "server/db/ratesRepository.ts", patterns: ["getRateCalendar", "stopSell"] },
    ],
    agentAware: true,
    readOnlyTool: true,
    tools: ["getAvailabilityCoverageHealth", "getRateCoverageHealth", "getPropertyConfigurationHealth"],
    realData: true,
    coverage: "good",
    tenantGuard: true,
    sanitized: true,
    tested: true,
    testPatterns: ["agent-availability-smoke", "getAvailabilityCoverageHealth"],
    limitations: ["Disponibilidade e inferida de unidades, reservas, rate calendar e stop sell; nao ha tabela propria de availability por canal."],
    nextToolNeeded: "getChannelAvailabilityHealth",
  },
  {
    module: "booking_engine",
    label: "Booking engine / Roomix Direct",
    detection: [
      { file: "server/db/bookingEngineRepository.ts", patterns: ["booking_engine", "getReadiness"] },
      { file: "src/components/BookingEngineAdminView.tsx", patterns: ["Roomix Direct", "booking engine"] },
      { file: "server.ts", patterns: ["roomix-direct", "availability"] },
    ],
    agentAware: true,
    readOnlyTool: true,
    tools: ["getBookingEngineReadinessHealth", "getPropertyConfigurationHealth", "getPropertyOverview"],
    realData: true,
    coverage: "good",
    tenantGuard: true,
    sanitized: true,
    tested: true,
    testPatterns: ["agent-booking-engine-smoke", "getBookingEngineReadinessHealth"],
    limitations: ["A tool diferencia configuracao, publicacao e cobertura de tarifas, mas ainda nao mede funil publico real ou conversao do preview."],
    nextToolNeeded: "getBookingEngineConversionFunnelHealth",
  },
  {
    module: "payments",
    label: "Pagamentos",
    detection: [
      { file: "server/db/paymentGatewayRepository.ts", patterns: ["listPayments", "listConnections"] },
      { file: "server.ts", patterns: ["payments/webhooks", "payment-gateways"] },
    ],
    agentAware: true,
    readOnlyTool: true,
    tools: ["getPaymentsFinancialHealth", "getPropertyOverview", "getPropertyConfigurationHealth", "getPropertyUsageScore"],
    realData: true,
    coverage: "good",
    tenantGuard: true,
    sanitized: true,
    tested: true,
    testPatterns: ["agent-payments-financial-smoke", "getPaymentsFinancialHealth", "hasAccessToken"],
    limitations: ["A tool analisa metodos, gateways e sinais de reservas sem expor credenciais, mas nao faz conciliacao contabil profunda."],
    nextToolNeeded: "getPaymentReconciliationHealth",
  },
  {
    module: "direct_booking_checkout",
    label: "Checkout direto / pagamento da Booking Engine",
    detection: [
      { file: "server/db/bookingEngineRepository.ts", patterns: ["payment settings", "gateway status", "payment policy"] },
      { file: "src/components/BookingEngineAdminView.tsx", patterns: ["Pix manual", "Transferencia bancaria", "Pagamentos"] },
      { file: "server/agents/paymentsFinancialHealth.ts", patterns: ["checkoutReadiness", "canAcceptDirectBookingPayment"] },
    ],
    agentAware: true,
    readOnlyTool: true,
    tools: ["getPaymentsFinancialHealth", "getBookingEngineReadinessHealth"],
    realData: true,
    coverage: "good",
    tenantGuard: true,
    sanitized: true,
    tested: true,
    testPatterns: ["agent-payments-financial-smoke", "checkoutReadiness", "getBookingEngineReadinessHealth"],
    limitations: ["Readiness diferencia gateway/metodos/politicas, mas nao executa cobranca real nem valida webhook ao vivo."],
    nextToolNeeded: "getDirectCheckoutConversionHealth",
  },
  {
    module: "finance",
    label: "Saude de pagamentos",
    detection: [
      { file: "server/security.ts", patterns: ["finance:read", "FINANCE"] },
      { file: "src/App.tsx", patterns: ["invoice", "financial"] },
    ],
    agentAware: true,
    readOnlyTool: true,
    tools: ["getPaymentsFinancialHealth", "getPropertyOverview"],
    realData: true,
    coverage: "partial",
    tenantGuard: true,
    sanitized: true,
    tested: true,
    testPatterns: ["agent-payments-financial-smoke", "getPaymentsFinancialHealth"],
    limitations: ["Ha leitura de pagamentos, politicas e reservas, mas ainda nao cobre repasses, ledger ou reconciliacao de pagamentos completa."],
    nextToolNeeded: "getPaymentReconciliationHealth",
  },
  {
    module: "messages_automations",
    label: "Mensagens/automações",
    detection: [
      { file: "server/db/communicationAutomationRepository.ts", patterns: ["listTemplates", "listAutomationRules"] },
      { file: "src/services/communicationAutomationService.ts", patterns: ["automation", "templates"] },
    ],
    agentAware: true,
    readOnlyTool: true,
    tools: ["getPropertyOverview", "getPropertyConfigurationHealth", "getPropertyUsageScore"],
    realData: true,
    coverage: "partial",
    tenantGuard: true,
    sanitized: true,
    tested: true,
    testPatterns: ["communication-automations-smoke", "messages_or_automations"],
    limitations: ["Nao analisa cobertura por evento/template, falhas detalhadas do outbox ou oportunidades por jornada."],
    nextToolNeeded: "getMessagingAutomationHealth",
  },
  {
    module: "checkin",
    label: "Check-in",
    detection: [
      { file: "src/App.tsx", patterns: ["check-in", "checkInTime"] },
      { file: "server/db/bookingEngineRepository.ts", patterns: ["checkin_time", "checkout_time"] },
    ],
    agentAware: true,
    readOnlyTool: true,
    tools: ["getPropertyConfigurationHealth", "getPropertyOverview"],
    realData: true,
    coverage: "basic",
    tenantGuard: true,
    sanitized: true,
    tested: false,
    testPatterns: ["checkin"],
    limitations: ["Analise usa horarios/readiness; nao ha tool dedicada para status de check-in digital por reserva."],
    nextToolNeeded: "getCheckinWorkflowHealth",
  },
  {
    module: "fnrh",
    label: "FNRH",
    detection: [
      { file: "server/fnrh/fnrhService.ts", patterns: ["FNRH", "listFNRHReservationStatuses"] },
      { file: "src/App.tsx", patterns: ["FNRH", "Cadastur"] },
    ],
    agentAware: true,
    readOnlyTool: true,
    tools: ["getFNRHComplianceStatus", "getPropertyConfigurationHealth"],
    realData: true,
    coverage: "good",
    tenantGuard: true,
    sanitized: true,
    tested: true,
    testPatterns: ["fnrh", "getFNRHComplianceStatus"],
    limitations: ["Nao envia FNRH real; leitura fica restrita a settings/status/logs sanitizados."],
    nextToolNeeded: "getFNRHReservationComplianceDrilldown",
  },
  {
    module: "channel_manager",
    label: "Channel manager",
    detection: [
      { file: "server/channelManagerClient.ts", patterns: ["channelManager", "Booking"] },
      { file: "server/channelManagerOutboxWorker.ts", patterns: ["outbox", "channel"] },
      { file: "src/services/romixChannelService.ts", patterns: ["RoomixChannel", "channel"] },
    ],
    agentAware: true,
    readOnlyTool: true,
    tools: ["getPropertyOverview", "getPropertyConfigurationHealth", "getPropertyUsageScore"],
    realData: true,
    coverage: "partial",
    tenantGuard: true,
    sanitized: true,
    tested: true,
    testPatterns: ["channel-manager", "channel_manager"],
    limitations: ["Nao ha tool dedicada para mapeamentos, credenciais sanitizadas, listings e sync por canal."],
    nextToolNeeded: "getChannelManagerHealth",
  },
  {
    module: "integrations",
    label: "Integrações",
    detection: [
      { file: "server/planGates.ts", patterns: ["INTEGRATION_FIELDS", "advanced"] },
      { file: "src/App.tsx", patterns: ["integrations", "Integra"] },
      { file: "server.ts", patterns: ["webhooks", "oauth"] },
    ],
    agentAware: true,
    readOnlyTool: true,
    tools: ["getPropertyOverview", "getPropertyConfigurationHealth", "getTenantIsolationReport"],
    realData: true,
    coverage: "partial",
    tenantGuard: true,
    sanitized: true,
    tested: true,
    testPatterns: ["integration", "webhook", "tenant isolation"],
    limitations: ["Integrações são vistas por sinais de channel/payment/FNRH; falta inventario unificado de integrações."],
    nextToolNeeded: "getIntegrationsHealth",
  },
  {
    module: "audit_logs",
    label: "Auditoria/logs",
    detection: [
      { file: "server/security.ts", patterns: ["recordAuditEvent", "auditEvents"] },
      { file: "server/agents/agentAuditRepository.ts", patterns: ["agent_audit_logs", "agent_tool_calls"] },
    ],
    agentAware: true,
    readOnlyTool: true,
    tools: ["getTenantIsolationReport"],
    realData: true,
    coverage: "partial",
    tenantGuard: true,
    sanitized: true,
    tested: true,
    testPatterns: ["agent_audit_logs", "audit log"],
    limitations: ["Agent Center lista runs/audits dos agentes, mas nao ha tool geral para auditar todos os logs operacionais."],
    nextToolNeeded: "getAuditLogCoverageReport",
  },
  {
    module: "property_settings",
    label: "Configurações da propriedade",
    detection: [
      { file: "server/db/inventoryRepository.ts", patterns: ["timezone", "check_in_time", "plan_tier"] },
      { file: "src/App.tsx", patterns: ["setup", "settings"] },
    ],
    agentAware: true,
    readOnlyTool: true,
    tools: ["getPropertyOverview", "getPropertyConfigurationHealth"],
    realData: true,
    coverage: "good",
    tenantGuard: true,
    sanitized: true,
    tested: true,
    testPatterns: ["getPropertyConfigurationHealth", "property_profile"],
    limitations: ["Ainda nao compara todas as abas de setup com regras completas de negocio."],
    nextToolNeeded: "getPropertySetupChecklistHealth",
  },
  {
    module: "plans_billing",
    label: "Planos/billing",
    detection: [
      { file: "server/planGates.ts", patterns: ["planTier", "PlanIncluded"] },
      { file: "src/App.tsx", patterns: ["plan", "billing"] },
    ],
    agentAware: true,
    readOnlyTool: true,
    tools: ["getPropertyOverview"],
    realData: true,
    coverage: "basic",
    tenantGuard: true,
    sanitized: true,
    tested: false,
    testPatterns: ["billing"],
    limitations: ["A leitura atual mostra plano/entitlements, mas nao analisa billing, cobrança ou upgrade."],
    nextToolNeeded: "getPlanAndBillingHealth",
  },
  {
    module: "agent_center",
    label: "Agent Center",
    detection: [
      { file: "src/components/RoomixAgentCenter.tsx", patterns: ["Agent Center", "Roomix interno"] },
      { file: "server.ts", patterns: ["/api/agents/center/summary", "/api/agents/center/runs"] },
    ],
    agentAware: true,
    readOnlyTool: true,
    tools: ["getTenantIsolationReport", "getPropertyOverview"],
    realData: true,
    coverage: "good",
    tenantGuard: true,
    sanitized: true,
    tested: true,
    testPatterns: ["agent-center-smoke", "SUPERADMIN_REQUIRED"],
    limitations: ["Ainda nao tinha matriz explicita de cobertura antes deste endpoint."],
    nextToolNeeded: "getAgentModuleCoverageReport",
  },
  {
    module: "agent_recommendations",
    label: "Recomendações dos agentes",
    detection: [
      { file: "server/agents/recommendationsRepository.ts", patterns: ["agent_recommendations", "upsertAgentRecommendation"] },
      { file: "src/components/RoomixAgentCenter.tsx", patterns: ["Recomendacoes", "recommendation"] },
    ],
    agentAware: true,
    readOnlyTool: true,
    tools: ["createFollowUpRecommendation", "getTenantIsolationReport"],
    realData: true,
    coverage: "good",
    tenantGuard: true,
    sanitized: true,
    tested: true,
    testPatterns: ["agent-recommendations-smoke", "dedup"],
    limitations: ["Escrita controlada so altera recomendacoes internas; ainda sem workflow de aprovacao para acoes externas."],
    nextToolNeeded: "getRecommendationOutcomeHealth",
  },
  {
    module: "security",
    label: "Segurança",
    detection: [
      { file: "server/agents/securityAudit.ts", patterns: ["TenantIsolationAuditReport", "overallRisk"] },
      { file: "scripts/agent-security-gate.ts", patterns: ["Roomix Agent Security Gate", "sensitive"] },
    ],
    agentAware: true,
    readOnlyTool: true,
    tools: ["getTenantIsolationReport"],
    realData: true,
    coverage: "good",
    tenantGuard: true,
    sanitized: true,
    tested: true,
    testPatterns: ["agent-security-smoke", "agent-security-gate"],
    limitations: ["Auditor e gate fazem leitura estática/conservadora; ainda ha achados inconclusivos que precisam de testes dedicados."],
    nextToolNeeded: "getRuntimeSecurityPosture",
  },
  {
    module: "housekeeping",
    label: "Housekeeping",
    detection: [
      { file: "server/db/housekeepingRepository.ts", patterns: ["housekeeping", "task"] },
      { file: "src/App.tsx", patterns: ["housekeeping", "camareira"] },
    ],
    agentAware: true,
    readOnlyTool: true,
    tools: ["getRoomInventoryHealth"],
    realData: true,
    coverage: "good",
    tenantGuard: true,
    sanitized: true,
    tested: true,
    testPatterns: ["agent-room-inventory-smoke", "getRoomInventoryHealth"],
    limitations: ["A tool le status e tarefas agregadas, mas nao executa/edita tarefas nem calcula SLA detalhado de limpeza."],
    nextToolNeeded: "getHousekeepingSlaHealth",
  },
  {
    module: "documents_invoices",
    label: "Documentos/faturas",
    detection: [
      { file: "src/App.tsx", patterns: ["invoice", "documents"] },
      { file: "server/security.ts", patterns: ["documents:read"] },
    ],
    agentAware: false,
    readOnlyTool: false,
    tools: [],
    realData: false,
    coverage: "none",
    tenantGuard: false,
    sanitized: false,
    tested: false,
    testPatterns: ["invoice"],
    limitations: ["Nao ha tool do agente para documentos/faturas; evitar leitura de documentos brutos sem sanitizacao dedicada."],
    nextToolNeeded: "getDocumentsInvoiceHealth",
  },
  {
    module: "commercial_requests",
    label: "Solicitações comerciais",
    detection: [
      { file: "server/db/commercialRequestsRepository.ts", patterns: ["commercial_requests", "CommercialRequest"] },
      { file: "server/security.ts", patterns: ["commercial:read"] },
    ],
    agentAware: false,
    readOnlyTool: false,
    tools: [],
    realData: false,
    coverage: "none",
    tenantGuard: false,
    sanitized: false,
    tested: true,
    testPatterns: ["commercial"],
    limitations: ["Modulo existe como store/permissao, mas ainda nao tem tool de leitura pelo agente."],
    nextToolNeeded: "getCommercialRequestsHealth",
  },
];

const buildEvidence = (root: string, item: CoverageCatalogItem) => {
  const evidence: string[] = [];
  for (const detector of item.detection) {
    const body = readText(root, detector.file);
    const matched = detector.patterns.filter((pattern) => body.toLowerCase().includes(pattern.toLowerCase()));
    if (matched.length > 0) {
      evidence.push(`${detector.file}: ${matched.slice(0, 4).join(", ")}`);
    }
  }
  return evidence;
};

const detectTests = (root: string, item: CoverageCatalogItem) => {
  const scriptsDir = path.join(root, "scripts");
  if (!fs.existsSync(scriptsDir)) return item.tested;
  const bodies = fs
    .readdirSync(scriptsDir)
    .filter((file) => file.endsWith(".ts") || file.endsWith(".mjs"))
    .map((file) => readText(root, path.join("scripts", file)))
    .join("\n");
  return item.tested || containsAny(bodies, item.testPatterns);
};

const normalizeItem = (root: string, item: CoverageCatalogItem): AgentModuleCoverageItem | null => {
  const sourceEvidence = buildEvidence(root, item);
  const exists = sourceEvidence.length > 0;
  if (!exists) return null;
  const readOnlyTool = item.tools.length > 0 && item.tools.every(toolKnown);
  const tenantGuard =
    item.tenantGuard ||
    item.tools.some((tool) => tool === "getTenantIsolationReport" ? internalToolHasGuard(tool) : toolHasTenantGuard(tool));
  return {
    module: item.module,
    label: item.label,
    exists,
    agentAware: item.agentAware,
    readOnlyTool,
    tools: item.tools.filter(toolKnown),
    realData: item.realData && readOnlyTool,
    coverage: item.coverage,
    tenantGuard,
    sanitized: item.sanitized,
    tested: detectTests(root, item),
    limitations: item.limitations,
    nextToolNeeded: item.nextToolNeeded,
    sourceEvidence,
  };
};

const summarize = (modules: AgentModuleCoverageItem[]): AgentModuleCoverageReport["summary"] => ({
  totalModules: modules.length,
  complete: modules.filter((item) => item.coverage === "complete").length,
  good: modules.filter((item) => item.coverage === "good").length,
  partial: modules.filter((item) => item.coverage === "partial").length,
  basic: modules.filter((item) => item.coverage === "basic").length,
  none: modules.filter((item) => item.coverage === "none").length,
  withoutTool: modules.filter((item) => !item.readOnlyTool).length,
  withoutSmoke: modules.filter((item) => !item.tested).length,
  incompleteAccessRisk: modules.filter((item) => !item.tenantGuard || !item.sanitized).length,
});

export const buildAgentModuleCoverageReport = (
  root = process.cwd(),
  options: { writeReport?: boolean } = {},
): AgentModuleCoverageReport => {
  const modules = coverageCatalog
    .map((item) => normalizeItem(root, item))
    .filter((item): item is AgentModuleCoverageItem => Boolean(item))
    .sort((a, b) => a.module.localeCompare(b.module));

  const report: AgentModuleCoverageReport = {
    generatedAt: new Date().toISOString(),
    reportPath: REPORT_PATH,
    summary: summarize(modules),
    modules,
  };

  const safeReport = report;
  if (options.writeReport) {
    const reportPath = path.join(root, REPORT_PATH);
    fs.mkdirSync(path.dirname(reportPath), { recursive: true });
    fs.writeFileSync(reportPath, `${JSON.stringify(safeReport, null, 2)}\n`, "utf8");
  }
  return safeReport;
};
