import crypto from "node:crypto";
import {
  getDatabaseProvider,
  openPostgresPool,
  openRoomixDatabase,
  type RoomixDatabase,
  type RoomixPostgresPool,
} from "./database.ts";
import type {
  BillingExternalProvider,
  BillingExternalEnvironment,
} from "./billingExternalRefsRepository.ts";
import type {
  StripeBillingInterval,
  StripePriceValidationStatus,
} from "../billing/stripe/stripePriceValidation.ts";

// Stripe Sandbox Controlled Provisioning (Fase B.2) — Domínio A (assinatura Roomix).
//
// Store DUAL (SQLite/Postgres) do mapeamento plano Roomix -> Stripe Price ID
// sandbox + os ESPERADOS declarados pelo operador (moeda/valor/intervalo) e o
// estado de validação. Espelha billingExternalRefsRepository.ts (mesmo padrão de
// providers, idempotência por chave única e conversão de linha).
//
// Contrato (ADR-004):
//   • UNIQUE(plan_code, provider, environment) => 1 registro por plano/ambiente.
//   • upsertMapping é idempotente: cria ou atualiza o mesmo registro lógico.
//   • Mesmo external_price_id ATIVO não pode mapear outro plan_code no mesmo
//     provider/environment com ESPERADOS conflitantes => erro tipado
//     (PlanPriceMapConflictError). Verificação ANTES de gravar.
//   • Este repositório NÃO grava audit — o serviço da próxima camada fará o
//     audit; aqui só expomos os dados necessários (before/after via getMapping).
//
// Domínio A apenas. NUNCA referencia o Domínio B. environment default 'sandbox';
// provider default 'stripe'. Sem rede: nenhuma chamada à Stripe aqui.

export type PlanPriceProvider = BillingExternalProvider;
export type PlanPriceEnvironment = BillingExternalEnvironment;

export type PlanPriceMappingRecord = {
  id: string;
  planCode: string;
  provider: PlanPriceProvider;
  environment: PlanPriceEnvironment;
  externalPriceId: string;
  active: boolean;
  expectedCurrency: string | null;
  expectedUnitAmountCents: number | null;
  expectedInterval: StripeBillingInterval | null;
  lastValidatedAt: string | null;
  validationStatus: PlanPriceValidationStatus;
  validationNote: string | null;
  createdAt: string;
};

/** Espelha o domínio de validation_status do schema (pending + os 4 vereditos). */
export type PlanPriceValidationStatus = "pending" | StripePriceValidationStatus;

export type UpsertPlanPriceMappingInput = {
  planCode: string;
  provider?: PlanPriceProvider;
  environment?: PlanPriceEnvironment;
  externalPriceId: string;
  /** Esperados declarados pelo operador. Opcionais; null limpa o valor anterior. */
  expectedCurrency?: string | null;
  expectedUnitAmountCents?: number | null;
  expectedInterval?: StripeBillingInterval | null;
};

export type DeactivatePlanPriceMappingInput = {
  planCode: string;
  provider?: PlanPriceProvider;
  environment?: PlanPriceEnvironment;
};

export type GetPlanPriceMappingInput = {
  planCode: string;
  provider?: PlanPriceProvider;
  environment?: PlanPriceEnvironment;
};

export type ListPlanPriceMappingsInput = {
  provider?: PlanPriceProvider;
  environment?: PlanPriceEnvironment;
  /** Por padrão lista apenas os ativos; passe true para incluir inativos. */
  includeInactive?: boolean;
};

export type RecordPlanPriceValidationInput = {
  planCode: string;
  provider?: PlanPriceProvider;
  environment?: PlanPriceEnvironment;
  status: PlanPriceValidationStatus;
  /** ISO timestamp da validação; default: agora. */
  validatedAt?: string;
  /** Nota sanitizada (sem PII/segredo). null limpa. */
  note?: string | null;
};

