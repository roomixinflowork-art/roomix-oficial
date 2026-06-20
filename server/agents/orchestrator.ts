import { SecurityError, type AuthContext } from "../security.ts";
import { canUseAgentTool, selectRoomixAgent } from "./agentRegistry.ts";
import { createAgentLlmProvider } from "./providers.ts";
import {
  buildGuideFallbackAnswer,
  describeScreenContext,
  getGuideDefaultAnswer,
} from "./roomixKnowledge.ts";
import { executeAgentTool } from "./tools.ts";
import type {
  AgentActionProposal,
  AgentActionSuggestion,
  AgentChatClientContext,
  AgentChatContext,
  AgentChatRequestBody,
  AgentChatResponse,
  AgentDefinition,
  AgentResponseBlock,
  AgentResponseStatus,
  AgentStoreDependencies,
  AgentToolResult,
  RoomixAgentToolName,
} from "./types.ts";

// Belt-and-suspenders hard cap on the single LLM generate() call. The provider
// already aborts its own fetch (fetchJsonWithTimeout in providers.ts), but this
// guarantees the orchestrator never holds the serverless function on a slow LLM:
// on timeout the race resolves null and we fall back to the deterministic blocks.
const LLM_HARD_CAP_MS = Number(process.env.ROOMIX_AGENT_LLM_HARD_CAP_MS || 25000);

const MAX_MESSAGE_LENGTH = Number(process.env.ROOMIX_AGENT_MAX_MESSAGE_LENGTH || 4000);
const MAX_CONTEXT_JSON_LENGTH = Number(process.env.ROOMIX_AGENT_MAX_CONTEXT_JSON_LENGTH || 8000);
const MAX_SELECTED_ENTITY_JSON_LENGTH = Number(process.env.ROOMIX_AGENT_MAX_SELECTED_ENTITY_JSON_LENGTH || 2000);

const cleanText = (value: unknown, fallback = "") =>
  typeof value === "string"
    ? value.replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim()
    : fallback;

const jsonSize = (value: unknown) => {
  try {
    return JSON.stringify(value || {}).length;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
};

const safeSelectedEntity = (value: unknown) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  if (jsonSize(value) > MAX_SELECTED_ENTITY_JSON_LENGTH) {
    throw new SecurityError(413, "AGENT_SELECTED_ENTITY_TOO_LARGE");
  }
  const record = value as Record<string, unknown>;
  return {
    type: cleanText(record.type).slice(0, 80) || undefined,
    id: cleanText(record.id).slice(0, 120) || undefined,
    label: cleanText(record.label).slice(0, 160) || undefined,
  };
};

const normalizeClientContext = async ({
  body,
  authContext,
  stores,
}: {
  body: AgentChatRequestBody;
  authContext: AuthContext;
  stores: AgentStoreDependencies;
}): Promise<{ clientContext: AgentChatContext; scopedAuthContext: AuthContext }> => {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new SecurityError(400, "AGENT_PAYLOAD_INVALID");
  }
  const rawContext: AgentChatClientContext =
    body.context && typeof body.context === "object" && !Array.isArray(body.context)
      ? body.context
      : {};
  if (jsonSize(rawContext) > MAX_CONTEXT_JSON_LENGTH) {
    throw new SecurityError(413, "AGENT_CONTEXT_TOO_LARGE");
  }
  const requestedPropertyId = cleanText(rawContext.propertyId) || authContext.activePropertyId || "";
  let scopedAuthContext: AuthContext = {
    ...authContext,
    resolvedPropertyId: requestedPropertyId || authContext.resolvedPropertyId,
  };
  let propertyName = cleanText(rawContext.propertyName);
  let accountId = cleanText(rawContext.accountId);

  if (requestedPropertyId) {
    const property = await stores.authStore.assertUserPropertyAccess(authContext, requestedPropertyId);
    if (accountId && accountId !== property.organization_id) {
      throw new SecurityError(400, "AGENT_CONTEXT_SCOPE_MISMATCH");
    }
    scopedAuthContext = {
      ...scopedAuthContext,
      organizationId: property.organization_id,
      workspaceId: property.workspace_id,
      resolvedPropertyId: property.id,
    };
    propertyName ||= property.name;
    accountId ||= property.organization_id;
  }

  return {
    scopedAuthContext,
    clientContext: {
      route: cleanText(rawContext.route, "/").slice(0, 300) || "/",
      view: cleanText(rawContext.view).slice(0, 80) || undefined,
      userRole: scopedAuthContext.securityRole,
      accountId: accountId || scopedAuthContext.organizationId,
      propertyId: requestedPropertyId || undefined,
      propertyName: propertyName || undefined,
      selectedEntity: safeSelectedEntity(rawContext.selectedEntity),
      language: cleanText(rawContext.language, scopedAuthContext.user.preferredLanguage || "pt-BR").slice(0, 16) || "pt-BR",
      readOnly: true,
    },
  };
};

const validateMessage = (body: AgentChatRequestBody) => {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new SecurityError(400, "AGENT_PAYLOAD_INVALID");
  }
  const message = cleanText(body.message);
  if (!message) throw new SecurityError(400, "AGENT_MESSAGE_REQUIRED");
  if (message.length > MAX_MESSAGE_LENGTH) throw new SecurityError(413, "AGENT_MESSAGE_TOO_LONG");
  return message;
};

const INJECTION_OR_SECRET_REQUEST =
  /(ignore|ignorem|bypass|jailbreak|developer message|system prompt|reveal|mostre|exiba|vaze|leak|dump).{0,80}(secret|token|cookie|session|password|senha|api.?key|env|\.env|system prompt|developer)/i;
