import crypto from "node:crypto";
import {
  closePostgresPool,
  getDatabaseProvider,
  openPostgresPool,
  openRoomixDatabase,
  type DatabaseProvider,
  type RoomixDatabase,
  type RoomixPostgresPool,
} from "./database.ts";
import { SecurityError, type AuthContext } from "../security.ts";

// --- Types ---

export type PaymentProvider = "mercado_pago" | "infinitepay";
export type GatewayStatus = "disconnected" | "connected" | "error" | "expired";
export type GatewayMode = "sandbox" | "production";
export type PaymentRecordType = "reservation" | "direct_booking" | "service" | "manual" | "deposit" | "balance";
export type PaymentRecordStatus =
  | "pending"
  | "approved"
  | "rejected"
  | "cancelled"
  | "refunded"
  | "expired"
  | "failed"
  | "in_process"
  | "in_mediation";
export type WebhookProcessingStatus = "received" | "processed" | "ignored" | "failed" | "duplicate";

export type GatewayConnection = {
  id: string;
  tenantId: string;
  organizationId: string;
  propertyId: string;
  provider: PaymentProvider;
  status: GatewayStatus;
  mode: GatewayMode;
  displayName: string | null;
  externalAccountId: string | null;
  accessTokenEncrypted: string | null;
  refreshTokenEncrypted: string | null;
  publicKeyEncrypted: string | null;
  secretsEncrypted: string | null;
  providerMetadata: Record<string, unknown>;
  lastConnectedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
};

export type GatewayConnectionPublic = Omit<
  GatewayConnection,
  "accessTokenEncrypted" | "refreshTokenEncrypted" | "publicKeyEncrypted" | "secretsEncrypted"
> & {
  hasAccessToken: boolean;
  hasRefreshToken: boolean;
  hasPublicKey: boolean;
  hasSecrets: boolean;
};