export type BillingPlanPriceMapStore = {
  /**
   * Cria/atualiza (idempotente) o mapeamento plan_code -> external_price_id +
   * esperados. Mantém UNIQUE(plan_code, provider, environment) = 1 registro por
   * plano/ambiente. Rejeita conflito de external_price_id ativo com esperados
   * divergentes em outro plano (PlanPriceMapConflictError).
   */
  upsertMapping(input: UpsertPlanPriceMappingInput): Promise<PlanPriceMappingRecord>;
  /** Desativa logicamente (active=false). Retorna o registro atualizado ou null. */
  deactivateMapping(input: DeactivatePlanPriceMappingInput): Promise<PlanPriceMappingRecord | null>;
  /** Resolve o mapeamento ATIVO de um plano. null se ausente/inativo. */
  getMapping(input: GetPlanPriceMappingInput): Promise<PlanPriceMappingRecord | null>;
  /** Lista mapeamentos (ativos por padrão) para inspeção/auditoria. */
  listMappings(input?: ListPlanPriceMappingsInput): Promise<PlanPriceMappingRecord[]>;
  /**
   * Atualiza validation_status/last_validated_at/validation_note de um mapeamento
   * ATIVO. NÃO sobrescreve dados locais (esperados/price). null se ausente.
   */
  recordValidation(input: RecordPlanPriceValidationInput): Promise<PlanPriceMappingRecord | null>;
};

// ---------------------------------------------------------------------------
// Erro tipado de integridade
// ---------------------------------------------------------------------------

export type PlanPriceMapErrorCode = "PLAN_PRICE_MAP_CONFLICT";

/**
 * O mesmo external_price_id já está ATIVO para outro plan_code no mesmo
 * provider/environment com esperados conflitantes. Erro de integridade tipado e
 * SANITIZADO (sem PII/segredo).
 */
