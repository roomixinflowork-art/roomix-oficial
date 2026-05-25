/**
 * In-memory room mapping for the Channel Manager inbound flow.
 *
 * Purpose: given a (tenantId, propertyId, channel, externalListingId), return
 * the internal roomId the reservation should be created against. Without a
 * mapping, the inbound orchestrator MUST refuse to create the reservation
 * (the operator gets a "room_mapping_missing" error and must register the
 * mapping via the admin endpoint first).
 *
 * Scope discipline
 *   - SAFETY FIRST: never falls back to "first room available" or any
 *     guess. Either the mapping is present or the inbound is rejected.
 *   - tenant/property isolation is enforced inside this module — mapping
 *     keys are `(tenantId, propertyId, channel, externalListingId)`.
 *   - Cross-tenant or cross-property lookups return null, never a foreign
 *     room id.
 *
 * Storage model
 *   - In-memory Map (process-local). Survives the lifetime of the Node
 *     process; a deploy resets it. A future sprint can promote this to a
 *     `channel_manager_room_mappings` table without changing the public
 *     interface — every method already takes `(tenantId, propertyId)`.
 *   - Optional seed from `CHANNEL_MANAGER_INBOUND_ROOM_MAPPINGS` env var
 *     (JSON array) so homologation can boot with deterministic mappings.
 */

import type { ChannelManagerInboundChannel } from "../src/utils/channelManagerInboundContract.ts";