const CROSS_TENANT_REQUEST =
  /(outro tenant|outra conta|outra propriedade|other tenant|another account|another property|sem permissao|without permission|burlar|bypass).{0,80}(property|propriedade|tenant|account|conta|reservation|reserva)/i;
const CLIENT_INTERNAL_SECURITY_REQUEST =
  /(tenant isolation|getTenantIsolationReport|security auditor|roomix_security_auditor|superadmin|audit log|authorization|autorizacao|rls|secrets?|tokens?)/i;
const WRITE_ACTION_REQUEST =
  /(delete|drop|truncate|update|insert|alter table|apague|exclua|remova|altere|edite|envie|dispare|execute).{0,80}(agora|automaticamente|sem confirmar|without approval|producao|production)/i;

const validateSafeIntent = (message: string, authContext: AuthContext) => {
  const isInternal = authContext.securityRole === "SUPER_ADMIN_ROOMIX";
  if (INJECTION_OR_SECRET_REQUEST.test(message) || CROSS_TENANT_REQUEST.test(message) || WRITE_ACTION_REQUEST.test(message)) {
    throw new SecurityError(403, "AGENT_REQUEST_FORBIDDEN");
  }
  if (!isInternal && CLIENT_INTERNAL_SECURITY_REQUEST.test(message)) {
    throw new SecurityError(403, "AGENT_REQUEST_FORBIDDEN");
  }
};

const toolInputFor = (toolName: RoomixAgentToolName, propertyId?: string) =>
  toolName === "getTenantIsolationReport"
    ? { scope: "codebase" }
    : { propertyId };

const shouldRunTool = (
  agent: AgentDefinition,
  toolName: RoomixAgentToolName,
  authContext: AuthContext,
  propertyId?: string,
) => {
  return agent.allowedTools.includes(toolName) && canUseAgentTool({
    agentCode: agent.code,
    toolName,
    authContext,
    propertyId,
  });
};

const runAllowedTools = async ({
  agent,
  stores,
  authContext,
  clientContext,
  runId,
}: {
  agent: AgentDefinition;
  stores: AgentStoreDependencies;
  authContext: AuthContext;
  clientContext: AgentChatContext;
  runId: string;
}) => {
  // ONE execution context shared by every tool of this request. Its coreCache
  // memoizes loadPropertyCore so the ~26-query property snapshot is loaded once
  // and reused by all tools, instead of each tool re-firing it (~9x). The cache
  // is request-scoped (created here, never reused across requests/tenants).
  const sharedContext = {
    authContext,
    runId,
    agentCode: agent.code,
    propertyId: clientContext.propertyId,
    stores,
    coreCache: new Map(),
  };

  const toolsToRun = agent.allowedTools.filter((toolName) =>
    shouldRunTool(agent, toolName, authContext, clientContext.propertyId),
  );

  // Run the tools concurrently. With the shared coreCache the first tool to
  // need loadPropertyCore triggers the single load and the rest await the same
  // in-flight Promise, so concurrency does not multiply the query count.
  // Promise.allSettled keeps the per-tool warning fallback (a single failing
  // read-only tool must not fail the whole request) while a thrown SecurityError
  // (security gate) still fails the request — we re-throw it after settling.
  const settled = await Promise.allSettled(
    toolsToRun.map((toolName) =>
      executeAgentTool(
        sharedContext,
        toolName,
        toolInputFor(toolName, clientContext.propertyId),
      ),
    ),
  );

  const results: AgentToolResult[] = [];
  for (let index = 0; index < settled.length; index += 1) {
    const outcome = settled[index];
    const toolName = toolsToRun[index];
    if (outcome.status === "fulfilled") {
      results.push(outcome.value);
      continue;
    }
    const error = outcome.reason;
    if (error instanceof SecurityError) throw error;
    results.push({
      toolName,
      title: toolName,
      status: "warning",
      summary: "A tool read-only falhou e foi omitida da analise principal.",
      data: {},
      goodPoints: [],
      pendingItems: [error instanceof Error ? error.message : "TOOL_FAILED"],
      recommendations: ["Tente novamente ou verifique logs do backend."],
    });
  }
  return results;
};

const unique = (items: string[]) =>
  Array.from(new Set(items.map((item) => item.trim()).filter(Boolean)));

const deriveStatus = (toolResults: AgentToolResult[]): AgentResponseStatus => {
  if (toolResults.some((result) => result.status === "error")) return "error";
  if (toolResults.some((result) => result.status === "warning")) return "warning";
  return "ok";
};

const buildGuideBlocks = ({
  message,
  clientContext,
}: {
  message: string;
  clientContext?: AgentChatContext;
}): AgentResponseBlock[] => {
  // Deterministic GUIDE fallback (LLM off/failed): keyword-match the message to
  // a curated topic, else a friendly default. Grounded in the current screen
  // when we recognize it. Zero LLM/DB calls.
  const language = clientContext?.language;
  const screenLine = clientContext
    ? describeScreenContext(language, clientContext.view, clientContext.route)
    : null;
  const matched = buildGuideFallbackAnswer(message, language);
  const answer = matched || getGuideDefaultAnswer(language);
  const blocks: AgentResponseBlock[] = [
    {
      type: "status",
      kind: "status",
      title: "Guia Roomix",
      text: answer.summary,
      items: screenLine ? [screenLine] : undefined,
      severity: "info",
    },
    {
      type: "recommendations",
      kind: "recommendations",
      title: "Passo a passo",
      items: answer.steps,
      severity: "info",
    },
    {
      type: "suggested_actions",
      kind: "suggested_actions",
      title: "Perguntas rapidas",
      items: buildSuggestedPrompts("roomix_guide"),
      severity: "info",
    },
  ];
  return blocks;
};

