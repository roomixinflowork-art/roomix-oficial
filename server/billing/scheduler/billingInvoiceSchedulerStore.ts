// Billing Monthly Invoice Scheduler — store concreto (Incremento I4) — Domínio A.
//
// Implementa as dependências do generateMonthlyInvoices contra o banco real
// (SQLite/Postgres), seguindo o padrão dos demais *Repository.ts. A barreira de
// idempotência por período é o UNIQUE(subscription_id, period_key) da tabela
// auxiliar billing_invoice_periods (migrations 042 PG / 043 SQLite):
//   • reserveInvoiceForPeriod tenta inserir o vínculo de período; se a chave já
//     existe (retry de cron / corrida entre instâncias), captura a violação e
//     retorna { created: false } com o invoiceId existente — NUNCA duplica.
//   • A criação da fatura (billing_invoices) e do vínculo de período ocorrem na
//     MESMA transação (atomicidade): se o período colidir, a fatura recém-criada
//     é descartada pelo ROLLBACK e reaproveitamos o invoiceId já vinculado.
//
// Seleção de provider: derivada do método de cobrança da assinatura. Como o
// schema atual não tem coluna de método, lemos um vínculo externo existente
// (billing_external_refs: subscription -> provider) como sinal — SEM chamar
// provider externo. Default 'manual' (estado seguro).
//
// Domínio A apenas. NUNCA referencia o Domínio B. NUNCA marca fatura "paid".

import crypto from "node:crypto";
import {
  getDatabaseProvider,
  openPostgresPool,
  openRoomixDatabase,
  type RoomixDatabase,
  type RoomixPostgresPool,
} from "../../db/database.ts";
import type {
  BillingInvoiceSchedulerDeps,
  MonthlyInvoiceDraft,
  PeriodReservation,
  SchedulableSubscription,
  SchedulerAuditEvent,
  SchedulerOutboxEvent,
} from "./billingInvoiceScheduler.ts";

/** Sinks opcionais; se ausentes, viram no-op (a verdade é a persistência). */
export interface SchedulerStoreSinks {
  enqueueOutbox?: (event: SchedulerOutboxEvent) => Promise<void> | void;
  recordAudit?: (event: SchedulerAuditEvent) => Promise<void> | void;
}

type SubscriptionRow = {
  subscription_id: string;
  tenant_id: string | null;
  organization_id: string | null;
  property_id: string | null;
  status: string;
  monthly_amount: number | string | null;
  currency: string | null;
  plan_name: string | null;
  billing_method: string | null;
};

const round2 = (value: number): number => Math.round((value + Number.EPSILON) * 100) / 100;

const toMonthlyAmount = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? round2(n) : 0;
};

const invoiceNumberFor = (subscriptionId: string, periodKey: string): string =>
  `INV-${periodKey}-${subscriptionId}`.slice(0, 120);

const noopSinks = (sinks?: SchedulerStoreSinks): Required<SchedulerStoreSinks> => ({
  enqueueOutbox: sinks?.enqueueOutbox ?? (() => {}),
  recordAudit: sinks?.recordAudit ?? (() => {}),
});

// ---------------------------------------------------------------------------
// SQLite
// ---------------------------------------------------------------------------

