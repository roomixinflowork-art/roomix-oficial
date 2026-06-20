import type {
  AgentDefinition,
  AgentChatContext,
  RoomixAgentCode,
  RoomixAgentToolName,
} from "./types.ts";
import type { AuthContext } from "../security.ts";
import { looksLikeGuideQuestion } from "./roomixKnowledge.ts";

// Strip diacritics so accented Portuguese (ocupação, operação, manutenção,
// configuração, pendência...) matches the ASCII keyword roots below. Without it,
// e.g. "ocupação" fails to match the data-intent root "ocupac" and a live
// occupancy question would wrongly fall through to the lightweight guide.
const stripAccents = (value: string): string =>
  value.normalize("NFD").replace(/[̀-ͯ]/g, "");

// DATA / OPERATION intent: the user is asking about THIS property's live numbers
// or pending work (occupancy, reservations, rates as a status, billing, today's
// tasks, specific dates). These must stay with the property ops analyst (tools +
// property context), even when phrased as a question ("como esta minha
// ocupacao?"). Kept separate from how-to/explain phrasing on purpose.
const dataIntentKeywords =
  /(ocupac|occupanc|minhas? reservas?|my reservations?|quais reservas?|which reservations?|faturamento|revenue|receita|billing|cobranca|cobrança|pend[eê]ncia|pending|pendente|hoje|today|amanha|amanhã|tomorrow|chegada|arrival|saida|saída|checkout de hoje|status (da|do|de)|disponibilidade (hoje|agora|atual)|quanto (vendi|faturei|recebi)|how much (did|have) (i|we)|meu desempenho|my performance|este m[eê]s|this month|esta semana|this week|\b\d{1,2}\/\d{1,2}\b|\b\d{4}-\d{2}-\d{2}\b)/i;

// "How is X doing?" status/diagnostic phrasing (e.g. "como esta essa
// propriedade/operacao/conta?") is a DATA request about live state, not a how-to.
// It matches the generic guide pattern (\bcomo\b) but must stay with the ops
// analyst, so we treat it as data intent.
const diagnosticStatusPhrasing =
  /(como\s+(esta|est[aá]|vai|anda)|how\s+(is|are|s)|c[oó]mo\s+(esta|est[aá]|va|van)).{0,40}(propriedade|property|propiedad|conta|account|tela|screen|operac|opera[cç][aã]o|operation|hotel|pousada|neg[oó]cio|business)/i;

const propertyOpsKeywords =
  /(propriedade|property|operacao|operational|configuracao|configuration|reserva|reservation|tarifa|rate|availability|disponibilidade|pendencia|uso|score|saude|health|fnrh|check-?in|booking|engine|motor|direct|venda direta|inventario|inventory|quarto|room|unidade|housekeeping|limpeza|manutencao|pagamento|payment|checkout|financeiro|financial|billing|pix|gateway|cobranca)/i;
const securityKeywords =
  /(seguranca|security|tenant|isolamento|isolation|auth|autorizacao|authorization|vazamento|leak|owasp|secret|token|permissao|permissoes|permission|permissions|rls)/i;
const systemKeywords =
  /(arquitetura|architecture|sistema|system|modulo|module|endpoint|api|dependencia|dependency|tabela|schema|migration|fluxo|flow|entidade|entity)/i;

