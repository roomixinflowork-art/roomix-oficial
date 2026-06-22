// Stripe Sandbox Controlled Execution Wiring (Fase B.4 / FASE 6) — Domínio A.
//
// REGISTRADOR DE ROTA ISOLADO (ADR-008 D6). Registra:
//
//   POST /internal/billing/stripe/sandbox/operations/:operationId/execute
//
// com `express.json()` ESCOPADO À ROTA (passado pelo caller) — NÃO toca o JSON
// global. O middleware de auth e a porta ExecutionAuthorizer são INJETADOS.
//
// Pipeline do handler (DRY-RUN-ONLY):
//   auth (req.security) -> RBAC (ExecutionAuthorizer) -> parseExecutionRequest
//   -> loadAndValidateOperation (fonte de verdade persistida) -> auditoria de
//   intenção fail-closed -> dryRun -> resposta SANITIZADA.
//
// Erros => JSON sanitizado `{ ok:false, error:<code> }` com status coerente
// (espelha o SecurityError do projeto), SEM stack/detalhe de approval/payload.
//
// NÃO monta sozinho, NÃO escuta porta, NÃO dispara provider, NÃO modifica o JSON
// global, NÃO chama Stripe. NUNCA referencia o Domínio B.
//
// ───────────────────────────────────────────────────────────────────────────
// MONTAGEM FUTURA (B.5) — documentada, NÃO executada nesta fase:
//   Em server.ts, ACIMA do `app.use(express.json())` global e DEPOIS do
//   middleware de auth real que anexa `req.security`, chamar:
//
//     registerStripeSandboxExecutionRoutes(app, {
//       jsonBodyMiddleware: () => express.json({ limit: '1kb' }),
//       authMiddleware: <middleware real que popula req.security>,
//       operationsStore: createConfiguredBillingProvisioningOperationsStore(),
//       persistAudit: <sink persistente real (recordPersistentAuditLog)>,
//     });
//
//   A montagem real fica para a B.5, após consolidação do WIP de server.ts e
//   revisão humana, e SOMENTE sob flags explícitas para ligar o provider real.
//   A revalidação de permissão na entrada (ExecutionAuthorizer) NUNCA é removida.
// ───────────────────────────────────────────────────────────────────────────

import type { AuthContext } from "../../../security.ts";
import { SecurityError } from "../../../security.ts";
import type { BillingProvisioningOperationsStore } from "../../../db/billingProvisioningOperationsRepository.ts";
import {
  parseExecutionRequest,
  sanitizeOperationId,
  ExecutionRequestError,
  type ExecutionDryRunResponse,
} from "./executionRequestContract.ts";
import {
  superadminAuthorizer,
  type ExecutionAuthorizer,
} from "./executionAuthorization.ts";
import {
  loadAndValidateOperation,
  recordExecutionIntent,
  ExecutionValidationError,
  ExecutionAuditError,
  type PersistExecutionAudit,
} from "../stripeSandboxExecutionService.ts";
import { dryRun, DryRunGateError } from "../stripeSandboxDryRunExecutor.ts";

// ---------------------------------------------------------------------------
// Tipos estruturais mínimos do Express (sem acoplar a rota ao app real)
// ---------------------------------------------------------------------------

/** Request mínimo: `req.security` confiável + `req.params` + `req.body`. */
export interface ExecutionRequestLike {
  security?: AuthContext;
  params?: Record<string, string>;
  body?: unknown;
}

/** Response mínimo: `status().json()`. */
export interface ExecutionResponseLike {
  status(code: number): { json(body: unknown): void };
}

/** App mínimo: registra um POST com middlewares + handler. */
export interface ExecutionExpressApp {
  post(path: string, ...handlers: unknown[]): unknown;
}

/** Fábrica do `express.json()` ESCOPADO à rota (passada pelo caller). */
export type JsonBodyMiddlewareFactory = () => unknown;

export interface RegisterExecutionRoutesDeps {
  /**
   * `express.json()` ESCOPADO à rota. DEVE ser passado pelo caller (não tocamos
   * o JSON global). Recomendado: `() => express.json({ limit: '1kb' })`.
   */
  readonly jsonBodyMiddleware: JsonBodyMiddlewareFactory;
  /**
   * Middleware de auth INJETADO que popula `req.security` (no real, o middleware
   * confiável do projeto; no teste, um sintético). Pode ser uma cadeia única.
   */
  readonly authMiddleware: unknown;
  /** Store de operações (fonte de verdade persistida). */
  readonly operationsStore: BillingProvisioningOperationsStore;
  /** Auditoria de intenção persistente OBRIGATÓRIA (fail-closed). */
  readonly persistAudit: PersistExecutionAudit;
  /** Porta de autorização (default: superadminAuthorizer). Injetável p/ teste. */
  readonly authorizer?: ExecutionAuthorizer;
  /** Path da rota; default abaixo. */
  readonly path?: string;
}