export const createSqliteBillingInvoiceSchedulerDeps = (
  db: RoomixDatabase = openRoomixDatabase(),
  sinks?: SchedulerStoreSinks,
): BillingInvoiceSchedulerDeps => {
  const resolved = noopSinks(sinks);

  const resolveProviderMethod = (subscriptionId: string): string | null => {
    const row = db
      .prepare(
        `SELECT provider FROM billing_external_refs
         WHERE internal_type = 'subscription' AND internal_id = ?
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(subscriptionId) as { provider: string } | undefined;
    return row?.provider ?? null;
  };

  return {
    async listActiveSubscriptions(): Promise<SchedulableSubscription[]> {
      const rows = db
        .prepare(
          `SELECT
             s.id AS subscription_id,
             s.tenant_id,
             s.organization_id,
             s.property_id,
             s.status,
             pl.limits_json,
             pl.name AS plan_name
           FROM subscriptions s
           LEFT JOIN plans pl ON pl.id = s.plan_id AND pl.deleted_at IS NULL
           WHERE s.deleted_at IS NULL`,
        )
        .all() as Array<Record<string, unknown>>;

      return rows.map((row) => {
        const limits = parseLimits(row.limits_json);
        return {
          subscriptionId: String(row.subscription_id),
          tenantId: (row.tenant_id as string) ?? null,
          organizationId: (row.organization_id as string) ?? null,
          propertyId: (row.property_id as string) ?? null,
          status: String(row.status ?? ""),
          monthlyAmount: toMonthlyAmount(limits.monthlyAmount),
          currency: String(limits.currency ?? "BRL"),
          planName: String(row.plan_name ?? "Assinatura Roomix"),
          billingMethod: resolveProviderMethod(String(row.subscription_id)),
        } satisfies SchedulableSubscription;
      });
    },

    async reserveInvoiceForPeriod(draft: MonthlyInvoiceDraft): Promise<PeriodReservation> {
      // Idempotência: existe vínculo de período? (cheque ANTES — caminho rápido)
      const existing = db
        .prepare(
          `SELECT invoice_id FROM billing_invoice_periods
           WHERE subscription_id = ? AND period_key = ? LIMIT 1`,
        )
        .get(draft.subscriptionId, draft.periodKey) as { invoice_id: string } | undefined;
      if (existing) return { invoiceId: existing.invoice_id, created: false };

      const invoiceId = `binv-${crypto.randomUUID()}`;
      const nowIso = new Date().toISOString();

      db.exec("BEGIN IMMEDIATE;");
      try {
        // Trava final: INSERT do período. Se colidir (corrida), o UNIQUE lança e
        // caímos no catch para reaproveitar o invoiceId já vinculado.
        db.prepare(
          `INSERT INTO billing_invoice_periods
             (id, subscription_id, period_key, invoice_id, tenant_id, organization_id,
              property_id, amount, currency, provider, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          `bip-${crypto.randomUUID()}`,
          draft.subscriptionId,
          draft.periodKey,
          invoiceId,
          draft.tenantId,
          draft.organizationId,
          draft.propertyId,
          draft.amount,
          draft.currency,
          draft.provider,
          nowIso,
        );

        db.prepare(
          `INSERT INTO billing_invoices (
             id, tenant_id, organization_id, property_id, invoice_number, plan_name,
             billing_cycle, amount, currency, status, issued_at, due_at, paid_at,
             gateway_provider, metadata_json, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, 'monthly', ?, ?, 'open', ?, ?, NULL, ?, ?, ?, ?)`,
        ).run(
          invoiceId,
          draft.tenantId,
          draft.organizationId,
          draft.propertyId,
          invoiceNumberFor(draft.subscriptionId, draft.periodKey),
          draft.planName,
          draft.amount,
          draft.currency,
          draft.issuedAt,
          draft.dueAt,
          draft.provider,
          JSON.stringify({
            source: "billing.scheduler",
            subscriptionId: draft.subscriptionId,
            periodKey: draft.periodKey,
            periodStart: draft.periodStart,
            periodEnd: draft.periodEnd,
            paymentMethod: draft.provider,
          }),
          nowIso,
          nowIso,
        );

        db.exec("COMMIT;");
        return { invoiceId, created: true };
      } catch (error) {
        db.exec("ROLLBACK;");
        // Corrida perdida: outra instância já criou o período. Reaproveita.
        const winner = db
          .prepare(
            `SELECT invoice_id FROM billing_invoice_periods
             WHERE subscription_id = ? AND period_key = ? LIMIT 1`,
          )
          .get(draft.subscriptionId, draft.periodKey) as { invoice_id: string } | undefined;
        if (winner) return { invoiceId: winner.invoice_id, created: false };
        throw error;
      }
    },

    enqueueOutbox: resolved.enqueueOutbox,
    recordAudit: resolved.recordAudit,
  };
};

// ---------------------------------------------------------------------------
// Postgres
// ---------------------------------------------------------------------------