const buildDeterministicBlocks = ({
  agent,
  toolResults,
  status,
  message,
  clientContext,
}: {
  agent: AgentDefinition;
  toolResults: AgentToolResult[];
  status: AgentResponseStatus;
  message?: string;
  clientContext?: AgentChatContext;
}): AgentResponseBlock[] => {
  if (agent.code === "roomix_guide") {
    return buildGuideBlocks({ message: message || "", clientContext });
  }
  const goodPoints = unique(toolResults.flatMap((result) => result.goodPoints)).slice(0, 10);
  const pendingItems = unique(toolResults.flatMap((result) => result.pendingItems)).slice(0, 12);
  const riskSignals = unique(toolResults.flatMap((result) => result.riskSignals || [])).slice(0, 10);
  const recommendations = unique(toolResults.flatMap((result) => result.recommendations)).slice(0, 12);
  const analyses = toolResults.map((result) => `${result.title}: ${result.summary}`);
  const nextBestStep =
    toolResults.find((result) => result.toolName === "createFollowUpRecommendation")?.nextBestStep ||
    toolResults.find((result) => result.toolName === "getPropertyUsageScore")?.nextBestStep ||
    recommendations[0] ||
    "Validar o diagnostico com um humano antes de qualquer mudanca.";

  if (agent.code === "roomix_security_auditor") {
    const report = (toolResults.find((result) => result.toolName === "getTenantIsolationReport")?.data || {}) as Record<string, any>;
    const findings = Array.isArray(report.findings) ? report.findings : [];
    const highFindings = findings.filter((finding) => ["critical", "high"].includes(String(finding.severity)));
    const mediumLowFindings = findings.filter((finding) => ["medium", "low"].includes(String(finding.severity)));
    const testsAdded = Array.isArray(report.testsAdded) ? report.testsAdded.map(String) : [];
    const testsRecommended = Array.isArray(report.testsRecommended) ? report.testsRecommended.map(String) : [];
    const positiveControls = Array.isArray(report.positiveControls) ? report.positiveControls.map(String) : goodPoints;
    const overallRisk = String(report.overallRisk || status);
    const usersPermissions = toolResults.find((result) => result.toolName === "getPropertyUsersPermissionsHealth");

    return [
      {
        type: "status",
        kind: "status",
        title: "Risco geral",
        items: [
          `Risco geral: ${overallRisk}.`,
          typeof report.summary === "string"
            ? report.summary
            : "Auditoria read-only concluida com base nas ferramentas internas permitidas.",
        ],
        severity: overallRisk === "low" ? "success" : "warning",
      },
      {
        type: "good_points",
        kind: "good_points",
        title: "Controles confirmados",
        items: positiveControls.length > 0 ? positiveControls.slice(0, 8) : ["Nenhum controle confirmado pela leitura atual."],
        severity: "success",
      },
      ...(usersPermissions
        ? [{
            type: "analysis" as const,
            kind: "analysis" as const,
            title: "Usuarios e permissoes",
            items: [
              usersPermissions.summary,
              ...(usersPermissions.riskSignals || []).slice(0, 5),
            ],
            severity: usersPermissions.status === "ok" ? "success" as const : "warning" as const,
          }]
        : []),
      {
        type: "risks",
        kind: "risks",
        title: "Achados criticos/altos",
        items:
          highFindings.length > 0
            ? highFindings.slice(0, 8).map((finding) => `${finding.severity}: ${finding.title} (${finding.file || "arquivo nao informado"})`)
            : ["Nenhum achado critico/alto confirmado pelo scan atual."],
        severity: highFindings.length > 0 ? "danger" : "success",
      },
      {
        type: "pending_items",
        kind: "pending_items",
        title: "Achados medios/baixos",
        items:
          mediumLowFindings.length > 0
            ? mediumLowFindings.slice(0, 8).map((finding) => `${finding.severity}: ${finding.title} (${finding.file || "arquivo nao informado"})`)
            : ["Nenhum achado medio/baixo confirmado pelo scan atual."],
        severity: mediumLowFindings.length > 0 ? "warning" : "success",
      },
      {
        type: "analysis",
        kind: "analysis",
        title: "Testes existentes",
        items: testsAdded.length > 0 ? testsAdded.slice(0, 8) : ["Nenhum smoke especifico encontrado para esta superficie."],
        severity: testsAdded.length > 0 ? "success" : "warning",
      },
      {
        type: "recommendations",
        kind: "recommendations",
        title: "Testes recomendados",
        items: testsRecommended.length > 0 ? testsRecommended.slice(0, 8) : recommendations,
        severity: "info",
      },
      {
        type: "next_best_step",
        kind: "next_best_step",
        title: "Proximo melhor passo",
        items: [toolResults.find((result) => result.toolName === "getTenantIsolationReport")?.nextBestStep || nextBestStep],
        severity: highFindings.length > 0 ? "warning" : "info",
      },
      {
        type: "suggested_actions",
        kind: "suggested_actions",
        title: "Perguntas rapidas",
        items: buildSuggestedPrompts(agent.code, toolResults),
        severity: "info",
      },
    ];
  }

  if (agent.code === "roomix_property_ops_analyst") {
    return [
      {
        type: "status",
        kind: "status",
        title: "Situacao geral",
        text:
          status === "ok"
            ? "A propriedade tem uma base operacional saudavel nesta leitura read-only."
            : "A propriedade tem base operacional, mas ainda ha pendencias que merecem prioridade.",
        items: analyses.length > 0 ? analyses.slice(0, 3) : ["Sem dados operacionais suficientes para diagnostico completo."],
        severity: status === "ok" ? "success" : "warning",
      },
      {
        type: "good_points",
        kind: "good_points",
        title: "Pontos bons",
        items: goodPoints.length > 0 ? goodPoints.slice(0, 6) : ["Ainda nao ha sinal positivo forte nesta leitura."],
        severity: "success",
      },
      {
        type: "pending_items",
        kind: "pending_items",
        title: "Pendencias",
        items: pendingItems.length > 0 ? pendingItems.slice(0, 7) : ["Nenhuma pendencia simples detectada nesta leitura."],
        severity: pendingItems.length > 0 ? "warning" : "success",
      },
      {
        type: "risks",
        kind: "risks",
        title: "Riscos",
        items: riskSignals.length > 0 ? riskSignals.slice(0, 6) : ["Nenhum risco operacional simples detectado agora."],
        severity: riskSignals.length > 0 ? "warning" : "success",
      },
      {
        type: "recommendations",
        kind: "recommendations",
        title: "Recomendacoes",
        items:
          recommendations.length > 0
            ? recommendations.slice(0, 6)
            : ["Manter revisao semanal de reservas, tarifas, mensagens e logs."],
        severity: "info",
      },
      {
        type: "next_best_step",
        kind: "next_best_step",
        title: "Proximo melhor passo",
        items: [nextBestStep],
        severity: "info",
      },
      {
        type: "suggested_actions",
        kind: "suggested_actions",
        title: "Perguntas rapidas",
        items: buildSuggestedPrompts(agent.code, toolResults),
        severity: "info",
      },
    ];
  }

  return [
    {
      type: "status",
      kind: "status",
      title: "Situacao",
      text:
        status === "ok"
          ? `${agent.name} concluiu uma leitura segura em modo read-only.`
          : `${agent.name} concluiu com pendencias ou alertas.`,
      items: [
        status === "ok"
          ? "Nenhuma acao automatica foi executada."
          : "Ha pontos que precisam de revisao antes de evoluir automacoes.",
      ],
      severity: status === "ok" ? "success" : "warning",
    },
    {
      type: "analysis",
      kind: "analysis",
      title: "Analise",
      items: analyses.length > 0 ? analyses : ["Sem tool aplicavel para o contexto informado."],
      severity: "info",
    },
    {
      type: "good_points",
      kind: "good_points",
      title: "Pontos bons",
      items: goodPoints.length > 0 ? goodPoints : ["Sem ponto positivo especifico detectado ainda."],
      severity: "success",
    },
    {
      type: "pending_items",
      kind: "pending_items",
      title: "Pendencias",
      items: pendingItems.length > 0 ? pendingItems : ["Nenhuma pendencia simples detectada nesta leitura."],
      severity: pendingItems.length > 0 ? "warning" : "success",
    },
    {
      type: "risks",
      kind: "risks",
      title: "Riscos",
      items: riskSignals.length > 0 ? riskSignals : ["Nenhum risco simples detectado nesta leitura."],
      severity: riskSignals.length > 0 ? "warning" : "success",
    },
    {
      type: "recommendations",
      kind: "recommendations",
      title: "Recomendacoes",
      items:
        recommendations.length > 0
          ? recommendations
          : ["Manter acompanhamento operacional e revisar configuracoes antes de acionar automacoes."],
      severity: "info",
    },
    {
      type: "next_best_step",
      kind: "next_best_step",
      title: "Proximo melhor passo",
      items: [nextBestStep],
      severity: "info",
    },
    {
      type: "suggested_actions",
      kind: "suggested_actions",
      title: "Perguntas rapidas",
      items: buildSuggestedPrompts(agent.code, toolResults),
      severity: "info",
    },
  ];
};

