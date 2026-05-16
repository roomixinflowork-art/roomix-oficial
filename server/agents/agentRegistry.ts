import type {
  AgentDefinition,
  AgentChatContext,
  RoomixAgentCode,
  RoomixAgentToolName,
} from "./types.ts";
import type { AuthContext } from "../security.ts";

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
  const intent = `${message} ${clientContext.route} ${clientContext.view || ""}`;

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

  if (propertyOpsKeywords.test(intent)) {
    return ROOMIX_AGENT_REGISTRY.roomix_property_ops_analyst;
  }

  if (clientContext.propertyId) {
    return isInternal
      ? ROOMIX_AGENT_REGISTRY.roomix_property_ops_analyst
      : ROOMIX_AGENT_REGISTRY.roomix_client_assistant;
  }

  return ROOMIX_AGENT_REGISTRY.roomix_client_assistant;
};
