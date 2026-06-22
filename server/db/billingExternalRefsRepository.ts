import crypto from "node:crypto";
import {
  getDatabaseProvider,
  openPostgresPool,
  openRoomixDatabase,
  type RoomixDatabase,
  type RoomixPostgresPool,
} from "./database.ts";

// Stripe Sandbox Subscription Sync (Fase B.1) — Domínio A (assinatura Roomix).
//
// Repositório do mapeamento genérico interno <-> objeto externo de provedor
// (billing_external_refs) e do mapa plano -> Stripe Price ID
// (billing_plan_price_map). Dual SQLite/Postgres, seguindo o padrão dos demais
// *Repository.ts. Idempotente por chave externa única
// (provider, environment, external_object_type, external_object_id).
//
// Domínio A apenas. NUNCA referencia o Domínio B. Restrito a sandbox por padrão
// (environment='sandbox'); 'production' é aceito no schema mas não usado nesta fase.

export type BillingExternalProvider = "stripe" | "btg";
export type BillingExternalEnvironment = "sandbox" | "production";
export type BillingInternalType = "billing_account" | "subscription" | "billing_invoice";
export type BillingExternalObjectType = "customer" | "subscription" | "invoice";

export type BillingExternalRefRecord = {
  id: string;
  provider: BillingExternalProvider;
  environment: BillingExternalEnvironment;
  internalType: BillingInternalType;
  internalId: string;
  externalObjectType: BillingExternalObjectType;
  externalObjectId: string;
  createdAt: string;
};

export type UpsertExternalRefInput = {
  provider: BillingExternalProvider;
  environment?: BillingExternalEnvironment;
  internalType: BillingInternalType;
  internalId: string;
  externalObjectType: BillingExternalObjectType;
  externalObjectId: string;
};

export type FindByExternalInput = {
  provider: BillingExternalProvider;
  environment?: BillingExternalEnvironment;
  externalObjectType: BillingExternalObjectType;
  externalObjectId: string;
};

export type FindByInternalInput = {
  provider: BillingExternalProvider;
  environment?: BillingExternalEnvironment;
  internalType: BillingInternalType;
  internalId: string;
};

export type MapPlanToPriceInput = {
  planCode: string;
  provider: BillingExternalProvider;
  environment?: BillingExternalEnvironment;
};

export type BillingPlanPriceRecord = {
  id: string;
  planCode: string;
  provider: BillingExternalProvider;
  environment: BillingExternalEnvironment;
  externalPriceId: string;
  active: boolean;
  createdAt: string;
};

export type BillingExternalRefsStore = {
  /** Idempotente: cria o vínculo ou retorna/atualiza o existente (mesma chave externa). */
  upsertRef(input: UpsertExternalRefInput): Promise<BillingExternalRefRecord>;
  /** Resolve internal a partir do objeto externo. null se não mapeado. */
  findByExternal(input: FindByExternalInput): Promise<BillingExternalRefRecord | null>;
  /** Lista vínculos a partir da entidade interna (pode haver customer + invoice etc.). */
  findByInternal(input: FindByInternalInput): Promise<BillingExternalRefRecord[]>;
  /** Resolve o Stripe Price ID ATIVO mapeado para um plano Roomix (sandbox). null se ausente. */
  mapPlanToPrice(input: MapPlanToPriceInput): Promise<BillingPlanPriceRecord | null>;
};

type ExternalRefRow = {
  id: string;
  provider: string;
  environment: string;
  internal_type: string;
  internal_id: string;
  external_object_type: string;
  external_object_id: string;
  created_at: string | Date;
};

type PlanPriceRow = {
  id: string;
  plan_code: string;
  provider: string;
  environment: string;
  external_price_id: string;
  active: boolean | number;
  created_at: string | Date;
};

const nowIso = () => new Date().toISOString();

const toIsoString = (value: string | Date | null | undefined): string => {
  if (value === null || value === undefined) return nowIso();
  return value instanceof Date ? value.toISOString() : String(value);
};

const defaultEnv = (environment?: BillingExternalEnvironment): BillingExternalEnvironment =>
  environment === "production" ? "production" : "sandbox";

const refFromRow = (row: ExternalRefRow): BillingExternalRefRecord => ({
  id: row.id,
  provider: row.provider as BillingExternalProvider,
  environment: row.environment as BillingExternalEnvironment,
  internalType: row.internal_type as BillingInternalType,
  internalId: row.internal_id,
  externalObjectType: row.external_object_type as BillingExternalObjectType,
  externalObjectId: row.external_object_id,
  createdAt: toIsoString(row.created_at),
});

const priceFromRow = (row: PlanPriceRow): BillingPlanPriceRecord => ({
  id: row.id,
  planCode: row.plan_code,
  provider: row.provider as BillingExternalProvider,
  environment: row.environment as BillingExternalEnvironment,
  externalPriceId: row.external_price_id,
  active: row.active === true || row.active === 1,
  createdAt: toIsoString(row.created_at),
});

