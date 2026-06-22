import crypto from "node:crypto";
import {
  getDatabaseProvider,
  openPostgresPool,
  openRoomixDatabase,
  type RoomixDatabase,
  type RoomixPostgresPool,
} from "./database.ts";

// Stripe Sandbox Approval/Audit Boundary (Fase B.3) — Domínio A (assinatura Roomix).
//
// Repositório da máquina de estados de provisionamento (billing_provisioning_
// operations, ADR-007). Dual SQLite/Postgres, espelhando o padrão dos demais
// *Repository.ts. Chave natural: a idempotency key determinística
// (UNIQUE provider+environment+idempotency_key).
//
// Garantias (ADR-007):
//   • upsertByIdempotencyKey é IDEMPOTENTE: a mesma chave + mesmo vínculo retorna
//     a operação existente; vínculo INCOMPATÍVEL (approval/operation/entidade)
//     LANÇA OperationConflictError (anti-replay).
//   • transitionState aceita apenas transições válidas (ADR-007 D2).
//   • recordExternalResult / markRecoveryRequired / cancel modelam B.4 sem
//     chamar Stripe.
//   • NUNCA grava segredo/PII/payload; só ids lógicos e erro sanitizado.
//   • Domínio A apenas. NUNCA referencia o Domínio B.

export type ProvisioningProvider = "stripe";
export type ProvisioningEnvironment = "sandbox" | "production";
export type ProvisioningOperationType = "create_customer" | "create_subscription";

export type ProvisioningOperationState =
  | "requested"
  | "approval_validated"
  | "audit_recorded"
  | "ready_for_external_execution"
  | "external_succeeded"
  | "external_failed_retryable"
  | "external_failed_final"
  | "persistence_recovery_required"
  | "cancelled";

export type BillingProvisioningOperationRecord = {
  id: string;
  idempotencyKey: string;
  provider: ProvisioningProvider;
  environment: ProvisioningEnvironment;
  operationType: ProvisioningOperationType;
  approvalRequestId: string;
  billingAccountId: string;
  subscriptionId: string | null;
  planCode: string | null;
  state: ProvisioningOperationState;
  attempt: number;
  externalObjectType: string | null;
  externalObjectId: string | null;
  sanitizedError: string | null;
  correlationId: string | null;
  requestedBy: string | null;
  createdAt: string;
  updatedAt: string;
};

export type UpsertProvisioningOperationInput = {
  idempotencyKey: string;
  provider?: ProvisioningProvider;
  environment?: ProvisioningEnvironment;
  operationType: ProvisioningOperationType;
  approvalRequestId: string;
  billingAccountId: string;
  subscriptionId?: string | null;
  planCode?: string | null;
  correlationId?: string | null;
  requestedBy?: string | null;
};

export type ExternalResultInput = {
  outcome: "succeeded" | "failed_retryable" | "failed_final";
  externalObjectType?: string | null;
  externalObjectId?: string | null;
  sanitizedError?: string | null;
};

export type BillingProvisioningOperationsStore = {
  upsertByIdempotencyKey(
    input: UpsertProvisioningOperationInput,
  ): Promise<BillingProvisioningOperationRecord>;
  transitionState(
    id: string,
    from: ProvisioningOperationState,
    to: ProvisioningOperationState,
  ): Promise<BillingProvisioningOperationRecord>;
  getByIdempotencyKey(
    provider: ProvisioningProvider,
    environment: ProvisioningEnvironment,
    idempotencyKey: string,
  ): Promise<BillingProvisioningOperationRecord | null>;
  /**
   * Leitura pública por id (B.4). Aditivo: a operação persistida é a fonte de
   * verdade para o wiring de execução controlada (carrega por :operationId).
   * Só leitura — não muda schema/estado.
   */
  getById(id: string): Promise<BillingProvisioningOperationRecord | null>;
  recordExternalResult(
    id: string,
    input: ExternalResultInput,
  ): Promise<BillingProvisioningOperationRecord>;
  markRecoveryRequired(id: string): Promise<BillingProvisioningOperationRecord>;
  cancel(id: string): Promise<BillingProvisioningOperationRecord>;
};

