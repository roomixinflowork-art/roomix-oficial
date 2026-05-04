import crypto from "node:crypto";
import { channelManagerClient, type RoomixOperationalEventPayload } from "./channelManagerClient.ts";
import { createConfiguredAuthStore, type PersistentAuthStore } from "./db/authRepository.ts";
import {
  createConfiguredChannelManagerOutboxStore,
  sanitizeChannelManagerOutboxJson,
  type ChannelManagerOutboxRecord,
  type ChannelManagerOutboxStats,
  type ChannelManagerOutboxStore,
} from "./db/channelManagerOutboxRepository.ts";
import { SecurityError, type AuthContext } from "./security.ts";
import { readChannelManagerOutboxMaxAttempts } from "./channelManagerOutboxConfig.ts";

/**
 * Roomix Direct Channel Outbox.
 *
 * Durable PMS -> Channel Manager bridge. Local PMS writes always go to the
 * database first; delivery to Channel Manager is best-effort and retryable, so
 * a Channel Manager outage does not break the reservation operation.
 */

export type OutboxEventType =
  | "reservation.created"
  | "reservation.cancelled"
  | "availability.blocked"
  | "availability.released";

export type OutboxDeliveryStatus = ChannelManagerOutboxRecord["status"];

export type OutboxMessage = ChannelManagerOutboxRecord;

type AddOutboxMessageInput = {
  tenantId: string;
  propertyId: string;
  workspaceId: string;
  externalPropertyId: string;
  eventType: OutboxEventType | "created" | "modified" | "cancelled";
  payload: Record<string, unknown>;
  eventId?: string;
  idempotencyKey?: string;
  maxAttempts?: number;
};

let storeSingleton: ChannelManagerOutboxStore | null = null;
let auditStoreSingleton: PersistentAuthStore | null = null;

const getStore = () => {
  if (!storeSingleton) storeSingleton = createConfiguredChannelManagerOutboxStore();
  return storeSingleton;
};

const getAuditStore = () => {
  if (!auditStoreSingleton) auditStoreSingleton = createConfiguredAuthStore();
  return auditStoreSingleton;
};

const nowIso = () => new Date().toISOString();

const normalizeEventType = (value: AddOutboxMessageInput["eventType"]): OutboxEventType => {
  if (value === "created" || value === "modified") return "reservation.created";
  if (value === "cancelled") return "reservation.cancelled";
  return value;
};

const sanitizePayload = (value: unknown): Record<string, unknown> =>
  sanitizeChannelManagerOutboxJson(value);

const buildIdempotencyKey = (input: {
  propertyId: string;
  eventType: OutboxEventType;
  payload: Record<string, unknown>;
}) => {
  const reservationId = String(input.payload.reservationId || input.payload.externalReservationId || "");
  const roomId = String(input.payload.roomId || input.payload.externalUnitId || "");
  const checkIn = String(input.payload.checkIn || input.payload.checkInDate || "");
  const checkOut = String(input.payload.checkOut || input.payload.checkOutDate || "");
  return [input.propertyId, input.eventType, reservationId || roomId || "reference", checkIn, checkOut]
    .filter(Boolean)
    .join(":");
};

const toOperationalPayload = (input: AddOutboxMessageInput, normalizedEventType: OutboxEventType): RoomixOperationalEventPayload => {
  const sanitized = sanitizePayload(input.payload);
  const reservationId = String(sanitized.reservationId || sanitized.externalReservationId || "");
  const eventId = input.eventId || String(sanitized.eventId || "") || `evt_${crypto.randomUUID()}`;
  const idempotencyKey =
    input.idempotencyKey ||
    String(sanitized.idempotencyKey || "") ||
    buildIdempotencyKey({ propertyId: input.propertyId, eventType: normalizedEventType, payload: sanitized });
  const defaultStatus =
    normalizedEventType === "reservation.cancelled" || normalizedEventType === "availability.released"
      ? "CANCELLED"
      : "PENDING";

  const metadataSource =
    sanitized.metadata && typeof sanitized.metadata === "object" && !Array.isArray(sanitized.metadata)
      ? sanitizePayload(sanitized.metadata)
      : {};

  return {
    eventId,
    eventType: normalizedEventType,
    idempotencyKey,
    propertyId: input.propertyId,
    externalPropertyId: input.externalPropertyId,
    workspaceId: input.workspaceId,
    roomId: sanitized.roomId ? String(sanitized.roomId) : sanitized.externalUnitId ? String(sanitized.externalUnitId) : undefined,
    roomTypeId: sanitized.roomTypeId ? String(sanitized.roomTypeId) : undefined,
    reservationId: reservationId || eventId,
    source: String(sanitized.source || "roomix_direct").toLowerCase(),
    checkIn: String(sanitized.checkIn || sanitized.checkInDate || ""),
    checkOut: String(sanitized.checkOut || sanitized.checkOutDate || ""),
    status: String(sanitized.status || defaultStatus),
    timestamp: String(sanitized.timestamp || sanitized.occurredAt || nowIso()),
    metadata: {
      ...metadataSource,
      externalReservationId: reservationId || undefined,
      externalUnitId: sanitized.externalUnitId ? String(sanitized.externalUnitId) : undefined,
      guestCount: sanitized.guestCount,
      totalAmount: sanitized.totalAmount,
      currency: sanitized.currency,
      domainEvents: sanitized.domainEvents,
      outboxPreparedBy: "roomix-saas",
    },
  };
};