export const createSqliteBillingExternalRefsStore = (
  db: RoomixDatabase = openRoomixDatabase(),
): BillingExternalRefsStore => {
  return {
    async upsertRef(input) {
      const environment = defaultEnv(input.environment);
      const existing = db
        .prepare(
          `SELECT * FROM billing_external_refs
           WHERE provider = ? AND environment = ? AND external_object_type = ? AND external_object_id = ?
           LIMIT 1`,
        )
        .get(input.provider, environment, input.externalObjectType, input.externalObjectId) as
        | ExternalRefRow
        | undefined;

      if (existing) {
        // Idempotência: se o vínculo interno divergir, atualiza para a verdade mais recente.
        if (existing.internal_type !== input.internalType || existing.internal_id !== input.internalId) {
          db.prepare(
            `UPDATE billing_external_refs
             SET internal_type = ?, internal_id = ?
             WHERE id = ?`,
          ).run(input.internalType, input.internalId, existing.id);
          existing.internal_type = input.internalType;
          existing.internal_id = input.internalId;
        }
        return refFromRow(existing);
      }

      const id = `bxref-${crypto.randomUUID()}`;
      db.prepare(
        `INSERT INTO billing_external_refs
          (id, provider, environment, internal_type, internal_id, external_object_type, external_object_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        input.provider,
        environment,
        input.internalType,
        input.internalId,
        input.externalObjectType,
        input.externalObjectId,
        nowIso(),
      );
      const inserted = db
        .prepare("SELECT * FROM billing_external_refs WHERE id = ?")
        .get(id) as ExternalRefRow;
      return refFromRow(inserted);
    },

    async findByExternal(input) {
      const environment = defaultEnv(input.environment);
      const row = db
        .prepare(
          `SELECT * FROM billing_external_refs
           WHERE provider = ? AND environment = ? AND external_object_type = ? AND external_object_id = ?
           LIMIT 1`,
        )
        .get(input.provider, environment, input.externalObjectType, input.externalObjectId) as
        | ExternalRefRow
        | undefined;
      return row ? refFromRow(row) : null;
    },

    async findByInternal(input) {
      const environment = defaultEnv(input.environment);
      const rows = db
        .prepare(
          `SELECT * FROM billing_external_refs
           WHERE provider = ? AND environment = ? AND internal_type = ? AND internal_id = ?
           ORDER BY created_at ASC`,
        )
        .all(input.provider, environment, input.internalType, input.internalId) as ExternalRefRow[];
      return rows.map(refFromRow);
    },

    async mapPlanToPrice(input) {
      const environment = defaultEnv(input.environment);
      const row = db
        .prepare(
          `SELECT * FROM billing_plan_price_map
           WHERE plan_code = ? AND provider = ? AND environment = ? AND active = 1
           LIMIT 1`,
        )
        .get(input.planCode, input.provider, environment) as PlanPriceRow | undefined;
      return row ? priceFromRow(row) : null;
    },
  };
};

export const createPostgresBillingExternalRefsStore = (
  pool: RoomixPostgresPool = openPostgresPool(),
): BillingExternalRefsStore => {
  return {
    async upsertRef(input) {
      const environment = defaultEnv(input.environment);
      const id = `bxref-${crypto.randomUUID()}`;
      // ON CONFLICT na chave externa única garante idempotência atômica e
      // atualiza o vínculo interno para a verdade mais recente.
      const result = await pool.query<ExternalRefRow>(
        `INSERT INTO billing_external_refs
          (id, provider, environment, internal_type, internal_id, external_object_type, external_object_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (provider, environment, external_object_type, external_object_id)
         DO UPDATE SET internal_type = EXCLUDED.internal_type, internal_id = EXCLUDED.internal_id
         RETURNING *`,
        [
          id,
          input.provider,
          environment,
          input.internalType,
          input.internalId,
          input.externalObjectType,
          input.externalObjectId,
        ],
      );
      return refFromRow(result.rows[0]);
    },

    async findByExternal(input) {
      const environment = defaultEnv(input.environment);
      const result = await pool.query<ExternalRefRow>(
        `SELECT * FROM billing_external_refs
         WHERE provider = $1 AND environment = $2 AND external_object_type = $3 AND external_object_id = $4
         LIMIT 1`,
        [input.provider, environment, input.externalObjectType, input.externalObjectId],
      );
      return result.rows[0] ? refFromRow(result.rows[0]) : null;
    },

    async findByInternal(input) {
      const environment = defaultEnv(input.environment);
      const result = await pool.query<ExternalRefRow>(
        `SELECT * FROM billing_external_refs
         WHERE provider = $1 AND environment = $2 AND internal_type = $3 AND internal_id = $4
         ORDER BY created_at ASC`,
        [input.provider, environment, input.internalType, input.internalId],
      );
      return result.rows.map(refFromRow);
    },

    async mapPlanToPrice(input) {
      const environment = defaultEnv(input.environment);
      const result = await pool.query<PlanPriceRow>(
        `SELECT * FROM billing_plan_price_map
         WHERE plan_code = $1 AND provider = $2 AND environment = $3 AND active = TRUE
         LIMIT 1`,
        [input.planCode, input.provider, environment],
      );
      return result.rows[0] ? priceFromRow(result.rows[0]) : null;
    },
  };
};

export const createConfiguredBillingExternalRefsStore = (): BillingExternalRefsStore =>
  getDatabaseProvider() === "postgres"
    ? createPostgresBillingExternalRefsStore()
    : createSqliteBillingExternalRefsStore();