export const DEFAULT_EXECUTION_ROUTE =
  "/internal/billing/stripe/sandbox/operations/:operationId/execute";

// ---------------------------------------------------------------------------
// Mapeamento erro -> { status, code } sanitizado (espelha SecurityError/sendError)
// ---------------------------------------------------------------------------

const errorToHttp = (error: unknown): { status: number; code: string } => {
  if (error instanceof SecurityError) {
    return { status: error.status, code: error.code };
  }
  if (error instanceof ExecutionRequestError) {
    return { status: error.status, code: error.code };
  }
  if (error instanceof ExecutionValidationError) {
    return { status: error.status, code: error.code };
  }
  if (error instanceof ExecutionAuditError) {
    return { status: error.status, code: error.code };
  }
  if (error instanceof DryRunGateError) {
    // Defesa em profundidade: se algum gate duro for violado, falha fechada.
    return { status: 409, code: error.code };
  }
  // Qualquer erro inesperado: sanitizado, sem stack/detalhe.
  return { status: 500, code: "EXECUTION_FAILED" };
};

/**
 * Registra a rota de execução controlada (dry-run). Pipeline auth -> RBAC ->
 * contrato -> carga/validação -> auditoria fail-closed -> dry-run -> resposta
 * sanitizada. NÃO monta sozinho; NÃO escuta porta; NÃO chama Stripe.
 */
export const registerStripeSandboxExecutionRoutes = (
  app: ExecutionExpressApp,
  deps: RegisterExecutionRoutesDeps,
): void => {
  const path = deps.path ?? DEFAULT_EXECUTION_ROUTE;
  const authorizer = deps.authorizer ?? superadminAuthorizer;
  const jsonMiddleware = deps.jsonBodyMiddleware();

  const handler = async (req: unknown, res: unknown): Promise<void> => {
    const request = req as ExecutionRequestLike;
    const response = res as ExecutionResponseLike;
    try {
      // (1) RBAC com o actor confiável de req.security (NUNCA do body).
      const actor = authorizer(request.security);

      // (2) operationId vem SÓ do path (sanitizado), NUNCA do body.
      const operationId = sanitizeOperationId(request.params?.operationId);

      // (3) Contrato ESTRITO do body: só { mode?: 'dry_run' }.
      const parsed = parseExecutionRequest(request.body);

      // (4) Carga + validação da operação persistida (fonte de verdade).
      const operation = await loadAndValidateOperation(
        { operationsStore: deps.operationsStore, persistAudit: deps.persistAudit },
        { operationId },
      );

      // (5) Auditoria de INTENÇÃO fail-closed ANTES do dry-run.
      await recordExecutionIntent(
        { operationsStore: deps.operationsStore, persistAudit: deps.persistAudit },
        { operation, actor, mode: parsed.mode },
      );

      // (6) Dry-run: produz plano sanitizado; NÃO chama Stripe; NÃO avança estado.
      const result = dryRun(operation);

      // (7) Resposta SANITIZADA — sem segredo/PII/payload/IDs desnecessários.
      const body: ExecutionDryRunResponse = {
        ok: true,
        operationId: operation.id,
        operationType: operation.operationType,
        provider: "stripe",
        environment: "sandbox",
        mode: result.mode,
        executed: result.executed,
        state: result.state,
        plan: result.plan,
        correlationId: operation.correlationId,
      };
      response.status(200).json(body);
    } catch (error) {
      const { status, code } = errorToHttp(error);
      response.status(status).json({ ok: false, error: code });
    }
  };

  // Normaliza erros do express.json()/body-parser (JSON malformado, escalar em
  // modo strict, ou payload > limite) para o MESMO contrato sanitizado
  // { ok:false, error } — sem stack/detalhe, em QUALQUER NODE_ENV. O Express
  // roteia erro lançado por middleware para o próximo handler de 4 argumentos,
  // pulando o handler normal; assim o contrato sanitizado vale mesmo antes de
  // qualquer carga de operação (e fecha o leak de stack/paths em dev/staging).
  const bodyParserErrorHandler = (
    err: unknown,
    _req: unknown,
    res: unknown,
    next: (e?: unknown) => void,
  ): void => {
    if (!err) {
      next();
      return;
    }
    const status = (err as { type?: unknown }).type === "entity.too.large" ? 413 : 400;
    (res as ExecutionResponseLike).status(status).json({ ok: false, error: "REQUEST_BODY_INVALID" });
  };

  // express.json ESCOPADO à rota (não toca o JSON global) + auth injetado +
  // normalizador de erro de parse (contrato sanitizado) + handler.
  app.post(path, deps.authMiddleware, jsonMiddleware, bodyParserErrorHandler, handler);
};