const retryDelayMs = (attempts: number) => Math.min(10 * 60 * 1000, 15_000 * Math.max(1, 2 ** Math.max(0, attempts - 1)));

const resolveMaxAttempts = (value?: number) => value ?? readChannelManagerOutboxMaxAttempts();

const recordOutboxAudit = async (
  action: string,
  event: ChannelManagerOutboxRecord,
  metadata: Record<string, unknown> = {},
  actor?: { userId?: string; role?: string },
) => {
  try {
    await getAuditStore().recordAudit({
      actorUserId: actor?.userId,
      actorRole: actor?.role,
      tenantId: event.tenantId,
      organizationId: event.organizationId,
      propertyId: event.propertyId,
      eventType: action,
      action,
      entityType: "channel_manager_outbox",
      entityId: event.eventId,
      severity: action.includes("dead_letter") || action.includes("failed") ? "error" : "info",
      metadata: {
        actor: actor?.userId ? "user" : "system",
        propertyId: event.propertyId,
        eventType: event.eventType,
        reservationId: event.reservationId,
        attempts: event.attempts,
        status: event.status,
        ...metadata,
      },
    });
  } catch (error) {
    if (process.env.NODE_ENV !== "test") {
      console.error("[OUTBOX_AUDIT_ERROR]", error instanceof Error ? error.message : "unknown");
    }
  }
};

const classifyDeliveryError = (error: unknown, attempts: number, maxAttempts = readChannelManagerOutboxMaxAttempts()) => {
  const message = error instanceof Error ? error.message : String(error || "CHANNEL_MANAGER_DELIVERY_FAILED");
  const statusMatch = message.match(/CHANNEL_MANAGER_(\d{3})/);
  const statusCode = statusMatch ? Number(statusMatch[1]) : 0;
  const code = statusCode ? `CHANNEL_MANAGER_${statusCode}` : "CHANNEL_MANAGER_DELIVERY_FAILED";

  if (statusCode === 409) {
    return { code, message, retrying: false, ignored: true, retryAt: null as Date | null };
  }

  if (statusCode === 401 || statusCode === 403) {
    return { code, message, retrying: false, ignored: false, retryAt: null as Date | null };
  }

  const canRetry = attempts < maxAttempts;
  return {
    code,
    message,
    retrying: canRetry,
    ignored: false,
    retryAt: canRetry ? new Date(Date.now() + retryDelayMs(attempts)) : null,
  };
};

export const deliverOutboxEvent = async (
  eventId: string,
  options: { maxAttempts?: number; workerId?: string; lockTimeoutMs?: number } = {},
) => {
  const store = getStore();
  const existing = await store.getByEventId(eventId);
  if (!existing) throw new SecurityError(404, "CHANNEL_MANAGER_OUTBOX_EVENT_NOT_FOUND");
  if (existing.status === "delivered" || existing.status === "ignored") return existing;
  if (existing.status === "failed" && existing.requiresManualReview) return existing;

  const lockTimeoutMs = options.lockTimeoutMs ?? 5 * 60 * 1000;
  const delivering = await store.markDelivering(
    eventId,
    new Date(),
    options.workerId || "roomix-outbox-worker",
    new Date(Date.now() - lockTimeoutMs),
  );
  if (!delivering) return existing;
  const event = delivering;
  const maxAttempts = resolveMaxAttempts(options.maxAttempts);

  try {
    const response = await channelManagerClient.sendOperationalEvent(event.tenantId, event.workspaceId, event.payload);
    if ((response as Record<string, unknown> | undefined)?.ignored === true) {
      return await store.markIgnored(eventId, "CHANNEL_MANAGER_EVENT_IGNORED", "Channel Manager ignored loop-safe event");
    }
    return await store.markDelivered(eventId, {
      deliveredBy: "roomix-saas-outbox",
      channelManagerResponse: response,
    });
  } catch (error) {
    const classification = classifyDeliveryError(error, event.attempts + 1, maxAttempts);
    if (classification.ignored) {
      return await store.markIgnored(eventId, classification.code, classification.message);
    }
    const failed = await store.markFailed(eventId, {
      code: classification.code,
      message: classification.message,
      retrying: classification.retrying,
      retryAt: classification.retryAt,
    });
    if (failed && !classification.retrying && !classification.ignored) {
      await recordOutboxAudit("channel_manager_outbox_dead_lettered", failed, {
        errorCode: classification.code,
        errorMessage: classification.message,
      });
    }
    console.error(`[OUTBOX] Failed to deliver ${eventId}:`, classification.message);
    return failed;
  }
};