export const ROOMIX_AGENT_REGISTRY: Record<RoomixAgentCode, AgentDefinition> = {
  roomix_property_ops_analyst: {
    code: "roomix_property_ops_analyst",
    name: "Roomix Property Ops Analyst",
    description:
      "Analisa operacao, configuracao, uso, reservas, tarifas, disponibilidade e pendencias de uma propriedade.",
    allowedRoles: "any",
    allowedTools: [
      "getPropertyOverview",
      "getPropertyUsageScore",
      "getRateCoverageHealth",
      "getRoomInventoryHealth",
      "getAvailabilityCoverageHealth",
      "getBookingEngineReadinessHealth",
      "getPaymentsFinancialHealth",
      "getPropertyConfigurationHealth",
      "getReservationsHealth",
      "getPropertyUsersPermissionsHealth",
      "getFNRHComplianceStatus",
      "createFollowUpRecommendation",
    ],
    useWhen: [
      "Perguntas sobre status operacional de uma propriedade.",
      "Perguntas sobre uso do sistema, configuracao, tarifas, reservas ou pendencias.",
    ],
    systemInstructions:
      "Voce e um analista operacional Roomix. Responda em blocos curtos, sem executar acoes, usando apenas dados autorizados.",
  },
  roomix_security_auditor: {
    code: "roomix_security_auditor",
    name: "Roomix Security Auditor",
    description:
      "Audita seguranca, tenant isolation, autorizacao, dados sensiveis, integracoes e logs.",
    allowedRoles: "internal",
    allowedTools: ["getTenantIsolationReport", "getPropertyUsersPermissionsHealth", "getPaymentsFinancialHealth"],
    useWhen: [
      "Perguntas sobre vazamento entre propriedades ou tenants.",
      "Perguntas sobre auth, authorization, dados sensiveis, OWASP ou blindagem.",
    ],
    systemInstructions:
      "Voce e auditor de seguranca Roomix. Sempre retorne evidencias, riscos e recomendacoes. Nao exponha codigo bruto ou secrets.",
  },
  roomix_system_mapper: {
    code: "roomix_system_mapper",
    name: "Roomix System Mapper",
    description:
      "Mapeia arquitetura, modulos, entidades, APIs e dependencias internas em modo somente leitura.",
    allowedRoles: "internal",
    allowedTools: ["getTenantIsolationReport"],
    useWhen: [
      "Perguntas sobre arquitetura, endpoints, tabelas, modulos ou dependencias.",
      "Mapeamento tecnico do sistema.",
    ],
    systemInstructions:
      "Voce mapeia o sistema Roomix em alto nivel. Nao altere producao e nao exponha secrets.",
  },
  roomix_client_assistant: {
    code: "roomix_client_assistant",
    name: "Roomix Client Assistant",
    description:
      "Ajuda usuarios finais a entender e usar a Roomix dentro do tenant e propriedades permitidas.",
    allowedRoles: "any",
    allowedTools: [
      "getPropertyOverview",
      "getRateCoverageHealth",
      "getRoomInventoryHealth",
      "getAvailabilityCoverageHealth",
      "getBookingEngineReadinessHealth",
      "getPaymentsFinancialHealth",
      "getPropertyConfigurationHealth",
      "getReservationsHealth",
      "getPropertyUsersPermissionsHealth",
      "getFNRHComplianceStatus",
    ],
    useWhen: [
      "Usuario final pede ajuda sobre como usar a Roomix.",
      "Perguntas gerais sem intencao administrativa interna.",
    ],
    systemInstructions:
      "Voce ajuda clientes Roomix com linguagem simples e segura. Nao use tools internas/admin e nao execute acoes.",
  },
  roomix_guide: {
    code: "roomix_guide",
    name: "Roomix Guide",
    description:
      "Guia leve do Roomix: explica como usar o sistema e suas funcoes, em modo somente leitura, sem rodar tools de propriedade.",
    allowedRoles: "any",
    // No heavy property tools: the guide answers from product knowledge only, so
    // runAllowedTools runs ZERO tools / ZERO database queries for how-to/explain
    // questions. This is the core of the fast-guide path.
    allowedTools: [],
    useWhen: [
      "Perguntas do tipo 'como faco / como uso / o que e / onde fica / para que serve / explica X'.",
      "Duvidas de uso, tutoriais e orientacao passo a passo sobre os recursos do Roomix.",
      "Perguntas gerais de ajuda que nao pedem dados/diagnostico de uma propriedade.",
    ],
    systemInstructions:
      "Voce e o guia do Roomix: ajuda o usuario a USAR e ENTENDER o sistema com linguagem simples, passos claros e exemplos. Explique recursos, diga em qual tela e como fazer, e conecte a resposta a tela atual quando souber. Voce e somente leitura: nao use tools internas/admin, nao execute acoes e nunca exponha informacao interna, secrets ou dados de outro tenant. Se nao souber, diga com franqueza.",
  },
};