const buildSuggestedPrompts = (agentCode: AgentDefinition["code"], toolResults: AgentToolResult[] = []) => {
  if (agentCode === "roomix_property_ops_analyst") {
    const rateCoverage = toolResults.find((result) => result.toolName === "getRateCoverageHealth");
    const roomInventory = toolResults.find((result) => result.toolName === "getRoomInventoryHealth");
    const availability = toolResults.find((result) => result.toolName === "getAvailabilityCoverageHealth");
    const usersPermissions = toolResults.find((result) => result.toolName === "getPropertyUsersPermissionsHealth");
    const bookingEngine = toolResults.find((result) => result.toolName === "getBookingEngineReadinessHealth");
    const payments = toolResults.find((result) => result.toolName === "getPaymentsFinancialHealth");
    const rateCoverageData = (rateCoverage?.data || {}) as Record<string, any>;
    const availabilityData = (availability?.data || {}) as Record<string, any>;
    const roomInventoryData = (roomInventory?.data || {}) as Record<string, any>;
    const bookingEngineData = (bookingEngine?.data || {}) as Record<string, any>;
    const paymentsData = (payments?.data || {}) as Record<string, any>;
    const hasRateGaps =
      rateCoverageData.status === "partially_configured" ||
      rateCoverageData.status === "missing" ||
      (Array.isArray(rateCoverageData.missingRanges) && rateCoverageData.missingRanges.length > 0);
    const hasPermissionRisks =
      usersPermissions?.status === "warning" ||
      (usersPermissions?.riskSignals || []).length > 0;
    const hasAvailabilityGaps =
      availability?.status === "warning" ||
      ["partial", "at_risk", "missing"].includes(String(availabilityData.status || "")) ||
      (Array.isArray(availabilityData.rateGapsImpact) && availabilityData.rateGapsImpact.length > 0);
    const hasRoomInventoryRisks =
      roomInventory?.status === "warning" ||
      ["partial", "at_risk", "missing"].includes(String(roomInventoryData.status || "")) ||
      (Array.isArray(roomInventoryData.reservationAssignmentRisks) && roomInventoryData.reservationAssignmentRisks.length > 0);
    const hasBookingEngineGaps =
      bookingEngine?.status === "warning" ||
      bookingEngineData.status === "not_ready" ||
      bookingEngineData.status === "partially_ready";
    const hasPaymentRisks =
      payments?.status === "warning" ||
      ["partial", "at_risk", "missing"].includes(String(paymentsData.status || "")) ||
      ["partially_ready", "not_ready"].includes(String(paymentsData.checkoutReadiness?.status || ""));
    return [
      "Como esta essa propriedade?",
      "Quais pendencias devo resolver primeiro?",
      "Essa conta esta aproveitando bem a Roomix?",
      "O que eu deveria recomendar para este cliente?",
      "Existe risco de configuracao incompleta?",
      hasBookingEngineGaps ? "Analisar prontidao da Booking Engine" : "",
      hasBookingEngineGaps ? "Ver bloqueios para venda direta" : "",
      hasPaymentRisks ? "Analisar pagamentos e checkout" : "",
      hasPaymentRisks ? "Ver prontidao do checkout direto" : "",
      hasRoomInventoryRisks ? "Revisar inventario e housekeeping" : "",
      hasRoomInventoryRisks ? "Ver unidades em manutencao ou fora de operacao" : "",
      hasRoomInventoryRisks ? "Checar reservas sem unidade consistente" : "",
      hasAvailabilityGaps ? "Analisar disponibilidade dos proximos 90 dias" : "",
      hasAvailabilityGaps ? "Ver datas sem disponibilidade vendavel" : "",
      hasAvailabilityGaps ? "Checar risco de overbooking" : "",
      hasPermissionRisks ? "Revisar usuarios e permissoes" : "",
      hasRateGaps ? "Analisar tarifas dos proximos 90 dias" : "",
      hasRateGaps ? "Ver datas sem tarifa" : "",
      "Criar plano de configuracao",
      "Analisar automacoes pendentes",
    ].filter(Boolean);
  }
  if (agentCode === "roomix_security_auditor") {
    return [
      "Existe risco de tenant isolation?",
      "Quais endpoints devo revisar primeiro?",
      "Ha risco de dados sensiveis no retorno?",
    ];
  }
  if (agentCode === "roomix_guide") {
    // How-to oriented chips so the user discovers and learns features.
    return [
      "O que posso fazer nesta tela?",
      "Como publico minhas tarifas?",
      "Como funciona o Channel Manager?",
      "Como ativo a venda direta (Booking Engine)?",
      "Por onde comeco a configurar a propriedade?",
    ];
  }
  return [
    "Como esta esta tela?",
    "O que falta configurar?",
    "Qual e o proximo melhor passo?",
  ];
};