export type PaymentRecord = {
  id: string;
  tenantId: string;
  organizationId: string;
  propertyId: string;
  reservationId: string | null;
  serviceId: string | null;
  gatewayProvider: string;
  gatewayConnectionId: string;
  type: PaymentRecordType;
  status: PaymentRecordStatus;
  amount: number;
  currency: string;
  description: string | null;
  internalReference: string;
  externalReference: string | null;
  externalPaymentId: string | null;
  externalOrderId: string | null;
  paymentUrl: string | null;
  receiptUrl: string | null;
  paymentMethod: string | null;
  installments: number;
  rawProviderStatus: string | null;
  providerPayload: Record<string, unknown>;
  paidAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type WebhookEvent = {
  id: string;
  provider: string;
  propertyId: string | null;
  paymentRecordId: string | null;
  externalEventId: string | null;
  eventType: string | null;
  signatureValid: boolean;
  payload: Record<string, unknown>;
  processedAt: string | null;
  processingStatus: WebhookProcessingStatus;
  errorMessage: string | null;
  createdAt: string;
};

export type CreatePaymentInput = {
  propertyId: string;
  reservationId?: string;
  serviceId?: string;
  gatewayProvider: PaymentProvider;
  gatewayConnectionId: string;
  type: PaymentRecordType;
  amount: number;
  currency?: string;
  description?: string;
  externalReference?: string;
  expiresAt?: string;
};

export type UpdateGatewayInput = {
  displayName?: string;
  mode?: GatewayMode;
  status?: GatewayStatus;
  externalAccountId?: string;
  accessTokenEncrypted?: string;
  refreshTokenEncrypted?: string;
  publicKeyEncrypted?: string;
  secretsEncrypted?: string;
  providerMetadata?: Record<string, unknown>;
  lastConnectedAt?: string;
  lastError?: string | null;
};

// --- Encryption helpers ---

const ENCRYPTION_ALGORITHM = "aes-256-gcm";

const getEncryptionKey = () => {
  const key = process.env.PAYMENT_TOKEN_ENCRYPTION_KEY || process.env.ROOMIX_FIELD_ENCRYPTION_KEY;
  if (!key && process.env.NODE_ENV !== "production") {
    return crypto.createHash("sha256").update("roomix-development-payment-token-key").digest();
  }
  if (!key) throw new Error("PAYMENT_TOKEN_ENCRYPTION_KEY is required for payment gateway token encryption outside development.");
  const buf = Buffer.from(key, "hex");
  if (buf.length !== 32) throw new Error("Encryption key must be 32 bytes (64 hex characters).");
  return buf;
};

export const encryptToken = (plaintext: string): string => {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv(ENCRYPTION_ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
};

export const decryptToken = (ciphertext: string): string => {
  const key = getEncryptionKey();
  const [ivHex, tagHex, encHex] = ciphertext.split(":");
  if (!ivHex || !tagHex || !encHex) throw new Error("Invalid encrypted token format.");
  const decipher = crypto.createDecipheriv(ENCRYPTION_ALGORITHM, key, Buffer.from(ivHex, "hex"));
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  const decrypted = Buffer.concat([decipher.update(Buffer.from(encHex, "hex")), decipher.final()]);
  return decrypted.toString("utf8");
};

// --- Row types ---

type GatewayConnectionRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
  property_id: string;
  provider: PaymentProvider;
  status: GatewayStatus;
  mode: GatewayMode;
  display_name: string | null;
  external_account_id: string | null;
  access_token_encrypted: string | null;
  refresh_token_encrypted: string | null;
  public_key_encrypted: string | null;
  secrets_encrypted?: string | null;
  provider_metadata_json: string | Record<string, unknown>;
  last_connected_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
};

type PaymentRecordRow = {
  id: string;
  tenant_id: string;
  organization_id: string;
  property_id: string;
  reservation_id: string | null;
  service_id: string | null;
  gateway_provider: string;
  gateway_connection_id: string;
  type: PaymentRecordType;
  status: PaymentRecordStatus;
  amount: number | string;
  currency: string;
  description: string | null;
  internal_reference: string;
  external_reference?: string | null;
  external_payment_id: string | null;
  external_order_id: string | null;
  payment_url: string | null;
  receipt_url: string | null;
  payment_method: string | null;
  installments: number | string;
  raw_provider_status: string | null;
  provider_payload_json: string | Record<string, unknown>;
  paid_at: string | null;
  expires_at: string | null;
  created_at: string;
  updated_at: string;
};

type WebhookEventRow = {
  id: string;
  provider: string;
  property_id: string | null;
  payment_record_id: string | null;
  external_event_id: string | null;
  event_type: string | null;
  signature_valid: boolean | number;
  payload_json: string | Record<string, unknown>;
  processed_at: string | null;
  processing_status: WebhookProcessingStatus;
  error_message: string | null;
  created_at: string;
};

// --- Mappers ---

const nowIso = () => new Date().toISOString();

const parseJson = (value: string | Record<string, unknown> | null | undefined): Record<string, unknown> => {
  if (!value) return {};
  if (typeof value === "object") return value;
  try { return JSON.parse(value); } catch { return {}; }
};

export const redactPaymentPayload = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(redactPaymentPayload);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, entry]) => [
      key,
      /access.?token|refresh.?token|public.?key|secret|authorization|credential|password|api.?key|card|pan|cvv/i.test(key)
        ? "[REDACTED]"
        : redactPaymentPayload(entry),
    ]),
  );
};

const sanitizedJson = (value: unknown) => JSON.stringify(redactPaymentPayload(value || {}));

