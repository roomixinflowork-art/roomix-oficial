import type { AuthContext } from "../security.ts";
import type { PersistentAuthStore } from "../db/authRepository.ts";
import type { InventoryStore } from "../db/inventoryRepository.ts";
import type { HousekeepingStore } from "../db/housekeepingRepository.ts";
import type { GuestReservationStore } from "../db/guestReservationRepository.ts";
import type { RatesStore } from "../db/ratesRepository.ts";
import type { BookingEngineStore } from "../db/bookingEngineRepository.ts";
import type { CommunicationAutomationStore } from "../db/communicationAutomationRepository.ts";
import type { ChannelManagerOutboxStore } from "../db/channelManagerOutboxRepository.ts";
import type { PaymentGatewayStore } from "../db/paymentGatewayRepository.ts";
import type { UsersPermissionsStore } from "../db/usersPermissionsRepository.ts";
import type { FnrhStore } from "../fnrh/fnrhService.ts";
import type { AgentRecommendationsStore } from "./recommendationsRepository.ts";

export type RoomixAgentCode =
  | "roomix_property_ops_analyst"
  | "roomix_security_auditor"
  | "roomix_system_mapper"
  | "roomix_client_assistant"
  | "roomix_guide";

export type RoomixAgentToolName =
  | "getPropertyOverview"
  | "getPropertyUsageScore"
  | "getRateCoverageHealth"
  | "getRoomInventoryHealth"
  | "getAvailabilityCoverageHealth"
  | "getBookingEngineReadinessHealth"
  | "getPaymentsFinancialHealth"
  | "getPropertyConfigurationHealth"
  | "getReservationsHealth"
  | "getPropertyUsersPermissionsHealth"
  | "getFNRHComplianceStatus"
  | "getTenantIsolationReport"
  | "createFollowUpRecommendation";

export type AgentResponseStatus = "ok" | "warning" | "error";

export type AgentBlockType =
  | "status"
  | "analysis"
  | "good_points"
  | "pending_items"
  | "risks"
  | "recommendations"
  | "next_best_step"
  | "suggested_actions";

export type AgentResponseBlock = {
  type: AgentBlockType;
  kind?: AgentBlockType;
  title: string;
  content?: string;
  text?: string;
  items?: string[];
  severity?: "info" | "success" | "warning" | "danger";
};

export type AgentLlmProviderCode =
  | "mock"
  | "openai"
  | "anthropic"
  | "gemini"
  | "minimax";

export type AgentLlmProviderStatus = {
  provider: AgentLlmProviderCode;
  requestedProvider: AgentLlmProviderCode;
  model?: string;
  status: "configured" | "fallback" | "missing_key";
  reason?: string;
};

export type AgentActionSuggestion = {
  id: string;
  label: string;
  type: "prompt" | "analysis" | "proposal";
  message: string;
  requiresApproval: boolean;
};

export type AgentActionProposal = {
  id: string;
  title: string;
  description: string;
  riskLevel: "low" | "medium" | "high";
  requiresApproval: true;
  actionType:
    | "configure_rates"
    | "create_message_template"
    | "enable_automation"
    | "update_property_setting"
    | "create_task"
    | "send_message";
  preview: Record<string, unknown>;
  status: "proposed";
};

export type AgentSelectedEntity = {
  type?: string;
  id?: string;
  label?: string;
};

export type AgentChatClientContext = {
  route?: string;
  view?: string;
  role?: string;
  userRole?: string;
  accountId?: string;
  propertyId?: string;
  propertyName?: string;
  selectedEntity?: AgentSelectedEntity;
  language?: string;
  readOnly?: boolean;
};

export type AgentChatRequestBody = {
  message?: unknown;
  readOnly?: unknown;
  context?: AgentChatClientContext;
};

export type AgentChatContext = {
  route: string;
  view?: string;
  userRole: string;
  accountId?: string;
  propertyId?: string;
  propertyName?: string;
  selectedEntity?: AgentSelectedEntity;
  language: string;
  readOnly: true;
};

export type AgentChatResponse = {
  conversationId?: string;
  messageId?: string;
  runId?: string;
  auditId?: string;
  agent: RoomixAgentCode;
  readOnly: true;
  status: AgentResponseStatus;
  title: string;
  summary: string;
  blocks: AgentResponseBlock[];
  actions: never[];
  suggestedPrompts?: string[];
  actionSuggestions?: AgentActionSuggestion[];
  actionProposals?: AgentActionProposal[];
  provider: AgentLlmProviderCode;
  llmProvider?: AgentLlmProviderStatus;
  createdAt: string;
};

export type AgentDefinition = {
  code: RoomixAgentCode;
  name: string;
  description: string;
  useWhen: string[];
  allowedRoles: "any" | "internal";
  allowedTools: RoomixAgentToolName[];
  systemInstructions: string;
};

export type AgentToolResult = {
  toolName: RoomixAgentToolName;
  title: string;
  status: AgentResponseStatus;
  summary: string;
  data: Record<string, unknown>;
  goodPoints: string[];
  pendingItems: string[];
  riskSignals?: string[];
  missingData?: string[];
  recommendations: string[];
  nextBestStep?: string;
};

export type AgentToolCallRecord = {
  runId: string;
  tenantId?: string;
  organizationId?: string;
  propertyId?: string;
  toolName: RoomixAgentToolName;
  status: "ok" | "error";
  input?: Record<string, unknown>;
  outputSummary?: Record<string, unknown>;
  errorCode?: string;
  startedAt: string;
  completedAt: string;
};

export type AgentAuditStore = {
  provider: string;
  close(): Promise<void>;
  startRun(input: {
    context: AuthContext;
    agentCode: RoomixAgentCode;
    propertyId?: string;
    userMessage: string;
    clientContext: AgentChatContext;
    readOnly: true;
  }): Promise<{
    conversationId: string;
    userMessageId: string;
    runId: string;
    auditId: string;
  }>;
  recordToolCall(input: AgentToolCallRecord): Promise<string>;
  completeRun(input: {
    context: AuthContext;
    conversationId: string;
    runId: string;
    agentCode: RoomixAgentCode;
    propertyId?: string;
    assistantMessage: string;
    response: AgentChatResponse;
    status: AgentResponseStatus;
    errorCode?: string;
  }): Promise<string>;
};

export type AgentStoreDependencies = {
  authStore: PersistentAuthStore;
  inventoryStore: InventoryStore;
  housekeepingStore?: HousekeepingStore;
  guestReservationStore: GuestReservationStore;
  ratesStore: RatesStore;
  bookingEngineStore: BookingEngineStore;
  communicationAutomationStore: CommunicationAutomationStore;
  channelManagerOutboxStore?: ChannelManagerOutboxStore;
  paymentGatewayStore?: PaymentGatewayStore;
  usersPermissionsStore: UsersPermissionsStore;
  fnrhStore: FnrhStore;
  auditStore: AgentAuditStore;
  recommendationsStore?: AgentRecommendationsStore;
};

export type AgentLlmInput = {
  agent: AgentDefinition;
  message: string;
  context: AgentChatContext;
  toolResults: AgentToolResult[];
};

export type AgentLlmProvider = {
  provider: AgentLlmProviderCode;
  metadata: AgentLlmProviderStatus;
  generate(input: AgentLlmInput): Promise<Partial<AgentChatResponse> | null>;
};