export class PlanPriceMapConflictError extends Error {
  readonly code: PlanPriceMapErrorCode = "PLAN_PRICE_MAP_CONFLICT";
  constructor(
    readonly externalPriceId: string,
    readonly conflictingPlanCode: string,
    message?: string,
  ) {
    super(
      `PLAN_PRICE_MAP_CONFLICT: ${
        message ??
        `price '${externalPriceId}' is already active for plan '${conflictingPlanCode}' with conflicting expectations`
      }`,
    );
    this.name = "PlanPriceMapConflictError";
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type PlanPriceMapRow = {
  id: string;
  plan_code: string;
  provider: string;
  environment: string;
  external_price_id: string;
  active: boolean | number;
  expected_currency: string | null;
  expected_unit_amount_cents: number | string | null;
  expected_interval: string | null;
  last_validated_at: string | Date | null;
  validation_status: string | null;
  validation_note: string | null;
  created_at: string | Date;
};

const nowIso = () => new Date().toISOString();

const toIsoOrNull = (value: string | Date | null | undefined): string | null => {
  if (value === null || value === undefined) return null;
  return value instanceof Date ? value.toISOString() : String(value);
};

const toIsoString = (value: string | Date | null | undefined): string => {
  if (value === null || value === undefined) return nowIso();
  return value instanceof Date ? value.toISOString() : String(value);
};

const defaultProvider = (provider?: PlanPriceProvider): PlanPriceProvider => provider ?? "stripe";

const defaultEnv = (environment?: PlanPriceEnvironment): PlanPriceEnvironment =>
  environment === "production" ? "production" : "sandbox";

const toNumberOrNull = (value: number | string | null): number | null => {
  if (value === null) return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const toInterval = (value: string | null): StripeBillingInterval | null =>
  value === "month" || value === "year" ? value : null;

const toValidationStatus = (value: string | null): PlanPriceValidationStatus => {
  switch (value) {
    case "valid":
    case "divergent":
    case "missing":
    case "livemode_rejected":
      return value;
    default:
      return "pending";
  }
};

const mappingFromRow = (row: PlanPriceMapRow): PlanPriceMappingRecord => ({
  id: row.id,
  planCode: row.plan_code,
  provider: row.provider as PlanPriceProvider,
  environment: row.environment as PlanPriceEnvironment,
  externalPriceId: row.external_price_id,
  active: row.active === true || row.active === 1,
  expectedCurrency: row.expected_currency ?? null,
  expectedUnitAmountCents: toNumberOrNull(row.expected_unit_amount_cents),
  expectedInterval: toInterval(row.expected_interval),
  lastValidatedAt: toIsoOrNull(row.last_validated_at),
  validationStatus: toValidationStatus(row.validation_status),
  validationNote: row.validation_note ?? null,
  createdAt: toIsoString(row.created_at),
});

/**
 * Decide se dois mapeamentos do MESMO price (planos distintos) são incompatíveis.
 * Conflito = qualquer esperado declarado em ambos diverge. Esperados não
 * declarados (null) não bloqueiam (decisão humana ainda pendente).
 */
const expectationsConflict = (
  candidate: Pick<
    UpsertPlanPriceMappingInput,
    "expectedCurrency" | "expectedUnitAmountCents" | "expectedInterval"
  >,
  existing: Pick<
    PlanPriceMappingRecord,
    "expectedCurrency" | "expectedUnitAmountCents" | "expectedInterval"
  >,
): boolean => {
  const candidateCurrency =
    candidate.expectedCurrency != null ? candidate.expectedCurrency.trim().toLowerCase() : null;
  const existingCurrency =
    existing.expectedCurrency != null ? existing.expectedCurrency.trim().toLowerCase() : null;
  if (candidateCurrency != null && existingCurrency != null && candidateCurrency !== existingCurrency) {
    return true;
  }

  if (
    candidate.expectedUnitAmountCents != null &&
    existing.expectedUnitAmountCents != null &&
    candidate.expectedUnitAmountCents !== existing.expectedUnitAmountCents
  ) {
    return true;
  }

  if (
    candidate.expectedInterval != null &&
    existing.expectedInterval != null &&
    candidate.expectedInterval !== existing.expectedInterval
  ) {
    return true;
  }

  return false;
};

const normalizeCurrency = (value: string | null | undefined): string | null =>
  value != null ? value.trim().toLowerCase() || null : null;

// ---------------------------------------------------------------------------
// SQLite
// ---------------------------------------------------------------------------

export const createSqliteBillingPlanPriceMapStore = (
  db: RoomixDatabase = openRoomixDatabase(),
): BillingPlanPriceMapStore => {
  const selectActiveByPlan = (
    planCode: string,
    provider: PlanPriceProvider,
    environment: PlanPriceEnvironment,
  ): PlanPriceMapRow | undefined =>
    db
      .prepare(
        `SELECT * FROM billing_plan_price_map
         WHERE plan_code = ? AND provider = ? AND environment = ? AND active = 1
         LIMIT 1`,
      )
      .get(planCode, provider, environment) as PlanPriceMapRow | undefined;

  const assertNoConflict = (input: UpsertPlanPriceMappingInput): void => {
    const provider = defaultProvider(input.provider);
    const environment = defaultEnv(input.environment);
    const rows = db
      .prepare(
        `SELECT * FROM billing_plan_price_map
         WHERE provider = ? AND environment = ? AND external_price_id = ?
           AND active = 1 AND plan_code <> ?`,
      )
      .all(provider, environment, input.externalPriceId, input.planCode) as PlanPriceMapRow[];
    for (const row of rows) {
      const existing = mappingFromRow(row);
      if (expectationsConflict(input, existing)) {
        throw new PlanPriceMapConflictError(input.externalPriceId, existing.planCode);
      }
    }
  };

  return {
    async upsertMapping(input) {
      const provider = defaultProvider(input.provider);
      const environment = defaultEnv(input.environment);
      assertNoConflict(input);

      const expectedCurrency = normalizeCurrency(input.expectedCurrency);
      const expectedUnitAmount =
        input.expectedUnitAmountCents === undefined ? null : input.expectedUnitAmountCents;
      const expectedInterval = input.expectedInterval ?? null;

      const existing = db
        .prepare(
          `SELECT * FROM billing_plan_price_map
           WHERE plan_code = ? AND provider = ? AND environment = ?
           LIMIT 1`,
        )
        .get(input.planCode, provider, environment) as PlanPriceMapRow | undefined;

      if (existing) {
        // Idempotente: reativa e atualiza price + esperados. Alterar price/esperados
        // reseta a validação para 'pending' (precisa ser revalidado).
        db.prepare(
          `UPDATE billing_plan_price_map
           SET external_price_id = ?, active = 1,
               expected_currency = ?, expected_unit_amount_cents = ?, expected_interval = ?,
               validation_status = 'pending', last_validated_at = NULL, validation_note = NULL
           WHERE id = ?`,
        ).run(
          input.externalPriceId,
          expectedCurrency,
          expectedUnitAmount,
          expectedInterval,
          existing.id,
        );
        const updated = db
          .prepare("SELECT * FROM billing_plan_price_map WHERE id = ?")
          .get(existing.id) as PlanPriceMapRow;
        return mappingFromRow(updated);
      }

      const id = `bppm-${crypto.randomUUID()}`;
      db.prepare(
        `INSERT INTO billing_plan_price_map
          (id, plan_code, provider, environment, external_price_id, active,
           expected_currency, expected_unit_amount_cents, expected_interval,
           validation_status, last_validated_at, validation_note, created_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, 'pending', NULL, NULL, ?)`,
      ).run(
        id,
        input.planCode,
        provider,
        environment,
        input.externalPriceId,
        expectedCurrency,
        expectedUnitAmount,
        expectedInterval,
        nowIso(),
      );
      const inserted = db
        .prepare("SELECT * FROM billing_plan_price_map WHERE id = ?")
        .get(id) as PlanPriceMapRow;
      return mappingFromRow(inserted);
    },

    async deactivateMapping(input) {
      const provider = defaultProvider(input.provider);
      const environment = defaultEnv(input.environment);
      const existing = selectActiveByPlan(input.planCode, provider, environment);
      if (!existing) return null;
      db.prepare("UPDATE billing_plan_price_map SET active = 0 WHERE id = ?").run(existing.id);
      const updated = db
        .prepare("SELECT * FROM billing_plan_price_map WHERE id = ?")
        .get(existing.id) as PlanPriceMapRow;
      return mappingFromRow(updated);
    },

    async getMapping(input) {
      const provider = defaultProvider(input.provider);
      const environment = defaultEnv(input.environment);
      const row = selectActiveByPlan(input.planCode, provider, environment);
      return row ? mappingFromRow(row) : null;
    },

    async listMappings(input = {}) {
      const provider = defaultProvider(input.provider);
      const environment = defaultEnv(input.environment);
      const rows = input.includeInactive
        ? (db
            .prepare(
              `SELECT * FROM billing_plan_price_map
               WHERE provider = ? AND environment = ?
               ORDER BY plan_code ASC`,
            )
            .all(provider, environment) as PlanPriceMapRow[])
        : (db
            .prepare(
              `SELECT * FROM billing_plan_price_map
               WHERE provider = ? AND environment = ? AND active = 1
               ORDER BY plan_code ASC`,
            )
            .all(provider, environment) as PlanPriceMapRow[]);
      return rows.map(mappingFromRow);
    },

    async recordValidation(input) {
      const provider = defaultProvider(input.provider);
      const environment = defaultEnv(input.environment);
      const existing = selectActiveByPlan(input.planCode, provider, environment);
      if (!existing) return null;
      const validatedAt = input.validatedAt ?? nowIso();
      const note = input.note ?? null;
      db.prepare(
        `UPDATE billing_plan_price_map
         SET validation_status = ?, last_validated_at = ?, validation_note = ?
         WHERE id = ?`,
      ).run(input.status, validatedAt, note, existing.id);
      const updated = db
        .prepare("SELECT * FROM billing_plan_price_map WHERE id = ?")
        .get(existing.id) as PlanPriceMapRow;
      return mappingFromRow(updated);
    },
  };
};

// ---------------------------------------------------------------------------
// Postgres
// ---------------------------------------------------------------------------

export const createPostgresBillingPlanPriceMapStore = (
  pool: RoomixPostgresPool = openPostgresPool(),
): BillingPlanPriceMapStore => {
  const selectActiveByPlan = async (
    planCode: string,
    provider: PlanPriceProvider,
    environment: PlanPriceEnvironment,
  ): Promise<PlanPriceMapRow | undefined> => {
    const result = await pool.query<PlanPriceMapRow>(
      `SELECT * FROM billing_plan_price_map
       WHERE plan_code = $1 AND provider = $2 AND environment = $3 AND active = TRUE
       LIMIT 1`,
      [planCode, provider, environment],
    );
    return result.rows[0];
  };

  const assertNoConflict = async (input: UpsertPlanPriceMappingInput): Promise<void> => {
    const provider = defaultProvider(input.provider);
    const environment = defaultEnv(input.environment);
    const result = await pool.query<PlanPriceMapRow>(
      `SELECT * FROM billing_plan_price_map
       WHERE provider = $1 AND environment = $2 AND external_price_id = $3
         AND active = TRUE AND plan_code <> $4`,
      [provider, environment, input.externalPriceId, input.planCode],
    );
    for (const row of result.rows) {
      const existing = mappingFromRow(row);
      if (expectationsConflict(input, existing)) {
        throw new PlanPriceMapConflictError(input.externalPriceId, existing.planCode);
      }
    }
  };

  return {
    async upsertMapping(input) {
      const provider = defaultProvider(input.provider);
      const environment = defaultEnv(input.environment);
      await assertNoConflict(input);

      const expectedCurrency = normalizeCurrency(input.expectedCurrency);
      const expectedUnitAmount =
        input.expectedUnitAmountCents === undefined ? null : input.expectedUnitAmountCents;
      const expectedInterval = input.expectedInterval ?? null;
      const id = `bppm-${crypto.randomUUID()}`;

      // ON CONFLICT na chave única (plan_code, provider, environment) garante
      // idempotência atômica. Atualizar price/esperados reseta a validação.
      const result = await pool.query<PlanPriceMapRow>(
        `INSERT INTO billing_plan_price_map
          (id, plan_code, provider, environment, external_price_id, active,
           expected_currency, expected_unit_amount_cents, expected_interval,
           validation_status, last_validated_at, validation_note)
         VALUES ($1, $2, $3, $4, $5, TRUE, $6, $7, $8, 'pending', NULL, NULL)
         ON CONFLICT (plan_code, provider, environment)
         DO UPDATE SET
           external_price_id = EXCLUDED.external_price_id,
           active = TRUE,
           expected_currency = EXCLUDED.expected_currency,
           expected_unit_amount_cents = EXCLUDED.expected_unit_amount_cents,
           expected_interval = EXCLUDED.expected_interval,
           validation_status = 'pending',
           last_validated_at = NULL,
           validation_note = NULL
         RETURNING *`,
        [
          id,
          input.planCode,
          provider,
          environment,
          input.externalPriceId,
          expectedCurrency,
          expectedUnitAmount,
          expectedInterval,
        ],
      );
      return mappingFromRow(result.rows[0]);
    },

    async deactivateMapping(input) {
      const provider = defaultProvider(input.provider);
      const environment = defaultEnv(input.environment);
      const result = await pool.query<PlanPriceMapRow>(
        `UPDATE billing_plan_price_map
         SET active = FALSE
         WHERE plan_code = $1 AND provider = $2 AND environment = $3 AND active = TRUE
         RETURNING *`,
        [input.planCode, provider, environment],
      );
      return result.rows[0] ? mappingFromRow(result.rows[0]) : null;
    },

    async getMapping(input) {
      const provider = defaultProvider(input.provider);
      const environment = defaultEnv(input.environment);
      const row = await selectActiveByPlan(input.planCode, provider, environment);
      return row ? mappingFromRow(row) : null;
    },

    async listMappings(input = {}) {
      const provider = defaultProvider(input.provider);
      const environment = defaultEnv(input.environment);
      const result = input.includeInactive
        ? await pool.query<PlanPriceMapRow>(
            `SELECT * FROM billing_plan_price_map
             WHERE provider = $1 AND environment = $2
             ORDER BY plan_code ASC`,
            [provider, environment],
          )
        : await pool.query<PlanPriceMapRow>(
            `SELECT * FROM billing_plan_price_map
             WHERE provider = $1 AND environment = $2 AND active = TRUE
             ORDER BY plan_code ASC`,
            [provider, environment],
          );
      return result.rows.map(mappingFromRow);
    },

    async recordValidation(input) {
      const provider = defaultProvider(input.provider);
      const environment = defaultEnv(input.environment);
      const validatedAt = input.validatedAt ?? nowIso();
      const note = input.note ?? null;
      const result = await pool.query<PlanPriceMapRow>(
        `UPDATE billing_plan_price_map
         SET validation_status = $1, last_validated_at = $2, validation_note = $3
         WHERE plan_code = $4 AND provider = $5 AND environment = $6 AND active = TRUE
         RETURNING *`,
        [input.status, validatedAt, note, input.planCode, provider, environment],
      );
      return result.rows[0] ? mappingFromRow(result.rows[0]) : null;
    },
  };
};

export const createConfiguredBillingPlanPriceMapStore = (): BillingPlanPriceMapStore =>
  getDatabaseProvider() === "postgres"
    ? createPostgresBillingPlanPriceMapStore()
    : createSqliteBillingPlanPriceMapStore();