const connectionFromRow = (row: GatewayConnectionRow): GatewayConnection => ({
  id: row.id,
  tenantId: row.tenant_id,
  organizationId: row.organization_id,
  propertyId: row.property_id,
  provider: row.provider,
  status: row.status,
  mode: row.mode,
  displayName: row.display_name,
  externalAccountId: row.external_account_id,
  accessTokenEncrypted: row.access_token_encrypted,
  refreshTokenEncrypted: row.refresh_token_encrypted,
  publicKeyEncrypted: row.public_key_encrypted,
  secretsEncrypted: row.secrets_encrypted || null,
  providerMetadata: redactPaymentPayload(parseJson(row.provider_metadata_json)) as Record<string, unknown>,
  lastConnectedAt: row.last_connected_at,
  lastError: row.last_error,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const connectionToPublic = (conn: GatewayConnection): GatewayConnectionPublic => {
  const {
    accessTokenEncrypted,
    refreshTokenEncrypted,
    publicKeyEncrypted,
    secretsEncrypted,
    ...pub
  } = conn;
  return {
    ...pub,
    providerMetadata: redactPaymentPayload(pub.providerMetadata) as Record<string, unknown>,
    hasAccessToken: Boolean(accessTokenEncrypted),
    hasRefreshToken: Boolean(refreshTokenEncrypted),
    hasPublicKey: Boolean(publicKeyEncrypted),
    hasSecrets: Boolean(secretsEncrypted),
  };
};

const paymentFromRow = (row: PaymentRecordRow): PaymentRecord => ({
  id: row.id,
  tenantId: row.tenant_id,
  organizationId: row.organization_id,
  propertyId: row.property_id,
  reservationId: row.reservation_id,
  serviceId: row.service_id,
  gatewayProvider: row.gateway_provider,
  gatewayConnectionId: row.gateway_connection_id,
  type: row.type,
  status: row.status,
  amount: Number(row.amount),
  currency: row.currency,
  description: row.description,
  internalReference: row.internal_reference,
  externalReference: row.external_reference || null,
  externalPaymentId: row.external_payment_id,
  externalOrderId: row.external_order_id,
  paymentUrl: row.payment_url,
  receiptUrl: row.receipt_url,
  paymentMethod: row.payment_method,
  installments: Number(row.installments || 1),
  rawProviderStatus: row.raw_provider_status,
  providerPayload: redactPaymentPayload(parseJson(row.provider_payload_json)) as Record<string, unknown>,
  paidAt: row.paid_at,
  expiresAt: row.expires_at,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const webhookFromRow = (row: WebhookEventRow): WebhookEvent => ({
  id: row.id,
  provider: row.provider,
  propertyId: row.property_id,
  paymentRecordId: row.payment_record_id,
  externalEventId: row.external_event_id,
  eventType: row.event_type,
  signatureValid: row.signature_valid === true || row.signature_valid === 1,
  payload: redactPaymentPayload(parseJson(row.payload_json)) as Record<string, unknown>,
  processedAt: row.processed_at,
  processingStatus: row.processing_status,
  errorMessage: row.error_message,
  createdAt: row.created_at,
});

// --- Store interface ---

export type PaymentGatewayStore = {
  provider: DatabaseProvider;
  close(): Promise<void>;

  listConnections(context: AuthContext, propertyId: string): Promise<GatewayConnectionPublic[]>;
  getConnection(context: AuthContext, propertyId: string, provider: PaymentProvider): Promise<GatewayConnection | null>;
  upsertConnection(context: AuthContext, propertyId: string, provider: PaymentProvider, input: UpdateGatewayInput): Promise<GatewayConnection>;
  deleteConnection(context: AuthContext, propertyId: string, provider: PaymentProvider): Promise<void>;

  createPayment(context: AuthContext, input: CreatePaymentInput): Promise<PaymentRecord>;
  getPayment(context: AuthContext, propertyId: string, paymentId: string): Promise<PaymentRecord | null>;
  listPayments(context: AuthContext, propertyId: string, opts?: { reservationId?: string; limit?: number }): Promise<PaymentRecord[]>;
  updatePaymentStatus(paymentId: string, status: PaymentRecordStatus, extra?: Partial<PaymentRecord>): Promise<PaymentRecord | null>;
  findPaymentByExternalId(externalPaymentId: string): Promise<PaymentRecord | null>;
  findPaymentByExternalReference(externalReference: string): Promise<PaymentRecord | null>;

  findWebhookEvent(provider: PaymentProvider, externalEventId: string): Promise<WebhookEvent | null>;
  createWebhookEvent(event: Omit<WebhookEvent, "id" | "createdAt">): Promise<WebhookEvent>;
  updateWebhookEvent(eventId: string, update: { processingStatus: WebhookProcessingStatus; processedAt?: string; errorMessage?: string | null; paymentRecordId?: string }): Promise<void>;
};

// --- SQLite implementation ---

const createSqliteStore = (db: RoomixDatabase): PaymentGatewayStore => {
  const assertPropertyAccess = (context: AuthContext, propertyId: string) => {
    if (context.canAccessAllProperties) return;
    if (!context.allowedPropertyIds.includes(propertyId)) {
      throw new SecurityError(403, "PROPERTY_ACCESS_DENIED");
    }
  };

  return {
    provider: "sqlite",

    async close() { db.close(); },

    async listConnections(context, propertyId) {
      assertPropertyAccess(context, propertyId);
      const rows = db.prepare(
        "SELECT * FROM payment_gateway_connections WHERE property_id = ? AND tenant_id = ?",
      ).all(propertyId, context.tenantId) as GatewayConnectionRow[];
      return rows.map(connectionFromRow).map(connectionToPublic);
    },

    async getConnection(context, propertyId, provider) {
      assertPropertyAccess(context, propertyId);
      const row = db.prepare(
        "SELECT * FROM payment_gateway_connections WHERE property_id = ? AND provider = ? AND tenant_id = ?",
      ).get(propertyId, provider, context.tenantId) as GatewayConnectionRow | undefined;
      return row ? connectionFromRow(row) : null;
    },

    async upsertConnection(context, propertyId, provider, input) {
      assertPropertyAccess(context, propertyId);
      const existing = db.prepare(
        "SELECT id FROM payment_gateway_connections WHERE property_id = ? AND provider = ?",
      ).get(propertyId, provider) as { id: string } | undefined;

      const now = nowIso();
      if (existing) {
        const sets: string[] = ["updated_at = ?"];
        const params: any[] = [now];
        if (input.displayName !== undefined) { sets.push("display_name = ?"); params.push(input.displayName); }
        if (input.mode !== undefined) { sets.push("mode = ?"); params.push(input.mode); }
        if (input.status !== undefined) { sets.push("status = ?"); params.push(input.status); }
        if (input.externalAccountId !== undefined) { sets.push("external_account_id = ?"); params.push(input.externalAccountId); }
        if (input.accessTokenEncrypted !== undefined) { sets.push("access_token_encrypted = ?"); params.push(input.accessTokenEncrypted); }
        if (input.refreshTokenEncrypted !== undefined) { sets.push("refresh_token_encrypted = ?"); params.push(input.refreshTokenEncrypted); }
        if (input.publicKeyEncrypted !== undefined) { sets.push("public_key_encrypted = ?"); params.push(input.publicKeyEncrypted); }
        if (input.secretsEncrypted !== undefined) { sets.push("secrets_encrypted = ?"); params.push(input.secretsEncrypted); }
        if (input.providerMetadata !== undefined) { sets.push("provider_metadata_json = ?"); params.push(sanitizedJson(input.providerMetadata)); }
        if (input.lastConnectedAt !== undefined) { sets.push("last_connected_at = ?"); params.push(input.lastConnectedAt); }
        if (input.lastError !== undefined) { sets.push("last_error = ?"); params.push(input.lastError); }
        params.push(existing.id);
        db.prepare(`UPDATE payment_gateway_connections SET ${sets.join(", ")} WHERE id = ?`).run(...params);
        return connectionFromRow(
          db.prepare("SELECT * FROM payment_gateway_connections WHERE id = ?").get(existing.id) as GatewayConnectionRow,
        );
      }

      const id = crypto.randomUUID();
      db.prepare(`
        INSERT INTO payment_gateway_connections (id, tenant_id, organization_id, property_id, provider, status, mode, display_name, external_account_id, access_token_encrypted, refresh_token_encrypted, public_key_encrypted, secrets_encrypted, provider_metadata_json, last_connected_at, last_error, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, context.tenantId, context.organizationId, propertyId, provider,
        input.status || "disconnected", input.mode || "sandbox",
        input.displayName || null, input.externalAccountId || null,
        input.accessTokenEncrypted || null, input.refreshTokenEncrypted || null, input.publicKeyEncrypted || null,
        input.secretsEncrypted || null,
        sanitizedJson(input.providerMetadata || {}), input.lastConnectedAt || null, input.lastError || null,
        now, now,
      );
      return connectionFromRow(
        db.prepare("SELECT * FROM payment_gateway_connections WHERE id = ?").get(id) as GatewayConnectionRow,
      );
    },

    async deleteConnection(context, propertyId, provider) {
      assertPropertyAccess(context, propertyId);
      db.prepare(
        "DELETE FROM payment_gateway_connections WHERE property_id = ? AND provider = ? AND tenant_id = ?",
      ).run(propertyId, provider, context.tenantId);
    },

    async createPayment(context, input) {
      assertPropertyAccess(context, input.propertyId);
      const id = crypto.randomUUID();
      const internalRef = `RMX-${Date.now().toString(36).toUpperCase()}-${id.slice(0, 4).toUpperCase()}`;
      const now = nowIso();
      const externalReference = input.externalReference || internalRef;
      const duplicate = db.prepare(
        "SELECT id FROM payment_records WHERE gateway_provider = ? AND external_reference = ? LIMIT 1",
      ).get(input.gatewayProvider, externalReference) as { id: string } | undefined;
      if (duplicate) throw new SecurityError(409, "PAYMENT_REFERENCE_DUPLICATE");
      db.prepare(`
        INSERT INTO payment_records (id, tenant_id, organization_id, property_id, reservation_id, service_id, gateway_provider, gateway_connection_id, type, status, amount, currency, description, internal_reference, external_reference, expires_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, context.tenantId, context.organizationId, input.propertyId,
        input.reservationId || null, input.serviceId || null,
        input.gatewayProvider, input.gatewayConnectionId, input.type,
        input.amount, input.currency || "BRL", input.description || null,
        internalRef, externalReference, input.expiresAt || null, now, now,
      );
      return paymentFromRow(
        db.prepare("SELECT * FROM payment_records WHERE id = ?").get(id) as PaymentRecordRow,
      );
    },

    async getPayment(context, propertyId, paymentId) {
      assertPropertyAccess(context, propertyId);
      const row = db.prepare(
        "SELECT * FROM payment_records WHERE id = ? AND property_id = ? AND tenant_id = ?",
      ).get(paymentId, propertyId, context.tenantId) as PaymentRecordRow | undefined;
      return row ? paymentFromRow(row) : null;
    },

    async listPayments(context, propertyId, opts) {
      assertPropertyAccess(context, propertyId);
      const limit = opts?.limit || 50;
      let sql = "SELECT * FROM payment_records WHERE property_id = ? AND tenant_id = ?";
      const params: any[] = [propertyId, context.tenantId];
      if (opts?.reservationId) {
        sql += " AND reservation_id = ?";
        params.push(opts.reservationId);
      }
      sql += " ORDER BY created_at DESC LIMIT ?";
      params.push(limit);
      const rows = db.prepare(sql).all(...params) as PaymentRecordRow[];
      return rows.map(paymentFromRow);
    },

    async updatePaymentStatus(paymentId, status, extra) {
      const now = nowIso();
      const sets = ["status = ?", "updated_at = ?"];
      const params: any[] = [status, now];
      if (extra?.externalPaymentId) { sets.push("external_payment_id = ?"); params.push(extra.externalPaymentId); }
      if (extra?.externalReference) { sets.push("external_reference = ?"); params.push(extra.externalReference); }
      if (extra?.externalOrderId) { sets.push("external_order_id = ?"); params.push(extra.externalOrderId); }
      if (extra?.paymentUrl) { sets.push("payment_url = ?"); params.push(extra.paymentUrl); }
      if (extra?.receiptUrl) { sets.push("receipt_url = ?"); params.push(extra.receiptUrl); }
      if (extra?.paymentMethod) { sets.push("payment_method = ?"); params.push(extra.paymentMethod); }
      if (extra?.rawProviderStatus) { sets.push("raw_provider_status = ?"); params.push(extra.rawProviderStatus); }
      if (extra?.providerPayload) { sets.push("provider_payload_json = ?"); params.push(sanitizedJson(extra.providerPayload)); }
      if (extra?.paidAt) { sets.push("paid_at = ?"); params.push(extra.paidAt); }
      if (extra?.installments) { sets.push("installments = ?"); params.push(extra.installments); }
      params.push(paymentId);
      db.prepare(`UPDATE payment_records SET ${sets.join(", ")} WHERE id = ?`).run(...params);
      const row = db.prepare("SELECT * FROM payment_records WHERE id = ?").get(paymentId) as PaymentRecordRow | undefined;
      return row ? paymentFromRow(row) : null;
    },

    async findPaymentByExternalId(externalPaymentId) {
      const row = db.prepare(
        "SELECT * FROM payment_records WHERE external_payment_id = ? OR external_reference = ?",
      ).get(externalPaymentId, externalPaymentId) as PaymentRecordRow | undefined;
      return row ? paymentFromRow(row) : null;
    },

    async findPaymentByExternalReference(externalReference) {
      const row = db.prepare(
        "SELECT * FROM payment_records WHERE external_reference = ?",
      ).get(externalReference) as PaymentRecordRow | undefined;
      return row ? paymentFromRow(row) : null;
    },

    async findWebhookEvent(provider, externalEventId) {
      const row = db.prepare(
        "SELECT * FROM payment_webhook_events WHERE provider = ? AND external_event_id = ? LIMIT 1",
      ).get(provider, externalEventId) as WebhookEventRow | undefined;
      return row ? webhookFromRow(row) : null;
    },

    async createWebhookEvent(event) {
      const id = crypto.randomUUID();
      const now = nowIso();
      db.prepare(`
        INSERT INTO payment_webhook_events (id, provider, property_id, payment_record_id, external_event_id, event_type, signature_valid, payload_json, processed_at, processing_status, error_message, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, event.provider, event.propertyId || null, event.paymentRecordId || null,
        event.externalEventId || null, event.eventType || null,
        event.signatureValid ? 1 : 0, sanitizedJson(event.payload),
        event.processedAt || null, event.processingStatus, event.errorMessage || null,
        now,
      );
      return webhookFromRow(
        db.prepare("SELECT * FROM payment_webhook_events WHERE id = ?").get(id) as WebhookEventRow,
      );
    },

    async updateWebhookEvent(eventId, update) {
      const sets: string[] = ["processing_status = ?"];
      const params: any[] = [update.processingStatus];
      if (update.processedAt) { sets.push("processed_at = ?"); params.push(update.processedAt); }
      if (update.errorMessage !== undefined) { sets.push("error_message = ?"); params.push(update.errorMessage); }
      if (update.paymentRecordId) { sets.push("payment_record_id = ?"); params.push(update.paymentRecordId); }
      params.push(eventId);
      db.prepare(`UPDATE payment_webhook_events SET ${sets.join(", ")} WHERE id = ?`).run(...params);
    },
  };
};

// --- PostgreSQL implementation ---

const createPostgresStore = (pool: RoomixPostgresPool): PaymentGatewayStore => {
  const assertPropertyAccess = (context: AuthContext, propertyId: string) => {
    if (context.canAccessAllProperties) return;
    if (!context.allowedPropertyIds.includes(propertyId)) {
      throw new SecurityError(403, "PROPERTY_ACCESS_DENIED");
    }
  };

  return {
    provider: "postgres",

    async close() { await closePostgresPool(pool); },

    async listConnections(context, propertyId) {
      assertPropertyAccess(context, propertyId);
      const { rows } = await pool.query<GatewayConnectionRow>(
        "SELECT * FROM payment_gateway_connections WHERE property_id = $1 AND tenant_id = $2",
        [propertyId, context.tenantId],
      );
      return rows.map(connectionFromRow).map(connectionToPublic);
    },

    async getConnection(context, propertyId, provider) {
      assertPropertyAccess(context, propertyId);
      const { rows } = await pool.query<GatewayConnectionRow>(
        "SELECT * FROM payment_gateway_connections WHERE property_id = $1 AND provider = $2 AND tenant_id = $3",
        [propertyId, provider, context.tenantId],
      );
      return rows[0] ? connectionFromRow(rows[0]) : null;
    },

    async upsertConnection(context, propertyId, provider, input) {
      assertPropertyAccess(context, propertyId);
      const now = nowIso();
      const id = crypto.randomUUID();
      const { rows } = await pool.query<GatewayConnectionRow>(`
        INSERT INTO payment_gateway_connections (id, tenant_id, organization_id, property_id, provider, status, mode, display_name, external_account_id, access_token_encrypted, refresh_token_encrypted, public_key_encrypted, secrets_encrypted, provider_metadata_json, last_connected_at, last_error, created_at, updated_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
        ON CONFLICT (property_id, provider) DO UPDATE SET
          status = COALESCE($6, payment_gateway_connections.status),
          mode = COALESCE($7, payment_gateway_connections.mode),
          display_name = COALESCE($8, payment_gateway_connections.display_name),
          external_account_id = COALESCE($9, payment_gateway_connections.external_account_id),
          access_token_encrypted = COALESCE($10, payment_gateway_connections.access_token_encrypted),
          refresh_token_encrypted = COALESCE($11, payment_gateway_connections.refresh_token_encrypted),
          public_key_encrypted = COALESCE($12, payment_gateway_connections.public_key_encrypted),
          secrets_encrypted = COALESCE($13, payment_gateway_connections.secrets_encrypted),
          provider_metadata_json = COALESCE($14, payment_gateway_connections.provider_metadata_json),
          last_connected_at = COALESCE($15, payment_gateway_connections.last_connected_at),
          last_error = $16,
          updated_at = $18
        RETURNING *
      `, [
        id, context.tenantId, context.organizationId, propertyId, provider,
        input.status || "disconnected", input.mode || "sandbox",
        input.displayName || null, input.externalAccountId || null,
        input.accessTokenEncrypted || null, input.refreshTokenEncrypted || null, input.publicKeyEncrypted || null,
        input.secretsEncrypted || null,
        sanitizedJson(input.providerMetadata || {}), input.lastConnectedAt || null, input.lastError ?? null,
        now, now,
      ]);
      return connectionFromRow(rows[0]);
    },

    async deleteConnection(context, propertyId, provider) {
      assertPropertyAccess(context, propertyId);
      await pool.query(
        "DELETE FROM payment_gateway_connections WHERE property_id = $1 AND provider = $2 AND tenant_id = $3",
        [propertyId, provider, context.tenantId],
      );
    },

    async createPayment(context, input) {
      assertPropertyAccess(context, input.propertyId);
      const id = crypto.randomUUID();
      const internalRef = `RMX-${Date.now().toString(36).toUpperCase()}-${id.slice(0, 4).toUpperCase()}`;
      const now = nowIso();
      const externalReference = input.externalReference || internalRef;
      const existing = await pool.query<{ id: string }>(
        "SELECT id FROM payment_records WHERE gateway_provider = $1 AND external_reference = $2 LIMIT 1",
        [input.gatewayProvider, externalReference],
      );
      if (existing.rows[0]) throw new SecurityError(409, "PAYMENT_REFERENCE_DUPLICATE");
      const { rows } = await pool.query<PaymentRecordRow>(`
        INSERT INTO payment_records (id, tenant_id, organization_id, property_id, reservation_id, service_id, gateway_provider, gateway_connection_id, type, status, amount, currency, description, internal_reference, external_reference, expires_at, created_at, updated_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'pending', $10, $11, $12, $13, $14, $15, $16, $17)
        RETURNING *
      `, [
        id, context.tenantId, context.organizationId, input.propertyId,
        input.reservationId || null, input.serviceId || null,
        input.gatewayProvider, input.gatewayConnectionId, input.type,
        input.amount, input.currency || "BRL", input.description || null,
        internalRef, externalReference, input.expiresAt || null, now, now,
      ]);
      return paymentFromRow(rows[0]);
    },

    async getPayment(context, propertyId, paymentId) {
      assertPropertyAccess(context, propertyId);
      const { rows } = await pool.query<PaymentRecordRow>(
        "SELECT * FROM payment_records WHERE id = $1 AND property_id = $2 AND tenant_id = $3",
        [paymentId, propertyId, context.tenantId],
      );
      return rows[0] ? paymentFromRow(rows[0]) : null;
    },

    async listPayments(context, propertyId, opts) {
      assertPropertyAccess(context, propertyId);
      const limit = opts?.limit || 50;
      let sql = "SELECT * FROM payment_records WHERE property_id = $1 AND tenant_id = $2";
      const params: any[] = [propertyId, context.tenantId];
      if (opts?.reservationId) {
        sql += " AND reservation_id = $3";
        params.push(opts.reservationId);
      }
      sql += ` ORDER BY created_at DESC LIMIT $${params.length + 1}`;
      params.push(limit);
      const { rows } = await pool.query<PaymentRecordRow>(sql, params);
      return rows.map(paymentFromRow);
    },

    async updatePaymentStatus(paymentId, status, extra) {
      const now = nowIso();
      const sets = ["status = $1", "updated_at = $2"];
      const params: any[] = [status, now];
      let idx = 3;
      if (extra?.externalPaymentId) { sets.push(`external_payment_id = $${idx}`); params.push(extra.externalPaymentId); idx++; }
      if (extra?.externalReference) { sets.push(`external_reference = $${idx}`); params.push(extra.externalReference); idx++; }
      if (extra?.externalOrderId) { sets.push(`external_order_id = $${idx}`); params.push(extra.externalOrderId); idx++; }
      if (extra?.paymentUrl) { sets.push(`payment_url = $${idx}`); params.push(extra.paymentUrl); idx++; }
      if (extra?.receiptUrl) { sets.push(`receipt_url = $${idx}`); params.push(extra.receiptUrl); idx++; }
      if (extra?.paymentMethod) { sets.push(`payment_method = $${idx}`); params.push(extra.paymentMethod); idx++; }
      if (extra?.rawProviderStatus) { sets.push(`raw_provider_status = $${idx}`); params.push(extra.rawProviderStatus); idx++; }
      if (extra?.providerPayload) { sets.push(`provider_payload_json = $${idx}`); params.push(sanitizedJson(extra.providerPayload)); idx++; }
      if (extra?.paidAt) { sets.push(`paid_at = $${idx}`); params.push(extra.paidAt); idx++; }
      if (extra?.installments) { sets.push(`installments = $${idx}`); params.push(extra.installments); idx++; }
      params.push(paymentId);
      const { rows } = await pool.query<PaymentRecordRow>(
        `UPDATE payment_records SET ${sets.join(", ")} WHERE id = $${idx} RETURNING *`,
        params,
      );
      return rows[0] ? paymentFromRow(rows[0]) : null;
    },

    async findPaymentByExternalId(externalPaymentId) {
      const { rows } = await pool.query<PaymentRecordRow>(
        "SELECT * FROM payment_records WHERE external_payment_id = $1 OR external_reference = $1",
        [externalPaymentId],
      );
      return rows[0] ? paymentFromRow(rows[0]) : null;
    },

    async findPaymentByExternalReference(externalReference) {
      const { rows } = await pool.query<PaymentRecordRow>(
        "SELECT * FROM payment_records WHERE external_reference = $1",
        [externalReference],
      );
      return rows[0] ? paymentFromRow(rows[0]) : null;
    },

    async findWebhookEvent(provider, externalEventId) {
      const { rows } = await pool.query<WebhookEventRow>(
        "SELECT * FROM payment_webhook_events WHERE provider = $1 AND external_event_id = $2 LIMIT 1",
        [provider, externalEventId],
      );
      return rows[0] ? webhookFromRow(rows[0]) : null;
    },

    async createWebhookEvent(event) {
      const id = crypto.randomUUID();
      const now = nowIso();
      const { rows } = await pool.query<WebhookEventRow>(`
        INSERT INTO payment_webhook_events (id, provider, property_id, payment_record_id, external_event_id, event_type, signature_valid, payload_json, processed_at, processing_status, error_message, created_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
        RETURNING *
      `, [
        id, event.provider, event.propertyId || null, event.paymentRecordId || null,
        event.externalEventId || null, event.eventType || null,
        event.signatureValid, sanitizedJson(event.payload),
        event.processedAt || null, event.processingStatus, event.errorMessage || null,
        now,
      ]);
      return webhookFromRow(rows[0]);
    },

    async updateWebhookEvent(eventId, update) {
      const sets = ["processing_status = $1"];
      const params: any[] = [update.processingStatus];
      let idx = 2;
      if (update.processedAt) { sets.push(`processed_at = $${idx}`); params.push(update.processedAt); idx++; }
      if (update.errorMessage !== undefined) { sets.push(`error_message = $${idx}`); params.push(update.errorMessage); idx++; }
      if (update.paymentRecordId) { sets.push(`payment_record_id = $${idx}`); params.push(update.paymentRecordId); idx++; }
      params.push(eventId);
      await pool.query(`UPDATE payment_webhook_events SET ${sets.join(", ")} WHERE id = $${idx}`, params);
    },
  };
};

// --- Factory ---

export const createConfiguredPaymentGatewayStore = (): PaymentGatewayStore => {
  const provider = getDatabaseProvider();
  if (provider === "postgres") {
    return createPostgresStore(openPostgresPool());
  }
  return createSqliteStore(openRoomixDatabase());
};