export const ROOMIX_AGENT_PERMISSION_MATRIX: Record<
  RoomixAgentCode,
  {
    access: "authorized_property_user" | "superadmin_only";
    readOnly: true;
    propertyTools: RoomixAgentToolName[];
    internalOnlyTools: RoomixAgentToolName[];
    forbiddenTools: RoomixAgentToolName[];
    notes: string;
  }
> = {
  roomix_property_ops_analyst: {
    access: "authorized_property_user",
    readOnly: true,
    propertyTools: [
      "getPropertyOverview",
      "getPropertyUsageScore",
      "getRateCoverageHealth",
      "getRoomInventoryHealth",
      "getAvailabilityCoverageHealth",
      "getBookingEngineReadinessHealth",
      "getPaymentsFinancialHealth",
      "getPropertyConfigurationHealth",
      "getReservationsHealth",
      "getPropertyUsersPermissionsHealth",
      "getFNRHComplianceStatus",
    ],
    internalOnlyTools: ["createFollowUpRecommendation"],
    forbiddenTools: ["getTenantIsolationReport"],
    notes: "Diagnostico operacional da propriedade autorizada; follow-up interno somente SUPER_ADMIN_ROOMIX.",
  },
  roomix_security_auditor: {
    access: "superadmin_only",
    readOnly: true,
    propertyTools: ["getPropertyUsersPermissionsHealth", "getPaymentsFinancialHealth"],
    internalOnlyTools: ["getTenantIsolationReport"],
    forbiddenTools: [
      "getPropertyOverview",
      "getPropertyUsageScore",
      "getRateCoverageHealth",
      "getRoomInventoryHealth",
      "getAvailabilityCoverageHealth",
      "getBookingEngineReadinessHealth",
      "getPropertyConfigurationHealth",
      "getReservationsHealth",
      "getFNRHComplianceStatus",
      "createFollowUpRecommendation",
    ],
    notes: "Auditoria interna de seguranca, tenant isolation e dados sensiveis; sem escrita em producao.",
  },
  roomix_system_mapper: {
    access: "superadmin_only",
    readOnly: true,
    propertyTools: [],
    internalOnlyTools: ["getTenantIsolationReport"],
    forbiddenTools: ["createFollowUpRecommendation", "getRoomInventoryHealth", "getAvailabilityCoverageHealth", "getBookingEngineReadinessHealth", "getPaymentsFinancialHealth"],
    notes: "Mapeamento tecnico interno read-only nesta fase.",
  },
  roomix_client_assistant: {
    access: "authorized_property_user",
    readOnly: true,
    propertyTools: [
      "getPropertyOverview",
      "getRateCoverageHealth",
      "getRoomInventoryHealth",
      "getAvailabilityCoverageHealth",
      "getBookingEngineReadinessHealth",
      "getPaymentsFinancialHealth",
      "getPropertyConfigurationHealth",
      "getReservationsHealth",
      "getFNRHComplianceStatus",
    ],
    internalOnlyTools: [],
    forbiddenTools: [
      "getTenantIsolationReport",
      "createFollowUpRecommendation",
      "getPropertyUsageScore",
      "getPropertyUsersPermissionsHealth",
    ],
    notes: "Ajuda cliente com dados da propriedade acessivel, sem tools admin ou contexto interno.",
  },
  roomix_guide: {
    access: "authorized_property_user",
    readOnly: true,
    // Guide runs no tools at all: it answers from curated product knowledge.
    propertyTools: [],
    internalOnlyTools: [],
    forbiddenTools: [
      "getPropertyOverview",
      "getPropertyUsageScore",
      "getRateCoverageHealth",
      "getRoomInventoryHealth",
      "getAvailabilityCoverageHealth",
      "getBookingEngineReadinessHealth",
      "getPaymentsFinancialHealth",
      "getPropertyConfigurationHealth",
      "getReservationsHealth",
      "getPropertyUsersPermissionsHealth",
      "getFNRHComplianceStatus",
      "getTenantIsolationReport",
      "createFollowUpRecommendation",
    ],
    notes: "Guia leve somente leitura: explica como usar o Roomix sem rodar tools de propriedade nem expor contexto interno.",
  },
};

