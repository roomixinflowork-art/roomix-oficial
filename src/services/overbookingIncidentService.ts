/**
 * Overbooking Incident Service (in-memory, no DB).
 *
 * Purpose
 * -------
 * When an OTA channel (Booking, Airbnb, Expedia) submits a reservation that
 * overlaps an existing reservation or operational block, the system MUST NOT:
 *   - silently 409 the OTA payload (operators never see it),
 *   - overwrite the existing reservation,
 *   - auto-cancel either side, or
 *   - create a fake guest record.
 *
 * Instead it records an *incident* that an operator resolves manually.
 *
 * Scope
 * -----
 * This module ships the SERVICE CONTRACT only. It is intentionally an in-memory
 * Map (no schema migration) so we can wire it from the OTA inbound handlers
 * without committing to a table shape before the migration sprint approves
 * one. The contract here is a JSON-serializable shape — promoting to a
 * Postgres-backed store later is a drop-in replacement.
 *
 * Tenant / property isolation is enforced inside this module:
 *   - `record()` requires propertyId + tenantId.
 *   - `list()` returns ONLY incidents whose propertyId matches the caller.
 *   - Cross-tenant property collisions are isolated by (tenantId, propertyId).
 *
 * Idempotency
 * -----------
 * The same OTA webhook can fire twice. Incidents are de-duplicated by the
 * composite key (tenantId, propertyId, sourceChannel, externalReservationId).
 * Re-recording an existing incident returns the original id without creating
 * a duplicate.
 */

export type OverbookingSourceChannel =
  | "booking"
  | "airbnb"
  | "expedia"
  | "channel_manager"
  | "roomix_direct"
  | "direct"
  | "manual"
  | "other";

export type OverbookingResolutionType =
  | "relocated"
  | "cancelled_external"
  | "cancelled_internal"
  | "accepted_risk"
  | "ignored"
  | "other";

export type OverbookingStatus = "open" | "resolved" | "ignored";

export type OverbookingSeverity = "warning" | "critical";

export interface OverbookingIncidentInput {
  tenantId: string;
  propertyId: string;
  roomId: string;
  bedId?: string | null;
  /** OTA payload reservation id, when applicable. Used for idempotency. */
  externalReservationId?: string | null;
  /** Internal reservation id that already holds the dates (the winner). */
  existingReservationId?: string | null;
  /** Internal block id, if the existing record is a block, not a reservation. */
  existingBlockId?: string | null;
  /** When the incoming OTA reservation was created internally (even if rejected). */
  incomingReservationId?: string | null;
  sourceChannel: OverbookingSourceChannel;
  checkInDate: string; // YYYY-MM-DD
  checkOutDate: string; // YYYY-MM-DD, exclusive
  nights?: number | null;
  severity?: OverbookingSeverity;
  notes?: string | null;
  createdBy?: string | null; // "system" if from inbound webhook
}

export interface OverbookingIncident extends OverbookingIncidentInput {
  id: string;
  status: OverbookingStatus;
  resolutionType?: OverbookingResolutionType | null;
  createdAt: string;
  updatedAt: string;
  resolvedAt?: string | null;
}

export interface OverbookingIncidentService {
  record(input: OverbookingIncidentInput): { incident: OverbookingIncident; created: boolean };
  list(scope: { tenantId: string; propertyId: string; status?: OverbookingStatus }): OverbookingIncident[];
  get(scope: { tenantId: string; propertyId: string }, id: string): OverbookingIncident | null;
  resolve(
    scope: { tenantId: string; propertyId: string },
    id: string,
    payload: { resolutionType: OverbookingResolutionType; notes?: string | null; resolvedBy?: string | null },
  ): OverbookingIncident | null;
  countOpen(scope: { tenantId: string; propertyId: string }): number;
  /** Test helper. Production callers should not need this. */
  __dangerouslyClearForTests(): void;
}

const norm = (value: unknown): string => (value === null || value === undefined ? "" : String(value).trim().toLowerCase());

const dateKey = (value: string): string => String(value).slice(0, 10);

const computeNights = (checkInDate: string, checkOutDate: string): number => {
  const a = new Date(`${dateKey(checkInDate)}T00:00:00Z`).getTime();
  const b = new Date(`${dateKey(checkOutDate)}T00:00:00Z`).getTime();
  if (Number.isNaN(a) || Number.isNaN(b) || b <= a) return 0;
  return Math.max(1, Math.round((b - a) / 86_400_000));
};

const idempotencyKey = (input: { tenantId: string; propertyId: string; sourceChannel: string; externalReservationId?: string | null }): string | null => {
  if (!input.externalReservationId) return null;
  return [
    norm(input.tenantId),
    norm(input.propertyId),
    norm(input.sourceChannel),
    norm(input.externalReservationId),
  ].join("::");
};