// ---------------------------------------------------------------------------
// Erros tipados
// ---------------------------------------------------------------------------

export type OperationConflictCode = "REPLAY_INCOMPATIBLE" | "OPERATION_NOT_FOUND" | "INVALID_TRANSITION";

/**
 * Conflito de operação: a idempotency key já existe vinculada a um
 * approval/operation/entidade INCOMPATÍVEL (anti-replay), transição inválida ou
 * operação ausente. Mensagem SANITIZADA.
 */
export class OperationConflictError extends Error {
  readonly code: OperationConflictCode;
  constructor(code: OperationConflictCode, message: string) {
    super(`${code}: ${message}`);
    this.code = code;
    this.name = "OperationConflictError";
  }
}

// ---------------------------------------------------------------------------
// Transições válidas (ADR-007 D2)
// ---------------------------------------------------------------------------

const VALID_TRANSITIONS: Readonly<Record<ProvisioningOperationState, readonly ProvisioningOperationState[]>> =
  Object.freeze({
    requested: ["approval_validated", "cancelled"],
    approval_validated: ["audit_recorded", "cancelled"],
    audit_recorded: ["ready_for_external_execution", "cancelled"],
    ready_for_external_execution: [
      "external_succeeded",
      "external_failed_retryable",
      "external_failed_final",
      "persistence_recovery_required",
      "cancelled",
    ],
    external_failed_retryable: [
      "ready_for_external_execution",
      "external_succeeded",
      "external_failed_final",
      "persistence_recovery_required",
      "cancelled",
    ],
    persistence_recovery_required: ["external_succeeded", "external_failed_final", "cancelled"],
    external_succeeded: [],
    external_failed_final: [],
    cancelled: [],
  });

const isValidTransition = (
  from: ProvisioningOperationState,
  to: ProvisioningOperationState,
): boolean => (VALID_TRANSITIONS[from] ?? []).includes(to);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type OperationRow = {
  id: string;
  idempotency_key: string;
  provider: string;
  environment: string;
  operation_type: string;
  approval_request_id: string;
  billing_account_id: string;
  subscription_id: string | null;
  plan_code: string | null;
  state: string;
  attempt: number;
  external_object_type: string | null;
  external_object_id: string | null;
  sanitized_error: string | null;
  correlation_id: string | null;
  requested_by: string | null;
  created_at: string | Date;
  updated_at: string | Date;
};

const nowIso = () => new Date().toISOString();

const toIsoString = (value: string | Date | null | undefined): string => {
  if (value === null || value === undefined) return nowIso();
  return value instanceof Date ? value.toISOString() : String(value);
};

const defaultProvider = (provider?: ProvisioningProvider): ProvisioningProvider => provider ?? "stripe";
const defaultEnv = (environment?: ProvisioningEnvironment): ProvisioningEnvironment =>
  environment === "production" ? "production" : "sandbox";

const sanitizeShort = (value: unknown, max = 500): string | null => {
  if (value === null || value === undefined) return null;
  const text = String(value)
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
  return text || null;
};

const fromRow = (row: OperationRow): BillingProvisioningOperationRecord => ({
  id: row.id,
  idempotencyKey: row.idempotency_key,
  provider: row.provider as ProvisioningProvider,
  environment: row.environment as ProvisioningEnvironment,
  operationType: row.operation_type as ProvisioningOperationType,
  approvalRequestId: row.approval_request_id,
  billingAccountId: row.billing_account_id,
  subscriptionId: row.subscription_id || null,
  planCode: row.plan_code || null,
  state: row.state as ProvisioningOperationState,
  attempt: Number(row.attempt ?? 0),
  externalObjectType: row.external_object_type || null,
  externalObjectId: row.external_object_id || null,
  sanitizedError: row.sanitized_error || null,
  correlationId: row.correlation_id || null,
  requestedBy: row.requested_by || null,
  createdAt: toIsoString(row.created_at),
  updatedAt: toIsoString(row.updated_at),
});

