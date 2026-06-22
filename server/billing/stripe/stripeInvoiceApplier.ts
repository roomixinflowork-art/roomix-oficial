// Roomix Billing & Payments Production Delivery (006) — Incremento I6. Domínio A.
//
// CONECTORES REAIS (DB-backed) do webhook Stripe — a "Fase A" concreta que o
// handler B.1.1 (handleStripeWebhook) injeta:
//
//   (a) resolveLocalInvoice(externalInvoiceId) — LocalInvoiceResolver real:
//       resolve a invoice externa (in_...) via billing_external_refs (provider
//       'stripe', external_object_type 'invoice') -> id interno da billing_invoice
//       + status interno + valor esperado (centavos). null se não mapeada.
//
//   (b) applyInvoicePaid(input) — ApplyInvoicePaidFn real: aplica a transição
//       paid SOMENTE com evidência válida + vínculo + valor compatível, usando
//       `invoiceState.transitionToPaid` como AUTORIDADE (§8 — "paid só com
//       evidência"); persiste status/paid_at na billing_invoice; audita via
//       recordPersistentAuditLog. IDEMPOTENTE (relê o status atual; se já paga,
//       não reefeito). Erros tipados e SANITIZADOS.
//
// Dual SQLite/Postgres, seguindo o padrão dos *Repository.ts. Domínio A apenas:
// NUNCA referencia o Domínio B (pagamentos dos hotéis). NUNCA loga corpo/segredo.
//
// Garantias inegociáveis (constituição Art. III / spec 006 §8):
//   • A transição final é decidida por `transitionToPaid` (puro, Fase A) — nunca
//     marcamos paid por mera presença do evento. Sem evidência => lança
//     MissingPaymentEvidenceError; transição inválida => InvalidInvoiceTransitionError
//     (o handler traduz ambos em 200 auditável, sem retentativa).
//   • Valor incompatível => InvoiceAmountMismatchError (permanente; não marca paid).
//     (Defesa em profundidade: classifyEvent já rejeita mismatch ANTES de chegar
//     aqui; aqui revalidamos contra o valor interno relido no momento da escrita.)
//   • Idempotência: se a fatura já está 'paid', retorna { applied:false } sem
//     reescrever paid_at nem reauditar baixa.
//   • Sem rede: só lê/escreve o banco local; nenhuma chamada à API Stripe.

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
import type {
  LocalInvoiceResolver,
  ResolvedLocalInvoice,
} from "./stripeEvents.ts";
import type { ApplyInvoicePaidFn } from "./stripeWebhook.ts";

// ---------------------------------------------------------------------------
// Erro tipado/sanitizado próprio (além dos de invoiceState)
// ---------------------------------------------------------------------------

/**
 * Valor externo liquidado != valor interno esperado da fatura. PERMANENTE: o
 * handler trata como auditável sem retentativa. Mensagem sanitizada (sem PII).
 */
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

// ---------------------------------------------------------------------------
// Config / constantes
// ---------------------------------------------------------------------------

const PROVIDER = "stripe" as const;
const ENVIRONMENT = "sandbox" as const;
/** Tolerância de centavos para o casamento de valores (0 = exato), espelha stripeEvents. */
const AMOUNT_TOLERANCE_CENTS = 0;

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

/**
 * `billing_invoices.amount` é REAL em unidades de moeda (não centavos). Converte
 * para centavos inteiros para comparar com o valor externo do Stripe (centavos).
 */
const amountToCents = (amount: number | string | null | undefined): number | null => {
  const n = typeof amount === "string" ? Number(amount) : amount;
  if (n === null || n === undefined || !Number.isFinite(n)) return null;
  return Math.round(n * 100);
};

const amountsCompatible = (external: number, expected: number | null): boolean => {
  if (expected === null) return false;
  return Math.abs(external - expected) <= AMOUNT_TOLERANCE_CENTS;
};

