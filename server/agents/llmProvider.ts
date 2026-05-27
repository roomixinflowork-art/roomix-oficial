// Roomix Platform Console — LLM provider adapter (server-side only).
//
// SECURITY CONTRACT
// =================
//   • API keys live ONLY in server-side env vars. They are read here
//     and never exposed to the response body, the client, the audit
//     log payload, or any error message.
//   • The frontend never sees the key — it only sees the boolean
//     `isLlmConfigured()` result and the public model/provider id.
//   • If no env var is configured, `runAgentReasoning()` returns a
//     deterministic, non-fabricating fallback ("mode: no-llm"). The
//     agent never pretends to have intelligence it doesn't have.
//   • Even when configured, this stub does NOT call the upstream API
//     yet — it returns "mode: llm-ready-not-called" so we never burn
//     tokens before the operator explicitly enables real calls in
//     production. The shape stays identical for both modes so the UI
//     contract is stable.
//
// ENV VARS
// ========
//   ROOMIX_AGENT_LLM_PROVIDER   "anthropic" (default) | "openai"
//   ROOMIX_AGENT_LLM_MODEL      e.g. "claude-opus-4-20250514"
//   ANTHROPIC_API_KEY           secret — only read here
//   OPENAI_API_KEY              secret — only read here
//   ROOMIX_AGENT_LLM_ENABLED    "true" → make real upstream calls
//                               anything else → stay in stub mode
//
// Any of these missing → agent runs in "context-only" mode and the
// run-check endpoint reports `llmConfigured: false`.

export type LlmProvider = "anthropic" | "openai";

export interface PublicLlmConfig {
  /** Whether at least one API key is set in the environment. */
  configured: boolean;
  /** Whether the operator explicitly enabled real upstream calls. */
  enabled: boolean;
  /** Public provider id — never includes the key. */
  provider: LlmProvider | null;
  /** Public model id — never includes the key. */
  model: string | null;
}

const DEFAULT_MODEL_BY_PROVIDER: Record<LlmProvider, string> = {
  anthropic: "claude-opus-4-20250514",
  openai: "gpt-4o",
};

function readProvider(): LlmProvider {
  const raw = String(process.env.ROOMIX_AGENT_LLM_PROVIDER || "").trim().toLowerCase();
  if (raw === "openai") return "openai";
  return "anthropic";
}

function readKey(provider: LlmProvider): string {
  if (provider === "openai") {
    return String(process.env.OPENAI_API_KEY || "").trim();
  }
  return String(process.env.ANTHROPIC_API_KEY || process.env.CLAUDE_API_KEY || "").trim();
}

export function isLlmConfigured(): boolean {
  const provider = readProvider();
  return readKey(provider).length > 0;
}

export function getPublicLlmConfig(): PublicLlmConfig {
  const provider = readProvider();
  const key = readKey(provider);
  const configured = key.length > 0;
  const enabled =
    configured && String(process.env.ROOMIX_AGENT_LLM_ENABLED || "").trim().toLowerCase() === "true";
  const model =
    (process.env.ROOMIX_AGENT_LLM_MODEL || "").trim() || DEFAULT_MODEL_BY_PROVIDER[provider];
  return {
    configured,
    enabled,
    provider: configured ? provider : null,
    model: configured ? model : null,
  };
}

export type ReasoningMode =
  /** No key set in env → no LLM, deterministic summary from context only. */
  | "no-llm"
  /** Key set but ROOMIX_AGENT_LLM_ENABLED !== "true" → stay safe, don't call. */
  | "llm-ready-not-called"
  /** Future: real upstream call made. Currently unreachable until the
   *  operator explicitly enables and we ship the upstream adapter. */
  | "llm-called";

export interface ReasoningInput {
  agentId: string;
  agentName: string;
  /**
   * Sanitized context payload — must NOT contain secrets, raw cookies,
   * tokens, password hashes, full bodies, or anything beyond audited
   * metadata. Callers in server.ts strip sensitive fields first.
   */
  context: Record<string, unknown>;
}

export interface ReasoningOutput {
  mode: ReasoningMode;
  summary: string;
  risk: "low" | "medium" | "high";
  recommendations: string[];
  suggestedActions: Array<{ id: string; label: string; requiresApproval: boolean }>;
  requiresApproval: boolean;
  evidenceRefs: string[];
  /** Truthy ONLY when the upstream provider was actually called. */
  llmRoundtripMs?: number;
}

/**
 * Run a reasoning pass over a sanitized context.
 *
 * Stub behaviour (current):
 *   • Builds a deterministic, evidence-only summary from the context.
 *   • Returns `requiresApproval: true` for ANY context that mentions
 *     OTA / production / payment / FNRH-production / cancel /
 *     real-message — so a future upstream call cannot accidentally
 *     downgrade safety guarantees.
 *   • Never calls an external API in this revision. The hook is in
 *     place; flipping `ROOMIX_AGENT_LLM_ENABLED=true` AND filling the
 *     key WILL let a future adapter make the call when we ship it.
 */
export async function runAgentReasoning(input: ReasoningInput): Promise<ReasoningOutput> {
  const config = getPublicLlmConfig();
  const sensitiveMatch = JSON.stringify(input.context).match(
    /(ota|production|gateway|fnrh-production|cancel|real-message|hmac)/i,
  );
  const requiresApproval = Boolean(sensitiveMatch);

  if (!config.configured) {
    return {
      mode: "no-llm",
      summary: `Agente ${input.agentName} ainda em modo contexto-only — LLM não configurado. Apenas resumo determinístico do estado lido.`,
      risk: requiresApproval ? "high" : "low",
      recommendations: [
        "Configurar ANTHROPIC_API_KEY ou OPENAI_API_KEY no .env do SaaS.",
        "Definir ROOMIX_AGENT_LLM_PROVIDER e ROOMIX_AGENT_LLM_MODEL conforme o provider escolhido.",
        "Ativar ROOMIX_AGENT_LLM_ENABLED=true quando estiver pronto para chamadas reais.",
      ],
      suggestedActions: [],
      requiresApproval,
      evidenceRefs: Object.keys(input.context),
    };
  }

  // Configured but not enabled (operator hasn't flipped the switch).
  if (!config.enabled) {
    return {
      mode: "llm-ready-not-called",
      summary: `Agente ${input.agentName} pronto para usar ${config.provider}/${config.model}. Roundtrip real ainda desativado por segurança (ROOMIX_AGENT_LLM_ENABLED não está "true").`,
      risk: requiresApproval ? "high" : "low",
      recommendations: [
        "Quando estiver pronto, exportar ROOMIX_AGENT_LLM_ENABLED=true e reiniciar o backend.",
        "Toda chamada real será registrada em audit_logs com eventType=agent_run_check.",
      ],
      suggestedActions: [],
      requiresApproval,
      evidenceRefs: Object.keys(input.context),
    };
  }

  // Enabled — placeholder for the real adapter. We deliberately do
  // NOT make the upstream call from this stub. The next sprint adds
  // the Anthropic/OpenAI client behind this same shape.
  return {
    mode: "llm-ready-not-called",
    summary:
      "Adapter LLM não está implementado nesta revisão — não há chamada upstream real. Próxima sprint conecta o cliente Anthropic/OpenAI.",
    risk: requiresApproval ? "high" : "medium",
    recommendations: ["Aguardar próxima sprint para habilitar chamada real do LLM."],
    suggestedActions: [],
    requiresApproval,
    evidenceRefs: Object.keys(input.context),
  };
}
