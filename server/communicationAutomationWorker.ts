import {
  createConfiguredCommunicationAutomationStore,
  readCommunicationAutomationWorkerOptions,
  type CommunicationAutomationDrainSummary,
  type CommunicationAutomationWorkerOptions,
} from "./db/communicationAutomationRepository.ts";
import { permissionsForRole, type AuthContext, type QaAuthUser } from "./security.ts";

type CommunicationAutomationWorkerRuntimeStatus = {
  enabled: boolean;
  running: boolean;
  inProgress: boolean;
  intervalMs: number;
  batchSize: number;
  lookaheadHours: number;
  lastRunStartedAt: string | null;
  lastRunFinishedAt: string | null;
  lastRunSummary: CommunicationAutomationDrainSummary | null;
  lastError: string | null;
};

type CommunicationAutomationWorkerHandle = ReturnType<typeof createCommunicationAutomationWorker>;

export const createCommunicationAutomationSystemContext = (): AuthContext => {
  const tenantId = process.env.ROOMIX_DEFAULT_TENANT_ID || "tenant-roomix-qa";
  const organizationId = process.env.ROOMIX_DEFAULT_ORGANIZATION_ID || "org-roomix-qa";
  const propertyId = process.env.ROOMIX_DEFAULT_PROPERTY_ID || "prop-qa-alpha";
  const user: QaAuthUser = {
    id: "communication-automation-worker",
    name: "Communication Automation Worker",
    email: "communication-worker@roomix.system",
    role: "SUPER_ADMIN_ROOMIX",
    securityRole: "SUPER_ADMIN_ROOMIX",
    passwordHash: "",
    tenantId,
    organizationId,
    workspaceId: process.env.ROOMIX_DEFAULT_WORKSPACE_ID || `ws-${propertyId}`,
    propertyIds: [propertyId],
    activePropertyId: propertyId,
    preferredLanguage: "pt-BR",
    sessionVersion: 1,
  };
  return {
    user,
    actorUserId: user.id,
    tenantId,
    organizationId,
    workspaceId: user.workspaceId,
    role: "SUPER_ADMIN_ROOMIX",
    securityRole: "SUPER_ADMIN_ROOMIX",
    permissions: permissionsForRole("SUPER_ADMIN_ROOMIX"),
    allowedPropertyIds: [propertyId],
    activePropertyId: propertyId,
    canAccessAllProperties: true,
    resolvedPropertyId: propertyId,
  };
};

export const drainCommunicationAutomationsOnce = async (
  options: Partial<CommunicationAutomationWorkerOptions> & { triggeredBy?: "manual" | "worker" | "api" } = {},
) => {
  const envOptions = readCommunicationAutomationWorkerOptions();
  const store = createConfiguredCommunicationAutomationStore();
  try {
    return await store.drainScheduledEvents(createCommunicationAutomationSystemContext(), {
      batchSize: options.batchSize ?? envOptions.batchSize,
      lookaheadHours: options.lookaheadHours ?? envOptions.lookaheadHours,
      triggeredBy: options.triggeredBy || "manual",
    });
  } finally {
    await store.close();
  }
};

export const createCommunicationAutomationWorker = (
  options = readCommunicationAutomationWorkerOptions(),
) => {
  let timer: NodeJS.Timeout | null = null;
  let currentRun: Promise<void> | null = null;
  const status: CommunicationAutomationWorkerRuntimeStatus = {
    enabled: Boolean(options.enabled),
    running: false,
    inProgress: false,
    intervalMs: options.intervalMs,
    batchSize: options.batchSize,
    lookaheadHours: options.lookaheadHours,
    lastRunStartedAt: null,
    lastRunFinishedAt: null,
    lastRunSummary: null,
    lastError: null,
  };

  const runOnce = async () => {
    if (status.inProgress) return { skipped: true, reason: "already_running", status: { ...status } };
    status.inProgress = true;
    status.lastRunStartedAt = new Date().toISOString();
    status.lastError = null;
    try {
      const summary = await drainCommunicationAutomationsOnce({
        batchSize: status.batchSize,
        lookaheadHours: status.lookaheadHours,
        triggeredBy: "worker",
      });
      status.lastRunSummary = summary;
      return { skipped: false, status: { ...status }, summary };
    } catch (error) {
      status.lastError = error instanceof Error ? error.message : "COMMUNICATION_AUTOMATION_WORKER_ERROR";
      return { skipped: false, status: { ...status }, error: status.lastError };
    } finally {
      status.inProgress = false;
      status.lastRunFinishedAt = new Date().toISOString();
    }
  };

  const schedule = () => {
    if (!status.enabled || timer) return;
    timer = setInterval(() => {
      currentRun = runOnce().then(() => undefined);
    }, status.intervalMs);
    timer.unref?.();
  };

  return {
    start() {
      if (!status.enabled) return false;
      if (status.running) return true;
      status.running = true;
      schedule();
      currentRun = runOnce().then(() => undefined);
      return true;
    },
    async stop() {
      status.running = false;
      if (timer) clearInterval(timer);
      timer = null;
      if (currentRun) await currentRun.catch(() => undefined);
      return { ...status };
    },
    async runOnce() {
      return runOnce();
    },
    async getStatus() {
      return { ...status };
    },
  };
};

let communicationAutomationWorkerInstance: CommunicationAutomationWorkerHandle | null = null;

const getCommunicationAutomationWorker = () => {
  if (!communicationAutomationWorkerInstance) {
    communicationAutomationWorkerInstance = createCommunicationAutomationWorker();
  }
  return communicationAutomationWorkerInstance;
};

export const communicationAutomationWorker = {
  start() {
    return getCommunicationAutomationWorker().start();
  },
  async stop() {
    if (!communicationAutomationWorkerInstance) {
      return {
        enabled: false,
        running: false,
        inProgress: false,
        ...readCommunicationAutomationWorkerOptions(),
        lastRunStartedAt: null,
        lastRunFinishedAt: null,
        lastRunSummary: null,
        lastError: null,
      };
    }
    return communicationAutomationWorkerInstance.stop();
  },
  async runOnce() {
    return getCommunicationAutomationWorker().runOnce();
  },
  async getStatus() {
    return getCommunicationAutomationWorker().getStatus();
  },
};
