import express, { type Request, type Response } from "express";
// NOTE: `vite` is imported lazily (dynamic import) inside the dev-only branch
// below — a top-level import would load Vite (and rollup's native binaries) at
// module init even in serverless production, where Vite is never used, crashing
// the function with a missing @rollup/rollup-linux-* binary.
import * as nodeCrypto from "node:crypto";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";
import { channelManagerClient } from "./server/channelManagerClient.ts";
import {
  isChannelManagerDisabled,
  readChannelManagerMode,
} from "./server/channelManagerMode.ts";
import { directChannelOutbox } from "./server/directChannelOutbox.ts";
import { channelManagerOutboxWorker } from "./server/channelManagerOutboxWorker.ts";
import { communicationAutomationWorker } from "./server/communicationAutomationWorker.ts";
import { agentLoopWorker } from "./server/agentLoopWorker.ts";
import { getAgentLoopStore } from "./server/agents/loops/loopRepository.ts";
import { runDueLoops, runLoopNow } from "./server/agents/loops/loopRuntime.ts";
import { initAgentLoops } from "./server/agents/loops/loopInit.ts";
import { verifyLlm } from "./server/agents/llm/verify.ts";
import { getPublicLLMConfiguration } from "./server/agents/llm/index.ts";
import type { LoopControlPatch } from "./server/agents/loops/loopRepository.ts";
import type { LoopMode } from "./server/agents/loops/loopTypes.ts";
import {
  createConfiguredPaymentGatewayStore,
  encryptToken,
  type PaymentGatewayStore,
  type PaymentRecord,
  type PaymentProvider,
} from "./server/db/paymentGatewayRepository.ts";
import {
  createConfiguredChannelManagerOutboxStore,
  type ChannelManagerOutboxStore,
} from "./server/db/channelManagerOutboxRepository.ts";
import {
  createConfiguredOverbookingIncidentStore,
  type OverbookingIncidentStore,
  type OverbookingResolutionType,
  type OverbookingSourceChannel,
} from "./server/db/overbookingIncidentRepository.ts";
import {
  channelManagerInboundRoomMappingStore,
  seedRoomMappingsFromEnv,
} from "./server/channelManagerInboundRoomMapping.ts";
import {
  createConfiguredChannelManagerInboundStore,
  type ChannelManagerInboundStore,
  type ChannelManagerInboundChannelDb,
  type ChannelManagerInboundOutcomeDb,
} from "./server/db/channelManagerInboundRepository.ts";
import {
  ALLOWED_INBOUND_MODES,
  normalizeInboundReservationPayload,
  computeInboundIdempotencyKey,
  sanitizeInboundForLogging,
  type ChannelManagerInboundChannel,
  type ChannelManagerInboundMode,
  type InboundOutcome,
} from "./server/channelManagerInboundContract.ts";
import {
  buildChannelManagerInboundContext,
  SYSTEM_INBOUND_USER_ID,
} from "./server/channelManagerInboundAuth.ts";
import {
  createPaymentCheckout,
  getPaymentProvider,
  mercadoPagoProvider,
  processWebhookEvent,
} from "./server/paymentProviders.ts";
import {
  createConfiguredAuthStore,
  normalizePreferredLanguage,
  type ChannelManagerEntitlement,
  type PersistentAuthStore,
} from "./server/db/authRepository.ts";
import {
  createConfiguredGuestReservationStore,
  type GuestReservationStore,
} from "./server/db/guestReservationRepository.ts";
import { createConfiguredInventoryStore, type InventoryStore } from "./server/db/inventoryRepository.ts";
import {
  createConfiguredInventoryPosStore,
  type InventoryPosStore,
} from "./server/db/inventoryPosRepository.ts";
import {
  createConfiguredReportsStore,
  isReportType,
  normalizeReportRange,
  type ReportsStore,
  type ReportType,
} from "./server/db/reportsRepository.ts";
import {
  createConfiguredHousekeepingStore,
  type HousekeepingStore,
} from "./server/db/housekeepingRepository.ts";
import { createConfiguredRatesStore, type RatesStore } from "./server/db/ratesRepository.ts";
import { createBookingEngineStore, type BookingEngineStore } from "./server/db/bookingEngineRepository.ts";
import {
  createConfiguredCommunicationAutomationStore,
  type CommunicationAutomationDrainSummary,
  type CommunicationAutomationStore,
  type CommunicationEventType,
} from "./server/db/communicationAutomationRepository.ts";
import {
  createConfiguredCommercialRequestStore,
  type CommercialRequestStore,
} from "./server/db/commercialRequestsRepository.ts";
import {
  createConfiguredApprovalRequestStore,
  type ApprovalRequestStore,
  type ApprovalStatus,
} from "./server/db/approvalRequestsRepository.ts";
import {
  createConfiguredInternalUsersStore,
  type InternalUserMutationResult,
  type InternalUsersStore,
} from "./server/db/internalUsersRepository.ts";
import {
  createConfiguredBillingStore,
  type BillingStore,
} from "./server/db/billingRepository.ts";
import {
  createConfiguredLgpdRequestStore,
  type LgpdRequestStore,
} from "./server/db/lgpdRepository.ts";
import {
  createConfiguredUsersPermissionsStore,
  type UsersPermissionsStore,
} from "./server/db/usersPermissionsRepository.ts";
import {
  createConfiguredFnrhStore,
  type FnrhStore,
} from "./server/fnrh/fnrhService.ts";
import {
  createConfiguredAgentAuditStore,
} from "./server/agents/agentAuditRepository.ts";
import {
  createConfiguredAgentRecommendationsStore,
  type AgentRecommendationStatus,
  type AgentRecommendationsStore,
} from "./server/agents/recommendationsRepository.ts";
import {
  getAgentCenterSummary,
  listAgentCenterAudits,
  listAgentCenterPropertiesHealth,
  listAgentCenterRecommendations,
  listAgentCenterRuns,
  sanitizeAgentCenterResponse,
} from "./server/agents/agentCenter.ts";
import { getAgentLlmProviderStatus } from "./server/agents/providers.ts";
import { buildAgentModuleCoverageReport } from "./server/agents/moduleCoverage.ts";
import { runRoomixAgentChat } from "./server/agents/orchestrator.ts";
import { getPublicLlmConfig, runAgentReasoning } from "./server/agents/llmProvider.ts";
import type { AgentAuditStore, AgentStoreDependencies } from "./server/agents/types.ts";
import {
  closeAllPostgresPools,
  closePostgresPool,
  getDatabaseProvider,
  getMigrationDatabaseUrl,
  openOwnedPostgresPool,
} from "./server/db/database.ts";
import {
  getPasswordResetStore,
  makeScryptHash as makePasswordHash,
  validatePasswordPolicy,
} from "./server/db/passwordResetRepository.ts";
import { getClientInviteStore } from "./server/db/clientInviteRepository.ts";
import { sendEmail, isEmailConfigured, getEmailProviderInfo } from "./server/email/emailProvider.ts";
import {
  AUTH_COOKIE_NAME,
  type AuthContext,
  type Permission,
  SecurityError,
  asyncRoute,
  applyCors,
  buildAuthContext,
  buildSessionCookie,
  clearSessionCookie,
  createRateLimiter,
  csrfProtection,
  getClientIp,
  getCookieValue,
  hashAuthThrottleKey,
  getScopedPropertyContext,
  hasPermission,
  isMfaRequiredForUser,
  mfaLoginRequirement,
  encryptField,
  decryptField,
  normalizeAuthEmail,
  buildAuditEventKey,
  recordAuditEvent,
  resolveRequestedPropertyId,
  safeAuthUser,
  securityHeaders,
  sendError,
  setAuditPersistenceSink,
  validateWebhookSignature,
  validatePasswordPolicy as validateStrongPasswordPolicy,
  verifyPasswordHash,
  isAgentActor,
} from "./server/security.ts";
import {
  buildOtpAuthUri,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  verifyTotp,
} from "./server/auth/totp.ts";
import { MFA_CHALLENGE_MAX_ATTEMPTS } from "./server/db/authRepository.ts";
import {
  canUseOperationalPulseForPlan,
  canUsePaymentGatewaysForPlan,
  canUseReportForPlan,
  canUseRoomixDirectAdvancedIntegrationsForPlan,
  getBlockedRoomixDirectAdvancedIntegrationFields,
  inventoryPosPlanIncluded,
  unlockedAdvancedReportsForPlan,
} from "./server/planGates.ts";
import {
  PreviewOnboardingOperationError,
  applyPreviewOnboardingMigration,
  inspectPreviewOnboardingReadiness,
} from "./server/customerOnboarding/previewOnboardingOps.ts";
import {
  extractServiceToken,
  resolveAgentServicePrincipal,
} from "./server/agentServicePrincipal.ts";
import {
  dispatchApprovedAction,
  listApprovalActionCatalog,
} from "./server/approvalDispatcher.ts";
import {
  createCustomerOnboardingService,
  type CustomerOnboardingService,
} from "./server/customerOnboarding/customerOnboardingService.ts";
import {
  createOwnerAccessService,
  OwnerAccessError,
  type OwnerAccessService,
} from "./server/ownerAccess/ownerAccessService.ts";
import {
  CustomerOnboardingError,
  type CustomerOnboardingInput,
} from "./server/customerOnboarding/customerOnboardingContract.ts";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let authStore: PersistentAuthStore | null = null;
let inventoryStore: InventoryStore | null = null;
let inventoryPosStore: InventoryPosStore | null = null;
let guestReservationStore: GuestReservationStore | null = null;
let reportsStore: ReportsStore | null = null;
let housekeepingStore: HousekeepingStore | null = null;
let ratesStore: RatesStore | null = null;
let bookingEngineStore: BookingEngineStore | null = null;
let paymentGatewayStore: PaymentGatewayStore | null = null;
let channelManagerOutboxStore: ChannelManagerOutboxStore | null = null;
let overbookingIncidentStore: OverbookingIncidentStore | null = null;
let channelManagerInboundStore: ChannelManagerInboundStore | null = null;
let communicationAutomationStore: CommunicationAutomationStore | null = null;
let commercialRequestStore: CommercialRequestStore | null = null;
let approvalRequestStore: ApprovalRequestStore | null = null;
let internalUsersStore: InternalUsersStore | null = null;
let billingStore: BillingStore | null = null;
let lgpdRequestStore: LgpdRequestStore | null = null;
let usersPermissionsStore: UsersPermissionsStore | null = null;
let fnrhStore: FnrhStore | null = null;
let agentAuditStore: AgentAuditStore | null = null;
let agentRecommendationsStore: AgentRecommendationsStore | null = null;
let customerOnboardingService: CustomerOnboardingService | null = null;
let ownerAccessService: OwnerAccessService | null = null;

// Lifetime of a login MFA challenge. Short by design: the operator should have
// their authenticator app open. Configurable but clamped (>=30s) in the store.
const MFA_LOGIN_CHALLENGE_TTL_SECONDS = Number(process.env.ROOMIX_MFA_CHALLENGE_TTL_SECONDS || 5 * 60);
const MFA_ENROLLMENT_CHALLENGE_METHOD = "totp_enroll";

const getAuthStore = () => {
  authStore ||= createConfiguredAuthStore();
  return authStore;
};

const getInventoryStore = () => {
  inventoryStore ||= createConfiguredInventoryStore();
  return inventoryStore;
};

const getInventoryPosStore = () => {
  inventoryPosStore ||= createConfiguredInventoryPosStore();
  return inventoryPosStore;
};

const getGuestReservationStore = () => {
  guestReservationStore ||= createConfiguredGuestReservationStore();
  return guestReservationStore;
};

const getReportsStore = () => {
  reportsStore ||= createConfiguredReportsStore();
  return reportsStore;
};

const getHousekeepingStore = () => {
  housekeepingStore ||= createConfiguredHousekeepingStore();
  return housekeepingStore;
};

const getRatesStore = () => {
  ratesStore ||= createConfiguredRatesStore();
  return ratesStore;
};

const getBookingEngineStore = () => {
  bookingEngineStore ||= createBookingEngineStore();
  return bookingEngineStore;
};

const getPaymentGatewayStore = () => {
  paymentGatewayStore ||= createConfiguredPaymentGatewayStore();
  return paymentGatewayStore;
};

const getChannelManagerOutboxStore = () => {
  channelManagerOutboxStore ||= createConfiguredChannelManagerOutboxStore();
  return channelManagerOutboxStore;
};

const getOverbookingIncidentStore = () => {
  overbookingIncidentStore ||= createConfiguredOverbookingIncidentStore();
  return overbookingIncidentStore;
};

const getChannelManagerInboundStore = () => {
  channelManagerInboundStore ||= createConfiguredChannelManagerInboundStore();
  return channelManagerInboundStore;
};

const getCommunicationAutomationStore = () => {
  communicationAutomationStore ||= createConfiguredCommunicationAutomationStore();
  return communicationAutomationStore;
};

const getCommercialRequestStore = () => {
  commercialRequestStore ||= createConfiguredCommercialRequestStore();
  return commercialRequestStore;
};

const getApprovalRequestStore = () => {
  approvalRequestStore ||= createConfiguredApprovalRequestStore();
  return approvalRequestStore;
};

const getInternalUsersStore = () => {
  internalUsersStore ||= createConfiguredInternalUsersStore();
  return internalUsersStore;
};

const getBillingStore = () => {
  billingStore ||= createConfiguredBillingStore();
  return billingStore;
};

const getLgpdRequestStore = () => {
  lgpdRequestStore ||= createConfiguredLgpdRequestStore();
  return lgpdRequestStore;
};

const getUsersPermissionsStore = () => {
  usersPermissionsStore ||= createConfiguredUsersPermissionsStore();
  return usersPermissionsStore;
};

const getFnrhStore = () => {
  fnrhStore ||= createConfiguredFnrhStore();
  return fnrhStore;
};

const getAgentAuditStore = () => {
  agentAuditStore ||= createConfiguredAgentAuditStore();
  return agentAuditStore;
};

const getAgentRecommendationsStore = () => {
  agentRecommendationsStore ||= createConfiguredAgentRecommendationsStore();
  return agentRecommendationsStore;
};

const getCustomerOnboardingService = () => {
  customerOnboardingService ||= createCustomerOnboardingService();
  return customerOnboardingService;
};

const getOwnerAccessService = () => {
  ownerAccessService ||= createOwnerAccessService();
  return ownerAccessService;
};

const getAgentStoreDependencies = (): AgentStoreDependencies => ({
  authStore: getAuthStore(),
  inventoryStore: getInventoryStore(),
  housekeepingStore: getHousekeepingStore(),
  guestReservationStore: getGuestReservationStore(),
  ratesStore: getRatesStore(),
  bookingEngineStore: getBookingEngineStore(),
  communicationAutomationStore: getCommunicationAutomationStore(),
  channelManagerOutboxStore: getChannelManagerOutboxStore(),
  paymentGatewayStore: getPaymentGatewayStore(),
  usersPermissionsStore: getUsersPermissionsStore(),
  fnrhStore: getFnrhStore(),
  auditStore: getAgentAuditStore(),
  recommendationsStore: getAgentRecommendationsStore(),
});

let lastCommunicationAutomationDrainSummary: CommunicationAutomationDrainSummary | null = null;

const safeCommunicationDrainSummary = (summary?: CommunicationAutomationDrainSummary | null) =>
  summary
    ? {
        startedAt: summary.startedAt,
        finishedAt: summary.finishedAt,
        lookaheadHours: summary.lookaheadHours,
        batchSize: summary.batchSize,
        scanned: summary.scanned,
        eligible: summary.eligible,
        emitted: summary.emitted,
        duplicates: summary.duplicates,
        failed: summary.failed,
        notificationsCreated: summary.notificationsCreated,
        outboxCreated: summary.outboxCreated,
        emailDelivery: {
          scanned: summary.emailDelivery.scanned,
          attempted: summary.emailDelivery.attempted,
          sent: summary.emailDelivery.sent,
          failed: summary.emailDelivery.failed,
          skipped: summary.emailDelivery.skipped,
          provider: summary.emailDelivery.provider,
          realSendEnabled: summary.emailDelivery.realSendEnabled,
        },
      }
    : null;

const roomixDirectTemplateRegistry = {
  "motor-1-classico": {
    label: "Motor 1 classico",
    root: path.resolve(process.cwd(), "motor 1 classico"),
    entry: path.join("src", "main.tsx"),
    productionIndex: path.resolve(process.cwd(), "dist", "booking-engine", "templates", "motor-1-classico", "index.html"),
  },
} as const;

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const toViteFsPath = (filePath: string) => `/@fs/${filePath.replace(/\\/g, "/")}`;

const serializeJsonForScript = (value: unknown) =>
  JSON.stringify(value).replace(/</g, "\\u003c");

const toIsoDate = (date: Date) => date.toISOString().slice(0, 10);

const addMonths = (date: Date, months: number) => {
  const next = new Date(date);
  next.setMonth(next.getMonth() + months);
  return next;
};

const resolveRoomixDirectPreviewConfig = ({
  propertyId,
  templateId,
  previewConfig,
}: {
  propertyId: string;
  templateId: string;
  previewConfig?: unknown;
}) =>
  previewConfig || {
    propertyId,
    templateId,
    preview: true,
    published: false,
    checkoutEnabled: false,
    reservationEnabled: false,
  };

const buildRoomixDirectPreviewSupport = (templateId: string, config: unknown) => `
    <style>
      html, body { margin: 0; min-height: 100%; }
      body { padding-top: 32px; }
      #roomix-preview-banner {
        position: fixed;
        top: 0;
        left: 0;
        right: 0;
        z-index: 2147483647;
        height: 32px;
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 12px;
        background: #fffbeb;
        border-bottom: 1px solid #f5d089;
        color: #78350f;
        font: 700 12px/1.2 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        letter-spacing: .04em;
        text-transform: uppercase;
      }
      #root #main-header { top: 32px !important; }
    </style>
    <script>
      window.ROOMIX_DIRECT_PREVIEW = true;
      window.ROOMIX_DIRECT_PREVIEW_CONFIG = ${serializeJsonForScript(config)};
      window.addEventListener("message", function(event) {
        if (event.origin !== window.location.origin) return;
        if (event.data && event.data.type === "ROOMIX_DIRECT_PREVIEW_CONFIG") {
          window.ROOMIX_DIRECT_PREVIEW_CONFIG = event.data.payload;
          window.dispatchEvent(new CustomEvent("roomix-direct-preview-config", { detail: event.data.payload }));
        }
      });
      document.addEventListener("submit", function(event) {
        event.preventDefault();
      }, true);
      document.addEventListener("click", function(event) {
        var target = event.target && event.target.closest ? event.target.closest("button,a") : null;
        if (!target) return;
        var label = (target.textContent || "").trim().toLowerCase();
        var href = target.getAttribute && target.getAttribute("href");
        var blockedAction = /reserv|finalizar|checkout|pagamento/.test(label);
        var externalLink = href && href !== "#" && !href.startsWith("#");
        if (externalLink) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        if (blockedAction) {
          event.preventDefault();
        }
      }, true);
    </script>`;

const roomixDirectPreviewBanner = `<div id="roomix-preview-banner">Preview interno - nao publicado</div>`;

const injectRoomixDirectPreviewSupport = (html: string, templateId: string, config: unknown) => {
  const title = `<title>Roomix Direct Preview - ${escapeHtml(templateId)}</title>`;
  let nextHtml = html.replace(/<title>.*?<\/title>/i, title);
  if (nextHtml === html) {
    nextHtml = nextHtml.replace(/<head([^>]*)>/i, `<head$1>\n    ${title}`);
  }
  nextHtml = nextHtml.replace(/<\/head>/i, `${buildRoomixDirectPreviewSupport(templateId, config)}\n  </head>`);
  if (!/id=["']roomix-preview-banner["']/.test(nextHtml)) {
    nextHtml = nextHtml.replace(/<body([^>]*)>/i, `<body$1>\n    ${roomixDirectPreviewBanner}`);
  }
  return nextHtml;
};

const buildRoomixDirectDevTemplateHtml = ({
  entryPath,
  propertyId,
  templateId,
  previewConfig,
}: {
  entryPath: string;
  propertyId: string;
  templateId: string;
  previewConfig?: unknown;
}) => {
  const config = resolveRoomixDirectPreviewConfig({ propertyId, templateId, previewConfig });
  return `<!doctype html>
<html lang="pt-BR">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Roomix Direct Preview - ${escapeHtml(templateId)}</title>
${buildRoomixDirectPreviewSupport(templateId, config)}
  </head>
  <body>
    ${roomixDirectPreviewBanner}
    <div id="root"></div>
    <script type="module">
      import RefreshRuntime from "/@react-refresh";
      RefreshRuntime.injectIntoGlobalHook(window);
      window.$RefreshReg$ = function() {};
      window.$RefreshSig$ = function() { return function(type) { return type; }; };
      window.__vite_plugin_react_preamble_installed__ = true;
    </script>
    <script type="module" src="${escapeHtml(toViteFsPath(entryPath))}"></script>
  </body>
</html>`;
};

const buildRoomixDirectProductionTemplateHtml = ({
  indexPath,
  propertyId,
  templateId,
  previewConfig,
}: {
  indexPath: string;
  propertyId: string;
  templateId: string;
  previewConfig?: unknown;
}) => {
  const config = resolveRoomixDirectPreviewConfig({ propertyId, templateId, previewConfig });
  const html = fs.readFileSync(indexPath, "utf8");
  return injectRoomixDirectPreviewSupport(html, templateId, config);
};

const buildRoomixDirectTemplateHtml = ({
  template,
  propertyId,
  templateId,
  previewConfig,
}: {
  template: (typeof roomixDirectTemplateRegistry)[keyof typeof roomixDirectTemplateRegistry];
  propertyId: string;
  templateId: string;
  previewConfig?: unknown;
}) => {
  if (process.env.NODE_ENV === "production") {
    if (!fs.existsSync(template.productionIndex)) return null;
    return buildRoomixDirectProductionTemplateHtml({
      indexPath: template.productionIndex,
      propertyId,
      templateId,
      previewConfig,
    });
  }

  const entryPath = path.resolve(template.root, template.entry);
  if (!fs.existsSync(template.root) || !fs.existsSync(entryPath)) return null;
  return buildRoomixDirectDevTemplateHtml({ entryPath, propertyId, templateId, previewConfig });
};

const buildRoomixDirectPreviewConfig = async (
  context: AuthContext,
  property: { id?: string; name?: string } | null | undefined,
  propertyId: string,
  templateId: string,
) => {
  const settings = await getBookingEngineStore().getSettings(propertyId);
  const start = new Date();
  const rateRange = {
    startDate: toIsoDate(start),
    endDate: toIsoDate(addMonths(start, 6)),
  };
  let roomTypes: unknown[] = [];
  let rateCalendar: unknown[] = [];
  let ratesStatus: "loaded" | "empty" | "error" = "empty";
  let ratesError: string | null = null;

  try {
    roomTypes = await getInventoryStore().listRoomTypes(context, propertyId);
  } catch {
    roomTypes = [];
  }

  try {
    rateCalendar = await getRatesStore().getRateCalendar(context, propertyId, rateRange);
    ratesStatus = rateCalendar.length > 0 ? "loaded" : "empty";
  } catch (error) {
    ratesStatus = "error";
    ratesError = error instanceof Error ? error.message : "Tarifas indisponiveis.";
  }

  return {
    propertyId,
    templateId,
    preview: true,
    published: false,
    checkoutEnabled: false,
    reservationEnabled: false,
    propertyName: settings.content?.commercialName || property?.name || "Propriedade",
    settings,
    roomTypes,
    rateCalendar,
    availabilityEndpoint: `/api/properties/${encodeURIComponent(propertyId)}/roomix-direct/availability`,
    reservationEndpoint: `/api/properties/${encodeURIComponent(propertyId)}/roomix-direct/reservations`,
    rates: {
      status: ratesStatus,
      error: ratesError,
      range: rateRange,
    },
  };
};

const canManageManualPayments = (context?: AuthContext) =>
  Boolean(
    context &&
      ["SUPER_ADMIN_ROOMIX", "TENANT_OWNER", "PROPERTY_ADMIN", "MANAGER"].includes(context.securityRole),
  );

const normalizeDeadlineHours = (value: unknown, fallback = 24) => {
  const hours = Number(value);
  return Number.isFinite(hours) && hours > 0 && hours <= 720 ? Math.round(hours) : fallback;
};

const getRoomixDirectManualMethods = (paymentConfig: Record<string, unknown>) => {
  const methods: string[] = [];
  if (paymentConfig.pixManual) methods.push("pix_manual");
  if (paymentConfig.bankTransfer) methods.push("bank_transfer");
  if (paymentConfig.deposit) methods.push("deposit");
  if (paymentConfig.cardAtProperty) methods.push("card_at_property");
  if (paymentConfig.payAtProperty) methods.push("pay_at_property");
  if (paymentConfig.externalPaymentLink) methods.push("external_link");
  return methods.length ? methods : ["other"];
};

const prepareRoomixDirectManualPaymentPayload = async (propertyId: string, body: Record<string, unknown>) => {
  const payload = { ...body };
  const source = String(payload.source || payload.channel || "").toLowerCase().trim();
  if (source !== "roomix_direct") return payload;

  const settings = await getBookingEngineStore().getSettings(propertyId);
  const paymentConfig = (settings.paymentConfig || {}) as Record<string, unknown>;
  if (paymentConfig.gatewayConfigured) return payload;

  const deadlineHours = normalizeDeadlineHours(
    paymentConfig.paymentDeadlineHours ?? paymentConfig.autoCancelHours,
    24,
  );
  const methods = getRoomixDirectManualMethods(paymentConfig);
  const dueAt = new Date(Date.now() + deadlineHours * 60 * 60 * 1000).toISOString();
  const metadata =
    payload.metadata && typeof payload.metadata === "object" && !Array.isArray(payload.metadata)
      ? payload.metadata as Record<string, unknown>
      : {};

  return {
    ...payload,
    source: "roomix_direct",
    status: payload.status || "pending",
    paymentStatus: payload.paymentStatus || payload.payment_status || "manual_pending",
    paymentDueAt: payload.paymentDueAt || payload.payment_due_at || dueAt,
    manualPaymentMethod: payload.manualPaymentMethod || payload.manual_payment_method || methods[0],
    metadata: {
      ...metadata,
      roomixDirectManualPayment: true,
      paymentDeadlineHours: deadlineHours,
      depositPercent: paymentConfig.depositPercent ?? null,
      depositCustomValue: paymentConfig.depositCustomValue ?? null,
      manualPaymentMethods: methods,
      futureEvent: "reservation_cancelled_payment_timeout",
    },
  };
};

const ROOMIX_DIRECT_BLOCKING_STATUSES = new Set(["pending", "confirmed", "pre_checkin", "checked_in", "in_stay", "blocked"]);
const ROOMIX_DIRECT_SELLABLE_HOUSEKEEPING_STATUSES = new Set(["clean", "inspected"]);
const ROOMIX_DIRECT_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

type RoomixDirectAvailabilityQuery = {
  checkIn: string;
  checkOut: string;
  adults: number;
  children: number;
  roomTypeId?: string;
};

type RoomixDirectAvailableUnit = {
  roomId: string;
  roomName: string;
  roomNumber: string;
};

type RoomixDirectAvailableRoomType = {
  roomTypeId: string;
  name: string;
  publicName: string;
  description: string | null;
  publicDescription: string | null;
  capacityAdults: number;
  capacityChildren: number;
  maxOccupancy: number;
  photos: string[];
  amenityIds: string[];
  amenities: string[];
  availableUnits: RoomixDirectAvailableUnit[];
  availableUnitCount: number;
  totalUnits: number;
  pricePerNight: number | null;
  totalPrice: number | null;
  currency: string;
  minNights: number;
  isAvailable: boolean;
  unavailableReason: string | null;
  warnings: string[];
  rateDates: Array<{
    date: string;
    amount: number | null;
    sourceLabel?: string;
    minNights: number;
    stopSell: boolean;
    missingRate: boolean;
  }>;
};

type RoomixDirectAvailabilityResult = {
  propertyId: string;
  checkIn: string;
  checkOut: string;
  adults: number;
  children: number;
  nights: number;
  currency: string;
  status: "ready" | "empty";
  roomTypes: RoomixDirectAvailableRoomType[];
  warnings: string[];
  services: {
    status: "not_configured" | "configured" | "pos_not_connected";
    items: Array<{ id: string; label: string; source: "booking_engine_settings" }>;
  };
  packages: Array<{ id: string; name: string; description?: string; active: boolean }>;
};

type RoomixDirectNotification = {
  id: string;
  propertyId: string;
  reservationId: string;
  source: "roomix_direct";
  title: string;
  summary: string;
  roomTypeName: string;
  checkIn: string;
  checkOut: string;
  totalAmount: number | null;
  currency: string;
  createdAt: string;
};

const roomixDirectNotifications: RoomixDirectNotification[] = [];

const parseRoomixDirectDate = (value: unknown, code: string) => {
  const text = String(value || "").trim();
  if (!ROOMIX_DIRECT_DATE_RE.test(text)) throw new SecurityError(400, code);
  const date = new Date(`${text}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== text) {
    throw new SecurityError(400, code);
  }
  return date;
};

const toRoomixDirectDate = (date: Date) => date.toISOString().slice(0, 10);

const addRoomixDirectDays = (date: Date, days: number) => {
  const next = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  next.setUTCDate(next.getUTCDate() + days);
  return next;
};

const getRoomixDirectNightDates = (checkIn: Date, checkOut: Date) => {
  const nights = Math.round((checkOut.getTime() - checkIn.getTime()) / 86400000);
  if (!Number.isFinite(nights) || nights <= 0 || nights > 365) {
    throw new SecurityError(400, "ROOMIX_DIRECT_DATES_INVALID");
  }
  return Array.from({ length: nights }, (_, index) => toRoomixDirectDate(addRoomixDirectDays(checkIn, index)));
};

const normalizeRoomixDirectGuestCount = (value: unknown, fallback: number, code: string) => {
  const count = value === undefined || value === null || value === "" ? fallback : Number(value);
  if (!Number.isFinite(count) || count < 0 || count > 30) throw new SecurityError(400, code);
  return Math.round(count);
};

const normalizeRoomixDirectAvailabilityQuery = (input: Record<string, unknown>): RoomixDirectAvailabilityQuery => {
  const checkInDate = parseRoomixDirectDate(input.checkIn ?? input.check_in, "ROOMIX_DIRECT_CHECKIN_INVALID");
  const checkOutDate = parseRoomixDirectDate(input.checkOut ?? input.check_out, "ROOMIX_DIRECT_CHECKOUT_INVALID");
  getRoomixDirectNightDates(checkInDate, checkOutDate);
  return {
    checkIn: toRoomixDirectDate(checkInDate),
    checkOut: toRoomixDirectDate(checkOutDate),
    adults: normalizeRoomixDirectGuestCount(input.adults, 1, "ROOMIX_DIRECT_ADULTS_INVALID"),
    children: normalizeRoomixDirectGuestCount(input.children, 0, "ROOMIX_DIRECT_CHILDREN_INVALID"),
    roomTypeId: typeof input.roomTypeId === "string" && input.roomTypeId.trim() ? input.roomTypeId.trim() : undefined,
  };
};

const roomixDirectOverlaps = (
  reservation: { checkInDate: string; checkOutDate: string },
  query: Pick<RoomixDirectAvailabilityQuery, "checkIn" | "checkOut">,
) => reservation.checkInDate < query.checkOut && reservation.checkOutDate > query.checkIn;

const reservationBlocksRoomixDirectAvailability = (
  reservation: { status: string },
  pendingBlocksAvailability: boolean,
) => {
  if (!ROOMIX_DIRECT_BLOCKING_STATUSES.has(String(reservation.status))) return false;
  if (String(reservation.status) === "pending" && !pendingBlocksAvailability) return false;
  return true;
};

const sanitizeRoomixDirectMetadata = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const safe: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (/tenant|organization|workspace|property|password|token|secret|credential|card|cvv|pan/i.test(key)) continue;
    if (entry === undefined || typeof entry === "function") continue;
    if (entry && typeof entry === "object" && !Array.isArray(entry)) {
      safe[key] = sanitizeRoomixDirectMetadata(entry);
    } else if (Array.isArray(entry)) {
      safe[key] = entry.slice(0, 20).map((item) =>
        item && typeof item === "object" ? sanitizeRoomixDirectMetadata(item) : item,
      );
    } else {
      safe[key] = entry;
    }
  }
  return JSON.stringify(safe).length > 4096 ? {} : safe;
};

const buildRoomixDirectAvailability = async (
  context: AuthContext,
  propertyId: string,
  rawQuery: Record<string, unknown>,
): Promise<RoomixDirectAvailabilityResult> => {
  const query = normalizeRoomixDirectAvailabilityQuery(rawQuery);
  const checkInDate = parseRoomixDirectDate(query.checkIn, "ROOMIX_DIRECT_CHECKIN_INVALID");
  const checkOutDate = parseRoomixDirectDate(query.checkOut, "ROOMIX_DIRECT_CHECKOUT_INVALID");
  const nightDates = getRoomixDirectNightDates(checkInDate, checkOutDate);
  const rateEndDate = nightDates[nightDates.length - 1] || query.checkIn;
  const property = await getInventoryStore().getProperty(context, propertyId);
  const settings = await getBookingEngineStore().getSettings(propertyId);
  const salesRules = (settings.salesRules || {}) as Record<string, unknown>;
  const roomsDisplay = Array.isArray(settings.roomsDisplay) ? settings.roomsDisplay : [];
  const roomDisplaysByType = new Map(roomsDisplay.map((display) => [display.roomTypeId, display]));
  const explicitVisibleRoomTypeIds = Array.isArray(salesRules.visibleRoomTypeIds)
    ? new Set(salesRules.visibleRoomTypeIds.filter((id): id is string => typeof id === "string" && Boolean(id.trim())))
    : null;
  const configuredRoomTypes = roomsDisplay.length > 0 ? new Set(roomsDisplay.map((display) => display.roomTypeId)) : null;
  const pendingBlocksAvailability =
    salesRules.pendingBlocksAvailability === false || salesRules.holdPendingAvailability === false ? false : true;
  const childrenAllowed = salesRules.allowChildren !== false;
  const maxNights = Number(salesRules.maxNights || 0);
  const minNightsFromSettings = Number(salesRules.minNights || 0);
  const warnings: string[] = [];

  if (maxNights > 0 && nightDates.length > maxNights) {
    warnings.push(`Periodo maior que o maximo configurado de ${maxNights} noite(s).`);
  }
  if (!childrenAllowed && query.children > 0) {
    warnings.push("Esta propriedade nao aceita criancas nas reservas diretas.");
  }

  const [roomTypes, rooms, reservations, rateCalendar] = await Promise.all([
    getInventoryStore().listRoomTypes(context, propertyId),
    getInventoryStore().listRooms(context, propertyId),
    getGuestReservationStore().listReservations(context, propertyId),
    getRatesStore().getRateCalendar(context, propertyId, {
      startDate: query.checkIn,
      endDate: rateEndDate,
      scopeType: "room_type",
      roomTypeIds: query.roomTypeId ? [query.roomTypeId] : undefined,
    }),
  ]);

  const rateCellsByRoomType = new Map<string, Map<string, (typeof rateCalendar)[number]>>();
  for (const cell of rateCalendar) {
    if (!cell.roomTypeId || !cell.date) continue;
    if (!rateCellsByRoomType.has(cell.roomTypeId)) rateCellsByRoomType.set(cell.roomTypeId, new Map());
    rateCellsByRoomType.get(cell.roomTypeId)!.set(cell.date, cell);
  }

  const amenitiesById = new Map(
    (settings.amenities || [])
      .filter((amenity) => amenity.enabled !== false)
      .map((amenity) => [amenity.id, amenity.name]),
  );

  const roomTypeResults = roomTypes
    .filter((roomType) => roomType.status === "active")
    .filter((roomType) => !query.roomTypeId || roomType.id === query.roomTypeId)
    .filter((roomType) => !explicitVisibleRoomTypeIds || explicitVisibleRoomTypeIds.has(roomType.id))
    .filter((roomType) => {
      if (!configuredRoomTypes) return true;
      const display = roomDisplaysByType.get(roomType.id);
      return Boolean(display && display.enabled !== false);
    })
    .map<RoomixDirectAvailableRoomType>((roomType) => {
      const display = roomDisplaysByType.get(roomType.id);
      const totalGuests = query.adults + query.children;
      const rateMap = rateCellsByRoomType.get(roomType.id) || new Map();
      const rateDates = nightDates.map((date) => {
        const cell = rateMap.get(date);
        return {
          date,
          amount: typeof cell?.finalAmount === "number" ? cell.finalAmount : null,
          sourceLabel: cell?.sourceLabel,
          minNights: Math.max(1, Number(cell?.minNights || minNightsFromSettings || 1)),
          stopSell: Boolean(cell?.restrictions?.stopSell),
          missingRate: !cell || Boolean(cell.isMissingRate) || cell.finalAmount === null,
        };
      });
      const minNights = Math.max(1, minNightsFromSettings || 1, ...rateDates.map((date) => date.minNights));
      const missingRate = rateDates.some((date) => date.missingRate);
      const stopSell = rateDates.some((date) => date.stopSell);
      const totalPrice = missingRate || stopSell ? null : rateDates.reduce((sum, date) => sum + Number(date.amount || 0), 0);
      const roomTypeRooms = rooms.filter((room) => room.roomTypeId === roomType.id);
      const sellableRooms = roomTypeRooms.filter(
        (room) =>
          room.status === "active" &&
          room.isActive &&
          room.maintenanceStatus === "ok" &&
          ROOMIX_DIRECT_SELLABLE_HOUSEKEEPING_STATUSES.has(room.housekeepingStatus),
      );
      const availableUnits = sellableRooms
        .filter((room) => {
          const hasConflict = reservations.some(
            (reservation) =>
              reservation.roomId === room.id &&
              reservationBlocksRoomixDirectAvailability(reservation, pendingBlocksAvailability) &&
              roomixDirectOverlaps(reservation, query),
          );
          return !hasConflict;
        })
        .map((room) => ({
          roomId: room.id,
          roomName: room.name || room.number,
          roomNumber: room.number,
        }));

      const roomWarnings: string[] = [];
      let unavailableReason: string | null = null;
      if (totalGuests > roomType.maxOccupancy) unavailableReason = "Capacidade insuficiente para a quantidade de hospedes.";
      else if (!childrenAllowed && query.children > 0) unavailableReason = "Criancas nao estao habilitadas para o motor.";
      else if (nightDates.length < minNights) unavailableReason = `Minimo de ${minNights} noite(s) para este periodo.`;
      else if (maxNights > 0 && nightDates.length > maxNights) unavailableReason = `Maximo de ${maxNights} noite(s) para este motor.`;
      else if (missingRate) unavailableReason = "Tarifa indisponivel ou nao configurada no periodo.";
      else if (stopSell) unavailableReason = "Periodo com stop sell ou restricao comercial.";
      else if (availableUnits.length === 0) unavailableReason = "Sem unidades livres, limpas e operacionais neste periodo.";

      if (roomTypeRooms.length > sellableRooms.length) {
        roomWarnings.push("Unidades sujas, bloqueadas ou em manutencao nao sao oferecidas no Roomix Direct.");
      }
      if (reservations.some((reservation) => reservation.roomTypeId === roomType.id && roomixDirectOverlaps(reservation, query))) {
        roomWarnings.push("Reservas PMS/OTA existentes ja bloqueiam parte da disponibilidade deste periodo.");
      }

      const amenityIds = display?.amenityIds || [];
      return {
        roomTypeId: roomType.id,
        name: roomType.name,
        publicName: display?.publicName || roomType.name,
        description: roomType.description,
        publicDescription: display?.publicDescription || roomType.description,
        capacityAdults: roomType.capacityAdults,
        capacityChildren: roomType.capacityChildren,
        maxOccupancy: roomType.maxOccupancy,
        photos: (display?.photos || []).filter(Boolean),
        amenityIds,
        amenities: amenityIds.map((id) => amenitiesById.get(id)).filter((item): item is string => Boolean(item)),
        availableUnits,
        availableUnitCount: availableUnits.length,
        totalUnits: roomTypeRooms.length,
        pricePerNight: totalPrice === null ? null : Math.round((totalPrice / nightDates.length) * 100) / 100,
        totalPrice: totalPrice === null ? null : Math.round(totalPrice * 100) / 100,
        currency: property.currency || "BRL",
        minNights,
        isAvailable: !unavailableReason,
        unavailableReason,
        warnings: roomWarnings,
        rateDates,
      };
    });

  const additionalServices = Array.isArray(salesRules.additionalServices)
    ? salesRules.additionalServices.filter((item): item is string => typeof item === "string" && Boolean(item.trim()))
    : [];
  const packages = Array.isArray(salesRules.packages)
    ? salesRules.packages
        .filter((item): item is { id: string; name: string; description?: string; active: boolean } =>
          Boolean(item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string" && typeof (item as { name?: unknown }).name === "string"),
        )
        .map((item) => ({ id: item.id, name: item.name, description: item.description, active: item.active !== false }))
    : [];

  return {
    propertyId,
    checkIn: query.checkIn,
    checkOut: query.checkOut,
    adults: query.adults,
    children: query.children,
    nights: nightDates.length,
    currency: property.currency || "BRL",
    status: roomTypeResults.length > 0 ? "ready" : "empty",
    roomTypes: roomTypeResults,
    warnings,
    services: {
      status: additionalServices.length > 0 ? "configured" : "not_configured",
      items: additionalServices.map((label, index) => ({
        id: `direct-addon-${index + 1}`,
        label,
        source: "booking_engine_settings",
      })),
    },
    packages,
  };
};

const pickRoomixDirectRoomType = (
  availability: RoomixDirectAvailabilityResult,
  roomTypeId: unknown,
  roomId?: unknown,
) => {
  const requestedRoomTypeId = String(roomTypeId || "").trim();
  if (!requestedRoomTypeId) throw new SecurityError(400, "ROOMIX_DIRECT_ROOM_TYPE_REQUIRED");
  const roomType = availability.roomTypes.find((item) => item.roomTypeId === requestedRoomTypeId);
  if (!roomType) throw new SecurityError(404, "ROOM_TYPE_NOT_FOUND");
  if (!roomType.isAvailable) throw new SecurityError(409, "ROOMIX_DIRECT_ROOM_TYPE_UNAVAILABLE");
  const requestedRoomId = String(roomId || "").trim();
  const unit = requestedRoomId
    ? roomType.availableUnits.find((item) => item.roomId === requestedRoomId)
    : roomType.availableUnits[0];
  if (!unit) throw new SecurityError(409, "ROOMIX_DIRECT_ROOM_UNAVAILABLE");
  return { roomType, unit };
};

const normalizeRoomixDirectGuestPayload = (body: Record<string, unknown>) => {
  const guest = body.guest && typeof body.guest === "object" && !Array.isArray(body.guest)
    ? (body.guest as Record<string, unknown>)
    : {};
  return {
    fullName: guest.fullName ?? guest.full_name ?? body.fullName ?? body.full_name ?? body.guestName ?? body.name,
    email: guest.email ?? body.email,
    phone: guest.phone ?? body.phone,
    documentType: guest.documentType ?? guest.document_type ?? body.documentType ?? body.document_type,
    documentNumber: guest.documentNumber ?? guest.document_number ?? body.documentNumber ?? body.document_number,
    country: guest.country ?? body.country,
    notes: guest.notes ?? body.guestNotes,
  };
};

const pushRoomixDirectNotification = (notification: Omit<RoomixDirectNotification, "id" | "createdAt">) => {
  const item: RoomixDirectNotification = {
    ...notification,
    id: `direct-note-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    createdAt: new Date().toISOString(),
  };
  roomixDirectNotifications.unshift(item);
  if (roomixDirectNotifications.length > 200) roomixDirectNotifications.splice(200);
  return item;
};

const listRoomixDirectNotifications = (propertyId: string) =>
  roomixDirectNotifications
    .filter((notification) => notification.propertyId === propertyId)
    .slice(0, 20);

const toPublicPaymentConnection = (connection: Record<string, unknown>) => {
  const {
    accessTokenEncrypted,
    refreshTokenEncrypted,
    publicKeyEncrypted,
    secretsEncrypted,
    ...publicConnection
  } = connection;
  return {
    ...publicConnection,
    hasAccessToken: Boolean(accessTokenEncrypted),
    hasRefreshToken: Boolean(refreshTokenEncrypted),
    hasPublicKey: Boolean(publicKeyEncrypted),
    hasSecrets: Boolean(secretsEncrypted),
  };
};

const buildPaymentSystemContext = (payment: PaymentRecord): AuthContext => ({
  user: {
    id: "system-roomix-payments",
    name: "Roomix Payments",
    email: "payments@roomix.local",
    role: "SUPER_ADMIN_ROOMIX",
    securityRole: "SUPER_ADMIN_ROOMIX",
    passwordHash: "",
    tenantId: payment.tenantId,
    organizationId: payment.organizationId,
    workspaceId: "",
    propertyIds: [payment.propertyId],
    activePropertyId: payment.propertyId,
    sessionVersion: 1,
  },
  actorUserId: "system-roomix-payments",
  tenantId: payment.tenantId,
  organizationId: payment.organizationId,
  workspaceId: "",
  role: "SUPER_ADMIN_ROOMIX",
  securityRole: "SUPER_ADMIN_ROOMIX",
  permissions: ["reservations:read", "reservations:write"],
  allowedPropertyIds: [payment.propertyId],
  activePropertyId: payment.propertyId,
  canAccessAllProperties: true,
  resolvedPropertyId: payment.propertyId,
});

const syncReservationFromGatewayPayment = async (payment: PaymentRecord) => {
  if (!payment.reservationId) return;
  const context = buildPaymentSystemContext(payment);
  const reservation = await getGuestReservationStore().getReservation(
    context,
    payment.propertyId,
    payment.reservationId,
  );
  if (payment.status === "approved") {
    const total = Number(reservation.totalAmount || 0);
    const nextPaid = Math.max(
      0,
      Math.round((Number(reservation.paidAmount || 0) + payment.amount) * 100) / 100,
    );
    await getGuestReservationStore().updateReservation(context, payment.propertyId, payment.reservationId, {
      paidAmount: total > 0 ? Math.min(total, nextPaid) : nextPaid,
      paymentStatus: total > 0 && nextPaid >= total ? "paid" : reservation.paymentStatus,
      paymentConfirmedAt: new Date().toISOString(),
      paymentConfirmedByUserId: "payment-webhook",
      manualPaymentReference: payment.externalReference || payment.internalReference,
    });
    await getCommunicationAutomationStore()
      .emitReservationEvent(context, payment.propertyId, {
        eventType: "reservation.payment_confirmed",
        reservationId: payment.reservationId,
        metadata: { source: "payment_webhook", provider: payment.gatewayProvider, paymentId: payment.id },
      })
      .catch((error) => {
        if (process.env.NODE_ENV !== "test") {
          console.warn("[COMMUNICATION_EVENT_SKIPPED]", error instanceof Error ? error.message : "unknown");
        }
      });
    return;
  }
  if (["rejected", "cancelled", "expired", "failed"].includes(payment.status)) {
    await getGuestReservationStore().updateReservation(context, payment.propertyId, payment.reservationId, {
      paymentStatus: payment.status === "expired" ? "expired" : reservation.paymentStatus,
      cancellationReason: payment.status === "expired" ? "payment_timeout" : reservation.cancellationReason,
    });
    if (payment.status === "expired") {
      await getCommunicationAutomationStore()
        .emitReservationEvent(context, payment.propertyId, {
          eventType: "reservation.payment_timeout",
          reservationId: payment.reservationId,
          metadata: { source: "payment_webhook", provider: payment.gatewayProvider, paymentId: payment.id },
        })
        .catch((error) => {
          if (process.env.NODE_ENV !== "test") {
            console.warn("[COMMUNICATION_EVENT_SKIPPED]", error instanceof Error ? error.message : "unknown");
          }
        });
    }
  }
};

const closeAuthStore = async () => {
  if (!authStore) return;
  await authStore.close();
  authStore = null;
};

const closeInventoryStore = async () => {
  if (!inventoryStore) return;
  await inventoryStore.close();
  inventoryStore = null;
};

const closeInventoryPosStore = async () => {
  if (!inventoryPosStore) return;
  await inventoryPosStore.close();
  inventoryPosStore = null;
};

const closeGuestReservationStore = async () => {
  if (!guestReservationStore) return;
  await guestReservationStore.close();
  guestReservationStore = null;
};

const closeReportsStore = async () => {
  if (!reportsStore) return;
  await reportsStore.close();
  reportsStore = null;
};

const closeHousekeepingStore = async () => {
  if (!housekeepingStore) return;
  await housekeepingStore.close();
  housekeepingStore = null;
};

const closeRatesStore = async () => {
  if (!ratesStore) return;
  await ratesStore.close();
  ratesStore = null;
};

const closeBookingEngineStore = async () => {
  if (!bookingEngineStore) return;
  await bookingEngineStore.close();
  bookingEngineStore = null;
};

const closePaymentGatewayStore = async () => {
  if (!paymentGatewayStore) return;
  await paymentGatewayStore.close();
  paymentGatewayStore = null;
};

const closeChannelManagerOutboxStore = async () => {
  if (!channelManagerOutboxStore) return;
  await channelManagerOutboxStore.close();
  channelManagerOutboxStore = null;
};

const closeCommunicationAutomationStore = async () => {
  if (!communicationAutomationStore) return;
  await communicationAutomationStore.close();
  communicationAutomationStore = null;
};

const closeUsersPermissionsStore = async () => {
  if (!usersPermissionsStore) return;
  await usersPermissionsStore.close();
  usersPermissionsStore = null;
};

const closeLgpdRequestStore = async () => {
  if (!lgpdRequestStore) return;
  await lgpdRequestStore.close();
  lgpdRequestStore = null;
};

const closeAgentAuditStore = async () => {
  if (!agentAuditStore) return;
  await agentAuditStore.close();
  agentAuditStore = null;
};

const closeAgentRecommendationsStore = async () => {
  if (!agentRecommendationsStore) return;
  await agentRecommendationsStore.close();
  agentRecommendationsStore = null;
};

const closeCustomerOnboardingService = async () => {
  if (!customerOnboardingService) return;
  await customerOnboardingService.close();
  customerOnboardingService = null;
};

const closeStores = async () => {
  await closeAuthStore();
  await closeInventoryStore();
  await closeInventoryPosStore();
  await closeGuestReservationStore();
  await closeReportsStore();
  await closeHousekeepingStore();
  await closeRatesStore();
  await closeBookingEngineStore();
  await closePaymentGatewayStore();
  await closeChannelManagerOutboxStore();
  await closeCommunicationAutomationStore();
  await closeLgpdRequestStore();
  await closeUsersPermissionsStore();
  await closeAgentAuditStore();
  await closeAgentRecommendationsStore();
  await closeCustomerOnboardingService();
  // End the shared Postgres pool(s) last, after every store released its clients.
  await closeAllPostgresPools();
};

const getSafeDatabaseProvider = () => {
  try {
    return getDatabaseProvider();
  } catch {
    return "unconfigured";
  }
};

process.once("SIGINT", () => {
  closeStores().finally(() => process.exit(0));
});
process.once("SIGTERM", () => {
  closeStores().finally(() => process.exit(0));
});

export async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT || process.env.API_PORT || 3000);
  const frontendOrigin = process.env.FRONTEND_ORIGIN || process.env.APP_URL || "";
  // Build the full allowlist of origins for CSRF and CORS.
  // The SaaS now serves multiple front-ends:
  //   • The SaaS UI itself (FRONTEND_ORIGIN / APP_URL).
  //   • The Platform Console at its own domain (VITE_PLATFORM_CONSOLE_URL).
  //   • Any extra origin allowlisted via EXTRA_ALLOWED_ORIGINS
  //     (comma-separated). Useful for staging URLs and the Railway
  //     auto-generated *.up.railway.app fallback.
  const allowedOrigins = [
    frontendOrigin,
    process.env.VITE_PLATFORM_CONSOLE_URL || "",
    ...String(process.env.EXTRA_ALLOWED_ORIGINS || "").split(","),
  ]
    .map((s) => String(s || "").trim().replace(/\/$/, ""))
    .filter(Boolean);
  const loginRateLimiter = createRateLimiter({
    windowMs: Number(process.env.ROOMIX_LOGIN_RATE_LIMIT_WINDOW_MS || 15 * 60 * 1000),
    max: Number(process.env.ROOMIX_LOGIN_RATE_LIMIT_MAX || 8),
    keyPrefix: "login",
  });
  const sensitiveRateLimiter = createRateLimiter({
    windowMs: Number(process.env.ROOMIX_SENSITIVE_RATE_LIMIT_WINDOW_MS || 60 * 1000),
    max: Number(process.env.ROOMIX_SENSITIVE_RATE_LIMIT_MAX || 120),
    keyPrefix: "api",
  });
  // Dedicated throttle for unauthenticated MFA-login verification. Tighter than
  // the generic login limiter because each request is a code-guess attempt.
  const mfaVerifyRateLimiter = createRateLimiter({
    windowMs: Number(process.env.ROOMIX_MFA_VERIFY_RATE_LIMIT_WINDOW_MS || 15 * 60 * 1000),
    max: Number(process.env.ROOMIX_MFA_VERIFY_RATE_LIMIT_MAX || 20),
    keyPrefix: "mfa-verify",
  });

  const recordPersistentAudit = async (
    req: express.Request,
    action: string,
    entityType: string,
    entityId?: string,
    metadata?: Record<string, unknown>,
  ) => {
    try {
      const context = req.security;
      // When the audited entity IS a property (e.g. "property_created"),
      // its `entityId` is the authoritative propertyId for this audit
      // row — overrides the caller's active/resolved property. Without
      // this, creating Property B while active on Property A landed the
      // audit on A's property_id and downstream lookups for B never
      // found it (broke the Console's "Ver informações completas"
      // diagnostic for newly-created properties).
      const auditPropertyId = entityType === "property" && entityId
        ? entityId
        : (context?.resolvedPropertyId || context?.activePropertyId);
      // An agent service principal is NOT a row in `users`, so it cannot be the
      // actor_user_id FK target. We still attribute the action to the agent by
      // recording actor_role = 'AGENT' and stamping its identity into metadata;
      // the immutable approval_requests.proposed_by_actor remains the
      // authoritative "which agent" anchor.
      const agentActor = isAgentActor(context);
      await getAuthStore().recordAudit({
        actorUserId: agentActor ? undefined : context?.actorUserId,
        actorRole: agentActor ? "AGENT" : context?.securityRole,
        tenantId: context?.tenantId,
        organizationId: context?.organizationId,
        propertyId: auditPropertyId,
        eventType: action,
        action,
        entityType,
        entityId,
        metadata: agentActor
          ? { ...(metadata || {}), agentActor: context?.actorUserId, agentId: context?.agentId }
          : metadata,
        ip: getClientIp(req),
        userAgent: String(req.headers["user-agent"] || ""),
      });
      req.persistedAuditKeys ||= new Set<string>();
      req.persistedAuditKeys.add(buildAuditEventKey(action, entityType, entityId));
    } catch (error) {
      if (process.env.NODE_ENV !== "test") {
        console.error("[AUDIT_PERSISTENCE_ERROR]", error instanceof Error ? error.message : "unknown");
      }
    }
  };

  setAuditPersistenceSink(async (event) => {
    await getAuthStore().recordAudit({
      actorUserId: event.actor_user_id,
      actorRole: event.actor_role,
      tenantId: event.tenant_id,
      organizationId: event.organization_id,
      propertyId: event.property_id,
      eventType: event.action,
      action: event.action,
      entityType: event.resource_type,
      entityId: event.resource_id,
      metadata: event.metadata,
      ip: event.ip,
      userAgent: String(event.user_agent || ""),
    });
  });

  const authenticatePersistentRequired = asyncRoute(async (req, res, next) => {
    let store: PersistentAuthStore;
    try {
      store = getAuthStore();
    } catch {
      sendError(res, 503, "AUTH_DATABASE_NOT_READY");
      return;
    }

    const result = await store.resolveSessionToken(getCookieValue(req.headers.cookie, AUTH_COOKIE_NAME));
    if (result.status !== "ok") {
      await store.recordAudit({
        actorUserId: result.userId,
        tenantId: result.tenantId,
        action: result.status === "expired" ? "session_expired" : "unauthenticated_request",
        entityType: "auth_session",
        entityId: result.sessionId,
        ip: getClientIp(req),
        userAgent: String(req.headers["user-agent"] || ""),
      });
      if (result.status === "expired" || result.status === "revoked") {
        res.setHeader("Set-Cookie", clearSessionCookie());
      }
      sendError(res, 401, "UNAUTHENTICATED");
      return;
    }

    req.security = buildAuthContext(result.user);
    next();
  });

  const requireDbPermission = (permission: Permission) =>
    asyncRoute(async (req, res, next) => {
      if (!req.security) {
        sendError(res, 401, "UNAUTHENTICATED");
        return;
      }
      if (!hasPermission(req.security, permission)) {
        await recordPersistentAudit(req, "authorization_denied", "permission", permission);
        recordAuditEvent(req, "authorization_denied", "permission", permission);
        sendError(res, 403, "FORBIDDEN");
        return;
      }
      next();
    });

  const requireDbAnyPermission = (permissions: Permission[]) =>
    asyncRoute(async (req, res, next) => {
      if (!req.security) {
        sendError(res, 401, "UNAUTHENTICATED");
        return;
      }
      if (!permissions.some((p) => hasPermission(req.security!, p))) {
        await recordPersistentAudit(req, "authorization_denied", "permissions", permissions.join(","));
        recordAuditEvent(req, "authorization_denied", "permissions", permissions.join(","));
        sendError(res, 403, "FORBIDDEN");
        return;
      }
      next();
    });

  const requireDbPropertyAccess = asyncRoute(async (req, res, next) => {
    if (!req.security) {
      sendError(res, 401, "UNAUTHENTICATED");
      return;
    }

    const requestedPropertyId = resolveRequestedPropertyId(req);
    try {
      const property = await getAuthStore().assertUserPropertyAccess(req.security, requestedPropertyId);
      req.security.resolvedPropertyId = property.id;
      req.security.organizationId = property.organization_id;
      req.security.workspaceId = property.workspace_id;
      next();
    } catch (error) {
      if (error instanceof SecurityError) {
        await recordPersistentAudit(req, "property_access_denied", "property", requestedPropertyId, {
          code: error.code,
          status: error.status,
        });
        recordAuditEvent(req, "security_error", "request", error.code, { status: error.status });
        sendError(res, error.status, error.code);
        return;
      }
      throw error;
    }
  });

  const sendChannelManagerError = (res: express.Response) => {
    if (isChannelManagerDisabled()) {
      sendError(res, 503, "CHANNEL_MANAGER_DISABLED");
      return;
    }
    sendError(res, 502, "CHANNEL_MANAGER_REQUEST_FAILED");
  };

  const sanitizeRoomixAgentPayload = (payload: unknown) => {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return {};
    const {
      tenantId: _tenantId,
      tenant_id: _tenant_id,
      organizationId: _organizationId,
      organization_id: _organization_id,
      workspaceId: _workspaceId,
      workspace_id: _workspace_id,
      propertyId: _propertyId,
      property_id: _property_id,
      externalPropertyId: _externalPropertyId,
      external_property_id: _external_property_id,
      ...safePayload
    } = payload as Record<string, unknown>;
    return safePayload;
  };

  const getChannelPropertyContext = (req: express.Request) =>
    getScopedPropertyContext(req.security!, req.params.propertyId);

  type ChannelPropertyContext = ReturnType<typeof getChannelPropertyContext> & {
    property: Awaited<ReturnType<InventoryStore["getProperty"]>>;
    propertyCode: string;
  };

  const getChannelManagerErrorCode = (error: unknown) => {
    const message = error instanceof Error ? error.message : "";
    return /^CHANNEL_MANAGER_[A-Z0-9_]+$/.test(message) ? message : "CHANNEL_MANAGER_UNAVAILABLE";
  };

  const buildChannelManagerDiagnostic = (error: unknown) => ({
    code: getChannelManagerErrorCode(error),
  });

  const buildUnavailableChannelSummary = (
    req: express.Request,
    propertyContext: ChannelPropertyContext,
    entitlement: ChannelManagerEntitlement,
    error: unknown,
  ) => {
    const code = getChannelManagerErrorCode(error);
    const disabled = code === "CHANNEL_MANAGER_DISABLED" || isChannelManagerDisabled();
    const notProvisioned = !disabled && code === "CHANNEL_MANAGER_404";
    const message = disabled
      ? "ROOMIX Channel Manager está desativado neste ambiente."
      : notProvisioned
      ? "ROOMIX Channel ainda não provisionado para esta propriedade."
      : "ROOMIX Channel Manager indisponível no momento.";
    const nextAction = disabled
      ? "Aguardar ativação segura da integração"
      : notProvisioned
      ? "Solicitar conexão de canais"
      : "Tentar novamente em instantes";
    const diagnostic =
      req.security?.securityRole === "SUPER_ADMIN_ROOMIX"
        ? {
            code,
            source: entitlement.source,
            externalPropertyId: propertyContext.externalPropertyId,
          }
        : undefined;

    return {
      propertyName: propertyContext.property.name || propertyContext.externalPropertyId,
      status: disabled ? "disabled" : notProvisioned ? "not_connected" : "blocked",
      readinessScore: 0,
      mappedUnitsCount: 0,
      totalUnitsCount: 0,
      activeChannels: 0,
      channelsInSetup: 0,
      blockedChannels: disabled || notProvisioned ? 0 : 1,
      lastSyncAt: "",
      lastHealthCheckAt: "",
      nextAction,
      alerts: [
        {
          id: "channel-manager-unavailable",
          severity: "warning",
          channel: "ROOMIX Channel",
          message,
          nextAction,
        },
      ],
      entitlements: [],
      channels: [],
      mapping: [],
      mode: readChannelManagerMode(),
      planIncluded: entitlement.included,
      planCode: entitlement.planCode,
      canRunPreflight: false,
      canTestConnection: false,
      canOpenAdvancedPanel: false,
      canRequestSetup: !disabled && notProvisioned,
      ...(diagnostic ? { diagnostic } : {}),
    };
  };

  const buildChannelManagerExternalPropertyId = (property: Awaited<ReturnType<InventoryStore["getProperty"]>>) =>
    `ROOMIX-${property.id.toUpperCase()}`;

  // Stable per-tenant workspace id sent to the Channel Manager. The CM
  // schema enforces 1 OmnicsWorkspace per tenantId (both fields are
  // @unique), so the SaaS must send the SAME workspaceId for every
  // property of the same tenant — otherwise the upsert collides.
  //
  // The SaaS internal inventory stores a per-property workspaceId of the
  // form `ws-${propertyId}`; that local value is fine for tenant
  // isolation inside the SaaS, but it cannot be used as the CM-side
  // external workspace id without breaking the contract.
  //
  // Priority: env var ROOMIX_DEFAULT_WORKSPACE_ID (set in production) →
  // otherwise derive from tenantId for deterministic per-tenant grouping.
  const buildChannelManagerExternalWorkspaceId = (tenantId: string) =>
    process.env.ROOMIX_DEFAULT_WORKSPACE_ID || `ws-${tenantId}`;

  const getProvisionedChannelPropertyContext = async (req: express.Request): Promise<ChannelPropertyContext> => {
    const scoped = getChannelPropertyContext(req);
    const property = await getInventoryStore().getProperty(req.security!, req.params.propertyId);
    const tenantId = property.tenantId || scoped.tenantId;
    return {
      ...scoped,
      tenantId,
      organizationId: property.organizationId || scoped.organizationId,
      // For all outbound Channel Manager calls, use the stable per-tenant
      // workspaceId. The per-property workspaceId stored locally on the SaaS
      // side (`ws-${propertyId}`) cannot be sent to the CM because the CM
      // enforces 1 OmnicsWorkspace per tenantId via @unique.
      workspaceId: buildChannelManagerExternalWorkspaceId(tenantId),
      externalPropertyId: buildChannelManagerExternalPropertyId(property),
      propertyCode: property.code || property.id,
      property,
    };
  };

  const ensureChannelManagerPropertyProvisioned = async (
    req: express.Request,
    propertyContext: ChannelPropertyContext,
  ) => {
    const property = propertyContext.property as typeof propertyContext.property & Record<string, unknown>;
    return channelManagerClient.provisionProperty({
      tenantId: propertyContext.tenantId,
      externalWorkspaceId: buildChannelManagerExternalWorkspaceId(propertyContext.tenantId),
      externalAccountId: propertyContext.organizationId,
      externalPropertyId: propertyContext.externalPropertyId,
      internalPropertyCode: property.code || property.id,
      propertyName: property.name,
      ownerName: req.security!.user.name,
      city: String(property.city || ""),
      state: String(property.state || ""),
      country: String(property.country || ""),
      units: [],
    });
  };

  const requireSuperadmin = (action: string) =>
    asyncRoute(async (req, res, next) => {
      if (!req.security || req.security.securityRole !== "SUPER_ADMIN_ROOMIX") {
        await recordPersistentAudit(req, `${action}_denied`, "channel_manager", req.params.propertyId, {
          reason: "superadmin_required",
        });
        recordAuditEvent(req, `${action}_denied`, "channel_manager", req.params.propertyId, {
          reason: "superadmin_required",
        });
        sendError(res, 403, "SUPERADMIN_REQUIRED");
        return;
      }
      next();
    });

  const requirePlatformSuperadmin = (action: string, resourceType = "platform") =>
    asyncRoute(async (req, res, next) => {
      if (!req.security || req.security.securityRole !== "SUPER_ADMIN_ROOMIX") {
        await recordPersistentAudit(req, `${action}_denied`, resourceType, req.params.requestId || "platform", {
          reason: "superadmin_required",
        });
        recordAuditEvent(req, `${action}_denied`, resourceType, req.params.requestId || "platform", {
          reason: "superadmin_required",
        });
        sendError(res, 403, "SUPERADMIN_REQUIRED");
        return;
      }
      next();
    });

  const auditInternalUserMutation = async (
    req: express.Request,
    action: string,
    result: InternalUserMutationResult,
    reason?: unknown,
  ) => {
    const cleanedReason = String(reason || "")
      .replace(/[\u0000-\u001F\u007F]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 500);
    await recordPersistentAudit(req, action, "user", result.user.id, {
      origin: "platform_console",
      targetUserId: result.user.id,
      targetEmailDomain: result.user.email.split("@")[1] || null,
      before: result.before,
      after: result.after,
      authInvalidated: result.sessionsRevoked,
      sessionsRevoked: result.sessionsRevoked,
      reason: cleanedReason || null,
    });
    recordAuditEvent(req, action, "user", result.user.id, {
      targetAccountType: result.after.accountType,
      targetStatus: result.after.status,
      sessionsRevoked: result.sessionsRevoked,
    });
  };

  const LGPD_PROPERTY_ROLES = new Set([
    "SUPER_ADMIN_ROOMIX",
    "TENANT_OWNER",
    "PROPERTY_ADMIN",
    "MANAGER",
  ]);

  const requireLgpdPropertyRole = (action: string) =>
    asyncRoute(async (req, res, next) => {
      if (!req.security) {
        sendError(res, 401, "UNAUTHENTICATED");
        return;
      }
      if (!LGPD_PROPERTY_ROLES.has(req.security.securityRole)) {
        await recordPersistentAudit(req, `${action}_denied`, "lgpd_request", req.params.requestId || req.params.propertyId, {
          reason: "role_not_allowed",
        });
        recordAuditEvent(req, `${action}_denied`, "lgpd_request", req.params.requestId || req.params.propertyId, {
          reason: "role_not_allowed",
        });
        sendError(res, 403, "FORBIDDEN");
        return;
      }
      next();
    });

  const auditLgpdRequest = async (
    req: express.Request,
    action: string,
    requestId: string,
    metadata: Record<string, unknown> = {},
  ) => {
    const safeMetadata = {
      propertyId: req.params.propertyId,
      ...metadata,
    };
    await recordPersistentAudit(req, action, "lgpd_request", requestId, safeMetadata);
    recordAuditEvent(req, action, "lgpd_request", requestId, safeMetadata);
  };

  const auditLgpdPropertyEntity = async (
    req: express.Request,
    action: string,
    entityType: string,
    entityId: string,
    metadata: Record<string, unknown> = {},
  ) => {
    const safeMetadata = {
      propertyId: req.params.propertyId,
      ...metadata,
    };
    await recordPersistentAudit(req, action, entityType, entityId, safeMetadata);
    recordAuditEvent(req, action, entityType, entityId, safeMetadata);
  };

  const requireChannelManagerIncluded = asyncRoute(async (req, res, next) => {
    const propertyId = req.params.propertyId;
    const entitlement = await getAuthStore().getChannelManagerEntitlement(req.security!, propertyId);
    (req as express.Request & { channelManagerEntitlement?: unknown }).channelManagerEntitlement = entitlement;
    if (!entitlement.included) {
      await recordPersistentAudit(req, "channel_manager_plan_denied", "property", propertyId, {
        reason: "channel_manager_not_included",
        source: entitlement.source,
        planCode: entitlement.planCode,
      });
      recordAuditEvent(req, "channel_manager_plan_denied", "property", propertyId, {
        reason: "channel_manager_not_included",
        source: entitlement.source,
        planCode: entitlement.planCode,
      });
      sendError(res, 403, "CHANNEL_MANAGER_NOT_INCLUDED");
      return;
    }
    next();
  });

  const requirePaymentGatewaysIncluded = asyncRoute(async (req, res, next) => {
    const propertyId = req.params.propertyId;
    if (req.security?.securityRole === "SUPER_ADMIN_ROOMIX") {
      next();
      return;
    }
    const property = await getInventoryStore().getProperty(req.security!, propertyId);
    const included = canUsePaymentGatewaysForPlan(propertyId, property.planTier);
    if (!included) {
      await recordPersistentAudit(req, "payment_gateways_plan_denied", "property", propertyId, {
        reason: "payment_gateways_not_enabled",
        planTier: property.planTier,
      });
      recordAuditEvent(req, "payment_gateways_plan_denied", "property", propertyId, {
        reason: "payment_gateways_not_enabled",
        planTier: property.planTier,
      });
      sendError(res, 403, "PAYMENT_GATEWAYS_NOT_ENABLED");
      return;
    }
    next();
  });

  const requireInventoryPosIncluded = asyncRoute(async (req, res, next) => {
    const propertyId = req.params.propertyId;
    const property = await getInventoryStore().getProperty(req.security!, propertyId);
    if (!inventoryPosPlanIncluded(property.planTier)) {
      await recordPersistentAudit(req, "inventory_pos_plan_denied", "property", propertyId, {
        reason: "inventory_pos_not_included",
        planTier: property.planTier,
      });
      recordAuditEvent(req, "inventory_pos_plan_denied", "property", propertyId, {
        reason: "inventory_pos_not_included",
        planTier: property.planTier,
      });
      sendError(res, 403, "INVENTORY_POS_NOT_INCLUDED");
      return;
    }
    next();
  });

  const assertRoomixDirectAdvancedIntegrationsAllowed = async (
    req: express.Request,
    res: express.Response,
    linkIntegrationPayload: unknown,
  ) => {
    const blockedFields = getBlockedRoomixDirectAdvancedIntegrationFields(linkIntegrationPayload);
    if (blockedFields.length === 0) return true;

    const propertyId = req.params.propertyId;
    const property = await getInventoryStore().getProperty(req.security!, propertyId);
    const included = canUseRoomixDirectAdvancedIntegrationsForPlan(propertyId, property.planTier);
    if (included) return true;

    await recordPersistentAudit(req, "roomix_direct_advanced_integrations_plan_denied", "booking_engine", propertyId, {
      reason: "roomix_direct_advanced_integrations_not_enabled",
      planTier: property.planTier,
      blockedFields,
    });
    recordAuditEvent(req, "roomix_direct_advanced_integrations_plan_denied", "booking_engine", propertyId, {
      reason: "roomix_direct_advanced_integrations_not_enabled",
      planTier: property.planTier,
      blockedFields,
    });
    sendError(res, 403, "ROOMIX_DIRECT_ADVANCED_INTEGRATIONS_NOT_ENABLED");
    return false;
  };

  const validateRoomixMappingTargets = async (req: express.Request, payload: Record<string, unknown>) => {
    const propertyId = req.params.propertyId;
    const [roomTypes, rooms] = await Promise.all([
      getInventoryStore().listRoomTypes(req.security!, propertyId),
      getInventoryStore().listRooms(req.security!, propertyId),
    ]);
    const roomTypeId = typeof payload.roomTypeId === "string" ? payload.roomTypeId : "";
    const roomId = typeof payload.roomId === "string" ? payload.roomId : "";
    if (roomTypeId && !roomTypes.some((roomType) => roomType.id === roomTypeId && roomType.propertyId === propertyId)) {
      throw new SecurityError(403, "ROOM_TYPE_FORBIDDEN");
    }
    if (roomId && !rooms.some((room) => room.id === roomId && room.propertyId === propertyId)) {
      throw new SecurityError(403, "ROOM_FORBIDDEN");
    }
  };

  const CONNECTION_INTAKE_SCOPE_FIELDS = new Set([
    "tenantId",
    "tenant_id",
    "organizationId",
    "organization_id",
    "workspaceId",
    "workspace_id",
    "externalPropertyId",
    "external_property_id",
  ]);
  const CONNECTION_INTAKE_SECRET_FIELDS = new Set([
    "password",
    "pass",
    "token",
    "serviceToken",
    "service_token",
    "secret",
    "clientSecret",
    "client_secret",
    "apiKey",
    "api_key",
    "authorization",
    "cookie",
    "session",
    "otp",
  ]);
  const CONNECTION_INTAKE_CHANNELS = ["BOOKING", "AIRBNB", "EXPEDIA", "HOSTELWORLD"] as const;

  const cleanConnectionText = (value: unknown, maxLength = 1000) => {
    if (value === undefined || value === null) return "";
    return String(value)
      .replace(/[\u0000-\u001F\u007F]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, maxLength);
  };

  const sanitizeConnectionIntakeValue = (value: unknown, depth = 0): unknown => {
    if (depth > 8) return undefined;
    if (Array.isArray(value)) {
      return value
        .map((item) => sanitizeConnectionIntakeValue(item, depth + 1))
        .filter((item) => item !== undefined);
    }
    if (!value || typeof value !== "object") {
      return typeof value === "string" ? cleanConnectionText(value, 2000) : value;
    }

    const sanitized: Record<string, unknown> = {};
    for (const [key, nestedValue] of Object.entries(value as Record<string, unknown>)) {
      if (CONNECTION_INTAKE_SCOPE_FIELDS.has(key) || CONNECTION_INTAKE_SECRET_FIELDS.has(key)) continue;
      const sanitizedValue = sanitizeConnectionIntakeValue(nestedValue, depth + 1);
      if (sanitizedValue !== undefined) sanitized[key] = sanitizedValue;
    }
    return sanitized;
  };

  const normalizeConnectionChannelCode = (value: unknown) => {
    const normalized = cleanConnectionText(value, 80).toUpperCase();
    if (normalized.includes("BOOKING")) return "BOOKING";
    if (normalized.includes("AIRBNB")) return "AIRBNB";
    if (normalized.includes("EXPEDIA")) return "EXPEDIA";
    if (normalized.includes("HOSTELWORLD")) return "HOSTELWORLD";
    return null;
  };

  const normalizeDesiredConnectionChannels = (payload: Record<string, unknown>) => {
    const rawChannels = [
      ...(Array.isArray(payload.desiredChannels) ? payload.desiredChannels : []),
      payload.channelCode,
      payload.channelId,
    ];
    const channels = rawChannels
      .map(normalizeConnectionChannelCode)
      .filter((channel): channel is (typeof CONNECTION_INTAKE_CHANNELS)[number] => Boolean(channel));
    const uniqueChannels = [...new Set(channels)];
    return uniqueChannels.length ? uniqueChannels : ["BOOKING" as const];
  };

  const normalizeConnectionListingMappings = (
    payload: Record<string, unknown>,
    desiredChannels: readonly string[],
  ) => {
    const sourceListings = Array.isArray(payload.listingMappings) ? payload.listingMappings : [];
    return sourceListings
      .filter((listing): listing is Record<string, unknown> => Boolean(listing && typeof listing === "object"))
      .map((listing) => {
        const channelCode = normalizeConnectionChannelCode(listing.channelCode) || desiredChannels[0] || "BOOKING";
        const externalListingId = cleanConnectionText(
          listing.externalListingId || listing.listingId || listing.hotelId || listing.linkOrId,
          120,
        );
        const listingUrl = cleanConnectionText(listing.listingUrl, 500);
        return {
          channelCode,
          listingName: cleanConnectionText(listing.listingName, 180),
          externalListingId,
          listingId: externalListingId,
          hotelId: channelCode === "BOOKING" ? externalListingId : "",
          listingUrl,
          linkOrId: externalListingId || listingUrl,
          notes: cleanConnectionText(listing.notes, 800),
          roomTypeId: cleanConnectionText(listing.roomTypeId, 120),
          roomTypeName: cleanConnectionText(listing.roomTypeName, 180),
          roomId: cleanConnectionText(listing.roomId, 120),
          roomName: cleanConnectionText(listing.roomName, 180),
          roomixUnitId: cleanConnectionText(listing.roomixUnitId || listing.roomId, 120),
          roomixUnitName: cleanConnectionText(listing.roomixUnitName || listing.roomName, 180),
        };
      });
  };

  const dateKeyFromOffset = (offsetDays: number) => {
    const date = new Date();
    date.setUTCHours(0, 0, 0, 0);
    date.setUTCDate(date.getUTCDate() + offsetDays);
    return date.toISOString().slice(0, 10);
  };

  const buildConnectionReadiness = (checks: Array<{ code: string; ready: boolean; count?: number }>) => {
    const readyCount = checks.filter((check) => check.ready).length;
    const score = checks.length ? Math.round((readyCount / checks.length) * 100) : 0;
    return {
      status: score >= 80 ? "ready" : score >= 50 ? "needs_attention" : "not_ready",
      score,
      checks,
    };
  };

  const buildConnectionIntakePayload = async (
    req: express.Request,
    propertyContext: ChannelPropertyContext,
    payload: Record<string, unknown>,
    desiredChannels: readonly string[],
    listingMappings: Array<Record<string, unknown>>,
  ) => {
    const propertyId = propertyContext.propertyId;
    const [property, roomTypes, rooms, rateTemplates, rateRestrictions, directSettings, directReadiness] =
      await Promise.all([
        getInventoryStore().getProperty(req.security!, propertyId),
        getInventoryStore().listRoomTypes(req.security!, propertyId),
        getInventoryStore().listRooms(req.security!, propertyId),
        getRatesStore().listRateTemplates(req.security!, propertyId),
        getRatesStore().listRateRestrictions(req.security!, propertyId),
        getBookingEngineStore().getSettings(propertyId),
        getBookingEngineStore().getReadiness(propertyId),
      ]);

    const rateCalendar = await getRatesStore()
      .getRateCalendar(req.security!, propertyId, {
        startDate: dateKeyFromOffset(0),
        endDate: dateKeyFromOffset(30),
        scopeType: "property",
      })
      .catch(() => []);
    const activeRoomTypes = roomTypes.filter((roomType) => roomType.status === "active");
    const activeRooms = rooms.filter((room) => room.isActive && room.status === "active");
    const activeRateTemplates = rateTemplates.filter((rate) => rate.status === "active");
    const activeRestrictions = rateRestrictions.filter((rule) => !rule.stopSell);
    const bookingListing = listingMappings.find((listing) => listing.channelCode === "BOOKING") || listingMappings[0];
    const requestedAt = new Date().toISOString();
    const roomTypesPayload = activeRoomTypes.map((roomType) => ({
      id: roomType.id,
      name: roomType.name,
      description: roomType.description || "",
      capacityAdults: roomType.capacityAdults,
      capacityChildren: roomType.capacityChildren,
      baseOccupancy: roomType.baseOccupancy,
      maxOccupancy: roomType.maxOccupancy,
      unitsCount: activeRooms.filter((room) => room.roomTypeId === roomType.id).length,
    }));
    const roomsPayload = activeRooms.map((room) => ({
      id: room.id,
      roomTypeId: room.roomTypeId,
      number: room.number,
      name: room.name || room.number,
      status: room.status,
    }));
    const ratesPayload = activeRateTemplates.map((rate) => ({
      id: rate.id,
      name: rate.name,
      baseAmount: rate.baseAmount,
      currency: rate.currency,
      status: rate.status,
    }));
    const availabilityRules = rateRestrictions.map((rule) => ({
      id: rule.id,
      startDate: rule.startDate,
      endDate: rule.endDate,
      minNights: rule.minNights,
      closedToArrival: rule.closedToArrival,
      closedToDeparture: rule.closedToDeparture,
      stopSell: rule.stopSell,
      scopeType: rule.scopeType,
      roomTypeIds: rule.roomTypeIds,
      roomIds: rule.roomIds,
    }));
    const readiness = buildConnectionReadiness([
      { code: "property_active", ready: property.status === "active" },
      { code: "room_types", ready: activeRoomTypes.length > 0, count: activeRoomTypes.length },
      { code: "units", ready: activeRooms.length > 0, count: activeRooms.length },
      { code: "rates", ready: activeRateTemplates.length > 0, count: activeRateTemplates.length },
      { code: "availability_rules", ready: activeRestrictions.length > 0, count: activeRestrictions.length },
      { code: "roomix_direct_basic", ready: directReadiness.ready || directReadiness.passed > 0, count: directReadiness.passed },
    ]);

    return {
      source: "roomix-saas",
      flow: "staging_pilot_booking_connection",
      propertyId,
      propertyName: property.name,
      propertyCode: property.code,
      channelCode: "booking",
      desiredChannels,
      requester: {
        name: cleanConnectionText(payload.requesterName || req.security?.user?.name, 160),
        email: cleanConnectionText(payload.requesterEmail || req.security?.user?.email, 200),
        whatsapp: cleanConnectionText(payload.requesterWhatsapp, 80),
        role: req.security?.securityRole,
      },
      requesterName: cleanConnectionText(payload.requesterName || req.security?.user?.name, 160),
      requesterEmail: cleanConnectionText(payload.requesterEmail || req.security?.user?.email, 200),
      requesterWhatsapp: cleanConnectionText(payload.requesterWhatsapp, 80),
      listing: {
        hotelId: cleanConnectionText(bookingListing?.hotelId || bookingListing?.externalListingId, 120),
        listingId: cleanConnectionText(bookingListing?.listingId || bookingListing?.externalListingId, 120),
        listingName: cleanConnectionText(bookingListing?.listingName, 180),
        listingUrl: cleanConnectionText(bookingListing?.listingUrl, 500),
      },
      listingMappings,
      roomTypes: roomTypesPayload,
      rooms: roomsPayload,
      rates: ratesPayload,
      availabilityRules,
      availabilitySummary: {
        windowStart: dateKeyFromOffset(0),
        windowEnd: dateKeyFromOffset(30),
        sampledCells: rateCalendar.length,
        pricedCells: rateCalendar.filter((cell) => !cell.isMissingRate && cell.finalAmount !== null).length,
        stopSellCells: rateCalendar.filter((cell) => cell.restrictions?.stopSell).length,
      },
      readiness,
      statusReadiness: readiness.status,
      roomixDirect: {
        publicationStatus: directSettings.publicationStatus,
        previewEnabled: directSettings.previewEnabled,
        commercialName: cleanConnectionText(directSettings.content?.commercialName || property.name, 180),
        readinessScore: directReadiness.total ? Math.round((directReadiness.passed / directReadiness.total) * 100) : 0,
        ready: directReadiness.ready,
      },
      observations: cleanConnectionText(payload.observations, 1500),
      timestamp: requestedAt,
      requestedAt,
      safety: {
        dryRunRequired: true,
        otaCredentialsIncluded: false,
        realOtaActivationRequested: false,
      },
    };
  };

  const recordRateAudit = async (
    req: express.Request,
    action: string,
    entityType: string,
    entityId?: string,
    metadata: Record<string, unknown> = {},
  ) => {
    await recordPersistentAudit(req, action, entityType, entityId, {
      propertyId: req.params.propertyId,
      ...metadata,
    });
    recordAuditEvent(req, action, entityType, entityId, {
      propertyId: req.params.propertyId,
      ...metadata,
    });
  };

  const recordSuperadminRateAccess = async (
    req: express.Request,
    entityType: string,
    entityId = req.params.propertyId,
  ) => {
    if (req.security?.securityRole !== "SUPER_ADMIN_ROOMIX") return;
    await recordRateAudit(req, "rate_superadmin_access", entityType, entityId, {
      reason: "superadmin_rates_access",
    });
  };

  const emitReservationCommunicationEvent = async (
    req: express.Request,
    eventType: CommunicationEventType,
    reservationId: string,
    metadata: Record<string, unknown> = {},
  ) => {
    try {
      const result = await getCommunicationAutomationStore().emitReservationEvent(
        req.security!,
        req.params.propertyId,
        {
          eventType,
          reservationId,
          metadata,
        },
      );
      await recordPersistentAudit(req, "communication_event_emitted", "communication_event", result.eventId, {
        propertyId: req.params.propertyId,
        reservationId,
        eventType,
        notificationCount: result.notifications.length,
        outboxCount: result.outbox.length,
      });
      return result;
    } catch (error) {
      await recordPersistentAudit(req, "communication_event_skipped", "communication_event", reservationId, {
        propertyId: req.params.propertyId,
        eventType,
        reason: error instanceof Error ? error.message : "unknown",
      });
      if (process.env.NODE_ENV !== "test") {
        console.warn("[COMMUNICATION_EVENT_SKIPPED]", eventType, error instanceof Error ? error.message : "unknown");
      }
      return null;
    }
  };

  app.disable("x-powered-by");
  app.use(securityHeaders);
  app.use(applyCors(allowedOrigins));
  app.use(csrfProtection(allowedOrigins));
  app.use(
    express.json({
      limit: process.env.ROOMIX_JSON_BODY_LIMIT || "1mb",
      // `verify` captures the exact raw bytes for HMAC webhook signature checks
      // (channel-manager + payment webhooks below). Under the Vercel serverless
      // wrapper (api/index.ts) the unconsumed req stream is handed straight to this
      // Express app, so body-parser still reads the raw bytes here and rawBody is
      // populated correctly. PREVIEW VALIDATION: send a signed POST to
      // /api/webhooks/channel-manager and a payment webhook on the Vercel preview
      // and confirm the signature passes (rawBody must equal the bytes the provider
      // signed — Vercel must not pre-parse or re-encode the body before Express).
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: string }).rawBody = buf.toString("utf8");
      },
    }),
  );

  app.post(
    "/api/auth/login",
    loginRateLimiter,
    asyncRoute(async (req, res) => {
      const email = normalizeAuthEmail(String(req.body?.email || ""));
      const password = String(req.body?.password || "");
      const ip = getClientIp(req);
      const emailHash = hashAuthThrottleKey("email", email || "unknown");
      const ipHash = hashAuthThrottleKey("ip", ip || "unknown");
      let store: PersistentAuthStore;
      try {
        store = getAuthStore();
      } catch {
        sendError(res, 503, "AUTH_DATABASE_NOT_READY");
        return;
      }

      const throttle = await store.assessLoginThrottle({ email, ip });
      if (!throttle.allowed) {
        await store.recordAudit({
          action: "login_rate_limited",
          entityType: "auth",
          severity: "warning",
          metadata: {
            emailHash,
            ipHash,
            reason: "temporary_lockout",
            retryAfterSeconds: throttle.retryAfterSeconds,
          },
          ip,
          userAgent: String(req.headers["user-agent"] || ""),
        });
        res.setHeader("Retry-After", String(Math.max(1, throttle.retryAfterSeconds || 1)));
        sendError(res, 429, "RATE_LIMITED");
        return;
      }

      const user = await store.findActiveUserByEmail(email);
      if (!user || !(await verifyPasswordHash(password, user.password_hash))) {
        const failure = await store.recordLoginFailure({ email, ip });
        await store.recordAudit({
          actorUserId: user?.id,
          tenantId: user?.tenant_id,
          actorRole: user?.security_role,
          action: "login_failed",
          entityType: "auth",
          entityId: user?.id,
          severity: "warning",
          metadata: {
            emailHash,
            ipHash,
            reason: "invalid_credentials",
            failureCount: failure.failureCount,
          },
          ip,
          userAgent: String(req.headers["user-agent"] || ""),
        });
        if (failure.locked) {
          await store.recordAudit({
            actorUserId: user?.id,
            tenantId: user?.tenant_id,
            actorRole: user?.security_role,
            action: "login_lockout",
            entityType: "auth",
            entityId: user?.id,
            severity: "warning",
            metadata: {
              emailHash,
              ipHash,
              retryAfterSeconds: failure.retryAfterSeconds,
            },
            ip,
            userAgent: String(req.headers["user-agent"] || ""),
          });
          res.setHeader("Retry-After", String(Math.max(1, failure.retryAfterSeconds || 1)));
          sendError(res, 429, "RATE_LIMITED");
          return;
        }
        sendError(res, 401, "INVALID_CREDENTIALS");
        return;
      }

      const authUser = await store.buildAuthUser(user.id);
      if (!authUser) {
        await store.recordLoginFailure({ email, ip });
        await store.recordAudit({
          actorUserId: user.id,
          tenantId: user.tenant_id,
          actorRole: user.security_role,
          action: "login_failed",
          entityType: "auth",
          entityId: user.id,
          severity: "warning",
          metadata: { emailHash, ipHash, reason: "auth_context_unavailable" },
          ip,
          userAgent: String(req.headers["user-agent"] || ""),
        });
        sendError(res, 401, "INVALID_CREDENTIALS");
        return;
      }

      req.security = buildAuthContext(authUser);
      await store.resetLoginThrottle({ email, ip });

      // MFA gate. Three NON-lockout outcomes (see mfaLoginRequirement):
      //   challenge → enrolled user must pass TOTP/recovery before a session;
      //   enroll    → enforcement ON + unenrolled superadmin → route to setup;
      //   none      → proceed normally (default while enforcement is OFF).
      const mfaRequirement = mfaLoginRequirement(authUser);
      if (mfaRequirement === "challenge") {
        const challenge = await store.createMfaChallenge({
          userId: authUser.id,
          tenantId: authUser.tenantId,
          method: authUser.mfaMethod || "totp",
          ttlSeconds: MFA_LOGIN_CHALLENGE_TTL_SECONDS,
        });
        await store.recordAudit({
          actorUserId: authUser.id,
          actorRole: authUser.securityRole,
          tenantId: authUser.tenantId,
          organizationId: authUser.organizationId,
          propertyId: authUser.activePropertyId,
          action: "mfa_challenge_issued",
          entityType: "auth_mfa_challenge",
          entityId: challenge.id,
          metadata: { method: challenge.method },
          ip,
          userAgent: String(req.headers["user-agent"] || ""),
        });
        // No session cookie is set here — the client must complete
        // POST /api/auth/mfa/verify-login with this challengeId.
        res.status(403).json({
          error: "MFA_REQUIRED",
          challengeId: challenge.id,
          expiresAt: challenge.expiresAt.toISOString(),
        });
        return;
      }
      if (mfaRequirement === "enroll") {
        const challenge = await store.createMfaChallenge({
          userId: authUser.id,
          tenantId: authUser.tenantId,
          method: MFA_ENROLLMENT_CHALLENGE_METHOD,
          ttlSeconds: MFA_LOGIN_CHALLENGE_TTL_SECONDS,
        });
        await store.recordAudit({
          actorUserId: authUser.id,
          actorRole: authUser.securityRole,
          tenantId: authUser.tenantId,
          organizationId: authUser.organizationId,
          propertyId: authUser.activePropertyId,
          action: "mfa_enrollment_required",
          entityType: "auth",
          entityId: authUser.id,
          metadata: { reason: "enforcement_on_not_enrolled" },
          ip,
          userAgent: String(req.headers["user-agent"] || ""),
        });
        // Distinct code so the UI routes to login-bound enrollment. Still NOT a
        // session: only the setup/challenge endpoints accept this challenge, and
        // the Console is mounted only after verify-setup succeeds.
        res.status(403).json({
          error: "MFA_ENROLLMENT_REQUIRED",
          challengeId: challenge.id,
          expiresAt: challenge.expiresAt.toISOString(),
        });
        return;
      }

      // Stamp the login (shifts last_login_at -> previous_login_at) and rebuild
      // the auth user so `lastLoginAt` in the payload is the PREVIOUS access.
      await store.recordLogin(authUser.id);
      const loggedInUser = (await store.buildAuthUser(authUser.id)) || authUser;
      const session = await store.createSession(loggedInUser);
      res.setHeader("Set-Cookie", buildSessionCookie(session.token));
      await store.recordAudit({
        actorUserId: loggedInUser.id,
        actorRole: loggedInUser.securityRole,
        tenantId: loggedInUser.tenantId,
        organizationId: loggedInUser.organizationId,
        propertyId: loggedInUser.activePropertyId,
        action: "login_success",
        entityType: "auth",
        entityId: loggedInUser.id,
        metadata: { sessionId: session.sessionId, mfaRequired: false },
        ip,
        userAgent: String(req.headers["user-agent"] || ""),
      });
      req.persistedAuditKeys ||= new Set<string>();
      req.persistedAuditKeys.add(buildAuditEventKey("login_success", "auth", loggedInUser.id));
      recordAuditEvent(req, "login_success", "auth", loggedInUser.id);
      res.json({ user: safeAuthUser(loggedInUser) });
    }),
  );

  app.post("/api/auth/logout", asyncRoute(async (req, res) => {
    let result;
    try {
      result = await getAuthStore().revokeSessionToken(getCookieValue(req.headers.cookie, AUTH_COOKIE_NAME));
    } catch {
      result = { status: "invalid" as const };
    }
    if (result.status === "ok") {
      req.security = buildAuthContext(result.user);
      await recordPersistentAudit(req, "logout", "auth", result.user.id);
      await recordPersistentAudit(req, "session_revoked", "auth_session", result.sessionId);
      recordAuditEvent(req, "logout", "auth", result.user.id);
    }
    res.setHeader("Set-Cookie", clearSessionCookie());
    res.json({ ok: true });
  }));

  app.get("/api/auth/me", asyncRoute(async (req, res) => {
    let result;
    try {
      result = await getAuthStore().resolveSessionToken(getCookieValue(req.headers.cookie, AUTH_COOKIE_NAME));
    } catch {
      sendError(res, 503, "AUTH_DATABASE_NOT_READY");
      return;
    }
    if (result.status !== "ok") {
      await getAuthStore().recordAudit({
        actorUserId: result.userId,
        tenantId: result.tenantId,
        action: result.status === "expired" ? "session_expired" : "me_denied",
        entityType: "auth_session",
        entityId: result.sessionId,
        ip: getClientIp(req),
        userAgent: String(req.headers["user-agent"] || ""),
      });
      if (result.status === "expired" || result.status === "revoked") {
        res.setHeader("Set-Cookie", clearSessionCookie());
      }
      sendError(res, 401, "UNAUTHENTICATED");
      return;
    }
    req.security = buildAuthContext(result.user);
    res.json({ user: safeAuthUser(result.user) });
  }));

  // --- MFA — complete login by answering a challenge (PUBLIC, no session) ---
  //
  // Registered BEFORE `app.use("/api", authenticatePersistentRequired, ...)`
  // because the caller has passed password but does NOT yet hold a session.
  // Body: { challengeId, code } where `code` is a 6-digit TOTP OR a recovery
  // code. On success we create the session + Set-Cookie (identical to login)
  // and consume the challenge so it can never be replayed. Attempts are capped
  // per challenge and the endpoint is independently rate-limited.
  app.post(
    "/api/auth/mfa/verify-login",
    mfaVerifyRateLimiter,
    asyncRoute(async (req, res) => {
      const challengeId = String(req.body?.challengeId || "").trim();
      const code = String(req.body?.code || "").trim();
      const ip = getClientIp(req);
      const userAgent = String(req.headers["user-agent"] || "");
      if (!challengeId || !code) {
        sendError(res, 400, "MFA_INPUT_INVALID");
        return;
      }

      let store: PersistentAuthStore;
      try {
        store = getAuthStore();
      } catch {
        sendError(res, 503, "AUTH_DATABASE_NOT_READY");
        return;
      }

      const challenge = await store.getMfaChallenge(challengeId);
      // Generic error for not-found/consumed/expired so we never reveal which.
      if (!challenge || challenge.status !== "pending" || challenge.consumedAt) {
        await store.recordAudit({
          action: "mfa_login_failed",
          entityType: "auth_mfa_challenge",
          entityId: challengeId,
          severity: "warning",
          metadata: { reason: "challenge_invalid" },
          ip,
          userAgent,
        });
        sendError(res, 401, "MFA_CHALLENGE_INVALID");
        return;
      }
      if (challenge.expiresAt.getTime() <= Date.now()) {
        await store.failMfaChallenge(challenge.id, challenge.tenantId);
        await store.recordAudit({
          actorUserId: challenge.userId,
          tenantId: challenge.tenantId,
          action: "mfa_login_failed",
          entityType: "auth_mfa_challenge",
          entityId: challenge.id,
          severity: "warning",
          metadata: { reason: "challenge_expired" },
          ip,
          userAgent,
        });
        sendError(res, 401, "MFA_CHALLENGE_INVALID");
        return;
      }
      if (challenge.attempts >= MFA_CHALLENGE_MAX_ATTEMPTS) {
        await store.failMfaChallenge(challenge.id, challenge.tenantId);
        await store.recordAudit({
          actorUserId: challenge.userId,
          tenantId: challenge.tenantId,
          action: "mfa_login_failed",
          entityType: "auth_mfa_challenge",
          entityId: challenge.id,
          severity: "warning",
          metadata: { reason: "too_many_attempts" },
          ip,
          userAgent,
        });
        sendError(res, 429, "MFA_TOO_MANY_ATTEMPTS");
        return;
      }

      const secretRecord = await store.getMfaSecret(challenge.userId);
      if (!secretRecord || !secretRecord.mfaEnabled || !secretRecord.encryptedSecret) {
        // Enrollment was cleared between issuing and answering the challenge.
        await store.failMfaChallenge(challenge.id, challenge.tenantId);
        sendError(res, 401, "MFA_CHALLENGE_INVALID");
        return;
      }

      const attempts = await store.incrementMfaChallengeAttempts(challenge.id, challenge.tenantId);

      let verified = false;
      let usedRecoveryCode = false;
      // Try TOTP first.
      try {
        const secret = decryptField(secretRecord.encryptedSecret);
        verified = verifyTotp(secret, code);
      } catch {
        verified = false;
      }
      // Fall back to a single-use recovery code (atomically consumed).
      if (!verified) {
        const consumed = await store.consumeRecoveryCode(challenge.userId, hashRecoveryCode(code));
        if (consumed) {
          verified = true;
          usedRecoveryCode = true;
        }
      }

      if (!verified) {
        if (attempts >= MFA_CHALLENGE_MAX_ATTEMPTS) {
          await store.failMfaChallenge(challenge.id, challenge.tenantId);
        }
        await store.recordAudit({
          actorUserId: challenge.userId,
          tenantId: challenge.tenantId,
          action: "mfa_login_failed",
          entityType: "auth_mfa_challenge",
          entityId: challenge.id,
          severity: "warning",
          metadata: { reason: "bad_code", attempts },
          ip,
          userAgent,
        });
        sendError(res, 401, "MFA_CODE_INVALID");
        return;
      }

      const authUser = await store.buildAuthUser(challenge.userId);
      if (!authUser) {
        await store.failMfaChallenge(challenge.id, challenge.tenantId);
        sendError(res, 401, "MFA_CHALLENGE_INVALID");
        return;
      }

      await store.consumeMfaChallenge(challenge.id, challenge.tenantId);
      // Stamp the login (shifts last_login_at -> previous_login_at) and rebuild
      // so the payload exposes `lastLoginAt` = the PREVIOUS access.
      await store.recordLogin(authUser.id);
      const loggedInUser = (await store.buildAuthUser(authUser.id)) || authUser;
      const session = await store.createSession(loggedInUser);
      res.setHeader("Set-Cookie", buildSessionCookie(session.token));
      req.security = buildAuthContext(loggedInUser);
      await store.recordAudit({
        actorUserId: loggedInUser.id,
        actorRole: loggedInUser.securityRole,
        tenantId: loggedInUser.tenantId,
        organizationId: loggedInUser.organizationId,
        propertyId: loggedInUser.activePropertyId,
        action: "mfa_login_success",
        entityType: "auth",
        entityId: loggedInUser.id,
        metadata: { sessionId: session.sessionId, usedRecoveryCode },
        ip,
        userAgent,
      });
      res.json({ user: safeAuthUser(loggedInUser) });
    }),
  );

  // --- MFA — setup required during login (PUBLIC, password-bound challenge) ---
  //
  // When ROOMIX_MFA_REQUIRED=true and a SUPER_ADMIN_ROOMIX has not enrolled
  // yet, /api/auth/login cannot issue a full session. Instead it creates a
  // short-lived `totp_enroll` challenge. The two endpoints below are the only
  // public path that accepts that challenge: first to render setup material,
  // then to confirm the operator's TOTP and issue the real session.
  app.post(
    "/api/auth/mfa/enroll-login",
    mfaVerifyRateLimiter,
    asyncRoute(async (req, res) => {
      const challengeId = String(req.body?.challengeId || "").trim();
      const ip = getClientIp(req);
      const userAgent = String(req.headers["user-agent"] || "");
      if (!challengeId) {
        sendError(res, 400, "MFA_INPUT_INVALID");
        return;
      }

      let store: PersistentAuthStore;
      try {
        store = getAuthStore();
      } catch {
        sendError(res, 503, "AUTH_DATABASE_NOT_READY");
        return;
      }

      const challenge = await store.getMfaChallenge(challengeId);
      if (
        !challenge ||
        challenge.method !== MFA_ENROLLMENT_CHALLENGE_METHOD ||
        challenge.status !== "pending" ||
        challenge.consumedAt
      ) {
        await store.recordAudit({
          action: "mfa_enroll_login_failed",
          entityType: "auth_mfa_challenge",
          severity: "warning",
          metadata: { reason: "challenge_invalid" },
          ip,
          userAgent,
        });
        sendError(res, 401, "MFA_CHALLENGE_INVALID");
        return;
      }
      if (challenge.expiresAt.getTime() <= Date.now()) {
        await store.failMfaChallenge(challenge.id, challenge.tenantId);
        await store.recordAudit({
          actorUserId: challenge.userId,
          tenantId: challenge.tenantId,
          action: "mfa_enroll_login_failed",
          entityType: "auth_mfa_challenge",
          entityId: challenge.id,
          severity: "warning",
          metadata: { reason: "challenge_expired" },
          ip,
          userAgent,
        });
        sendError(res, 401, "MFA_CHALLENGE_INVALID");
        return;
      }

      const authUser = await store.buildAuthUser(challenge.userId);
      if (!authUser || authUser.securityRole !== "SUPER_ADMIN_ROOMIX") {
        await store.failMfaChallenge(challenge.id, challenge.tenantId);
        sendError(res, 401, "MFA_CHALLENGE_INVALID");
        return;
      }
      const currentSecret = await store.getMfaSecret(challenge.userId);
      if (currentSecret?.mfaEnabled) {
        sendError(res, 409, "MFA_ALREADY_ENABLED");
        return;
      }

      const secret = generateTotpSecret();
      const otpauthUri = buildOtpAuthUri({ email: authUser.email, secret });
      const recovery = generateRecoveryCodes(10);
      await store.setPendingMfaSecret(authUser.id, encryptField(secret));
      await store.recordAudit({
        actorUserId: authUser.id,
        actorRole: authUser.securityRole,
        tenantId: authUser.tenantId,
        organizationId: authUser.organizationId,
        propertyId: authUser.activePropertyId,
        action: "mfa_enroll_started",
        entityType: "auth_mfa",
        entityId: authUser.id,
        metadata: { method: "totp", flow: "login_enforcement" },
        ip,
        userAgent,
      });

      res.json({
        method: "totp",
        secret,
        otpauthUri,
        recoveryCodes: recovery.plain,
        recoveryCodeHashes: recovery.hashes,
        challengeId: challenge.id,
        expiresAt: challenge.expiresAt.toISOString(),
      });
    }),
  );

  app.post(
    "/api/auth/mfa/verify-setup-login",
    mfaVerifyRateLimiter,
    asyncRoute(async (req, res) => {
      const challengeId = String(req.body?.challengeId || "").trim();
      const code = String(req.body?.code || "").trim();
      const recoveryCodeHashes = Array.isArray(req.body?.recoveryCodeHashes)
        ? (req.body.recoveryCodeHashes as unknown[]).filter((v): v is string => typeof v === "string")
        : [];
      const ip = getClientIp(req);
      const userAgent = String(req.headers["user-agent"] || "");
      if (!challengeId || !code) {
        sendError(res, 400, "MFA_INPUT_INVALID");
        return;
      }

      let store: PersistentAuthStore;
      try {
        store = getAuthStore();
      } catch {
        sendError(res, 503, "AUTH_DATABASE_NOT_READY");
        return;
      }

      const challenge = await store.getMfaChallenge(challengeId);
      if (
        !challenge ||
        challenge.method !== MFA_ENROLLMENT_CHALLENGE_METHOD ||
        challenge.status !== "pending" ||
        challenge.consumedAt
      ) {
        await store.recordAudit({
          action: "mfa_verify_setup_login_failed",
          entityType: "auth_mfa_challenge",
          severity: "warning",
          metadata: { reason: "challenge_invalid" },
          ip,
          userAgent,
        });
        sendError(res, 401, "MFA_CHALLENGE_INVALID");
        return;
      }
      if (challenge.expiresAt.getTime() <= Date.now()) {
        await store.failMfaChallenge(challenge.id, challenge.tenantId);
        await store.recordAudit({
          actorUserId: challenge.userId,
          tenantId: challenge.tenantId,
          action: "mfa_verify_setup_login_failed",
          entityType: "auth_mfa_challenge",
          entityId: challenge.id,
          severity: "warning",
          metadata: { reason: "challenge_expired" },
          ip,
          userAgent,
        });
        sendError(res, 401, "MFA_CHALLENGE_INVALID");
        return;
      }
      if (challenge.attempts >= MFA_CHALLENGE_MAX_ATTEMPTS) {
        await store.failMfaChallenge(challenge.id, challenge.tenantId);
        sendError(res, 429, "MFA_TOO_MANY_ATTEMPTS");
        return;
      }

      const authUser = await store.buildAuthUser(challenge.userId);
      if (!authUser || authUser.securityRole !== "SUPER_ADMIN_ROOMIX") {
        await store.failMfaChallenge(challenge.id, challenge.tenantId);
        sendError(res, 401, "MFA_CHALLENGE_INVALID");
        return;
      }

      const record = await store.getMfaSecret(challenge.userId);
      if (!record || !record.encryptedSecret) {
        sendError(res, 409, "MFA_NOT_PENDING");
        return;
      }
      if (record.mfaEnabled) {
        sendError(res, 409, "MFA_ALREADY_ENABLED");
        return;
      }

      const attempts = await store.incrementMfaChallengeAttempts(challenge.id, challenge.tenantId);
      let verified = false;
      try {
        verified = verifyTotp(decryptField(record.encryptedSecret), code);
      } catch {
        verified = false;
      }
      if (!verified) {
        if (attempts >= MFA_CHALLENGE_MAX_ATTEMPTS) {
          await store.failMfaChallenge(challenge.id, challenge.tenantId);
        }
        await store.recordAudit({
          actorUserId: challenge.userId,
          tenantId: challenge.tenantId,
          action: "mfa_verify_setup_login_failed",
          entityType: "auth_mfa_challenge",
          entityId: challenge.id,
          severity: "warning",
          metadata: { reason: "bad_code", attempts },
          ip,
          userAgent,
        });
        sendError(res, 401, "MFA_CODE_INVALID");
        return;
      }

      await store.activateMfa({
        userId: authUser.id,
        method: "totp",
        encryptedSecret: record.encryptedSecret,
        recoveryCodeHashes,
      });
      await store.consumeMfaChallenge(challenge.id, challenge.tenantId);
      await store.recordAudit({
        actorUserId: authUser.id,
        actorRole: authUser.securityRole,
        tenantId: authUser.tenantId,
        organizationId: authUser.organizationId,
        propertyId: authUser.activePropertyId,
        action: "mfa_enabled",
        entityType: "auth_mfa",
        entityId: authUser.id,
        metadata: { method: "totp", flow: "login_enforcement", recoveryCodeCount: recoveryCodeHashes.length },
        ip,
        userAgent,
      });

      await store.recordLogin(authUser.id);
      const loggedInUser = (await store.buildAuthUser(authUser.id)) || authUser;
      const session = await store.createSession(loggedInUser);
      res.setHeader("Set-Cookie", buildSessionCookie(session.token));
      req.security = buildAuthContext(loggedInUser);
      await store.recordAudit({
        actorUserId: loggedInUser.id,
        actorRole: loggedInUser.securityRole,
        tenantId: loggedInUser.tenantId,
        organizationId: loggedInUser.organizationId,
        propertyId: loggedInUser.activePropertyId,
        action: "login_success",
        entityType: "auth",
        entityId: loggedInUser.id,
        metadata: { mfaEnrolledDuringLogin: true },
        ip,
        userAgent,
      });
      res.json({ user: safeAuthUser(loggedInUser) });
    }),
  );

  // --- Platform Console — first-access claim ---
  //
  // Public endpoint registered BEFORE `app.use("/api", authenticatePersistentRequired, ...)`
  // so an invited operator without a session can still claim it.
  // Companion endpoints `POST/GET /api/platform/console/invites` live in
  // the platform-console section further below and require superadmin.
  //
  // Threat model:
  //   * Rate-limited via the same `loginRateLimiter` used by /api/auth/login.
  //   * Error message is generic — no enumeration of invited emails.
  //   * Successful claim emits a session cookie identical to /api/auth/login.
  app.post(
    "/api/platform/auth/first-access",
    loginRateLimiter,
    asyncRoute(async (req, res) => {
      const email = normalizeAuthEmail(String(req.body?.email || ""));
      const password = String(req.body?.password || "");
      const name = String(req.body?.name || "").trim();
      const ip = getClientIp(req);
      const emailHash = hashAuthThrottleKey("email", email || "unknown");
      const ipHash = hashAuthThrottleKey("ip", ip || "unknown");

      if (!email || password.length < 12) {
        sendError(res, 400, "INVITE_INVALID");
        return;
      }

      let store: PersistentAuthStore;
      try {
        store = getAuthStore();
      } catch {
        sendError(res, 503, "AUTH_DATABASE_NOT_READY");
        return;
      }

      const throttle = await store.assessLoginThrottle({ email, ip });
      if (!throttle.allowed) {
        res.setHeader("Retry-After", String(Math.max(1, throttle.retryAfterSeconds || 1)));
        sendError(res, 429, "RATE_LIMITED");
        return;
      }

      // Dual-provider: production runs on Postgres (DATABASE_URL with
      // postgresql:// scheme); dev / smoke run on SQLite. The helpers
      // below isolate provider-specific SQL so the rest of the flow
      // (scrypt, audit, session) stays single-codepath.
      const { getDatabaseProvider, openRoomixDatabase, openPostgresPool, closePostgresPool } = await import(
        "./server/db/database.ts"
      );
      const provider = getDatabaseProvider();

      type InvitedRow = {
        id: string;
        tenant_id: string;
        password_hash: string;
        status: string;
        security_role: string;
        account_type?: string | null;
      };

      const findInvited = async (): Promise<InvitedRow | null> => {
        if (provider === "postgres") {
          const pool = openPostgresPool();
          try {
            const r = await pool.query<InvitedRow>(
              `SELECT id, tenant_id, password_hash, status, security_role, account_type
               FROM users
               WHERE email = $1 AND status = 'invited' AND password_hash = 'pending'
               LIMIT 1`,
              [email],
            );
            return r.rows[0] ?? null;
          } finally {
            await closePostgresPool(pool).catch(() => undefined);
          }
        }
        const db = openRoomixDatabase();
        try {
          return (db
            .prepare(
              `SELECT id, tenant_id, password_hash, status, security_role, account_type
               FROM users
               WHERE email = ? AND status = 'invited' AND password_hash = 'pending'
               LIMIT 1`,
            )
            .get(email) as InvitedRow | undefined) || null;
        } finally {
          try { db.close(); } catch { /* ignore */ }
        }
      };

      const applyClaim = async (row: InvitedRow, passwordHash: string, updateName: string | null) => {
        const nowIso = new Date().toISOString();
        if (provider === "postgres") {
          const pool = openPostgresPool();
          try {
            await pool.query(
              `UPDATE users
                 SET password_hash = $1, status = 'active', session_version = session_version + 1,
                     name = COALESCE($2, name), updated_at = $3
               WHERE id = $4`,
              [passwordHash, updateName, nowIso, row.id],
            );
            if (row.security_role === "SUPER_ADMIN_ROOMIX" && row.account_type !== "EMPLOYEE") {
              const props = await pool.query<{ id: string; organization_id: string }>(
                `SELECT id, organization_id FROM properties WHERE tenant_id = $1 AND status != 'deleted'`,
                [row.tenant_id],
              );
              for (const prop of props.rows) {
                await pool.query(
                  `INSERT INTO user_property_access (id, tenant_id, organization_id, property_id, user_id, role, permissions_json, status, created_at, updated_at)
                   VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
                   ON CONFLICT (user_id, property_id) DO UPDATE
                     SET role = EXCLUDED.role,
                         status = EXCLUDED.status,
                         updated_at = EXCLUDED.updated_at`,
                  [
                    `access-${row.id}-${prop.id}`,
                    row.tenant_id,
                    prop.organization_id || "org-roomix-qa",
                    prop.id,
                    row.id,
                    row.security_role,
                    "[]",
                    "active",
                    nowIso,
                    nowIso,
                  ],
                );
              }
            }
          } finally {
            await closePostgresPool(pool).catch(() => undefined);
          }
          return;
        }
        const db = openRoomixDatabase();
        try {
          db.prepare(
            `UPDATE users
               SET password_hash = ?, status = 'active', session_version = session_version + 1,
                   name = COALESCE(?, name), updated_at = ?
             WHERE id = ?`,
          ).run(passwordHash, updateName, nowIso, row.id);
          if (row.security_role === "SUPER_ADMIN_ROOMIX" && row.account_type !== "EMPLOYEE") {
            const properties = db
              .prepare(`SELECT id, organization_id FROM properties WHERE tenant_id = ? AND status != 'deleted'`)
              .all(row.tenant_id) as Array<{ id: string; organization_id: string }>;
            for (const prop of properties) {
              db.prepare(
                `INSERT INTO user_property_access (id, tenant_id, organization_id, property_id, user_id, role, permissions_json, status, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(user_id, property_id) DO UPDATE SET role = excluded.role, status = excluded.status, updated_at = excluded.updated_at`,
              ).run(
                `access-${row.id}-${prop.id}`,
                row.tenant_id,
                prop.organization_id || "org-roomix-qa",
                prop.id,
                row.id,
                row.security_role,
                "[]",
                "active",
                nowIso,
                nowIso,
              );
            }
          }
        } finally {
          try { db.close(); } catch { /* ignore */ }
        }
      };

      const row = await findInvited();
      if (!row) {
        await store.recordLoginFailure({ email, ip });
        await store.recordAudit({
          action: "platform_console.first_access_denied",
          entityType: "auth",
          severity: "warning",
          metadata: { emailHash, ipHash, reason: "no_pending_invite" },
          ip,
          userAgent: String(req.headers["user-agent"] || ""),
        });
        sendError(res, 403, "INVITE_INVALID");
        return;
      }

      const salt = nodeCrypto.randomBytes(16).toString("hex");
      const derived = (await new Promise<Buffer>((resolve, reject) =>
        nodeCrypto.scrypt(password, salt, 64, (err, key) => (err ? reject(err) : resolve(key as Buffer))),
      )) as Buffer;
      const passwordHash = `scrypt:${salt}:${derived.toString("hex")}`;
      const updateName = name.length > 0 ? name : null;

      await applyClaim(row, passwordHash, updateName);

      const authUser = await store.buildAuthUser(row.id);
      if (!authUser) {
        sendError(res, 500, "INVITE_PROVISIONING_FAILED");
        return;
      }
      await store.resetLoginThrottle({ email, ip });
      // First access IS a login — stamp it (lastLoginAt stays null until 2nd).
      await store.recordLogin(authUser.id);
      const loggedInUser = (await store.buildAuthUser(authUser.id)) || authUser;
      const session = await store.createSession(loggedInUser);
      res.setHeader("Set-Cookie", buildSessionCookie(session.token));
      await store.recordAudit({
        actorUserId: loggedInUser.id,
        actorRole: loggedInUser.securityRole,
        tenantId: loggedInUser.tenantId,
        organizationId: loggedInUser.organizationId,
        propertyId: loggedInUser.activePropertyId,
        action: "platform_console.first_access_claimed",
        entityType: "user",
        entityId: loggedInUser.id,
        metadata: { emailHash, ipHash, sessionId: session.sessionId },
        ip,
        userAgent: String(req.headers["user-agent"] || ""),
      });
      recordAuditEvent(req, "platform_console.first_access_claimed", "user", loggedInUser.id);
      res.json({ user: safeAuthUser(loggedInUser) });
    }),
  );

  // --- Client-account invite (token-based create-password flow) ---
  //
  // PUBLIC endpoints registered BEFORE `app.use("/api", authenticatePersistentRequired)`
  // so a freshly-invited client with no session can validate their token and
  // set a password. The companion superadmin endpoint that ISSUES the invite
  // (POST /api/platform/clients/accounts) lives behind the auth middleware
  // further below.
  //
  // Contract:
  //   GET  /api/auth/invite/:token        -> { email, valid: true }   (400 INVITE_INVALID/EXPIRED)
  //   POST /api/auth/accept-invite {token,password}
  //        -> 200 { user } + Set-Cookie    (client logged straight in)
  //        -> 400 INVITE_INVALID / INVITE_EXPIRED ; 422 weak password
  //
  // Tokens are single-use SHA-256 hashes (client_invite_tokens). A client
  // created this way is a normal tenant operator — never a superadmin and
  // never MFA-enrolled, so mfaLoginRequirement() returns "none" for them.

  // Validate an invite token (no mutation). Generic about WHY it is invalid
  // beyond the expired/used distinction the UI needs.
  app.get(
    "/api/auth/invite/:token",
    loginRateLimiter,
    asyncRoute(async (req, res) => {
      const token = String(req.params?.token || "").trim();
      if (!token) {
        sendError(res, 400, "INVITE_INVALID");
        return;
      }
      const invite = await getClientInviteStore().findValidInvite(token);
      if (!invite) {
        // findValidInvite returns null for not-found, used, AND expired. We
        // cannot cheaply distinguish expired-but-known here without leaking,
        // so the public validator reports INVITE_INVALID; the accept path
        // surfaces INVITE_EXPIRED when it can tell them apart.
        sendError(res, 400, "INVITE_INVALID");
        return;
      }
      res.json({ email: invite.email, valid: true });
    }),
  );

  // Accept an invite: set the password, activate the account, grant property
  // access for the tenant, consume the token, and establish a session.
  app.post(
    "/api/auth/accept-invite",
    loginRateLimiter,
    asyncRoute(async (req, res) => {
      const token = String(req.body?.token || "").trim();
      const password = String(req.body?.password || "");
      const ip = getClientIp(req);
      const userAgent = String(req.headers["user-agent"] || "");

      if (!token) {
        sendError(res, 400, "INVITE_INVALID");
        return;
      }
      // 422 for a weak password (distinct from the 400 token errors) so the UI
      // can show inline field validation vs. a dead invite. Uses the STRONG
      // shared policy from server/security.ts (uppercase + lowercase + number +
      // symbol + min length), which matches the frontend's
      // evaluateInvitePasswordPolicy in src/App.tsx — both require a symbol.
      const passwordPolicy = validateStrongPasswordPolicy(password);
      if (!passwordPolicy.ok) {
        res.status(422).json({ error: "PASSWORD_WEAK", failures: passwordPolicy.failures });
        return;
      }

      let store: PersistentAuthStore;
      try {
        store = getAuthStore();
      } catch {
        sendError(res, 503, "AUTH_DATABASE_NOT_READY");
        return;
      }

      const inviteStore = getClientInviteStore();
      const invite = await inviteStore.findValidInvite(token);
      if (!invite) {
        await store
          .recordAudit({
            action: "client_invite_accept_invalid",
            entityType: "auth",
            entityId: "client_invite",
            severity: "warning",
            ip,
            userAgent,
            metadata: { reason: "token_not_found_or_expired" },
          })
          .catch(() => undefined);
        sendError(res, 400, "INVITE_INVALID");
        return;
      }

      // Resolve the invited user row directly: store.getUserById() filters to
      // status='active', but the row we need is status='invited', so we read it
      // straight from the provider to get its tenant/role for the grant.
      const provider = getDatabaseProvider();
      const { openRoomixDatabase, openPostgresPool, closePostgresPool } = await import(
        "./server/db/database.ts"
      );

      type InvitedUserRow = {
        id: string;
        tenant_id: string;
        status: string;
        security_role: string;
      };
      const loadInvitedUser = async (): Promise<InvitedUserRow | null> => {
        if (provider === "postgres") {
          const pool = openPostgresPool();
          try {
            const r = await pool.query<InvitedUserRow>(
              `SELECT id, tenant_id, status, security_role FROM users WHERE id = $1 LIMIT 1`,
              [invite.userId],
            );
            return r.rows[0] ?? null;
          } finally {
            await closePostgresPool(pool).catch(() => undefined);
          }
        }
        const db = openRoomixDatabase();
        try {
          return (db
            .prepare(`SELECT id, tenant_id, status, security_role FROM users WHERE id = ? LIMIT 1`)
            .get(invite.userId) as InvitedUserRow | undefined) || null;
        } finally {
          try { db.close(); } catch { /* ignore */ }
        }
      };

      const userRow = await loadInvitedUser();
      if (!userRow) {
        sendError(res, 400, "INVITE_INVALID");
        return;
      }
      // Already activated? The invite is stale — treat as consumed.
      if (userRow.status === "active") {
        await inviteStore.markInviteUsed(invite.id).catch(() => undefined);
        sendError(res, 400, "INVITE_INVALID");
        return;
      }

      const passwordHash = makePasswordHash(password);
      const nowIsoTs = new Date().toISOString();

      const activateAndGrant = async () => {
        if (provider === "postgres") {
          const pool = openPostgresPool();
          try {
            await pool.query(
              `UPDATE users
                 SET password_hash = $1, status = 'active', session_version = session_version + 1, updated_at = $2
               WHERE id = $3`,
              [passwordHash, nowIsoTs, userRow.id],
            );
            const props = await pool.query<{ id: string; organization_id: string }>(
              `SELECT id, organization_id FROM properties WHERE tenant_id = $1 AND status != 'deleted'`,
              [userRow.tenant_id],
            );
            for (const prop of props.rows) {
              await pool.query(
                `INSERT INTO user_property_access (id, tenant_id, organization_id, property_id, user_id, role, permissions_json, status, created_at, updated_at)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
                 ON CONFLICT (user_id, property_id) DO UPDATE
                   SET role = EXCLUDED.role, status = EXCLUDED.status, updated_at = EXCLUDED.updated_at`,
                [
                  `access-${userRow.id}-${prop.id}`,
                  userRow.tenant_id,
                  prop.organization_id || "org-roomix-qa",
                  prop.id,
                  userRow.id,
                  userRow.security_role,
                  "[]",
                  "active",
                  nowIsoTs,
                  nowIsoTs,
                ],
              );
            }
          } finally {
            await closePostgresPool(pool).catch(() => undefined);
          }
          return;
        }
        const db = openRoomixDatabase();
        try {
          db.prepare(
            `UPDATE users
               SET password_hash = ?, status = 'active', session_version = session_version + 1, updated_at = ?
             WHERE id = ?`,
          ).run(passwordHash, nowIsoTs, userRow.id);
          const properties = db
            .prepare(`SELECT id, organization_id FROM properties WHERE tenant_id = ? AND status != 'deleted'`)
            .all(userRow.tenant_id) as Array<{ id: string; organization_id: string }>;
          for (const prop of properties) {
            db.prepare(
              `INSERT INTO user_property_access (id, tenant_id, organization_id, property_id, user_id, role, permissions_json, status, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(user_id, property_id) DO UPDATE SET role = excluded.role, status = excluded.status, updated_at = excluded.updated_at`,
            ).run(
              `access-${userRow.id}-${prop.id}`,
              userRow.tenant_id,
              prop.organization_id || "org-roomix-qa",
              prop.id,
              userRow.id,
              userRow.security_role,
              "[]",
              "active",
              nowIsoTs,
              nowIsoTs,
            );
          }
        } finally {
          try { db.close(); } catch { /* ignore */ }
        }
      };

      try {
        await activateAndGrant();
      } catch (err) {
        console.error("[client-invite] accept activation failed:", err);
        sendError(res, 500, "INVITE_PROVISIONING_FAILED");
        return;
      }

      // Single-use: consume immediately so a parallel submit cannot replay it.
      await inviteStore.markInviteUsed(invite.id);

      const authUser = await store.buildAuthUser(userRow.id);
      if (!authUser) {
        sendError(res, 500, "INVITE_PROVISIONING_FAILED");
        return;
      }
      // First login for the new client — stamp it (lastLoginAt stays null).
      await store.recordLogin(authUser.id);
      const loggedInUser = (await store.buildAuthUser(authUser.id)) || authUser;
      const session = await store.createSession(loggedInUser);
      res.setHeader("Set-Cookie", buildSessionCookie(session.token));
      req.security = buildAuthContext(loggedInUser);
      await store.recordAudit({
        actorUserId: loggedInUser.id,
        actorRole: loggedInUser.securityRole,
        tenantId: loggedInUser.tenantId,
        organizationId: loggedInUser.organizationId,
        propertyId: loggedInUser.activePropertyId,
        action: "client_invite_accepted",
        entityType: "user",
        entityId: loggedInUser.id,
        metadata: { inviteId: invite.id, sessionId: session.sessionId },
        ip,
        userAgent,
      });
      recordAuditEvent(req, "client_invite_accepted", "user", loggedInUser.id);
      res.json({ user: safeAuthUser(loggedInUser) });
    }),
  );

  // --- Platform Console — password reset (request + confirm) ---
  //
  // Both endpoints are PUBLIC (no session needed) but rate-limited via
  // loginRateLimiter and never reveal whether an email exists. The
  // request endpoint always returns 200 with a neutral message; the
  // confirm endpoint returns specific token errors only after the user
  // has presented a token (so a missing/expired token is not a leak).
  //
  // Tokens live ONLY as SHA-256 hashes in platform_password_reset_tokens.
  // The plaintext is surfaced once via email (when EMAIL_PROVIDER is
  // configured) or via the break-glass CLI (scripts/platform-reset-
  // superadmin-password.ts). It is never logged.
  app.post(
    "/api/platform/auth/password-reset/request",
    loginRateLimiter,
    asyncRoute(async (req, res) => {
      const email = normalizeAuthEmail(String(req.body?.email || ""));
      const ip = getClientIp(req);
      const NEUTRAL_RESPONSE = {
        ok: true,
        message: "Se este e-mail existir e tiver permissão, enviaremos instruções de recuperação.",
      };

      // Bail early on obviously bad input but still return the neutral
      // payload so attackers cannot tell good from bad emails.
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        await getAuthStore()
          .recordAudit({
            action: "platform_password_reset_request_invalid",
            entityType: "auth",
            entityId: "platform",
            severity: "info",
            ip,
            userAgent: String(req.headers["user-agent"] || ""),
            metadata: { reason: "invalid_email_format" },
          })
          .catch(() => undefined);
        res.json(NEUTRAL_RESPONSE);
        return;
      }

      const { openRoomixDatabase } = await import("./server/db/database.ts");
      const provider = getDatabaseProvider();

      // Look up the user without leaking whether it exists.
      let targetUser: { id: string; status: string; security_role: string } | null = null;
      if (provider === "postgres") {
        const { openPostgresPool } = await import("./server/db/database.ts");
        const pool = openPostgresPool();
        try {
          const result = await pool.query<{ id: string; status: string; security_role: string }>(
            `SELECT id, status, security_role
               FROM users
              WHERE email = $1
                AND password_hash != 'pending'
              LIMIT 1`,
            [email],
          );
          targetUser = result.rows[0] ?? null;
        } catch {
          /* swallow — neutral response below */
        }
      } else {
        const db = openRoomixDatabase();
        try {
          targetUser =
            (db
              .prepare(
                `SELECT id, status, security_role
                   FROM users
                  WHERE email = ?
                    AND password_hash != 'pending'
                  LIMIT 1`,
              )
              .get(email) as { id: string; status: string; security_role: string } | undefined) ||
            null;
        } catch {
          /* swallow */
        } finally {
          try {
            db.close();
          } catch {
            /* ignore */
          }
        }
      }

      // Conditions for issuing a token: user exists, is active, is a
      // platform operator (we don't issue reset tokens for non-operator
      // accounts via the platform endpoint — those go through the SaaS
      // owner-portal flow, not yet implemented).
      const eligible =
        targetUser &&
        targetUser.status === "active" &&
        targetUser.security_role === "SUPER_ADMIN_ROOMIX";

      if (!eligible) {
        // Audit log without PII (no email, no userId). Constant-time
        // delay would be nicer; for now the rate limiter + neutral
        // response are the primary protections.
        await getAuthStore()
          .recordAudit({
            action: "platform_password_reset_request_ignored",
            entityType: "auth",
            entityId: "platform",
            severity: "info",
            ip,
            userAgent: String(req.headers["user-agent"] || ""),
            metadata: {
              reason: targetUser
                ? targetUser.status !== "active"
                  ? "user_not_active"
                  : "not_operator"
                : "user_not_found",
            },
          })
          .catch(() => undefined);
        res.json(NEUTRAL_RESPONSE);
        return;
      }

      // Issue the token. Plaintext stays in memory long enough to send
      // the email + audit; never logged.
      let issued: Awaited<ReturnType<ReturnType<typeof getPasswordResetStore>["issueToken"]>>;
      try {
        issued = await getPasswordResetStore().issueToken({
          userId: targetUser!.id,
          requestedIp: ip,
          userAgent: String(req.headers["user-agent"] || ""),
        });
      } catch (err) {
        // Even on DB failure, return neutral. Log the failure server-side
        // so ops can react.
        // eslint-disable-next-line no-console
        console.error("[password-reset] issueToken failed:", err);
        res.json(NEUTRAL_RESPONSE);
        return;
      }

      const consoleBase = (process.env.VITE_PLATFORM_CONSOLE_URL || process.env.FRONTEND_ORIGIN || "")
        .trim()
        .replace(/\/$/, "");
      const resetLink = consoleBase
        ? `${consoleBase}/?reset-token=${encodeURIComponent(issued.token)}`
        : `(set VITE_PLATFORM_CONSOLE_URL to enable the link)`;

      // Try to send via configured provider. Audit captures only the
      // outcome flag and the provider, never the token or the email.
      const emailResult = await sendEmail({
        to: email,
        subject: "Roomix Platform Console · Redefinir senha",
        text:
          "Você (ou alguém) solicitou redefinição da sua senha no Roomix Platform Console.\n\n" +
          `Use o link abaixo nos próximos 30 minutos para criar uma nova senha:\n\n${resetLink}\n\n` +
          "Se você não pediu isso, ignore este e-mail. O link expira sozinho.",
      });

      await getAuthStore()
        .recordAudit({
          actorUserId: targetUser!.id,
          action: "platform_password_reset_request_issued",
          entityType: "auth",
          entityId: "platform",
          severity: "info",
          ip,
          userAgent: String(req.headers["user-agent"] || ""),
          metadata: {
            tokenId: issued.id,
            expiresAt: issued.expiresAt.toISOString(),
            emailDelivered: emailResult.delivered,
            emailProvider: emailResult.provider,
            emailReason: emailResult.reason ?? null,
          },
        })
        .catch(() => undefined);

      // Always return the same payload regardless of email outcome.
      // If email is not configured, the operator can recover the link
      // via the break-glass CLI or by reading the audit log of the issue
      // event (which records tokenId, NOT the token).
      res.json(NEUTRAL_RESPONSE);
    }),
  );

  app.post(
    "/api/platform/auth/password-reset/confirm",
    loginRateLimiter,
    asyncRoute(async (req, res) => {
      const token = String(req.body?.token || "").trim();
      const password = String(req.body?.password || "");
      const ip = getClientIp(req);

      if (!token) {
        sendError(res, 400, "RESET_TOKEN_REQUIRED");
        return;
      }
      const policyError = validatePasswordPolicy(password);
      if (policyError) {
        sendError(res, 400, policyError);
        return;
      }

      const store = getPasswordResetStore();
      const valid = await store.findValidToken(token);
      if (!valid) {
        await getAuthStore()
          .recordAudit({
            action: "platform_password_reset_confirm_invalid",
            entityType: "auth",
            entityId: "platform",
            severity: "warning",
            ip,
            userAgent: String(req.headers["user-agent"] || ""),
            metadata: { reason: "token_not_found_or_expired" },
          })
          .catch(() => undefined);
        sendError(res, 400, "RESET_TOKEN_INVALID");
        return;
      }

      // Update password + bump session_version atomically. Mark token
      // used immediately after so a parallel submit cannot reuse it.
      const newHash = makePasswordHash(password);
      const provider = getDatabaseProvider();
      try {
        if (provider === "postgres") {
          const { openPostgresPool } = await import("./server/db/database.ts");
          const pool = openPostgresPool();
          await pool.query(
            `UPDATE users
                SET password_hash = $1,
                    session_version = session_version + 1,
                    updated_at = $2
              WHERE id = $3`,
            [newHash, new Date().toISOString(), valid.userId],
          );
        } else {
          const { openRoomixDatabase } = await import("./server/db/database.ts");
          const db = openRoomixDatabase();
          try {
            db.prepare(
              `UPDATE users
                  SET password_hash = ?,
                      session_version = session_version + 1,
                      updated_at = ?
                WHERE id = ?`,
            ).run(newHash, new Date().toISOString(), valid.userId);
          } finally {
            try {
              db.close();
            } catch {
              /* ignore */
            }
          }
        }
      } catch (err) {
        // eslint-disable-next-line no-console
        console.error("[password-reset] confirm update failed:", err);
        sendError(res, 500, "RESET_UPDATE_FAILED");
        return;
      }

      await store.markTokenUsed(valid.id);

      await getAuthStore()
        .recordAudit({
          actorUserId: valid.userId,
          action: "platform_password_reset_confirm_success",
          entityType: "auth",
          entityId: "platform",
          severity: "info",
          ip,
          userAgent: String(req.headers["user-agent"] || ""),
          metadata: { tokenId: valid.id },
        })
        .catch(() => undefined);

      res.json({ ok: true, message: "Senha atualizada com sucesso. Faça login com a nova senha." });
    }),
  );

  app.post(
    "/api/auth/customer-activation/confirm",
    loginRateLimiter,
    asyncRoute(async (req, res) => {
      const token = String(req.body?.token || "").trim();
      const password = String(req.body?.password || "");
      const policyError = validatePasswordPolicy(password);
      if (policyError) {
        sendError(res, 400, policyError);
        return;
      }
      try {
        const activated = await getCustomerOnboardingService().confirmActivation(
          token,
          makePasswordHash(password),
        );
        const authUser = await getAuthStore().buildAuthUser(activated.userId);
        if (!authUser) {
          sendError(res, 500, "CUSTOMER_ACTIVATION_CONTEXT_FAILED");
          return;
        }
        res.json({ ok: true, user: safeAuthUser(authUser) });
      } catch (error) {
        if (error instanceof CustomerOnboardingError) {
          sendError(res, error.status, error.code);
          return;
        }
        if (process.env.NODE_ENV !== "test") {
          console.error(
            "[CUSTOMER_ACTIVATION_ERROR]",
            error instanceof Error ? error.name : "unknown",
          );
        }
        sendError(res, 500, "CUSTOMER_ACTIVATION_FAILED");
      }
    }),
  );

  app.get(
    "/api/internal/preview/customer-onboarding/readiness",
    asyncRoute(async (_req, res) => {
      if (process.env.VERCEL_ENV !== "preview") {
        sendError(res, 404, "API_ROUTE_NOT_FOUND");
        return;
      }
      const pool = openOwnedPostgresPool(getMigrationDatabaseUrl());
      try {
        res.json({
          ok: true,
          readiness: await inspectPreviewOnboardingReadiness(pool, process.env),
        });
      } catch (error) {
        if (error instanceof PreviewOnboardingOperationError) {
          sendError(res, error.status, error.code);
          return;
        }
        console.error(
          "[PREVIEW_ONBOARDING_READINESS_ERROR]",
          error instanceof Error ? error.name : "unknown",
        );
        sendError(res, 500, "PREVIEW_ONBOARDING_READINESS_FAILED");
      } finally {
        await closePostgresPool(pool);
      }
    }),
  );

  app.post(
    "/api/internal/preview/customer-onboarding/migrate",
    asyncRoute(async (req, res) => {
      if (process.env.VERCEL_ENV !== "preview") {
        sendError(res, 404, "API_ROUTE_NOT_FOUND");
        return;
      }
      const pool = openOwnedPostgresPool(getMigrationDatabaseUrl());
      try {
        const migrationPath = path.join(
          process.cwd(),
          "supabase",
          "migrations",
          "20260624114119_044_customer_account_onboarding.sql",
        );
        const result = await applyPreviewOnboardingMigration(
          pool,
          process.env,
          String(req.get("x-roomix-preview-onboarding-secret") || ""),
          fs.readFileSync(migrationPath, "utf8"),
        );
        res.json({ ok: true, ...result });
      } catch (error) {
        if (error instanceof PreviewOnboardingOperationError) {
          sendError(res, error.status, error.code);
          return;
        }
        console.error(
          "[PREVIEW_ONBOARDING_MIGRATION_ERROR]",
          error instanceof Error ? error.name : "unknown",
        );
        sendError(res, 500, "PREVIEW_ONBOARDING_MIGRATION_FAILED");
      } finally {
        await closePostgresPool(pool);
      }
    }),
  );

  app.get("/api/health", asyncRoute(async (_req, res) => {
    res.json({
      ok: true,
      status: "ok",
      mode: process.env.NODE_ENV || "development",
      vercelEnvironment: process.env.VERCEL_ENV || "local",
      channelMode: readChannelManagerMode(),
      databaseProvider: getSafeDatabaseProvider(),
      timestamp: new Date().toISOString(),
      outbox: await directChannelOutbox.getStats(),
    });
  }));

  // --- Internal cron endpoints (Vercel Cron) ----------------------------------
  // In serverless mode the in-process setInterval workers do NOT run (see the
  // ROOMIX_SERVERLESS guard near app.listen). Instead, Vercel Cron POSTs to these
  // endpoints on a schedule and we invoke the SAME drain logic the CLI scripts use
  // (scripts/channel-manager-outbox-drain.ts, scripts/communication-automations-drain.ts,
  // scripts/expire-manual-payments.ts). No child processes are spawned.
  //
  // Auth: Vercel automatically attaches `Authorization: Bearer <CRON_SECRET>` to
  // cron invocations when the CRON_SECRET env var is configured on the project.
  // ROOMIX_INTERNAL_JOB_SECRET is accepted as a secondary internal-job secret for
  // non-Vercel dispatchers. We fail CLOSED: if both are unset we return 503; an
  // absent/invalid token returns 401. These routes are registered BEFORE the
  // authenticated `/api` middleware and before any SPA fallback so they are
  // reachable without a session.
  const authorizeCronRequest = (req: express.Request, res: express.Response): boolean => {
    const acceptedSecrets = [
      process.env.CRON_SECRET,
      process.env.ROOMIX_INTERNAL_JOB_SECRET,
    ].map((value) => String(value || "")).filter(Boolean);
    if (acceptedSecrets.length === 0) {
      // Fail-closed: never run unauthenticated drains in production.
      sendError(res, 503, "CRON_SECRET_NOT_CONFIGURED");
      return false;
    }
    const header = String(req.headers.authorization || "");
    const provided = Buffer.from(header);
    const ok = acceptedSecrets.some((secret) => {
      const reference = Buffer.from(`Bearer ${secret}`);
      return provided.length === reference.length && nodeCrypto.timingSafeEqual(provided, reference);
    });
    if (!ok) {
      sendError(res, 401, "CRON_UNAUTHORIZED");
      return false;
    }
    return true;
  };

  // System context for the manual-payment expiry sweep. Mirrors the internal,
  // all-property SUPER_ADMIN context used by scripts/expire-manual-payments.ts.
  const buildManualPaymentExpirySystemContext = (): AuthContext => {
    const tenantId = process.env.ROOMIX_TENANT_ID || process.env.ROOMIX_DEFAULT_TENANT_ID || "tenant-roomix-qa";
    const organizationId =
      process.env.ROOMIX_ORGANIZATION_ID || process.env.ROOMIX_DEFAULT_ORGANIZATION_ID || "org-roomix-qa";
    const workspaceId =
      process.env.ROOMIX_WORKSPACE_ID || process.env.ROOMIX_DEFAULT_WORKSPACE_ID || "workspace-roomix-qa";
    return {
      user: {
        id: "system-roomix-manual-payment-expirer",
        name: "Roomix System",
        email: "system@roomix.local",
        role: "SUPER_ADMIN_ROOMIX",
        securityRole: "SUPER_ADMIN_ROOMIX",
        passwordHash: "",
        tenantId,
        organizationId,
        workspaceId,
        propertyIds: [],
        sessionVersion: 1,
      },
      actorUserId: "system-roomix-manual-payment-expirer",
      tenantId,
      organizationId,
      workspaceId,
      role: "SUPER_ADMIN_ROOMIX",
      securityRole: "SUPER_ADMIN_ROOMIX",
      permissions: ["reservations:read", "reservations:write", "inventory:read"],
      allowedPropertyIds: [],
      canAccessAllProperties: true,
    };
  };

  // Channel Manager outbox drain. Reuses channelManagerOutboxWorker.runOnce(),
  // which delivers a single batch bounded by CHANNEL_MANAGER_OUTBOX_WORKER_BATCH_SIZE
  // and uses the DB per-job lock (workerId) for idempotency across overlapping runs.
  app.post(
    "/api/internal/cron/channel-manager-outbox-drain",
    asyncRoute(async (req, res) => {
      if (!authorizeCronRequest(req, res)) return;
      if (isChannelManagerDisabled()) {
        res.json({
          ok: true,
          job: "channel-manager-outbox-drain",
          result: { skipped: true, reason: "channel_manager_disabled" },
        });
        return;
      }
      const result = await channelManagerOutboxWorker.runOnce();
      res.json({ ok: true, job: "channel-manager-outbox-drain", result });
    }),
  );

  // Communication automations drain. Reuses communicationAutomationWorker.runOnce(),
  // which calls drainCommunicationAutomationsOnce() bounded by
  // COMMUNICATION_AUTOMATION_WORKER_BATCH_SIZE.
  app.post(
    "/api/internal/cron/communication-automations-drain",
    asyncRoute(async (req, res) => {
      if (!authorizeCronRequest(req, res)) return;
      const result = await communicationAutomationWorker.runOnce();
      res.json({ ok: true, job: "communication-automations-drain", result });
    }),
  );

  // Expire stale manual-payment reservations across all properties. Mirrors the
  // sweep in scripts/expire-manual-payments.ts but reuses the shared store
  // singletons (no per-call store.close() — they are process-lived in serverless).
  app.post(
    "/api/internal/cron/expire-manual-payments",
    asyncRoute(async (req, res) => {
      if (!authorizeCronRequest(req, res)) return;
      const systemContext = buildManualPaymentExpirySystemContext();
      const now = new Date();
      const properties = await getInventoryStore().listProperties(systemContext);
      let expired = 0;
      const expiredReservationIds: string[] = [];
      for (const property of properties) {
        const expiredReservations = await getGuestReservationStore().findExpiredManualPaymentReservations(
          systemContext,
          property.id,
          now,
        );
        for (const reservation of expiredReservations) {
          await getGuestReservationStore().expireManualPaymentReservation(
            systemContext,
            property.id,
            reservation.id,
            systemContext.actorUserId,
            now,
          );
          expired += 1;
          expiredReservationIds.push(reservation.id);
        }
      }
      res.json({
        ok: true,
        job: "expire-manual-payments",
        result: {
          expired,
          checkedProperties: properties.length,
          expiredReservationIds,
          now: now.toISOString(),
        },
      });
    }),
  );

  // Agent operational loops. Serverless-safe: one bounded cron invocation claims
  // due rows atomically from agent_loop_definitions, executes a small batch, then
  // persists run state/budget/lock release in Supabase/Postgres.
  app.post(
    "/api/internal/cron/agent-loops-run",
    asyncRoute(async (req, res) => {
      if (!authorizeCronRequest(req, res)) return;
      await initAgentLoops();
      const result = await runDueLoops(getAgentLoopStore(), {
        batchSize: Math.max(1, Number(process.env.ROOMIX_AGENT_LOOP_WORKER_BATCH_SIZE || 10)),
        lockTimeoutMs: Math.max(30_000, Number(process.env.ROOMIX_AGENT_LOOP_LOCK_TIMEOUT_MS || 300_000)),
      });
      res.json({ ok: true, job: "agent-loops-run", result });
    }),
  );
  // --- End internal cron endpoints --------------------------------------------

  app.post("/api/webhooks/channel-manager", (req, res) => {
    if (isChannelManagerDisabled()) {
      sendError(res, 503, "CHANNEL_MANAGER_DISABLED");
      return;
    }
    const rawBody = (req as express.Request & { rawBody?: string }).rawBody || "";
    if (!validateWebhookSignature(req, rawBody)) {
      sendError(res, 401, "WEBHOOK_SIGNATURE_INVALID");
      return;
    }
    recordAuditEvent(req, "channel_manager_webhook_received", "webhook", String(req.body?.eventType || "unknown"));
    res.status(200).send("OK");
  });

  // ----------------------------------------------------------------------
  // Channel Manager INBOUND reservation webhook (homologation).
  //
  // Pipeline:
  //   1. HMAC signature validation (validateWebhookSignature, same gate as
  //      the existing /api/webhooks/channel-manager).
  //   2. Feature flag gate: CHANNEL_MANAGER_INBOUND_ENABLED must be "true",
  //      and CHANNEL_MANAGER_INBOUND_MODE must be a known value
  //      (mock|homologation|production). Production also requires the
  //      operator to have explicitly authorized real OTA — but at this
  //      layer we just record the value; no real OTA call is ever made
  //      from this endpoint.
  //   3. Payload validation (normalizeInboundReservationPayload from the
  //      contract module — every field is checked; PII never logged).
  //   4. Property lookup (channelManagerInboundProperties helper) → synth
  //      system AuthContext for downstream stores.
  //   5. Room mapping (channel + externalListingId → internal roomId). NO
  //      fallback to any other room. Missing mapping returns 422.
  //   6. Idempotency check via inboundLedger (process-local Map keyed by
  //      computeInboundIdempotencyKey).
  //   7. Guest auto-create (system inbound flag) — minimum field set.
  //   8. Try createReservation with the mapped roomId + source=channel +
  //      metadata.externalReservationId/Listing. ensureNoReservationConflict
  //      runs server-side. On 409 → recordOverbookingIncident (idempotent
  //      via the existing UNIQUE index).
  //   9. Audit log: outcome + sanitized payload (NO guest name/email/doc).
  //
  // NO REAL OTA CALL. CHANNEL_MANAGER_OUTBOX_WORKER_ENABLED is not toggled.
  // ----------------------------------------------------------------------

  // Persistent inbound ledger is now in DB (channel_manager_inbound_events).
  // The in-memory ledger from the previous sprint is removed — replay survives
  // restart because UNIQUE(idempotency_key) on the events table is the source
  // of truth. The legacy env-seed for the in-memory mapping store stays for
  // back-compat in non-Postgres dev environments; new prod uses the DB.
  const seededMappings = seedRoomMappingsFromEnv(channelManagerInboundRoomMappingStore);
  if (seededMappings > 0) {
    console.log(`[channel-manager-inbound] seeded ${seededMappings} legacy in-memory mappings from env`);
  }

  // Guest dedup helper (property-scoped). Searches by email + documentNumber
  // exact match within the SAME property/tenant. NEVER searches across
  // properties — cross-property reuse is explicitly forbidden by the spec.
  // Returns null when no match (or when both email and document are empty),
  // letting the caller create a new guest.
  const findExistingGuestForInbound = async (
    context: AuthContext,
    propertyId: string,
    payload: { guestEmail?: string | null; guestDocument?: string | null },
  ): Promise<{ guestId: string; reused: "email" | "document" } | null> => {
    const email = (payload.guestEmail || "").trim().toLowerCase();
    const doc = (payload.guestDocument || "").trim();
    if (!email && !doc) return null;
    try {
      const guests = await getGuestReservationStore().listGuests(context, propertyId);
      // Prefer email match (typically more reliable on OTAs).
      if (email) {
        const byEmail = guests.find(
          (g) => (g.email || "").trim().toLowerCase() === email,
        );
        if (byEmail) return { guestId: byEmail.id, reused: "email" };
      }
      if (doc) {
        // GuestRecord exposes only `documentNumberMasked` (PII redaction).
        // Match by the last-4-digit mask the repository constructs:
        // `***{digits.slice(-4)}`. If the inbound document is too short to
        // produce 4 digits, fall through to "no match".
        const digits = doc.replace(/\D/g, "");
        if (digits.length >= 4) {
          const expectedMask = `***${digits.slice(-4)}`;
          const byDoc = guests.find(
            (g) => (g.documentNumberMasked || "") === expectedMask,
          );
          if (byDoc) return { guestId: byDoc.id, reused: "document" };
        }
      }
    } catch {
      // If listGuests fails, fall back to creating a new guest. Never
      // crash the inbound on dedup failure.
    }
    return null;
  };

  const getInboundMode = (): ChannelManagerInboundMode | null => {
    const raw = String(process.env.CHANNEL_MANAGER_INBOUND_MODE || "").trim().toLowerCase();
    if (!ALLOWED_INBOUND_MODES.has(raw as ChannelManagerInboundMode)) return null;
    return raw as ChannelManagerInboundMode;
  };
  const isInboundEnabled = (): boolean =>
    String(process.env.CHANNEL_MANAGER_INBOUND_ENABLED || "").toLowerCase() === "true";

  app.post("/api/webhooks/channel-manager/inbound", asyncRoute(async (req, res) => {
    if (isChannelManagerDisabled()) {
      sendError(res, 503, "CHANNEL_MANAGER_DISABLED");
      return;
    }
    const rawBody = (req as express.Request & { rawBody?: string }).rawBody || "";
    if (!validateWebhookSignature(req, rawBody)) {
      sendError(res, 401, "WEBHOOK_SIGNATURE_INVALID");
      return;
    }
    if (!isInboundEnabled()) {
      sendError(res, 503, "CHANNEL_MANAGER_INBOUND_DISABLED");
      return;
    }
    const mode = getInboundMode();
    if (!mode) {
      sendError(res, 503, "CHANNEL_MANAGER_INBOUND_MODE_INVALID");
      return;
    }
    const validation = normalizeInboundReservationPayload(req.body);
    if (validation.ok === false) {
      const validationCode = validation.code;
      recordAuditEvent(req, "channel_manager_inbound_invalid", "channel_manager_inbound", validationCode, {
        code: validationCode,
      });
      sendError(res, 400, validationCode);
      return;
    }
    const payload = validation.payload;
    // Look up the target property to discover its tenantId. The lookup
    // throws if the property doesn't exist or is deleted; we map that to
    // 404 so the channel partner can surface a clear "property not found"
    // upstream.
    let property;
    try {
      // Use a temporary super-admin context that allowAll, then we tighten
      // to the property's actual tenant for downstream calls.
      const bootstrapContext = buildChannelManagerInboundContext({
        tenantId: "__bootstrap__",
        organizationId: "__bootstrap__",
        workspaceId: "__bootstrap__",
        propertyId: payload.propertyId,
      });
      property = await getInventoryStore().getProperty(bootstrapContext, payload.propertyId);
    } catch (error) {
      if (error instanceof SecurityError && error.status === 403) {
        sendError(res, 404, "CHANNEL_MANAGER_INBOUND_PROPERTY_NOT_FOUND");
        return;
      }
      throw error;
    }
    if (!property?.id) {
      sendError(res, 404, "CHANNEL_MANAGER_INBOUND_PROPERTY_NOT_FOUND");
      return;
    }
    const context = buildChannelManagerInboundContext({
      tenantId: property.tenantId,
      organizationId: property.organizationId,
      workspaceId: property.workspaceId,
      propertyId: property.id,
    });
    const idempotencyKey = computeInboundIdempotencyKey({
      tenantId: context.tenantId,
      propertyId: property.id,
      channel: payload.channel,
      externalReservationId: payload.externalReservationId,
    });
    const payloadHash = nodeCrypto.createHash("sha256").update(rawBody).digest("hex");
    const channelDb = payload.channel as ChannelManagerInboundChannelDb;
    // Persistent replay short-circuit. Survives container restart because
    // UNIQUE(idempotency_key) lives on channel_manager_inbound_events.
    const priorEvent = await getChannelManagerInboundStore().getInboundEventByIdempotency(
      context,
      property.id,
      idempotencyKey,
    );
    if (priorEvent) {
      const replayOutcome: ChannelManagerInboundOutcomeDb =
        priorEvent.outcome === "reservation_created"
          ? "reservation_replayed"
          : priorEvent.outcome === "incident_opened"
            ? "incident_replayed"
            : priorEvent.outcome;
      recordAuditEvent(req, "channel_manager_inbound_replay", "channel_manager_inbound", idempotencyKey, {
        outcome: replayOutcome,
        mode,
        ...sanitizeInboundForLogging(payload),
      });
      res.status(200).json({
        outcome: replayOutcome,
        ...(priorEvent.reservationId ? { reservationId: priorEvent.reservationId } : {}),
        ...(priorEvent.incidentId ? { incidentId: priorEvent.incidentId } : {}),
      });
      return;
    }
    // Resolve room mapping (DB-backed; reactivation-aware). NO fallback.
    const mapping = await getChannelManagerInboundStore().resolveInboundRoomMapping(
      context,
      property.id,
      channelDb,
      payload.externalListingId,
    );
    if (!mapping) {
      const eventInput = {
        channel: channelDb,
        externalReservationId: payload.externalReservationId,
        externalListingId: payload.externalListingId,
        idempotencyKey,
        outcome: "mapping_missing" as ChannelManagerInboundOutcomeDb,
        payloadHash,
        status: "processed" as const,
        errorCode: "CHANNEL_MANAGER_INBOUND_ROOM_MAPPING_MISSING",
        notes: null,
        metadata: { mode, ...sanitizeInboundForLogging(payload) },
      };
      await getChannelManagerInboundStore().recordInboundEvent(context, property.id, eventInput);
      await recordPersistentAudit(
        req,
        "channel_manager_inbound_mapping_missing",
        "channel_manager_inbound",
        idempotencyKey,
        { mode, ...sanitizeInboundForLogging(payload) },
      );
      recordAuditEvent(
        req,
        "channel_manager_inbound_mapping_missing",
        "channel_manager_inbound",
        idempotencyKey,
        { mode, channel: payload.channel, externalListingId: payload.externalListingId },
      );
      sendError(res, 422, "CHANNEL_MANAGER_INBOUND_ROOM_MAPPING_MISSING");
      return;
    }
    // Guest dedup: try to reuse an existing guest in this PROPERTY (never
    // across properties) by email or document. Fall back to a new guest.
    let guestId: string;
    let guestReused: "email" | "document" | null = null;
    const reuse = await findExistingGuestForInbound(context, property.id, {
      guestEmail: payload.guestEmail,
      guestDocument: payload.guestDocument,
    });
    if (reuse) {
      guestId = reuse.guestId;
      guestReused = reuse.reused;
    } else {
      try {
        const guest = await getGuestReservationStore().createGuest(context, property.id, {
          fullName: payload.guestName,
          email: payload.guestEmail || "",
          documentType: payload.guestDocument ? "passport" : "other",
          documentNumber: payload.guestDocument || null,
          country: "BR",
          status: "active",
        } as never);
        guestId = guest.id;
      } catch (error) {
        if (error instanceof SecurityError) {
          sendError(res, error.status, error.code);
          return;
        }
        throw error;
      }
    }
    // Try createReservation. The store's ensureNoReservationConflict runs
    // server-side; on 409 we record an incident instead.
    try {
      const reservation = await getGuestReservationStore().createReservation(
        context,
        property.id,
        {
          guestId,
          roomId: mapping.internalRoomId,
          bedId: null,
          checkInDate: payload.checkInDate,
          checkOutDate: payload.checkOutDate,
          status: "confirmed",
          source: payload.channel,
          adults: payload.adults,
          children: payload.children,
          totalAmount: payload.totalAmount,
          notes: payload.notes,
          metadata: {
            channelManagerInbound: {
              channel: payload.channel,
              externalReservationId: payload.externalReservationId,
              externalListingId: payload.externalListingId,
              idempotencyKey,
              mode,
              guestReused,
              receivedAt: new Date().toISOString(),
            },
          },
        } as never,
      );
      await getChannelManagerInboundStore().recordInboundEvent(context, property.id, {
        channel: channelDb,
        externalReservationId: payload.externalReservationId,
        externalListingId: payload.externalListingId,
        idempotencyKey,
        outcome: "reservation_created",
        reservationId: reservation.id,
        payloadHash,
        status: "processed",
        metadata: { mode, guestReused, channel: payload.channel },
      });
      await recordPersistentAudit(
        req,
        "channel_manager_inbound_reservation_created",
        "reservation",
        reservation.id,
        {
          propertyId: property.id,
          channel: payload.channel,
          externalReservationId: payload.externalReservationId,
          mode,
          guestReused,
        },
      );
      recordAuditEvent(req, "channel_manager_inbound_reservation_created", "reservation", reservation.id, {
        propertyId: property.id,
        channel: payload.channel,
        mode,
        guestReused,
      });
      res.status(201).json({ outcome: "reservation_created", reservation, guestReused });
      return;
    } catch (error) {
      if (error instanceof SecurityError && error.code === "RESERVATION_DATE_CONFLICT") {
        const { incident, created } = await getOverbookingIncidentStore().recordOverbookingIncident(
          context,
          property.id,
          {
            tenantId: context.tenantId,
            propertyId: property.id,
            roomId: mapping.internalRoomId,
            sourceChannel: payload.channel as OverbookingSourceChannel,
            externalReservationId: payload.externalReservationId,
            checkInDate: payload.checkInDate,
            checkOutDate: payload.checkOutDate,
            severity: "warning",
            notes: payload.notes || `Inbound ${payload.channel} · external ${payload.externalReservationId}`,
            createdByUserId: SYSTEM_INBOUND_USER_ID,
          },
        );
        await getChannelManagerInboundStore().recordInboundEvent(context, property.id, {
          channel: channelDb,
          externalReservationId: payload.externalReservationId,
          externalListingId: payload.externalListingId,
          idempotencyKey,
          outcome: created ? "incident_opened" : "incident_replayed",
          incidentId: incident.id,
          payloadHash,
          status: "processed",
          metadata: { mode, channel: payload.channel },
        });
        await recordPersistentAudit(
          req,
          created ? "channel_manager_inbound_incident_opened" : "channel_manager_inbound_incident_replay",
          "overbooking_incident",
          incident.id,
          {
            propertyId: property.id,
            channel: payload.channel,
            externalReservationId: payload.externalReservationId,
            mode,
          },
        );
        recordAuditEvent(
          req,
          created ? "channel_manager_inbound_incident_opened" : "channel_manager_inbound_incident_replay",
          "overbooking_incident",
          incident.id,
          {
            propertyId: property.id,
            channel: payload.channel,
            mode,
          },
        );
        res.status(202).json({
          outcome: created ? "incident_opened" : "incident_replayed",
          incident,
        });
        return;
      }
      if (error instanceof SecurityError) {
        sendError(res, error.status, error.code);
        return;
      }
      throw error;
    }
  }));

  // Admin endpoints for room mapping management — DB-backed via
  // channel_manager_inbound_room_mappings table. Property scope enforced by
  // requireDbPropertyAccess + the repository's getPropertyRow.
  app.get(
    "/api/properties/:propertyId/channel-manager/inbound/mappings",
    requireDbPropertyAccess,
    requireDbPermission("channel:read"),
    asyncRoute(async (req, res) => {
      try {
        const channel =
          typeof req.query.channel === "string"
            ? (req.query.channel as ChannelManagerInboundChannelDb)
            : undefined;
        const activeRaw = typeof req.query.active === "string" ? req.query.active : undefined;
        const filter: { channel?: ChannelManagerInboundChannelDb; active?: boolean } = {};
        if (channel) filter.channel = channel;
        if (activeRaw === "true") filter.active = true;
        if (activeRaw === "false") filter.active = false;
        const mappings = await getChannelManagerInboundStore().listInboundRoomMappings(
          req.security!,
          req.params.propertyId,
          filter,
        );
        res.json({ propertyId: req.params.propertyId, mappings });
      } catch (error) {
        if (error instanceof SecurityError) {
          sendError(res, error.status, error.code);
          return;
        }
        throw error;
      }
    }),
  );

  app.post(
    "/api/properties/:propertyId/channel-manager/inbound/mappings",
    requireDbPropertyAccess,
    requireDbPermission("channel:write"),
    asyncRoute(async (req, res) => {
      const body = (req.body || {}) as {
        channel?: ChannelManagerInboundChannelDb;
        externalListingId?: string;
        externalListingName?: string | null;
        internalRoomId?: string;
        metadata?: Record<string, unknown>;
      };
      if (!body.channel || !body.externalListingId || !body.internalRoomId) {
        sendError(res, 400, "CHANNEL_MANAGER_INBOUND_MAPPING_FIELDS_REQUIRED");
        return;
      }
      try {
        const mapping = await getChannelManagerInboundStore().registerInboundRoomMapping(
          req.security!,
          req.params.propertyId,
          {
            channel: body.channel,
            externalListingId: body.externalListingId,
            externalListingName: body.externalListingName ?? null,
            internalRoomId: body.internalRoomId,
            createdByUserId: req.security?.actorUserId || null,
            metadata: body.metadata,
          },
        );
        await recordPersistentAudit(
          req,
          "channel_manager_inbound_mapping_registered",
          "channel_manager_inbound_mapping",
          mapping.id,
          {
            channel: mapping.channel,
            externalListingId: mapping.externalListingId,
            internalRoomId: mapping.internalRoomId,
            propertyId: mapping.propertyId,
          },
        );
        res.status(201).json({ mapping });
      } catch (error) {
        if (error instanceof SecurityError) {
          sendError(res, error.status, error.code);
          return;
        }
        throw error;
      }
    }),
  );

  app.delete(
    "/api/properties/:propertyId/channel-manager/inbound/mappings/:mappingId",
    requireDbPropertyAccess,
    requireDbPermission("channel:write"),
    asyncRoute(async (req, res) => {
      try {
        const mapping = await getChannelManagerInboundStore().deactivateInboundRoomMapping(
          req.security!,
          req.params.propertyId,
          req.params.mappingId,
        );
        if (!mapping) {
          sendError(res, 404, "CHANNEL_MANAGER_INBOUND_MAPPING_NOT_FOUND");
          return;
        }
        await recordPersistentAudit(
          req,
          "channel_manager_inbound_mapping_deactivated",
          "channel_manager_inbound_mapping",
          mapping.id,
          { propertyId: mapping.propertyId },
        );
        res.json({ mapping });
      } catch (error) {
        if (error instanceof SecurityError) {
          sendError(res, error.status, error.code);
          return;
        }
        throw error;
      }
    }),
  );

  // Inbound events list — operator view. Defaults to "mapping_missing" pending
  // items but supports a generic outcome filter. Read-only.
  app.get(
    "/api/properties/:propertyId/channel-manager/inbound/events",
    requireDbPropertyAccess,
    requireDbPermission("channel:read"),
    asyncRoute(async (req, res) => {
      try {
        const outcome =
          typeof req.query.outcome === "string"
            ? (req.query.outcome as ChannelManagerInboundOutcomeDb)
            : undefined;
        const pendingMappingOnly = req.query.pendingMappingOnly === "true";
        const limit = Math.max(1, Math.min(500, Number(req.query.limit || 100)));
        const events = await getChannelManagerInboundStore().listInboundEvents(
          req.security!,
          req.params.propertyId,
          { outcome, pendingMappingOnly, limit },
        );
        res.json({ propertyId: req.params.propertyId, events });
      } catch (error) {
        if (error instanceof SecurityError) {
          sendError(res, error.status, error.code);
          return;
        }
        throw error;
      }
    }),
  );

  // Mark an inbound event resolved (e.g., after the operator mapped the room
  // and chose to dismiss the "mapping missing" alert).
  app.post(
    "/api/properties/:propertyId/channel-manager/inbound/events/:eventId/resolve",
    requireDbPropertyAccess,
    requireDbPermission("channel:write"),
    asyncRoute(async (req, res) => {
      const body = (req.body || {}) as { notes?: string };
      try {
        const event = await getChannelManagerInboundStore().resolveInboundEvent(
          req.security!,
          req.params.propertyId,
          req.params.eventId,
          { notes: typeof body.notes === "string" ? body.notes : null },
        );
        if (!event) {
          sendError(res, 404, "CHANNEL_MANAGER_INBOUND_EVENT_NOT_FOUND");
          return;
        }
        await recordPersistentAudit(
          req,
          "channel_manager_inbound_event_resolved",
          "channel_manager_inbound_event",
          event.id,
          { propertyId: event.propertyId, outcome: event.outcome },
        );
        res.json({ event });
      } catch (error) {
        if (error instanceof SecurityError) {
          sendError(res, error.status, error.code);
          return;
        }
        throw error;
      }
    }),
  );

  const handleMercadoPagoPaymentWebhook = asyncRoute(async (req, res) => {
    const payload = req.body || {};
    const webhookSecret = process.env.MERCADO_PAGO_WEBHOOK_SECRET || process.env.PAYMENT_WEBHOOK_SECRET || "";
    const signature = String(req.headers["x-signature"] || req.headers["x-meli-signature"] || "");
    const signatureValid = !webhookSecret || signature.includes(webhookSecret);
    try {
      await processWebhookEvent(
        getPaymentGatewayStore(),
        "mercado_pago",
        payload,
        signatureValid,
        syncReservationFromGatewayPayment,
      );
    } catch (error) {
      console.error("[PAYMENT_WEBHOOK_MP_ERROR]", error instanceof Error ? error.message : "unknown");
    }
    res.status(200).send("OK");
  });

  const handleInfinitePayPaymentWebhook = asyncRoute(async (req, res) => {
    const payload = req.body || {};
    const webhookSecret = process.env.PAYMENT_WEBHOOK_SECRET || "";
    const signature = String(req.headers["x-webhook-secret"] || req.headers["x-signature"] || "");
    const signatureValid = !webhookSecret || signature === webhookSecret;
    try {
      await processWebhookEvent(
        getPaymentGatewayStore(),
        "infinitepay",
        payload,
        signatureValid,
        syncReservationFromGatewayPayment,
      );
    } catch (error) {
      console.error("[PAYMENT_WEBHOOK_IP_ERROR]", error instanceof Error ? error.message : "unknown");
    }
    res.status(200).send("OK");
  });

  app.post("/api/payments/webhooks/mercadopago", handleMercadoPagoPaymentWebhook);
  app.post("/api/payments/webhooks/infinitepay", handleInfinitePayPaymentWebhook);
  app.post("/api/webhooks/payments/mercadopago", handleMercadoPagoPaymentWebhook);
  app.post("/api/webhooks/payments/infinitepay", handleInfinitePayPaymentWebhook);

  app.get("/api/payment-gateways/mercadopago/oauth/callback", asyncRoute(async (req, res) => {
    const code = String(req.query.code || "");
    const state = String(req.query.state || "");
    if (!code || !state) {
      sendError(res, 400, "OAUTH_CODE_REQUIRED");
      return;
    }

    const [propertyId, mode] = state.split(":");
    if (!propertyId) {
      sendError(res, 400, "INVALID_OAUTH_STATE");
      return;
    }

    try {
      const result = await mercadoPagoProvider.handleOAuthCallback!(code, state);
      const session = await getAuthStore().resolveSessionToken(getCookieValue(req.headers.cookie, AUTH_COOKIE_NAME));
      if (session.status !== "ok") {
        sendError(res, 401, "UNAUTHENTICATED");
        return;
      }
      const context = buildAuthContext(session.user);
      await getPaymentGatewayStore().upsertConnection(context, propertyId, "mercado_pago", {
        status: "connected",
        mode: (mode as "sandbox" | "production") || "sandbox",
        externalAccountId: result.externalAccountId,
        accessTokenEncrypted: encryptToken(result.accessToken),
        refreshTokenEncrypted: result.refreshToken ? encryptToken(result.refreshToken) : undefined,
        publicKeyEncrypted: result.publicKey ? encryptToken(result.publicKey) : undefined,
        lastConnectedAt: new Date().toISOString(),
        lastError: null,
        providerMetadata: result.providerMetadata || {},
      });
      const redirectUrl = `${process.env.APP_URL || ""}/?view=setup&tab=payments&provider=mercado_pago&status=connected`;
      res.redirect(redirectUrl);
    } catch (error) {
      console.error("[MP_OAUTH_CALLBACK_ERROR]", error instanceof Error ? error.message : "unknown");
      const redirectUrl = `${process.env.APP_URL || ""}/?view=setup&tab=payments&provider=mercado_pago&status=error`;
      res.redirect(redirectUrl);
    }
  }));

  // ── Jarvis approval queue ───────────────────────────────────────────
  // Registered BEFORE the global /api session gate so these routes accept
  // EITHER a human superadmin session OR the agent service token — and so
  // agent-token auth is scoped to exactly these routes, nowhere else.
  // Approve/reject stay superadmin-only (the agent context is VIEWER →
  // rejected by requirePlatformSuperadmin) and the store blocks self-approval.
  const authenticateApprovalsRequest = asyncRoute(async (req, res, next) => {
    const serviceToken = extractServiceToken(req);
    const sessionCookie = getCookieValue(req.headers.cookie, AUTH_COOKIE_NAME);
    // A human session ALWAYS takes precedence over the agent service token, so a
    // superadmin acting while a token header happens to be present is never
    // mis-attributed to the agent in the audit trail. The agent service never
    // sends a session cookie, so its requests still resolve to agent:jarvis here.
    if (serviceToken && !sessionCookie) {
      const agentContext = resolveAgentServicePrincipal(serviceToken);
      if (!agentContext) {
        sendError(res, 401, "AGENT_TOKEN_INVALID");
        return;
      }
      req.security = agentContext;
      next();
      return;
    }
    let store: PersistentAuthStore;
    try {
      store = getAuthStore();
    } catch {
      sendError(res, 503, "AUTH_DATABASE_NOT_READY");
      return;
    }
    const result = await store.resolveSessionToken(sessionCookie);
    if (result.status !== "ok") {
      if (result.status === "expired" || result.status === "revoked") {
        res.setHeader("Set-Cookie", clearSessionCookie());
      }
      sendError(res, 401, "UNAUTHENTICATED");
      return;
    }
    req.security = buildAuthContext(result.user);
    next();
  });

  app.get(
    "/api/platform/approvals/actions",
    authenticateApprovalsRequest,
    asyncRoute(async (_req, res) => {
      res.json({ actions: listApprovalActionCatalog() });
    }),
  );

  app.post(
    "/api/platform/approvals",
    authenticateApprovalsRequest,
    asyncRoute(async (req, res) => {
      const request = await getApprovalRequestStore().create(req.security!, {
        agentId: req.body?.agentId ?? req.body?.agent_id,
        actionType: req.body?.actionType ?? req.body?.action_type,
        propertyId: req.body?.propertyId ?? req.body?.property_id ?? null,
        targetEntityType: req.body?.targetEntityType ?? req.body?.target_entity_type ?? null,
        targetEntityId: req.body?.targetEntityId ?? req.body?.target_entity_id ?? null,
        payload: req.body?.payload,
        reason: req.body?.reason ?? null,
        riskLevel: req.body?.riskLevel ?? req.body?.risk_level,
        expiresInMinutes: req.body?.expiresInMinutes ?? req.body?.expires_in_minutes,
      });
      await recordPersistentAudit(req, "approval_request_created", "approval_request", request.id, {
        actionType: request.actionType,
        agentId: request.agentId,
        riskLevel: request.riskLevel,
        status: request.status,
        propertyId: request.propertyId,
        payloadHash: request.payloadHash,
      });
      res.status(201).json({ request });
    }),
  );

  app.get(
    "/api/platform/approvals",
    authenticateApprovalsRequest,
    asyncRoute(async (req, res) => {
      const statusParam = typeof req.query.status === "string" ? req.query.status : undefined;
      const requests = await getApprovalRequestStore().list(req.security!, {
        status: statusParam as ApprovalStatus | "all" | undefined,
        limit: Number(req.query.limit || 100),
      });
      res.json({ requests });
    }),
  );

  app.get(
    "/api/platform/approvals/:id",
    authenticateApprovalsRequest,
    asyncRoute(async (req, res) => {
      const request = await getApprovalRequestStore().getById(req.security!, req.params.id);
      res.json({ request });
    }),
  );

  app.post(
    "/api/platform/approvals/:id/approve",
    authenticateApprovalsRequest,
    requirePlatformSuperadmin("approval_approve", "approval_request"),
    asyncRoute(async (req, res) => {
      const store = getApprovalRequestStore();
      const approved = await store.approve(req.security!, req.params.id, { note: req.body?.note });
      await recordPersistentAudit(req, "approval_request_approved", "approval_request", approved.id, {
        actionType: approved.actionType,
        agentId: approved.agentId,
        proposedByActor: approved.proposedByActor,
      });
      // Execute the now-approved action; attribute the execution audit to the
      // proposing agent (SPEC §3.6: every execution has actor = agent).
      await store.markExecutionStarted(req.security!, approved.id);
      const outcome = await dispatchApprovedAction(approved, {
        // Execution is attributed to the proposing agent (SPEC §3.6). The agent
        // is not a `users` row, so actor_user_id stays NULL and the identity is
        // carried by actor_role = 'AGENT' + metadata.agentActor; the linked
        // approval_request (proposed_by_actor) is the authoritative anchor.
        recordAgentAudit: async (action, metadata) => {
          await getAuthStore().recordAudit({
            actorUserId: undefined,
            actorRole: "AGENT",
            tenantId: approved.tenantId,
            organizationId: approved.organizationId,
            propertyId: approved.propertyId || undefined,
            eventType: action,
            action,
            entityType: "approval_request",
            entityId: approved.id,
            metadata: {
              ...metadata,
              agentActor: approved.proposedByActor,
              agentId: approved.agentId,
              proposedByRole: approved.proposedByRole,
            },
            ip: getClientIp(req),
            userAgent: String(req.headers["user-agent"] || ""),
          });
        },
      });
      const finalRecord = await store.markExecutionResult(req.security!, approved.id, {
        status: outcome.status === "executed" ? "executed" : "failed",
        result: outcome.status === "executed" ? outcome.result : outcome.result ?? null,
        error: outcome.status === "failed" ? outcome.error : null,
      });
      await recordPersistentAudit(req, `approval_execution_${outcome.status}`, "approval_request", approved.id, {
        actionType: approved.actionType,
        executionStatus: finalRecord.executionStatus,
        error: outcome.status === "failed" ? outcome.error : undefined,
      });
      res.json({ request: finalRecord, execution: outcome });
    }),
  );

  app.post(
    "/api/platform/approvals/:id/reject",
    authenticateApprovalsRequest,
    requirePlatformSuperadmin("approval_reject", "approval_request"),
    asyncRoute(async (req, res) => {
      const rejected = await getApprovalRequestStore().reject(req.security!, req.params.id, { note: req.body?.note });
      await recordPersistentAudit(req, "approval_request_rejected", "approval_request", rejected.id, {
        actionType: rejected.actionType,
        agentId: rejected.agentId,
      });
      res.json({ request: rejected });
    }),
  );

  app.use("/api", authenticatePersistentRequired, sensitiveRateLimiter);

  app.patch(
    "/api/auth/preferences",
    asyncRoute(async (req, res) => {
      const language = normalizePreferredLanguage(req.body?.preferredLanguage ?? req.body?.language);
      const user = await getAuthStore().updatePreferredLanguage(req.security!.actorUserId, language);
      if (!user) {
        sendError(res, 404, "USER_NOT_FOUND");
        return;
      }
      await recordPersistentAudit(req, "auth_preferences_updated", "user", user.id, {
        preferredLanguage: user.preferredLanguage,
      });
      res.json({ user: safeAuthUser(user) });
    }),
  );

  // ===================================================================
  // MFA (TOTP) — authenticated self-service enrollment & management.
  //
  // All endpoints below sit behind authenticatePersistentRequired, so
  // req.security is the operator's own session. They never expose the
  // raw secret or unhashed recovery codes, EXCEPT /enroll which returns
  // the otpauth URI + plaintext recovery codes ONCE, by design.
  // ===================================================================

  // POST /api/auth/mfa/enroll — begin enrollment.
  // Generates a fresh secret (stored ENCRYPTED but PENDING: mfa_enabled stays
  // false until verify-setup), an otpauth URI for the QR, and 10 plaintext
  // recovery codes returned exactly once. Recovery code HASHES are only
  // persisted on verify-setup, so an abandoned enrollment leaves nothing usable.
  app.post(
    "/api/auth/mfa/enroll",
    asyncRoute(async (req, res) => {
      const security = req.security!;
      const secret = generateTotpSecret();
      const otpauthUri = buildOtpAuthUri({ email: security.user.email, secret });
      const recovery = generateRecoveryCodes(10);

      // Encrypt before persisting. Throws FIELD_ENCRYPTION_NOT_CONFIGURED (503)
      // if ROOMIX_FIELD_ENCRYPTION_KEY is missing — fail closed, never store plaintext.
      const encryptedSecret = encryptField(secret);
      await getAuthStore().setPendingMfaSecret(security.actorUserId, encryptedSecret);

      // We persist only the PENDING encrypted secret here, not the recovery
      // codes — an abandoned enrollment must leave nothing usable. The client
      // echoes the sha256 `recoveryCodeHashes` back on verify-setup, where they
      // are persisted atomically with mfa_enabled=true. The hashes are not
      // secrets, so round-tripping them through the client is safe.
      await recordPersistentAudit(req, "mfa_enroll_started", "auth_mfa", security.actorUserId, {
        method: "totp",
      });

      // Echo the hashes back so verify-setup can persist them without keeping
      // server-side pending state.
      res.json({ method: "totp", secret, otpauthUri, recoveryCodes: recovery.plain, recoveryCodeHashes: recovery.hashes });
    }),
  );

  // POST /api/auth/mfa/verify-setup — finish enrollment.
  // Body: { code, recoveryCodeHashes }. Verifies the TOTP against the pending
  // secret; on success flips mfa_enabled=true, sets method=totp, and persists
  // the recovery-code hashes from enroll.
  app.post(
    "/api/auth/mfa/verify-setup",
    asyncRoute(async (req, res) => {
      const security = req.security!;
      const code = String(req.body?.code || "").trim();
      const recoveryCodeHashes = Array.isArray(req.body?.recoveryCodeHashes)
        ? (req.body.recoveryCodeHashes as unknown[]).filter((v): v is string => typeof v === "string")
        : [];
      if (!code) {
        sendError(res, 400, "MFA_INPUT_INVALID");
        return;
      }

      const store = getAuthStore();
      const record = await store.getMfaSecret(security.actorUserId);
      if (!record || !record.encryptedSecret) {
        sendError(res, 409, "MFA_NOT_PENDING");
        return;
      }
      if (record.mfaEnabled) {
        sendError(res, 409, "MFA_ALREADY_ENABLED");
        return;
      }

      let verified = false;
      try {
        verified = verifyTotp(decryptField(record.encryptedSecret), code);
      } catch {
        verified = false;
      }
      if (!verified) {
        await recordPersistentAudit(req, "mfa_verify_setup_failed", "auth_mfa", security.actorUserId, {
          reason: "bad_code",
        });
        sendError(res, 401, "MFA_CODE_INVALID");
        return;
      }

      await store.activateMfa({
        userId: security.actorUserId,
        method: "totp",
        encryptedSecret: record.encryptedSecret,
        recoveryCodeHashes,
      });
      await recordPersistentAudit(req, "mfa_enabled", "auth_mfa", security.actorUserId, {
        method: "totp",
        recoveryCodeCount: recoveryCodeHashes.length,
      });
      res.json({ mfaEnabled: true, mfaMethod: "totp" });
    }),
  );

  // POST /api/auth/mfa/disable — operator disables their own MFA.
  // Requires a valid current TOTP, then wipes secret + recovery codes and sets
  // mfa_enabled=false. Heavily audited.
  app.post(
    "/api/auth/mfa/disable",
    asyncRoute(async (req, res) => {
      const security = req.security!;
      const code = String(req.body?.code || "").trim();
      if (!code) {
        sendError(res, 400, "MFA_INPUT_INVALID");
        return;
      }

      const store = getAuthStore();
      const record = await store.getMfaSecret(security.actorUserId);
      if (!record || !record.mfaEnabled || !record.encryptedSecret) {
        sendError(res, 409, "MFA_NOT_ENABLED");
        return;
      }

      let verified = false;
      try {
        verified = verifyTotp(decryptField(record.encryptedSecret), code);
      } catch {
        verified = false;
      }
      if (!verified) {
        await recordPersistentAudit(req, "mfa_disable_failed", "auth_mfa", security.actorUserId, {
          reason: "bad_code",
        });
        sendError(res, 401, "MFA_CODE_INVALID");
        return;
      }

      await store.clearMfa(security.actorUserId);
      await recordPersistentAudit(req, "mfa_disabled", "auth_mfa", security.actorUserId, {
        actor: "self",
      });
      res.json({ mfaEnabled: false });
    }),
  );

  // PUT /api/platform/users/:userId/mfa — superadmin reset/disable of ANOTHER
  // user's MFA. This is the recovery path when an operator loses their device.
  // SUPER_ADMIN_ROOMIX only, heavily audited. Always clears (never enables).
  app.put(
    "/api/platform/users/:userId/mfa",
    requirePlatformSuperadmin("platform_user_mfa_reset", "auth_mfa"),
    asyncRoute(async (req, res) => {
      const targetUserId = String(req.params.userId || "").trim();
      if (!targetUserId) {
        sendError(res, 400, "USER_REQUIRED");
        return;
      }
      const store = getAuthStore();
      const target = await store.getMfaSecret(targetUserId);
      if (!target) {
        sendError(res, 404, "USER_NOT_FOUND");
        return;
      }

      await store.clearMfa(targetUserId);
      await recordPersistentAudit(req, "mfa_admin_reset", "auth_mfa", targetUserId, {
        actor: "superadmin",
        targetUserId,
        previousMfaEnabled: target.mfaEnabled,
      });
      res.json({ userId: targetUserId, mfaEnabled: false, reset: true });
    }),
  );

  const customerOnboardingActor = (req: express.Request) => ({
    userId: req.security!.actorUserId,
    role: req.security!.securityRole,
    ip: getClientIp(req),
    userAgent: String(req.headers["user-agent"] || ""),
  });

  const CUSTOMER_ONBOARDING_CM_CHANNELS: Record<string, string> = {
    booking: "BOOKING",
    airbnb: "AIRBNB",
    expedia: "EXPEDIA",
    hostelworld: "HOSTELWORLD",
  };

  const recordCustomerOnboardingCmAudit = async (
    req: express.Request,
    eventType: string,
    propertyId: string,
    metadata: Record<string, unknown>,
  ) => {
    try {
      await recordPersistentAudit(req, eventType, "property", propertyId, metadata);
      recordAuditEvent(req, eventType, "property", propertyId, metadata);
    } catch (error) {
      if (process.env.NODE_ENV !== "test") {
        console.error(
          "[CUSTOMER_ONBOARDING_CM_AUDIT_ERROR]",
          error instanceof Error ? error.name : "unknown",
        );
      }
    }
  };

  app.post(
    "/api/platform/customer-onboarding",
    requirePlatformSuperadmin("customer_account_create", "customer_onboarding"),
    asyncRoute(async (req, res) => {
      const idempotencyHeader = req.headers["idempotency-key"];
      const idempotencyKey = Array.isArray(idempotencyHeader)
        ? idempotencyHeader[0]
        : String(idempotencyHeader || "");
      try {
        const result = await getCustomerOnboardingService().create(
          (req.body || {}) as CustomerOnboardingInput,
          idempotencyKey,
          customerOnboardingActor(req),
        );
        recordAuditEvent(
          req,
          result.replayed ? "customer_account_create_replayed" : "customer_account_created",
          "customer_onboarding",
          result.onboarding.contract.id,
          {
            tenantId: result.onboarding.tenant.id,
            propertyId: result.onboarding.property.id,
            replayed: result.replayed,
          },
        );

        let channelManagerProvisioning:
          | {
              status: "synced" | "failed" | "skipped";
              at: string;
              externalPropertyId: string;
              enabledChannels: string[];
              error?: string;
            }
          | null = null;

        const externalPropertyId = `ROOMIX-${result.onboarding.property.id.toUpperCase()}`;
        const enabledChannels = Array.from(
          new Set(
            (result.onboarding.billing.contractedChannels || [])
              .filter((channel) => channel.externalIntegration)
              .map((channel) => CUSTOMER_ONBOARDING_CM_CHANNELS[channel.code])
              .filter((channel): channel is string => Boolean(channel)),
          ),
        );

        if (result.replayed) {
          channelManagerProvisioning = {
            status: "skipped",
            at: new Date().toISOString(),
            externalPropertyId,
            enabledChannels,
          };
        } else {
          try {
            await channelManagerClient.provisionProperty({
              tenantId: result.onboarding.tenant.id,
              externalWorkspaceId: buildChannelManagerExternalWorkspaceId(result.onboarding.tenant.id),
              externalAccountId: result.onboarding.organization.id,
              externalPropertyId,
              internalPropertyCode: result.onboarding.property.code || result.onboarding.property.id,
              propertyName: result.onboarding.property.name,
              ownerName: result.onboarding.adminUser.name,
              city: String((req.body?.property?.city || req.body?.organization?.city || "") as string),
              state: String((req.body?.property?.state || "") as string),
              country: String((req.body?.property?.country || req.body?.organization?.country || "") as string),
              propertyType: String((req.body?.organization?.propertyType || "ROOMIX SaaS Property") as string),
              units: [],
              enabledChannels,
              metadata: {
                source: "customer_onboarding",
                onboardingContractId: result.onboarding.contract.id,
                billingSubscriptionId: result.onboarding.billing.subscriptionId,
                contractedChannels: result.onboarding.billing.contractedChannels.map((channel) => ({
                  code: channel.code,
                  label: channel.label,
                  externalIntegration: channel.externalIntegration,
                })),
              },
            });
            channelManagerProvisioning = {
              status: "synced",
              at: new Date().toISOString(),
              externalPropertyId,
              enabledChannels,
            };
            await recordCustomerOnboardingCmAudit(
              req,
              "customer_account_channel_manager_provisioned",
              result.onboarding.property.id,
              {
                tenantId: result.onboarding.tenant.id,
                propertyId: result.onboarding.property.id,
                externalPropertyId,
                enabledChannels,
              },
            );
          } catch (error) {
            const cmError = error instanceof Error ? error.message : "CHANNEL_MANAGER_UNAVAILABLE";
            channelManagerProvisioning = {
              status: "failed",
              at: new Date().toISOString(),
              externalPropertyId,
              enabledChannels,
              error: cmError,
            };
            await recordCustomerOnboardingCmAudit(
              req,
              "customer_account_channel_manager_delayed",
              result.onboarding.property.id,
              {
                tenantId: result.onboarding.tenant.id,
                propertyId: result.onboarding.property.id,
                externalPropertyId,
                enabledChannels,
                cmError,
              },
            );
          }
        }

        res.status(result.replayed ? 200 : 201).json({
          ok: true,
          onboarding: result.onboarding,
          channelManagerProvisioning,
        });
      } catch (error) {
        if (error instanceof CustomerOnboardingError) {
          sendError(res, error.status, error.code);
          return;
        }
        if (process.env.NODE_ENV !== "test") {
          console.error(
            "[CUSTOMER_ONBOARDING_ERROR]",
            error instanceof Error ? error.name : "unknown",
          );
        }
        sendError(res, 500, "CUSTOMER_ONBOARDING_FAILED");
      }
    }),
  );

  app.post(
    "/api/platform/customer-onboarding/invites/:inviteId/resend",
    requirePlatformSuperadmin("customer_invite_resend", "customer_activation_invite"),
    asyncRoute(async (req, res) => {
      try {
        const invite = await getCustomerOnboardingService().resendInvite(
          String(req.params.inviteId || ""),
          customerOnboardingActor(req),
          req.body?.expiresInHours,
        );
        res.status(201).json({ ok: true, invite });
      } catch (error) {
        if (error instanceof CustomerOnboardingError) {
          sendError(res, error.status, error.code);
          return;
        }
        sendError(res, 500, "CUSTOMER_INVITE_RESEND_FAILED");
      }
    }),
  );

  app.post(
    "/api/platform/customer-onboarding/invites/:inviteId/revoke",
    requirePlatformSuperadmin("customer_invite_revoke", "customer_activation_invite"),
    asyncRoute(async (req, res) => {
      try {
        const invite = await getCustomerOnboardingService().revokeInvite(
          String(req.params.inviteId || ""),
          customerOnboardingActor(req),
        );
        res.json({ ok: true, invite });
      } catch (error) {
        if (error instanceof CustomerOnboardingError) {
          sendError(res, error.status, error.code);
          return;
        }
        sendError(res, 500, "CUSTOMER_INVITE_REVOKE_FAILED");
      }
    }),
  );

  const ownerAccessActor = (req: express.Request) => ({
    userId: req.security!.actorUserId,
    role: req.security!.securityRole,
    ip: getClientIp(req),
    userAgent: String(req.headers["user-agent"] || ""),
  });

  const normalizeOwnerAccessPayload = (req: express.Request) => {
    const email = normalizeAuthEmail(String(req.body?.email || ""));
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new OwnerAccessError(400, "OWNER_ACCESS_EMAIL_INVALID");
    }
    const fallbackName = email.split("@")[0].replace(/[._-]+/g, " ");
    const ownerName = String(req.body?.ownerName || req.body?.name || fallbackName)
      .replace(/[\u0000-\u001F\u007F]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 120) || fallbackName;
    return {
      email,
      ownerName,
      expiresInHours: req.body?.expiresInHours,
    };
  };

  const handleOwnerAccessError = (res: express.Response, error: unknown, fallback: string) => {
    if (error instanceof OwnerAccessError || error instanceof CustomerOnboardingError) {
      sendError(res, error.status, error.code);
      return;
    }
    if (process.env.NODE_ENV !== "test") {
      console.error("[OWNER_ACCESS_ERROR]", error instanceof Error ? error.name : "unknown");
    }
    sendError(res, 500, fallback);
  };

  app.get(
    "/api/properties/:propertyId/owner-access",
    requireDbPropertyAccess,
    requirePlatformSuperadmin("owner_access_read", "owner_access"),
    asyncRoute(async (req, res) => {
      try {
        res.json(await getOwnerAccessService().getStatus(String(req.params.propertyId || "")));
      } catch (error) {
        handleOwnerAccessError(res, error, "OWNER_ACCESS_STATUS_FAILED");
      }
    }),
  );

  app.post(
    "/api/properties/:propertyId/owner-access/invite",
    requireDbPropertyAccess,
    requirePlatformSuperadmin("owner_access_invite_create", "owner_access"),
    asyncRoute(async (req, res) => {
      try {
        const payload = normalizeOwnerAccessPayload(req);
        const result = await getOwnerAccessService().createInvite({
          propertyId: String(req.params.propertyId || ""),
          ...payload,
          actor: ownerAccessActor(req),
        });
        recordAuditEvent(req, "owner_access_invite_created", "owner_access", req.params.propertyId, {
          emailDomain: payload.email.split("@")[1] || null,
        });
        res.status(201).json(result);
      } catch (error) {
        handleOwnerAccessError(res, error, "OWNER_ACCESS_INVITE_FAILED");
      }
    }),
  );

  app.post(
    "/api/properties/:propertyId/owner-access/send-email",
    requireDbPropertyAccess,
    requirePlatformSuperadmin("owner_access_email_send", "owner_access"),
    asyncRoute(async (req, res) => {
      try {
        const payload = normalizeOwnerAccessPayload(req);
        const result = await getOwnerAccessService().sendEmail({
          propertyId: String(req.params.propertyId || ""),
          ...payload,
          actor: ownerAccessActor(req),
        });
        recordAuditEvent(req, "owner_access_email_prepared", "owner_access", req.params.propertyId, {
          emailDomain: payload.email.split("@")[1] || null,
          emailProviderConfigured: result.emailProvider.configured,
        });
        res.status(201).json(result);
      } catch (error) {
        handleOwnerAccessError(res, error, "OWNER_ACCESS_EMAIL_FAILED");
      }
    }),
  );

  app.post(
    "/api/properties/:propertyId/owner-access/whatsapp-message",
    requireDbPropertyAccess,
    requirePlatformSuperadmin("owner_access_whatsapp_prepare", "owner_access"),
    asyncRoute(async (req, res) => {
      try {
        const hasEmail = typeof req.body?.email === "string" && req.body.email.trim().length > 0;
        const payload = hasEmail ? normalizeOwnerAccessPayload(req) : null;
        const result = await getOwnerAccessService().prepareWhatsapp({
          propertyId: String(req.params.propertyId || ""),
          email: payload?.email || null,
          ownerName: payload?.ownerName || null,
          expiresInHours: payload?.expiresInHours,
          actor: ownerAccessActor(req),
        });
        recordAuditEvent(req, "owner_access_whatsapp_prepared", "owner_access", req.params.propertyId, {
          emailDomain: payload?.email.split("@")[1] || null,
        });
        res.status(payload ? 201 : 200).json(result);
      } catch (error) {
        handleOwnerAccessError(res, error, "OWNER_ACCESS_WHATSAPP_FAILED");
      }
    }),
  );

  app.post(
    "/api/agent/chat",
    asyncRoute(async (req, res) => {
      try {
        // Explicit auth at the route (defense in depth on top of the global
        // /api gate). The agent never trusts the body for identity/scope.
        if (!req.security) {
          sendError(res, 401, "AGENT_UNAUTHENTICATED");
          return;
        }
        const response = await runRoomixAgentChat({
          body: req.body || {},
          authContext: req.security,
          stores: getAgentStoreDependencies(),
          requestMeta: { source: "api/agent/chat" },
        });
        const agentPropertyId =
          typeof req.body?.context?.propertyId === "string"
            ? req.body.context.propertyId
            : req.security?.activePropertyId;
        if (agentPropertyId) {
          req.security!.resolvedPropertyId = agentPropertyId;
        }
        await recordPersistentAudit(req, "agent_chat_completed", "agent_run", response.runId, {
          agent: response.agent,
          status: response.status,
          provider: response.provider,
          propertyId: agentPropertyId,
          readOnly: true,
        });
        recordAuditEvent(req, "agent_chat_completed", "agent_run", response.runId, {
          agent: response.agent,
          status: response.status,
          provider: response.provider,
          readOnly: true,
        });
        res.json(response);
      } catch (error) {
        if (error instanceof SecurityError) {
          await recordPersistentAudit(req, "agent_chat_denied", "agent_chat", error.code, {
            status: error.status,
            readOnly: true,
          });
        }
        throw error;
      }
    }),
  );

  app.get(
    "/api/agents/center/summary",
    requirePlatformSuperadmin("agent_center_summary_read", "agent_center"),
    asyncRoute(async (req, res) => {
      const summary = await getAgentCenterSummary({
        context: req.security!,
        stores: getAgentStoreDependencies(),
      });
      await recordPersistentAudit(req, "agent_center_summary_read", "agent_center", "summary", {
        readOnly: true,
      });
      recordAuditEvent(req, "agent_center_summary_read", "agent_center", "summary", { readOnly: true });
      res.json({ summary });
    }),
  );

  app.get(
    "/api/agents/center/runs",
    requirePlatformSuperadmin("agent_center_runs_read", "agent_center"),
    asyncRoute(async (req, res) => {
      const limit = req.query.limit;
      const propertyId = typeof req.query.propertyId === "string" ? req.query.propertyId.slice(0, 120) : undefined;
      const agentCode = typeof req.query.agent === "string" ? req.query.agent.slice(0, 120) : undefined;
      const runs = await listAgentCenterRuns({ limit, propertyId, agentCode });
      await recordPersistentAudit(req, "agent_center_runs_read", "agent_center", propertyId || "all", {
        readOnly: true,
        count: runs.length,
      });
      recordAuditEvent(req, "agent_center_runs_read", "agent_center", propertyId || "all", { readOnly: true });
      res.json({ runs });
    }),
  );

  app.get(
    "/api/agents/center/audits",
    requirePlatformSuperadmin("agent_center_audits_read", "agent_center"),
    asyncRoute(async (req, res) => {
      const audits = await listAgentCenterAudits();
      await recordPersistentAudit(req, "agent_center_audits_read", "agent_center", "security", {
        readOnly: true,
        overallRisk: audits.report.overallRisk,
      });
      recordAuditEvent(req, "agent_center_audits_read", "agent_center", "security", { readOnly: true });
      res.json(audits);
    }),
  );

  app.get(
    "/api/agents/center/module-coverage",
    requirePlatformSuperadmin("agent_center_module_coverage_read", "agent_center"),
    asyncRoute(async (req, res) => {
      const coverage = buildAgentModuleCoverageReport(process.cwd(), { writeReport: true });
      await recordPersistentAudit(req, "agent_center_module_coverage_read", "agent_center", "module_coverage", {
        readOnly: true,
        totalModules: coverage.summary.totalModules,
        withoutTool: coverage.summary.withoutTool,
      });
      recordAuditEvent(req, "agent_center_module_coverage_read", "agent_center", "module_coverage", {
        readOnly: true,
        totalModules: coverage.summary.totalModules,
      });
      res.json({ coverage });
    }),
  );

  app.get(
    "/api/agents/center/recommendations",
    requirePlatformSuperadmin("agent_center_recommendations_read", "agent_center"),
    asyncRoute(async (req, res) => {
      const recommendations = await listAgentCenterRecommendations({
        context: req.security!,
        stores: getAgentStoreDependencies(),
        limit: req.query.limit,
        propertyId: typeof req.query.propertyId === "string" ? req.query.propertyId : undefined,
        type: typeof req.query.type === "string" ? req.query.type : undefined,
        priority: typeof req.query.priority === "string" ? req.query.priority : undefined,
        status: typeof req.query.status === "string" ? req.query.status : undefined,
        sourceAgent: typeof req.query.sourceAgent === "string" ? req.query.sourceAgent : undefined,
        search: typeof req.query.search === "string" ? req.query.search : undefined,
      });
      await recordPersistentAudit(req, "agent_center_recommendations_read", "agent_center", "recommendations", {
        readOnly: true,
        count: recommendations.length,
      });
      recordAuditEvent(req, "agent_center_recommendations_read", "agent_center", "recommendations", { readOnly: true });
      res.json({ recommendations });
    }),
  );

  app.get(
    "/api/agents/recommendations",
    requirePlatformSuperadmin("agent_recommendations_read", "agent_recommendation"),
    asyncRoute(async (req, res) => {
      const recommendations = await getAgentRecommendationsStore().listAgentRecommendations(req.security!, {
        propertyId: typeof req.query.propertyId === "string" ? req.query.propertyId : undefined,
        type: typeof req.query.type === "string" ? req.query.type : undefined,
        priority: typeof req.query.priority === "string" ? req.query.priority : undefined,
        status: typeof req.query.status === "string" ? req.query.status : undefined,
        sourceAgent: typeof req.query.sourceAgent === "string" ? req.query.sourceAgent : undefined,
        search: typeof req.query.search === "string" ? req.query.search : undefined,
        dateFrom: typeof req.query.dateFrom === "string" ? req.query.dateFrom : undefined,
        dateTo: typeof req.query.dateTo === "string" ? req.query.dateTo : undefined,
        limit: req.query.limit,
      });
      await recordPersistentAudit(req, "agent_recommendations_read", "agent_recommendation", "list", {
        readOnly: true,
        count: recommendations.length,
      });
      recordAuditEvent(req, "agent_recommendations_read", "agent_recommendation", "list", { readOnly: true });
      res.json({ recommendations });
    }),
  );

  app.get(
    "/api/agents/recommendations/:id",
    requirePlatformSuperadmin("agent_recommendation_read", "agent_recommendation"),
    asyncRoute(async (req, res) => {
      const recommendation = await getAgentRecommendationsStore().getAgentRecommendationById(req.security!, req.params.id);
      if (!recommendation) {
        sendError(res, 404, "AGENT_RECOMMENDATION_NOT_FOUND");
        return;
      }
      await recordPersistentAudit(req, "agent_recommendation_read", "agent_recommendation", recommendation.id, {
        readOnly: true,
      });
      recordAuditEvent(req, "agent_recommendation_read", "agent_recommendation", recommendation.id, { readOnly: true });
      res.json({ recommendation });
    }),
  );

  app.patch(
    "/api/agents/recommendations/:id/status",
    requirePlatformSuperadmin("agent_recommendation_status_update", "agent_recommendation"),
    asyncRoute(async (req, res) => {
      const status = String(req.body?.status || "") as AgentRecommendationStatus;
      const recommendation = await getAgentRecommendationsStore().updateAgentRecommendationStatus(
        req.security!,
        req.params.id,
        status,
      );
      await recordPersistentAudit(req, "agent_recommendation_status_update", "agent_recommendation", recommendation.id, {
        status: recommendation.status,
      });
      recordAuditEvent(req, "agent_recommendation_status_update", "agent_recommendation", recommendation.id, {
        status: recommendation.status,
      });
      res.json({ recommendation });
    }),
  );

  app.post(
    "/api/agents/recommendations/:id/dismiss",
    requirePlatformSuperadmin("agent_recommendation_dismiss", "agent_recommendation"),
    asyncRoute(async (req, res) => {
      const recommendation = await getAgentRecommendationsStore().dismissAgentRecommendation(req.security!, req.params.id);
      await recordPersistentAudit(req, "agent_recommendation_dismiss", "agent_recommendation", recommendation.id, {
        status: recommendation.status,
      });
      recordAuditEvent(req, "agent_recommendation_dismiss", "agent_recommendation", recommendation.id, {
        status: recommendation.status,
      });
      res.json({ recommendation });
    }),
  );

  app.post(
    "/api/agents/recommendations/:id/resolve",
    requirePlatformSuperadmin("agent_recommendation_resolve", "agent_recommendation"),
    asyncRoute(async (req, res) => {
      const recommendation = await getAgentRecommendationsStore().resolveAgentRecommendation(req.security!, req.params.id);
      await recordPersistentAudit(req, "agent_recommendation_resolve", "agent_recommendation", recommendation.id, {
        status: recommendation.status,
      });
      recordAuditEvent(req, "agent_recommendation_resolve", "agent_recommendation", recommendation.id, {
        status: recommendation.status,
      });
      res.json({ recommendation });
    }),
  );

  app.get(
    "/api/agents/center/properties-health",
    requirePlatformSuperadmin("agent_center_properties_health_read", "agent_center"),
    asyncRoute(async (req, res) => {
      const properties = await listAgentCenterPropertiesHealth({
        context: req.security!,
        stores: getAgentStoreDependencies(),
        limit: req.query.limit,
      });
      await recordPersistentAudit(req, "agent_center_properties_health_read", "agent_center", "properties", {
        readOnly: true,
        count: properties.length,
      });
      recordAuditEvent(req, "agent_center_properties_health_read", "agent_center", "properties", { readOnly: true });
      res.json({ properties });
    }),
  );

  app.post(
    "/api/agents/center/security-audit/run",
    requirePlatformSuperadmin("agent_center_security_audit_requested", "agent_center"),
    asyncRoute(async (req, res) => {
      await recordPersistentAudit(req, "agent_center_security_audit_requested", "agent_center", "security", {
        readOnly: true,
      });
      const response = await runRoomixAgentChat({
        body: {
          message: "Audite seguranca, tenant isolation, endpoints sensiveis e protecao do LLM para o Agent Center.",
          readOnly: true,
          context: {
            route: "/?view=agent-center",
            userRole: req.security!.securityRole,
            accountId: req.security!.organizationId,
            language: "pt-BR",
            readOnly: true,
          },
        },
        authContext: req.security!,
        stores: getAgentStoreDependencies(),
      });
      await recordPersistentAudit(req, "agent_center_security_audit_completed", "agent_run", response.runId, {
        agent: response.agent,
        status: response.status,
        readOnly: true,
      });
      recordAuditEvent(req, "agent_center_security_audit_completed", "agent_run", response.runId, { readOnly: true });
      res.json(sanitizeAgentCenterResponse(response));
    }),
  );

  app.post(
    "/api/agents/center/properties/:propertyId/analyze",
    requirePlatformSuperadmin("agent_center_property_analysis_requested", "agent_center"),
    asyncRoute(async (req, res) => {
      const propertyId = String(req.params.propertyId || "");
      if (!propertyId) {
        sendError(res, 400, "PROPERTY_REQUIRED");
        return;
      }
      const property = await getInventoryStore().getProperty(req.security!, propertyId);
      req.security!.resolvedPropertyId = property.id;
      await recordPersistentAudit(req, "agent_center_property_analysis_requested", "property", property.id, {
        readOnly: true,
      });
      const response = await runRoomixAgentChat({
        body: {
          message: "Como esta essa operacao? Gere um diagnostico curto para o Agent Center.",
          readOnly: true,
          context: {
            route: "/?view=agent-center",
            userRole: req.security!.securityRole,
            accountId: property.organizationId,
            propertyId: property.id,
            propertyName: property.name,
            selectedEntity: {
              type: "property",
              id: property.id,
              label: property.name,
            },
            language: "pt-BR",
            readOnly: true,
          },
        },
        authContext: req.security!,
        stores: getAgentStoreDependencies(),
      });
      await recordPersistentAudit(req, "agent_center_property_analysis_completed", "agent_run", response.runId, {
        propertyId: property.id,
        agent: response.agent,
        status: response.status,
        readOnly: true,
      });
      recordAuditEvent(req, "agent_center_property_analysis_completed", "agent_run", response.runId, {
        propertyId: property.id,
        readOnly: true,
      });
      res.json(sanitizeAgentCenterResponse(response));
    }),
  );

  app.get(
    "/api/addresses/br/cep/:cep",
    requireDbPermission("settings:write"),
    asyncRoute(async (req, res) => {
      const cep = String(req.params.cep || "").replace(/\D/g, "");
      if (!/^\d{8}$/.test(cep)) {
        sendError(res, 400, "CEP_INVALID");
        return;
      }

      if (process.env.ROOMIX_CEP_PROVIDER_MOCK === "true") {
        if (cep !== "01001000") {
          sendError(res, 404, "CEP_NOT_FOUND");
          return;
        }
        res.json({
          address: {
            postalCode: "01001-000",
            street: "Praça da Sé",
            complement: "lado ímpar",
            neighborhood: "Sé",
            city: "São Paulo",
            state: "SP",
            country: "Brasil",
            provider: "mock",
          },
        });
        return;
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3500);
      try {
        const response = await fetch(`https://viacep.com.br/ws/${cep}/json/`, {
          headers: { Accept: "application/json" },
          signal: controller.signal,
        });
        if (!response.ok) {
          sendError(res, response.status === 400 ? 400 : 502, "CEP_LOOKUP_FAILED");
          return;
        }
        const payload = (await response.json()) as {
          erro?: boolean;
          cep?: string;
          logradouro?: string;
          complemento?: string;
          bairro?: string;
          localidade?: string;
          uf?: string;
        };
        if (payload.erro) {
          sendError(res, 404, "CEP_NOT_FOUND");
          return;
        }
        res.json({
          address: {
            postalCode: payload.cep || `${cep.slice(0, 5)}-${cep.slice(5)}`,
            street: payload.logradouro || "",
            complement: payload.complemento || "",
            neighborhood: payload.bairro || "",
            city: payload.localidade || "",
            state: payload.uf || "",
            country: "Brasil",
            provider: "viacep",
          },
        });
      } catch (error) {
        sendError(res, error instanceof Error && error.name === "AbortError" ? 504 : 502, "CEP_LOOKUP_FAILED");
      } finally {
        clearTimeout(timeout);
      }
    }),
  );

  app.get(
    "/api/properties",
    requireDbPermission("inventory:read"),
    asyncRoute(async (req, res) => {
      const properties = await getInventoryStore().listProperties(req.security!);
      res.json({ properties });
    }),
  );

  app.get(
    "/api/properties/:propertyId",
    requireDbPropertyAccess,
    requireDbPermission("inventory:read"),
    asyncRoute(async (req, res) => {
      const property = await getInventoryStore().getProperty(req.security!, req.params.propertyId);
      res.json({ property });
    }),
  );

  app.patch(
    "/api/properties/:propertyId",
    requireDbPropertyAccess,
    requireDbPermission("settings:write"),
    asyncRoute(async (req, res) => {
      const property = await getInventoryStore().updateProperty(
        req.security!,
        req.params.propertyId,
        req.body || {},
      );
      await recordPersistentAudit(req, "property_branding_updated", "property", property.id, {
        propertyId: property.id,
      });
      recordAuditEvent(req, "property_branding_updated", "property", property.id, {
        propertyId: property.id,
      });

      // Channel Manager resync (fire-and-forget; never blocks the SaaS-side
      // write). Records audit either way so the operator can see status in
      // the property page UI.
      let cmResyncStatus: "synced" | "failed" = "synced";
      let cmError: string | undefined;
      try {
        await channelManagerClient.provisionProperty({
          tenantId: property.tenantId,
          externalWorkspaceId: buildChannelManagerExternalWorkspaceId(property.tenantId),
          externalAccountId: property.organizationId,
          externalPropertyId: buildChannelManagerExternalPropertyId(property),
          internalPropertyCode: property.code || property.id,
          propertyName: property.name,
          ownerName: req.security!.user.name,
          city: String((property as any).city || req.body?.city || ""),
          state: String((property as any).state || req.body?.state || ""),
          country: String((property as any).country || req.body?.country || ""),
          units: [],
        });
      } catch (error) {
        cmResyncStatus = "failed";
        // Only the error CODE is captured — never the full message which may
        // contain hostnames/tokens. channelManagerClient throws
        // "CHANNEL_MANAGER_<STATUS>" already redacted.
        cmError = error instanceof Error ? error.message : "CHANNEL_MANAGER_UNAVAILABLE";
      }

      await recordPersistentAudit(req, "property_channel_manager_resync", "property", property.id, {
        propertyId: property.id,
        cmResyncStatus,
        cmError,
        trigger: "patch_property",
      });
      recordAuditEvent(req, "property_channel_manager_resync", "property", property.id, {
        propertyId: property.id,
        cmResyncStatus,
      });

      res.json({ property, channelManagerResync: { status: cmResyncStatus, error: cmError } });
    }),
  );

  app.post(
    "/api/properties",
    requireDbPermission("properties:create"),
    asyncRoute(async (req, res) => {
      const context = req.security!;
      const name = String(req.body?.name || "").trim();
      if (!name) {
        sendError(res, 400, "PROPERTY_NAME_REQUIRED");
        return;
      }
      const property = await getInventoryStore().createProperty(context, req.body || {});

      // Normalize the contracted channel list before forwarding to the CM.
      // Accept either:
      //   (a) `req.body.enabledChannels` already in canonical form
      //       (e.g. ["BOOKING","AIRBNB"]) — preferred path from the Console
      //   (b) `req.body.metadata.selectedChannels` in Console form
      //       (e.g. ["booking","airbnb","romix-direct"]) — legacy path
      // ROOMIX_DIRECT is never sent — the CM provisions it automatically.
      // google-hotel and wubook are Console-only and have no CM enum yet,
      // so they're dropped here.
      const CM_OTA_CHANNELS = new Set(["BOOKING", "AIRBNB", "EXPEDIA", "HOSTELWORLD"]);
      const CONSOLE_TO_CM: Record<string, string> = {
        booking: "BOOKING",
        airbnb: "AIRBNB",
        expedia: "EXPEDIA",
        hostelworld: "HOSTELWORLD",
      };
      const rawEnabled = Array.isArray(req.body?.enabledChannels)
        ? (req.body.enabledChannels as unknown[])
        : Array.isArray((req.body?.metadata as Record<string, unknown> | undefined)?.selectedChannels)
          ? ((req.body.metadata as Record<string, unknown>).selectedChannels as unknown[])
          : [];
      const enabledChannels = Array.from(
        new Set(
          rawEnabled
            .map((value) => String(value || "").trim())
            .map((value) => {
              const upper = value.toUpperCase();
              if (CM_OTA_CHANNELS.has(upper)) return upper;
              const mapped = CONSOLE_TO_CM[value.toLowerCase()];
              return mapped || null;
            })
            .filter((value): value is string => Boolean(value)),
        ),
      );

      try {
        const cmResult = await channelManagerClient.provisionProperty({
          tenantId: property.tenantId,
          externalWorkspaceId: buildChannelManagerExternalWorkspaceId(property.tenantId),
          externalAccountId: property.organizationId,
          externalPropertyId: buildChannelManagerExternalPropertyId(property),
          internalPropertyCode: property.code || property.id,
          propertyName: property.name,
          ownerName: context.user.name,
          city: String(req.body?.city || ""),
          state: String(req.body?.state || ""),
          country: String(req.body?.country || ""),
          units: [],
          enabledChannels,
        });

        // Capture any extra metadata the client sent under
        // `req.body.metadata` (selectedModules, selectedChannels,
        // legal docs, billing estimate, etc). The current
        // `normalizePropertyInput()` does not persist these fields,
        // so writing them to audit_logs ensures they are not lost
        // silently — they're traceable per propertyId. Schema
        // extension is a follow-up.
        const propertyMetadata =
          req.body && typeof req.body === "object" && req.body.metadata && typeof req.body.metadata === "object"
            ? (req.body.metadata as Record<string, unknown>)
            : null;
        await recordPersistentAudit(req, "property_created", "property", property.id, {
          propertyId: property.id,
          provisioningStatus: cmResult.status || "provisioned",
          ...(propertyMetadata ? { clientMetadata: propertyMetadata } : {}),
        });
        recordAuditEvent(req, "property_created", "property", property.id, {
          propertyId: property.id,
          provisioningStatus: cmResult.status || "provisioned",
          ...(propertyMetadata ? { clientMetadata: propertyMetadata } : {}),
        });
        res.status(201).json({
          property,
          id: property.id,
          name: property.name,
          channelManagerPropertyId: cmResult.externalPropertyId,
          provisioningStatus: cmResult.status || "provisioned",
        });
      } catch (error) {
        // Capture the redacted error CODE from the client (e.g.
        // CHANNEL_MANAGER_502, CHANNEL_MANAGER_401, CHANNEL_MANAGER_UNAVAILABLE).
        // channelManagerClient throws "CHANNEL_MANAGER_<status>" already
        // redacted — never the full message. Surface it on the response so
        // the operator can self-diagnose in the UI instead of digging
        // through audit logs.
        const cmError = error instanceof Error ? error.message : "CHANNEL_MANAGER_UNAVAILABLE";
        // Always include clientMetadata in the delayed-provisioning audit
        // too — otherwise a property whose CM provision failed could never
        // surface its onboarding details (legal name, contact, billing)
        // in the Console's "Ver informações completas" modal.
        const propertyMetadataOnError =
          req.body && typeof req.body === "object" && req.body.metadata && typeof req.body.metadata === "object"
            ? (req.body.metadata as Record<string, unknown>)
            : null;
        await recordPersistentAudit(req, "property_created_with_delayed_provisioning", "property", property.id, {
          propertyId: property.id,
          cmError,
          ...(propertyMetadataOnError ? { clientMetadata: propertyMetadataOnError } : {}),
        });
        recordAuditEvent(req, "property_created_with_delayed_provisioning", "property", property.id, {
          propertyId: property.id,
          cmError,
          ...(propertyMetadataOnError ? { clientMetadata: propertyMetadataOnError } : {}),
        });
        res.status(201).json({
          property,
          id: property.id,
          name: property.name,
          provisioningStatus: "provisioning_failed",
          channelManagerError: cmError,
          error: "Channel Manager provisioning delayed.",
        });
      }
    }),
  );

  // Manual "Reenviar ao Channel Manager" — SUPER_ADMIN_ROOMIX only.
  // Re-fires provisionProperty for an existing SaaS property so the operator
  // can recover from an earlier delayed provisioning. Records audit either way.
  app.post(
    "/api/properties/:propertyId/channel-manager/resync",
    requireDbPropertyAccess,
    requireSuperadmin("channel_manager_resync"),
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      const property = propertyContext.property as typeof propertyContext.property & Record<string, unknown>;

      try {
        const cmResult = await ensureChannelManagerPropertyProvisioned(req, propertyContext);
        await recordPersistentAudit(req, "channel_manager_resync", "property", property.id, {
          propertyId: property.id,
          trigger: "manual_resync_button",
          cmResyncStatus: "synced",
        });
        recordAuditEvent(req, "channel_manager_resync", "property", property.id, {
          propertyId: property.id,
          cmResyncStatus: "synced",
        });
        res.json({
          ok: true,
          channelManagerResync: { status: "synced", at: new Date().toISOString() },
          externalPropertyId: propertyContext.externalPropertyId,
          provisioning: {
            internalPropertyId: (cmResult as any)?.internalPropertyId,
            idempotent: (cmResult as any)?.idempotent,
          },
        });
      } catch (error) {
        const code = error instanceof Error ? error.message : "CHANNEL_MANAGER_UNAVAILABLE";
        await recordPersistentAudit(req, "channel_manager_resync_failed", "property", property.id, {
          propertyId: property.id,
          trigger: "manual_resync_button",
          cmError: code,
        });
        recordAuditEvent(req, "channel_manager_resync_failed", "property", property.id, {
          propertyId: property.id,
          cmError: code,
        });
        res.status(502).json({
          ok: false,
          channelManagerResync: { status: "failed", at: new Date().toISOString() },
          error: code,
        });
      }
    }),
  );

  // Diagnostic: latest Channel Manager sync state for a property.
  // Reads from audit logs only — no live CM call. Lets the Console
  // show status (synced / failed / never-synced) plus the redacted
  // error CODE from the most recent attempt without exposing secrets
  // or hitting the CM. Response never includes tokens, base URLs, or
  // arbitrary metadata — only the public CM env-state booleans and
  // the whitelisted fields cmResyncStatus / cmError / trigger.
  app.get(
    "/api/properties/:propertyId/channel-manager/sync-status",
    requireDbPropertyAccess,
    requireDbPermission("settings:read"),
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      const property = propertyContext.property as typeof propertyContext.property & Record<string, unknown>;
      const events = await getAuthStore().listAuditLogs({
        propertyId: property.id,
        limit: 50,
      });
      const CM_EVENT_TYPES = new Set([
        "property_created",
        "property_created_with_delayed_provisioning",
        "property_channel_manager_resync",
        "channel_manager_resync",
        "channel_manager_resync_failed",
      ]);
      const latest = events.find((event) => event.eventType && CM_EVENT_TYPES.has(event.eventType));
      const metadata = (latest?.metadata || {}) as Record<string, unknown>;
      const eventType = latest?.eventType || null;
      const cmResyncStatus = typeof metadata.cmResyncStatus === "string" ? metadata.cmResyncStatus : null;
      const cmError = typeof metadata.cmError === "string" ? metadata.cmError : null;
      const trigger = typeof metadata.trigger === "string" ? metadata.trigger : null;
      const inferredStatus = cmResyncStatus
        ?? (eventType === "property_created" ? "synced"
        : eventType === "property_created_with_delayed_provisioning" ? "failed"
        : eventType === "channel_manager_resync" ? "synced"
        : eventType === "channel_manager_resync_failed" ? "failed"
        : null);

      // Pull the original `property_created` event to surface the
      // contracted channels and a WHITELISTED slice of the client
      // metadata for the Console's "Ver informações completas" drawer.
      // We never spread the full metadata blob — it could contain
      // arbitrary fields, and only the fields below are known safe.
      const creationEvent = events.find((event) =>
        event.eventType === "property_created"
        || event.eventType === "property_created_with_delayed_provisioning",
      );
      const creationMeta = (creationEvent?.metadata || {}) as Record<string, unknown>;
      const clientMeta = (creationMeta.clientMetadata && typeof creationMeta.clientMetadata === "object"
        ? (creationMeta.clientMetadata as Record<string, unknown>)
        : {}) as Record<string, unknown>;

      const CM_OTA = new Set(["BOOKING", "AIRBNB", "EXPEDIA", "HOSTELWORLD"]);
      const CONSOLE_TO_CM: Record<string, string> = {
        booking: "BOOKING", airbnb: "AIRBNB", expedia: "EXPEDIA", hostelworld: "HOSTELWORLD",
      };
      const rawSelected = Array.isArray(clientMeta.selectedChannels)
        ? (clientMeta.selectedChannels as unknown[])
        : [];
      const contractedChannels = Array.from(
        new Set(
          rawSelected
            .map((value) => String(value || "").trim())
            .map((value) => {
              const upper = value.toUpperCase();
              if (CM_OTA.has(upper)) return upper;
              return CONSOLE_TO_CM[value.toLowerCase()] || null;
            })
            .filter((value): value is string => Boolean(value)),
        ),
      );
      // Track the Console-internal ids too — including romix-direct,
      // google-hotel, wubook — so the UI can show non-OTA intent.
      const contractedChannelsRaw = rawSelected
        .map((value) => String(value || "").trim())
        .filter((value) => value.length > 0);

      const pickString = (value: unknown): string | null =>
        typeof value === "string" && value.length > 0 ? value : null;
      const pickNumber = (value: unknown): number | null =>
        typeof value === "number" && Number.isFinite(value) ? value : null;
      const pickArray = (value: unknown): string[] =>
        Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];

      const propertyMetadata = creationEvent
        ? {
            legalCompanyName: pickString(clientMeta.legalCompanyName),
            legalDocumentType: pickString(clientMeta.legalDocumentType),
            legalDocumentNumber: pickString(clientMeta.legalDocumentNumber),
            billingLegalName: pickString(clientMeta.billingLegalName),
            billingEmail: pickString(clientMeta.billingEmail),
            responsibleName: pickString(clientMeta.responsibleName),
            responsibleEmail: pickString(clientMeta.responsibleEmail),
            propertyEmail: pickString(clientMeta.propertyEmail),
            propertyPhone: pickString(clientMeta.propertyPhone),
            propertyType: pickString(clientMeta.propertyType),
            sharedBedCount: pickNumber(clientMeta.sharedBedCount),
            unitBillingMode: pickString(clientMeta.unitBillingMode),
            selectedModules: pickArray(clientMeta.selectedModules),
            contractedChannelCount: pickNumber(clientMeta.contractedChannelCount),
            internalNotes: pickString(clientMeta.internalNotes),
            createdVia: pickString(clientMeta.createdVia),
            createdAt: creationEvent.createdAt,
          }
        : null;

      // Whitelisted slice of the live property record (NOT the audit
      // clientMetadata). This is the source of truth for fields that
      // live on the properties table itself — address, plan, modules,
      // brand. Always present, regardless of whether audit captured
      // the onboarding metadata. The Console renders the modal from
      // 3 layers (PropertySummary → propertyRecord → propertyMetadata),
      // so the operator always sees something useful even for
      // properties that predate audit clientMetadata.
      const propertyRecord = {
        id: property.id,
        code: property.code,
        name: property.name,
        status: property.status,
        planTier: property.planTier ?? null,
        currency: property.currency,
        timezone: property.timezone,
        locale: property.locale,
        checkInTime: property.checkInTime,
        checkOutTime: property.checkOutTime,
        address: {
          postalCode: property.postalCode ?? null,
          street: property.street ?? null,
          addressNumber: property.addressNumber ?? null,
          addressComplement: property.addressComplement ?? null,
          neighborhood: property.neighborhood ?? null,
          city: property.city ?? null,
          state: property.state ?? null,
          country: property.country ?? null,
        },
        brand: {
          color: property.propertyColor ?? null,
          // Never expose the raw logo blob/url — only the presence.
          hasLogo: Boolean(property.logo),
        },
        enabledModules: property.enabledModules ?? null,
      };

      res.json({
        propertyId: property.id,
        externalPropertyId: propertyContext.externalPropertyId,
        tenantId: propertyContext.tenantId,
        externalWorkspaceId: propertyContext.workspaceId,
        channelManager: {
          mode: readChannelManagerMode(),
          baseUrlConfigured: Boolean(process.env.CHANNEL_MANAGER_BASE_URL),
          serviceTokenConfigured: Boolean(process.env.CHANNEL_MANAGER_SERVICE_TOKEN),
        },
        contractedChannels,
        contractedChannelsRaw,
        propertyRecord,
        propertyMetadata,
        latestSync: latest
          ? {
              eventType,
              at: latest.createdAt,
              status: inferredStatus,
              error: cmError,
              trigger,
            }
          : null,
      });
    }),
  );

  app.get(
    "/api/properties/:propertyId/room-types",
    requireDbPropertyAccess,
    requireDbPermission("inventory:read"),
    asyncRoute(async (req, res) => {
      const roomTypes = await getInventoryStore().listRoomTypes(req.security!, req.params.propertyId);
      res.json({ roomTypes });
    }),
  );

  app.post(
    "/api/properties/:propertyId/room-types",
    requireDbPropertyAccess,
    requireDbPermission("inventory:write"),
    asyncRoute(async (req, res) => {
      const roomType = await getInventoryStore().createRoomType(req.security!, req.params.propertyId, req.body || {});
      await recordPersistentAudit(req, "room_type_created", "room_type", roomType.id, {
        propertyId: roomType.propertyId,
        name: roomType.name,
      });
      recordAuditEvent(req, "room_type_created", "room_type", roomType.id, {
        propertyId: roomType.propertyId,
      });
      res.status(201).json({ roomType });
    }),
  );

  app.patch(
    "/api/properties/:propertyId/room-types/:roomTypeId",
    requireDbPropertyAccess,
    requireDbPermission("inventory:write"),
    asyncRoute(async (req, res) => {
      const roomType = await getInventoryStore().updateRoomType(
        req.security!,
        req.params.propertyId,
        req.params.roomTypeId,
        req.body || {},
      );
      await recordPersistentAudit(req, "room_type_updated", "room_type", roomType.id, {
        changedFields: Object.keys(req.body || {}),
        propertyId: roomType.propertyId,
      });
      recordAuditEvent(req, "room_type_updated", "room_type", roomType.id, {
        propertyId: roomType.propertyId,
      });
      res.json({ roomType });
    }),
  );

  app.delete(
    "/api/properties/:propertyId/room-types/:roomTypeId",
    requireDbPropertyAccess,
    requireDbPermission("inventory:delete"),
    asyncRoute(async (req, res) => {
      const result = await getInventoryStore().deleteRoomType(
        req.security!,
        req.params.propertyId,
        req.params.roomTypeId,
      );
      await recordPersistentAudit(req, "room_type_deleted", "room_type", result.id, {
        propertyId: req.params.propertyId,
      });
      recordAuditEvent(req, "room_type_deleted", "room_type", result.id, {
        propertyId: req.params.propertyId,
      });
      res.json(result);
    }),
  );

  app.get(
    "/api/properties/:propertyId/rooms",
    requireDbPropertyAccess,
    requireDbPermission("inventory:read"),
    asyncRoute(async (req, res) => {
      const rooms = await getInventoryStore().listRooms(req.security!, req.params.propertyId);
      res.json({ rooms });
    }),
  );

  app.post(
    "/api/properties/:propertyId/rooms",
    requireDbPropertyAccess,
    requireDbPermission("inventory:write"),
    asyncRoute(async (req, res) => {
      const room = await getInventoryStore().createRoom(req.security!, req.params.propertyId, req.body || {});
      await recordPersistentAudit(req, "room_created", "room", room.id, {
        propertyId: room.propertyId,
        roomTypeId: room.roomTypeId,
        number: room.number,
      });
      recordAuditEvent(req, "room_created", "room", room.id, {
        propertyId: room.propertyId,
      });
      res.status(201).json({ room });
    }),
  );

  app.patch(
    "/api/properties/:propertyId/rooms/:roomId",
    requireDbPropertyAccess,
    requireDbPermission("inventory:write"),
    asyncRoute(async (req, res) => {
      const room = await getInventoryStore().updateRoom(
        req.security!,
        req.params.propertyId,
        req.params.roomId,
        req.body || {},
      );
      await recordPersistentAudit(req, "room_updated", "room", room.id, {
        changedFields: Object.keys(req.body || {}),
        propertyId: room.propertyId,
      });
      recordAuditEvent(req, "room_updated", "room", room.id, {
        propertyId: room.propertyId,
      });
      res.json({ room });
    }),
  );

  app.delete(
    "/api/properties/:propertyId/rooms/:roomId",
    requireDbPropertyAccess,
    requireDbPermission("inventory:delete"),
    asyncRoute(async (req, res) => {
      const result = await getInventoryStore().deleteRoom(req.security!, req.params.propertyId, req.params.roomId);
      await recordPersistentAudit(req, "room_deleted", "room", result.id, {
        propertyId: req.params.propertyId,
      });
      recordAuditEvent(req, "room_deleted", "room", result.id, {
        propertyId: req.params.propertyId,
      });
      res.json(result);
    }),
  );

  // Inventory & POS is a separate product-stock domain. It deliberately does
  // not reuse the accommodation inventory repository above.
  app.get(
    "/api/properties/:propertyId/inventory-pos/bootstrap",
    requireDbPropertyAccess,
    requireInventoryPosIncluded,
    requireDbPermission("inventory:pos_view"),
    asyncRoute(async (req, res) => {
      const bootstrap = await getInventoryPosStore().getBootstrap(req.security!, req.params.propertyId);
      res.json({ inventory: bootstrap });
    }),
  );

  app.post(
    "/api/properties/:propertyId/inventory-pos/locations",
    requireDbPropertyAccess,
    requireInventoryPosIncluded,
    requireDbPermission("inventory:adjust_stock"),
    asyncRoute(async (req, res) => {
      const location = await getInventoryPosStore().createLocation(req.security!, req.params.propertyId, req.body || {});
      await recordPersistentAudit(req, "inventory_pos_location_created", "inventory_pos_location", location.id, {
        propertyId: req.params.propertyId,
        code: location.code,
      });
      recordAuditEvent(req, "inventory_pos_location_created", "inventory_pos_location", location.id, {
        propertyId: req.params.propertyId,
      });
      res.status(201).json({ location });
    }),
  );

  app.post(
    "/api/properties/:propertyId/inventory-pos/items",
    requireDbPropertyAccess,
    requireInventoryPosIncluded,
    requireDbPermission("inventory:manage_items"),
    asyncRoute(async (req, res) => {
      const item = await getInventoryPosStore().createItem(req.security!, req.params.propertyId, req.body || {});
      await recordPersistentAudit(req, "inventory_pos_item_created", "inventory_pos_item", item.id, {
        propertyId: req.params.propertyId,
        itemType: item.type,
        stockControlled: item.stockControlled,
      });
      recordAuditEvent(req, "inventory_pos_item_created", "inventory_pos_item", item.id, {
        propertyId: req.params.propertyId,
      });
      res.status(201).json({ item });
    }),
  );

  app.patch(
    "/api/properties/:propertyId/inventory-pos/items/:itemId",
    requireDbPropertyAccess,
    requireInventoryPosIncluded,
    requireDbPermission("inventory:manage_items"),
    asyncRoute(async (req, res) => {
      const item = await getInventoryPosStore().updateItem(
        req.security!, req.params.propertyId, req.params.itemId, req.body || {},
      );
      await recordPersistentAudit(req, "inventory_pos_item_updated", "inventory_pos_item", item.id, {
        propertyId: req.params.propertyId,
        changedFields: Object.keys(req.body || {}),
      });
      recordAuditEvent(req, "inventory_pos_item_updated", "inventory_pos_item", item.id, {
        propertyId: req.params.propertyId,
      });
      res.json({ item });
    }),
  );

  app.delete(
    "/api/properties/:propertyId/inventory-pos/items/:itemId",
    requireDbPropertyAccess,
    requireInventoryPosIncluded,
    requireDbPermission("inventory:manage_items"),
    asyncRoute(async (req, res) => {
      const result = await getInventoryPosStore().removeItem(req.security!, req.params.propertyId, req.params.itemId);
      await recordPersistentAudit(req, "inventory_pos_item_removed", "inventory_pos_item", result.id, {
        propertyId: req.params.propertyId,
        disposition: result.disposition,
      });
      recordAuditEvent(req, "inventory_pos_item_removed", "inventory_pos_item", result.id, {
        propertyId: req.params.propertyId,
        disposition: result.disposition,
      });
      res.json(result);
    }),
  );

  app.post(
    "/api/properties/:propertyId/inventory-pos/stock-adjustments",
    requireDbPropertyAccess,
    requireInventoryPosIncluded,
    requireDbPermission("inventory:adjust_stock"),
    asyncRoute(async (req, res) => {
      const result = await getInventoryPosStore().adjustStock(req.security!, req.params.propertyId, req.body || {});
      await recordPersistentAudit(req, "inventory_pos_stock_adjusted", "inventory_pos_movement", result.movementId, {
        propertyId: req.params.propertyId,
        itemId: result.item.id,
        movementType: req.body?.type,
      });
      recordAuditEvent(req, "inventory_pos_stock_adjusted", "inventory_pos_movement", result.movementId, {
        propertyId: req.params.propertyId,
        itemId: result.item.id,
      });
      res.status(201).json(result);
    }),
  );

  app.get(
    "/api/properties/:propertyId/inventory-pos/eligible-stays",
    requireDbPropertyAccess,
    requireInventoryPosIncluded,
    requireDbPermission("inventory:create_sale"),
    requireDbPermission("reservations:read"),
    asyncRoute(async (req, res) => {
      const stays = await getInventoryPosStore().listEligibleStays(req.security!, req.params.propertyId);
      res.json({ stays });
    }),
  );

  app.post(
    "/api/properties/:propertyId/inventory-pos/sales",
    requireDbPropertyAccess,
    requireInventoryPosIncluded,
    requireDbPermission("inventory:create_sale"),
    asyncRoute(async (req, res) => {
      const result = await getInventoryPosStore().createSale(
        req.security!,
        req.params.propertyId,
        req.body || {},
        { canApplyDiscount: hasPermission(req.security!, "inventory:apply_discount") },
      );
      if (!result.replayed) {
        await recordPersistentAudit(req, "inventory_pos_sale_completed", "inventory_pos_sale", result.sale.id, {
          propertyId: req.params.propertyId,
          chargeMode: result.sale.chargeMode,
          paymentMethod: result.sale.paymentMethod,
          reservationId: result.sale.reservationId || null,
          itemCount: result.sale.items.length,
          totalCents: result.sale.totalCents,
        });
        recordAuditEvent(req, "inventory_pos_sale_completed", "inventory_pos_sale", result.sale.id, {
          propertyId: req.params.propertyId,
          chargeMode: result.sale.chargeMode,
        });
      }
      res.status(result.replayed ? 200 : 201).json(result);
    }),
  );

  app.post(
    "/api/properties/:propertyId/inventory-pos/sales/:saleId/cancel",
    requireDbPropertyAccess,
    requireInventoryPosIncluded,
    requireDbPermission("inventory:cancel_sale"),
    asyncRoute(async (req, res) => {
      const result = await getInventoryPosStore().cancelSale(
        req.security!, req.params.propertyId, req.params.saleId, req.body || {},
      );
      if (!result.replayed) {
        await recordPersistentAudit(req, "inventory_pos_sale_cancelled", "inventory_pos_sale", result.sale.id, {
          propertyId: req.params.propertyId,
          reasonProvided: Boolean(req.body?.reason),
        });
        recordAuditEvent(req, "inventory_pos_sale_cancelled", "inventory_pos_sale", result.sale.id, {
          propertyId: req.params.propertyId,
        });
      }
      res.json(result);
    }),
  );

  app.get(
    "/api/properties/:propertyId/inventory-pos/history",
    requireDbPropertyAccess,
    requireInventoryPosIncluded,
    requireDbPermission("inventory:view_history"),
    asyncRoute(async (req, res) => {
      const history = await getInventoryPosStore().getHistory(req.security!, req.params.propertyId, req.query);
      res.json({ history });
    }),
  );

  app.get(
    "/api/properties/:propertyId/inventory-pos/reports",
    requireDbPropertyAccess,
    requireInventoryPosIncluded,
    requireDbPermission("inventory:view_reports"),
    asyncRoute(async (req, res) => {
      const report = await getInventoryPosStore().getReports(req.security!, req.params.propertyId, req.query);
      res.json({ report });
    }),
  );

  app.get(
    "/api/properties/:propertyId/inventory-pos/export",
    requireDbPropertyAccess,
    requireInventoryPosIncluded,
    requireDbPermission("inventory:export"),
    asyncRoute(async (req, res) => {
      const rows: any[] = [];
      let page = 1;
      let totalCount = 0;
      do {
        const history = await getInventoryPosStore().getHistory(req.security!, req.params.propertyId, {
          ...req.query,
          page,
          pageSize: 100,
        });
        totalCount = history.totalCount;
        rows.push(...history.rows);
        page += 1;
      } while (rows.length < totalCount && page <= 50);
      const csvCell = (value: unknown) => {
        const raw = value === null || value === undefined ? "" : String(value);
        const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
        return /[",\n;]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
      };
      const csvRows = [
        ["Data/hora", "Tipo", "Descrição", "Reserva", "Quarto", "Valor (centavos)", "Usuário", "Status"],
        ...rows.map((row) => [
          row.occurredAt, row.type, row.description, row.reservationCode,
          row.roomName, row.valueCents, row.actorName, row.status,
        ]),
      ];
      const csv = `\ufeff${csvRows.map((row) => row.map(csvCell).join(",")).join("\r\n")}`;
      await recordPersistentAudit(req, "inventory_pos_exported", "inventory_pos_export", req.params.propertyId, {
        propertyId: req.params.propertyId,
        rowCount: rows.length,
      });
      recordAuditEvent(req, "inventory_pos_exported", "inventory_pos_export", req.params.propertyId, {
        propertyId: req.params.propertyId,
        rowCount: rows.length,
      });
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="inventario_${req.params.propertyId}.csv"`);
      res.send(csv);
    }),
  );

  app.get(
    "/api/properties/:propertyId/guests",
    requireDbPropertyAccess,
    requireDbPermission("guests:read"),
    asyncRoute(async (req, res) => {
      const guests = await getGuestReservationStore().listGuests(req.security!, req.params.propertyId);
      res.json({ guests });
    }),
  );

  app.post(
    "/api/properties/:propertyId/guests",
    requireDbPropertyAccess,
    requireDbPermission("guests:write"),
    asyncRoute(async (req, res) => {
      const guest = await getGuestReservationStore().createGuest(req.security!, req.params.propertyId, req.body || {});
      await recordPersistentAudit(req, "guest_created", "guest", guest.id, {
        propertyId: guest.propertyId,
        fullName: guest.fullName,
        documentProvided: Boolean(req.body?.documentNumber || req.body?.document_number),
      });
      recordAuditEvent(req, "guest_created", "guest", guest.id, { propertyId: guest.propertyId });
      res.status(201).json({ guest });
    }),
  );

  app.get(
    "/api/properties/:propertyId/guests/:guestId",
    requireDbPropertyAccess,
    requireDbPermission("guests:read"),
    asyncRoute(async (req, res) => {
      const guest = await getGuestReservationStore().getGuest(
        req.security!,
        req.params.propertyId,
        req.params.guestId,
      );
      res.json({ guest });
    }),
  );

  app.patch(
    "/api/properties/:propertyId/guests/:guestId",
    requireDbPropertyAccess,
    requireDbPermission("guests:write"),
    asyncRoute(async (req, res) => {
      const guest = await getGuestReservationStore().updateGuest(
        req.security!,
        req.params.propertyId,
        req.params.guestId,
        req.body || {},
      );
      await recordPersistentAudit(req, "guest_updated", "guest", guest.id, {
        changedFields: Object.keys(req.body || {}).filter((key) => !/document|password|token|secret/i.test(key)),
        documentUpdated: Boolean(req.body?.documentNumber || req.body?.document_number),
        propertyId: guest.propertyId,
      });
      recordAuditEvent(req, "guest_updated", "guest", guest.id, {
        propertyId: guest.propertyId,
      });
      res.json({ guest });
    }),
  );

  app.delete(
    "/api/properties/:propertyId/guests/:guestId",
    requireDbPropertyAccess,
    requireDbPermission("guests:delete"),
    asyncRoute(async (req, res) => {
      const result = await getGuestReservationStore().deleteGuest(
        req.security!,
        req.params.propertyId,
        req.params.guestId,
      );
      await recordPersistentAudit(req, "guest_deleted", "guest", result.id, {
        propertyId: req.params.propertyId,
      });
      recordAuditEvent(req, "guest_deleted", "guest", result.id, {
        propertyId: req.params.propertyId,
      });
      res.json(result);
    }),
  );

  app.get(
    "/api/properties/:propertyId/reservations",
    requireDbPropertyAccess,
    requireDbPermission("reservations:read"),
    asyncRoute(async (req, res) => {
      const reservations = await getGuestReservationStore().listReservations(req.security!, req.params.propertyId);
      res.json({ reservations });
    }),
  );

  app.post(
    "/api/properties/:propertyId/reservations",
    requireDbPropertyAccess,
    requireDbPermission("reservations:write"),
    asyncRoute(async (req, res) => {
      try {
        const payload = await prepareRoomixDirectManualPaymentPayload(
          req.params.propertyId,
          req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {},
        );
        const reservation = await getGuestReservationStore().createReservation(
          req.security!,
          req.params.propertyId,
          payload,
        );
        await recordPersistentAudit(req, "reservation_created", "reservation", reservation.id, {
          propertyId: reservation.propertyId,
          guestId: reservation.guestId,
          roomId: reservation.roomId,
          roomTypeId: reservation.roomTypeId,
          checkInDate: reservation.checkInDate,
          checkOutDate: reservation.checkOutDate,
          status: reservation.status,
          source: reservation.source,
          paymentStatus: reservation.paymentStatus,
          paymentDueAt: reservation.paymentDueAt,
        });
        recordAuditEvent(req, "reservation_created", "reservation", reservation.id, {
          propertyId: reservation.propertyId,
        });
        await emitReservationCommunicationEvent(req, "reservation.created", reservation.id, {
          source: reservation.source,
          status: reservation.status,
          paymentStatus: reservation.paymentStatus,
        });
        if (reservation.status === "confirmed") {
          await emitReservationCommunicationEvent(req, "reservation.confirmed", reservation.id, {
            source: reservation.source,
          });
        }
        if (["pending", "manual_pending"].includes(reservation.paymentStatus)) {
          await emitReservationCommunicationEvent(req, "reservation.payment_pending", reservation.id, {
            source: reservation.source,
            paymentStatus: reservation.paymentStatus,
          });
        }
        res.status(201).json({ reservation });
      } catch (error) {
        if (
          error instanceof SecurityError &&
          [
            "RESERVATION_DATE_CONFLICT",
            "ROOM_UNAVAILABLE",
            "ROOM_TYPE_MISMATCH",
            "RESERVATION_BED_REQUIRED",
            "RESERVATION_BED_NOT_ALLOWED",
            "BED_NOT_FOUND",
          ].includes(error.code)
        ) {
          await recordPersistentAudit(req, "reservation_create_blocked", "reservation", undefined, {
            code: error.code,
            status: error.status,
            propertyId: req.params.propertyId,
          });
          recordAuditEvent(req, "reservation_create_blocked", "reservation", error.code, {
            propertyId: req.params.propertyId,
          });
        }
        throw error;
      }
    }),
  );

  app.get(
    "/api/properties/:propertyId/reservations/payment-pending",
    requireDbPropertyAccess,
    requireDbPermission("reservations:read"),
    asyncRoute(async (req, res) => {
      const reservations = await getGuestReservationStore().listPaymentPending(req.security!, req.params.propertyId);
      await recordPersistentAudit(req, "reservation_payment_pending_read", "reservation", undefined, {
        propertyId: req.params.propertyId,
        count: reservations.length,
      });
      res.json({ reservations });
    }),
  );

  // -------------------------------------------------------------------------
  // Reports module — READ-ONLY aggregated reports, tenant-scoped + plan-gated.
  //   GET /api/properties/:propertyId/reports/:type?from&to&status&source
  // "summary" is available on every plan; advanced report types unlock per the
  // plan's advancedReportLimit (Starter 0 / Growth 1 / Evolution 5 / Enterprise
  // unlimited) — enforced here (defense in depth) and mirrored in the frontend.
  // -------------------------------------------------------------------------
  function sanitizeReportFinancials(report: any, hasFinancialPermission: boolean): any {
    if (!report || hasFinancialPermission) return report;
    const r = JSON.parse(JSON.stringify(report));
    if (r.totals) {
      const redactKeys = ["expectedRevenue", "totalRevenue", "receivedRevenue", "pendingRevenue", "adr", "revpar", "lostRevenue"];
      redactKeys.forEach((k) => {
        if (k in r.totals) r.totals[k] = 0;
      });
    }
    if (r.deltas) {
      const redactDeltaKeys = [
        "expectedRevenueDelta", "totalRevenueDelta", "receivedRevenueDelta", "pendingRevenueDelta",
        "adrDelta", "revparDelta", "lostRevenueDelta"
      ];
      redactDeltaKeys.forEach((k) => {
        if (k in r.deltas) r.deltas[k] = 0;
      });
    }
    if (r.timeSeries && Array.isArray(r.timeSeries)) {
      r.timeSeries.forEach((item: any) => {
        item.value = 0;
        if ("comparisonValue" in item) item.comparisonValue = 0;
      });
    }
    if (r.dailyBreakdown && Array.isArray(r.dailyBreakdown)) {
      r.dailyBreakdown.forEach((item: any) => {
        item.adr = 0;
        item.revpar = 0;
      });
    }
    if (r.byStatus && Array.isArray(r.byStatus)) {
      r.byStatus.forEach((item: any) => {
        item.expected = 0;
        item.received = 0;
      });
    }
    if (r.bySource && Array.isArray(r.bySource)) {
      r.bySource.forEach((item: any) => {
        item.expectedRevenue = 0;
        item.receivedRevenue = 0;
      });
    }
    if (r.rows && Array.isArray(r.rows)) {
      r.rows.forEach((item: any) => {
        item.totalAmount = 0;
        item.paidAmount = 0;
      });
    }
    if (r.topGuests && Array.isArray(r.topGuests)) {
      r.topGuests.forEach((item: any) => {
        item.totalSpent = 0;
      });
    }
    return r;
  }

  const ensureReportPlanAccess = async (
    req: Request,
    res: Response,
    propertyId: string,
    reportType: ReportType,
  ): Promise<boolean> => {
    if (req.security?.securityRole === "SUPER_ADMIN_ROOMIX") return true;
    const property = await getInventoryStore().getProperty(req.security!, propertyId);
    if (canUseReportForPlan(reportType, property.planTier)) return true;

    await recordPersistentAudit(req, "report_plan_denied", "report", reportType, {
      propertyId,
      planTier: property.planTier ?? null,
      reportType,
    });
    recordAuditEvent(req, "report_plan_denied", "report", reportType, {
      propertyId,
      planTier: property.planTier ?? null,
    });
    sendError(res, 403, "REPORT_NOT_INCLUDED_IN_PLAN");
    return false;
  };

  app.get(
    "/api/properties/:propertyId/reports/:type",
    requireDbPropertyAccess,
    requireDbPermission("reports:view"),
    asyncRoute(async (req, res) => {
      const propertyId = req.params.propertyId;
      const typeRaw = String(req.params.type || "");
      if (!isReportType(typeRaw)) {
        sendError(res, 400, "REPORT_TYPE_INVALID");
        return;
      }
      const type = typeRaw as ReportType;

      if (!(await ensureReportPlanAccess(req, res, propertyId, type))) return;

      const range = normalizeReportRange(req.query.from, req.query.to);
      const filters = {
        status: typeof req.query.status === "string" ? req.query.status : undefined,
        source: typeof req.query.source === "string" ? req.query.source : undefined,
      };
      const rawReport = await getReportsStore().getReport(req.security!, propertyId, type, range, filters);
      const hasFinancialPermission = hasPermission(req.security!, "reports:view_financial");
      const report = sanitizeReportFinancials(rawReport, hasFinancialPermission);

      await recordPersistentAudit(req, "report_read", "report", type, {
        propertyId,
        reportType: type,
        from: range.from,
        to: range.to,
      });
      res.json({ report });
    }),
  );

  app.get(
    "/api/properties/:propertyId/reports/v2/overview",
    requireDbPropertyAccess,
    requireDbPermission("reports:view"),
    asyncRoute(async (req, res) => {
      const propertyId = req.params.propertyId;
      if (!(await ensureReportPlanAccess(req, res, propertyId, "summary"))) return;
      const filters: any = {
        from: String(req.query.from || ""),
        to: String(req.query.to || ""),
        dateBasis: String(req.query.dateBasis || "stay"),
        comparison: String(req.query.comparison || "none"),
        grouping: String(req.query.grouping || "daily"),
        status: typeof req.query.status === "string" ? req.query.status : undefined,
        source: typeof req.query.source === "string" ? req.query.source : undefined,
        channel: typeof req.query.channel === "string" ? req.query.channel : undefined,
        roomTypeId: typeof req.query.roomTypeId === "string" ? req.query.roomTypeId : undefined,
        roomId: typeof req.query.roomId === "string" ? req.query.roomId : undefined,
        paymentStatus: typeof req.query.paymentStatus === "string" ? req.query.paymentStatus : undefined,
      };

      const { getOverviewV2 } = await import("./server/db/reportsRepositoryV2.ts");
      const rawReport = await getOverviewV2(req.security!, propertyId, filters);
      const hasFinancialPermission = hasPermission(req.security!, "reports:view_financial");
      const report = sanitizeReportFinancials(rawReport, hasFinancialPermission);

      await recordPersistentAudit(req, "report_v2_overview_read", "report", "overview", {
        propertyId,
        from: filters.from,
        to: filters.to,
      });
      res.json({ report });
    }),
  );

  app.get(
    "/api/properties/:propertyId/reports/v2/reservations",
    requireDbPropertyAccess,
    requireDbPermission("reports:view"),
    asyncRoute(async (req, res) => {
      const propertyId = req.params.propertyId;
      if (!(await ensureReportPlanAccess(req, res, propertyId, "reservations"))) return;
      const filters: any = {
        from: String(req.query.from || ""),
        to: String(req.query.to || ""),
        dateBasis: String(req.query.dateBasis || "stay"),
        comparison: String(req.query.comparison || "none"),
        grouping: String(req.query.grouping || "daily"),
        status: typeof req.query.status === "string" ? req.query.status : undefined,
        source: typeof req.query.source === "string" ? req.query.source : undefined,
        channel: typeof req.query.channel === "string" ? req.query.channel : undefined,
        roomTypeId: typeof req.query.roomTypeId === "string" ? req.query.roomTypeId : undefined,
        roomId: typeof req.query.roomId === "string" ? req.query.roomId : undefined,
        paymentStatus: typeof req.query.paymentStatus === "string" ? req.query.paymentStatus : undefined,
        search: typeof req.query.search === "string" ? req.query.search : undefined,
        page: req.query.page ? Number(req.query.page) : 1,
        pageSize: req.query.pageSize ? Number(req.query.pageSize) : 10,
      };

      const { getReservationsV2 } = await import("./server/db/reportsRepositoryV2.ts");
      const rawReport = await getReservationsV2(req.security!, propertyId, filters);
      const hasFinancialPermission = hasPermission(req.security!, "reports:view_financial");
      const report = sanitizeReportFinancials(rawReport, hasFinancialPermission);

      await recordPersistentAudit(req, "report_v2_reservations_read", "report", "reservations", {
        propertyId,
        from: filters.from,
        to: filters.to,
      });
      res.json({ report });
    }),
  );

  app.get(
    "/api/properties/:propertyId/reports/v2/occupancy",
    requireDbPropertyAccess,
    requireDbPermission("reports:view"),
    asyncRoute(async (req, res) => {
      const propertyId = req.params.propertyId;
      if (!(await ensureReportPlanAccess(req, res, propertyId, "occupancy"))) return;
      const filters: any = {
        from: String(req.query.from || ""),
        to: String(req.query.to || ""),
        dateBasis: String(req.query.dateBasis || "stay"),
        comparison: String(req.query.comparison || "none"),
        grouping: String(req.query.grouping || "daily"),
        status: typeof req.query.status === "string" ? req.query.status : undefined,
        source: typeof req.query.source === "string" ? req.query.source : undefined,
        channel: typeof req.query.channel === "string" ? req.query.channel : undefined,
        roomTypeId: typeof req.query.roomTypeId === "string" ? req.query.roomTypeId : undefined,
        roomId: typeof req.query.roomId === "string" ? req.query.roomId : undefined,
        paymentStatus: typeof req.query.paymentStatus === "string" ? req.query.paymentStatus : undefined,
      };

      const { getOccupancyV2 } = await import("./server/db/reportsRepositoryV2.ts");
      const rawReport = await getOccupancyV2(req.security!, propertyId, filters);
      const hasFinancialPermission = hasPermission(req.security!, "reports:view_financial");
      const report = sanitizeReportFinancials(rawReport, hasFinancialPermission);

      await recordPersistentAudit(req, "report_v2_occupancy_read", "report", "occupancy", {
        propertyId,
        from: filters.from,
        to: filters.to,
      });
      res.json({ report });
    }),
  );

  app.get(
    "/api/properties/:propertyId/reports/v2/export",
    requireDbPropertyAccess,
    requireDbPermission("reports:export"),
    asyncRoute(async (req, res) => {
      const propertyId = req.params.propertyId;
      if (!(await ensureReportPlanAccess(req, res, propertyId, "reservations"))) return;
      const format = String(req.query.format || "csv").toLowerCase();

      const filters: any = {
        from: String(req.query.from || ""),
        to: String(req.query.to || ""),
        dateBasis: String(req.query.dateBasis || "stay"),
        comparison: "none",
        grouping: "daily",
        status: typeof req.query.status === "string" ? req.query.status : undefined,
        source: typeof req.query.source === "string" ? req.query.source : undefined,
        channel: typeof req.query.channel === "string" ? req.query.channel : undefined,
        roomTypeId: typeof req.query.roomTypeId === "string" ? req.query.roomTypeId : undefined,
        roomId: typeof req.query.roomId === "string" ? req.query.roomId : undefined,
        paymentStatus: typeof req.query.paymentStatus === "string" ? req.query.paymentStatus : undefined,
        search: typeof req.query.search === "string" ? req.query.search : undefined,
        page: 1,
        pageSize: 50000,
      };

      const { getReservationsV2 } = await import("./server/db/reportsRepositoryV2.ts");
      const rawReport = await getReservationsV2(req.security!, propertyId, filters);
      const hasFinancialPermission = hasPermission(req.security!, "reports:view_financial");
      const report = sanitizeReportFinancials(rawReport, hasFinancialPermission);

      const headers = [
        "Código",
        "Hóspede",
        "Check-in",
        "Check-out",
        "Diárias",
        "Categoria",
        "Quarto",
        "Origem",
        "Status",
        "Pagamento",
      ];
      if (hasFinancialPermission) {
        headers.push("Total", "Pago");
      }

      const rows = (report.rows || []).map((r: any) => {
        const row = [
          r.reservationCode,
          r.guestName,
          r.checkInDate,
          r.checkOutDate,
          r.nights,
          r.roomTypeName,
          r.unitName,
          r.source,
          r.status,
          r.paymentStatus,
        ];
        if (hasFinancialPermission) {
          row.push(r.totalAmount, r.paidAmount);
        }
        return row;
      });

      await recordPersistentAudit(req, "report_v2_export", "report", "export", {
        propertyId,
        format,
        rowsCount: rows.length,
      });

      if (format === "xlsx" || format === "xls") {
        function escapeXml(unsafe: string): string {
          return unsafe.replace(/[<>&'"]/g, (c) => {
            switch (c) {
              case "<": return "&lt;";
              case ">": return "&gt;";
              case "&": return "&amp;";
              case "'": return "&apos;";
              case "\"": return "&quot;";
              default: return c;
            }
          });
        }

        let xml = `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:o="urn:schemas-microsoft-com:office:office"
 xmlns:x="urn:schemas-microsoft-com:office:excel"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:html="http://www.w3.org/TR/REC-html40">
  <Worksheet ss:Name="Reservas">
    <Table>`;

        // Headers
        xml += "\n      <Row>";
        headers.forEach((h) => {
          xml += `<Cell><Data ss:Type="String">${escapeXml(h)}</Data></Cell>`;
        });
        xml += "</Row>";

        // Rows
        rows.forEach((row: any[]) => {
          xml += "\n      <Row>";
          row.forEach((cell) => {
            const val = cell === null || cell === undefined ? "" : String(cell);
            const isNum = !isNaN(Number(val)) && val !== "";
            const type = isNum ? "Number" : "String";
            xml += `<Cell><Data ss:Type="${type}">${escapeXml(val)}</Data></Cell>`;
          });
          xml += "</Row>";
        });

        xml += `\n    </Table>
  </Worksheet>
</Workbook>`;

        res.setHeader("Content-Type", "application/vnd.ms-excel");
        res.setHeader("Content-Disposition", `attachment; filename="reservas_${filters.from}_${filters.to}.xls"`);
        res.send(xml);
      } else {
        // Default to CSV
        const csvCell = (value: unknown): string => {
          const raw = value === null || value === undefined ? "" : String(value);
          const text = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
          if (/[",\n;]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
          return text;
        };

        const lines = [headers.map(csvCell).join(",")];
        for (const row of rows) lines.push(row.map(csvCell).join(","));
        const csv = `\ufeff${lines.join("\r\n")}`;

        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="reservas_${filters.from}_${filters.to}.csv"`);
        res.send(csv);
      }
    }),
  );

  // Lists which report types the property's plan unlocks (for the frontend to
  // render lock badges without guessing). Always allowed (read-only metadata).
  app.get(
    "/api/properties/:propertyId/reports-entitlements",
    requireDbPropertyAccess,
    requireDbPermission("reports:view"),
    asyncRoute(async (req, res) => {
      const propertyId = req.params.propertyId;
      const isSuperadmin = req.security?.securityRole === "SUPER_ADMIN_ROOMIX";
      const property = await getInventoryStore().getProperty(req.security!, propertyId);
      const planTier = property.planTier ?? null;
      res.json({
        entitlements: {
          planTier,
          advancedReports: isSuperadmin
            ? unlockedAdvancedReportsForPlan("enterprise")
            : unlockedAdvancedReportsForPlan(planTier),
          operationalPulse: isSuperadmin || canUseOperationalPulseForPlan(planTier),
        },
      });
    }),
  );

  // -------------------------------------------------------------------------
  // Operational Pulse — real-time day panel (Evolution+ / analytics module).
  //   GET /api/properties/:propertyId/operational-pulse?date=YYYY-MM-DD
  // READ-ONLY, tenant-scoped.
  // -------------------------------------------------------------------------
  app.get(
    "/api/properties/:propertyId/operational-pulse",
    requireDbPropertyAccess,
    requireDbPermission("reservations:read"),
    asyncRoute(async (req, res) => {
      const propertyId = req.params.propertyId;
      if (req.security?.securityRole !== "SUPER_ADMIN_ROOMIX") {
        const property = await getInventoryStore().getProperty(req.security!, propertyId);
        if (!canUseOperationalPulseForPlan(property.planTier)) {
          await recordPersistentAudit(req, "operational_pulse_plan_denied", "operational_pulse", propertyId, {
            propertyId,
            planTier: property.planTier ?? null,
          });
          recordAuditEvent(req, "operational_pulse_plan_denied", "operational_pulse", propertyId, {
            propertyId,
            planTier: property.planTier ?? null,
          });
          sendError(res, 403, "OPERATIONAL_PULSE_NOT_INCLUDED");
          return;
        }
      }
      const dateRaw = typeof req.query.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)
        ? req.query.date
        : new Date().toISOString().slice(0, 10);
      const pulse = await getReportsStore().getOperationalPulse(req.security!, propertyId, dateRaw);
      res.json({ pulse });
    }),
  );

  app.get(
    "/api/properties/:propertyId/fnrh/settings",
    requireDbPropertyAccess,
    requireDbAnyPermission(["settings:read", "compliance:read"]),
    asyncRoute(async (req, res) => {
      const settings = await getFnrhStore().getFNRHSettings(req.security!, req.params.propertyId);
      res.json({ settings });
    }),
  );

  app.patch(
    "/api/properties/:propertyId/fnrh/settings",
    requireDbPropertyAccess,
    requireDbAnyPermission(["settings:write", "compliance:write"]),
    asyncRoute(async (req, res) => {
      const settings = await getFnrhStore().updateFNRHSettings(req.security!, req.params.propertyId, req.body || {});
      await recordPersistentAudit(req, "fnrh_settings_updated", "fnrh_settings", settings.id || req.params.propertyId, {
        propertyId: req.params.propertyId,
        changedFields: Object.keys(req.body || {}).filter((key) => !/api[_-]?key|cpf|secret|token|credential/i.test(key)),
        environment: settings.environment,
        enabled: settings.enabled,
        hasApiKey: settings.hasApiKey,
      });
      recordAuditEvent(req, "fnrh_settings_updated", "fnrh_settings", settings.id || req.params.propertyId, {
        propertyId: req.params.propertyId,
        environment: settings.environment,
        enabled: settings.enabled,
      });
      res.json({ settings });
    }),
  );

  app.post(
    "/api/properties/:propertyId/fnrh/test-connection",
    requireDbPropertyAccess,
    requireDbAnyPermission(["settings:write", "compliance:write", "compliance:diagnose"]),
    asyncRoute(async (req, res) => {
      const result = await getFnrhStore().testFNRHConnection(
        req.security!,
        req.params.propertyId,
        req.security!.actorUserId,
      );
      await recordPersistentAudit(req, "fnrh_connection_test", "fnrh_settings", req.params.propertyId, {
        propertyId: req.params.propertyId,
        status: result.status,
        environment: result.environment,
        dryRun: true,
      });
      recordAuditEvent(req, "fnrh_connection_test", "fnrh_settings", req.params.propertyId, {
        propertyId: req.params.propertyId,
        status: result.status,
      });
      res.json({ result });
    }),
  );

  app.get(
    "/api/properties/:propertyId/fnrh/reservations",
    requireDbPropertyAccess,
    requireDbAnyPermission(["settings:read", "compliance:read"]),
    asyncRoute(async (req, res) => {
      const limit = Number(req.query.limit || 100);
      const statuses = await getFnrhStore().listFNRHReservationStatuses(req.security!, req.params.propertyId, limit);
      res.json({ statuses });
    }),
  );

  app.get(
    "/api/properties/:propertyId/fnrh/monitor",
    requireDbPropertyAccess,
    requireDbAnyPermission(["settings:read", "compliance:read"]),
    asyncRoute(async (req, res) => {
      const monitor = await getFnrhStore().listFNRHMonitor(req.security!, req.params.propertyId, {
        dateFrom: req.query.dateFrom,
        dateTo: req.query.dateTo,
        status: req.query.status,
        reservationId: req.query.reservationId,
        page: req.query.page,
        pageSize: req.query.pageSize,
      });
      res.json({ monitor });
    }),
  );

  app.get(
    "/api/properties/:propertyId/fnrh/logs",
    requireDbPropertyAccess,
    requireDbAnyPermission(["settings:read", "compliance:read"]),
    asyncRoute(async (req, res) => {
      const limit = Number(req.query.limit || 100);
      const logs = await getFnrhStore().listFNRHLogs(req.security!, req.params.propertyId, limit);
      res.json({ logs });
    }),
  );

  app.get(
    "/api/properties/:propertyId/fnrh/logs/:logId",
    requireDbPropertyAccess,
    requireDbAnyPermission(["settings:read", "compliance:read"]),
    asyncRoute(async (req, res) => {
      const log = await getFnrhStore().getFNRHLogDetail(req.security!, req.params.propertyId, req.params.logId);
      res.json({ log });
    }),
  );

  app.get(
    "/api/properties/:propertyId/communications/catalog",
    requireDbPropertyAccess,
    requireDbPermission("settings:read"),
    asyncRoute(async (req, res) => {
      const catalog = await getCommunicationAutomationStore().getCatalog();
      await recordPersistentAudit(req, "communication_catalog_read", "communication", req.params.propertyId, {
        propertyId: req.params.propertyId,
      });
      res.json(catalog);
    }),
  );

  app.get(
    "/api/properties/:propertyId/communications/templates",
    requireDbPropertyAccess,
    requireDbPermission("settings:read"),
    asyncRoute(async (req, res) => {
      const templates = await getCommunicationAutomationStore().listTemplates(req.security!, req.params.propertyId);
      res.json({ templates });
    }),
  );

  app.post(
    "/api/properties/:propertyId/communications/templates",
    requireDbPropertyAccess,
    requireDbPermission("settings:write"),
    asyncRoute(async (req, res) => {
      const template = await getCommunicationAutomationStore().createTemplate(
        req.security!,
        req.params.propertyId,
        req.body || {},
      );
      await recordPersistentAudit(req, "communication_template_created", "communication_template", template.id, {
        propertyId: template.propertyId,
        eventType: template.eventType,
      });
      res.status(201).json({ template });
    }),
  );

  app.patch(
    "/api/properties/:propertyId/communications/templates/:templateId",
    requireDbPropertyAccess,
    requireDbPermission("settings:write"),
    asyncRoute(async (req, res) => {
      const template = await getCommunicationAutomationStore().updateTemplate(
        req.security!,
        req.params.propertyId,
        req.params.templateId,
        req.body || {},
      );
      await recordPersistentAudit(req, "communication_template_updated", "communication_template", template.id, {
        propertyId: template.propertyId,
        eventType: template.eventType,
      });
      res.json({ template });
    }),
  );

  app.delete(
    "/api/properties/:propertyId/communications/templates/:templateId",
    requireDbPropertyAccess,
    requireDbPermission("settings:write"),
    asyncRoute(async (req, res) => {
      const result = await getCommunicationAutomationStore().deleteTemplate(
        req.security!,
        req.params.propertyId,
        req.params.templateId,
      );
      await recordPersistentAudit(req, "communication_template_deleted", "communication_template", result.id, {
        propertyId: req.params.propertyId,
      });
      res.json(result);
    }),
  );

  app.post(
    "/api/properties/:propertyId/communications/templates/preview",
    requireDbPropertyAccess,
    requireDbPermission("settings:read"),
    asyncRoute(async (req, res) => {
      const preview = await getCommunicationAutomationStore().previewTemplate(
        req.security!,
        req.params.propertyId,
        req.body || {},
      );
      res.json({ preview });
    }),
  );

  app.get(
    "/api/properties/:propertyId/communications/automations",
    requireDbPropertyAccess,
    requireDbPermission("settings:read"),
    asyncRoute(async (req, res) => {
      const automations = await getCommunicationAutomationStore().listAutomationRules(
        req.security!,
        req.params.propertyId,
      );
      res.json({ automations });
    }),
  );

  app.post(
    "/api/properties/:propertyId/communications/automations",
    requireDbPropertyAccess,
    requireDbPermission("settings:write"),
    asyncRoute(async (req, res) => {
      const automation = await getCommunicationAutomationStore().createAutomationRule(
        req.security!,
        req.params.propertyId,
        req.body || {},
      );
      await recordPersistentAudit(req, "communication_automation_created", "communication_automation", automation.id, {
        propertyId: automation.propertyId,
        eventType: automation.eventType,
        channel: automation.channel,
      });
      res.status(201).json({ automation });
    }),
  );

  app.patch(
    "/api/properties/:propertyId/communications/automations/:ruleId",
    requireDbPropertyAccess,
    requireDbPermission("settings:write"),
    asyncRoute(async (req, res) => {
      const automation = await getCommunicationAutomationStore().updateAutomationRule(
        req.security!,
        req.params.propertyId,
        req.params.ruleId,
        req.body || {},
      );
      await recordPersistentAudit(req, "communication_automation_updated", "communication_automation", automation.id, {
        propertyId: automation.propertyId,
        eventType: automation.eventType,
        channel: automation.channel,
      });
      res.json({ automation });
    }),
  );

  app.delete(
    "/api/properties/:propertyId/communications/automations/:ruleId",
    requireDbPropertyAccess,
    requireDbPermission("settings:write"),
    asyncRoute(async (req, res) => {
      const result = await getCommunicationAutomationStore().deleteAutomationRule(
        req.security!,
        req.params.propertyId,
        req.params.ruleId,
      );
      await recordPersistentAudit(req, "communication_automation_deleted", "communication_automation", result.id, {
        propertyId: req.params.propertyId,
      });
      res.json(result);
    }),
  );

  app.get(
    "/api/properties/:propertyId/communications/automation-status",
    requireDbPropertyAccess,
    requireDbPermission("settings:read"),
    asyncRoute(async (req, res) => {
      const [propertyStatus, workerStatus] = await Promise.all([
        getCommunicationAutomationStore().getAutomationStatus(req.security!, req.params.propertyId),
        communicationAutomationWorker.getStatus(),
      ]);
      const canSeeTechnicalDrainResult = req.security?.securityRole === "SUPER_ADMIN_ROOMIX";
      res.json({
        status: {
          ...propertyStatus,
          workerEnabled: workerStatus.enabled,
          intervalMs: workerStatus.intervalMs,
          batchSize: workerStatus.batchSize,
          lookaheadHours: workerStatus.lookaheadHours,
          lastDrainResult: canSeeTechnicalDrainResult
            ? safeCommunicationDrainSummary(lastCommunicationAutomationDrainSummary || workerStatus.lastRunSummary)
            : null,
        },
      });
    }),
  );

  app.get(
    "/api/properties/:propertyId/communications/outbox",
    requireDbPropertyAccess,
    requireDbPermission("settings:read"),
    asyncRoute(async (req, res) => {
      const limit = Number(req.query.limit || 50);
      const outbox = await getCommunicationAutomationStore().listOutbox(
        req.security!,
        req.params.propertyId,
        Number.isFinite(limit) ? limit : 50,
      );
      res.json({ outbox });
    }),
  );

  app.get(
    "/api/properties/:propertyId/communications/notifications",
    requireDbPropertyAccess,
    requireDbPermission("reservations:read"),
    asyncRoute(async (req, res) => {
      const limit = Number(req.query.limit || 50);
      const [notifications, preference] = await Promise.all([
        getCommunicationAutomationStore().listNotifications(
          req.security!,
          req.params.propertyId,
          Number.isFinite(limit) ? limit : 50,
        ),
        getCommunicationAutomationStore().getNotificationPreference(req.security!, req.params.propertyId),
      ]);
      res.json({ notifications, preference });
    }),
  );

  app.get(
    "/api/properties/:propertyId/communications/notification-preferences",
    requireDbPropertyAccess,
    requireDbPermission("reservations:read"),
    asyncRoute(async (req, res) => {
      const preference = await getCommunicationAutomationStore().getNotificationPreference(
        req.security!,
        req.params.propertyId,
      );
      res.json({ preference });
    }),
  );

  app.patch(
    "/api/properties/:propertyId/communications/notification-preferences",
    requireDbPropertyAccess,
    requireDbPermission("reservations:read"),
    asyncRoute(async (req, res) => {
      const preference = await getCommunicationAutomationStore().updateNotificationPreference(
        req.security!,
        req.params.propertyId,
        req.body?.soundEnabled !== false,
      );
      await recordPersistentAudit(req, "communication_notification_preference_updated", "communication_notification_preference", req.security!.actorUserId, {
        propertyId: req.params.propertyId,
        soundEnabled: preference.soundEnabled,
      });
      res.json({ preference });
    }),
  );

  app.post(
    "/api/platform/communication-automations/drain",
    requireSuperadmin("communication_automations_drain"),
    asyncRoute(async (req, res) => {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const summary = await getCommunicationAutomationStore().drainScheduledEvents(req.security!, {
        batchSize: Number(body.batchSize || body.batch_size || undefined),
        lookaheadHours: Number(body.lookaheadHours || body.lookahead_hours || undefined),
        triggeredBy: "api",
      });
      lastCommunicationAutomationDrainSummary = summary;
      await recordPersistentAudit(req, "communication_automations_drain", "communication_scheduler", summary.finishedAt, {
        scanned: summary.scanned,
        eligible: summary.eligible,
        emitted: summary.emitted,
        duplicates: summary.duplicates,
        failed: summary.failed,
        notificationsCreated: summary.notificationsCreated,
        outboxCreated: summary.outboxCreated,
        emailDelivery: {
          scanned: summary.emailDelivery.scanned,
          attempted: summary.emailDelivery.attempted,
          sent: summary.emailDelivery.sent,
          failed: summary.emailDelivery.failed,
          skipped: summary.emailDelivery.skipped,
          realSendEnabled: summary.emailDelivery.realSendEnabled,
          provider: summary.emailDelivery.provider,
        },
      });
      recordAuditEvent(req, "communication_automations_drain", "communication_scheduler", summary.finishedAt, {
        emitted: summary.emitted,
        failed: summary.failed,
      });
      res.json({ summary });
    }),
  );

  app.post(
    "/api/properties/:propertyId/reservations/:reservationId/confirm-manual-payment",
    requireDbPropertyAccess,
    requireDbPermission("reservations:write"),
    asyncRoute(async (req, res) => {
      if (!canManageManualPayments(req.security)) {
        await recordPersistentAudit(req, "reservation_manual_payment_confirm_denied", "reservation", req.params.reservationId, {
          propertyId: req.params.propertyId,
          reason: "role_not_allowed",
        });
        recordAuditEvent(req, "reservation_manual_payment_confirm_denied", "reservation", req.params.reservationId, {
          propertyId: req.params.propertyId,
          reason: "role_not_allowed",
        });
        sendError(res, 403, "FORBIDDEN");
        return;
      }
      try {
        const reservation = await getGuestReservationStore().confirmManualPayment(
          req.security!,
          req.params.propertyId,
          req.params.reservationId,
          req.body || {},
          req.security!.actorUserId,
        );
        await recordPersistentAudit(req, "reservation_manual_payment_confirmed", "reservation", reservation.id, {
          propertyId: reservation.propertyId,
          paymentStatus: reservation.paymentStatus,
          paymentConfirmedByUserId: reservation.paymentConfirmedByUserId,
          manualPaymentMethod: reservation.manualPaymentMethod,
        });
        recordAuditEvent(req, "reservation_manual_payment_confirmed", "reservation", reservation.id, {
          propertyId: reservation.propertyId,
        });
        await emitReservationCommunicationEvent(req, "reservation.payment_confirmed", reservation.id, {
          source: reservation.source,
          paymentStatus: reservation.paymentStatus,
        });
        if (reservation.status === "confirmed") {
          await emitReservationCommunicationEvent(req, "reservation.confirmed", reservation.id, {
            source: reservation.source,
          });
        }
        res.json({ reservation });
      } catch (error) {
        if (error instanceof SecurityError) {
          await recordPersistentAudit(req, "reservation_manual_payment_confirm_blocked", "reservation", req.params.reservationId, {
            propertyId: req.params.propertyId,
            code: error.code,
            status: error.status,
          });
          recordAuditEvent(req, "reservation_manual_payment_confirm_blocked", "reservation", error.code, {
            propertyId: req.params.propertyId,
          });
        }
        throw error;
      }
    }),
  );

  app.post(
    "/api/properties/:propertyId/reservations/:reservationId/expire-payment",
    requireDbPropertyAccess,
    requireDbPermission("reservations:write"),
    asyncRoute(async (req, res) => {
      if (!canManageManualPayments(req.security)) {
        await recordPersistentAudit(req, "reservation_payment_expire_denied", "reservation", req.params.reservationId, {
          propertyId: req.params.propertyId,
          reason: "role_not_allowed",
        });
        recordAuditEvent(req, "reservation_payment_expire_denied", "reservation", req.params.reservationId, {
          propertyId: req.params.propertyId,
          reason: "role_not_allowed",
        });
        sendError(res, 403, "FORBIDDEN");
        return;
      }
      try {
        const reservation = await getGuestReservationStore().expireManualPaymentReservation(
          req.security!,
          req.params.propertyId,
          req.params.reservationId,
          req.security!.actorUserId,
        );
        await recordPersistentAudit(req, "reservation_payment_expired", "reservation", reservation.id, {
          propertyId: reservation.propertyId,
          paymentStatus: reservation.paymentStatus,
          cancellationReason: reservation.cancellationReason,
          event: "reservation_cancelled_payment_timeout",
        });
        recordAuditEvent(req, "reservation_payment_expired", "reservation", reservation.id, {
          propertyId: reservation.propertyId,
        });
        await emitReservationCommunicationEvent(req, "reservation.payment_timeout", reservation.id, {
          source: reservation.source,
          paymentStatus: reservation.paymentStatus,
          cancellationReason: reservation.cancellationReason,
        });
        if (reservation.status === "cancelled") {
          await emitReservationCommunicationEvent(req, "reservation.cancelled", reservation.id, {
            source: reservation.source,
            cancellationReason: reservation.cancellationReason,
          });
        }
        res.json({ reservation });
      } catch (error) {
        if (error instanceof SecurityError) {
          await recordPersistentAudit(req, "reservation_payment_expire_blocked", "reservation", req.params.reservationId, {
            propertyId: req.params.propertyId,
            code: error.code,
            status: error.status,
          });
          recordAuditEvent(req, "reservation_payment_expire_blocked", "reservation", error.code, {
            propertyId: req.params.propertyId,
          });
        }
        throw error;
      }
    }),
  );

  app.get(
    "/api/properties/:propertyId/reservations/:reservationId",
    requireDbPropertyAccess,
    requireDbPermission("reservations:read"),
    asyncRoute(async (req, res) => {
      const reservation = await getGuestReservationStore().getReservation(
        req.security!,
        req.params.propertyId,
        req.params.reservationId,
      );
      res.json({ reservation });
    }),
  );

  app.post(
    "/api/properties/:propertyId/reservations/:reservationId/fnrh/queue",
    requireDbPropertyAccess,
    requireDbAnyPermission(["reservations:write", "compliance:write"]),
    asyncRoute(async (req, res) => {
      const result = await getFnrhStore().queueFNRHSubmission(
        req.security!,
        req.params.propertyId,
        req.params.reservationId,
        req.security!.actorUserId,
      );
      await recordPersistentAudit(req, "fnrh_submission_queued", "fnrh_reservation_status", result.statusRecord.id, {
        propertyId: req.params.propertyId,
        reservationId: req.params.reservationId,
        status: result.statusRecord.status,
        queued: result.queued,
        dryRun: true,
      });
      recordAuditEvent(req, "fnrh_submission_queued", "fnrh_reservation_status", result.statusRecord.id, {
        propertyId: req.params.propertyId,
        reservationId: req.params.reservationId,
        queued: result.queued,
      });
      res.json({ result });
    }),
  );

  app.post(
    "/api/properties/:propertyId/reservations/:reservationId/fnrh/retry",
    requireDbPropertyAccess,
    requireDbAnyPermission(["reservations:write", "compliance:write"]),
    asyncRoute(async (req, res) => {
      const result = await getFnrhStore().retryFNRHSubmission(
        req.security!,
        req.params.propertyId,
        req.params.reservationId,
        req.security!.actorUserId,
      );
      await recordPersistentAudit(req, "fnrh_submission_retry", "fnrh_reservation_status", result.statusRecord.id, {
        propertyId: req.params.propertyId,
        reservationId: req.params.reservationId,
        status: result.statusRecord.status,
        queued: result.queued,
        dryRun: true,
      });
      recordAuditEvent(req, "fnrh_submission_retry", "fnrh_reservation_status", result.statusRecord.id, {
        propertyId: req.params.propertyId,
        reservationId: req.params.reservationId,
        queued: result.queued,
      });
      res.json({ result });
    }),
  );

  app.patch(
    "/api/properties/:propertyId/reservations/:reservationId",
    requireDbPropertyAccess,
    requireDbPermission("reservations:write"),
    asyncRoute(async (req, res) => {
      try {
        const previousReservation = await getGuestReservationStore().getReservation(
          req.security!,
          req.params.propertyId,
          req.params.reservationId,
        );
        const reservation = await getGuestReservationStore().updateReservation(
          req.security!,
          req.params.propertyId,
          req.params.reservationId,
          req.body || {},
        );
        const isRoomixDirectReservation = ["roomix_direct", "rooms_direct"].includes(
          String(reservation.source || previousReservation.source || "").toLowerCase(),
        );
        const becameCancelled = previousReservation.status !== "cancelled" && reservation.status === "cancelled";
        if (isRoomixDirectReservation && becameCancelled) {
          const propertyContext = getScopedPropertyContext(req.security!, req.params.propertyId);
          await directChannelOutbox
            .addEvent({
              tenantId: propertyContext.tenantId,
              workspaceId: propertyContext.workspaceId,
              propertyId: propertyContext.propertyId,
              externalPropertyId: propertyContext.externalPropertyId,
              eventType: "reservation.cancelled",
              eventId: `evt_${reservation.id}_cancelled`,
              idempotencyKey: `${propertyContext.propertyId}:reservation.cancelled:${reservation.id}:${reservation.checkInDate}:${reservation.checkOutDate}`,
              payload: {
                eventType: "reservation.cancelled",
                externalReservationId: reservation.id,
                reservationId: reservation.id,
                externalPropertyId: propertyContext.externalPropertyId,
                externalUnitId: reservation.roomId,
                roomId: reservation.roomId,
                roomTypeId: reservation.roomTypeId,
                checkIn: reservation.checkInDate,
                checkOut: reservation.checkOutDate,
                guestCount: reservation.adults + reservation.children,
                status: "CANCELLED",
                totalAmount: reservation.totalAmount,
                currency: "BRL",
                source: "roomix_direct",
                occurredAt: new Date().toISOString(),
                metadata: {
                  domainEvents: ["reservation.cancelled", "availability.released"],
                  cancellationReason: reservation.cancellationReason,
                },
              },
            })
            .catch((error) => {
              console.error("[OUTBOX] cancellation delivery failed without blocking reservation update:", error?.message || error);
            });
          await directChannelOutbox
            .addEvent({
              tenantId: propertyContext.tenantId,
              workspaceId: propertyContext.workspaceId,
              propertyId: propertyContext.propertyId,
              externalPropertyId: propertyContext.externalPropertyId,
              eventType: "availability.released",
              eventId: `evt_${reservation.id}_availability_released`,
              idempotencyKey: `${propertyContext.propertyId}:availability.released:${reservation.id}:${reservation.checkInDate}:${reservation.checkOutDate}`,
              payload: {
                eventType: "availability.released",
                externalReservationId: reservation.id,
                reservationId: reservation.id,
                externalPropertyId: propertyContext.externalPropertyId,
                externalUnitId: reservation.roomId,
                roomId: reservation.roomId,
                roomTypeId: reservation.roomTypeId,
                checkIn: reservation.checkInDate,
                checkOut: reservation.checkOutDate,
                guestCount: reservation.adults + reservation.children,
                status: "CANCELLED",
                totalAmount: reservation.totalAmount,
                currency: "BRL",
                source: "roomix_direct",
                occurredAt: new Date().toISOString(),
                metadata: {
                  domainEvents: ["reservation.cancelled", "availability.released"],
                  cancellationReason: reservation.cancellationReason,
                },
              },
            })
            .catch((error) => {
              console.error("[OUTBOX] availability release delivery failed without blocking reservation update:", error?.message || error);
            });
        }
        await recordPersistentAudit(req, "reservation_updated", "reservation", reservation.id, {
          changedFields: Object.keys(req.body || {}).filter((key) => !/password|token|secret|document/i.test(key)),
          propertyId: reservation.propertyId,
          roomId: reservation.roomId,
          checkInDate: reservation.checkInDate,
          checkOutDate: reservation.checkOutDate,
          status: reservation.status,
        });
        recordAuditEvent(req, "reservation_updated", "reservation", reservation.id, {
          propertyId: reservation.propertyId,
        });
        if (previousReservation.status !== reservation.status) {
          const statusEventByStatus: Partial<Record<string, CommunicationEventType>> = {
            confirmed: "reservation.confirmed",
            checked_in: "reservation.checked_in",
            in_stay: "reservation.checked_in",
            checked_out: "reservation.checked_out",
            cancelled: "reservation.cancelled",
            no_show: "reservation.no_show",
          };
          const statusEvent = statusEventByStatus[reservation.status];
          if (statusEvent) {
            await emitReservationCommunicationEvent(req, statusEvent, reservation.id, {
              source: reservation.source,
              previousStatus: previousReservation.status,
              status: reservation.status,
            });
          }
        }
        if (previousReservation.paymentStatus !== reservation.paymentStatus) {
          if (["pending", "manual_pending"].includes(reservation.paymentStatus)) {
            await emitReservationCommunicationEvent(req, "reservation.payment_pending", reservation.id, {
              source: reservation.source,
              paymentStatus: reservation.paymentStatus,
            });
          }
          if (reservation.paymentStatus === "paid") {
            await emitReservationCommunicationEvent(req, "reservation.payment_confirmed", reservation.id, {
              source: reservation.source,
              paymentStatus: reservation.paymentStatus,
            });
          }
          if (reservation.paymentStatus === "expired") {
            await emitReservationCommunicationEvent(req, "reservation.payment_timeout", reservation.id, {
              source: reservation.source,
              paymentStatus: reservation.paymentStatus,
            });
          }
        }
        let fnrhStatus = null;
        const requestBody = req.body && typeof req.body === "object" && !Array.isArray(req.body)
          ? req.body as Record<string, unknown>
          : {};
        const operationalAction = String(requestBody.operationalAction || requestBody.operational_action || "");
        const shouldEvaluateFnrh =
          ["checked_in", "in_stay"].includes(reservation.status) &&
          (previousReservation.status !== reservation.status || operationalAction === "check_in");
        if (shouldEvaluateFnrh) {
          try {
            const fnrhResult = await getFnrhStore().evaluateReservationFNRHReadiness(
              req.security!,
              req.params.propertyId,
              reservation.id,
              req.security!.actorUserId,
            );
            fnrhStatus = fnrhResult.statusRecord;
            await recordPersistentAudit(req, "fnrh_readiness_evaluated", "reservation", reservation.id, {
              propertyId: req.params.propertyId,
              status: fnrhResult.statusRecord.status,
              missingFields: fnrhResult.missingFields,
              dryRun: true,
            });
          } catch (fnrhError) {
            await recordPersistentAudit(req, "fnrh_readiness_evaluation_skipped", "reservation", reservation.id, {
              propertyId: req.params.propertyId,
              reason: fnrhError instanceof Error ? fnrhError.message : "unknown",
            });
            if (process.env.NODE_ENV !== "test") {
              console.warn("[FNRH_READINESS_SKIPPED]", fnrhError instanceof Error ? fnrhError.message : "unknown");
            }
          }
        }
        res.json({ reservation, fnrhStatus });
      } catch (error) {
        if (
          error instanceof SecurityError &&
          [
            "RESERVATION_DATE_CONFLICT",
            "ROOM_UNAVAILABLE",
            "ROOM_TYPE_MISMATCH",
            "RESERVATION_CHECKIN_DUPLICATE",
            "RESERVATION_PAYMENT_DUPLICATE",
          ].includes(error.code)
        ) {
          const action =
            error.code === "RESERVATION_CHECKIN_DUPLICATE"
              ? "reservation_checkin_duplicate_blocked"
              : error.code === "RESERVATION_PAYMENT_DUPLICATE"
                ? "reservation_payment_duplicate_blocked"
                : "reservation_update_blocked";
          await recordPersistentAudit(req, action, "reservation", req.params.reservationId, {
            code: error.code,
            status: error.status,
            propertyId: req.params.propertyId,
          });
          recordAuditEvent(req, action, "reservation", error.code, {
            propertyId: req.params.propertyId,
          });
        }
        throw error;
      }
    }),
  );

  app.delete(
    "/api/properties/:propertyId/reservations/:reservationId",
    requireDbPropertyAccess,
    requireDbPermission("reservations:delete"),
    asyncRoute(async (req, res) => {
      const previousReservation = await getGuestReservationStore().getReservation(
        req.security!,
        req.params.propertyId,
        req.params.reservationId,
      );
      await emitReservationCommunicationEvent(req, "reservation.cancelled", previousReservation.id, {
        source: previousReservation.source,
        cancellationReason: "reservation_deleted",
      });
      const result = await getGuestReservationStore().deleteReservation(
        req.security!,
        req.params.propertyId,
        req.params.reservationId,
      );
      if (["roomix_direct", "rooms_direct"].includes(String(previousReservation.source || "").toLowerCase())) {
        const propertyContext = getScopedPropertyContext(req.security!, req.params.propertyId);
        await directChannelOutbox
          .addEvent({
            tenantId: propertyContext.tenantId,
            workspaceId: propertyContext.workspaceId,
            propertyId: propertyContext.propertyId,
            externalPropertyId: propertyContext.externalPropertyId,
            eventType: "reservation.cancelled",
            eventId: `evt_${previousReservation.id}_deleted_cancelled`,
            idempotencyKey: `${propertyContext.propertyId}:reservation.cancelled:${previousReservation.id}:${previousReservation.checkInDate}:${previousReservation.checkOutDate}`,
            payload: {
              eventType: "reservation.cancelled",
              externalReservationId: previousReservation.id,
              reservationId: previousReservation.id,
              externalPropertyId: propertyContext.externalPropertyId,
              externalUnitId: previousReservation.roomId,
              roomId: previousReservation.roomId,
              roomTypeId: previousReservation.roomTypeId,
              checkIn: previousReservation.checkInDate,
              checkOut: previousReservation.checkOutDate,
              guestCount: previousReservation.adults + previousReservation.children,
              status: "CANCELLED",
              totalAmount: previousReservation.totalAmount,
              currency: "BRL",
              source: "roomix_direct",
              occurredAt: new Date().toISOString(),
              metadata: {
                domainEvents: ["reservation.cancelled", "availability.released"],
                cancellationReason: "reservation_deleted",
              },
            },
          })
          .catch((error) => {
            console.error("[OUTBOX] delete cancellation delivery failed without blocking reservation deletion:", error?.message || error);
          });
        await directChannelOutbox
          .addEvent({
            tenantId: propertyContext.tenantId,
            workspaceId: propertyContext.workspaceId,
            propertyId: propertyContext.propertyId,
            externalPropertyId: propertyContext.externalPropertyId,
            eventType: "availability.released",
            eventId: `evt_${previousReservation.id}_deleted_availability_released`,
            idempotencyKey: `${propertyContext.propertyId}:availability.released:${previousReservation.id}:${previousReservation.checkInDate}:${previousReservation.checkOutDate}`,
            payload: {
              eventType: "availability.released",
              externalReservationId: previousReservation.id,
              reservationId: previousReservation.id,
              externalPropertyId: propertyContext.externalPropertyId,
              externalUnitId: previousReservation.roomId,
              roomId: previousReservation.roomId,
              roomTypeId: previousReservation.roomTypeId,
              checkIn: previousReservation.checkInDate,
              checkOut: previousReservation.checkOutDate,
              guestCount: previousReservation.adults + previousReservation.children,
              status: "CANCELLED",
              totalAmount: previousReservation.totalAmount,
              currency: "BRL",
              source: "roomix_direct",
              occurredAt: new Date().toISOString(),
              metadata: {
                domainEvents: ["reservation.cancelled", "availability.released"],
                cancellationReason: "reservation_deleted",
              },
            },
          })
          .catch((error) => {
            console.error("[OUTBOX] delete availability release failed without blocking reservation deletion:", error?.message || error);
          });
      }
      await recordPersistentAudit(req, "reservation_deleted", "reservation", result.id, {
        propertyId: req.params.propertyId,
      });
      recordAuditEvent(req, "reservation_deleted", "reservation", result.id, {
        propertyId: req.params.propertyId,
      });
      res.json(result);
    }),
  );

  app.get(
    "/api/properties/:propertyId/housekeeping/tasks",
    requireDbPropertyAccess,
    requireDbPermission("housekeeping:read"),
    asyncRoute(async (req, res) => {
      const tasks = await getHousekeepingStore().listTasks(req.security!, req.params.propertyId);
      await recordPersistentAudit(req, "housekeeping_tasks_read", "housekeeping_task", undefined, {
        propertyId: req.params.propertyId,
        count: tasks.length,
      });
      res.json({ tasks });
    }),
  );

  app.post(
    "/api/properties/:propertyId/housekeeping/tasks",
    requireDbPropertyAccess,
    requireDbPermission("housekeeping:write"),
    asyncRoute(async (req, res) => {
      const result = await getHousekeepingStore().createTask(
        req.security!,
        req.params.propertyId,
        req.body || {},
      );
      await recordPersistentAudit(
        req,
        result.reused ? "housekeeping_task_reused" : "housekeeping_task_created",
        "housekeeping_task",
        result.task.id,
        {
          propertyId: result.task.propertyId,
          roomId: result.task.roomId,
          reservationId: result.task.reservationId,
          type: result.task.type,
          status: result.task.status,
          createdFrom: result.task.createdFrom,
        },
      );
      recordAuditEvent(
        req,
        result.reused ? "housekeeping_task_reused" : "housekeeping_task_created",
        "housekeeping_task",
        result.task.id,
        {
          propertyId: result.task.propertyId,
          roomId: result.task.roomId,
          reservationId: result.task.reservationId,
        },
      );
      await getCommunicationAutomationStore()
        .emitReservationEvent(req.security!, req.params.propertyId, {
          eventType: "room.cleaning_required",
          reservationId: result.task.reservationId,
          metadata: {
            roomId: result.task.roomId,
            taskId: result.task.id,
            reused: result.reused,
          },
        })
        .catch((error) => {
          if (process.env.NODE_ENV !== "test") {
            console.warn("[COMMUNICATION_EVENT_SKIPPED]", error instanceof Error ? error.message : "unknown");
          }
        });
      res.status(result.reused ? 200 : 201).json({ task: result.task, reused: result.reused });
    }),
  );

  app.patch(
    "/api/properties/:propertyId/housekeeping/tasks/:taskId",
    requireDbPropertyAccess,
    requireDbPermission("housekeeping:write"),
    asyncRoute(async (req, res) => {
      const task = await getHousekeepingStore().updateTask(
        req.security!,
        req.params.propertyId,
        req.params.taskId,
        req.body || {},
      );
      await recordPersistentAudit(req, "housekeeping_task_updated", "housekeeping_task", task.id, {
        propertyId: task.propertyId,
        roomId: task.roomId,
        reservationId: task.reservationId,
        status: task.status,
        changedFields: Object.keys(req.body || {}).filter((key) => !/password|token|secret/i.test(key)),
      });
      recordAuditEvent(req, "housekeeping_task_updated", "housekeeping_task", task.id, {
        propertyId: task.propertyId,
        roomId: task.roomId,
        status: task.status,
      });
      res.json({ task });
    }),
  );

  app.post(
    "/api/properties/:propertyId/housekeeping/tasks/:taskId/complete",
    requireDbPropertyAccess,
    requireDbPermission("housekeeping:write"),
    asyncRoute(async (req, res) => {
      const propertyId = req.params.propertyId;
      const currentTask = (await getHousekeepingStore().listTasks(req.security!, propertyId)).find(
        (task) => task.id === req.params.taskId,
      );
      if (!currentTask) {
        throw new SecurityError(404, "HOUSEKEEPING_TASK_NOT_FOUND");
      }
      const currentRoom = (await getInventoryStore().listRooms(req.security!, propertyId)).find(
        (room) => room.id === currentTask.roomId,
      );
      if (!currentRoom) {
        throw new SecurityError(404, "ROOM_NOT_FOUND");
      }
      const room = await getInventoryStore().updateRoom(req.security!, propertyId, currentRoom.id, {
        roomTypeId: currentRoom.roomTypeId,
        number: currentRoom.number,
        name: currentRoom.name,
        floor: currentRoom.floor,
        status: currentRoom.status,
        housekeepingStatus: "clean",
        maintenanceStatus: currentRoom.maintenanceStatus,
        isActive: currentRoom.isActive,
      });
      const task = await getHousekeepingStore().completeTask(
        req.security!,
        propertyId,
        req.params.taskId,
        req.security!.actorUserId,
      );
      await recordPersistentAudit(req, "housekeeping_task_completed", "housekeeping_task", task.id, {
        propertyId: task.propertyId,
        roomId: task.roomId,
        reservationId: task.reservationId,
        completedByUserId: req.security!.actorUserId,
      });
      recordAuditEvent(req, "housekeeping_task_completed", "housekeeping_task", task.id, {
        propertyId: task.propertyId,
        roomId: task.roomId,
      });
      await getCommunicationAutomationStore()
        .emitReservationEvent(req.security!, propertyId, {
          eventType: "room.cleaning_completed",
          reservationId: task.reservationId,
          metadata: {
            roomId: task.roomId,
            taskId: task.id,
            completedByUserId: req.security!.actorUserId,
          },
        })
        .catch((error) => {
          if (process.env.NODE_ENV !== "test") {
            console.warn("[COMMUNICATION_EVENT_SKIPPED]", error instanceof Error ? error.message : "unknown");
          }
        });
      res.json({ task, room });
    }),
  );

  const buildRatesResponseMeta = (req: express.Request) => ({
    propertyId: String(req.params.propertyId || req.security?.resolvedPropertyId || ""),
    tenantId: req.security!.tenantId,
    generatedAt: new Date().toISOString(),
    source: "real" as const,
  });

  const sendRatesScopedJson = (
    req: express.Request,
    res: express.Response,
    payload: Record<string, unknown>,
    status = 200,
  ) => {
    res.status(status).json({ ...payload, meta: buildRatesResponseMeta(req) });
  };

  app.get(
    "/api/properties/:propertyId/rate-templates",
    requireDbPropertyAccess,
    requireDbPermission("rates:read"),
    asyncRoute(async (req, res) => {
      await recordSuperadminRateAccess(req, "rate_template");
      const rateTemplates = await getRatesStore().listRateTemplates(req.security!, req.params.propertyId);
      sendRatesScopedJson(req, res, { rateTemplates });
    }),
  );

  app.post(
    "/api/properties/:propertyId/rate-templates",
    requireDbPropertyAccess,
    requireDbPermission("rates:write"),
    asyncRoute(async (req, res) => {
      const rateTemplate = await getRatesStore().createRateTemplate(req.security!, req.params.propertyId, req.body || {});
      await recordRateAudit(req, "rate_template_created", "rate_template", rateTemplate.id, {
        name: rateTemplate.name,
      });
      sendRatesScopedJson(req, res, { rateTemplate }, 201);
    }),
  );

  app.patch(
    "/api/properties/:propertyId/rate-templates/:templateId",
    requireDbPropertyAccess,
    requireDbPermission("rates:write"),
    asyncRoute(async (req, res) => {
      const rateTemplate = await getRatesStore().updateRateTemplate(
        req.security!,
        req.params.propertyId,
        req.params.templateId,
        req.body || {},
      );
      await recordRateAudit(req, "rate_template_updated", "rate_template", rateTemplate.id, {
        changedFields: Object.keys(req.body || {}),
      });
      sendRatesScopedJson(req, res, { rateTemplate });
    }),
  );

  app.delete(
    "/api/properties/:propertyId/rate-templates/:templateId",
    requireDbPropertyAccess,
    requireDbPermission("rates:delete"),
    asyncRoute(async (req, res) => {
      const result = await getRatesStore().deleteRateTemplate(req.security!, req.params.propertyId, req.params.templateId);
      await recordRateAudit(req, "rate_template_deleted", "rate_template", result.id);
      sendRatesScopedJson(req, res, result);
    }),
  );

  app.get(
    "/api/properties/:propertyId/seasons",
    requireDbPropertyAccess,
    requireDbPermission("rates:read"),
    asyncRoute(async (req, res) => {
      await recordSuperadminRateAccess(req, "season");
      const seasons = await getRatesStore().listSeasons(req.security!, req.params.propertyId);
      sendRatesScopedJson(req, res, { seasons });
    }),
  );

  app.post(
    "/api/properties/:propertyId/seasons",
    requireDbPropertyAccess,
    requireDbPermission("rates:write"),
    asyncRoute(async (req, res) => {
      const season = await getRatesStore().createSeason(req.security!, req.params.propertyId, req.body || {});
      await recordRateAudit(req, "season_created", "season", season.id, {
        startDate: season.startDate,
        endDate: season.endDate,
        rateTemplateId: season.rateTemplateId,
      });
      sendRatesScopedJson(req, res, { season }, 201);
    }),
  );

  app.patch(
    "/api/properties/:propertyId/seasons/:seasonId",
    requireDbPropertyAccess,
    requireDbPermission("rates:write"),
    asyncRoute(async (req, res) => {
      const season = await getRatesStore().updateSeason(
        req.security!,
        req.params.propertyId,
        req.params.seasonId,
        req.body || {},
      );
      await recordRateAudit(req, "season_updated", "season", season.id, {
        changedFields: Object.keys(req.body || {}),
      });
      sendRatesScopedJson(req, res, { season });
    }),
  );

  app.delete(
    "/api/properties/:propertyId/seasons/:seasonId",
    requireDbPropertyAccess,
    requireDbPermission("rates:delete"),
    asyncRoute(async (req, res) => {
      const result = await getRatesStore().deleteSeason(req.security!, req.params.propertyId, req.params.seasonId);
      await recordRateAudit(req, "season_deleted", "season", result.id);
      sendRatesScopedJson(req, res, result);
    }),
  );

  app.get(
    "/api/properties/:propertyId/rate-restrictions",
    requireDbPropertyAccess,
    requireDbPermission("rates:read"),
    asyncRoute(async (req, res) => {
      await recordSuperadminRateAccess(req, "rate_restriction");
      const rateRestrictions = await getRatesStore().listRateRestrictions(req.security!, req.params.propertyId);
      sendRatesScopedJson(req, res, { rateRestrictions });
    }),
  );

  app.post(
    "/api/properties/:propertyId/rate-restrictions",
    requireDbPropertyAccess,
    requireDbPermission("rates:write"),
    asyncRoute(async (req, res) => {
      const rateRestriction = await getRatesStore().createRateRestriction(req.security!, req.params.propertyId, req.body || {});
      await recordRateAudit(req, "rate_restriction_created", "rate_restriction", rateRestriction.id, {
        startDate: rateRestriction.startDate,
        endDate: rateRestriction.endDate,
        minNights: rateRestriction.minNights,
      });
      sendRatesScopedJson(req, res, { rateRestriction }, 201);
    }),
  );

  app.patch(
    "/api/properties/:propertyId/rate-restrictions/:restrictionId",
    requireDbPropertyAccess,
    requireDbPermission("rates:write"),
    asyncRoute(async (req, res) => {
      const rateRestriction = await getRatesStore().updateRateRestriction(
        req.security!,
        req.params.propertyId,
        req.params.restrictionId,
        req.body || {},
      );
      await recordRateAudit(req, "rate_restriction_updated", "rate_restriction", rateRestriction.id, {
        changedFields: Object.keys(req.body || {}),
      });
      sendRatesScopedJson(req, res, { rateRestriction });
    }),
  );

  app.delete(
    "/api/properties/:propertyId/rate-restrictions/:restrictionId",
    requireDbPropertyAccess,
    requireDbPermission("rates:delete"),
    asyncRoute(async (req, res) => {
      const result = await getRatesStore().deleteRateRestriction(
        req.security!,
        req.params.propertyId,
        req.params.restrictionId,
      );
      await recordRateAudit(req, "rate_restriction_deleted", "rate_restriction", result.id);
      sendRatesScopedJson(req, res, result);
    }),
  );

  app.get(
    "/api/properties/:propertyId/rate-exceptions",
    requireDbPropertyAccess,
    requireDbPermission("rates:read"),
    asyncRoute(async (req, res) => {
      await recordSuperadminRateAccess(req, "rate_exception");
      const rateExceptions = await getRatesStore().listRateExceptions(req.security!, req.params.propertyId);
      sendRatesScopedJson(req, res, { rateExceptions });
    }),
  );

  app.post(
    "/api/properties/:propertyId/rate-exceptions",
    requireDbPropertyAccess,
    requireDbPermission("rates:write"),
    asyncRoute(async (req, res) => {
      const rateException = await getRatesStore().createRateException(req.security!, req.params.propertyId, req.body || {});
      await recordRateAudit(req, "rate_exception_created", "rate_exception", rateException.id, {
        date: rateException.date,
        scopeType: rateException.scopeType,
      });
      sendRatesScopedJson(req, res, { rateException }, 201);
    }),
  );

  app.patch(
    "/api/properties/:propertyId/rate-exceptions/:exceptionId",
    requireDbPropertyAccess,
    requireDbPermission("rates:write"),
    asyncRoute(async (req, res) => {
      const rateException = await getRatesStore().updateRateException(
        req.security!,
        req.params.propertyId,
        req.params.exceptionId,
        req.body || {},
      );
      await recordRateAudit(req, "rate_exception_updated", "rate_exception", rateException.id, {
        changedFields: Object.keys(req.body || {}),
      });
      sendRatesScopedJson(req, res, { rateException });
    }),
  );

  app.delete(
    "/api/properties/:propertyId/rate-exceptions/:exceptionId",
    requireDbPropertyAccess,
    requireDbPermission("rates:delete"),
    asyncRoute(async (req, res) => {
      const result = await getRatesStore().deleteRateException(req.security!, req.params.propertyId, req.params.exceptionId);
      await recordRateAudit(req, "rate_exception_deleted", "rate_exception", result.id);
      sendRatesScopedJson(req, res, result);
    }),
  );

  app.get(
    "/api/properties/:propertyId/rate-calendar",
    requireDbPropertyAccess,
    requireDbPermission("rates:read"),
    asyncRoute(async (req, res) => {
      await recordSuperadminRateAccess(req, "rate_calendar");
      const cells = await getRatesStore().getRateCalendar(req.security!, req.params.propertyId, {
        startDate: String(req.query.startDate || ""),
        endDate: String(req.query.endDate || ""),
        scopeType: typeof req.query.scopeType === "string" ? (req.query.scopeType as never) : undefined,
        roomTypeIds:
          typeof req.query.roomTypeIds === "string"
            ? req.query.roomTypeIds.split(",").filter(Boolean)
            : undefined,
        roomIds:
          typeof req.query.roomIds === "string"
            ? req.query.roomIds.split(",").filter(Boolean)
            : undefined,
      });
      sendRatesScopedJson(req, res, { cells });
    }),
  );

  app.post(
    "/api/properties/:propertyId/rate-preview",
    requireDbPropertyAccess,
    requireDbPermission("rates:apply"),
    asyncRoute(async (req, res) => {
      const preview = await getRatesStore().generateRatePreview(req.security!, req.params.propertyId, req.body || {});
      await recordRateAudit(req, "rate_preview_generated", "rate_preview", preview.id, {
        actionType: preview.actionType,
        affectedDatesCount: preview.affectedDatesCount,
      });
      sendRatesScopedJson(req, res, { preview }, 201);
    }),
  );

  app.post(
    "/api/properties/:propertyId/rate-applications",
    requireDbPropertyAccess,
    requireDbPermission("rates:apply"),
    asyncRoute(async (req, res) => {
      const application = await getRatesStore().applyRate(req.security!, req.params.propertyId, req.body || {});
      await recordRateAudit(req, "rate_application_created", "rate_application", application.id, {
        startDate: application.startDate,
        endDate: application.endDate,
        sourceType: application.sourceType,
      });
      sendRatesScopedJson(req, res, { application }, 201);
    }),
  );

  app.post(
    "/api/properties/:propertyId/rate-copy-period",
    requireDbPropertyAccess,
    requireDbPermission("rates:apply"),
    asyncRoute(async (req, res) => {
      const application = await getRatesStore().copyRatePeriod(req.security!, req.params.propertyId, req.body || {});
      await recordRateAudit(req, "rate_period_copied", "rate_application", application?.id, {
        sourceStartDate: req.body?.sourceStartDate,
        targetStartDate: req.body?.targetStartDate,
      });
      sendRatesScopedJson(req, res, { application }, 201);
    }),
  );

  app.get(
    "/api/properties/:propertyId/rate-history",
    requireDbPropertyAccess,
    requireDbPermission("rates:history"),
    asyncRoute(async (req, res) => {
      await recordSuperadminRateAccess(req, "rate_history");
      const history = await getRatesStore().listRateChangeHistory(req.security!, req.params.propertyId);
      sendRatesScopedJson(req, res, { history });
    }),
  );

  app.get(
    "/api/properties/:propertyId/channel-summary",
    requireDbPropertyAccess,
    requireDbPermission("channel:read"),
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      const entitlement = await getAuthStore().getChannelManagerEntitlement(req.security!, propertyContext.propertyId);
      if (!entitlement.included && req.security!.securityRole !== "SUPER_ADMIN_ROOMIX") {
        recordAuditEvent(req, "channel_summary_plan_gate_read", "property", propertyContext.propertyId, {
          planCode: entitlement.planCode,
          source: entitlement.source,
        });
        res.json({
          propertyName: propertyContext.externalPropertyId,
          status: "not_included",
          readinessScore: 0,
          mappedUnitsCount: 0,
          totalUnitsCount: 0,
          activeChannels: 0,
          channelsInSetup: 0,
          blockedChannels: 0,
          lastSyncAt: "",
          lastHealthCheckAt: "",
          nextAction: "Upgrade necessario para ativar Channel Manager",
          alerts: [],
          entitlements: [],
          channels: [],
          mapping: [],
          mode: readChannelManagerMode(),
          planIncluded: false,
          planCode: entitlement.planCode,
          canRunPreflight: false,
          canTestConnection: false,
          canOpenAdvancedPanel: false,
          canRequestSetup: false,
        });
        return;
      }
      try {
        const summary = await channelManagerClient.getSummary(
          propertyContext.tenantId,
          propertyContext.workspaceId,
          propertyContext.externalPropertyId,
        );
        recordAuditEvent(req, "channel_summary_read", "property", propertyContext.propertyId);
        res.json({ ...summary, planIncluded: true, planCode: entitlement.planCode });
      } catch (error) {
        const code = getChannelManagerErrorCode(error);
        await recordPersistentAudit(req, "channel_summary_unavailable", "property", propertyContext.propertyId, {
          code,
          source: entitlement.source,
        });
        recordAuditEvent(req, "channel_summary_unavailable", "property", propertyContext.propertyId, {
          code,
          source: entitlement.source,
        });
        res.json(buildUnavailableChannelSummary(req, propertyContext, entitlement, error));
      }
    }),
  );

  app.get(
    "/api/properties/:propertyId/channel-manager/intakes",
    requireDbPropertyAccess,
    requireDbPermission("channel:read"),
    requireChannelManagerIncluded,
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      try {
        const intakes = await channelManagerClient.listConnectionIntakes(
          propertyContext.tenantId,
          propertyContext.workspaceId,
          propertyContext.externalPropertyId,
        );
        recordAuditEvent(req, "channel_connection_intakes_read", "property", propertyContext.propertyId);
        res.json({ intakes });
      } catch (error) {
        if (error instanceof SecurityError) {
          sendError(res, error.status, error.code);
          return;
        }
        const code = getChannelManagerErrorCode(error);
        await recordPersistentAudit(req, "channel_connection_intakes_unavailable", "property", propertyContext.propertyId, {
          code,
        });
        recordAuditEvent(req, "channel_connection_intakes_unavailable", "property", propertyContext.propertyId, {
          code,
        });
        res.json({
          intakes: [],
          unavailable: true,
          ...(req.security?.securityRole === "SUPER_ADMIN_ROOMIX" ? { diagnostic: { code } } : {}),
        });
      }
    }),
  );

  app.get(
    "/api/properties/:propertyId/channel-manager/outbox",
    requireDbPropertyAccess,
    requireDbPermission("channel:read"),
    requireSuperadmin("channel_manager_outbox_read"),
    asyncRoute(async (req, res) => {
      const limit = Math.max(1, Math.min(250, Number(req.query.limit || 100)));
      const events = await directChannelOutbox.listEventsForProperty(req.security!, req.params.propertyId, limit);
      await recordPersistentAudit(req, "channel_manager_outbox_read", "channel_manager_outbox", req.params.propertyId, {
        count: events.length,
      });
      recordAuditEvent(req, "channel_manager_outbox_read", "channel_manager_outbox", req.params.propertyId, {
        count: events.length,
      });
      res.json({
        events,
        stats: await directChannelOutbox.getStats(),
        worker: await channelManagerOutboxWorker.getStatus(),
      });
    }),
  );

  app.post(
    "/api/properties/:propertyId/channel-manager/outbox/:eventId/retry",
    requireDbPropertyAccess,
    requireDbPermission("channel:write"),
    requireSuperadmin("channel_manager_outbox_retry"),
    asyncRoute(async (req, res) => {
      const event = await directChannelOutbox.retryEventForProperty(
        req.security!,
        req.params.propertyId,
        req.params.eventId,
      );
      await recordPersistentAudit(req, "channel_manager_outbox_retry", "channel_manager_outbox", req.params.eventId, {
        propertyId: req.params.propertyId,
        status: event?.status,
      });
      recordAuditEvent(req, "channel_manager_outbox_retry", "channel_manager_outbox", req.params.eventId, {
        propertyId: req.params.propertyId,
        status: event?.status,
      });
      res.json({ event });
    }),
  );

  // ----------------------------------------------------------------------
  // Overbooking incidents
  //
  // Operator-visible record of conflicts that the backend
  // ensureNoReservationConflict (guestReservationRepository) rejected (409),
  // typically from an OTA channel delivering a reservation for a period
  // already held. The reservation itself was NOT created — these endpoints
  // only manage the audit/resolution record.
  //
  // Scope: every route goes through requireDbPropertyAccess (asserts the user
  // can see the property) and the repository filters all queries by
  // (tenant_id, property_id). Cross-property access returns 403 / 404.
  // ----------------------------------------------------------------------

  app.get(
    "/api/properties/:propertyId/overbooking/incidents",
    requireDbPropertyAccess,
    requireDbPermission("reservations:read"),
    asyncRoute(async (req, res) => {
      const status =
        req.query.status === "open" ||
        req.query.status === "resolved" ||
        req.query.status === "ignored"
          ? req.query.status
          : undefined;
      const sourceChannel =
        typeof req.query.sourceChannel === "string"
          ? (req.query.sourceChannel as OverbookingSourceChannel)
          : undefined;
      const roomId = typeof req.query.roomId === "string" ? req.query.roomId : undefined;
      const limit = Math.max(1, Math.min(500, Number(req.query.limit || 100)));
      const incidents = await getOverbookingIncidentStore().listOverbookingIncidents(
        req.security!,
        req.params.propertyId,
        { status, sourceChannel, roomId, limit },
      );
      const openCount = await getOverbookingIncidentStore().countOpenOverbookingIncidents(
        req.security!,
        req.params.propertyId,
      );
      recordAuditEvent(req, "overbooking_incidents_read", "overbooking_incident", req.params.propertyId, {
        count: incidents.length,
        openCount,
        status,
      });
      res.json({ propertyId: req.params.propertyId, incidents, openCount });
    }),
  );

  app.get(
    "/api/properties/:propertyId/overbooking/incidents/:incidentId",
    requireDbPropertyAccess,
    requireDbPermission("reservations:read"),
    asyncRoute(async (req, res) => {
      try {
        const incident = await getOverbookingIncidentStore().getOverbookingIncident(
          req.security!,
          req.params.propertyId,
          req.params.incidentId,
        );
        if (!incident) {
          sendError(res, 404, "OVERBOOKING_INCIDENT_NOT_FOUND");
          return;
        }
        res.json({ incident });
      } catch (error) {
        if (error instanceof SecurityError) {
          sendError(res, error.status, error.code);
          return;
        }
        throw error;
      }
    }),
  );

  app.post(
    "/api/properties/:propertyId/overbooking/incidents/:incidentId/resolve",
    requireDbPropertyAccess,
    requireDbPermission("reservations:write"),
    asyncRoute(async (req, res) => {
      try {
        const body = (req.body || {}) as { resolutionType?: string; notes?: string };
        const resolutionType = (body.resolutionType || "") as OverbookingResolutionType;
        const incident = await getOverbookingIncidentStore().resolveOverbookingIncident(
          req.security!,
          req.params.propertyId,
          req.params.incidentId,
          {
            resolutionType,
            notes: typeof body.notes === "string" ? body.notes : null,
            resolvedByUserId: req.security?.actorUserId || null,
          },
        );
        await recordPersistentAudit(
          req,
          "overbooking_incident_resolved",
          "overbooking_incident",
          incident.id,
          { resolutionType, propertyId: incident.propertyId },
        );
        recordAuditEvent(req, "overbooking_incident_resolved", "overbooking_incident", incident.id, {
          resolutionType,
          propertyId: incident.propertyId,
        });
        res.json({ incident });
      } catch (error) {
        if (error instanceof SecurityError) {
          sendError(res, error.status, error.code);
          return;
        }
        throw error;
      }
    }),
  );

  app.post(
    "/api/properties/:propertyId/overbooking/incidents/:incidentId/ignore",
    requireDbPropertyAccess,
    requireDbPermission("reservations:write"),
    asyncRoute(async (req, res) => {
      try {
        const body = (req.body || {}) as { notes?: string };
        const incident = await getOverbookingIncidentStore().ignoreOverbookingIncident(
          req.security!,
          req.params.propertyId,
          req.params.incidentId,
          {
            notes: typeof body.notes === "string" ? body.notes : null,
            resolvedByUserId: req.security?.actorUserId || null,
          },
        );
        await recordPersistentAudit(
          req,
          "overbooking_incident_ignored",
          "overbooking_incident",
          incident.id,
          { propertyId: incident.propertyId },
        );
        recordAuditEvent(req, "overbooking_incident_ignored", "overbooking_incident", incident.id, {
          propertyId: incident.propertyId,
        });
        res.json({ incident });
      } catch (error) {
        if (error instanceof SecurityError) {
          sendError(res, error.status, error.code);
          return;
        }
        throw error;
      }
    }),
  );

  // List rooms available to host the EXISTING reservation pointed to by the
  // incident. Filters by tenant + property + (no active conflicting
  // reservation other than the incident's existing reservation itself) for
  // the [checkInDate, checkOutDate) window. Frontend uses this to render the
  // "Realocar" picker. Backend remains source of truth — the actual
  // relocation step re-runs ensureNoReservationConflict so a race between
  // picker and another mutation still 409s.
  app.get(
    "/api/properties/:propertyId/overbooking/incidents/:incidentId/available-rooms",
    requireDbPropertyAccess,
    requireDbPermission("reservations:read"),
    asyncRoute(async (req, res) => {
      try {
        const result = await getOverbookingIncidentStore().listAvailableRoomsForIncident(
          req.security!,
          req.params.propertyId,
          req.params.incidentId,
        );
        res.json(result);
      } catch (error) {
        if (error instanceof SecurityError) {
          sendError(res, error.status, error.code);
          return;
        }
        throw error;
      }
    }),
  );

  // Relocate the EXISTING reservation pointed to by the incident to a new
  // room. The flow is:
  //   1. Validate the body has newRoomId.
  //   2. Look up the incident (scope-checked) — must reference an existing
  //      reservation we can move; otherwise 400.
  //   3. Call getGuestReservationStore().updateReservation({ roomId, bedId }).
  //      That call re-runs ensureNoReservationConflict; on 409 the
  //      relocation is aborted and the incident is left OPEN.
  //   4. On success: resolveOverbookingIncident with resolutionType=
  //      "relocated" + caller notes (truncated to 2000 chars by the store).
  // The incident is only marked resolved AFTER the reservation actually
  // moved. If step 3 fails, status stays "open" so the operator can retry.
  app.post(
    "/api/properties/:propertyId/overbooking/incidents/:incidentId/relocate",
    requireDbPropertyAccess,
    requireDbPermission("reservations:write"),
    asyncRoute(async (req, res) => {
      const body = (req.body || {}) as { newRoomId?: string; newBedId?: string | null; notes?: string };
      const newRoomId = String(body.newRoomId || "").trim();
      if (!newRoomId) {
        sendError(res, 400, "OVERBOOKING_RELOCATE_ROOM_REQUIRED");
        return;
      }
      try {
        const incident = await getOverbookingIncidentStore().getOverbookingIncident(
          req.security!,
          req.params.propertyId,
          req.params.incidentId,
        );
        if (!incident) {
          sendError(res, 404, "OVERBOOKING_INCIDENT_NOT_FOUND");
          return;
        }
        if (incident.status !== "open") {
          sendError(res, 409, "OVERBOOKING_INCIDENT_ALREADY_CLOSED");
          return;
        }
        if (!incident.existingReservationId) {
          sendError(res, 400, "OVERBOOKING_NO_RESERVATION_TO_RELOCATE");
          return;
        }
        const updated = await getGuestReservationStore().updateReservation(
          req.security!,
          req.params.propertyId,
          incident.existingReservationId,
          { roomId: newRoomId, bedId: body.newBedId ?? null } as never,
        );
        const resolved = await getOverbookingIncidentStore().resolveOverbookingIncident(
          req.security!,
          req.params.propertyId,
          req.params.incidentId,
          {
            resolutionType: "relocated",
            notes: typeof body.notes === "string" ? body.notes : null,
            resolvedByUserId: req.security?.actorUserId || null,
          },
        );
        await recordPersistentAudit(
          req,
          "overbooking_incident_relocated",
          "overbooking_incident",
          resolved.id,
          {
            propertyId: resolved.propertyId,
            reservationId: incident.existingReservationId,
            fromRoomId: incident.roomId,
            toRoomId: newRoomId,
          },
        );
        recordAuditEvent(req, "overbooking_incident_relocated", "overbooking_incident", resolved.id, {
          propertyId: resolved.propertyId,
          reservationId: incident.existingReservationId,
          fromRoomId: incident.roomId,
          toRoomId: newRoomId,
        });
        res.json({ reservation: updated, incident: resolved });
      } catch (error) {
        if (error instanceof SecurityError) {
          sendError(res, error.status, error.code);
          return;
        }
        throw error;
      }
    }),
  );

  // Simulated OTA inbound. NOT a real OTA wire — used by operators / QA to
  // exercise the conflict-to-incident flow. The endpoint:
  //   1. Tries to create a reservation against the existing backend guard.
  //   2. If guard returns 409 RESERVATION_DATE_CONFLICT, records an
  //      overbooking incident with the incoming payload and returns 202.
  //   3. Otherwise the reservation is created normally and returned (201).
  // No real OTA call is made; no external inventory is touched.
  //
  // Guarded by reservations:write + superadmin so QA can test without OTA
  // worker being on. CHANNEL_MANAGER_OUTBOX_WORKER_ENABLED is NOT touched.
  app.post(
    "/api/properties/:propertyId/overbooking/simulate-inbound",
    requireDbPropertyAccess,
    requireDbPermission("reservations:write"),
    requireSuperadmin("overbooking_simulate_inbound"),
    asyncRoute(async (req, res) => {
      const body = (req.body || {}) as {
        roomId?: string;
        bedId?: string | null;
        guestId?: string;
        checkInDate?: string;
        checkOutDate?: string;
        sourceChannel?: OverbookingSourceChannel;
        externalReservationId?: string;
        adults?: number;
        children?: number;
        existingReservationId?: string;
        notes?: string;
      };
      const sourceChannel = (body.sourceChannel || "booking") as OverbookingSourceChannel;
      const roomId = String(body.roomId || "").trim();
      const checkInDate = String(body.checkInDate || "").trim();
      const checkOutDate = String(body.checkOutDate || "").trim();
      if (!roomId || !checkInDate || !checkOutDate) {
        sendError(res, 400, "OVERBOOKING_SIMULATE_FIELDS_REQUIRED");
        return;
      }
      // First try to actually create the reservation (will surface real conflict).
      try {
        if (body.guestId) {
          const reservation = await getGuestReservationStore().createReservation(
            req.security!,
            req.params.propertyId,
            {
              guestId: body.guestId,
              roomId,
              bedId: body.bedId || null,
              checkInDate,
              checkOutDate,
              status: "confirmed",
              adults: body.adults ?? 1,
              children: body.children ?? 0,
              source: sourceChannel,
              notes: body.notes || `Inbound simulado · canal ${sourceChannel}`,
            } as never,
          );
          recordAuditEvent(req, "overbooking_simulate_created", "reservation", reservation.id, {
            propertyId: req.params.propertyId,
            sourceChannel,
          });
          res.status(201).json({ outcome: "reservation_created", reservation });
          return;
        }
      } catch (error) {
        if (error instanceof SecurityError && error.code === "RESERVATION_DATE_CONFLICT") {
          // Fall through to record incident.
        } else if (error instanceof SecurityError) {
          sendError(res, error.status, error.code);
          return;
        } else {
          throw error;
        }
      }
      // Either no guestId was supplied (pure incident test) OR the
      // reservation creation failed with a real conflict. Record the
      // incident now.
      const { incident, created } = await getOverbookingIncidentStore().recordOverbookingIncident(
        req.security!,
        req.params.propertyId,
        {
          tenantId: req.security!.tenantId,
          propertyId: req.params.propertyId,
          roomId,
          bedId: body.bedId || null,
          existingReservationId: body.existingReservationId || null,
          incomingReservationId: null,
          sourceChannel,
          externalReservationId: body.externalReservationId || null,
          checkInDate,
          checkOutDate,
          severity: "warning",
          notes: body.notes || `Inbound simulado · canal ${sourceChannel}`,
          createdByUserId: req.security?.actorUserId || "system",
        },
      );
      await recordPersistentAudit(
        req,
        created ? "overbooking_incident_opened" : "overbooking_incident_replay",
        "overbooking_incident",
        incident.id,
        { propertyId: incident.propertyId, sourceChannel, externalReservationId: incident.externalReservationId },
      );
      recordAuditEvent(req, created ? "overbooking_incident_opened" : "overbooking_incident_replay", "overbooking_incident", incident.id, {
        propertyId: incident.propertyId,
        sourceChannel,
      });
      res.status(created ? 202 : 200).json({
        outcome: created ? "incident_opened" : "incident_replayed",
        incident,
      });
    }),
  );

  app.get(
    "/api/properties/:propertyId/audit-logs",
    requireDbPropertyAccess,
    requireDbPermission("audit:read"),
    requireSuperadmin("audit_logs_read"),
    asyncRoute(async (req, res) => {
      const limit = Math.max(1, Math.min(500, Number(req.query.limit || 100)));
      const eventType = typeof req.query.eventType === "string" ? req.query.eventType : undefined;
      const severity =
        req.query.severity === "warning" || req.query.severity === "error" || req.query.severity === "info"
          ? req.query.severity
          : undefined;
      const events = await getAuthStore().listAuditLogs({
        tenantId: req.security!.tenantId,
        propertyId: req.params.propertyId,
        eventType,
        severity,
        limit,
      });
      await recordPersistentAudit(req, "audit_logs_read", "audit_log", req.params.propertyId, {
        count: events.length,
        eventType,
        severity,
      });
      recordAuditEvent(req, "audit_logs_read", "audit_log", req.params.propertyId, {
        count: events.length,
        eventType,
        severity,
      });
      res.json({ propertyId: req.params.propertyId, events });
    }),
  );

  app.post(
    "/api/properties/:propertyId/channel-manager/intakes",
    requireDbPropertyAccess,
    requireDbPermission("channel:write"),
    requireChannelManagerIncluded,
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      try {
        const safePayload = sanitizeConnectionIntakeValue(req.body || {}) as Record<string, unknown>;
        const desiredChannels = normalizeDesiredConnectionChannels(safePayload);
        const listingMappings = normalizeConnectionListingMappings(safePayload, desiredChannels);
        for (const listing of listingMappings) {
          await validateRoomixMappingTargets(req, listing || {});
        }
        const intakePayload = await buildConnectionIntakePayload(
          req,
          propertyContext,
          safePayload,
          desiredChannels,
          listingMappings,
        );
        await ensureChannelManagerPropertyProvisioned(req, propertyContext);
        const intake = await channelManagerClient.createConnectionIntake(
          propertyContext.tenantId,
          propertyContext.workspaceId,
          propertyContext.externalPropertyId,
          intakePayload,
        );
        recordAuditEvent(req, "channel_connection_intake_created", "connection_intake", intake?.id, {
          propertyId: propertyContext.propertyId,
          desiredChannels,
          listingMappingsCount: listingMappings.length,
          readinessStatus: intakePayload.statusReadiness,
        });
        res.status(201).json(intake);
      } catch (error) {
        if (error instanceof SecurityError) {
          sendError(res, error.status, error.code);
          return;
        }
        sendChannelManagerError(res);
      }
    }),
  );

  app.get(
    "/api/properties/:propertyId/channel-manager/intakes/:intakeId",
    requireDbPropertyAccess,
    requireDbPermission("channel:read"),
    requireChannelManagerIncluded,
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      try {
        const intake = await channelManagerClient.getConnectionIntake(
          propertyContext.tenantId,
          propertyContext.workspaceId,
          req.params.intakeId,
        );
        recordAuditEvent(req, "channel_connection_intake_read", "connection_intake", req.params.intakeId);
        res.json(intake);
      } catch (error) {
        if (error instanceof SecurityError) {
          sendError(res, error.status, error.code);
          return;
        }
        sendChannelManagerError(res);
      }
    }),
  );

  app.post(
    "/api/properties/:propertyId/channel-manager/intakes/:intakeId/submit",
    requireDbPropertyAccess,
    requireDbPermission("channel:write"),
    requireChannelManagerIncluded,
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      try {
        const intake = await channelManagerClient.submitConnectionIntake(
          propertyContext.tenantId,
          propertyContext.workspaceId,
          req.params.intakeId,
        );
        recordAuditEvent(req, "channel_connection_intake_submitted", "connection_intake", req.params.intakeId);
        res.json(intake);
      } catch {
        sendChannelManagerError(res);
      }
    }),
  );

  app.post(
    "/api/properties/:propertyId/channel-manager/intakes/:intakeId/credentials",
    requireDbPropertyAccess,
    requireDbPermission("channel:write"),
    requireChannelManagerIncluded,
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      try {
        const result = await channelManagerClient.saveIntakeCredential(
          propertyContext.tenantId,
          propertyContext.workspaceId,
          req.params.intakeId,
          req.body,
        );
        recordAuditEvent(req, "channel_connection_credential_saved", "connection_intake", req.params.intakeId, {
          channelCode: req.body?.channelCode,
          hasUsername: Boolean(req.body?.username || req.body?.email || req.body?.login),
        });
        res.json(result);
      } catch {
        sendChannelManagerError(res);
      }
    }),
  );

  app.post(
    "/api/properties/:propertyId/channel-manager/intakes/:intakeId/listings",
    requireDbPropertyAccess,
    requireDbPermission("channel:write"),
    requireChannelManagerIncluded,
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      try {
        const safePayload = sanitizeConnectionIntakeValue(req.body || {}) as Record<string, unknown>;
        const [listing] = normalizeConnectionListingMappings(
          { listingMappings: [safePayload], desiredChannels: [safePayload.channelCode || "BOOKING"] },
          normalizeDesiredConnectionChannels(safePayload),
        );
        await validateRoomixMappingTargets(req, listing || {});
        const result = await channelManagerClient.addIntakeListing(
          propertyContext.tenantId,
          propertyContext.workspaceId,
          req.params.intakeId,
          listing || {},
        );
        recordAuditEvent(req, "channel_connection_listing_added", "connection_intake", req.params.intakeId, {
          channelCode: listing?.channelCode,
          hasListingId: Boolean(listing?.listingId || listing?.linkOrId),
        });
        res.json(result);
      } catch (error) {
        if (error instanceof SecurityError) {
          sendError(res, error.status, error.code);
          return;
        }
        sendChannelManagerError(res);
      }
    }),
  );

  app.post(
    "/api/properties/:propertyId/channel-manager/intakes/:intakeId/listings/extract",
    requireDbPropertyAccess,
    requireDbPermission("channel:read"),
    requireChannelManagerIncluded,
    requireSuperadmin("channel_connection_listing_ids_extract"),
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      try {
        const result = await channelManagerClient.extractListingIds(
          propertyContext.tenantId,
          propertyContext.workspaceId,
          req.params.intakeId,
        );
        recordAuditEvent(req, "channel_connection_listing_ids_extracted", "connection_intake", req.params.intakeId);
        res.json(result);
      } catch {
        sendChannelManagerError(res);
      }
    }),
  );

  app.post(
    "/api/properties/:propertyId/channel-manager/intakes/:intakeId/mapping-suggestions/generate",
    requireDbPropertyAccess,
    requireDbPermission("channel:read"),
    requireChannelManagerIncluded,
    requireSuperadmin("channel_mapping_suggestions_generate"),
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      try {
        const result = await channelManagerClient.generateMappingSuggestions(
          propertyContext.tenantId,
          propertyContext.workspaceId,
          req.params.intakeId,
        );
        recordAuditEvent(req, "channel_mapping_suggestions_generated", "connection_intake", req.params.intakeId);
        res.json(result);
      } catch {
        sendChannelManagerError(res);
      }
    }),
  );

  app.post(
    "/api/properties/:propertyId/channel-manager/intakes/:intakeId/mapping-suggestions/:suggestionId/approve",
    requireDbPropertyAccess,
    requireDbPermission("channel:write"),
    requireChannelManagerIncluded,
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      try {
        const result = await channelManagerClient.approveMappingSuggestion(
          propertyContext.tenantId,
          propertyContext.workspaceId,
          req.params.intakeId,
          req.params.suggestionId,
        );
        recordAuditEvent(req, "channel_mapping_suggestion_approved", "mapping_suggestion", req.params.suggestionId);
        res.json(result);
      } catch {
        sendChannelManagerError(res);
      }
    }),
  );

  app.post(
    "/api/properties/:propertyId/channel-manager/intakes/:intakeId/mapping-suggestions/:suggestionId/reject",
    requireDbPropertyAccess,
    requireDbPermission("channel:write"),
    requireChannelManagerIncluded,
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      try {
        const result = await channelManagerClient.rejectMappingSuggestion(
          propertyContext.tenantId,
          propertyContext.workspaceId,
          req.params.intakeId,
          req.params.suggestionId,
        );
        recordAuditEvent(req, "channel_mapping_suggestion_rejected", "mapping_suggestion", req.params.suggestionId);
        res.json(result);
      } catch {
        sendChannelManagerError(res);
      }
    }),
  );

  app.get(
    "/api/properties/:propertyId/channel-manager/intakes/:intakeId/messages",
    requireDbPropertyAccess,
    requireDbPermission("channel:read"),
    requireChannelManagerIncluded,
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      try {
        const messages = await channelManagerClient.getIntakeMessages(
          propertyContext.tenantId,
          propertyContext.workspaceId,
          req.params.intakeId,
        );
        recordAuditEvent(req, "channel_intake_messages_read", "connection_intake", req.params.intakeId);
        res.json({ messages });
      } catch {
        sendChannelManagerError(res);
      }
    }),
  );

  app.post(
    "/api/properties/:propertyId/channel-manager/intakes/:intakeId/messages/:messageId/mark-sent",
    requireDbPropertyAccess,
    requireDbPermission("channel:read"),
    requireChannelManagerIncluded,
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      try {
        const result = await channelManagerClient.sendOrMarkMessage(
          propertyContext.tenantId,
          propertyContext.workspaceId,
          req.params.intakeId,
          req.params.messageId,
        );
        recordAuditEvent(req, "channel_intake_message_marked_sent", "connection_intake_message", req.params.messageId);
        res.json(result);
      } catch {
        sendChannelManagerError(res);
      }
    }),
  );

  app.post(
    "/api/properties/:propertyId/channel-manager/intakes/:intakeId/challenges/:challengeId/submit-code",
    requireDbPropertyAccess,
    requireDbPermission("channel:read"),
    requireChannelManagerIncluded,
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      try {
        const result = await channelManagerClient.submitOtpCode(
          propertyContext.tenantId,
          propertyContext.workspaceId,
          req.params.intakeId,
          req.params.challengeId,
          String(req.body?.code || ""),
        );
        recordAuditEvent(req, "channel_intake_otp_submitted", "connection_intake_challenge", req.params.challengeId, {
          intakeId: req.params.intakeId,
        });
        res.json(result);
      } catch {
        sendChannelManagerError(res);
      }
    }),
  );

  app.get(
    "/api/properties/:propertyId/channel-manager/agent-runs",
    requireDbPropertyAccess,
    requireDbPermission("channel:read"),
    requireChannelManagerIncluded,
    requireSuperadmin("channel_agent_runs_read"),
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      try {
        const runs = await channelManagerClient.getAgentRuns(
          propertyContext.tenantId,
          propertyContext.workspaceId,
          propertyContext.externalPropertyId,
        );
        recordAuditEvent(req, "channel_agent_runs_read", "property", propertyContext.propertyId);
        res.json({ runs });
      } catch (error) {
        const diagnostic = buildChannelManagerDiagnostic(error);
        await recordPersistentAudit(req, "channel_agent_runs_unavailable", "property", propertyContext.propertyId, diagnostic);
        recordAuditEvent(req, "channel_agent_runs_unavailable", "property", propertyContext.propertyId, diagnostic);
        res.json({ runs: [], unavailable: true, diagnostic });
      }
    }),
  );

  app.get(
    "/api/properties/:propertyId/channel-manager/agent-tasks",
    requireDbPropertyAccess,
    requireDbPermission("channel:read"),
    requireChannelManagerIncluded,
    requireSuperadmin("channel_agent_tasks_read"),
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      try {
        const tasks = await channelManagerClient.getAgentTasks(
          propertyContext.tenantId,
          propertyContext.workspaceId,
          propertyContext.externalPropertyId,
        );
        recordAuditEvent(req, "channel_agent_tasks_read", "property", propertyContext.propertyId);
        res.json({ tasks });
      } catch (error) {
        const diagnostic = buildChannelManagerDiagnostic(error);
        await recordPersistentAudit(req, "channel_agent_tasks_unavailable", "property", propertyContext.propertyId, diagnostic);
        recordAuditEvent(req, "channel_agent_tasks_unavailable", "property", propertyContext.propertyId, diagnostic);
        res.json({ tasks: [], unavailable: true, diagnostic });
      }
    }),
  );

  app.get(
    "/api/properties/:propertyId/channel-manager/agent-actions/pending",
    requireDbPropertyAccess,
    requireDbPermission("channel:read"),
    requireChannelManagerIncluded,
    requireSuperadmin("channel_pending_agent_actions_read"),
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      try {
        const actions = await channelManagerClient.getPendingAgentActions(
          propertyContext.tenantId,
          propertyContext.workspaceId,
          propertyContext.externalPropertyId,
        );
        recordAuditEvent(req, "channel_pending_agent_actions_read", "property", propertyContext.propertyId);
        res.json({ actions });
      } catch (error) {
        const diagnostic = buildChannelManagerDiagnostic(error);
        await recordPersistentAudit(req, "channel_pending_agent_actions_unavailable", "property", propertyContext.propertyId, diagnostic);
        recordAuditEvent(req, "channel_pending_agent_actions_unavailable", "property", propertyContext.propertyId, diagnostic);
        res.json({ actions: [], unavailable: true, diagnostic });
      }
    }),
  );

  app.post(
    "/api/properties/:propertyId/channel-manager/agents/:agentCode/run",
    requireDbPropertyAccess,
    requireDbPermission("channel:write"),
    requireChannelManagerIncluded,
    requireSuperadmin("channel_intake_agent_run_requested"),
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      try {
        const run = await channelManagerClient.runIntakeAgent(
          propertyContext.tenantId,
          propertyContext.workspaceId,
          propertyContext.externalPropertyId,
          req.params.agentCode,
        );
        recordAuditEvent(req, "channel_intake_agent_run_requested", "agent_run", req.params.agentCode);
        res.json(run);
      } catch {
        sendChannelManagerError(res);
      }
    }),
  );

  app.get(
    "/api/properties/:propertyId/channel-manager/agent-brain/status",
    requireDbPropertyAccess,
    requireDbPermission("channel:read"),
    requireChannelManagerIncluded,
    requireSuperadmin("channel_agent_brain_status_read"),
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      try {
        const status = await channelManagerClient.getAgentBrainStatus(
          propertyContext.tenantId,
          propertyContext.workspaceId,
        );
        recordAuditEvent(req, "channel_agent_brain_status_read", "property", propertyContext.propertyId);
        res.json(status);
      } catch (error) {
        const diagnostic = buildChannelManagerDiagnostic(error);
        await recordPersistentAudit(req, "channel_agent_brain_status_unavailable", "property", propertyContext.propertyId, diagnostic);
        recordAuditEvent(req, "channel_agent_brain_status_unavailable", "property", propertyContext.propertyId, diagnostic);
        res.json({
          mode: "unavailable",
          provider: "roomix-channel-manager",
          warning: "ROOMIX Channel Manager indisponível no momento.",
          diagnostic,
        });
      }
    }),
  );

  app.get(
    "/api/properties/:propertyId/channel-manager/agent-brain/usage-summary",
    requireDbPropertyAccess,
    requireDbPermission("channel:advanced"),
    requireChannelManagerIncluded,
    requireSuperadmin("channel_agent_brain_usage_summary_read"),
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      try {
        const usage = await channelManagerClient.getAgentBrainUsageSummary(
          propertyContext.tenantId,
          propertyContext.workspaceId,
        );
        recordAuditEvent(req, "channel_agent_brain_usage_summary_read", "property", propertyContext.propertyId);
        res.json(usage);
      } catch (error) {
        const diagnostic = buildChannelManagerDiagnostic(error);
        await recordPersistentAudit(req, "channel_agent_brain_usage_unavailable", "property", propertyContext.propertyId, diagnostic);
        recordAuditEvent(req, "channel_agent_brain_usage_unavailable", "property", propertyContext.propertyId, diagnostic);
        res.json({ runs: 0, costBrl: 0, unavailable: true, diagnostic });
      }
    }),
  );

  // ── Roomix Agents SaaS endpoints ──────────────────────────────────────

  app.get(
    "/api/properties/:propertyId/roomix-agents",
    requireDbPropertyAccess,
    requireDbPermission("channel:read"),
    requireChannelManagerIncluded,
    requireSuperadmin("roomix_agents_list"),
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      try {
        const result = await channelManagerClient.listAgents(
          propertyContext.tenantId,
          propertyContext.workspaceId,
        );
        recordAuditEvent(req, "roomix_agents_list", "property", propertyContext.propertyId);
        res.json(result);
      } catch {
        sendChannelManagerError(res);
      }
    }),
  );

  app.post(
    "/api/properties/:propertyId/roomix-agents/:agentCode/run",
    requireDbPropertyAccess,
    requireDbPermission("channel:write"),
    requireChannelManagerIncluded,
    requireSuperadmin("roomix_agent_run_requested"),
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      try {
        const run = await channelManagerClient.runAgentForProperty(
          propertyContext.tenantId,
          propertyContext.workspaceId,
          propertyContext.externalPropertyId,
          req.params.agentCode,
          sanitizeRoomixAgentPayload(req.body),
        );
        recordAuditEvent(req, "roomix_agent_run_requested", "agent_run", req.params.agentCode);
        res.json(run);
      } catch {
        sendChannelManagerError(res);
      }
    }),
  );

  app.get(
    "/api/properties/:propertyId/roomix-agents/runs",
    requireDbPropertyAccess,
    requireDbPermission("channel:read"),
    requireChannelManagerIncluded,
    requireSuperadmin("roomix_agent_runs_list"),
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      try {
        const runs = await channelManagerClient.listPropertyAgentRuns(
          propertyContext.tenantId,
          propertyContext.workspaceId,
          propertyContext.externalPropertyId,
          req.query.agentCode as string | undefined,
        );
        recordAuditEvent(req, "roomix_agent_runs_list", "property", propertyContext.propertyId);
        res.json({ runs });
      } catch {
        sendChannelManagerError(res);
      }
    }),
  );

  app.get(
    "/api/properties/:propertyId/roomix-agents/runs/:runId",
    requireDbPropertyAccess,
    requireDbPermission("channel:read"),
    requireChannelManagerIncluded,
    requireSuperadmin("roomix_agent_run_detail"),
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      try {
        const run = await channelManagerClient.getAgentRunDetail(
          propertyContext.tenantId,
          propertyContext.workspaceId,
          req.params.runId,
        );
        recordAuditEvent(req, "roomix_agent_run_detail", "agent_run", req.params.runId);
        res.json(run);
      } catch {
        sendChannelManagerError(res);
      }
    }),
  );

  app.get(
    "/api/properties/:propertyId/roomix-agents/tasks",
    requireDbPropertyAccess,
    requireDbPermission("channel:read"),
    requireChannelManagerIncluded,
    requireSuperadmin("roomix_agent_tasks_list"),
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      try {
        const tasks = await channelManagerClient.listPropertyAgentTasks(
          propertyContext.tenantId,
          propertyContext.workspaceId,
          propertyContext.externalPropertyId,
          req.query.status as string | undefined,
        );
        recordAuditEvent(req, "roomix_agent_tasks_list", "property", propertyContext.propertyId);
        res.json({ tasks });
      } catch {
        sendChannelManagerError(res);
      }
    }),
  );

  app.get(
    "/api/properties/:propertyId/roomix-agents/connection-intakes",
    requireDbPropertyAccess,
    requireDbPermission("channel:read"),
    requireChannelManagerIncluded,
    requireSuperadmin("roomix_connection_intakes_list"),
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      try {
        const intakes = await channelManagerClient.listConnectionIntakes(
          propertyContext.tenantId,
          propertyContext.workspaceId,
          propertyContext.externalPropertyId,
        );
        recordAuditEvent(req, "roomix_connection_intakes_list", "property", propertyContext.propertyId);
        res.json({ intakes });
      } catch {
        sendChannelManagerError(res);
      }
    }),
  );

  app.post(
    "/api/properties/:propertyId/roomix-agents/connection-intakes",
    requireDbPropertyAccess,
    requireDbPermission("channel:write"),
    requireChannelManagerIncluded,
    requireSuperadmin("roomix_connection_intake_created"),
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      try {
        const intake = await channelManagerClient.createConnectionIntake(
          propertyContext.tenantId,
          propertyContext.workspaceId,
          propertyContext.externalPropertyId,
          sanitizeRoomixAgentPayload(req.body),
        );
        recordAuditEvent(req, "roomix_connection_intake_created", "property", propertyContext.propertyId);
        res.json(intake);
      } catch {
        sendChannelManagerError(res);
      }
    }),
  );

  app.get(
    "/api/properties/:propertyId/roomix-agents/connection-intakes/:intakeId",
    requireDbPropertyAccess,
    requireDbPermission("channel:read"),
    requireChannelManagerIncluded,
    requireSuperadmin("roomix_connection_intake_detail"),
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      try {
        const intake = await channelManagerClient.getConnectionIntake(
          propertyContext.tenantId,
          propertyContext.workspaceId,
          req.params.intakeId,
        );
        recordAuditEvent(req, "roomix_connection_intake_detail", "connection_intake", req.params.intakeId);
        res.json(intake);
      } catch {
        sendChannelManagerError(res);
      }
    }),
  );

  app.get(
    "/api/properties/:propertyId/roomix-agents/connection-intakes/:intakeId/triggers",
    requireDbPropertyAccess,
    requireDbPermission("channel:read"),
    requireChannelManagerIncluded,
    requireSuperadmin("roomix_intake_triggers_list"),
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      try {
        const triggers = await channelManagerClient.getIntakeTriggers(
          propertyContext.tenantId,
          propertyContext.workspaceId,
          req.params.intakeId,
        );
        recordAuditEvent(req, "roomix_intake_triggers_list", "connection_intake", req.params.intakeId);
        res.json({ triggers });
      } catch {
        sendChannelManagerError(res);
      }
    }),
  );

  app.post(
    "/api/properties/:propertyId/roomix-agents/connection-intakes/:intakeId/run-triggers",
    requireDbPropertyAccess,
    requireDbPermission("channel:write"),
    requireChannelManagerIncluded,
    requireSuperadmin("roomix_intake_triggers_run"),
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      try {
        const result = await channelManagerClient.runIntakeTriggers(
          propertyContext.tenantId,
          propertyContext.workspaceId,
          req.params.intakeId,
        );
        recordAuditEvent(req, "roomix_intake_triggers_run", "connection_intake", req.params.intakeId);
        res.json(result);
      } catch {
        sendChannelManagerError(res);
      }
    }),
  );

  app.post(
    "/api/properties/:propertyId/roomix-agents/trigger-jobs/:jobId/run",
    requireDbPropertyAccess,
    requireDbPermission("channel:write"),
    requireChannelManagerIncluded,
    requireSuperadmin("roomix_trigger_job_run"),
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      try {
        const result = await channelManagerClient.runTriggerJob(
          propertyContext.tenantId,
          propertyContext.workspaceId,
          req.params.jobId,
        );
        recordAuditEvent(req, "roomix_trigger_job_run", "trigger_job", req.params.jobId);
        res.json(result);
      } catch {
        sendChannelManagerError(res);
      }
    }),
  );

  app.post(
    "/api/properties/:propertyId/roomix-agents/trigger-jobs/:jobId/retry",
    requireDbPropertyAccess,
    requireDbPermission("channel:write"),
    requireChannelManagerIncluded,
    requireSuperadmin("roomix_trigger_job_retry"),
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      try {
        const result = await channelManagerClient.retryTriggerJob(
          propertyContext.tenantId,
          propertyContext.workspaceId,
          req.params.jobId,
        );
        recordAuditEvent(req, "roomix_trigger_job_retry", "trigger_job", req.params.jobId);
        res.json(result);
      } catch {
        sendChannelManagerError(res);
      }
    }),
  );

  app.get(
    "/api/properties/:propertyId/channel-manager/sync-windows/:channelCode",
    requireDbPropertyAccess,
    requireDbPermission("channel:read"),
    requireChannelManagerIncluded,
    requireSuperadmin("channel_sync_window_config_read"),
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      try {
        const result = await channelManagerClient.getSyncWindowConfig(
          propertyContext.tenantId,
          propertyContext.workspaceId,
          req.params.channelCode as any,
        );
        recordAuditEvent(req, "channel_sync_window_config_read", "sync_window", req.params.channelCode);
        res.json(result);
      } catch {
        sendChannelManagerError(res);
      }
    }),
  );

  // ── Roomix Direct / Booking Engine endpoints ───────────────────────

  app.get(
    "/api/properties/:propertyId/booking-engine/settings",
    requireDbPropertyAccess,
    requireDbPermission("settings:read"),
    asyncRoute(async (req, res) => {
      const settings = await getBookingEngineStore().getSettings(req.params.propertyId);
      recordAuditEvent(req, "booking_engine_settings_read", "booking_engine", req.params.propertyId);
      res.json(settings);
    }),
  );

  app.put(
    "/api/properties/:propertyId/booking-engine/settings",
    requireDbPropertyAccess,
    requireDbPermission("settings:write"),
    asyncRoute(async (req, res) => {
      if (!(await assertRoomixDirectAdvancedIntegrationsAllowed(req, res, req.body?.linkIntegration))) {
        return;
      }
      const saved = await getBookingEngineStore().saveSettings(req.params.propertyId, req.body);
      recordAuditEvent(req, "booking_engine_settings_saved", "booking_engine", req.params.propertyId);
      res.json(saved);
    }),
  );

  app.patch(
    "/api/properties/:propertyId/booking-engine/settings/:section",
    requireDbPropertyAccess,
    requireDbPermission("settings:write"),
    asyncRoute(async (req, res) => {
      const validSections = ["appearance", "linkIntegration", "content", "roomsDisplay", "amenities", "gallery", "salesRules", "taxes", "paymentConfig", "policies", "languages"];
      const section = req.params.section;
      if (!validSections.includes(section)) {
        return sendError(res, 400, `Invalid section: ${section}`);
      }
      if (
        section === "linkIntegration" &&
        !(await assertRoomixDirectAdvancedIntegrationsAllowed(req, res, req.body))
      ) {
        return;
      }
      const saved = await getBookingEngineStore().updateSection(
        req.params.propertyId,
        section as any,
        req.body,
      );
      recordAuditEvent(req, `booking_engine_${section}_updated`, "booking_engine", req.params.propertyId);
      res.json(saved);
    }),
  );

  app.get(
    "/api/properties/:propertyId/booking-engine/readiness",
    requireDbPropertyAccess,
    requireDbPermission("settings:read"),
    asyncRoute(async (req, res) => {
      const readiness = await getBookingEngineStore().getReadiness(req.params.propertyId);
      res.json(readiness);
    }),
  );

  app.post(
    "/api/properties/:propertyId/booking-engine/publish",
    requireDbPropertyAccess,
    requireDbPermission("settings:write"),
    requireSuperadmin("booking_engine_publish_attempt"),
    asyncRoute(async (req, res) => {
      // Publication is blocked — motor público não disponível ainda
      recordAuditEvent(req, "booking_engine_publish_blocked", "booking_engine", req.params.propertyId);
      res.status(403).json({
        error: "Publicação bloqueada",
        reason: "O motor de reservas público ainda não está disponível. Configure tudo agora e publique quando liberado.",
        publicationStatus: "not_published",
      });
    }),
  );

  // ── End Roomix Agents SaaS endpoints ────────────────────────────────

  app.get(
    "/api/properties/:propertyId/roomix-direct/availability",
    requireDbPropertyAccess,
    requireDbPermission("settings:read"),
    asyncRoute(async (req, res) => {
      const availability = await buildRoomixDirectAvailability(
        req.security!,
        req.params.propertyId,
        req.query as Record<string, unknown>,
      );
      recordAuditEvent(req, "roomix_direct_availability_read", "roomix_direct", req.params.propertyId, {
        propertyId: req.params.propertyId,
        checkIn: availability.checkIn,
        checkOut: availability.checkOut,
        roomTypes: availability.roomTypes.length,
      });
      res.json({ availability });
    }),
  );

  app.post(
    "/api/properties/:propertyId/roomix-direct/reservations",
    requireDbPropertyAccess,
    requireDbPermission("reservations:write"),
    asyncRoute(async (req, res) => {
      const body =
        req.body && typeof req.body === "object" && !Array.isArray(req.body)
          ? (req.body as Record<string, unknown>)
          : {};
      const availability = await buildRoomixDirectAvailability(req.security!, req.params.propertyId, {
        checkIn: body.checkIn ?? body.check_in ?? body.checkInDate ?? body.check_in_date,
        checkOut: body.checkOut ?? body.check_out ?? body.checkOutDate ?? body.check_out_date,
        adults: body.adults,
        children: body.children,
        roomTypeId: body.roomTypeId ?? body.room_type_id,
      });
      const { roomType, unit } = pickRoomixDirectRoomType(
        availability,
        body.roomTypeId ?? body.room_type_id,
        body.roomId ?? body.room_id,
      );
      const guest = await getGuestReservationStore().createGuest(
        req.security!,
        req.params.propertyId,
        normalizeRoomixDirectGuestPayload(body),
      );
      try {
        const safeMetadata = sanitizeRoomixDirectMetadata(body.metadata);
        const payload = await prepareRoomixDirectManualPaymentPayload(req.params.propertyId, {
          guestId: guest.id,
          roomId: unit.roomId,
          roomTypeId: roomType.roomTypeId,
          checkInDate: availability.checkIn,
          checkOutDate: availability.checkOut,
          status: "pending",
          source: "roomix_direct",
          adults: availability.adults,
          children: availability.children,
          totalAmount: roomType.totalPrice,
          paidAmount: 0,
          notes: typeof body.notes === "string" ? body.notes : undefined,
          metadata: {
            ...safeMetadata,
            roomixDirectPreview: true,
            roomixDirectOperationalFlow: true,
            selectedUnit: unit.roomId,
            selectedRoomType: roomType.roomTypeId,
            nights: availability.nights,
            rateSourceLabels: Array.from(new Set(roomType.rateDates.map((date) => date.sourceLabel).filter(Boolean))),
            addOnsRequested: Array.isArray(body.addOns)
              ? body.addOns.slice(0, 20).map((item) => sanitizeRoomixDirectMetadata(item))
              : [],
            channelOutboxEventsPrepared: ["reservation.created", "availability.blocked"],
          },
        });
        const reservation = await getGuestReservationStore().createReservation(
          req.security!,
          req.params.propertyId,
          payload,
        );
        const propertyContext = getScopedPropertyContext(req.security!, req.params.propertyId);
        await directChannelOutbox.addEvent({
          tenantId: propertyContext.tenantId,
          workspaceId: propertyContext.workspaceId,
          propertyId: propertyContext.propertyId,
          externalPropertyId: propertyContext.externalPropertyId,
          eventType: "reservation.created",
          eventId: `evt_${reservation.id}_created`,
          idempotencyKey: `${propertyContext.propertyId}:reservation.created:${reservation.id}:${reservation.checkInDate}:${reservation.checkOutDate}`,
          payload: {
            eventType: "reservation.created",
            externalReservationId: reservation.id,
            reservationId: reservation.id,
            externalPropertyId: propertyContext.externalPropertyId,
            externalUnitId: unit.roomId,
            roomId: unit.roomId,
            roomTypeId: roomType.roomTypeId,
            checkIn: reservation.checkInDate,
            checkOut: reservation.checkOutDate,
            guestCount: reservation.adults + reservation.children,
            status: reservation.status === "pending" ? "PENDING_HOLD" : reservation.status.toUpperCase(),
            totalAmount: reservation.totalAmount,
            currency: availability.currency,
            source: "roomix_direct",
            occurredAt: new Date().toISOString(),
            metadata: {
              domainEvents: ["reservation.created", "availability.blocked"],
              guestCount: reservation.adults + reservation.children,
              totalAmount: reservation.totalAmount,
              currency: availability.currency,
            },
          },
        });
        await directChannelOutbox.addEvent({
          tenantId: propertyContext.tenantId,
          workspaceId: propertyContext.workspaceId,
          propertyId: propertyContext.propertyId,
          externalPropertyId: propertyContext.externalPropertyId,
          eventType: "availability.blocked",
          eventId: `evt_${reservation.id}_availability_blocked`,
          idempotencyKey: `${propertyContext.propertyId}:availability.blocked:${reservation.id}:${reservation.checkInDate}:${reservation.checkOutDate}`,
          payload: {
            eventType: "availability.blocked",
            externalReservationId: reservation.id,
            reservationId: reservation.id,
            externalPropertyId: propertyContext.externalPropertyId,
            externalUnitId: unit.roomId,
            roomId: unit.roomId,
            roomTypeId: roomType.roomTypeId,
            checkIn: reservation.checkInDate,
            checkOut: reservation.checkOutDate,
            guestCount: reservation.adults + reservation.children,
            status: reservation.status === "pending" ? "PENDING_HOLD" : reservation.status.toUpperCase(),
            totalAmount: reservation.totalAmount,
            currency: availability.currency,
            source: "roomix_direct",
            occurredAt: new Date().toISOString(),
            metadata: {
              domainEvents: ["reservation.created", "availability.blocked"],
              guestCount: reservation.adults + reservation.children,
              totalAmount: reservation.totalAmount,
              currency: availability.currency,
            },
          },
        });
        const communicationResult = await emitReservationCommunicationEvent(req, "reservation.created", reservation.id, {
          source: "roomix_direct",
          selectedUnit: unit.roomId,
          selectedRoomType: roomType.roomTypeId,
          origin: "roomix_direct_operational_flow",
        });
        if (["pending", "manual_pending"].includes(reservation.paymentStatus)) {
          await emitReservationCommunicationEvent(req, "reservation.payment_pending", reservation.id, {
            source: "roomix_direct",
            paymentStatus: reservation.paymentStatus,
          });
        }
        const notification = communicationResult?.notifications[0] || pushRoomixDirectNotification({
          propertyId: reservation.propertyId,
          reservationId: reservation.id,
          source: "roomix_direct",
          title: "Nova reserva recebida",
          summary: `Roomix Direct · ${roomType.publicName} · ${reservation.checkInDate} a ${reservation.checkOutDate}`,
          roomTypeName: roomType.publicName,
          checkIn: reservation.checkInDate,
          checkOut: reservation.checkOutDate,
          totalAmount: reservation.totalAmount,
          currency: availability.currency,
        });
        await recordPersistentAudit(req, "roomix_direct_reservation_created", "reservation", reservation.id, {
          propertyId: reservation.propertyId,
          roomId: reservation.roomId,
          roomTypeId: reservation.roomTypeId,
          checkInDate: reservation.checkInDate,
          checkOutDate: reservation.checkOutDate,
          status: reservation.status,
          paymentStatus: reservation.paymentStatus,
          outboxEventsPrepared: ["reservation.created", "availability.blocked"],
        });
        recordAuditEvent(req, "roomix_direct_reservation_created", "reservation", reservation.id, {
          propertyId: reservation.propertyId,
          source: reservation.source,
        });
        res.status(201).json({
          reservation,
          guest,
          selected: {
            roomTypeId: roomType.roomTypeId,
            roomId: unit.roomId,
            totalPrice: roomType.totalPrice,
            currency: availability.currency,
            paymentStatus: reservation.paymentStatus,
            paymentDueAt: reservation.paymentDueAt,
          },
          notification,
          outbox: {
            eventsPrepared: ["reservation.created", "availability.blocked"],
            delivery: await directChannelOutbox.getStats(),
            communication: communicationResult?.outbox || [],
          },
        });
      } catch (error) {
        await getGuestReservationStore().deleteGuest(req.security!, req.params.propertyId, guest.id).catch(() => undefined);
        if (error instanceof SecurityError) {
          await recordPersistentAudit(req, "roomix_direct_reservation_blocked", "reservation", undefined, {
            propertyId: req.params.propertyId,
            code: error.code,
            status: error.status,
          });
          recordAuditEvent(req, "roomix_direct_reservation_blocked", "reservation", error.code, {
            propertyId: req.params.propertyId,
          });
        }
        throw error;
      }
    }),
  );

  app.get(
    "/api/properties/:propertyId/roomix-direct/notifications",
    requireDbPropertyAccess,
    requireDbPermission("reservations:read"),
    asyncRoute(async (req, res) => {
      const notifications = await getCommunicationAutomationStore().listNotifications(
        req.security!,
        req.params.propertyId,
        20,
      );
      const legacyFallback = listRoomixDirectNotifications(req.params.propertyId).filter(
        (notification) => !notifications.some((item) => item.id === notification.id),
      );
      res.json({ notifications: [...notifications, ...legacyFallback].slice(0, 20) });
    }),
  );

  app.post(
    "/api/reservations",
    requireDbPropertyAccess,
    requireDbPermission("reservations:write"),
    asyncRoute(async (req, res) => {
      const propertyId = req.security!.resolvedPropertyId!;
      const propertyContext = getScopedPropertyContext(req.security!, propertyId);
      const reservation = {
        ...req.body,
        propertyId: propertyContext.propertyId,
        tenantId: propertyContext.tenantId,
        workspaceId: propertyContext.workspaceId,
      };

      await directChannelOutbox.addEvent({
        tenantId: propertyContext.tenantId,
        workspaceId: propertyContext.workspaceId,
        propertyId: propertyContext.propertyId,
        externalPropertyId: propertyContext.externalPropertyId,
        eventType: "reservation.created",
        payload: {
          externalReservationId: `ROOMIX-DIRECT-${reservation.id || Date.now()}`,
          externalPropertyId: propertyContext.externalPropertyId,
          externalUnitId: reservation.unitId || "U-101",
          roomId: reservation.unitId || "U-101",
          reservationId: reservation.id || `ROOMIX-DIRECT-${Date.now()}`,
          checkIn: reservation.checkIn,
          checkOut: reservation.checkOut,
          guestCount: reservation.guestCount || 2,
          status: "CONFIRMED",
          totalAmount: reservation.totalAmount,
          currency: reservation.currency || "BRL",
          source: "roomix_direct",
          occurredAt: new Date().toISOString(),
          metadata: {
            domainEvents: ["reservation.created", "availability.blocked"],
          },
        },
      });

      recordAuditEvent(req, "reservation_created", "reservation", String(reservation.id || ""), {
        propertyId: propertyContext.propertyId,
        checkIn: reservation.checkIn,
        checkOut: reservation.checkOut,
        totalAmount: reservation.totalAmount,
        currency: reservation.currency,
      });
      res.status(201).json({ success: true, reservation });
    }),
  );

  app.patch(
    "/api/properties/:propertyId/guests/:guestId",
    requireDbPropertyAccess,
    requireDbPermission("guests:write"),
    (req, res) => {
      recordAuditEvent(req, "guest_updated", "guest", req.params.guestId, {
        changedFields: Object.keys(req.body || {}).filter((key) => !/password|token|secret/i.test(key)),
      });
      res.json({ ok: true });
    },
  );

  app.get(
    "/api/properties/:propertyId/documents/:documentId",
    requireDbPropertyAccess,
    requireDbPermission("documents:read"),
    (req, res) => {
      recordAuditEvent(req, "document_access_attempt", "document", req.params.documentId);
      sendError(res, 404, "DOCUMENT_NOT_FOUND");
    },
  );

  app.get(
    "/api/properties/:propertyId/finance",
    requireDbPropertyAccess,
    requireDbPermission("finance:read"),
    (req, res) => {
      recordAuditEvent(req, "finance_summary_read", "finance", req.params.propertyId);
      res.json({ propertyId: req.params.propertyId, invoices: [], payments: [] });
    },
  );

  app.patch(
    "/api/properties/:propertyId/settings",
    requireDbPropertyAccess,
    requireDbPermission("settings:write"),
    (req, res) => {
      recordAuditEvent(req, "pms_settings_updated", "settings", req.params.propertyId, {
        changedFields: Object.keys(req.body || {}),
      });
      res.json({ ok: true });
    },
  );

  app.patch(
    "/api/properties/:propertyId/users/:userId/role",
    requireDbPropertyAccess,
    requireDbPermission("users:manage"),
    (req, res) => {
      recordAuditEvent(req, "user_role_updated", "user", req.params.userId, {
        newRole: req.body?.role,
      });
      res.json({ ok: true });
    },
  );

  app.post(
    "/api/properties/:propertyId/channels/:channelId/request",
    requireDbPropertyAccess,
    requireDbPermission("channel:write"),
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      const result = await channelManagerClient.requestChannel(
        propertyContext.tenantId,
        propertyContext.workspaceId,
        req.security!.actorUserId,
        propertyContext.externalPropertyId,
        req.params.channelId,
        req.body?.notes,
      );
      recordAuditEvent(req, "channel_requested", "channel", req.params.channelId, {
        propertyId: propertyContext.propertyId,
      });
      res.json(result);
    }),
  );

  app.get(
    "/api/properties/:propertyId/pricing-rules",
    requireDbPropertyAccess,
    requireDbPermission("channel:read"),
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      try {
        const rules = await channelManagerClient.getPricingRules(
          propertyContext.tenantId,
          propertyContext.workspaceId,
          propertyContext.externalPropertyId,
        );
        recordAuditEvent(req, "pricing_rules_read", "pricing_rules", propertyContext.propertyId);
        res.json(rules);
      } catch (error) {
        const code = getChannelManagerErrorCode(error);
        await recordPersistentAudit(req, "pricing_rules_unavailable", "pricing_rules", propertyContext.propertyId, {
          code,
        });
        recordAuditEvent(req, "pricing_rules_unavailable", "pricing_rules", propertyContext.propertyId, {
          code,
        });
        res.json([]);
      }
    }),
  );

  app.post(
    "/api/properties/:propertyId/pricing-rules",
    requireDbPropertyAccess,
    requireDbPermission("channel:write"),
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      const result = await channelManagerClient.updatePricingRule(
        propertyContext.tenantId,
        propertyContext.workspaceId,
        propertyContext.externalPropertyId,
        req.body,
      );
      recordAuditEvent(req, "pricing_rule_updated", "pricing_rules", propertyContext.propertyId, {
        channelId: req.body?.channelId || req.body?.channelCode,
        percentageValue: req.body?.percentageValue,
      });
      res.json(result);
    }),
  );

  app.post(
    "/api/properties/:propertyId/channel-manager/session",
    requireDbPropertyAccess,
    requireDbPermission("channel:advanced"),
    requireChannelManagerIncluded,
    requireSuperadmin("channel_manager_advanced_session_requested"),
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      const session = await channelManagerClient.requestAdvancedSession(
        propertyContext.tenantId,
        propertyContext.workspaceId,
        propertyContext.externalPropertyId,
        req.security!.actorUserId,
      );
      recordAuditEvent(req, "channel_manager_advanced_session_requested", "property", propertyContext.propertyId);
      res.json(session);
    }),
  );

  app.post(
    "/api/properties/:propertyId/health-check",
    requireDbPropertyAccess,
    requireDbPermission("channel:write"),
    requireChannelManagerIncluded,
    requireSuperadmin("channel_health_check_run"),
    asyncRoute(async (req, res) => {
      const propertyContext = await getProvisionedChannelPropertyContext(req);
      const result = await channelManagerClient.runHealthCheck(
        propertyContext.tenantId,
        propertyContext.workspaceId,
        propertyContext.externalPropertyId,
      );
      recordAuditEvent(req, "channel_health_check_run", "property", propertyContext.propertyId);
      res.json(result);
    }),
  );

  app.get(
    "/api/security/audit",
    requireDbPermission("audit:read"),
    asyncRoute(async (req, res) => {
      if (req.security?.securityRole !== "SUPER_ADMIN_ROOMIX") {
        await recordPersistentAudit(req, "audit_log_read_denied", "audit", "global", {
          reason: "superadmin_required",
        });
        recordAuditEvent(req, "audit_log_read_denied", "audit", "global", {
          reason: "superadmin_required",
        });
        sendError(res, 403, "SUPERADMIN_REQUIRED");
        return;
      }
      const events = await getAuthStore().listAuditLogs({
        tenantId: req.security.tenantId,
        limit: 200,
      });
      await recordPersistentAudit(req, "audit_log_read", "audit", "persistent", {
        count: events.length,
      });
      recordAuditEvent(req, "audit_log_read", "audit", "persistent", {
        count: events.length,
      });
      res.json({ events });
    }),
  );

  // --- LGPD Governance Routes ---

  app.post(
    "/api/properties/:propertyId/lgpd/requests",
    requireDbPropertyAccess,
    requireLgpdPropertyRole("lgpd_request_create"),
    asyncRoute(async (req, res) => {
      const detail = await getLgpdRequestStore().createLgpdRequest(req.security!, req.params.propertyId, req.body || {});
      await auditLgpdRequest(req, "lgpd_request.created", detail.request.id, {
        requestType: detail.request.requestType,
        status: detail.request.status,
        subjectType: detail.request.subjectType,
      });
      res.status(201).json(detail);
    }),
  );

  app.get(
    "/api/properties/:propertyId/lgpd/requests",
    requireDbPropertyAccess,
    requireLgpdPropertyRole("lgpd_request_list"),
    asyncRoute(async (req, res) => {
      const requests = await getLgpdRequestStore().listLgpdRequests(req.security!, req.params.propertyId, {
        status: req.query.status,
        requestType: req.query.requestType || req.query.request_type,
        limit: req.query.limit,
      });
      await auditLgpdRequest(req, "lgpd_request.listed", req.params.propertyId, {
        count: requests.length,
      });
      res.json({ requests });
    }),
  );

  app.get(
    "/api/properties/:propertyId/lgpd/retention-report",
    requireDbPropertyAccess,
    requireLgpdPropertyRole("lgpd_retention_report"),
    asyncRoute(async (req, res) => {
      const report = await getLgpdRequestStore().buildLgpdRetentionReport(req.security!, req.params.propertyId);
      await auditLgpdPropertyEntity(req, "lgpd.retention_report_generated", "lgpd_retention_report", req.params.propertyId, {
        summary: report.summary,
        policyVersion: report.policyVersion,
      });
      res.json({ report });
    }),
  );

  app.post(
    "/api/properties/:propertyId/lgpd/consents",
    requireDbPropertyAccess,
    requireLgpdPropertyRole("lgpd_consent_create"),
    asyncRoute(async (req, res) => {
      const detail = await getLgpdRequestStore().createLgpdConsent(req.security!, req.params.propertyId, req.body || {});
      const action =
        detail.consent.status === "revoked"
          ? "lgpd_consent.revoked"
          : detail.consent.status === "superseded"
            ? "lgpd_consent.superseded"
            : detail.consent.status === "expired"
              ? "lgpd_consent.updated"
              : "lgpd_consent.granted";
      await auditLgpdPropertyEntity(req, action, "lgpd_consent", detail.consent.id, {
        consentPurpose: detail.consent.consentPurpose,
        status: detail.consent.status,
        source: detail.consent.source,
        subjectType: detail.consent.subjectType,
      });
      res.status(201).json(detail);
    }),
  );

  app.get(
    "/api/properties/:propertyId/lgpd/consents",
    requireDbPropertyAccess,
    requireLgpdPropertyRole("lgpd_consent_list"),
    asyncRoute(async (req, res) => {
      const consents = await getLgpdRequestStore().listLgpdConsents(req.security!, req.params.propertyId, {
        status: req.query.status,
        consentPurpose: req.query.consentPurpose || req.query.consent_purpose,
        subjectGuestId: req.query.subjectGuestId || req.query.subject_guest_id,
        subjectUserId: req.query.subjectUserId || req.query.subject_user_id,
        limit: req.query.limit,
      });
      await auditLgpdPropertyEntity(req, "lgpd_consent.listed", "lgpd_consent", req.params.propertyId, {
        count: consents.length,
      });
      res.json({ consents });
    }),
  );

  app.get(
    "/api/properties/:propertyId/lgpd/consents/:consentId",
    requireDbPropertyAccess,
    requireLgpdPropertyRole("lgpd_consent_read"),
    asyncRoute(async (req, res) => {
      const detail = await getLgpdRequestStore().getLgpdConsent(req.security!, req.params.propertyId, req.params.consentId);
      await auditLgpdPropertyEntity(req, "lgpd_consent.read", "lgpd_consent", detail.consent.id, {
        consentPurpose: detail.consent.consentPurpose,
        status: detail.consent.status,
        eventCount: detail.events.length,
      });
      res.json(detail);
    }),
  );

  app.patch(
    "/api/properties/:propertyId/lgpd/consents/:consentId/revoke",
    requireDbPropertyAccess,
    requireLgpdPropertyRole("lgpd_consent_revoke"),
    asyncRoute(async (req, res) => {
      const before = await getLgpdRequestStore().getLgpdConsent(req.security!, req.params.propertyId, req.params.consentId);
      const detail = await getLgpdRequestStore().revokeLgpdConsent(
        req.security!,
        req.params.propertyId,
        req.params.consentId,
        req.body || {},
      );
      await auditLgpdPropertyEntity(req, "lgpd_consent.revoked", "lgpd_consent", detail.consent.id, {
        consentPurpose: detail.consent.consentPurpose,
        fromStatus: before.consent.status,
        toStatus: detail.consent.status,
      });
      res.json(detail);
    }),
  );

  app.get(
    "/api/properties/:propertyId/lgpd/requests/:requestId",
    requireDbPropertyAccess,
    requireLgpdPropertyRole("lgpd_request_read"),
    asyncRoute(async (req, res) => {
      const detail = await getLgpdRequestStore().getLgpdRequest(req.security!, req.params.propertyId, req.params.requestId);
      await auditLgpdRequest(req, "lgpd_request.read", detail.request.id, {
        status: detail.request.status,
        eventCount: detail.events.length,
      });
      res.json(detail);
    }),
  );

  app.post(
    "/api/properties/:propertyId/lgpd/requests/:requestId/export-preview",
    requireDbPropertyAccess,
    requireLgpdPropertyRole("lgpd_request_export_preview"),
    asyncRoute(async (req, res) => {
      const preview = await getLgpdRequestStore().buildLgpdExportPreview(
        req.security!,
        req.params.propertyId,
        req.params.requestId,
      );
      await auditLgpdRequest(req, "lgpd_request.export_preview_generated", preview.request.id, {
        requestType: preview.request.requestType,
        status: preview.request.status,
        subjectType: preview.request.subjectType,
        summary: preview.summary,
      });
      res.json({ preview });
    }),
  );

  app.get(
    "/api/properties/:propertyId/lgpd/requests/:requestId/export-preview",
    requireDbPropertyAccess,
    requireLgpdPropertyRole("lgpd_request_export_preview"),
    asyncRoute(async (req, res) => {
      const preview = await getLgpdRequestStore().buildLgpdExportPreview(
        req.security!,
        req.params.propertyId,
        req.params.requestId,
      );
      await auditLgpdRequest(req, "lgpd_request.export_preview_generated", preview.request.id, {
        requestType: preview.request.requestType,
        status: preview.request.status,
        subjectType: preview.request.subjectType,
        summary: preview.summary,
      });
      res.json({ preview });
    }),
  );

  app.post(
    "/api/properties/:propertyId/lgpd/requests/:requestId/anonymization-dry-run",
    requireDbPropertyAccess,
    requireLgpdPropertyRole("lgpd_request_anonymization_dry_run"),
    asyncRoute(async (req, res) => {
      const dryRun = await getLgpdRequestStore().buildLgpdAnonymizationDryRun(
        req.security!,
        req.params.propertyId,
        req.params.requestId,
      );
      await auditLgpdRequest(req, "lgpd_request.anonymization_dry_run_generated", dryRun.request.id, {
        requestType: dryRun.request.requestType,
        status: dryRun.request.status,
        subjectType: dryRun.request.subjectType,
        summary: dryRun.summary,
      });
      res.json({ dryRun });
    }),
  );

  app.get(
    "/api/properties/:propertyId/lgpd/requests/:requestId/anonymization-dry-run",
    requireDbPropertyAccess,
    requireLgpdPropertyRole("lgpd_request_anonymization_dry_run"),
    asyncRoute(async (req, res) => {
      const dryRun = await getLgpdRequestStore().buildLgpdAnonymizationDryRun(
        req.security!,
        req.params.propertyId,
        req.params.requestId,
      );
      await auditLgpdRequest(req, "lgpd_request.anonymization_dry_run_generated", dryRun.request.id, {
        requestType: dryRun.request.requestType,
        status: dryRun.request.status,
        subjectType: dryRun.request.subjectType,
        summary: dryRun.summary,
      });
      res.json({ dryRun });
    }),
  );

  app.patch(
    "/api/properties/:propertyId/lgpd/requests/:requestId/status",
    requireDbPropertyAccess,
    requireLgpdPropertyRole("lgpd_request_status_update"),
    asyncRoute(async (req, res) => {
      const before = await getLgpdRequestStore().getLgpdRequest(req.security!, req.params.propertyId, req.params.requestId);
      const detail = await getLgpdRequestStore().updateLgpdRequestStatus(
        req.security!,
        req.params.propertyId,
        req.params.requestId,
        req.body || {},
      );
      const action =
        detail.request.status === "rejected"
          ? "lgpd_request.rejected"
          : detail.request.status === "completed"
            ? "lgpd_request.completed"
            : "lgpd_request.status_changed";
      await auditLgpdRequest(req, action, detail.request.id, {
        fromStatus: before.request.status,
        toStatus: detail.request.status,
        requestType: detail.request.requestType,
      });
      res.json(detail);
    }),
  );

  app.get(
    "/api/platform/lgpd/requests",
    requireDbPermission("compliance:diagnose"),
    requirePlatformSuperadmin("lgpd_request_platform_list", "lgpd_request"),
    asyncRoute(async (req, res) => {
      const requests = await getLgpdRequestStore().listPlatformLgpdRequests(req.security!, {
        status: req.query.status,
        requestType: req.query.requestType || req.query.request_type,
        limit: req.query.limit,
      });
      await recordPersistentAudit(req, "lgpd_request.platform_listed", "lgpd_request", undefined, {
        count: requests.length,
      });
      recordAuditEvent(req, "lgpd_request.platform_listed", "lgpd_request", "platform", {
        count: requests.length,
      });
      res.json({ requests });
    }),
  );

  app.get(
    "/api/platform/lgpd/retention-report",
    requireDbPermission("compliance:diagnose"),
    requirePlatformSuperadmin("lgpd_retention_report_platform", "lgpd_retention_report"),
    asyncRoute(async (req, res) => {
      const report = await getLgpdRequestStore().buildPlatformLgpdRetentionReport(req.security!);
      await recordPersistentAudit(req, "lgpd.retention_report_generated", "lgpd_retention_report", "platform", {
        summary: report.summary,
        policyVersion: report.policyVersion,
      });
      recordAuditEvent(req, "lgpd.retention_report_generated", "lgpd_retention_report", "platform", {
        summary: report.summary,
        policyVersion: report.policyVersion,
      });
      res.json({ report });
    }),
  );

  app.get(
    "/api/platform/lgpd/consents",
    requireDbPermission("compliance:diagnose"),
    requirePlatformSuperadmin("lgpd_consent_platform_list", "lgpd_consent"),
    asyncRoute(async (req, res) => {
      const consents = await getLgpdRequestStore().listPlatformLgpdConsents(req.security!, {
        status: req.query.status,
        consentPurpose: req.query.consentPurpose || req.query.consent_purpose,
        subjectGuestId: req.query.subjectGuestId || req.query.subject_guest_id,
        subjectUserId: req.query.subjectUserId || req.query.subject_user_id,
        limit: req.query.limit,
      });
      await recordPersistentAudit(req, "lgpd_consent.platform_listed", "lgpd_consent", "platform", {
        count: consents.length,
      });
      recordAuditEvent(req, "lgpd_consent.platform_listed", "lgpd_consent", "platform", {
        count: consents.length,
      });
      res.json({ consents });
    }),
  );

  app.post(
    "/api/platform/lgpd/requests/:requestId/export-preview",
    requireDbPermission("compliance:diagnose"),
    requirePlatformSuperadmin("lgpd_request_platform_export_preview", "lgpd_request"),
    asyncRoute(async (req, res) => {
      const preview = await getLgpdRequestStore().buildPlatformLgpdExportPreview(req.security!, req.params.requestId);
      await recordPersistentAudit(req, "lgpd_request.export_preview_generated", "lgpd_request", preview.request.id, {
        propertyId: preview.request.propertyId,
        requestType: preview.request.requestType,
        status: preview.request.status,
        subjectType: preview.request.subjectType,
        summary: preview.summary,
      });
      recordAuditEvent(req, "lgpd_request.export_preview_generated", "lgpd_request", preview.request.id, {
        propertyId: preview.request.propertyId,
        requestType: preview.request.requestType,
        status: preview.request.status,
        subjectType: preview.request.subjectType,
        summary: preview.summary,
      });
      res.json({ preview });
    }),
  );

  app.get(
    "/api/platform/lgpd/requests/:requestId/export-preview",
    requireDbPermission("compliance:diagnose"),
    requirePlatformSuperadmin("lgpd_request_platform_export_preview", "lgpd_request"),
    asyncRoute(async (req, res) => {
      const preview = await getLgpdRequestStore().buildPlatformLgpdExportPreview(req.security!, req.params.requestId);
      await recordPersistentAudit(req, "lgpd_request.export_preview_generated", "lgpd_request", preview.request.id, {
        propertyId: preview.request.propertyId,
        requestType: preview.request.requestType,
        status: preview.request.status,
        subjectType: preview.request.subjectType,
        summary: preview.summary,
      });
      recordAuditEvent(req, "lgpd_request.export_preview_generated", "lgpd_request", preview.request.id, {
        propertyId: preview.request.propertyId,
        requestType: preview.request.requestType,
        status: preview.request.status,
        subjectType: preview.request.subjectType,
        summary: preview.summary,
      });
      res.json({ preview });
    }),
  );

  app.post(
    "/api/platform/lgpd/requests/:requestId/anonymization-dry-run",
    requireDbPermission("compliance:diagnose"),
    requirePlatformSuperadmin("lgpd_request_platform_anonymization_dry_run", "lgpd_request"),
    asyncRoute(async (req, res) => {
      const dryRun = await getLgpdRequestStore().buildPlatformLgpdAnonymizationDryRun(req.security!, req.params.requestId);
      await recordPersistentAudit(req, "lgpd_request.anonymization_dry_run_generated", "lgpd_request", dryRun.request.id, {
        propertyId: dryRun.request.propertyId,
        requestType: dryRun.request.requestType,
        status: dryRun.request.status,
        subjectType: dryRun.request.subjectType,
        summary: dryRun.summary,
      });
      recordAuditEvent(req, "lgpd_request.anonymization_dry_run_generated", "lgpd_request", dryRun.request.id, {
        propertyId: dryRun.request.propertyId,
        requestType: dryRun.request.requestType,
        status: dryRun.request.status,
        subjectType: dryRun.request.subjectType,
        summary: dryRun.summary,
      });
      res.json({ dryRun });
    }),
  );

  app.get(
    "/api/platform/lgpd/requests/:requestId/anonymization-dry-run",
    requireDbPermission("compliance:diagnose"),
    requirePlatformSuperadmin("lgpd_request_platform_anonymization_dry_run", "lgpd_request"),
    asyncRoute(async (req, res) => {
      const dryRun = await getLgpdRequestStore().buildPlatformLgpdAnonymizationDryRun(req.security!, req.params.requestId);
      await recordPersistentAudit(req, "lgpd_request.anonymization_dry_run_generated", "lgpd_request", dryRun.request.id, {
        propertyId: dryRun.request.propertyId,
        requestType: dryRun.request.requestType,
        status: dryRun.request.status,
        subjectType: dryRun.request.subjectType,
        summary: dryRun.summary,
      });
      recordAuditEvent(req, "lgpd_request.anonymization_dry_run_generated", "lgpd_request", dryRun.request.id, {
        propertyId: dryRun.request.propertyId,
        requestType: dryRun.request.requestType,
        status: dryRun.request.status,
        subjectType: dryRun.request.subjectType,
        summary: dryRun.summary,
      });
      res.json({ dryRun });
    }),
  );

  app.get(
    "/api/platform/lgpd/requests/:requestId",
    requireDbPermission("compliance:diagnose"),
    requirePlatformSuperadmin("lgpd_request_platform_read", "lgpd_request"),
    asyncRoute(async (req, res) => {
      const detail = await getLgpdRequestStore().getPlatformLgpdRequest(req.security!, req.params.requestId);
      await recordPersistentAudit(req, "lgpd_request.platform_read", "lgpd_request", detail.request.id, {
        propertyId: detail.request.propertyId,
        status: detail.request.status,
        eventCount: detail.events.length,
      });
      recordAuditEvent(req, "lgpd_request.platform_read", "lgpd_request", detail.request.id, {
        propertyId: detail.request.propertyId,
        status: detail.request.status,
        eventCount: detail.events.length,
      });
      res.json(detail);
    }),
  );

  app.patch(
    "/api/platform/lgpd/requests/:requestId/status",
    requireDbPermission("compliance:diagnose"),
    requirePlatformSuperadmin("lgpd_request_platform_status_update", "lgpd_request"),
    asyncRoute(async (req, res) => {
      const before = await getLgpdRequestStore().getPlatformLgpdRequest(req.security!, req.params.requestId);
      const detail = await getLgpdRequestStore().updatePlatformLgpdRequestStatus(req.security!, req.params.requestId, req.body || {});
      const action =
        detail.request.status === "rejected"
          ? "lgpd_request.rejected"
          : detail.request.status === "completed"
            ? "lgpd_request.completed"
            : "lgpd_request.status_changed";
      await recordPersistentAudit(req, action, "lgpd_request", detail.request.id, {
        propertyId: detail.request.propertyId,
        fromStatus: before.request.status,
        toStatus: detail.request.status,
        requestType: detail.request.requestType,
      });
      recordAuditEvent(req, action, "lgpd_request", detail.request.id, {
        propertyId: detail.request.propertyId,
        fromStatus: before.request.status,
        toStatus: detail.request.status,
        requestType: detail.request.requestType,
      });
      res.json(detail);
    }),
  );

  // --- Commercial Request Routes ---

  app.get(
    "/api/properties/:propertyId/commercial-requests",
    requireDbPropertyAccess,
    requireDbPermission("commercial:read"),
    asyncRoute(async (req, res) => {
      const limit = Number(req.query.limit || 50);
      const requests = await getCommercialRequestStore().listForProperty(req.security!, req.params.propertyId, limit);
      await recordPersistentAudit(req, "commercial_requests_read", "commercial_request", undefined, {
        propertyId: req.params.propertyId,
        count: requests.length,
      });
      res.json({ requests });
    }),
  );

  app.post(
    "/api/properties/:propertyId/commercial-requests",
    requireDbPropertyAccess,
    requireDbPermission("commercial:write"),
    asyncRoute(async (req, res) => {
      const request = await getCommercialRequestStore().create(req.security!, req.params.propertyId, {
        requestedModule: req.body?.requestedModule || req.body?.requested_module || req.body?.requestedAddon || req.body?.requested_addon,
        requestedPlan: req.body?.requestedPlan || req.body?.requested_plan || null,
        message: req.body?.message || null,
        sourcePage: req.body?.sourcePage || req.body?.source_page || null,
      });
      await recordPersistentAudit(req, "commercial_request_created", "commercial_request", request.id, {
        propertyId: request.propertyId,
        requestedModule: request.requestedModule,
        requestedPlan: request.requestedPlan,
        status: request.status,
      });
      res.status(201).json({ request });
    }),
  );

  app.get(
    "/api/platform/commercial-requests",
    requireDbPermission("commercial:diagnose"),
    requirePlatformSuperadmin("commercial_requests_platform_read", "commercial_request"),
    asyncRoute(async (req, res) => {
      const limit = Number(req.query.limit || 100);
      const requests = await getCommercialRequestStore().listPlatform(req.security!, limit);
      await recordPersistentAudit(req, "commercial_requests_platform_read", "commercial_request", undefined, {
        count: requests.length,
      });
      res.json({ requests });
    }),
  );

  app.patch(
    "/api/platform/commercial-requests/:requestId",
    requireDbPermission("commercial:diagnose"),
    requirePlatformSuperadmin("commercial_request_status_update", "commercial_request"),
    asyncRoute(async (req, res) => {
      const request = await getCommercialRequestStore().updatePlatform(req.security!, req.params.requestId, {
        status: req.body?.status,
        message: req.body?.message,
      });
      await recordPersistentAudit(req, "commercial_request_status_updated", "commercial_request", request.id, {
        propertyId: request.propertyId,
        requestedModule: request.requestedModule,
        status: request.status,
      });
      res.json({ request });
    }),
  );

  // --- Platform Console — internal Roomix users (OWNER/SUPER_ADMIN/EMPLOYEE) ---
  //
  // Production contract for internal-user management. Authorization is
  // enforced from persisted account_type/security_role, never from SPA-only
  // state. Mutations bump session_version, revoke active auth_sessions, and
  // write an audit trail with actor, target and before/after snapshots.
  app.get(
    "/api/platform/internal-users",
    requirePlatformSuperadmin("platform_internal_users_list", "platform_console"),
    asyncRoute(async (req, res) => {
      const result = await getInternalUsersStore().listMembers(req.security!);
      await recordPersistentAudit(req, "platform_internal_users.listed", "platform_console", "internal-users", {
        activeCount: result.activeCount,
        count: result.members.length,
      });
      res.json({ ...result, ts: new Date().toISOString() });
    }),
  );

  app.get(
    "/api/platform/internal-users/invites",
    requirePlatformSuperadmin("platform_internal_users_invites_list", "platform_console"),
    asyncRoute(async (req, res) => {
      const result = await getInternalUsersStore().listInvites(req.security!);
      await recordPersistentAudit(
        req,
        "platform_internal_users.invites_listed",
        "platform_console",
        "internal-user-invites",
        { count: result.invites.length },
      );
      res.json({ ...result, ts: new Date().toISOString() });
    }),
  );

  app.post(
    "/api/platform/internal-users",
    requirePlatformSuperadmin("platform_internal_users_create", "platform_console"),
    asyncRoute(async (req, res) => {
      const result = await getInternalUsersStore().createInvite(req.security!, {
        email: req.body?.email,
        name: req.body?.name,
        accountType: req.body?.accountType,
        securityRole: req.body?.securityRole,
        propertyIds: Array.isArray(req.body?.propertyIds) ? req.body.propertyIds : undefined,
      });
      await auditInternalUserMutation(req, "platform_internal_users.invite_created", result, req.body?.reason);
      res.status(201).json({ invite: result.user, user: result.user, ts: new Date().toISOString() });
    }),
  );

  app.patch(
    "/api/platform/internal-users/:userId/role",
    requirePlatformSuperadmin("platform_internal_users_role_update", "platform_console"),
    asyncRoute(async (req, res) => {
      const result = await getInternalUsersStore().updateRole(req.security!, req.params.userId, {
        accountType: req.body?.accountType,
        securityRole: req.body?.securityRole,
        propertyIds: Array.isArray(req.body?.propertyIds) ? req.body.propertyIds : undefined,
      });
      await auditInternalUserMutation(req, "platform_internal_users.role_updated", result, req.body?.reason);
      res.json({ user: result.user, sessionsRevoked: result.sessionsRevoked, ts: new Date().toISOString() });
    }),
  );

  app.post(
    "/api/platform/internal-users/:userId/suspend",
    requirePlatformSuperadmin("platform_internal_users_suspend", "platform_console"),
    asyncRoute(async (req, res) => {
      const result = await getInternalUsersStore().suspend(req.security!, req.params.userId);
      await auditInternalUserMutation(req, "platform_internal_users.suspended", result, req.body?.reason);
      res.json({ user: result.user, sessionsRevoked: result.sessionsRevoked, ts: new Date().toISOString() });
    }),
  );

  app.post(
    "/api/platform/internal-users/:userId/reactivate",
    requirePlatformSuperadmin("platform_internal_users_reactivate", "platform_console"),
    asyncRoute(async (req, res) => {
      const result = await getInternalUsersStore().reactivate(req.security!, req.params.userId);
      await auditInternalUserMutation(req, "platform_internal_users.reactivated", result, req.body?.reason);
      res.json({ user: result.user, sessionsRevoked: result.sessionsRevoked, ts: new Date().toISOString() });
    }),
  );

  app.post(
    "/api/platform/internal-users/:userId/revoke",
    requirePlatformSuperadmin("platform_internal_users_revoke", "platform_console"),
    asyncRoute(async (req, res) => {
      const result = await getInternalUsersStore().revoke(req.security!, req.params.userId);
      await auditInternalUserMutation(req, "platform_internal_users.revoked", result, req.body?.reason);
      res.json({ user: result.user, sessionsRevoked: result.sessionsRevoked, ts: new Date().toISOString() });
    }),
  );

  app.get(
    "/api/platform/internal-users/:userId/audit",
    requirePlatformSuperadmin("platform_internal_users_audit", "platform_console"),
    asyncRoute(async (req, res) => {
      const limit = Math.max(1, Math.min(200, Number(req.query.limit || 50)));
      const events = await getInternalUsersStore().listAudit(req.security!, req.params.userId, limit);
      await recordPersistentAudit(req, "platform_internal_users.audit_viewed", "user", req.params.userId, {
        count: events.length,
      });
      res.json({ events, count: events.length, limit, ts: new Date().toISOString() });
    }),
  );

  // --- Platform Console — invite management (superadmin-only) ---
  //
  // The companion `POST /api/platform/auth/first-access` is registered
  // earlier in this file, BEFORE the global authentication middleware,
  // so invited operators with no session can still claim their access.
  //
  // The endpoints below are gated by `requirePlatformSuperadmin` — only
  // active superadmins can create/list pending invites.
  //
  // List invites awaiting first access. Superadmin-only — used by the
  // "Equipe" panel inside the Platform Console.
  app.get(
    "/api/platform/console/invites",
    requirePlatformSuperadmin("platform_console_invites_list", "platform_console"),
    asyncRoute(async (req, res) => {
      const { openRoomixDatabase } = await import("./server/db/database.ts");
      const db = openRoomixDatabase();
      try {
        const rows = db
          .prepare(
            `SELECT email, name, security_role, status, created_at, updated_at
             FROM users
             WHERE status = 'invited' AND password_hash = 'pending'
             ORDER BY updated_at DESC
             LIMIT 100`,
          )
          .all() as Array<{
            email: string;
            name: string;
            security_role: string;
            status: string;
            created_at: string;
            updated_at: string;
          }>;
        await recordPersistentAudit(req, "platform_console.invites_listed", "platform_console", "invites", {
          count: rows.length,
        });
        res.json({
          invites: rows.map((r) => ({
            email: r.email,
            name: r.name,
            role: r.security_role,
            createdAt: r.created_at,
            updatedAt: r.updated_at,
          })),
        });
      } finally {
        db.close();
      }
    }),
  );

  // Create a new invite (or refresh an existing one). Superadmin-only.
  // Body: { email, name? }.
  app.post(
    "/api/platform/console/invites",
    requirePlatformSuperadmin("platform_console_invite_create", "platform_console"),
    asyncRoute(async (req, res) => {
      const rawEmail = String(req.body?.email || "");
      const email = normalizeAuthEmail(rawEmail);
      const name = String(req.body?.name || "").trim();
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        sendError(res, 400, "INVALID_EMAIL");
        return;
      }
      const { openRoomixDatabase } = await import("./server/db/database.ts");
      const db = openRoomixDatabase();
      try {
        const tenantId = "tenant-roomix-qa";
        const existing = db
          .prepare(`SELECT id, status, password_hash FROM users WHERE tenant_id = ? AND email = ?`)
          .get(tenantId, email) as { id: string; status: string; password_hash: string } | undefined;

        if (existing && existing.status === "active" && existing.password_hash !== "pending") {
          sendError(res, 409, "ALREADY_ACTIVE");
          return;
        }

        const userId = existing?.id || `user-roomix-console-invite-${nodeCrypto.randomBytes(6).toString("hex")}`;
        const fallbackName = email.split("@")[0].replace(/[._-]+/g, " ");
        db.prepare(
          `INSERT INTO users (id, tenant_id, email, name, password_hash, security_role, status, session_version, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'pending', 'SUPER_ADMIN_ROOMIX', 'invited', 1, ?, ?)
           ON CONFLICT(tenant_id, email) DO UPDATE SET
             password_hash = 'pending',
             security_role = 'SUPER_ADMIN_ROOMIX',
             status = 'invited',
             updated_at = excluded.updated_at`,
        ).run(userId, tenantId, email, name || fallbackName, new Date().toISOString(), new Date().toISOString());

        await recordPersistentAudit(req, "platform_console.invite_created", "user", userId, {
          emailDomain: email.split("@")[1],
        });
        res.json({
          invite: {
            email,
            name: name || fallbackName,
            role: "SUPER_ADMIN_ROOMIX",
            createdAt: new Date().toISOString(),
          },
        });
      } finally {
        db.close();
      }
    }),
  );

  // --- Platform Console — provision a CLIENT account (superadmin-only) ---
  //
  // A superadmin creates a tenant-scoped CLIENT (operator) account and gets
  // back a token-based invite link the client uses to set their own password
  // (POST /api/auth/accept-invite). Distinct from the console self-claim
  // (/api/platform/console/invites): that creates SUPER_ADMIN_ROOMIX operators
  // who type their own email+password; THIS creates ordinary tenant operators
  // who never become superadmins and are never forced into MFA.
  //
  // No email provider yet, so the response RETURNS the link + token so the
  // superadmin can deliver it manually. When EMAIL_PROVIDER is wired we send it
  // automatically and can stop returning the raw token.
  //
  // Body: { email, name?, role?, tenantId? }
  //   role     defaults to TENANT_OWNER; SUPER_ADMIN_ROOMIX is rejected here.
  //   tenantId defaults to the acting superadmin's tenant (tenant-scoped).
  //
  // Least-privilege guard: accept-invite grants user_property_access for ALL
  // properties of the tenant (tenant-wide), which is only correct for the
  // account owner. So for now we ONLY allow TENANT_OWNER here and reject the
  // reduced roles (PROPERTY_ADMIN/MANAGER/FRONT_DESK/HOUSEKEEPING/FINANCE/VIEWER)
  // with INVITE_ROLE_NOT_SUPPORTED — otherwise a reduced-role invitee would be
  // over-provisioned across every property of the tenant.
  // FOLLOW-UP: add a per-property scope (propertyIds allowlist) to the emission
  // endpoint + accept-invite grant, then re-enable the reduced roles below.
  const INVITE_CLIENT_ROLES = new Set([
    "TENANT_OWNER",
  ]);
  app.post(
    "/api/platform/clients/accounts",
    requirePlatformSuperadmin("platform_client_account_create", "platform_console"),
    asyncRoute(async (req, res) => {
      const rawEmail = String(req.body?.email || "");
      const email = normalizeAuthEmail(rawEmail);
      const name = String(req.body?.name || "").trim();
      const requestedRole = String(req.body?.role || "TENANT_OWNER").trim().toUpperCase();
      const tenantId = String(req.body?.tenantId || req.security?.tenantId || "tenant-roomix-qa").trim();

      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        sendError(res, 400, "INVALID_EMAIL");
        return;
      }
      // Reduced operator roles are a real product concept but cannot be safely
      // provisioned until per-property scoping lands (see INVITE_CLIENT_ROLES
      // note above). Reject them with a distinct, clear error so the caller
      // knows it is a not-yet-supported path, not a typo.
      const REDUCED_INVITE_ROLES = new Set([
        "PROPERTY_ADMIN",
        "MANAGER",
        "FRONT_DESK",
        "HOUSEKEEPING",
        "FINANCE",
        "VIEWER",
      ]);
      if (REDUCED_INVITE_ROLES.has(requestedRole)) {
        sendError(res, 400, "INVITE_ROLE_NOT_SUPPORTED");
        return;
      }
      if (requestedRole === "SUPER_ADMIN_ROOMIX" || !INVITE_CLIENT_ROLES.has(requestedRole)) {
        // Superadmins are provisioned via /api/platform/console/invites, not here.
        sendError(res, 400, "INVALID_ROLE");
        return;
      }
      if (!tenantId) {
        sendError(res, 400, "TENANT_REQUIRED");
        return;
      }

      const provider = getDatabaseProvider();
      const { openRoomixDatabase, openPostgresPool, closePostgresPool } = await import(
        "./server/db/database.ts"
      );
      const fallbackName = email.split("@")[0].replace(/[._-]+/g, " ");
      const resolvedName = name || fallbackName;
      const nowIsoTs = new Date().toISOString();

      type ExistingRow = { id: string; status: string; password_hash: string };
      const upsertInvitedUser = async (): Promise<{ userId: string; conflict: boolean }> => {
        if (provider === "postgres") {
          const pool = openPostgresPool();
          try {
            const existingRes = await pool.query<ExistingRow>(
              `SELECT id, status, password_hash FROM users WHERE tenant_id = $1 AND email = $2 LIMIT 1`,
              [tenantId, email],
            );
            const existing = existingRes.rows[0];
            if (existing && existing.status === "active" && existing.password_hash !== "pending") {
              return { userId: existing.id, conflict: true };
            }
            const userId = existing?.id || `user-roomix-client-${nodeCrypto.randomBytes(6).toString("hex")}`;
            await pool.query(
              `INSERT INTO users (id, tenant_id, email, name, password_hash, security_role, status, session_version, created_at, updated_at)
               VALUES ($1, $2, $3, $4, 'pending', $5, 'invited', 1, $6, $6)
               ON CONFLICT (tenant_id, email) DO UPDATE SET
                 password_hash = 'pending',
                 security_role = EXCLUDED.security_role,
                 status = 'invited',
                 name = EXCLUDED.name,
                 updated_at = EXCLUDED.updated_at`,
              [userId, tenantId, email, resolvedName, requestedRole, nowIsoTs],
            );
            return { userId, conflict: false };
          } finally {
            await closePostgresPool(pool).catch(() => undefined);
          }
        }
        const db = openRoomixDatabase();
        try {
          const existing = db
            .prepare(`SELECT id, status, password_hash FROM users WHERE tenant_id = ? AND email = ?`)
            .get(tenantId, email) as ExistingRow | undefined;
          if (existing && existing.status === "active" && existing.password_hash !== "pending") {
            return { userId: existing.id, conflict: true };
          }
          const userId = existing?.id || `user-roomix-client-${nodeCrypto.randomBytes(6).toString("hex")}`;
          db.prepare(
            `INSERT INTO users (id, tenant_id, email, name, password_hash, security_role, status, session_version, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'pending', ?, 'invited', 1, ?, ?)
             ON CONFLICT(tenant_id, email) DO UPDATE SET
               password_hash = 'pending',
               security_role = excluded.security_role,
               status = 'invited',
               name = excluded.name,
               updated_at = excluded.updated_at`,
          ).run(userId, tenantId, email, resolvedName, requestedRole, nowIsoTs, nowIsoTs);
          return { userId, conflict: false };
        } finally {
          try { db.close(); } catch { /* ignore */ }
        }
      };

      let upsert: { userId: string; conflict: boolean };
      try {
        upsert = await upsertInvitedUser();
      } catch (err) {
        console.error("[client-invite] account provisioning failed:", err);
        sendError(res, 500, "CLIENT_ACCOUNT_CREATE_FAILED");
        return;
      }
      if (upsert.conflict) {
        sendError(res, 409, "ALREADY_ACTIVE");
        return;
      }

      // Issue the single-use invite token. Plaintext is returned ONCE here so
      // the superadmin can forward the link until email delivery is wired.
      const issued = await getClientInviteStore().issueInvite({
        userId: upsert.userId,
        tenantId,
        email,
        invitedBy: req.security?.actorUserId,
        requestedIp: getClientIp(req),
        userAgent: String(req.headers["user-agent"] || ""),
      });

      const appBase = (
        process.env.VITE_APP_URL ||
        process.env.FRONTEND_ORIGIN ||
        process.env.VITE_PLATFORM_CONSOLE_URL ||
        ""
      )
        .trim()
        .replace(/\/$/, "");
      // Query param name MUST match the frontend's APP_INVITE_QUERY_PARAM
      // ("token") in src/App.tsx (readInviteTokenFromLocation), otherwise the
      // official link never opens AcceptInviteScreen.
      const inviteLink = appBase
        ? `${appBase}/?token=${encodeURIComponent(issued.token)}`
        : `(set VITE_APP_URL to build the full invite link)`;

      // Try to send via the configured provider (no-op/neutral when unset).
      const emailResult = await sendEmail({
        to: email,
        subject: "Roomix · Ative sua conta",
        text:
          `Olá ${resolvedName},\n\n` +
          "Uma conta foi criada para você no Roomix. Use o link abaixo para definir sua senha e entrar:\n\n" +
          `${inviteLink}\n\n` +
          "Por segurança, este link expira em algumas horas e só pode ser usado uma vez.",
      }).catch(() => ({ delivered: false, provider: "disabled" as const, reason: "send_failed" }));

      await recordPersistentAudit(req, "platform_client_account_created", "user", upsert.userId, {
        emailDomain: email.split("@")[1],
        role: requestedRole,
        tenantId,
        inviteId: issued.id,
        expiresAt: issued.expiresAt.toISOString(),
        emailDelivered: emailResult.delivered,
        emailProvider: emailResult.provider,
      });

      res.json({
        account: {
          userId: upsert.userId,
          email,
          name: resolvedName,
          role: requestedRole,
          tenantId,
          status: "invited",
        },
        invite: {
          // Returned for manual delivery until EMAIL_PROVIDER is configured.
          // Once email is live, drop `token` and rely on `emailDelivered`.
          token: issued.token,
          link: inviteLink,
          expiresAt: issued.expiresAt.toISOString(),
          emailDelivered: emailResult.delivered,
        },
      });
    }),
  );

  // --- Platform Console — Team Roomix (superadmin-only) ---
  //
  // Lists ACTIVE operators of the Roomix Platform Console and lets a
  // superadmin SUSPEND any of them. Suspending sets status='suspended'
  // and bumps session_version so existing cookies are immediately
  // invalidated. We never delete user rows (audit trail), we never
  // expose password_hash / mfa secrets, and three guards protect the
  // dangerous path:
  //   • the operator cannot suspend their own account;
  //   • the operator cannot suspend the LAST remaining active superadmin;
  //   • all mutations are audit-logged.
  app.get(
    "/api/platform/team/active",
    requirePlatformSuperadmin("platform_team_list", "platform_console"),
    asyncRoute(async (req, res) => {
      const { openRoomixDatabase } = await import("./server/db/database.ts");
      const db = openRoomixDatabase();
      try {
        const rows = db
          .prepare(
            `SELECT id, email, name, security_role, status, created_at, updated_at
             FROM users
             WHERE security_role = 'SUPER_ADMIN_ROOMIX'
               AND status IN ('active', 'suspended')
               AND password_hash != 'pending'
             ORDER BY status ASC, name ASC
             LIMIT 200`,
          )
          .all() as Array<{
            id: string;
            email: string;
            name: string;
            security_role: string;
            status: string;
            created_at: string;
            updated_at: string;
          }>;
        const activeCount = rows.filter((r) => r.status === "active").length;
        await recordPersistentAudit(req, "platform_team_list", "platform_console", "team", {
          activeCount,
          suspendedCount: rows.length - activeCount,
        });
        res.json({
          members: rows.map((r) => ({
            id: r.id,
            email: r.email,
            name: r.name,
            role: r.security_role,
            status: r.status,
            createdAt: r.created_at,
            updatedAt: r.updated_at,
            // True when this row is the operator currently making the
            // request — the UI uses it to hide the "Suspender" button
            // for their own account.
            isSelf: r.id === req.security?.actorUserId,
          })),
          activeCount,
          ts: new Date().toISOString(),
        });
      } finally {
        db.close();
      }
    }),
  );

  app.post(
    "/api/platform/team/:userId/suspend",
    requirePlatformSuperadmin("platform_team_suspend", "platform_console"),
    asyncRoute(async (req, res) => {
      const targetId = String(req.params.userId || "").trim();
      if (!targetId) {
        sendError(res, 400, "USER_ID_REQUIRED");
        return;
      }
      const security = req.security!;
      if (targetId === security.actorUserId) {
        await recordPersistentAudit(req, "platform_team_suspend_denied", "user", targetId, {
          reason: "cannot_suspend_self",
        });
        sendError(res, 400, "CANNOT_SUSPEND_SELF");
        return;
      }
      const { openRoomixDatabase } = await import("./server/db/database.ts");
      const db = openRoomixDatabase();
      try {
        const target = db
          .prepare(
            `SELECT id, email, name, security_role, status FROM users WHERE id = ? AND password_hash != 'pending'`,
          )
          .get(targetId) as
          | { id: string; email: string; name: string; security_role: string; status: string }
          | undefined;
        if (!target) {
          sendError(res, 404, "USER_NOT_FOUND");
          return;
        }
        if (target.security_role !== "SUPER_ADMIN_ROOMIX") {
          sendError(res, 400, "NOT_AN_OPERATOR");
          return;
        }
        if (target.status === "suspended") {
          // Idempotent — already suspended.
          res.json({
            user: { id: target.id, email: target.email, status: "suspended" },
            previous: "suspended",
            activeRemaining: -1,
            ts: new Date().toISOString(),
          });
          return;
        }

        // Last-active guard — count OTHER active superadmins before
        // applying the mutation.
        const activeOthers = db
          .prepare(
            `SELECT COUNT(*) as n FROM users
             WHERE security_role = 'SUPER_ADMIN_ROOMIX'
               AND status = 'active'
               AND password_hash != 'pending'
               AND id != ?`,
          )
          .get(targetId) as { n: number };
        if (activeOthers.n === 0) {
          await recordPersistentAudit(req, "platform_team_suspend_denied", "user", targetId, {
            reason: "last_active_superadmin",
          });
          sendError(res, 400, "LAST_ACTIVE_SUPERADMIN");
          return;
        }

        // Apply: status=suspended + bump session_version (revokes cookies).
        db.prepare(
          `UPDATE users
           SET status = 'suspended', session_version = session_version + 1, updated_at = ?
           WHERE id = ?`,
        ).run(new Date().toISOString(), targetId);

        await recordPersistentAudit(req, "platform_team_suspend", "user", targetId, {
          targetEmailDomain: target.email.split("@")[1],
          previousStatus: target.status,
        });
        recordAuditEvent(req, "platform_team_suspend", "user", targetId, {
          previousStatus: target.status,
        });

        res.json({
          user: { id: targetId, email: target.email, status: "suspended" },
          previous: target.status,
          activeRemaining: activeOthers.n,
          ts: new Date().toISOString(),
        });
      } finally {
        db.close();
      }
    }),
  );

  app.post(
    "/api/platform/team/:userId/reactivate",
    requirePlatformSuperadmin("platform_team_reactivate", "platform_console"),
    asyncRoute(async (req, res) => {
      const targetId = String(req.params.userId || "").trim();
      if (!targetId) {
        sendError(res, 400, "USER_ID_REQUIRED");
        return;
      }
      const { openRoomixDatabase } = await import("./server/db/database.ts");
      const db = openRoomixDatabase();
      try {
        const target = db
          .prepare(
            `SELECT id, email, status FROM users WHERE id = ? AND password_hash != 'pending'`,
          )
          .get(targetId) as { id: string; email: string; status: string } | undefined;
        if (!target) {
          sendError(res, 404, "USER_NOT_FOUND");
          return;
        }
        db.prepare(`UPDATE users SET status = 'active', updated_at = ? WHERE id = ?`).run(
          new Date().toISOString(),
          targetId,
        );
        await recordPersistentAudit(req, "platform_team_reactivate", "user", targetId, {
          previousStatus: target.status,
        });
        res.json({ user: { id: targetId, email: target.email, status: "active" }, ts: new Date().toISOString() });
      } finally {
        db.close();
      }
    }),
  );

  // --- Platform Console — Channel Manager global actions (superadmin) ---
  //
  // Operator-initiated actions like "Testar webhook", "Replay outbox"
  // e "Reprocessar tudo" landed on this endpoint. The CM bridge is
  // not wired yet, so the endpoint honestly returns 501 NOT_IMPLEMENTED
  // for mutations — but it ALWAYS records an audit log entry capturing
  // the operator's intent. "Testar webhook" runs the same readiness
  // check the SaaS dev-server already exposes via /api/health and
  // returns the channel mode honestly (mock / homologation / ... ).
  //
  // This pattern keeps the UI buttons real (every click hits the
  // backend, every action is auditable) without faking a success
  // while the bridge is still in homologation.
  app.post(
    "/api/platform/channel-manager/action",
    requirePlatformSuperadmin("platform_channel_manager_action", "channel_manager"),
    asyncRoute(async (req, res) => {
      const rawAction = String(req.body?.action || "").trim().toLowerCase();
      const note = String(req.body?.note || "").trim().slice(0, 500);
      const validActions = ["test-webhook", "replay-outbox", "reprocess-all"];
      if (!validActions.includes(rawAction)) {
        sendError(res, 400, "CHANNEL_MANAGER_ACTION_INVALID");
        return;
      }

      const channelMode = readChannelManagerMode();
      const outboxEnabled =
        channelMode === "api" &&
        String(process.env.CHANNEL_MANAGER_OUTBOX_WORKER_ENABLED || "false") === "true";

      await recordPersistentAudit(req, "platform_channel_manager_action", "channel_manager", rawAction, {
        action: rawAction,
        noteProvided: note.length > 0,
        channelMode,
        outboxEnabled,
      });
      recordAuditEvent(req, "platform_channel_manager_action", "channel_manager", rawAction, {
        action: rawAction,
        channelMode,
      });

      // "Testar webhook" reports the current homologation state — it
      // does NOT touch an external OTA. Safe.
      if (rawAction === "test-webhook") {
        res.json({
          ok: true,
          action: rawAction,
          channelMode,
          outboxEnabled,
          message: `Channel Manager está em modo "${channelMode}" — OTA real OFF. Nenhuma chamada externa foi feita.`,
          ts: new Date().toISOString(),
        });
        return;
      }

      // Mutations (replay-outbox, reprocess-all) require the CM bridge
      // which is not connected yet. Honest 501 with explanation —
      // never a fake success.
      sendError(res, 501, "CHANNEL_MANAGER_BRIDGE_NOT_CONNECTED");
    }),
  );

  // --- Platform Console — global overbookings (aggregator, superadmin) ---
  //
  // Joins per-property incidents into a single list so the Console can
  // render a global "Overbookings" view. Per-incident mutations
  // (resolve, ignore, relocate) keep using the existing per-property
  // endpoints under /api/properties/:propertyId/overbooking/* — this
  // aggregator is read-only.
  app.get(
    "/api/platform/overbookings",
    requirePlatformSuperadmin("platform_overbookings_list", "overbooking_incident"),
    asyncRoute(async (req, res) => {
      const security = req.security!;
      const statusFilter =
        req.query.status === "open" ||
        req.query.status === "resolved" ||
        req.query.status === "ignored"
          ? (req.query.status as "open" | "resolved" | "ignored")
          : undefined;

      let properties: Awaited<ReturnType<ReturnType<typeof getInventoryStore>["listProperties"]>> = [];
      try {
        properties = await getInventoryStore().listProperties(security);
      } catch (err) {
        // eslint-disable-next-line no-console
        console.error("[platform_overbookings] listProperties failed:", err);
      }

      const store = getOverbookingIncidentStore();
      // Cap the iteration so a tenant with hundreds of properties does
      // not freeze the aggregator. UI can refine later via filters.
      const sample = properties.slice(0, 100);

      const enriched: Array<{
        id: string;
        propertyId: string;
        propertyName: string;
        propertyCity: string | null;
        status: string;
        severity: string;
        unit: string | null;
        channel: string | null;
        period: string | null;
        incoming: string | null;
        existing: string | null;
        createdAt: string;
        resolvedAt: string | null;
        resolvedBy: string | null;
      }> = [];

      await Promise.all(
        sample.map(async (p) => {
          try {
            const incidents = await store.listOverbookingIncidents(security, p.id, {
              status: statusFilter,
              limit: 100,
            });
            for (const incident of incidents) {
              enriched.push({
                id: incident.id,
                propertyId: p.id,
                propertyName: p.name,
                propertyCity: p.city ?? null,
                status: incident.status,
                severity: (incident as { severity?: string }).severity || "warn",
                unit: (incident as { roomLabel?: string | null }).roomLabel ?? null,
                channel: (incident as { sourceChannel?: string | null }).sourceChannel ?? null,
                period: (incident as { period?: string | null }).period ?? null,
                incoming: (incident as { incomingReservationId?: string | null }).incomingReservationId ?? null,
                existing: (incident as { existingReservationId?: string | null }).existingReservationId ?? null,
                createdAt: (incident as { createdAt?: string }).createdAt || new Date().toISOString(),
                resolvedAt: (incident as { resolvedAt?: string | null }).resolvedAt ?? null,
                resolvedBy: (incident as { resolvedByUserId?: string | null }).resolvedByUserId ?? null,
              });
            }
          } catch {
            // ignore per-property error to keep the aggregate robust
          }
        }),
      );

      // Stable ordering: most-recent first.
      enriched.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

      const openCount = enriched.filter((e) => e.status === "open").length;
      const resolvedCount = enriched.filter((e) => e.status === "resolved").length;
      const ignoredCount = enriched.filter((e) => e.status === "ignored").length;

      await recordPersistentAudit(req, "platform_overbookings_list", "overbooking_incident", "platform", {
        propertyCount: sample.length,
        incidentCount: enriched.length,
        openCount,
      });

      res.json({
        incidents: enriched,
        totals: {
          open: openCount,
          resolved: resolvedCount,
          ignored: ignoredCount,
          all: enriched.length,
        },
        ts: new Date().toISOString(),
      });
    }),
  );

  // --- Platform Console — global audit logs (read-only, superadmin) ---
  //
  // The Console "Logs & Auditoria" view needs a single feed of every
  // sensitive action across the platform. Per-property audit endpoints
  // already exist (/api/properties/:propertyId/audit-logs and
  // /api/security/audit), but this one is purpose-built for the
  // operator dashboard:
  //   • store-level filters: eventType, severity, propertyId, limit
  //   • post-query filters (computed in this handler because the
  //     persistent store does not support them yet): from/to ISO range,
  //     actor user id, "module" prefix (channel_manager_*, agent_*,
  //     platform_*, lgpd_*, fnrh_*…) and a `q` free-text needle that
  //     matches action / entityType / entityId / eventType
  //   • the read itself is audited so we keep a trail of who looked
  //     at what — including the filter set
  //
  // Tenant scope:
  //   • The route is gated by `requirePlatformSuperadmin` — only
  //     SUPER_ADMIN_ROOMIX passes (anyone else gets 403). Customer
  //     tenants NEVER reach this code path.
  //   • For the Roomix operator the default view is cross-tenant
  //     (global). An optional `?tenantId=` filter narrows the view to
  //     a single tenant when needed.
  //
  // No mutations — never. The Console never deletes nor edits audit
  // entries; it only reads.
  app.get(
    "/api/platform/audit-logs",
    requirePlatformSuperadmin("platform_audit_logs_read", "audit"),
    asyncRoute(async (req, res) => {
      const rawLimit = Number(req.query.limit);
      const limit =
        Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.max(Math.floor(rawLimit), 1), 500) : 200;
      const eventTypeRaw = typeof req.query.eventType === "string" ? req.query.eventType.trim() : "";
      const severityRaw = typeof req.query.severity === "string" ? req.query.severity.trim() : "";
      const propertyIdRaw = typeof req.query.propertyId === "string" ? req.query.propertyId.trim() : "";
      // tenantId is OPTIONAL — superadmin sees everything by default,
      // can narrow to a single tenant on demand. We never inherit the
      // operator's own tenant_id silently (that would hide cross-tenant
      // events from a Roomix superadmin sitting in their own tenant).
      const tenantIdRaw = typeof req.query.tenantId === "string" ? req.query.tenantId.trim() : "";
      const actorRaw = typeof req.query.actor === "string" ? req.query.actor.trim() : "";
      const moduleRaw = typeof req.query.module === "string" ? req.query.module.trim().toLowerCase() : "";
      const qRaw = typeof req.query.q === "string" ? req.query.q.trim().toLowerCase() : "";
      const fromRaw = typeof req.query.from === "string" ? req.query.from.trim() : "";
      const toRaw = typeof req.query.to === "string" ? req.query.to.trim() : "";
      const allowedSeverity = new Set(["info", "warning", "error"]);
      // The "module" prefix maps to common eventType / action prefixes
      // we already use across the SaaS. Adding a new module here is
      // safe — anything we don't recognise becomes a literal prefix
      // match on eventType / action.
      const MODULE_PREFIX: Record<string, string[]> = {
        console: ["platform_"],
        saas: [], // matches anything that didn't fit other modules
        cm: ["channel_manager_", "channel_health_"],
        agent: ["agent_", "agents_"],
        lgpd: ["lgpd_"],
        fnrh: ["fnrh_"],
        billing: ["billing_", "commercial_", "payment_"],
        security: ["security_", "audit_", "auth_"],
      };
      const fromTs = fromRaw && !Number.isNaN(Date.parse(fromRaw)) ? Date.parse(fromRaw) : null;
      const toTs = toRaw && !Number.isNaN(Date.parse(toRaw)) ? Date.parse(toRaw) : null;

      let events: Awaited<ReturnType<ReturnType<typeof getAuthStore>["listAuditLogs"]>> = [];
      try {
        // Pull a wider window from the store so post-filters still
        // have material to work with. Capped at 500 anyway, but it
        // means a heavily-filtered query may return fewer than `limit`
        // rows — that's fine; the operator can broaden filters.
        //
        // NOTE: tenantId is only passed to the store when the operator
        // explicitly asked for it via ?tenantId=. The default (omitted)
        // gives the superadmin a global cross-tenant view.
        events = await getAuthStore().listAuditLogs({
          tenantId: tenantIdRaw || undefined,
          propertyId: propertyIdRaw || undefined,
          eventType: eventTypeRaw || undefined,
          severity: allowedSeverity.has(severityRaw)
            ? (severityRaw as "info" | "warning" | "error")
            : undefined,
          limit: 500,
        });
      } catch (err) {
        // eslint-disable-next-line no-console
        console.error("[platform_audit_logs] listAuditLogs failed:", err);
        events = [];
      }

      // Apply post-query filters (the store doesn't support them).
      const modulePrefixes = MODULE_PREFIX[moduleRaw];
      const filtered = events.filter((e) => {
        if (fromTs !== null && Date.parse(e.createdAt) < fromTs) return false;
        if (toTs !== null && Date.parse(e.createdAt) > toTs) return false;
        if (actorRaw && (e.actorUserId || "") !== actorRaw) return false;
        if (moduleRaw && modulePrefixes) {
          // explicit "saas" bucket = anything we couldn't classify
          if (moduleRaw === "saas") {
            const other = Object.entries(MODULE_PREFIX)
              .filter(([k]) => k !== "saas")
              .flatMap(([, prefixes]) => prefixes);
            const matchesAnyKnown = other.some(
              (p) => (e.eventType || "").startsWith(p) || (e.action || "").startsWith(p),
            );
            if (matchesAnyKnown) return false;
          } else if (modulePrefixes.length > 0) {
            const matches = modulePrefixes.some(
              (p) => (e.eventType || "").startsWith(p) || (e.action || "").startsWith(p),
            );
            if (!matches) return false;
          }
        }
        if (qRaw) {
          const hay = [
            e.action,
            e.eventType,
            e.entityType,
            e.entityId || "",
            e.actorUserId || "",
          ]
            .join(" ")
            .toLowerCase();
          if (!hay.includes(qRaw)) return false;
        }
        return true;
      });

      // Truncate back down to the operator-requested limit.
      const out = filtered.slice(0, limit);

      await recordPersistentAudit(req, "platform_audit_logs_read", "audit", "global", {
        count: out.length,
        filters: {
          tenantId: tenantIdRaw || null,
          eventType: eventTypeRaw || null,
          severity: allowedSeverity.has(severityRaw) ? severityRaw : null,
          propertyId: propertyIdRaw || null,
          actor: actorRaw || null,
          module: moduleRaw || null,
          from: fromTs !== null ? new Date(fromTs).toISOString() : null,
          to: toTs !== null ? new Date(toTs).toISOString() : null,
          qLen: qRaw.length,
          limit,
        },
      });
      recordAuditEvent(req, "platform_audit_logs_read", "audit", "global", {
        count: out.length,
      });

      res.json({
        events: out,
        count: out.length,
        limit,
        ts: new Date().toISOString(),
      });
    }),
  );

  // --- Platform Console — current session info (read-only, superadmin) ---
  //
  // Backs the "Minha sessão" modal in the Console profile menu. Returns
  // a sanitized snapshot of the operator's session: name, email, role,
  // creation/last-access timestamps, environment label, and a public
  // session expiry. No token, no cookie, no IP from headers, no PII
  // beyond what the operator already sees in their own profile chip.
  app.get(
    "/api/platform/session/me",
    requirePlatformSuperadmin("platform_session_me_read", "platform_console"),
    asyncRoute(async (req, res) => {
      const security = req.security!;
      // We never expose: raw cookies, session token, hashed token,
      // password hash, totp secrets, recovery codes — anything that
      // could be replayed.
      const channelMode = readChannelManagerMode();
      const isProduction = String(process.env.NODE_ENV || "development") === "production";
      await recordPersistentAudit(req, "platform_session_me_read", "platform_console", "session", {
        actorId: security.actorUserId,
      });
      res.json({
        user: {
          id: security.actorUserId,
          name: security.user?.name ?? null,
          email: security.user?.email ?? null,
          role: security.securityRole,
          tenantId: security.tenantId ?? null,
          mfaEnabled: Boolean(security.user?.mfaEnabled),
          mfaMethod: security.user?.mfaMethod ?? null,
        },
        session: {
          // We don't expose creation timestamp because the session
          // store doesn't surface it cheaply yet. The "first seen at"
          // for this request is enough for the modal and stays honest.
          firstSeenAt: new Date().toISOString(),
          environment: isProduction ? "production" : "homologation",
          channelManagerMode: channelMode,
        },
        guarantees: {
          otaReal: false,
          channelManagerProduction:
            channelMode === "api" &&
            String(process.env.CHANNEL_MANAGER_OUTBOX_WORKER_ENABLED || "false") === "true",
          gatewayReal: false,
          fnrhProduction: false,
        },
        ts: new Date().toISOString(),
      });
    }),
  );

  // --- Platform Console — integration status (read-only, superadmin) ---
  //
  // Returns a single payload describing what the Console can currently
  // see/control across the Roomix ecosystem. Each section reports its
  // own status so the UI can render honest "conectado / não conectado"
  // badges instead of guessing.
  app.get(
    "/api/platform/integration-status",
    requirePlatformSuperadmin("platform_console_integration_status", "platform_console"),
    asyncRoute(async (req, res) => {
      const inventoryStore = getInventoryStore();
      const security = req.security!;
      let propertyCount = 0;
      try {
        const props = await inventoryStore.listProperties(security);
        propertyCount = props.length;
      } catch {
        propertyCount = -1;
      }
      const inboundMode = readChannelManagerMode();
      const outboxEnabled =
        inboundMode === "api" &&
        String(process.env.CHANNEL_MANAGER_OUTBOX_WORKER_ENABLED || "false") === "true";
      const hmacConfigured = inboundMode !== "disabled" && Boolean(process.env.CHANNEL_MANAGER_WEBHOOK_SECRET);

      await recordPersistentAudit(req, "platform_console.integration_status_read", "platform_console", "integration", {
        propertyCount,
        inboundMode,
      });

      res.json({
        saas: {
          api: { status: "online", base: "/api" },
          auth: { status: "online", endpoints: ["/api/auth/login", "/api/auth/me", "/api/auth/logout"] },
          properties: {
            status: propertyCount >= 0 ? "connected" : "error",
            count: Math.max(propertyCount, 0),
            endpoint: "/api/properties",
          },
          overbookings: { status: "connected-per-property", endpoint: "/api/properties/:propertyId/overbookings" },
          billing: { status: "not-connected", endpoint: "/api/properties/:propertyId/billing/summary" },
          fnrh: { status: "not-connected" },
          auditLogs: { status: "connected", table: "audit_logs" },
        },
        channelManager: {
          bridge: { status: "not-connected", reason: "Bridge SaaS ↔ Channel Manager prototype ainda não wireada." },
          inboundMode,
          outboxWorker: outboxEnabled ? "enabled" : "off",
          otaReal: "off",
          hmacGate: hmacConfigured ? "configured" : "missing",
          mappings: { status: "not-connected" },
          inboundEvents: { status: "not-connected" },
        },
        agents: {
          registry: { count: 13, source: "frontend-registry" },
          // The runtime endpoint now serves REAL per-agent data (registry
          // fleet + real runs from agent_runs + real LLM status), so it is
          // reported connected instead of the previous "not-connected" stub.
          runtime: { status: "connected", endpoint: "/api/platform/agents/status" },
        },
        unavailable: ["billing", "fnrh", "channel-manager-bridge"],
        ts: new Date().toISOString(),
      });
    }),
  );

  // --- Platform Console — agents runtime (read-only, superadmin) ---
  //
  // The Console keeps a static agent registry on the frontend
  // (`src/platform-console/agents/agentRegistry.ts`) listing skills,
  // data sources, permissions and blocked-sensitive actions for every
  // Roomix agent. This endpoint contributes optional runtime overrides
  // (status, current task, action count) per agent.
  //
  // The operator can pause/resume an agent (PATCH /status). That intent
  // is volatile (in-memory, resets on process restart) and layers ON TOP
  // of the real per-agent data below. agentRunCount/agentLastRun remain
  // for the legacy /run-check + /config bookkeeping, but the status
  // endpoint no longer depends on them being populated — its truth comes
  // from the audit store (agent_runs), the registry and the real LLM.
  const agentStatusStore = new Map<string, "active" | "paused">();
  const agentRunCount = new Map<string, number>();
  const agentLastRun = new Map<string, string>();

  // The Console renders a FROURA of agents from its own static registry
  // (`src/platform-console/agents/agentRegistry.ts`). We mirror those ids
  // here so the backend can return real per-agent runtime for every card
  // the operator sees, instead of an empty array. This is an honest mirror
  // of the Console contract — not invented activity. Each entry maps the
  // fleet id to the SaaS chat-agent `agent_code`(s) whose real runs in the
  // `agent_runs` audit table count as that fleet agent's activity (when
  // none map, the agent is shown connected with a real zero).
  const CONSOLE_AGENT_FLEET: ReadonlyArray<{
    id: string;
    agentCodes: string[];
    scope: string;
  }> = [
    { id: "jarvis-orchestrator", agentCodes: [], scope: "global · multi-tenant" },
    { id: "operations-agent", agentCodes: ["roomix_property_ops_analyst"], scope: "todas as propriedades" },
    { id: "qa-health-agent", agentCodes: [], scope: "infra · superfície de API" },
    { id: "security-hardening-agent", agentCodes: ["roomix_security_auditor", "roomix_system_mapper"], scope: "perímetro Roomix" },
    { id: "database-tenant-isolation-agent", agentCodes: ["roomix_system_mapper"], scope: "DB schemas" },
    { id: "channel-manager-agent", agentCodes: [], scope: "OTA · homologation" },
    { id: "billing-agent", agentCodes: [], scope: "multi-tenant · financeiro" },
    { id: "fnrh-compliance-agent", agentCodes: [], scope: "propriedades BR · FNRH" },
    { id: "communication-agent", agentCodes: [], scope: "hóspedes · e-mail/WhatsApp" },
    { id: "commercial-agent", agentCodes: [], scope: "comercial" },
    { id: "customer-assistant-agent", agentCodes: ["roomix_client_assistant", "roomix_guide"], scope: "guest support" },
    { id: "frontend-design-agent", agentCodes: [], scope: "UI · A11y" },
    { id: "documentation-adr-agent", agentCodes: [], scope: "docs/adr/*" },
  ];

  app.get(
    "/api/platform/agents/status",
    requirePlatformSuperadmin("platform_console_agents_status", "platform_console"),
    asyncRoute(async (req, res) => {
      // REAL data sources (all from the SaaS backend / database):
      //   • the audit store (agent_runs) → real runs, mapped per agent for
      //     lastRun + actions24h (rolling 24h window).
      //   • getAgentLlmProviderStatus() → whether the LLM layer is really
      //     configured (NVIDIA/OpenAI-compatible), so the orchestrator's
      //     task text reflects reality instead of "aguardando runtime".
      //   • the operator pause overlay (in-memory) layered on top.
      // Runs are read once and bucketed by agent_code in JS (no per-agent
      // query). A genuinely idle agent reports a real zero — never faked.
      const runs = await listAgentCenterRuns({ limit: 100 }).catch(() => []);
      const llm = getAgentLlmProviderStatus();
      const llmLive = llm.status === "configured";
      const since = Date.now() - 24 * 60 * 60 * 1000;

      // Bucket real runs by SaaS agent_code: most-recent start + 24h count.
      const byCode = new Map<string, { lastRun: string | null; lastTs: number; actions24h: number }>();
      for (const run of runs) {
        const code = run.agent;
        if (!code) continue;
        const startedAt = run.startedAt || run.completedAt || null;
        const ts = startedAt ? Date.parse(startedAt) : NaN;
        const bucket = byCode.get(code) ?? { lastRun: null, lastTs: -1, actions24h: 0 };
        if (!Number.isNaN(ts)) {
          if (ts > bucket.lastTs) {
            bucket.lastTs = ts;
            bucket.lastRun = startedAt;
          }
          if (ts >= since) bucket.actions24h += 1;
        } else if (bucket.lastRun === null && startedAt) {
          bucket.lastRun = startedAt;
        }
        byCode.set(code, bucket);
      }

      const agents = CONSOLE_AGENT_FLEET.map((entry) => {
        const operatorState = agentStatusStore.get(entry.id);
        const paused = operatorState === "paused";

        // Aggregate the real runs of every SaaS code mapped to this fleet
        // agent. Most agents map to zero codes today (no chat runs of their
        // own) → honest lastRun=null / actions24h=0, still CONNECTED.
        let lastRun: string | null = null;
        let lastTs = -1;
        let actions24h = 0;
        for (const code of entry.agentCodes) {
          const bucket = byCode.get(code);
          if (!bucket) continue;
          actions24h += bucket.actions24h;
          if (bucket.lastTs > lastTs) {
            lastTs = bucket.lastTs;
            lastRun = bucket.lastRun;
          }
        }

        // The orchestrator also reflects the real LLM provider state.
        const isOrchestrator = entry.id === "jarvis-orchestrator";

        let currentTask: string;
        if (paused) {
          currentTask = "Pausado pelo operador · aguarda Retomar";
        } else if (isOrchestrator) {
          currentTask = llmLive
            ? `Orquestrando · LLM ${llm.provider}/${llm.model} ativo · lendo estado agregado`
            : "Coordenando frota · lendo estado agregado (LLM inativo)";
        } else if (lastRun) {
          currentTask = "Lendo APIs do SaaS · execuções reais registradas em audit_logs";
        } else {
          currentTask = "Lendo APIs do SaaS · sem ações sensíveis · sem execuções recentes";
        }

        return {
          id: entry.id,
          status: paused ? ("not-connected" as const) : ("read-only" as const),
          currentTask,
          lastRun,
          actions24h,
          scope: entry.scope,
        };
      });

      // Real backend data exists (registry mirror + real LLM status + real
      // runs from agent_runs), so the Console shows CONNECTED ("backend").
      // Agents with zero runs are an honest zero, not "não conectado".
      const totalActions24h = agents.reduce((sum, a) => sum + a.actions24h, 0);
      await recordPersistentAudit(req, "platform_console.agents_status_read", "platform_console", "agents", {
        runtimeAvailable: true,
        agentCount: agents.length,
        totalActions24h,
        llmStatus: llm.status,
        runsScanned: runs.length,
      });
      res.json({
        source: "backend" as const,
        unavailable: [] as string[],
        agents,
      });
    }),
  );

  // -----------------------------------------------------------------
  // Operational Loops — durable autonomy control (superadmin-only).
  //
  // Every mutation is gated by requirePlatformSuperadmin (SUPER_ADMIN_ROOMIX —
  // the platform role that represents "agents.manage_autonomy"; there is no
  // separate Permission entry) and persistently audited with before/after.
  // ENGINEERING_DRAFT_PR and any external_write are blocked by policy and can
  // never be enabled through this API. "Run now" creates a persistent job
  // (agent_loop_runs) — it does not run the loop inside the HTTP request body
  // beyond invoking the durable runtime.
  // -----------------------------------------------------------------
  const LOOP_ID_RE = /^[a-z0-9_-]{1,80}$/i;
  const API_ALLOWED_LOOP_MODES: ReadonlySet<LoopMode> = new Set<LoopMode>([
    "DISABLED",
    "MANUAL",
    "SCHEDULED_REPORT",
    "SCHEDULED_INTERNAL_RECOMMENDATIONS",
    "ENGINEERING_REPORT",
  ]);

  app.get(
    "/api/platform/agents/loops",
    requirePlatformSuperadmin("agents_loops_list", "agent"),
    asyncRoute(async (req, res) => {
      const loops = await getAgentLoopStore().listDefinitions();
      await recordPersistentAudit(req, "agents_loops_list", "agent", "loops", { count: loops.length });
      res.json({ loops });
    }),
  );

  app.get(
    "/api/platform/agents/loops/:loopId",
    requirePlatformSuperadmin("agents_loop_read", "agent"),
    asyncRoute(async (req, res) => {
      const loopId = String(req.params.loopId || "").trim();
      if (!LOOP_ID_RE.test(loopId)) {
        sendError(res, 400, "LOOP_ID_INVALID");
        return;
      }
      const store = getAgentLoopStore();
      const definition = await store.getDefinition(loopId);
      if (!definition) {
        sendError(res, 404, "LOOP_NOT_FOUND");
        return;
      }
      const runs = await store.listRuns(loopId, 20);
      res.json({ definition, runs });
    }),
  );

  app.post(
    "/api/platform/agents/loops/pause-all",
    requirePlatformSuperadmin("agents_loops_pause_all", "agent"),
    asyncRoute(async (req, res) => {
      const paused = await getAgentLoopStore().pauseAll(req.security!.actorUserId);
      await recordPersistentAudit(req, "agents_loops_pause_all", "agent", "loops", { paused });
      res.json({ paused });
    }),
  );

  app.post(
    "/api/platform/agents/loops/:loopId/run",
    requirePlatformSuperadmin("agents_loop_run_now", "agent"),
    asyncRoute(async (req, res) => {
      const loopId = String(req.params.loopId || "").trim();
      if (!LOOP_ID_RE.test(loopId)) {
        sendError(res, 400, "LOOP_ID_INVALID");
        return;
      }
      const outcome = await runLoopNow(getAgentLoopStore(), loopId, { triggeredByUser: req.security!.actorUserId });
      if ("error" in outcome) {
        sendError(res, 409, outcome.error);
        return;
      }
      await recordPersistentAudit(req, "agents_loop_run_now", "agent", loopId, {
        status: outcome.run.status,
        outcome: outcome.run.outcome,
        escalationRequired: outcome.run.escalationRequired,
      });
      res.json({ run: outcome.run });
    }),
  );

  app.patch(
    "/api/platform/agents/loops/:loopId",
    requirePlatformSuperadmin("agents_loop_control", "agent"),
    asyncRoute(async (req, res) => {
      const loopId = String(req.params.loopId || "").trim();
      if (!LOOP_ID_RE.test(loopId)) {
        sendError(res, 400, "LOOP_ID_INVALID");
        return;
      }
      const body = (req.body || {}) as Record<string, unknown>;
      const patch: LoopControlPatch = { updatedBy: req.security!.actorUserId };
      if (typeof body.enabled === "boolean") patch.enabled = body.enabled;
      if (typeof body.killed === "boolean") patch.killed = body.killed;
      if (typeof body.scheduleIntervalMs === "number" && body.scheduleIntervalMs >= 0) patch.scheduleIntervalMs = body.scheduleIntervalMs;
      if (body.scheduleIntervalMs === null) patch.scheduleIntervalMs = null;
      if (typeof body.budgetLimit === "number" && body.budgetLimit >= 0) patch.budgetLimit = body.budgetLimit;
      if (body.budgetLimit === null) patch.budgetLimit = null;
      if (typeof body.maxAttempts === "number" && body.maxAttempts >= 1) patch.maxAttempts = body.maxAttempts;
      if (typeof body.mode === "string") {
        const mode = body.mode as LoopMode;
        if (mode === "ENGINEERING_DRAFT_PR") {
          sendError(res, 403, "LOOP_MODE_BLOCKED_BY_POLICY");
          return;
        }
        if (!API_ALLOWED_LOOP_MODES.has(mode)) {
          sendError(res, 400, "LOOP_MODE_INVALID");
          return;
        }
        patch.mode = mode;
      }
      const store = getAgentLoopStore();
      const before = await store.getDefinition(loopId);
      if (!before) {
        sendError(res, 404, "LOOP_NOT_FOUND");
        return;
      }
      const after = await store.updateControl(loopId, patch);
      await recordPersistentAudit(req, "agents_loop_control", "agent", loopId, {
        reason: typeof body.reason === "string" ? String(body.reason).slice(0, 240) : undefined,
        before: { enabled: before.enabled, mode: before.mode, killed: before.killed, scheduleIntervalMs: before.scheduleIntervalMs, budgetLimit: before.budgetLimit, maxAttempts: before.maxAttempts },
        after: after ? { enabled: after.enabled, mode: after.mode, killed: after.killed, scheduleIntervalMs: after.scheduleIntervalMs, budgetLimit: after.budgetLimit, maxAttempts: after.maxAttempts } : null,
      });
      res.json({ definition: after });
    }),
  );

  app.get(
    "/api/platform/agents/llm/status",
    requirePlatformSuperadmin("agents_llm_status", "agent"),
    asyncRoute(async (_req, res) => {
      res.json({ llm: getPublicLLMConfiguration() });
    }),
  );

  app.post(
    "/api/platform/agents/llm/verify",
    requirePlatformSuperadmin("agents_llm_verify", "agent"),
    asyncRoute(async (req, res) => {
      const result = await verifyLlm();
      await recordPersistentAudit(req, "agents_llm_verify", "agent", "llm", {
        provider: result.provider,
        model: result.model,
        ok: result.ok,
        mode: result.mode,
        latencyMs: result.latencyMs,
        fallbackActive: result.fallbackActive,
      });
      res.json({ result });
    }),
  );

  // -----------------------------------------------------------------
  // Agent runtime endpoints — initial, safe, read-only.
  //
  // Contract:
  //   GET   /api/platform/agents/:agentId/config
  //   PATCH /api/platform/agents/:agentId/status       body: { status: "active" | "paused" }
  //   POST  /api/platform/agents/:agentId/run-check    body: optional { scope?: string }
  //
  // All three are superadmin-only and audit-logged. None of them mutate
  // anything outside the Roomix Platform Console: no OTA call, no CM
  // production toggle, no gateway charge, no FNRH submission. They
  // exist so the operator can:
  //   • inspect what a given agent is allowed to do;
  //   • flip its operational mode (read-only / paused) between sessions;
  //   • trigger a defensive "context-only" reasoning pass that the LLM
  //     adapter consumes when ROOMIX_AGENT_LLM_ENABLED=true (and never
  //     before — see llmProvider.ts).
  // -----------------------------------------------------------------
  app.get(
    "/api/platform/agents/:agentId/config",
    requirePlatformSuperadmin("platform_agents_config_read", "agent"),
    asyncRoute(async (req, res) => {
      const agentId = String(req.params.agentId || "").trim();
      if (!/^[a-z0-9_-]{1,80}$/i.test(agentId)) {
        sendError(res, 400, "AGENT_ID_INVALID");
        return;
      }
      const llm = getPublicLlmConfig();
      const runtimeStatus = agentStatusStore.get(agentId) ?? "active";
      await recordPersistentAudit(req, "platform_agents_config_read", "agent", agentId, {
        runtimeStatus,
        llmConfigured: llm.configured,
        llmEnabled: llm.enabled,
      });
      res.json({
        agentId,
        runtime: {
          status: runtimeStatus,
          lastRun: agentLastRun.get(agentId) ?? null,
          actions24h: agentRunCount.get(agentId) ?? 0,
        },
        llm,
        guarantees: {
          otaReal: false,
          channelManagerProduction: false,
          gatewayReal: false,
          fnrhProduction: false,
          guestMessaging: false,
          autoCancel: false,
          autoRateChange: false,
        },
        ts: new Date().toISOString(),
      });
    }),
  );

  app.patch(
    "/api/platform/agents/:agentId/status",
    requirePlatformSuperadmin("platform_agents_status_update", "agent"),
    asyncRoute(async (req, res) => {
      const agentId = String(req.params.agentId || "").trim();
      if (!/^[a-z0-9_-]{1,80}$/i.test(agentId)) {
        sendError(res, 400, "AGENT_ID_INVALID");
        return;
      }
      const desired = String(req.body?.status || "").trim().toLowerCase();
      if (desired !== "active" && desired !== "paused") {
        sendError(res, 400, "AGENT_STATUS_INVALID");
        return;
      }
      const previous = agentStatusStore.get(agentId) ?? "active";
      agentStatusStore.set(agentId, desired as "active" | "paused");
      await recordPersistentAudit(req, "platform_agents_status_update", "agent", agentId, {
        previous,
        next: desired,
      });
      recordAuditEvent(req, "platform_agents_status_update", "agent", agentId, {
        previous,
        next: desired,
      });
      res.json({
        agentId,
        previous,
        status: desired,
        ts: new Date().toISOString(),
      });
    }),
  );

  app.post(
    "/api/platform/agents/:agentId/run-check",
    requirePlatformSuperadmin("platform_agents_run_check", "agent"),
    asyncRoute(async (req, res) => {
      const agentId = String(req.params.agentId || "").trim();
      if (!/^[a-z0-9_-]{1,80}$/i.test(agentId)) {
        sendError(res, 400, "AGENT_ID_INVALID");
        return;
      }
      const runtimeStatus = agentStatusStore.get(agentId) ?? "active";
      if (runtimeStatus === "paused") {
        await recordPersistentAudit(req, "platform_agents_run_check_skipped", "agent", agentId, {
          reason: "agent_paused",
        });
        sendError(res, 409, "AGENT_PAUSED");
        return;
      }

      const scope = String(req.body?.scope || "platform-console").trim().slice(0, 80);
      // Build a sanitized context the agent can reason over. We
      // deliberately strip anything that could carry PII or secrets.
      const channelMode = readChannelManagerMode();
      const outboxEnabled =
        channelMode === "api" &&
        String(process.env.CHANNEL_MANAGER_OUTBOX_WORKER_ENABLED || "false") === "true";
      const context: Record<string, unknown> = {
        agentId,
        scope,
        channelManagerMode: channelMode,
        channelManagerOutboxWorker: outboxEnabled ? "on" : "off",
        otaProduction: false,
        gatewayProduction: false,
        fnrhProduction: false,
        ts: new Date().toISOString(),
      };

      const result = await runAgentReasoning({
        agentId,
        agentName: agentId,
        context,
      });

      const next = (agentRunCount.get(agentId) ?? 0) + 1;
      agentRunCount.set(agentId, next);
      agentLastRun.set(agentId, new Date().toISOString());

      await recordPersistentAudit(req, "platform_agents_run_check", "agent", agentId, {
        mode: result.mode,
        risk: result.risk,
        requiresApproval: result.requiresApproval,
        evidenceCount: result.evidenceRefs.length,
        scope,
      });
      recordAuditEvent(req, "platform_agents_run_check", "agent", agentId, {
        mode: result.mode,
        risk: result.risk,
      });

      res.json({
        agentId,
        scope,
        runtimeStatus,
        result,
        ts: new Date().toISOString(),
      });
    }),
  );

  // --- "Orientar Jarvis": superadmin sends an operator instruction to the
  // jarvis-runtime service, which CLASSIFIES it against the Context Map
  // (read_only / safe_execute=insight.publish / gated / blocked) and answers in
  // PT-BR. The runtime is READ-ONLY/ADVISORY — it never mutates. The operator
  // token lives ONLY in the backend env (ROOMIX_AGENT_GATEWAY_SECRET, with
  // JARVIS_OPERATOR_TOKEN as legacy alias); it is NEVER sent to the browser.
  // Superadmin-only; every call is audited. No domain mutation.
  const sanitizeJarvisInstructRuntimeResponse = (body: unknown) => {
    const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    const out: Record<string, unknown> = {};
    const str = (value: unknown) => (typeof value === "string" && value ? value : undefined);
    const bool = (value: unknown) => (typeof value === "boolean" ? value : undefined);
    for (const key of ["classification", "intent", "response", "actionType", "governanceClass", "engine"]) {
      const value = str(record[key]);
      if (value !== undefined) out[key] = value;
    }
    for (const key of ["ok", "willExecute", "forceBriefing"]) {
      const value = bool(record[key]);
      if (value !== undefined) out[key] = value;
    }
    const context = record.context && typeof record.context === "object" ? (record.context as Record<string, unknown>) : null;
    if (context) {
      const safeContext: Record<string, string> = {};
      for (const key of ["overallHealth", "severity", "priority", "recommendedFocus"]) {
        const value = str(context[key]);
        if (value !== undefined) safeContext[key] = value;
      }
      if (Object.keys(safeContext).length > 0) out.context = safeContext;
    }
    return out;
  };

  app.post(
    "/api/platform/agents/jarvis/instruct",
    requirePlatformSuperadmin("jarvis_instruct", "agent"),
    asyncRoute(async (req, res) => {
      const instruction = String(req.body?.instruction || "").trim();
      if (!instruction) {
        sendError(res, 400, "INSTRUCTION_REQUIRED");
        return;
      }
      if (instruction.length > 2000) {
        sendError(res, 400, "INSTRUCTION_TOO_LONG");
        return;
      }
      const baseUrl = String(process.env.JARVIS_RUNTIME_BASE_URL || "").replace(/\/+$/, "");
      const operatorToken = String(process.env.ROOMIX_AGENT_GATEWAY_SECRET || process.env.JARVIS_OPERATOR_TOKEN || "");
      if (!baseUrl || !operatorToken) {
        sendError(res, 503, "JARVIS_INSTRUCT_NOT_CONFIGURED");
        return;
      }

      let runtimeStatusCode = 0;
      let runtimeBody: any = null;
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15000);
        const upstream = await fetch(`${baseUrl}/instruct`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${operatorToken}`,
          },
          body: JSON.stringify({ instruction }),
          signal: controller.signal,
        });
        clearTimeout(timer);
        runtimeStatusCode = upstream.status;
        const text = await upstream.text();
        try {
          runtimeBody = text ? JSON.parse(text) : null;
        } catch {
          runtimeBody = null;
        }
      } catch {
        sendError(res, 502, "JARVIS_RUNTIME_UNREACHABLE");
        return;
      }

      // The runtime never mutates; we only relay its classification + answer.
      await recordPersistentAudit(req, "jarvis_instruct", "agent", "jarvis", {
        classification: runtimeBody?.classification ?? null,
        intent: runtimeBody?.intent ?? null,
        instructionChars: instruction.length,
        runtimeStatus: runtimeStatusCode,
      });

      if (runtimeStatusCode >= 400 || !runtimeBody) {
        sendError(res, 502, "JARVIS_RUNTIME_ERROR");
        return;
      }
      const safeRuntimeBody = sanitizeJarvisInstructRuntimeResponse(runtimeBody);
      if (!safeRuntimeBody.classification || !safeRuntimeBody.intent || !safeRuntimeBody.response) {
        sendError(res, 502, "JARVIS_RUNTIME_ERROR");
        return;
      }
      res.json(safeRuntimeBody);
    }),
  );

  // --- Jarvis Runtime live status (read-only, superadmin-only) ---
  // Proxies the jarvis-runtime GET /status so the Console shows the REAL runtime
  // state (online/offline, LLM active + provider + model, loop on/off, last
  // autonomous run) instead of inferring it from the SaaS env or a briefing.
  // No mutation, no DB, no domain change. A runtime that is down returns HTTP
  // 200 with `online:false` + a real error code (the UI shows the true state,
  // not an HTTP failure). The gateway token (when set) stays in the backend env
  // and is NEVER sent to the browser; /status itself exposes no secret.
  app.get(
    "/api/platform/agents/jarvis/status",
    requirePlatformSuperadmin("jarvis_status", "agent"),
    asyncRoute(async (_req, res) => {
      const ts = new Date().toISOString();
      const baseUrl = String(process.env.JARVIS_RUNTIME_BASE_URL || "").replace(/\/+$/, "");
      const operatorToken = String(process.env.ROOMIX_AGENT_GATEWAY_SECRET || process.env.JARVIS_OPERATOR_TOKEN || "");
      if (!baseUrl) {
        res.json({ configured: false, online: false, error: "JARVIS_RUNTIME_NOT_CONFIGURED", llm: null, loop: null, lastRun: null, ts });
        return;
      }
      let body: any = null;
      let upstreamOk = false;
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        const upstream = await fetch(`${baseUrl}/status`, {
          headers: operatorToken ? { Authorization: `Bearer ${operatorToken}` } : {},
          signal: controller.signal,
        });
        clearTimeout(timer);
        upstreamOk = upstream.ok;
        const text = await upstream.text();
        try {
          body = text ? JSON.parse(text) : null;
        } catch {
          body = null;
        }
      } catch {
        res.json({ configured: true, online: false, error: "JARVIS_RUNTIME_UNREACHABLE", llm: null, loop: null, lastRun: null, ts });
        return;
      }
      if (!upstreamOk || !body) {
        res.json({ configured: true, online: false, error: "JARVIS_RUNTIME_ERROR", llm: null, loop: null, lastRun: null, ts });
        return;
      }
      const health = (body && typeof body.health === "object" && body.health) || {};
      const autopilot = (body && typeof body.autopilot === "object" && body.autopilot) || {};
      const last = autopilot.last && typeof autopilot.last === "object" ? autopilot.last : null;
      const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
      // Whitelisted fields only — never relays `hasServiceToken` or anything secret.
      res.json({
        configured: true,
        online: true,
        error: null,
        agentId: str(health.agentId),
        env: str(health.env),
        llm: {
          enabled: health.llmEnabled === true,
          active: health.llmActive === true,
          provider: str(health.llmProvider),
          model: str(health.llmModel),
          status: str(health.llmStatus),
        },
        loop: {
          enabled: health.autonomousLoopEnabled === true,
          running: autopilot.running === true,
          iterations: typeof autopilot.iterations === "number" ? autopilot.iterations : 0,
          intervalSeconds: typeof health.loopIntervalSeconds === "number" ? health.loopIntervalSeconds : null,
        },
        lastRun: last
          ? {
              overallHealth: str(last.overallHealth),
              severity: str(last.severity),
              priority: str(last.priority),
              recommendedFocus: str(last.recommendedFocus),
              when: str(last.when) || str(last.ts) || str(last.generatedAt) || null,
            }
          : null,
        ts,
      });
    }),
  );

  // --- Platform Console (read-only, superadmin-only) ---
  // Aggregates global metrics for the internal Roomix Platform Console.
  // Every section that is not yet wired returns an empty array AND lists
  // itself in `unavailable[]` so the UI can show a "não conectado" hint
  // instead of inventing numbers. Real data wins; demo data is never sent
  // from the backend — when /overview cannot run at all, the client side
  // (`useConsoleData`) falls back to its local demo dataset and tags the
  // payload `source: "demo"`.
  app.get(
    "/api/platform/console/overview",
    requirePlatformSuperadmin("platform_console_overview", "platform_console"),
    asyncRoute(async (req, res) => {
      const security = req.security!;
      const inventoryStore = getInventoryStore();
      const overbookingStore = getOverbookingIncidentStore();

      // Properties — always real when superadmin.
      let propertiesRaw: Awaited<ReturnType<typeof inventoryStore.listProperties>> = [];
      try {
        propertiesRaw = await inventoryStore.listProperties(security);
      } catch (err) {
        // If even the property listing fails we still want to return a
        // valid shape rather than 500, because the Console UI degrades
        // gracefully on empty sections.
        // eslint-disable-next-line no-console
        console.error("[platform_console] listProperties failed:", err);
      }

      const properties = propertiesRaw.map((p) => {
        const safeName = String(p.name || p.id);
        const safeCity = String(p.city ?? "");
        const safeCountry = String(p.country ?? "BR");
        const tags: string[] = [];
        const lowerName = safeName.toLowerCase();
        if (lowerName.includes("demo") || lowerName.includes("roomix")) {
          tags.push("safe-env");
        }
        const planRaw = String(p.planTier ?? "Starter");
        return {
          id: String(p.id),
          name: safeName,
          city: safeCity,
          country: safeCountry,
          client: safeName,
          plan: planRaw,
          planTier: 1,
          status: String(p.status || "active"),
          units: 0,
          occupancy14: 0,
          occupancyToday: 0,
          revenueForecast: 0,
          mrr: 0,
          cm: "off" as const,
          cmStatus: "off" as const,
          fnrh: "n/a" as const,
          gateway: "off" as const,
          overbookings: 0,
          lastLogin: "",
          lastSync: "",
          alerts: 0,
          health: 80,
          tags,
        };
      });

      // Aggregate open overbookings across all properties. Cap at the
      // first 50 properties to stay within the request budget; the
      // dedicated overbookings endpoint can paginate properly later.
      let openOverbookings = 0;
      const sample = properties.slice(0, 50);
      await Promise.all(
        sample.map(async (p) => {
          try {
            const incidents = await overbookingStore.listOverbookingIncidents(security, p.id, { status: "open" });
            p.overbookings = incidents.length;
            openOverbookings += incidents.length;
          } catch {
            // ignore per-property failure to keep the aggregate read robust
          }
        }),
      );

      const units = properties.reduce((sum, p) => sum + (p.units || 0), 0);
      const unavailable = [
        "alerts",
        "timeline",
        "cmTable",
        "cmFeed",
        "overbookings_detail",
        "agents",
        "approvals",
        "clients",
        "billing",
        "logs",
        "fnrh",
        "plansData",
      ];

      const payload = {
        today: new Date().toISOString().slice(0, 10),
        source: "backend" as const,
        unavailable,
        metrics: {
          totalProperties: properties.length,
          activeProperties: properties.length,
          units,
          mrr: 0,
          revenueForecast30d: 0,
          openOverbookings,
          cmIncidents: 0,
          checkinsToday: 0,
          fnrhPending: 0,
          overdueInvoices: 0,
          overdueAmount: 0,
          activeAgents: 0,
          totalAgents: 0,
        },
        properties,
        alerts: [],
        timeline: [],
        cmTable: [],
        cmFeed: [],
        overbookings: [],
        agents: [],
        approvals: [],
        clients: [],
        logs: [],
        fnrh: [],
        plansData: [],
        mrrSeries: [],
        reservationsSeries: [],
        occupancySeries: [],
      };

      await recordPersistentAudit(req, "platform_console.overview_read", "platform_console", "overview", {
        propertyCount: properties.length,
        openOverbookings,
        unavailableSections: unavailable.length,
      });
      recordAuditEvent(req, "platform_console.overview_read", "platform_console", "overview", {
        propertyCount: properties.length,
        openOverbookings,
      });
      res.json(payload);
    }),
  );

  // --- Billing and Plans Routes ---

  app.get(
    "/api/properties/:propertyId/billing/summary",
    requireDbPropertyAccess,
    requireDbPermission("settings:read"),
    asyncRoute(async (req, res) => {
      const summary = await getBillingStore().getSummary(req.security!, req.params.propertyId);
      await recordPersistentAudit(req, "billing_summary_read", "billing", req.params.propertyId, {
        propertyId: summary.propertyId,
        planCode: summary.plan.code,
        invoiceCount: summary.invoiceSummary.total,
      });
      res.json({ summary });
    }),
  );

  app.get(
    "/api/properties/:propertyId/billing/invoices",
    requireDbPropertyAccess,
    requireDbPermission("settings:read"),
    asyncRoute(async (req, res) => {
      const limit = Number(req.query.limit || 50);
      const invoices = await getBillingStore().listInvoices(req.security!, req.params.propertyId, limit);
      await recordPersistentAudit(req, "billing_invoices_read", "billing_invoice", undefined, {
        propertyId: req.params.propertyId,
        count: invoices.length,
      });
      res.json({ invoices });
    }),
  );

  app.get(
    "/api/properties/:propertyId/billing/invoices/:invoiceId",
    requireDbPropertyAccess,
    requireDbPermission("settings:read"),
    asyncRoute(async (req, res) => {
      const invoice = await getBillingStore().getInvoice(req.security!, req.params.propertyId, req.params.invoiceId);
      await recordPersistentAudit(req, "billing_invoice_read", "billing_invoice", invoice.id, {
        propertyId: invoice.propertyId,
        status: invoice.status,
      });
      res.json({ invoice });
    }),
  );

  app.get(
    "/api/properties/:propertyId/billing/add-ons",
    requireDbPropertyAccess,
    requireDbPermission("settings:read"),
    asyncRoute(async (req, res) => {
      const addOns = await getBillingStore().listAddOns(req.security!, req.params.propertyId);
      await recordPersistentAudit(req, "billing_addons_read", "billing_addon", undefined, {
        propertyId: req.params.propertyId,
        count: addOns.length,
      });
      res.json({ addOns });
    }),
  );

  app.post(
    "/api/properties/:propertyId/billing/add-ons/:addonId/request",
    requireDbPropertyAccess,
    requireDbPermission("commercial:write"),
    asyncRoute(async (req, res) => {
      const result = await getBillingStore().requestAddon(req.security!, req.params.propertyId, req.params.addonId);
      await recordPersistentAudit(req, "billing_addon_requested", "billing_addon", result.addOn.id, {
        propertyId: result.request.propertyId,
        requestId: result.request.id,
        status: result.request.status,
      });
      res.status(201).json(result);
    }),
  );

  // --- Payment Gateway Routes ---

  const realPaymentGatewayConnectEnabled = () =>
    process.env.PAYMENT_GATEWAY_REAL_CONNECT_ENABLED === "true";

  const mercadoPagoOAuthConfigured = () =>
    Boolean(process.env.MERCADO_PAGO_CLIENT_ID && process.env.MERCADO_PAGO_REDIRECT_URI);

  const sendPaymentActivationRequired = (
    res: express.Response,
    provider: PaymentProvider,
    mode: "sandbox" | "production",
    reason = "PAYMENT_PROVIDER_NOT_CONFIGURED",
  ) => {
    res.status(202).json({
      status: "activation_required",
      code: reason,
      provider,
      mode,
      message: "Gateway aguardando configuracao segura pela equipe Roomix.",
    });
  };

  app.get(
    "/api/properties/:propertyId/payment-gateways",
    requireDbPropertyAccess,
    requireDbPermission("finance:read"),
    requirePaymentGatewaysIncluded,
    asyncRoute(async (req, res) => {
      const connections = await getPaymentGatewayStore().listConnections(req.security!, req.params.propertyId);
      res.json({ connections });
    }),
  );

  app.post(
    "/api/properties/:propertyId/payment-gateways/:provider/connect/start",
    requireDbPropertyAccess,
    requireDbPermission("finance:write"),
    requirePaymentGatewaysIncluded,
    asyncRoute(async (req, res) => {
      const provider = req.params.provider as PaymentProvider;
      if (provider !== "mercado_pago" && provider !== "infinitepay") {
        sendError(res, 400, "INVALID_PAYMENT_PROVIDER");
        return;
      }

      if (provider === "mercado_pago") {
        const mode = String(req.body?.mode || "sandbox") as "sandbox" | "production";
        if (mode === "production" && !realPaymentGatewayConnectEnabled()) {
          await recordPersistentAudit(req, "payment_gateway_activation_required", "payment_gateway", req.params.propertyId, { provider, mode, reason: "production_connect_blocked" });
          sendPaymentActivationRequired(res, provider, mode, "PAYMENT_PRODUCTION_CONNECT_BLOCKED");
          return;
        }
        if (
          mode === "sandbox" &&
          process.env.NODE_ENV !== "production" &&
          (!process.env.MERCADO_PAGO_CLIENT_ID || !process.env.MERCADO_PAGO_REDIRECT_URI)
        ) {
          const connection = await getPaymentGatewayStore().upsertConnection(req.security!, req.params.propertyId, "mercado_pago", {
            status: "connected",
            mode: "sandbox",
            displayName: "Mercado Pago Sandbox",
            externalAccountId: `mp-sandbox-${req.params.propertyId}`,
            providerMetadata: { simulated: true, reason: "local_sandbox_without_oauth_credentials" },
            lastConnectedAt: new Date().toISOString(),
            lastError: null,
          });
          await recordPersistentAudit(req, "payment_gateway_connected", "payment_gateway", req.params.propertyId, { provider, mode, simulated: true });
          res.json({ status: "connected", provider, connection: toPublicPaymentConnection(connection) });
          return;
        }
        if (!mercadoPagoOAuthConfigured()) {
          await recordPersistentAudit(req, "payment_gateway_activation_required", "payment_gateway", req.params.propertyId, { provider, mode, reason: "oauth_not_configured" });
          sendPaymentActivationRequired(res, provider, mode);
          return;
        }
        const providerImpl = getPaymentProvider("mercado_pago");
        if (!providerImpl.startOAuth) {
          sendError(res, 501, "OAUTH_NOT_SUPPORTED");
          return;
        }
        const result = providerImpl.startOAuth(req.params.propertyId, mode);
        await recordPersistentAudit(req, "payment_gateway_oauth_start", "payment_gateway", req.params.propertyId, { provider, mode });
        res.json({ redirectUrl: result.redirectUrl, state: result.state });
        return;
      }

      if (provider === "infinitepay") {
        const mode = String(req.body?.mode || "production") as "sandbox" | "production";
        if (mode === "production" && !realPaymentGatewayConnectEnabled()) {
          await recordPersistentAudit(req, "payment_gateway_activation_required", "payment_gateway", req.params.propertyId, { provider, mode, reason: "production_connect_blocked" });
          sendPaymentActivationRequired(res, provider, mode, "PAYMENT_PRODUCTION_CONNECT_BLOCKED");
          return;
        }
        const handle = String(req.body?.handle || "").trim();
        const accessToken = String(req.body?.accessToken || "").trim();
        if (!handle) {
          sendError(res, 400, "INFINITEPAY_HANDLE_REQUIRED");
          return;
        }
        const connection = await getPaymentGatewayStore().upsertConnection(req.security!, req.params.propertyId, "infinitepay", {
          status: "connected",
          mode,
          externalAccountId: handle,
          displayName: req.body?.displayName || `InfinitePay - ${handle}`,
          accessTokenEncrypted: accessToken ? encryptToken(accessToken) : undefined,
          lastConnectedAt: new Date().toISOString(),
          lastError: null,
        });
        await recordPersistentAudit(req, "payment_gateway_connected", "payment_gateway", req.params.propertyId, { provider });
        res.json({ status: "connected", provider, connection: toPublicPaymentConnection(connection) });
        return;
      }
    }),
  );

  app.post(
    "/api/properties/:propertyId/payment-gateways/:provider/connect",
    requireDbPropertyAccess,
    requireDbPermission("finance:write"),
    requirePaymentGatewaysIncluded,
    asyncRoute(async (req, res) => {
      const provider = req.params.provider as PaymentProvider;
      if (provider !== "mercado_pago" && provider !== "infinitepay") {
        sendError(res, 400, "INVALID_PAYMENT_PROVIDER");
        return;
      }
      const mode = String(req.body?.mode || "sandbox") as "sandbox" | "production";
      if (mode === "production" && !realPaymentGatewayConnectEnabled()) {
        await recordPersistentAudit(req, "payment_gateway_activation_required", "payment_gateway", req.params.propertyId, { provider, mode, reason: "production_connect_blocked" });
        sendPaymentActivationRequired(res, provider, mode, "PAYMENT_PRODUCTION_CONNECT_BLOCKED");
        return;
      }
      if (provider === "mercado_pago") {
        const accessToken = String(req.body?.accessToken || "").trim();
        const refreshToken = String(req.body?.refreshToken || "").trim();
        const publicKey = String(req.body?.publicKey || "").trim();
        if (!accessToken && !(mode === "sandbox" && process.env.NODE_ENV !== "production")) {
          await recordPersistentAudit(req, "payment_gateway_activation_required", "payment_gateway", req.params.propertyId, { provider, mode, reason: "oauth_required" });
          sendPaymentActivationRequired(res, provider, mode);
          return;
        }
        const connection = await getPaymentGatewayStore().upsertConnection(req.security!, req.params.propertyId, "mercado_pago", {
          status: "connected",
          mode,
          displayName: req.body?.displayName || (mode === "sandbox" ? "Mercado Pago Sandbox" : "Mercado Pago"),
          externalAccountId: String(req.body?.externalAccountId || `mp-${mode}-${req.params.propertyId}`),
          accessTokenEncrypted: accessToken ? encryptToken(accessToken) : undefined,
          refreshTokenEncrypted: refreshToken ? encryptToken(refreshToken) : undefined,
          publicKeyEncrypted: publicKey ? encryptToken(publicKey) : undefined,
          providerMetadata: { simulated: !accessToken, connectedBy: "manual_property_connect" },
          lastConnectedAt: new Date().toISOString(),
          lastError: null,
        });
        await recordPersistentAudit(req, "payment_gateway_connected", "payment_gateway", req.params.propertyId, { provider, mode, simulated: !accessToken });
        res.json({ connection: toPublicPaymentConnection(connection) });
        return;
      }
      const handle = String(req.body?.handle || req.body?.externalAccountId || "").trim();
      const accessToken = String(req.body?.accessToken || req.body?.apiKey || "").trim();
      if (!handle) {
        sendError(res, 400, "INFINITEPAY_HANDLE_REQUIRED");
        return;
      }
      if (!accessToken) {
        await recordPersistentAudit(req, "payment_gateway_activation_required", "payment_gateway", req.params.propertyId, { provider, mode, reason: "token_required" });
        sendPaymentActivationRequired(res, provider, mode);
        return;
      }
      const connection = await getPaymentGatewayStore().upsertConnection(req.security!, req.params.propertyId, "infinitepay", {
        status: "connected",
        mode: String(req.body?.mode || "production") as "sandbox" | "production",
        externalAccountId: handle,
        displayName: req.body?.displayName || `InfinitePay - ${handle}`,
        accessTokenEncrypted: accessToken ? encryptToken(accessToken) : undefined,
        providerMetadata: { manualConfiguration: true },
        lastConnectedAt: new Date().toISOString(),
        lastError: null,
      });
      await recordPersistentAudit(req, "payment_gateway_connected", "payment_gateway", req.params.propertyId, { provider });
      res.json({ connection: toPublicPaymentConnection(connection) });
    }),
  );

  app.patch(
    "/api/properties/:propertyId/payment-gateways/:provider",
    requireDbPropertyAccess,
    requireDbPermission("finance:write"),
    requirePaymentGatewaysIncluded,
    asyncRoute(async (req, res) => {
      const provider = req.params.provider as PaymentProvider;
      if (provider !== "mercado_pago" && provider !== "infinitepay") {
        sendError(res, 400, "INVALID_PAYMENT_PROVIDER");
        return;
      }
      const update: Record<string, unknown> = {};
      if (req.body?.displayName !== undefined) update.displayName = req.body.displayName;
      if (req.body?.mode !== undefined) update.mode = req.body.mode;
      if (req.body?.handle !== undefined) update.externalAccountId = req.body.handle;
      const connection = await getPaymentGatewayStore().upsertConnection(req.security!, req.params.propertyId, provider, update as any);
      await recordPersistentAudit(req, "payment_gateway_updated", "payment_gateway", req.params.propertyId, { provider });
      res.json({ connection: toPublicPaymentConnection(connection) });
    }),
  );

  app.delete(
    "/api/properties/:propertyId/payment-gateways/:provider/disconnect",
    requireDbPropertyAccess,
    requireDbPermission("finance:write"),
    requirePaymentGatewaysIncluded,
    asyncRoute(async (req, res) => {
      const provider = req.params.provider as PaymentProvider;
      if (provider !== "mercado_pago" && provider !== "infinitepay") {
        sendError(res, 400, "INVALID_PAYMENT_PROVIDER");
        return;
      }
      await getPaymentGatewayStore().deleteConnection(req.security!, req.params.propertyId, provider);
      await recordPersistentAudit(req, "payment_gateway_disconnected", "payment_gateway", req.params.propertyId, { provider });
      res.json({ status: "disconnected", provider });
    }),
  );

  app.post(
    "/api/properties/:propertyId/payments/create",
    requireDbPropertyAccess,
    requireDbPermission("finance:write"),
    requirePaymentGatewaysIncluded,
    asyncRoute(async (req, res) => {
      const propertyId = req.params.propertyId;
      const provider = String(req.body?.provider || "") as PaymentProvider;
      if (provider !== "mercado_pago" && provider !== "infinitepay") {
        sendError(res, 400, "INVALID_PAYMENT_PROVIDER");
        return;
      }
      const amount = Number(req.body?.amount);
      if (!amount || amount <= 0) {
        sendError(res, 400, "INVALID_PAYMENT_AMOUNT");
        return;
      }
      const type = String(req.body?.type || "reservation") as any;
      if (!["reservation", "direct_booking", "service", "manual", "deposit", "balance"].includes(type)) {
        sendError(res, 400, "INVALID_PAYMENT_TYPE");
        return;
      }
      const reservationId = req.body?.reservationId ? String(req.body.reservationId) : undefined;
      if (reservationId) {
        const reservation = await getGuestReservationStore().getReservation(req.security!, propertyId, reservationId);
        const source = String(reservation.source || "").toLowerCase();
        const directOrManual = ["roomix_direct", "direct", "rooms_direct"].includes(source) || type === "manual";
        if (!directOrManual) {
          sendError(res, 400, "OTA_PAYMENT_GATEWAY_BLOCKED");
          return;
        }
      }
      const returnUrl = String(req.body?.returnUrl || process.env.APP_URL || "");
      const payment = await createPaymentCheckout(getPaymentGatewayStore(), req.security!, {
        propertyId,
        gatewayProvider: provider,
        gatewayConnectionId: "",
        type,
        amount,
        currency: req.body?.currency || "BRL",
        description: req.body?.description || undefined,
        externalReference: req.body?.externalReference || undefined,
        reservationId,
        serviceId: req.body?.serviceId || undefined,
        expiresAt: req.body?.expiresAt || undefined,
        returnUrl,
      });
      await recordPersistentAudit(req, "payment_created", "payment", payment.id, {
        provider, amount, type, reservationId: req.body?.reservationId,
      });
      res.status(201).json({ payment });
    }),
  );

  app.get(
    "/api/properties/:propertyId/reservations/:reservationId/payments",
    requireDbPropertyAccess,
    requireDbPermission("finance:read"),
    requirePaymentGatewaysIncluded,
    asyncRoute(async (req, res) => {
      await getGuestReservationStore().getReservation(req.security!, req.params.propertyId, req.params.reservationId);
      const payments = await getPaymentGatewayStore().listPayments(req.security!, req.params.propertyId, {
        reservationId: req.params.reservationId,
      });
      res.json({ payments });
    }),
  );

  app.post(
    "/api/properties/:propertyId/reservations/:reservationId/payments/create",
    requireDbPropertyAccess,
    requireDbPermission("finance:write"),
    requirePaymentGatewaysIncluded,
    asyncRoute(async (req, res) => {
      const reservation = await getGuestReservationStore().getReservation(req.security!, req.params.propertyId, req.params.reservationId);
      const source = String(reservation.source || "").toLowerCase();
      const type = String(req.body?.type || "manual") as any;
      if (!["roomix_direct", "direct", "rooms_direct"].includes(source) && type !== "manual") {
        sendError(res, 400, "OTA_PAYMENT_GATEWAY_BLOCKED");
        return;
      }
      const provider = String(req.body?.provider || "") as PaymentProvider;
      if (provider !== "mercado_pago" && provider !== "infinitepay") {
        sendError(res, 400, "INVALID_PAYMENT_PROVIDER");
        return;
      }
      const amount = Number(req.body?.amount || reservation.totalAmount || 0);
      if (!amount || amount <= 0) {
        sendError(res, 400, "INVALID_PAYMENT_AMOUNT");
        return;
      }
      const payment = await createPaymentCheckout(getPaymentGatewayStore(), req.security!, {
        propertyId: req.params.propertyId,
        gatewayProvider: provider,
        gatewayConnectionId: "",
        type,
        amount,
        currency: req.body?.currency || "BRL",
        description: req.body?.description || `Reserva ${reservation.reservationCode}`,
        externalReference: req.body?.externalReference || `reservation:${reservation.id}:${Date.now()}`,
        reservationId: reservation.id,
        expiresAt: req.body?.expiresAt || reservation.paymentDueAt || undefined,
        returnUrl: String(req.body?.returnUrl || process.env.APP_URL || ""),
      });
      await recordPersistentAudit(req, "reservation_payment_created", "payment", payment.id, {
        propertyId: payment.propertyId,
        reservationId: reservation.id,
        provider,
        amount,
      });
      res.status(201).json({ payment });
    }),
  );

  app.post(
    "/api/properties/:propertyId/direct-booking/payment",
    requireDbPropertyAccess,
    requireDbPermission("finance:write"),
    requirePaymentGatewaysIncluded,
    asyncRoute(async (req, res) => {
      const reservationId = String(req.body?.reservationId || "");
      if (!reservationId) {
        sendError(res, 400, "RESERVATION_REQUIRED");
        return;
      }
      const reservation = await getGuestReservationStore().getReservation(req.security!, req.params.propertyId, reservationId);
      const source = String(reservation.source || "").toLowerCase();
      if (!["roomix_direct", "direct", "rooms_direct"].includes(source)) {
        sendError(res, 400, "OTA_PAYMENT_GATEWAY_BLOCKED");
        return;
      }
      const connections = await getPaymentGatewayStore().listConnections(req.security!, req.params.propertyId);
      const provider =
        String(req.body?.provider || connections.find((connection) => connection.status === "connected")?.provider || "") as PaymentProvider;
      if (provider !== "mercado_pago" && provider !== "infinitepay") {
        sendError(res, 400, "PAYMENT_GATEWAY_NOT_CONNECTED");
        return;
      }
      const amount = Number(req.body?.amount || reservation.totalAmount || 0);
      if (!amount || amount <= 0) {
        sendError(res, 400, "INVALID_PAYMENT_AMOUNT");
        return;
      }
      const payment = await createPaymentCheckout(getPaymentGatewayStore(), req.security!, {
        propertyId: req.params.propertyId,
        gatewayProvider: provider,
        gatewayConnectionId: "",
        type: "direct_booking",
        amount,
        currency: req.body?.currency || "BRL",
        description: req.body?.description || `Roomix Direct ${reservation.reservationCode}`,
        externalReference: `roomix_direct:${reservation.id}:${Date.now()}`,
        reservationId: reservation.id,
        expiresAt: req.body?.expiresAt || reservation.paymentDueAt || undefined,
        returnUrl: String(req.body?.returnUrl || process.env.APP_URL || ""),
      });
      await recordPersistentAudit(req, "direct_booking_payment_created", "payment", payment.id, {
        propertyId: payment.propertyId,
        reservationId: reservation.id,
        provider,
        amount,
      });
      res.status(201).json({ payment, paymentUrl: payment.paymentUrl });
    }),
  );

  app.get(
    "/api/properties/:propertyId/payments",
    requireDbPropertyAccess,
    requireDbPermission("finance:read"),
    requirePaymentGatewaysIncluded,
    asyncRoute(async (req, res) => {
      const reservationId = req.query.reservationId ? String(req.query.reservationId) : undefined;
      const limit = req.query.limit ? Number(req.query.limit) : undefined;
      const payments = await getPaymentGatewayStore().listPayments(req.security!, req.params.propertyId, { reservationId, limit });
      res.json({ payments });
    }),
  );

  app.get(
    "/api/properties/:propertyId/payments/:paymentId",
    requireDbPropertyAccess,
    requireDbPermission("finance:read"),
    requirePaymentGatewaysIncluded,
    asyncRoute(async (req, res) => {
      const payment = await getPaymentGatewayStore().getPayment(req.security!, req.params.propertyId, req.params.paymentId);
      if (!payment) {
        sendError(res, 404, "PAYMENT_NOT_FOUND");
        return;
      }
      res.json({ payment });
    }),
  );

  app.get(
    "/api/payments/diagnostics/:propertyId/webhooks",
    requireDbPropertyAccess,
    requireDbPermission("audit:read"),
    asyncRoute(async (req, res) => {
      if (req.security?.securityRole !== "SUPER_ADMIN_ROOMIX") {
        sendError(res, 403, "SUPERADMIN_REQUIRED");
        return;
      }
      const payments = await getPaymentGatewayStore().listPayments(req.security!, req.params.propertyId, { limit: 25 });
      await recordPersistentAudit(req, "payment_webhook_diagnostics_read", "payment", undefined, {
        propertyId: req.params.propertyId,
      });
      res.json({
        propertyId: req.params.propertyId,
        recentPayments: payments.map((payment) => ({
          id: payment.id,
          provider: payment.gatewayProvider,
          status: payment.status,
          externalPaymentId: payment.externalPaymentId,
          externalReference: payment.externalReference,
          updatedAt: payment.updatedAt,
        })),
        note: "Webhook payloads are redacted and stored server-side only.",
      });
    }),
  );

  app.get(
    "/api/payments/diagnostics/:propertyId/audit-logs",
    requireDbPropertyAccess,
    requireDbPermission("audit:read"),
    asyncRoute(async (req, res) => {
      if (req.security?.securityRole !== "SUPER_ADMIN_ROOMIX") {
        await recordPersistentAudit(req, "payment_audit_logs_read_denied", "payment", req.params.propertyId, {
          reason: "superadmin_required",
        });
        sendError(res, 403, "SUPERADMIN_REQUIRED");
        return;
      }
      const events = await getAuthStore().listAuditLogs({
        tenantId: req.security!.tenantId,
        propertyId: req.params.propertyId,
        limit: 100,
      });
      await recordPersistentAudit(req, "payment_audit_logs_read", "payment", undefined, {
        propertyId: req.params.propertyId,
        count: events.length,
      });
      res.json({ propertyId: req.params.propertyId, events });
    }),
  );

  // --- End Payment Gateway Routes ---

  app.get(
    "/booking-engine/preview/:propertyId",
    asyncRoute(async (req, res) => {
      const propertyId = String(req.params.propertyId || "");
      const templateId = String(req.query.template || "motor-1-classico");
      const template = roomixDirectTemplateRegistry[templateId as keyof typeof roomixDirectTemplateRegistry];
      if (!template) {
        sendError(res, 404, "ROOMIX_DIRECT_TEMPLATE_NOT_FOUND");
        return;
      }
      if (!propertyId) {
        sendError(res, 400, "PROPERTY_REQUIRED");
        return;
      }

      const session = await getAuthStore().resolveSessionToken(getCookieValue(req.headers.cookie, AUTH_COOKIE_NAME));
      if (session.status !== "ok") {
        sendError(res, 401, "UNAUTHENTICATED");
        return;
      }

      const context = buildAuthContext(session.user);
      const property = await getAuthStore().assertUserPropertyAccess(context, propertyId);

      const previewConfig = await buildRoomixDirectPreviewConfig(context, property, propertyId, templateId);
      const templateHtml = buildRoomixDirectTemplateHtml({ template, propertyId, templateId, previewConfig });
      if (!templateHtml) {
        sendError(res, 404, "ROOMIX_DIRECT_TEMPLATE_FILES_NOT_FOUND");
        return;
      }

      res.setHeader("X-Frame-Options", "SAMEORIGIN");
      res
        .type("html")
        .send(templateHtml);
    }),
  );

  app.get(
    "/booking-engine/templates/:templateId",
    asyncRoute(async (req, res) => {
      const templateId = String(req.params.templateId || "");
      const propertyId = String(req.query.propertyId || "");
      const template = roomixDirectTemplateRegistry[templateId as keyof typeof roomixDirectTemplateRegistry];
      if (!template) {
        sendError(res, 404, "ROOMIX_DIRECT_TEMPLATE_NOT_FOUND");
        return;
      }
      if (!propertyId) {
        sendError(res, 400, "PROPERTY_REQUIRED");
        return;
      }

      const session = await getAuthStore().resolveSessionToken(getCookieValue(req.headers.cookie, AUTH_COOKIE_NAME));
      if (session.status !== "ok") {
        sendError(res, 401, "UNAUTHENTICATED");
        return;
      }

      const context = buildAuthContext(session.user);
      const property = await getAuthStore().assertUserPropertyAccess(context, propertyId);

      const previewConfig = await buildRoomixDirectPreviewConfig(context, property, propertyId, templateId);
      const templateHtml = buildRoomixDirectTemplateHtml({ template, propertyId, templateId, previewConfig });
      if (!templateHtml) {
        sendError(res, 404, "ROOMIX_DIRECT_TEMPLATE_FILES_NOT_FOUND");
        return;
      }

      res.setHeader("X-Frame-Options", "SAMEORIGIN");
      res
        .type("html")
        .send(templateHtml);
    }),
  );

  app.use("/api", (req, res) => {
    res.status(404).json({
      error: "API_ROUTE_NOT_FOUND",
      path: req.originalUrl,
      timestamp: new Date().toISOString(),
    });
  });

  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const configuredHmrPort = Number(process.env.ROOMIX_VITE_HMR_PORT || 0);
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR === "true"
          ? false
          : configuredHmrPort > 0
            ? { port: configuredHmrPort, clientPort: configuredHmrPort }
            : undefined,
      },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  // Serverless (e.g. Vercel Node function): return the built Express app to the
  // handler; do NOT bind a port or start the in-process setInterval workers
  // (those run via scheduled/cron invocations of the drain entrypoints instead).
  if (process.env.ROOMIX_SERVERLESS === "1") {
    return app;
  }

  const server = app.listen(PORT, "0.0.0.0", () => {
    console.log(`Roomix app running on http://localhost:${PORT}`);
    console.log(`Roomix API health: http://localhost:${PORT}/api/health`);
    console.log(`Roomix database provider: ${getSafeDatabaseProvider()}`);
    console.log("Roomix API guard: /api routes return JSON and never fall through to SPA HTML.");
    if (channelManagerOutboxWorker.start()) {
      console.log("Roomix Channel Manager outbox worker started.");
    }
    if (communicationAutomationWorker.start()) {
      console.log("Roomix communication automation worker started.");
    }
    void initAgentLoops();
    if (agentLoopWorker.start()) {
      console.log("Roomix agent operational-loop worker started.");
    }
  });

  const shutdown = async (signal: NodeJS.Signals) => {
    console.log(`Roomix app received ${signal}; stopping workers and HTTP server.`);
    await agentLoopWorker.stop();
    await communicationAutomationWorker.stop();
    await channelManagerOutboxWorker.stop();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };

  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);

  return app;
}

// Auto-start only when run directly as a long-lived process. Under a serverless
// handler (api/index.ts sets ROOMIX_SERVERLESS=1) the handler calls startServer().
if (process.env.ROOMIX_SERVERLESS !== "1") {
  startServer();
}