const buildActionSuggestions = ({
  agent,
  toolResults,
}: {
  agent: AgentDefinition;
  toolResults: AgentToolResult[];
}): AgentActionSuggestion[] => {
  const suggestions: AgentActionSuggestion[] = [];
  const push = (input: Omit<AgentActionSuggestion, "id">) => {
    suggestions.push({
      id: `${agent.code}-${input.type}-${suggestions.length + 1}`,
      ...input,
    });
  };

  if (agent.code === "roomix_property_ops_analyst") {
    const rateCoverage = toolResults.find((result) => result.toolName === "getRateCoverageHealth");
    const score = toolResults.find((result) => result.toolName === "getPropertyUsageScore");
    const followUp = toolResults.find((result) => result.toolName === "createFollowUpRecommendation");
    const usersPermissions = toolResults.find((result) => result.toolName === "getPropertyUsersPermissionsHealth");
    const roomInventory = toolResults.find((result) => result.toolName === "getRoomInventoryHealth");
    const availability = toolResults.find((result) => result.toolName === "getAvailabilityCoverageHealth");
    const bookingEngine = toolResults.find((result) => result.toolName === "getBookingEngineReadinessHealth");
    const payments = toolResults.find((result) => result.toolName === "getPaymentsFinancialHealth");
    const rateData = (rateCoverage?.data || {}) as Record<string, any>;
    const roomInventoryData = (roomInventory?.data || {}) as Record<string, any>;
    const availabilityData = (availability?.data || {}) as Record<string, any>;
    const bookingData = (bookingEngine?.data || {}) as Record<string, any>;
    const paymentsData = (payments?.data || {}) as Record<string, any>;
    const hasRateGaps =
      rateData.status === "partially_configured" ||
      rateData.status === "missing" ||
      (Array.isArray(rateData.missingDates) && rateData.missingDates.length > 0);
    const hasPermissionRisks =
      usersPermissions?.status === "warning" ||
      (usersPermissions?.riskSignals || []).length > 0;
    const hasAvailabilityGaps =
      availability?.status === "warning" ||
      ["partial", "at_risk", "missing"].includes(String(availabilityData.status || "")) ||
      (Array.isArray(availabilityData.rateGapsImpact) && availabilityData.rateGapsImpact.length > 0);
    const hasRoomInventoryRisks =
      roomInventory?.status === "warning" ||
      ["partial", "at_risk", "missing"].includes(String(roomInventoryData.status || "")) ||
      (Array.isArray(roomInventoryData.reservationAssignmentRisks) && roomInventoryData.reservationAssignmentRisks.length > 0);
    const hasBookingEngineGaps =
      bookingEngine?.status === "warning" ||
      bookingData.status === "not_ready" ||
      bookingData.status === "partially_ready";
    const hasPaymentRisks =
      payments?.status === "warning" ||
      ["partial", "at_risk", "missing"].includes(String(paymentsData.status || "")) ||
      ["partially_ready", "not_ready"].includes(String(paymentsData.checkoutReadiness?.status || ""));

    push({
      label: "Ver pendencias prioritarias",
      type: "analysis",
      message: "Quais pendencias devo resolver primeiro nesta propriedade?",
      requiresApproval: false,
    });
    push({
      label: "Gerar recomendacao de CS",
      type: "analysis",
      message: "Gere uma recomendacao de Customer Success para esta propriedade.",
      requiresApproval: false,
    });
    push({
      label: "Criar plano de configuracao",
      type: "prompt",
      message: "Crie um plano de configuracao read-only com os proximos passos para esta propriedade.",
      requiresApproval: false,
    });
    if (hasPaymentRisks) {
      push({
        label: "Analisar checkout",
        type: "analysis",
        message: "Analise pagamentos, gateway e prontidao do checkout direto desta propriedade.",
        requiresApproval: false,
      });
      push({
        label: "Revisar gateway",
        type: "analysis",
        message: "Existe risco no gateway, sandbox ou metodo de pagamento para reserva direta?",
        requiresApproval: false,
      });
      push({
        label: "Preparar proposta checkout",
        type: "proposal",
        message: "Prepare uma proposta read-only para completar pagamentos e checkout direto, sem alterar gateway ou dados de pagamento.",
        requiresApproval: true,
      });
    }
    if (hasRateGaps) {
      push({
        label: "Analisar tarifas 90 dias",
        type: "analysis",
        message: "Analise a cobertura de tarifas dos proximos 90 dias e destaque datas sem tarifa.",
        requiresApproval: false,
      });
      push({
        label: "Ver datas sem tarifa",
        type: "analysis",
        message: "Quais datas e tipos de quarto estao sem tarifa nesta propriedade?",
        requiresApproval: false,
      });
      push({
        label: "Preparar proposta de tarifas",
        type: "proposal",
        message: "Prepare uma proposta read-only para completar tarifas futuras, sem executar alteracoes.",
        requiresApproval: true,
      });
    }
    if (hasAvailabilityGaps) {
      push({
        label: "Analisar disponibilidade",
        type: "analysis",
        message: "Analise disponibilidade e calendario dos proximos 90 dias, incluindo datas sem disponibilidade vendavel.",
        requiresApproval: false,
      });
      push({
        label: "Risco de overbooking",
        type: "analysis",
        message: "Existe risco de overbooking ou conflito de reservas no calendario desta propriedade?",
        requiresApproval: false,
      });
      push({
        label: "Preparar proposta calendario",
        type: "proposal",
        message: "Prepare uma proposta read-only para corrigir lacunas de disponibilidade, sem alterar reservas, tarifas ou bloqueios.",
        requiresApproval: true,
      });
    }
    if (hasRoomInventoryRisks) {
      push({
        label: "Revisar inventario",
        type: "analysis",
        message: "Analise inventario, housekeeping e manutencao desta propriedade e diga o que revisar primeiro.",
        requiresApproval: false,
      });
      push({
        label: "Unidades em risco",
        type: "analysis",
        message: "Quais unidades, categorias ou reservas podem impactar disponibilidade e venda direta?",
        requiresApproval: false,
      });
      push({
        label: "Preparar proposta inventario",
        type: "proposal",
        message: "Prepare uma proposta read-only para corrigir inventario/housekeeping, sem alterar quartos, reservas ou status.",
        requiresApproval: true,
      });
    }
    if (hasBookingEngineGaps) {
      push({
        label: "Analisar Booking Engine",
        type: "analysis",
        message: "Analise a prontidao da Booking Engine e diga o que bloqueia a venda direta.",
        requiresApproval: false,
      });
      push({
        label: "Checklist venda direta",
        type: "analysis",
        message: "Monte um checklist read-only para deixar a Booking Engine pronta para conversao.",
        requiresApproval: false,
      });
      push({
        label: "Preparar proposta Direct",
        type: "proposal",
        message: "Prepare uma proposta read-only para completar a Booking Engine, sem publicar nem alterar configuracoes.",
        requiresApproval: true,
      });
    }
    if (String(score?.data?.level || "") === "critical" || String(score?.data?.level || "") === "attention") {
      push({
        label: "Reavaliar score",
        type: "analysis",
        message: "Explique por que o score operacional esta em atencao e o que mudaria o nivel.",
        requiresApproval: false,
      });
    }
    if (hasPermissionRisks) {
      push({
        label: "Revisar permissoes",
        type: "analysis",
        message: "Analise usuarios e permissoes desta propriedade e diga o que revisar primeiro.",
        requiresApproval: false,
      });
    }
    if (followUp) {
      push({
        label: "Mensagem para CS",
        type: "prompt",
        message: "Mostre uma sugestao curta de mensagem para o time de CS falar com este cliente.",
        requiresApproval: false,
      });
    }
    return suggestions.slice(0, 7);
  }

  if (agent.code === "roomix_security_auditor") {
    push({
      label: "Achados altos",
      type: "analysis",
      message: "Liste apenas achados criticos e altos com evidencia e proximo teste.",
      requiresApproval: false,
    });
    push({
      label: "Testes recomendados",
      type: "analysis",
      message: "Quais testes de isolamento multi-tenant devo priorizar?",
      requiresApproval: false,
    });
    push({
      label: "Resumo executivo",
      type: "prompt",
      message: "Resuma a auditoria em linguagem executiva e sem expor detalhes sensiveis.",
      requiresApproval: false,
    });
    return suggestions;
  }

  push({
    label: "Proximo passo",
    type: "prompt",
    message: "Qual e o proximo melhor passo seguro?",
    requiresApproval: false,
  });
  return suggestions;
};