export const isInternalAgentUser = (context: AuthContext) =>
  context.securityRole === "SUPER_ADMIN_ROOMIX";

export const canUseAgentTool = ({
  agentCode,
  toolName,
  authContext,
  propertyId,
}: {
  agentCode: RoomixAgentCode;
  toolName: RoomixAgentToolName;
  authContext: AuthContext;
  propertyId?: string;
}) => {
  const matrix = ROOMIX_AGENT_PERMISSION_MATRIX[agentCode];
  if (!matrix || matrix.forbiddenTools.includes(toolName)) return false;
  const isInternal = isInternalAgentUser(authContext);
  if (matrix.access === "superadmin_only" && !isInternal) return false;
  if (matrix.internalOnlyTools.includes(toolName)) return isInternal;
  if (matrix.propertyTools.includes(toolName)) return Boolean(propertyId);
  return false;
};

export const selectRoomixAgent = ({
  message,
  clientContext,
  authContext,
}: {
  message: string;
  clientContext: AgentChatContext;
  authContext: AuthContext;
}): AgentDefinition => {
  const isInternal = isInternalAgentUser(authContext);
  const intent = stripAccents(`${message} ${clientContext.route} ${clientContext.view || ""}`);
  const asciiMessage = stripAccents(message);

  if (securityKeywords.test(intent)) {
    return isInternal
      ? ROOMIX_AGENT_REGISTRY.roomix_security_auditor
      : ROOMIX_AGENT_REGISTRY.roomix_client_assistant;
  }

  if (systemKeywords.test(intent)) {
    return isInternal
      ? ROOMIX_AGENT_REGISTRY.roomix_system_mapper
      : ROOMIX_AGENT_REGISTRY.roomix_client_assistant;
  }

  // GUIDE INTENT (fast, light path): general "how do I / what is / where is /
  // explain X" questions go to the lightweight roomix_guide, which runs ZERO
  // property tools and answers from product knowledge — even when the message
  // mentions an ops noun like "tarifa" or "reserva". We send it to the analyst
  // ONLY when the message also carries a DATA/OPERATION intent (occupancy,
  // pending items, specific dates, billing, "minhas reservas"), so live-data
  // questions still get the heavy path. The data guard is matched on the raw
  // message (not route/view) so being on an ops screen never hijacks a how-to.
  const hasGuideIntent = looksLikeGuideQuestion(message);
  const hasDataIntent =
    dataIntentKeywords.test(asciiMessage) || diagnosticStatusPhrasing.test(asciiMessage);
  if (hasGuideIntent && !hasDataIntent) {
    return ROOMIX_AGENT_REGISTRY.roomix_guide;
  }

  if (propertyOpsKeywords.test(intent)) {
    return ROOMIX_AGENT_REGISTRY.roomix_property_ops_analyst;
  }

  // AMBIGUITY RULE: a message that is neither clearly how-to nor a recognized
  // ops/data question. Go to the heavy analyst ONLY when there is a property in
  // context AND the message carries a data/operation intent; otherwise prefer
  // the light guide so we don't pay the ~14s property snapshot for a vague or
  // conversational message.
  if (clientContext.propertyId && hasDataIntent) {
    return isInternal
      ? ROOMIX_AGENT_REGISTRY.roomix_property_ops_analyst
      : ROOMIX_AGENT_REGISTRY.roomix_client_assistant;
  }

  return ROOMIX_AGENT_REGISTRY.roomix_guide;
};
