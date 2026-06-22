// Roomix Agent Foundation — single official LLM abstraction.
//
// This is the ONE place the rest of the system should depend on for LLM
// behaviour. It is a thin, safe FACADE over the existing implementations
// (providers.ts = real OpenAI chat adapter; llmProvider.ts = run-check
// public config) plus the missing pieces the foundation needs:
//   • LLMProvider               — the official provider interface.
//   • LLMProviderFactory         — createLLMProvider(): real or disabled.
//   • LLMConfiguration           — single, secret-free config resolver.
//   • LLMExecutionResult         — typed generate() result.
//   • DisabledLLMProvider        — safe no-op (no upstream call, ever).
//   • DeterministicTestLLMProvider — network-free provider for tests.
//
// SECURITY / SAFETY CONTRACT
//   • Works with NO API key: when no real provider is configured the
//     factory returns a DisabledLLMProvider whose generate() returns null,
//     so the orchestrator falls back to deterministic blocks. No external
//     call is ever made and no key is required for build/test/local run.
//   • API keys are read only inside providers.ts (server-side) and never
//     surfaced here, in logs, in the public config, or to the frontend.
//   • Existing modules (providers.ts, llmProvider.ts) keep their consumers
//     working; they are now the implementation behind this facade and are
//     marked @deprecated for direct import in favour of this module.

import {
  createAgentLlmProvider,
  createOpenAIProvider,
  getAgentLlmProviderStatus,
} from "../providers.ts";
import type {
  AgentChatResponse,
  AgentLlmInput,
  AgentLlmProvider,
  AgentLlmProviderCode,
  AgentLlmProviderStatus,
} from "../types.ts";

// ---- Official types -------------------------------------------------------

/** The official LLM provider interface (alias of the historical shape). */
export type LLMProvider = AgentLlmProvider;
export type LLMProviderCode = AgentLlmProviderCode;
export type LLMProviderStatus = AgentLlmProviderStatus;
export type LLMInput = AgentLlmInput;
/** What a provider's generate() resolves to. */
export type LLMExecutionResult = Partial<AgentChatResponse> | null;

export type LLMConfiguration = {
  requestedProvider: LLMProviderCode;
  /** Provider that will actually serve the request ("mock" when not callable). */
  activeProvider: LLMProviderCode;
  model: string;
  /** A real upstream provider is configured (key present + implemented). */
  configured: boolean;
  /** Whether a real upstream call will be made. False ⇒ deterministic fallback. */
  willCallUpstream: boolean;
  timeoutMs: number;
  reason?: string;
};

/** Public, secret-free view safe to return to the frontend/Console. */
export type PublicLLMConfiguration = {
  configured: boolean;
  willCallUpstream: boolean;
  provider: LLMProviderCode;
  model: string;
};

const DEFAULT_TIMEOUT_MS = 12_000;

const readTimeoutMs = (): number => {
  const raw = Number(process.env.ROOMIX_AGENT_LLM_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_TIMEOUT_MS;
};

/**
 * Single source of truth for LLM configuration. Derived from the existing
 * provider status resolver; never includes the API key.
 */
export const resolveLLMConfiguration = (): LLMConfiguration => {
  const status = getAgentLlmProviderStatus();
  const willCallUpstream = status.provider === "openai" && status.status === "configured";
  return {
    requestedProvider: status.requestedProvider,
    activeProvider: status.provider,
    model: status.model || "local-rules",
    configured: willCallUpstream,
    willCallUpstream,
    timeoutMs: readTimeoutMs(),
    reason: status.reason,
  };
};

export const getPublicLLMConfiguration = (): PublicLLMConfiguration => {
  const cfg = resolveLLMConfiguration();
  return {
    configured: cfg.configured,
    willCallUpstream: cfg.willCallUpstream,
    provider: cfg.activeProvider,
    model: cfg.model,
  };
};

// ---- Providers ------------------------------------------------------------

/** Safe no-op provider: never calls upstream; forces deterministic fallback. */
export const createDisabledLLMProvider = (reason = "llm_disabled"): LLMProvider => ({
  provider: "mock",
  metadata: {
    provider: "mock",
    requestedProvider: "mock",
    model: "local-rules",
    status: "fallback",
    reason,
  },
  async generate(): Promise<LLMExecutionResult> {
    return null;
  },
});

/** Backwards-friendly named export. */
export const DisabledLLMProvider: LLMProvider = createDisabledLLMProvider();

export type DeterministicTestMode = "ok" | "error" | "invalid";

/**
 * Network-free provider for tests. Never touches any upstream API.
 *   • "ok"      → returns a fixed, valid structured response.
 *   • "error"   → throws (exercises the orchestrator's safe fallback).
 *   • "invalid" → returns null (exercises the deterministic fallback).
 */
export const createDeterministicTestLLMProvider = (
  opts: { mode?: DeterministicTestMode } = {},
): LLMProvider => {
  const mode = opts.mode || "ok";
  return {
    provider: "mock",
    metadata: {
      provider: "mock",
      requestedProvider: "mock",
      model: "deterministic-test",
      status: "fallback",
      reason: `deterministic_test_${mode}`,
    },
    async generate(input: LLMInput): Promise<LLMExecutionResult> {
      if (mode === "error") throw new Error("DETERMINISTIC_TEST_PROVIDER_ERROR");
      if (mode === "invalid") return null;
      return {
        status: "ok",
        title: `Teste determinístico — ${input.agent.code}`,
        summary: "Resposta determinística de teste (sem chamada externa).",
        blocks: [
          {
            type: "status",
            kind: "status",
            title: "Status",
            items: ["Provider de teste determinístico ativo."],
            severity: "info",
          },
        ],
      };
    },
  };
};

// ---- Official factory -----------------------------------------------------

/**
 * The official LLM factory. Returns the real provider when one is
 * configured (currently OpenAI), otherwise a DisabledLLMProvider. Safe to
 * call with no API key (returns the disabled provider).
 */
export const createLLMProvider = (): LLMProvider => createAgentLlmProvider();

/** Object form for callers that prefer a factory handle. */
export const LLMProviderFactory = {
  create: createLLMProvider,
  disabled: createDisabledLLMProvider,
  deterministicTest: createDeterministicTestLLMProvider,
  /** Direct handle to the OpenAI adapter (null when no key). */
  openai: createOpenAIProvider,
  configuration: resolveLLMConfiguration,
  publicConfiguration: getPublicLLMConfiguration,
} as const;
