import type { AgentLlmInput } from "./types.ts";

const SENSITIVE_KEY_PATTERN =
  /(password|passwordhash|hash|secret|token|authorization|cookie|session|credential|webhook|api[_-]?key|access[_-]?key|refresh[_-]?key|private[_-]?key|document|passport|cpf|cnpj|rg|credit|card|pan|cvv|providerpayload|provider_payload|paymenturl|receipturl)/i;

const EMAIL_PATTERN = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE_PATTERN = /(?:\+?\d[\d\s().-]{7,}\d)/g;
const CPF_LIKE_PATTERN = /\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g;

const MAX_DEPTH = 7;
const MAX_ARRAY_ITEMS = 25;
const MAX_STRING_LENGTH = 1200;

export const isSensitiveAgentKey = (key: string) => SENSITIVE_KEY_PATTERN.test(key);

const maskScalar = (value: unknown) => {
  if (typeof value === "boolean" || typeof value === "number") return value;
  return "[REDACTED]";
};

const maskText = (value: string) =>
  value
    .replace(EMAIL_PATTERN, "[EMAIL_REDACTED]")
    .replace(CPF_LIKE_PATTERN, "[DOCUMENT_REDACTED]")
    .replace(PHONE_PATTERN, "[PHONE_REDACTED]")
    .slice(0, MAX_STRING_LENGTH);

export const redactAgentSensitiveData = (value: unknown, depth = 0): unknown => {
  if (depth > MAX_DEPTH) return "[TRUNCATED]";
  if (typeof value === "string") return maskText(value);
  if (value === null || value === undefined) return value;
  if (typeof value !== "object") return value;
  if (Array.isArray(value)) {
    return value.slice(0, MAX_ARRAY_ITEMS).map((item) => redactAgentSensitiveData(item, depth + 1));
  }

  const output: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (isSensitiveAgentKey(key)) {
      output[key] = /^has[A-Z_]/.test(key) ? Boolean(entry) : maskScalar(entry);
      continue;
    }
    output[key] = redactAgentSensitiveData(entry, depth + 1);
  }
  return output;
};

export const buildSafeLlmInput = (input: AgentLlmInput) =>
  redactAgentSensitiveData({
    agent: {
      code: input.agent.code,
      name: input.agent.name,
      instructions: input.agent.systemInstructions,
    },
    message: input.message.slice(0, 2000),
    context: {
      route: input.context.route,
      view: input.context.view,
      userRole: input.context.userRole,
      accountId: input.context.accountId,
      propertyId: input.context.propertyId,
      propertyName: input.context.propertyName,
      selectedEntity: input.context.selectedEntity,
      language: input.context.language,
      readOnly: true,
    },
    toolResults: input.toolResults.map((result) => ({
      toolName: result.toolName,
      status: result.status,
      title: result.title,
      summary: result.summary,
      goodPoints: result.goodPoints.slice(0, 6),
      pendingItems: result.pendingItems.slice(0, 8),
      riskSignals: (result.riskSignals || []).slice(0, 8),
      missingData: (result.missingData || []).slice(0, 8),
      recommendations: result.recommendations.slice(0, 8),
      nextBestStep: result.nextBestStep,
      data: result.data,
    })),
  }) as Record<string, unknown>;