/**
 * Verifica compatibilidade de uma operação EXISTENTE com a entrada de upsert.
 * Vínculo incompatível => anti-replay. (approval/operation/entidade core.)
 */
const assertCompatible = (
  existing: BillingProvisioningOperationRecord,
  input: UpsertProvisioningOperationInput,
): void => {
  const subscriptionId = input.subscriptionId ?? null;
  const incompatible =
    existing.approvalRequestId !== input.approvalRequestId ||
    existing.operationType !== input.operationType ||
    existing.billingAccountId !== input.billingAccountId ||
    existing.subscriptionId !== subscriptionId;
  if (incompatible) {
    throw new OperationConflictError(
      "REPLAY_INCOMPATIBLE",
      "idempotency key is already bound to an incompatible operation",
    );
  }
};

// ---------------------------------------------------------------------------
// SQLite
// ---------------------------------------------------------------------------

export const createSqliteBillingProvisioningOperationsStore = (
  db: RoomixDatabase = openRoomixDatabase(),
): BillingProvisioningOperationsStore => {
  const getById = (id: string): OperationRow | undefined =>
    db.prepare("SELECT * FROM billing_provisioning_operations WHERE id = ? LIMIT 1").get(id) as
      | OperationRow
      | undefined;

  const getByKey = (
    provider: ProvisioningProvider,
    environment: ProvisioningEnvironment,
    idempotencyKey: string,
  ): OperationRow | undefined =>
    db
      .prepare(
        `SELECT * FROM billing_provisioning_operations
         WHERE provider = ? AND environment = ? AND idempotency_key = ? LIMIT 1`,
      )
      .get(provider, environment, idempotencyKey) as OperationRow | undefined;

  return {
    async upsertByIdempotencyKey(input) {
      const provider = defaultProvider(input.provider);
      const environment = defaultEnv(input.environment);
      const existingRow = getByKey(provider, environment, input.idempotencyKey);
      if (existingRow) {
        const existing = fromRow(existingRow);
        assertCompatible(existing, input);
        return existing;
      }
      const id = `bpop-${crypto.randomUUID()}`;
      const at = nowIso();
      db.prepare(
        `INSERT INTO billing_provisioning_operations (
          id, idempotency_key, provider, environment, operation_type, approval_request_id,
          billing_account_id, subscription_id, plan_code, state, attempt, correlation_id,
          requested_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'requested', 0, ?, ?, ?, ?)`,
      ).run(
        id,
        input.idempotencyKey,
        provider,
        environment,
        input.operationType,
        input.approvalRequestId,
        input.billingAccountId,
        input.subscriptionId ?? null,
        input.planCode ?? null,
        sanitizeShort(input.correlationId),
        sanitizeShort(input.requestedBy),
        at,
        at,
      );
      return fromRow(getById(id) as OperationRow);
    },

    async transitionState(id, from, to) {
      const row = getById(id);
      if (!row) throw new OperationConflictError("OPERATION_NOT_FOUND", "operation not found");
      const current = fromRow(row);
      if (current.state === to) return current; // idempotente
      if (current.state !== from || !isValidTransition(from, to)) {
        throw new OperationConflictError(
          "INVALID_TRANSITION",
          `cannot transition from '${current.state}' to '${to}'`,
        );
      }
      db.prepare(
        `UPDATE billing_provisioning_operations SET state = ?, updated_at = ? WHERE id = ? AND state = ?`,
      ).run(to, nowIso(), id, from);
      return fromRow(getById(id) as OperationRow);
    },

    async getByIdempotencyKey(provider, environment, idempotencyKey) {
      const row = getByKey(provider, environment, idempotencyKey);
      return row ? fromRow(row) : null;
    },

    async getById(id) {
      const row = getById(id);
      return row ? fromRow(row) : null;
    },

    async recordExternalResult(id, input) {
      const row = getById(id);
      if (!row) throw new OperationConflictError("OPERATION_NOT_FOUND", "operation not found");
      const to: ProvisioningOperationState =
        input.outcome === "succeeded"
          ? "external_succeeded"
          : input.outcome === "failed_retryable"
            ? "external_failed_retryable"
            : "external_failed_final";
      db.prepare(
        `UPDATE billing_provisioning_operations
         SET state = ?, external_object_type = COALESCE(?, external_object_type),
             external_object_id = COALESCE(?, external_object_id),
             sanitized_error = ?, attempt = attempt + 1, updated_at = ?
         WHERE id = ?`,
      ).run(
        to,
        sanitizeShort(input.externalObjectType, 60),
        sanitizeShort(input.externalObjectId, 255),
        sanitizeShort(input.sanitizedError),
        nowIso(),
        id,
      );
      return fromRow(getById(id) as OperationRow);
    },

    async markRecoveryRequired(id) {
      const row = getById(id);
      if (!row) throw new OperationConflictError("OPERATION_NOT_FOUND", "operation not found");
      const current = fromRow(row);
      // Idempotente: já em recovery => retorna sem reescrever.
      if (current.state === "persistence_recovery_required") return current;
      db.prepare(
        `UPDATE billing_provisioning_operations SET state = 'persistence_recovery_required', updated_at = ? WHERE id = ?`,
      ).run(nowIso(), id);
      return fromRow(getById(id) as OperationRow);
    },

    async cancel(id) {
      const row = getById(id);
      if (!row) throw new OperationConflictError("OPERATION_NOT_FOUND", "operation not found");
      const current = fromRow(row);
      if (current.state === "cancelled") return current;
      db.prepare(
        `UPDATE billing_provisioning_operations SET state = 'cancelled', updated_at = ? WHERE id = ?`,
      ).run(nowIso(), id);
      return fromRow(getById(id) as OperationRow);
    },
  };
};