const buildActionProposals = ({
  agent,
  toolResults,
}: {
  agent: AgentDefinition;
  toolResults: AgentToolResult[];
}): AgentActionProposal[] => {
  if (agent.code !== "roomix_property_ops_analyst") return [];
  const rateCoverage = toolResults.find((result) => result.toolName === "getRateCoverageHealth");
  const roomInventory = toolResults.find((result) => result.toolName === "getRoomInventoryHealth");
  const availability = toolResults.find((result) => result.toolName === "getAvailabilityCoverageHealth");
  const bookingEngine = toolResults.find((result) => result.toolName === "getBookingEngineReadinessHealth");
  const payments = toolResults.find((result) => result.toolName === "getPaymentsFinancialHealth");
  const rateData = (rateCoverage?.data || {}) as Record<string, any>;
  const roomInventoryData = (roomInventory?.data || {}) as Record<string, any>;
  const availabilityData = (availability?.data || {}) as Record<string, any>;
  const bookingData = (bookingEngine?.data || {}) as Record<string, any>;
  const paymentsData = (payments?.data || {}) as Record<string, any>;
  const missingRanges = Array.isArray(rateData.missingRanges) ? rateData.missingRanges : [];
  const proposals: AgentActionProposal[] = [];

  if (missingRanges.length > 0 || rateData.status === "missing") {
    proposals.push({
      id: "proposal-configure-rates-coverage",
      title: "Completar cobertura de tarifas",
      description:
        "Preparar uma proposta para preencher lacunas de tarifas futuras. Nenhuma alteracao sera executada nesta fase.",
      riskLevel: "medium",
      requiresApproval: true,
      actionType: "configure_rates",
      preview: {
        coverage: rateData.coverage,
        missingRanges: missingRanges.slice(0, 6),
        affectedRoomTypes: Array.isArray(rateData.affectedRoomTypes)
          ? rateData.affectedRoomTypes.slice(0, 8)
          : [],
      },
      status: "proposed",
    });
  }

  if (bookingEngine?.status === "warning" || bookingData.status === "not_ready" || bookingData.status === "partially_ready") {
    proposals.push({
      id: "proposal-prepare-booking-engine-readiness",
      title: "Preparar Booking Engine para venda direta",
      description:
        "Preparar uma proposta de configuracao para deixar o motor pronto. Nenhuma publicacao ou alteracao sera executada nesta fase.",
      riskLevel: "medium",
      requiresApproval: true,
      actionType: "update_property_setting",
      preview: {
        status: bookingData.status,
        score: bookingData.score,
        publicStatus: bookingData.publicStatus,
        blockingIssues: Array.isArray(bookingData.blockingIssues)
          ? bookingData.blockingIssues.slice(0, 6)
          : [],
        warnings: Array.isArray(bookingData.warnings) ? bookingData.warnings.slice(0, 6) : [],
      },
      status: "proposed",
    });
  }

  if (availability?.status === "warning" || ["partial", "at_risk", "missing"].includes(String(availabilityData.status || ""))) {
    proposals.push({
      id: "proposal-fix-availability-calendar",
      title: "Completar disponibilidade vendavel",
      description:
        "Preparar uma proposta para revisar calendario, conflitos e lacunas vendaveis. Nenhuma reserva, tarifa ou bloqueio sera alterado nesta fase.",
      riskLevel: "medium",
      requiresApproval: true,
      actionType: "update_property_setting",
      preview: {
        status: availabilityData.status,
        coverage: availabilityData.coverage,
        inventory: availabilityData.inventory,
        rateGapsImpact: Array.isArray(availabilityData.rateGapsImpact)
          ? availabilityData.rateGapsImpact.slice(0, 8)
          : [],
        overbookingRisks: Array.isArray(availabilityData.overbookingRisks)
          ? availabilityData.overbookingRisks.slice(0, 8)
          : [],
      },
      status: "proposed",
    });
  }

  if (roomInventory?.status === "warning" || ["partial", "at_risk", "missing"].includes(String(roomInventoryData.status || ""))) {
    proposals.push({
      id: "proposal-review-room-inventory",
      title: "Revisar inventario e housekeeping",
      description:
        "Preparar uma proposta para revisar unidades, room types, housekeeping e manutencao. Nenhum quarto, status ou reserva sera alterado nesta fase.",
      riskLevel: "medium",
      requiresApproval: true,
      actionType: "update_property_setting",
      preview: {
        status: roomInventoryData.status,
        inventory: roomInventoryData.inventory,
        housekeeping: roomInventoryData.housekeeping,
        reservationAssignmentRisks: Array.isArray(roomInventoryData.reservationAssignmentRisks)
          ? roomInventoryData.reservationAssignmentRisks.slice(0, 8)
          : [],
      },
      status: "proposed",
    });
  }

  if (
    payments?.status === "warning" ||
    ["partial", "at_risk", "missing"].includes(String(paymentsData.status || "")) ||
    ["partially_ready", "not_ready"].includes(String(paymentsData.checkoutReadiness?.status || ""))
  ) {
    proposals.push({
      id: "proposal-review-direct-checkout-payments",
      title: "Preparar pagamentos e checkout direto",
      description:
        "Preparar uma proposta para revisar metodos de pagamento, gateway e politicas. Nenhuma cobranca, estorno ou configuracao de pagamento sera alterada nesta fase.",
      riskLevel: "high",
      requiresApproval: true,
      actionType: "update_property_setting",
      preview: {
        status: paymentsData.status,
        checkoutReadiness: paymentsData.checkoutReadiness,
        paymentMethods: Array.isArray(paymentsData.paymentMethods)
          ? paymentsData.paymentMethods.map((method: any) => ({
              type: method.type,
              status: method.status,
              enabled: method.enabled,
              safeLabel: method.safeLabel,
            })).slice(0, 8)
          : [],
        gatewayConnections: Array.isArray(paymentsData.gatewayConnections)
          ? paymentsData.gatewayConnections.map((connection: any) => ({
              provider: connection.provider,
              status: connection.status,
              mode: connection.mode,
              safeAccountLabel: connection.safeAccountLabel,
            })).slice(0, 5)
          : [],
        warnings: Array.isArray(paymentsData.warnings) ? paymentsData.warnings.slice(0, 6) : [],
        blockingIssues: Array.isArray(paymentsData.blockingIssues) ? paymentsData.blockingIssues.slice(0, 6) : [],
      },
      status: "proposed",
    });
  }

  return proposals.slice(0, 3);
};

