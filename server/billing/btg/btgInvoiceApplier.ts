// Roomix Billing & Payments Production Delivery (006) — BTG REAL. Domínio A.
//
// CONECTORES REAIS (DB-backed) para aplicar 'paid' a uma fatura interna a partir
// de EVIDÊNCIA BTG (Pix endToEndId/txId pago, ou payment-link pago). Espelha
// stripeInvoiceApplier.ts:
//
//   resolveLocalInvoice(externalRef) — resolve o id interno da billing_invoice via
//     billing_external_refs (provider 'btg', external_object_type 'invoice',
//     external_object_id = txId | paymentLnkId). null se não mapeada.
//   applyInvoicePaid(input) — aplica a transição paid SOMENTE com evidência válida
//     + vínculo + valor compatível, usando invoiceState.transitionToPaid como
//     AUTORIDADE (§8 — "paid só com evidência"). IDEMPOTENTE. Audita sanitizado.
//
// NUNCA marca paid por mera chegada de evento/link. Sem rede; só DB local.
// Domínio A apenas — NUNCA referencia o Domínio B. NUNCA loga corpo/segredo.

import crypto from "node:crypto";
import {
  getDatabaseProvider,
  openPostgresPool,
  openRoomixDatabase,
  type RoomixDatabase,
  type RoomixPostgresPool,
} from "../../db/database.ts";
import {
  recordPersistentAuditLog,
  type PersistentAuditInput,
} from "../../db/tenantRepository.ts";
import {
  transitionToPaid,
  InvalidInvoiceTransitionError,
  MissingPaymentEvidenceError,
  type InvoiceStatus,
  type PaymentEvidence,
} from "../invoiceState.ts";
import type { BtgEnvironment } from "./btgTokenStore.ts";

const PROVIDER = "btg" as const;
// HIGH (eixo único de verdade): o environment NÃO é mais uma constante hardcoded.
// Ele é INJETADO no gateway (createConfiguredBtgInvoiceApplierGateway(environment))
// a partir de config.mode, de modo que persistência (Pix/link/refs) e resolução
// (este applier) usem SEMPRE o MESMO eixo. Em produção, refs persistidas em
// 'production' são resolvidas em 'production'; sandbox e production não se cruzam.
// Default 'sandbox' apenas para back-compat de chamadas sem environment explícito.
const DEFAULT_ENVIRONMENT: BtgEnvironment = "sandbox";
const normalizeEnvironment = (environment?: BtgEnvironment): BtgEnvironment =>
  environment === "production" ? "production" : "sandbox";
const AMOUNT_TOLERANCE_CENTS = 0;

/** Valor liquidado != valor interno esperado. PERMANENTE (não retentar). */
export class InvoiceAmountMismatchError extends Error {
  constructor(
    readonly internalInvoiceId: string,
    readonly externalAmountCents: number,
    readonly expectedAmountCents: number | null,
  ) {
    super("INVOICE_PAID_AMOUNT_MISMATCH");
    this.name = "InvoiceAmountMismatchError";
  }
}

const VALID_INVOICE_STATUSES: ReadonlySet<InvoiceStatus> = new Set<InvoiceStatus>([
  "draft",
  "open",
  "overdue",
  "paid",
  "cancelled",
  "void",
]);

const normalizeStatus = (value: unknown): InvoiceStatus => {
  const text = String(value ?? "").trim().toLowerCase();
  return VALID_INVOICE_STATUSES.has(text as InvoiceStatus) ? (text as InvoiceStatus) : "draft";
};

const amountToCents = (amount: number | string | null | undefined): number | null => {
  const n = typeof amount === "string" ? Number(amount) : amount;
  if (n === null || n === undefined || !Number.isFinite(n)) return null;
  return Math.round(n * 100);
};

const amountsCompatible = (external: number, expected: number | null): boolean => {
  if (expected === null) return false;
  return Math.abs(external - expected) <= AMOUNT_TOLERANCE_CENTS;
};

