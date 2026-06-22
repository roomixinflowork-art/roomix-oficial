// Stripe Sandbox Approval/Audit Boundary (Fase B.3) — Domínio A (assinatura Roomix).
//
// Comando de provisionamento SANITIZADO e seus builders PUROS. Um
// StripeSandboxProvisioningCommand é a intenção lógica de criar um Customer ou
// Subscription no Stripe sandbox, já vinculada a um approval_request e portando
// a idempotency key DETERMINÍSTICA (derivada via buildIdempotencyKey).
//
// Garantias (ADR-006 / ADR-007 / constituição Art. II):
//   • PURO: nenhum Date.now()/Math.random()/I/O. timestamp/correlationId/runId
//     são INJETÁVEIS (testes determinísticos). Validação total de campos.
//   • A idempotency key é DERIVADA, nunca recebida do caller — mesma intenção
//     => mesma key (buildIdempotencyKey, reuso do provider B.1).
//   • NUNCA inclui segredo/PII/payload do cliente; só ids lógicos do Domínio A.
//   • NUNCA chama Stripe nem prepara escrita (isto é só o objeto de intenção).
//   • Domínio A apenas. NUNCA referencia o Domínio B.

import { buildIdempotencyKey } from "./stripeProvider.ts";

// ---------------------------------------------------------------------------
// Tipos
// ---------------------------------------------------------------------------

export type StripeProvisioningOperationType = "create_customer" | "create_subscription";

/** actionType esperado por operação (casa com approval_requests.action_type). */
export const STRIPE_PROVISION_CUSTOMER_ACTION = "billing.stripe.customer.provision";
export const STRIPE_PROVISION_SUBSCRIPTION_ACTION = "billing.stripe.subscription.provision";

export const STRIPE_PROVISION_ACTION_BY_OPERATION: Readonly<
  Record<StripeProvisioningOperationType, string>
> = Object.freeze({
  create_customer: STRIPE_PROVISION_CUSTOMER_ACTION,
  create_subscription: STRIPE_PROVISION_SUBSCRIPTION_ACTION,
});

/**
 * Resolve o actionType esperado para uma operação. Fonte única para o resolver
 * e para a montagem de aprovações (testes/seed) — nunca hardcode disperso.
 */
export const expectedActionType = (operationType: StripeProvisioningOperationType): string =>
  STRIPE_PROVISION_ACTION_BY_OPERATION[operationType];

/**
 * Comando de provisionamento SANITIZADO. Todos os campos são ids lógicos ou
 * metadados de rastreabilidade — NUNCA segredo/PII/payload.
 */
export interface StripeSandboxProvisioningCommand {
  readonly operationType: StripeProvisioningOperationType;
  readonly billingAccountId: string;
  /** Apenas para create_subscription. */
  readonly subscriptionId?: string;
  /** Apenas para create_subscription. */
  readonly planCode?: string;
  readonly provider: "stripe";
  readonly environment: "sandbox";
  readonly approvalRequestId: string;
  readonly requestedBy: string;
  /** Derivada (buildIdempotencyKey). Nunca recebida do caller. */
  readonly deterministicIdempotencyKey: string;
  readonly correlationId: string;
  readonly runId: string;
  readonly timestamp: string;
}

// ---------------------------------------------------------------------------
// Erros tipados / sanitizados
// ---------------------------------------------------------------------------

export type CommandValidationErrorCode =
  | "BILLING_ACCOUNT_REQUIRED"
  | "SUBSCRIPTION_ID_REQUIRED"
  | "PLAN_CODE_REQUIRED"
  | "APPROVAL_REQUEST_ID_REQUIRED"
  | "REQUESTED_BY_REQUIRED"
  | "CORRELATION_ID_REQUIRED"
  | "RUN_ID_REQUIRED"
  | "TIMESTAMP_REQUIRED";

/** Campo de comando inválido. Mensagem estável e SANITIZADA (sem PII/segredo). */
export class CommandValidationError extends Error {
  readonly code: CommandValidationErrorCode;
  constructor(code: CommandValidationErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.code = code;
    this.name = "CommandValidationError";
  }
}

// ---------------------------------------------------------------------------
// Helpers (puros)
// ---------------------------------------------------------------------------