export const deliverPendingChannelManagerOutboxEvents = async (
  options: { limit?: number; maxAttempts?: number; workerId?: string; lockTimeoutMs?: number } = {},
) => {
  const store = getStore();
  const candidates = await store.listDueEvents(options.limit ?? 25, new Date(), options.lockTimeoutMs);
  const results: Array<ChannelManagerOutboxRecord | null> = [];
  for (const event of candidates) {
    results.push(await deliverOutboxEvent(event.eventId, {
      maxAttempts: options.maxAttempts,
      workerId: options.workerId,
      lockTimeoutMs: options.lockTimeoutMs,
    }));
  }
  return results;
};

export const directChannelOutbox = {
  addEvent: async (input: AddOutboxMessageInput) => {
    const eventType = normalizeEventType(input.eventType);
    const payload = toOperationalPayload(input, eventType);
    const store = getStore();
    const { event, reused } = await store.createOrGetEvent({
      tenantId: input.tenantId,
      workspaceId: input.workspaceId,
      propertyId: input.propertyId,
      externalPropertyId: input.externalPropertyId,
      eventType,
      eventId: payload.eventId,
      idempotencyKey: payload.idempotencyKey,
      roomId: payload.roomId || null,
      roomTypeId: payload.roomTypeId || null,
      reservationId: payload.reservationId || null,
      source: payload.source || "roomix_direct",
      checkIn: payload.checkIn,
      checkOut: payload.checkOut,
      payload,
      metadata: {
        outboxPreparedBy: "roomix-saas",
        maxAttempts: resolveMaxAttempts(input.maxAttempts),
      },
    });

    if (!reused) {
      console.log(`[OUTBOX] ${eventType} persisted for reservation ${payload.reservationId}`);
    }
    if (event.status !== "delivered" && event.status !== "ignored") {
      await deliverPendingChannelManagerOutboxEvents({ maxAttempts: resolveMaxAttempts(input.maxAttempts) });
    }
    return event;
  },

  processQueue: async () => {
    await deliverPendingChannelManagerOutboxEvents();
  },

  deliverOutboxEvent,

  deliverPendingChannelManagerOutboxEvents,

  getStats: async (): Promise<ChannelManagerOutboxStats> => getStore().getStats(),

  listEvents: async () => {
    const stats = await getStore().getStats();
    return { stats };
  },

  listEventsForProperty: async (context: AuthContext, propertyId: string, limit = 100) =>
    getStore().listByProperty(context, propertyId, limit),

  retryEventForProperty: async (context: AuthContext, propertyId: string, eventId: string) => {
    const events = await getStore().listByProperty(context, propertyId, 250);
    const event = events.find((item) => item.eventId === eventId || item.id === eventId);
    if (!event) throw new SecurityError(404, "CHANNEL_MANAGER_OUTBOX_EVENT_NOT_FOUND");
    await getStore().retryManually(event.eventId, context.actorUserId, new Date(), {
      code: "CHANNEL_MANAGER_OUTBOX_MANUAL_RETRY",
      message: `Retry requested by ${context.actorUserId}`,
    });
    const delivered = await deliverOutboxEvent(event.eventId);
    if (delivered) {
      await recordOutboxAudit(
        "channel_manager_outbox_manual_retry",
        delivered,
        { retryRequestedBy: context.actorUserId, status: delivered.status },
        { userId: context.actorUserId, role: context.securityRole },
      );
    }
    return delivered;
  },
};
