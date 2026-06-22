// Stripe Sandbox Controlled Execution Wiring (Fase B.4 / FASE 6) — Domínio A.
//
// CONTRATO HTTP ESTRITO da superfície de entrada (ADR-008 D1). A única coisa que o
// cliente pode fornecer no BODY é `{ mode?: 'dry_run' }`. NADA mais. O `operationId`
// vem EXCLUSIVAMENTE do path (sanitizado), NUNCA do body. O parser REJEITA qualquer
// outra chave (approvalRequestId, idempotencyKey, provider, environment,
// billingAccountId, subscriptionId, planCode, actor, customer*, Stripe ids, payload,
// flags, urls) — fechando a superfície de entrada ANTES de existir rota/escrita real.
//
// DRY-RUN-ONLY: nesta fase só `mode === 'dry_run'` é permitido; qualquer outro modo
// => EXECUTION_MODE_NOT_ALLOWED. NUNCA chama Stripe. NUNCA referencia o Domínio B.

// ---------------------------------------------------------------------------
// Tipos
// ---------------------------------------------------------------------------

/** Único modo permitido na B.4. */
export type ExecutionMode = "dry_run";

/** Requisição validada (body). A única superfície aceita do cliente. */
export interface ParsedExecutionRequest {
  readonly mode: ExecutionMode;
}

/**
 * Resposta sanitizada do dry-run. NUNCA contém segredo/PII/payload/IDs
 * desnecessários. `executed:false` deixa explícito que NADA foi executado.
 */
export interface ExecutionDryRunResponse {
  readonly ok: true;
  readonly operationId: string;
  readonly operationType: string;
  readonly provider: "stripe";
  readonly environment: "sandbox";
  readonly mode: "dry_run";
  readonly executed: false;
  readonly state: "ready_for_external_execution";
  readonly plan: ExecutionDryRunPlan;
  readonly correlationId: string | null;
}

/** Plano sanitizado: resumo do que SERIA feito, derivado do registro local. */
export interface ExecutionDryRunPlan {
  readonly operationType: string;
  readonly provider: "stripe";
  readonly environment: "sandbox";
  readonly wouldCreateObjectType: string;
  readonly summary: string;
  readonly steps: readonly string[];
}

// ---------------------------------------------------------------------------
// Erros tipados / sanitizados
// ---------------------------------------------------------------------------

export type ExecutionRequestErrorCode =
  | "REQUEST_FIELD_FORBIDDEN"
  | "EXECUTION_MODE_NOT_ALLOWED"
  | "REQUEST_BODY_INVALID";

/** Status HTTP coerente para cada código de contrato (espelha o padrão do projeto). */
export const executionRequestErrorStatus = (code: ExecutionRequestErrorCode): number =>
  code === "EXECUTION_MODE_NOT_ALLOWED" ? 422 : 400;

/**
 * Falha de contrato de entrada. Mensagem SANITIZADA (sem eco de valores do cliente,
 * sem stack). Só carrega o CÓDIGO lógico.
 */
export class ExecutionRequestError extends Error {
  readonly code: ExecutionRequestErrorCode;
  readonly status: number;
  constructor(code: ExecutionRequestErrorCode, message?: string) {
    super(`${code}: ${message ?? code}`);
    this.code = code;
    this.status = executionRequestErrorStatus(code);
    this.name = "ExecutionRequestError";
  }
}

// ---------------------------------------------------------------------------
// Parser ESTRITO
// ---------------------------------------------------------------------------

// Apenas esta chave é tolerada no body. QUALQUER outra => REQUEST_FIELD_FORBIDDEN.
const ALLOWED_BODY_KEYS = Object.freeze(["mode"]);

/**
 * Parser ESTRITO do body (ADR-008 D1). Aceita SÓ `{}` ou `{ mode: 'dry_run' }`.
 * - body ausente/`{}` => `{ mode: 'dry_run' }` (default).
 * - qualquer chave fora de ALLOWED_BODY_KEYS => REQUEST_FIELD_FORBIDDEN.
 * - `mode` presente e !== 'dry_run' => EXECUTION_MODE_NOT_ALLOWED.
 * - body não-objeto (array, string, número, null explícito não-vazio) => REQUEST_BODY_INVALID.
 *
 * NUNCA lê operationId/approval/idempotency/actor do body — esses são DERIVADOS
 * exclusivamente do path + registro persistido.
 */
export const parseExecutionRequest = (body: unknown): ParsedExecutionRequest => {
  // Body ausente ou vazio => default dry_run.
  if (body === undefined || body === null) {
    return { mode: "dry_run" };
  }
  if (typeof body !== "object" || Array.isArray(body)) {
    throw new ExecutionRequestError("REQUEST_BODY_INVALID", "body must be an object");
  }

  const record = body as Record<string, unknown>;
  const keys = Object.keys(record);

  // Rejeita QUALQUER chave fora da allowlist (não ecoa o nome do cliente cru: usa
  // só a contagem/whitelist, mas o código já é a prova suficiente).
  for (const key of keys) {
    if (!ALLOWED_BODY_KEYS.includes(key)) {
      throw new ExecutionRequestError(
        "REQUEST_FIELD_FORBIDDEN",
        "request body accepts only an optional 'mode' field",
      );
    }
  }

  // `mode` é opcional; default 'dry_run'. Só 'dry_run' é permitido nesta fase.
  if (!("mode" in record) || record.mode === undefined) {
    return { mode: "dry_run" };
  }
  if (record.mode !== "dry_run") {
    throw new ExecutionRequestError(
      "EXECUTION_MODE_NOT_ALLOWED",
      "only dry_run is permitted in this phase",
    );
  }
  return { mode: "dry_run" };
};

/**
 * Sanitiza o operationId vindo do PATH. Aceita só o formato lógico esperado
 * (token curto, sem PII, sem espaço/controle). NUNCA confia no body.
 */
export const sanitizeOperationId = (raw: unknown): string => {
  // Remove apenas whitespace; PRESERVA hifens (ids sao `bpop-<uuid>`).
  const text = String(raw ?? "").replace(/\s+/g, "").trim();
  if (!text || text.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(text)) {
    throw new ExecutionRequestError("REQUEST_BODY_INVALID", "invalid operation id");
  }
  return text;
};