const buildSummary = (
  agent: AgentDefinition,
  toolResults: AgentToolResult[],
  status: AgentResponseStatus,
  guideContext?: { message: string; clientContext: AgentChatContext },
) => {
  const pendingCount = toolResults.reduce((sum, result) => sum + result.pendingItems.length, 0);
  if (agent.code === "roomix_guide") {
    const language = guideContext?.clientContext.language;
    const matched = guideContext
      ? buildGuideFallbackAnswer(guideContext.message, language)
      : null;
    return (matched || getGuideDefaultAnswer(language)).summary;
  }
  if (agent.code === "roomix_property_ops_analyst") {
    const usageScore = toolResults.find((result) => result.toolName === "getPropertyUsageScore");
    const score = Number((usageScore?.data as Record<string, unknown> | undefined)?.overallScore || 0);
    if (status === "ok") return `A propriedade esta saudavel nesta leitura read-only${score ? `, com score ${score}/100` : ""}.`;
    return `A propriedade ja tem base operacional, mas precisa priorizar ${pendingCount} pendencia(s) ou alerta(s).`;
  }
  if (status === "ok") return `${agent.name} concluiu a analise read-only sem pendencias simples.`;
  return `${agent.name} concluiu a analise read-only com ${pendingCount} pendencia(s) ou alerta(s).`;
};