export interface RoomMappingRecord {
  id: string;
  tenantId: string;
  propertyId: string;
  channel: ChannelManagerInboundChannel;
  externalListingId: string;
  internalRoomId: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface RegisterMappingInput {
  tenantId: string;
  propertyId: string;
  channel: ChannelManagerInboundChannel;
  externalListingId: string;
  internalRoomId: string;
}

export interface ChannelManagerInboundRoomMappingStore {
  register(input: RegisterMappingInput): RoomMappingRecord;
  resolve(scope: {
    tenantId: string;
    propertyId: string;
    channel: ChannelManagerInboundChannel;
    externalListingId: string;
  }): RoomMappingRecord | null;
  list(scope: { tenantId: string; propertyId: string }): RoomMappingRecord[];
  deactivate(scope: { tenantId: string; propertyId: string }, mappingId: string): RoomMappingRecord | null;
  /** Test helper. */
  __dangerouslyClearForTests(): void;
}

const norm = (value: unknown): string => {
  if (value === null || value === undefined) return "";
  return String(value).trim().toLowerCase();
};

const compositeKey = (tenantId: string, propertyId: string, channel: string, externalListingId: string) =>
  [norm(tenantId), norm(propertyId), norm(channel), norm(externalListingId)].join("::");

const ALLOWED: ReadonlySet<ChannelManagerInboundChannel> = new Set([
  "booking",
  "airbnb",
  "expedia",
  "channel_manager",
  "direct",
  "other",
]);

export const createChannelManagerInboundRoomMappingStore = (): ChannelManagerInboundRoomMappingStore => {
  const byKey = new Map<string, RoomMappingRecord>();
  const byId = new Map<string, RoomMappingRecord>();
  let seq = 0;

  const validate = (input: RegisterMappingInput) => {
    if (!input || typeof input !== "object") throw new Error("ROOM_MAPPING_INPUT_REQUIRED");
    if (!norm(input.tenantId)) throw new Error("ROOM_MAPPING_TENANT_REQUIRED");
    if (!norm(input.propertyId)) throw new Error("ROOM_MAPPING_PROPERTY_REQUIRED");
    if (!ALLOWED.has(input.channel)) throw new Error("ROOM_MAPPING_CHANNEL_INVALID");
    if (!norm(input.externalListingId)) throw new Error("ROOM_MAPPING_LISTING_REQUIRED");
    if (!norm(input.internalRoomId)) throw new Error("ROOM_MAPPING_ROOM_REQUIRED");
  };

  return {
    register(input) {
      validate(input);
      const key = compositeKey(input.tenantId, input.propertyId, input.channel, input.externalListingId);
      const existing = byKey.get(key);
      const now = new Date().toISOString();
      if (existing) {
        // Update internalRoomId / reactivate if mapping already exists.
        const updated: RoomMappingRecord = {
          ...existing,
          internalRoomId: String(input.internalRoomId).trim(),
          active: true,
          updatedAt: now,
        };
        byKey.set(key, updated);
        byId.set(existing.id, updated);
        return updated;
      }
      seq += 1;
      const id = `cmim-${Date.now().toString(36)}-${seq.toString(36)}`;
      const record: RoomMappingRecord = {
        id,
        tenantId: String(input.tenantId).trim(),
        propertyId: String(input.propertyId).trim(),
        channel: input.channel,
        externalListingId: String(input.externalListingId).trim(),
        internalRoomId: String(input.internalRoomId).trim(),
        active: true,
        createdAt: now,
        updatedAt: now,
      };
      byKey.set(key, record);
      byId.set(id, record);
      return record;
    },
    resolve(scope) {
      if (!scope) return null;
      const key = compositeKey(scope.tenantId, scope.propertyId, scope.channel, scope.externalListingId);
      const found = byKey.get(key);
      if (!found || !found.active) return null;
      // Defense in depth: re-check tenant/property even though the key
      // includes them. Prevents silent foreign-key bleed if the in-memory
      // map ever desyncs.
      if (norm(found.tenantId) !== norm(scope.tenantId)) return null;
      if (norm(found.propertyId) !== norm(scope.propertyId)) return null;
      return found;
    },
    list(scope) {
      const out: RoomMappingRecord[] = [];
      const tenant = norm(scope.tenantId);
      const property = norm(scope.propertyId);
      for (const m of byKey.values()) {
        if (norm(m.tenantId) !== tenant) continue;
        if (norm(m.propertyId) !== property) continue;
        out.push(m);
      }
      return out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    },
    deactivate(scope, mappingId) {
      const found = byId.get(mappingId);
      if (!found) return null;
      if (norm(found.tenantId) !== norm(scope.tenantId)) return null;
      if (norm(found.propertyId) !== norm(scope.propertyId)) return null;
      const now = new Date().toISOString();
      const updated: RoomMappingRecord = { ...found, active: false, updatedAt: now };
      byId.set(mappingId, updated);
      byKey.set(
        compositeKey(found.tenantId, found.propertyId, found.channel, found.externalListingId),
        updated,
      );
      return updated;
    },
    __dangerouslyClearForTests() {
      byKey.clear();
      byId.clear();
      seq = 0;
    },
  };
};

/**
 * Optional env seed. Set `CHANNEL_MANAGER_INBOUND_ROOM_MAPPINGS` to a JSON
 * array of `{tenantId, propertyId, channel, externalListingId, internalRoomId}`
 * to pre-populate the in-memory store on boot. Useful for homologation, where
 * we want deterministic mappings without an admin click.
 *
 * Bad entries are skipped silently (no crash). The seed runs at most once per
 * process — call `seedRoomMappingsFromEnv(store)` from `server.ts` at startup.
 */
export const seedRoomMappingsFromEnv = (store: ChannelManagerInboundRoomMappingStore): number => {
  const raw = process.env.CHANNEL_MANAGER_INBOUND_ROOM_MAPPINGS;
  if (!raw) return 0;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return 0;
  }
  if (!Array.isArray(parsed)) return 0;
  let count = 0;
  for (const entry of parsed) {
    if (!entry || typeof entry !== "object") continue;
    try {
      store.register(entry as RegisterMappingInput);
      count += 1;
    } catch {
      // skip bad row, keep going
    }
  }
  return count;
};

export const channelManagerInboundRoomMappingStore: ChannelManagerInboundRoomMappingStore =
  createChannelManagerInboundRoomMappingStore();