const scopeKey = (scope: { tenantId: string; propertyId: string }): string =>
  `${norm(scope.tenantId)}::${norm(scope.propertyId)}`;

/**
 * Factory. Returns a fresh service instance — tests can spin up isolated stores
 * without leaking state between cases. Production code typically uses a single
 * shared instance from `createOverbookingIncidentService()` exported below.
 */
export const createOverbookingIncidentService = (): OverbookingIncidentService => {
  const incidents = new Map<string, OverbookingIncident>();
  const idempotencyIndex = new Map<string, string>(); // idempotencyKey -> incidentId
  let seq = 0;
  const newId = () => {
    seq += 1;
    return `ovb-${Date.now().toString(36)}-${seq.toString(36)}`;
  };

  const validate = (input: OverbookingIncidentInput) => {
    if (!input || typeof input !== "object") throw new Error("OVERBOOKING_INPUT_REQUIRED");
    if (!norm(input.tenantId)) throw new Error("OVERBOOKING_TENANT_REQUIRED");
    if (!norm(input.propertyId)) throw new Error("OVERBOOKING_PROPERTY_REQUIRED");
    if (!norm(input.roomId)) throw new Error("OVERBOOKING_ROOM_REQUIRED");
    if (!norm(input.sourceChannel)) throw new Error("OVERBOOKING_CHANNEL_REQUIRED");
    if (!dateKey(input.checkInDate) || !dateKey(input.checkOutDate)) {
      throw new Error("OVERBOOKING_DATES_REQUIRED");
    }
    if (dateKey(input.checkInDate) >= dateKey(input.checkOutDate)) {
      throw new Error("OVERBOOKING_DATES_INVALID");
    }
  };

  const scopedFind = (scope: { tenantId: string; propertyId: string }, id: string) => {
    const found = incidents.get(id);
    if (!found) return null;
    if (norm(found.tenantId) !== norm(scope.tenantId)) return null;
    if (norm(found.propertyId) !== norm(scope.propertyId)) return null;
    return found;
  };

  return {
    record(input) {
      validate(input);
      const idemKey = idempotencyKey(input);
      if (idemKey) {
        const existingId = idempotencyIndex.get(idemKey);
        if (existingId) {
          const existing = incidents.get(existingId);
          if (existing) return { incident: existing, created: false };
        }
      }
      const id = newId();
      const now = new Date().toISOString();
      const incident: OverbookingIncident = {
        ...input,
        id,
        status: "open",
        severity: input.severity || "warning",
        nights: input.nights ?? computeNights(input.checkInDate, input.checkOutDate),
        createdAt: now,
        updatedAt: now,
        resolvedAt: null,
        resolutionType: null,
        bedId: input.bedId ?? null,
        externalReservationId: input.externalReservationId ?? null,
        existingReservationId: input.existingReservationId ?? null,
        existingBlockId: input.existingBlockId ?? null,
        incomingReservationId: input.incomingReservationId ?? null,
        notes: input.notes ?? null,
        createdBy: input.createdBy ?? null,
      };
      incidents.set(id, incident);
      if (idemKey) idempotencyIndex.set(idemKey, id);
      return { incident, created: true };
    },
    list(scope) {
      const scopeId = scopeKey(scope);
      const out: OverbookingIncident[] = [];
      for (const i of incidents.values()) {
        if (`${norm(i.tenantId)}::${norm(i.propertyId)}` !== scopeId) continue;
        if (scope.status && i.status !== scope.status) continue;
        out.push(i);
      }
      // Most recent first.
      return out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    },
    get(scope, id) {
      return scopedFind(scope, id);
    },
    resolve(scope, id, payload) {
      const found = scopedFind(scope, id);
      if (!found) return null;
      if (found.status !== "open") return found;
      const now = new Date().toISOString();
      const updated: OverbookingIncident = {
        ...found,
        status: payload.resolutionType === "ignored" ? "ignored" : "resolved",
        resolutionType: payload.resolutionType,
        notes: payload.notes ?? found.notes,
        updatedAt: now,
        resolvedAt: now,
      };
      incidents.set(id, updated);
      return updated;
    },
    countOpen(scope) {
      const scopeId = scopeKey(scope);
      let n = 0;
      for (const i of incidents.values()) {
        if (`${norm(i.tenantId)}::${norm(i.propertyId)}` !== scopeId) continue;
        if (i.status === "open") n += 1;
      }
      return n;
    },
    __dangerouslyClearForTests() {
      incidents.clear();
      idempotencyIndex.clear();
      seq = 0;
    },
  };
};

/**
 * Singleton instance for the running process. OTA inbound handlers and the UI
 * listing endpoint share this same store. Tests should prefer
 * `createOverbookingIncidentService()` to avoid bleed.
 */
export const overbookingIncidentService: OverbookingIncidentService =
  createOverbookingIncidentService();