/** Mantém apenas ids lógicos seguros (sem PII/segredo); nunca lança. */
const sanitizeLogicalId = (value: unknown): string =>
  String(value ?? "")
    .replace(/[^A-Za-z0-9_.:-]/g, "")
    .slice(0, 255);

const sanitizePlanCode = (value: unknown): string =>
  String(value ?? "")
    .trim()
    .replace(/[^A-Za-z0-9_.:-]/g, "")
    .slice(0, 120);

const requireField = (
  value: string,
  code: CommandValidationErrorCode,
  message: string,
): string => {
  if (!value) throw new CommandValidationError(code, message);
  return value;
};

// ---------------------------------------------------------------------------
// Entradas dos builders (timestamp/correlation/run injetáveis)
// ---------------------------------------------------------------------------

export interface BuildCustomerCommandInput {
  readonly billingAccountId: string;
  readonly approvalRequestId: string;
  readonly requestedBy: string;
  readonly correlationId: string;
  readonly runId: string;
  readonly timestamp: string;
}

export interface BuildSubscriptionCommandInput {
  readonly billingAccountId: string;
  readonly subscriptionId: string;
  readonly planCode: string;
  readonly approvalRequestId: string;
  readonly requestedBy: string;
  readonly correlationId: string;
  readonly runId: string;
  readonly timestamp: string;
}

// ---------------------------------------------------------------------------
// Builders puros
// ---------------------------------------------------------------------------

const validateCommon = (input: {
  approvalRequestId: string;
  requestedBy: string;
  correlationId: string;
  runId: string;
  timestamp: string;
}) => {
  const approvalRequestId = requireField(
    sanitizeLogicalId(input.approvalRequestId),
    "APPROVAL_REQUEST_ID_REQUIRED",
    "approvalRequestId is required",
  );
  const requestedBy = requireField(
    sanitizeLogicalId(input.requestedBy),
    "REQUESTED_BY_REQUIRED",
    "requestedBy is required",
  );
  const correlationId = requireField(
    sanitizeLogicalId(input.correlationId),
    "CORRELATION_ID_REQUIRED",
    "correlationId is required",
  );
  const runId = requireField(sanitizeLogicalId(input.runId), "RUN_ID_REQUIRED", "runId is required");
  const timestamp = requireField(
    String(input.timestamp ?? "").trim(),
    "TIMESTAMP_REQUIRED",
    "timestamp is required",
  );
  return { approvalRequestId, requestedBy, correlationId, runId, timestamp };
};

/**
 * Constrói o comando de create_customer. A idempotency key é DERIVADA do
 * billingAccountId (mesma intenção => mesma key). Puro e determinístico.
 */
export const buildCustomerCommand = (
  input: BuildCustomerCommandInput,
): StripeSandboxProvisioningCommand => {
  const billingAccountId = requireField(
    sanitizeLogicalId(input.billingAccountId),
    "BILLING_ACCOUNT_REQUIRED",
    "billingAccountId is required",
  );
  const common = validateCommon(input);
  return Object.freeze({
    operationType: "create_customer",
    billingAccountId,
    provider: "stripe",
    environment: "sandbox",
    deterministicIdempotencyKey: buildIdempotencyKey("create_customer", billingAccountId),
    ...common,
  });
};

/**
 * Constrói o comando de create_subscription. A idempotency key é DERIVADA do
 * subscriptionId. Exige subscriptionId + planCode. Puro e determinístico.
 */
export const buildSubscriptionCommand = (
  input: BuildSubscriptionCommandInput,
): StripeSandboxProvisioningCommand => {
  const billingAccountId = requireField(
    sanitizeLogicalId(input.billingAccountId),
    "BILLING_ACCOUNT_REQUIRED",
    "billingAccountId is required",
  );
  const subscriptionId = requireField(
    sanitizeLogicalId(input.subscriptionId),
    "SUBSCRIPTION_ID_REQUIRED",
    "subscriptionId is required",
  );
  const planCode = requireField(
    sanitizePlanCode(input.planCode),
    "PLAN_CODE_REQUIRED",
    "planCode is required",
  );
  const common = validateCommon(input);
  return Object.freeze({
    operationType: "create_subscription",
    billingAccountId,
    subscriptionId,
    planCode,
    provider: "stripe",
    environment: "sandbox",
    deterministicIdempotencyKey: buildIdempotencyKey("create_subscription", subscriptionId),
    ...common,
  });
};

export { buildIdempotencyKey };