/** IDs externos do Stripe (in_..., evt_...): só [A-Za-z0-9_]. */
const sanitizeExternalId = (value: unknown): string =>
  String(value ?? "").replace(/[^A-Za-z0-9_]/g, "").slice(0, 255);

/** IDs internos do Domínio A (UUID/prefixos com hífen, ex.: 'binv-...'): preserva '-'. */
const sanitizeInternalId = (value: unknown): string =>
  String(value ?? "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 255);

// ---------------------------------------------------------------------------
// Forma mínima da linha de invoice que precisamos (status + valor + escopo p/ audit)
// ---------------------------------------------------------------------------

interface InvoiceCore {
  readonly id: string;
  readonly tenantId: string | null;
  readonly organizationId: string | null;
  readonly propertyId: string | null;
  readonly status: InvoiceStatus;
  readonly amountCents: number | null;
  readonly currency: string | null;
}

// ---------------------------------------------------------------------------
// Porta de acesso ao banco (injetável p/ teste; default dual-provider)
// ---------------------------------------------------------------------------

/**
 * Acesso de DADOS mínimo do applier. Toda a regra (transição/evidência/valor)
 * vive no applier; este port só lê/escreve linhas. Injetável p/ teste offline.
 */
export interface StripeInvoiceApplierGateway {
  /** Resolve o id interno da billing_invoice a partir do id externo da invoice Stripe. null se não mapeada. */
  resolveInternalInvoiceId(externalInvoiceId: string): Promise<string | null>;
  /** Lê o núcleo da invoice interna (status/valor/escopo). null se inexistente. */
  loadInvoiceCore(internalInvoiceId: string): Promise<InvoiceCore | null>;
  /** Marca a invoice como paga (status='paid' + paid_at). Idempotente no SQL (só atualiza se não-paga). */
  markInvoicePaid(internalInvoiceId: string, paidAtIso: string): Promise<void>;
  /** Auditoria persistente (sink). Recebe input já montado/sanitizado pelo applier. */
  recordAudit(input: PersistentAuditInput): Promise<void> | void;
}

// ---------------------------------------------------------------------------
// Gateway SQLite
// ---------------------------------------------------------------------------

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

export const createSqliteStripeInvoiceApplierGateway = (
  db: RoomixDatabase = openRoomixDatabase(),
): StripeInvoiceApplierGateway => ({
  async resolveInternalInvoiceId(externalInvoiceId) {
    const row = db
      .prepare(
        `SELECT internal_type, internal_id FROM billing_external_refs
         WHERE provider = ? AND environment = ? AND external_object_type = 'invoice' AND external_object_id = ?
         LIMIT 1`,
      )
      .get(PROVIDER, ENVIRONMENT, externalInvoiceId) as ExternalRefRow | undefined;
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
    // WHERE status != 'paid' torna o UPDATE idempotente no nível do SQL: uma
    // reentrega concorrente não reescreve paid_at de uma fatura já paga.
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

// ---------------------------------------------------------------------------
// Gateway Postgres
// ---------------------------------------------------------------------------

export const createPostgresStripeInvoiceApplierGateway = (
  pool: RoomixPostgresPool = openPostgresPool(),
): StripeInvoiceApplierGateway => ({
  async resolveInternalInvoiceId(externalInvoiceId) {
    const result = await pool.query<ExternalRefRow>(
      `SELECT internal_type, internal_id FROM billing_external_refs
       WHERE provider = $1 AND environment = $2 AND external_object_type = 'invoice' AND external_object_id = $3
       LIMIT 1`,
      [PROVIDER, ENVIRONMENT, externalInvoiceId],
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
    // Postgres usa o MESMO contrato de audit log (audit_logs); o sink persistente
    // do projeto (recordPersistentAuditLog) é SQLite-only, então em Postgres a
    // auditoria é delegada ao mesmo INSERT via pool — espelhando as colunas.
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

export const createConfiguredStripeInvoiceApplierGateway = (): StripeInvoiceApplierGateway =>
  getDatabaseProvider() === "postgres"
    ? createPostgresStripeInvoiceApplierGateway()
    : createSqliteStripeInvoiceApplierGateway();

// ---------------------------------------------------------------------------
// Conectores expostos ao webhook
// ---------------------------------------------------------------------------

export interface StripeInvoiceApplierDeps {
  /** Gateway de dados. Default: dual-provider configurado pelo ambiente. */
  readonly gateway?: StripeInvoiceApplierGateway;
}

/**
 * Constrói os conectores reais (resolveLocalInvoice + applyInvoicePaid) que o
 * registerStripeWebhook / registerStripeBillingRoutes injeta. Sem rede; só DB.
 */
export const createStripeInvoiceApplier = (
  deps: StripeInvoiceApplierDeps = {},
): {
  resolveLocalInvoice: LocalInvoiceResolver;
  applyInvoicePaid: ApplyInvoicePaidFn;
} => {
  const gateway = deps.gateway ?? createConfiguredStripeInvoiceApplierGateway();

  // (a) resolveLocalInvoice ----------------------------------------------------
  const resolveLocalInvoice: LocalInvoiceResolver = async (externalInvoiceId) => {
    const id = sanitizeExternalId(externalInvoiceId);
    if (!id) return null;
    const internalInvoiceId = await gateway.resolveInternalInvoiceId(id);
    if (!internalInvoiceId) return null;
    const core = await gateway.loadInvoiceCore(internalInvoiceId);
    if (!core) return null; // ref aponta para invoice inexistente => não resolvida
    const resolved: ResolvedLocalInvoice = {
      internalInvoiceId: core.id,
      internalStatus: core.status,
      expectedAmountCents: core.amountCents,
    };
    return resolved;
  };

  // (b) applyInvoicePaid -------------------------------------------------------
  const applyInvoicePaid: ApplyInvoicePaidFn = async (input) => {
    const internalInvoiceId = sanitizeInternalId(input.internalInvoiceId);
    if (!internalInvoiceId) {
      // Sem id interno não há o que aplicar; trata como evidência ausente (permanente).
      throw new MissingPaymentEvidenceError("internal_invoice_id_missing");
    }

    // Relê o estado ATUAL no momento da escrita (idempotência + autoridade local).
    const core = await gateway.loadInvoiceCore(internalInvoiceId);
    if (!core) {
      // A fatura sumiu entre classify e apply: trata como transição inválida
      // permanente (não retentar). O handler audita e responde 200.
      throw new InvalidInvoiceTransitionError("draft", "paid");
    }

    // Idempotência: já paga => não reefeito (não reescreve paid_at, não reaudita baixa).
    if (core.status === "paid") {
      return { applied: false, status: "paid" };
    }

    // Defesa em profundidade: revalida o valor contra o valor interno RELIDO agora.
    if (!amountsCompatible(input.amountCents, core.amountCents)) {
      throw new InvoiceAmountMismatchError(internalInvoiceId, input.amountCents, core.amountCents);
    }

    // AUTORIDADE: transitionToPaid revalida transição + evidência (Fase A, puro).
    // Lança InvalidInvoiceTransitionError / MissingPaymentEvidenceError se inválido.
    const next = transitionToPaid(core.status, input.evidence as PaymentEvidence);

    // Persiste (idempotente no SQL via WHERE status != 'paid').
    await gateway.markInvoicePaid(internalInvoiceId, next.paidAt);

    // Auditoria SANITIZADA — sem corpo bruto, sem segredo, sem PII (só ids lógicos
    // + referência do evento). O escopo (tenant/org/property) vem da própria fatura.
    await gateway.recordAudit({
      tenantId: core.tenantId ?? undefined,
      organizationId: core.organizationId ?? undefined,
      propertyId: core.propertyId ?? undefined,
      actorRole: "SYSTEM",
      action: "billing.invoice.paid",
      eventType: "billing.stripe.invoice_paid",
      entityType: "billing_invoice",
      entityId: internalInvoiceId,
      severity: "info",
      metadata: {
        provider: PROVIDER,
        environment: ENVIRONMENT,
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