// ---------------------------------------------------------------------------
// Postgres
// ---------------------------------------------------------------------------

export const createPostgresBillingProvisioningOperationsStore = (
  pool: RoomixPostgresPool = openPostgresPool(),
): BillingProvisioningOperationsStore => {
  const getById = async (id: string): Promise<OperationRow | undefined> => {
    const result = await pool.query<OperationRow>(
      "SELECT * FROM billing_provisioning_operations WHERE id = $1 LIMIT 1",
      [id],
    );
    return result.rows[0];
  };

  const getByKey = async (
    provider: ProvisioningProvider,
    environment: ProvisioningEnvironment,
    idempotencyKey: string,
  ): Promise<OperationRow | undefined> => {
    const result = await pool.query<OperationRow>(
      `SELECT * FROM billing_provisioning_operations
       WHERE provider = $1 AND environment = $2 AND idempotency_key = $3 LIMIT 1`,
      [provider, environment, idempotencyKey],
    );
    return result.rows[0];
  };

  return {
    async upsertByIdempotencyKey(input) {
      const provider = defaultProvider(input.provider);
      const environment = defaultEnv(input.environment);
      const existingRow = await getByKey(provider, environment, input.idempotencyKey);
      if (existingRow) {
        const existing = fromRow(existingRow);
        assertCompatible(existing, input);
        return existing;
      }
      const id = `bpop-${crypto.randomUUID()}`;
      // ON CONFLICT garante atomicidade sob corrida; DO NOTHING + reselect para
      // validar compatibilidade do vencedor (anti-replay).
      const inserted = await pool.query<OperationRow>(
        `INSERT INTO billing_provisioning_operations (
          id, idempotency_key, provider, environment, operation_type, approval_request_id,
          billing_account_id, subscription_id, plan_code, state, attempt, correlation_id, requested_by
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'requested', 0, $10, $11)
        ON CONFLICT (provider, environment, idempotency_key) DO NOTHING
        RETURNING *`,
        [
          id,
          input.idempotencyKey,
          provider,
          environment,
          input.operationType,
          input.approvalRequestId,
          input.billingAccountId,
          input.subscriptionId ?? null,
          input.planCode ?? null,
          sanitizeShort(input.correlationId),
          sanitizeShort(input.requestedBy),
        ],
      );
      if (inserted.rows[0]) return fromRow(inserted.rows[0]);
      // Corrida: outra transação venceu. Reseleciona e valida compatibilidade.
      const winnerRow = await getByKey(provider, environment, input.idempotencyKey);
      if (!winnerRow) {
        throw new OperationConflictError("OPERATION_NOT_FOUND", "operation vanished after conflict");
      }
      const winner = fromRow(winnerRow);
      assertCompatible(winner, input);
      return winner;
    },

    async transitionState(id, from, to) {
      const row = await getById(id);
      if (!row) throw new OperationConflictError("OPERATION_NOT_FOUND", "operation not found");
      const current = fromRow(row);
      if (current.state === to) return current;
      if (current.state !== from || !isValidTransition(from, to)) {
        throw new OperationConflictError(
          "INVALID_TRANSITION",
          `cannot transition from '${current.state}' to '${to}'`,
        );
      }
      const result = await pool.query<OperationRow>(
        `UPDATE billing_provisioning_operations SET state = $1, updated_at = now()
         WHERE id = $2 AND state = $3 RETURNING *`,
        [to, id, from],
      );
      return fromRow(result.rows[0] ?? row);
    },

    async getByIdempotencyKey(provider, environment, idempotencyKey) {
      const row = await getByKey(provider, environment, idempotencyKey);
      return row ? fromRow(row) : null;
    },

    async getById(id) {
      const row = await getById(id);
      return row ? fromRow(row) : null;
    },

    async recordExternalResult(id, input) {
      const row = await getById(id);
      if (!row) throw new OperationConflictError("OPERATION_NOT_FOUND", "operation not found");
      const to: ProvisioningOperationState =
        input.outcome === "succeeded"
          ? "external_succeeded"
          : input.outcome === "failed_retryable"
            ? "external_failed_retryable"
            : "external_failed_final";
      const result = await pool.query<OperationRow>(
        `UPDATE billing_provisioning_operations
         SET state = $1, external_object_type = COALESCE($2, external_object_type),
             external_object_id = COALESCE($3, external_object_id),
             sanitized_error = $4, attempt = attempt + 1, updated_at = now()
         WHERE id = $5 RETURNING *`,
        [
          to,
          sanitizeShort(input.externalObjectType, 60),
          sanitizeShort(input.externalObjectId, 255),
          sanitizeShort(input.sanitizedError),
          id,
        ],
      );
      return fromRow(result.rows[0] ?? row);
    },

    async markRecoveryRequired(id) {
      const row = await getById(id);
      if (!row) throw new OperationConflictError("OPERATION_NOT_FOUND", "operation not found");
      const current = fromRow(row);
      if (current.state === "persistence_recovery_required") return current;
      const result = await pool.query<OperationRow>(
        `UPDATE billing_provisioning_operations SET state = 'persistence_recovery_required', updated_at = now()
         WHERE id = $1 RETURNING *`,
        [id],
      );
      return fromRow(result.rows[0] ?? row);
    },

    async cancel(id) {
      const row = await getById(id);
      if (!row) throw new OperationConflictError("OPERATION_NOT_FOUND", "operation not found");
      const current = fromRow(row);
      if (current.state === "cancelled") return current;
      const result = await pool.query<OperationRow>(
        `UPDATE billing_provisioning_operations SET state = 'cancelled', updated_at = now()
         WHERE id = $1 RETURNING *`,
        [id],
      );
      return fromRow(result.rows[0] ?? row);
    },
  };
};

export const createConfiguredBillingProvisioningOperationsStore =
  (): BillingProvisioningOperationsStore =>
    getDatabaseProvider() === "postgres"
      ? createPostgresBillingProvisioningOperationsStore()
      : createSqliteBillingProvisioningOperationsStore();