export const createPostgresBillingInvoiceSchedulerDeps = (
  pool: RoomixPostgresPool = openPostgresPool(),
  sinks?: SchedulerStoreSinks,
): BillingInvoiceSchedulerDeps => {
  const resolved = noopSinks(sinks);

  return {
    async listActiveSubscriptions(): Promise<SchedulableSubscription[]> {
      const result = await pool.query<SubscriptionRow & { limits_json: unknown }>(
        `SELECT
           s.id AS subscription_id,
           s.tenant_id,
           s.organization_id,
           s.property_id,
           s.status,
           pl.limits_json,
           pl.name AS plan_name,
           (
             SELECT r.provider FROM billing_external_refs r
             WHERE r.internal_type = 'subscription' AND r.internal_id = s.id
             ORDER BY r.created_at DESC LIMIT 1
           ) AS billing_method
         FROM subscriptions s
         LEFT JOIN plans pl ON pl.id = s.plan_id AND pl.deleted_at IS NULL
         WHERE s.deleted_at IS NULL`,
      );
      return result.rows.map((row) => {
        const limits = parseLimits(row.limits_json);
        return {
          subscriptionId: String(row.subscription_id),
          tenantId: row.tenant_id ?? null,
          organizationId: row.organization_id ?? null,
          propertyId: row.property_id ?? null,
          status: String(row.status ?? ""),
          monthlyAmount: toMonthlyAmount(limits.monthlyAmount),
          currency: String(limits.currency ?? "BRL"),
          planName: String(row.plan_name ?? "Assinatura Roomix"),
          billingMethod: row.billing_method ?? null,
        } satisfies SchedulableSubscription;
      });
    },

    async reserveInvoiceForPeriod(draft: MonthlyInvoiceDraft): Promise<PeriodReservation> {
      const client = await pool.connect();
      const invoiceId = `binv-${crypto.randomUUID()}`;
      try {
        await client.query("BEGIN");
        // Trava idempotente: ON CONFLICT DO NOTHING na chave de período.
        const periodInsert = await client.query<{ invoice_id: string }>(
          `INSERT INTO billing_invoice_periods
             (id, subscription_id, period_key, invoice_id, tenant_id, organization_id,
              property_id, amount, currency, provider)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           ON CONFLICT (subscription_id, period_key) DO NOTHING
           RETURNING invoice_id`,
          [
            `bip-${crypto.randomUUID()}`,
            draft.subscriptionId,
            draft.periodKey,
            invoiceId,
            draft.tenantId,
            draft.organizationId,
            draft.propertyId,
            draft.amount,
            draft.currency,
            draft.provider,
          ],
        );

        if (periodInsert.rowCount === 0) {
          // Já existia: lê o vínculo vencedor e desfaz qualquer trabalho.
          await client.query("ROLLBACK");
          const winner = await pool.query<{ invoice_id: string }>(
            `SELECT invoice_id FROM billing_invoice_periods
             WHERE subscription_id = $1 AND period_key = $2 LIMIT 1`,
            [draft.subscriptionId, draft.periodKey],
          );
          return { invoiceId: winner.rows[0]?.invoice_id ?? invoiceId, created: false };
        }

        await client.query(
          `INSERT INTO billing_invoices (
             id, tenant_id, organization_id, property_id, invoice_number, plan_name,
             billing_cycle, amount, currency, status, issued_at, due_at, paid_at,
             gateway_provider, metadata_json
           ) VALUES ($1, $2, $3, $4, $5, $6, 'monthly', $7, $8, 'open', $9, $10, NULL, $11, $12)`,
          [
            invoiceId,
            draft.tenantId,
            draft.organizationId,
            draft.propertyId,
            invoiceNumberFor(draft.subscriptionId, draft.periodKey),
            draft.planName,
            draft.amount,
            draft.currency,
            draft.issuedAt,
            draft.dueAt,
            draft.provider,
            JSON.stringify({
              source: "billing.scheduler",
              subscriptionId: draft.subscriptionId,
              periodKey: draft.periodKey,
              periodStart: draft.periodStart,
              periodEnd: draft.periodEnd,
              paymentMethod: draft.provider,
            }),
          ],
        );

        await client.query("COMMIT");
        return { invoiceId, created: true };
      } catch (error) {
        try {
          await client.query("ROLLBACK");
        } catch {
          /* best-effort */
        }
        throw error;
      } finally {
        client.release();
      }
    },

    enqueueOutbox: resolved.enqueueOutbox,
    recordAudit: resolved.recordAudit,
  };
};

export const createConfiguredBillingInvoiceSchedulerDeps = (
  sinks?: SchedulerStoreSinks,
): BillingInvoiceSchedulerDeps =>
  getDatabaseProvider() === "postgres"
    ? createPostgresBillingInvoiceSchedulerDeps(openPostgresPool(), sinks)
    : createSqliteBillingInvoiceSchedulerDeps(openRoomixDatabase(), sinks);

const parseLimits = (value: unknown): { monthlyAmount: number; currency: string } => {
  let parsed: Record<string, unknown> = {};
  if (value && typeof value === "object" && !Array.isArray(value)) {
    parsed = value as Record<string, unknown>;
  } else if (typeof value === "string" && value.trim()) {
    try {
      const json = JSON.parse(value);
      if (json && typeof json === "object" && !Array.isArray(json)) parsed = json as Record<string, unknown>;
    } catch {
      parsed = {};
    }
  }
  const monthlyAmount = Number(parsed.monthlyAmount ?? parsed.monthly_amount ?? 0);
  const currency = String(parsed.currency ?? "BRL");
  return {
    monthlyAmount: Number.isFinite(monthlyAmount) ? monthlyAmount : 0,
    currency,
  };
};