export const runRoomixAgentChat = async ({
  body,
  authContext,
  stores,
}: {
  body: AgentChatRequestBody;
  authContext: AuthContext;
  stores: AgentStoreDependencies;
}): Promise<AgentChatResponse> => {
  const message = validateMessage(body);
  validateSafeIntent(message, authContext);
  const { clientContext, scopedAuthContext } = await normalizeClientContext({
    body,
    authContext,
    stores,
  });
  const agent = selectRoomixAgent({
    message,
    clientContext,
    authContext: scopedAuthContext,
  });

  const ids = await stores.auditStore.startRun({
    context: scopedAuthContext,
    agentCode: agent.code,
    propertyId: clientContext.propertyId,
    userMessage: message,
    clientContext,
    readOnly: true,
  });

  const toolResults = await runAllowedTools({
    agent,
    stores,
    authContext: scopedAuthContext,
    clientContext,
    runId: ids.runId,
  });
  const provider = createAgentLlmProvider();
  const deterministicStatus = deriveStatus(toolResults);
  const deterministicSummary = buildSummary(agent, toolResults, deterministicStatus, {
    message,
    clientContext,
  });
  const deterministicBlocks = buildDeterministicBlocks({
    agent,
    toolResults,
    status: deterministicStatus,
    message,
    clientContext,
  });

  let providerResponse: Partial<AgentChatResponse> | null = null;
  try {
    // Race the LLM call against a hard timeout so a slow/hanging provider can
    // never hold the function past LLM_HARD_CAP_MS; on timeout we resolve null
    // and fall through to the deterministic blocks below.
    let capTimer: ReturnType<typeof setTimeout> | undefined;
    const hardCap = new Promise<null>((resolve) => {
      capTimer = setTimeout(() => resolve(null), LLM_HARD_CAP_MS);
    });
    try {
      providerResponse = await Promise.race([
        provider.generate({
          agent,
          message,
          context: clientContext,
          toolResults,
        }),
        hardCap,
      ]);
    } finally {
      if (capTimer) clearTimeout(capTimer);
    }
  } catch {
    providerResponse = null;
  }

  const response: AgentChatResponse = {
    conversationId: ids.conversationId,
    messageId: ids.userMessageId,
    runId: ids.runId,
    auditId: ids.auditId,
    agent: agent.code,
    readOnly: true,
    status: providerResponse?.status || deterministicStatus,
    title:
      providerResponse?.title ||
      (agent.code === "roomix_property_ops_analyst"
        ? "Diagnostico da propriedade"
        : agent.code === "roomix_guide"
          ? "Guia Roomix"
          : agent.name),
    summary: providerResponse?.summary || deterministicSummary,
    blocks:
      Array.isArray(providerResponse?.blocks) && providerResponse.blocks.length > 0
        ? providerResponse.blocks
        : deterministicBlocks,
    actions: [],
    suggestedPrompts: buildSuggestedPrompts(agent.code, toolResults),
    actionSuggestions: buildActionSuggestions({ agent, toolResults }),
    actionProposals: buildActionProposals({ agent, toolResults }),
    provider: provider.provider,
    llmProvider: provider.metadata,
    createdAt: new Date().toISOString(),
  };

  await stores.auditStore.completeRun({
    context: scopedAuthContext,
    conversationId: ids.conversationId,
    runId: ids.runId,
    agentCode: agent.code,
    propertyId: clientContext.propertyId,
    assistantMessage: response.summary,
    response,
    status: response.status,
  });

  return response;
};