/** IDs externos BTG (txId/paymentLnkId) podem ter '-'; preserva. */
const sanitizeExternalId = (value: unknown): string =>
  String(value ?? "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 255);

const sanitizeInternalId = (value: unknown): string =>
  String(value ?? "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 255);

// ---------------------------------------------------------------------------
// Tipos públicos (mirror do stripe applier)
// ---------------------------------------------------------------------------

export interface BtgResolvedLocalInvoice {
  readonly internalInvoiceId: string;
  readonly internalStatus: InvoiceStatus;
  readonly expectedAmountCents: number | null;
}

export type BtgLocalInvoiceResolver = (
  externalRefId: string,
) => Promise<BtgResolvedLocalInvoice | null>;

export type BtgApplyInvoicePaidFn = (input: {
  readonly internalInvoiceId: string;
  readonly evidence: PaymentEvidence;
  readonly amountCents: number;
  readonly currency: string | null;
  readonly externalEventId: string;
}) => Promise<{ applied: boolean; status: InvoiceStatus }>;

interface InvoiceCore {
  readonly id: string;
  readonly tenantId: string | null;
  readonly organizationId: string | null;
  readonly propertyId: string | null;
  readonly status: InvoiceStatus;
  readonly amountCents: number | null;
  readonly currency: string | null;
}

export interface BtgInvoiceApplierGateway {
  /** Eixo único de verdade do environment usado para LER billing_external_refs e auditar. */
  readonly environment: BtgEnvironment;
  resolveInternalInvoiceId(externalRefId: string): Promise<string | null>;
  loadInvoiceCore(internalInvoiceId: string): Promise<InvoiceCore | null>;
  markInvoicePaid(internalInvoiceId: string, paidAtIso: string): Promise<void>;
  recordAudit(input: PersistentAuditInput): Promise<void> | void;
}

type ExternalRefRow = { internal_type: string; internal_id: string };
type InvoiceRow = {
  id: string;
  tenant_id: string | null;
  organization_id: string | null;
  property_id: string | null;
  status: string;
  amount: number | string | null;
  currency: string | null;
};

export const createSqliteBtgInvoiceApplierGateway = (
  db: RoomixDatabase = openRoomixDatabase(),
  environment: BtgEnvironment = DEFAULT_ENVIRONMENT,
): BtgInvoiceApplierGateway => ({
  environment: normalizeEnvironment(environment),
  async resolveInternalInvoiceId(externalRefId) {
    const row = db
      .prepare(
        `SELECT internal_type, internal_id FROM billing_external_refs
         WHERE provider = ? AND environment = ? AND external_object_type = 'invoice' AND external_object_id = ?
         LIMIT 1`,
      )
      .get(PROVIDER, normalizeEnvironment(environment), externalRefId) as ExternalRefRow | undefined;
    if (!row || row.internal_type !== "billing_invoice") return null;
    return String(row.internal_id);
  },

  async loadInvoiceCore(internalInvoiceId) {
    const row = db
      .prepare(
        `SELECT id, tenant_id, organization_id, property_id, status, amount, currency
         FROM billing_invoices
         WHERE id = ? AND deleted_at IS NULL
         LIMIT 1`,
      )
      .get(internalInvoiceId) as InvoiceRow | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      tenantId: row.tenant_id ?? null,
      organizationId: row.organization_id ?? null,
      propertyId: row.property_id ?? null,
      status: normalizeStatus(row.status),
      amountCents: amountToCents(row.amount),
      currency: row.currency ?? null,
    };
  },

  async markInvoicePaid(internalInvoiceId, paidAtIso) {
    db.prepare(
      `UPDATE billing_invoices
       SET status = 'paid', paid_at = ?, updated_at = ?
       WHERE id = ? AND status != 'paid' AND deleted_at IS NULL`,
    ).run(paidAtIso, new Date().toISOString(), internalInvoiceId);
  },

  recordAudit(input) {
    recordPersistentAuditLog(db, input);
  },
});

export const createPostgresBtgInvoiceApplierGateway = (
  pool: RoomixPostgresPool = openPostgresPool(),
  environment: BtgEnvironment = DEFAULT_ENVIRONMENT,
): BtgInvoiceApplierGateway => ({
  environment: normalizeEnvironment(environment),
  async resolveInternalInvoiceId(externalRefId) {
    const result = await pool.query<ExternalRefRow>(
      `SELECT internal_type, internal_id FROM billing_external_refs
       WHERE provider = $1 AND environment = $2 AND external_object_type = 'invoice' AND external_object_id = $3
       LIMIT 1`,
      [PROVIDER, normalizeEnvironment(environment), externalRefId],
    );
    const row = result.rows[0];
    if (!row || row.internal_type !== "billing_invoice") return null;
    return String(row.internal_id);
  },

  async loadInvoiceCore(internalInvoiceId) {
    const result = await pool.query<InvoiceRow>(
      `SELECT id, tenant_id, organization_id, property_id, status, amount, currency
       FROM billing_invoices
       WHERE id = $1 AND deleted_at IS NULL
       LIMIT 1`,
      [internalInvoiceId],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      id: String(row.id),
      tenantId: row.tenant_id ?? null,
      organizationId: row.organization_id ?? null,
      propertyId: row.property_id ?? null,
      status: normalizeStatus(row.status),
      amountCents: amountToCents(row.amount),
      currency: row.currency ?? null,
    };
  },

  async markInvoicePaid(internalInvoiceId, paidAtIso) {
    await pool.query(
      `UPDATE billing_invoices
       SET status = 'paid', paid_at = $1, updated_at = NOW()
       WHERE id = $2 AND status != 'paid' AND deleted_at IS NULL`,
      [paidAtIso, internalInvoiceId],
    );
  },

  recordAudit(input) {
    const id = crypto.randomUUID();
    const severity = input.severity ?? "info";
    return pool
      .query(
        `INSERT INTO audit_logs
          (id, tenant_id, organization_id, property_id, actor_user_id, actor_role,
           event_type, action, entity_type, entity_id, severity, metadata_json, ip, user_agent)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [
          id,
          input.tenantId ?? null,
          input.organizationId ?? null,
          input.propertyId ?? null,
          input.actorUserId ?? null,
          input.actorRole ?? null,
          input.eventType ?? input.action,
          input.action,
          input.entityType,
          input.entityId ?? null,
          severity,
          input.metadata ? JSON.stringify(input.metadata) : null,
          input.ip ?? null,
          input.userAgent ?? null,
        ],
      )
      .then(() => undefined);
  },
});

export const createConfiguredBtgInvoiceApplierGateway = (
  environment: BtgEnvironment = DEFAULT_ENVIRONMENT,
): BtgInvoiceApplierGateway =>
  getDatabaseProvider() === "postgres"
    ? createPostgresBtgInvoiceApplierGateway(openPostgresPool(), environment)
    : createSqliteBtgInvoiceApplierGateway(openRoomixDatabase(), environment);

export interface BtgInvoiceApplierDeps {
  readonly gateway?: BtgInvoiceApplierGateway;
  /**
   * Eixo único de verdade do environment (config.mode). Usado para construir o
   * gateway default (resolver refs no MESMO environment em que foram persistidas)
   * e na auditoria. Ignorado quando um `gateway` explícito é injetado (o gateway
   * já carrega o seu próprio environment).
   */
  readonly environment?: BtgEnvironment;
}

export const createBtgInvoiceApplier = (
  deps: BtgInvoiceApplierDeps = {},
): {
  resolveLocalInvoice: BtgLocalInvoiceResolver;
  applyInvoicePaid: BtgApplyInvoicePaidFn;
} => {
  const gateway =
    deps.gateway ?? createConfiguredBtgInvoiceApplierGateway(normalizeEnvironment(deps.environment));

  const resolveLocalInvoice: BtgLocalInvoiceResolver = async (externalRefId) => {
    const id = sanitizeExternalId(externalRefId);
    if (!id) return null;
    const internalInvoiceId = await gateway.resolveInternalInvoiceId(id);
    if (!internalInvoiceId) return null;
    const core = await gateway.loadInvoiceCore(internalInvoiceId);
    if (!core) return null;
    return {
      internalInvoiceId: core.id,
      internalStatus: core.status,
      expectedAmountCents: core.amountCents,
    };
  };

  const applyInvoicePaid: BtgApplyInvoicePaidFn = async (input) => {
    const internalInvoiceId = sanitizeInternalId(input.internalInvoiceId);
    if (!internalInvoiceId) {
      throw new MissingPaymentEvidenceError("internal_invoice_id_missing");
    }
    const core = await gateway.loadInvoiceCore(internalInvoiceId);
    if (!core) {
      throw new InvalidInvoiceTransitionError("draft", "paid");
    }
    if (core.status === "paid") {
      return { applied: false, status: "paid" };
    }
    if (!amountsCompatible(input.amountCents, core.amountCents)) {
      throw new InvoiceAmountMismatchError(internalInvoiceId, input.amountCents, core.amountCents);
    }

    // AUTORIDADE: transitionToPaid revalida transição + evidência (puro).
    const next = transitionToPaid(core.status, input.evidence as PaymentEvidence);
    await gateway.markInvoicePaid(internalInvoiceId, next.paidAt);

    await gateway.recordAudit({
      tenantId: core.tenantId ?? undefined,
      organizationId: core.organizationId ?? undefined,
      propertyId: core.propertyId ?? undefined,
      actorRole: "SYSTEM",
      action: "billing.invoice.paid",
      eventType: "billing.btg.invoice_paid",
      entityType: "billing_invoice",
      entityId: internalInvoiceId,
      severity: "info",
      metadata: {
        provider: PROVIDER,
        environment: gateway.environment,
        evidenceKind: input.evidence.kind,
        evidenceReference: input.evidence.reference,
        externalEventId: sanitizeExternalId(input.externalEventId),
        amountCents: input.amountCents,
        currency: input.currency ?? core.currency ?? null,
      },
    });

    return { applied: true, status: next.status };
  };

  return { resolveLocalInvoice, applyInvoicePaid };
};
