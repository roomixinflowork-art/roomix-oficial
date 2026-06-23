// Roomix Agent LLM — live verification (server-side only).
//
// Calls the official LLM facade (createLLMProvider().generate) with a short
// SYNTHETIC prompt — no PII, no reservation/guest/card/secret, no operational
// payload. Returns provider/model/status/latency/fallback + a SAFE error.
// NEVER returns the API key, headers, private base URL, full prompt or raw
// response. When no real provider is configured, it reports the deterministic
// fallback honestly — it does not simulate connectivity.

import { createLLMProvider, resolveLLMConfiguration } from "./index.ts";
import { ROOMIX_AGENT_REGISTRY } from "../agentRegistry.ts";
import type { AgentChatContext, AgentLlmInput } from "../types.ts";

export type LlmVerifyResult = {
  provider: string;
  model: string;
  configured: boolean;
  willCallUpstream: boolean;
  ok: boolean;
  mode: "real_call" | "fallback";
  fallbackActive: boolean;
  latencyMs: number;
  errorSafe: string | null;
  checkedAt: string;
};

const safeError = (e: unknown): string =>
  (e instanceof Error ? e.message : String(e))
    .replace(/(key|token|secret|password|authorization|bearer)[^,\s]*/gi, "[redacted]")
    .slice(0, 200);

export const verifyLlm = async (): Promise<LlmVerifyResult> => {
  const cfg = resolveLLMConfiguration();
  const provider = createLLMProvider();
  const input: AgentLlmInput = {
    agent: ROOMIX_AGENT_REGISTRY.roomix_system_mapper,
    message: "Verificação de saúde do agente: responda apenas OK.",
    context: {
      route: "/",
      userRole: "SUPER_ADMIN_ROOMIX",
      language: "pt-BR",
      readOnly: true,
    } as AgentChatContext,
    toolResults: [],
  };

  const start = Date.now();
  let errorSafe: string | null = null;
  try {
    await provider.generate(input);
  } catch (e) {
    errorSafe = safeError(e);
  }
  const latencyMs = Date.now() - start;

  return {
    provider: cfg.activeProvider,
    model: cfg.model,
    configured: cfg.configured,
    willCallUpstream: cfg.willCallUpstream,
    ok: errorSafe === null,
    mode: cfg.willCallUpstream ? "real_call" : "fallback",
    fallbackActive: !cfg.willCallUpstream,
    latencyMs,
    errorSafe,
    checkedAt: new Date().toISOString(),
  };
};
