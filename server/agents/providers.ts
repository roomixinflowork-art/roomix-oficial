import type {
  AgentChatResponse,
  AgentLlmInput,
  AgentLlmProviderCode,
  AgentLlmProvider,
  AgentLlmProviderStatus,
  AgentResponseBlock,
} from "./types.ts";
import { buildSafeLlmInput } from "./safety.ts";
import {
  describeScreenContext,
  getRoomixFeatureKnowledge,
  getRoomixGuidePersona,
  looksLikeGuideQuestion,
} from "./roomixKnowledge.ts";

// --- Configurable upstream (gated; default behavior is unchanged) ---------
// Base URL for the OpenAI-compatible API. Defaults to OpenAI. For NVIDIA NIM
// set ROOMIX_AGENT_LLM_BASE_URL=https://integrate.api.nvidia.com/v1 and
// ROOMIX_AGENT_LLM_API_STYLE=chat.
const LLM_BASE_URL = (
  process.env.ROOMIX_AGENT_LLM_BASE_URL ||
  process.env.OPENAI_BASE_URL ||
  "https://api.openai.com/v1"
).replace(/\/+$/, "");

// API surface to call:
//   "responses" (default) -> OpenAI Responses API (/v1/responses)
//   "chat"                 -> OpenAI-compatible Chat Completions (/v1/chat/completions)
//                             required by NVIDIA NIM and most other vendors.
const LLM_API_STYLE = (process.env.ROOMIX_AGENT_LLM_API_STYLE || "responses")
  .trim()
  .toLowerCase() === "chat"
  ? "chat"
  : "responses";

// Default-style endpoint is OpenAI's hardcoded Responses URL (preserves the
// exact pre-existing behavior). The chat style derives from LLM_BASE_URL.
const OPENAI_RESPONSES_URL = "https://api.openai.com/v1/responses";
const LLM_CHAT_COMPLETIONS_URL = `${LLM_BASE_URL}/chat/completions`;

// Master fail-closed gate. Upstream is only ever contacted when this is
// exactly "true". Otherwise we behave exactly as today (deterministic blocks).
const LLM_ENABLED =
  String(process.env.ROOMIX_AGENT_LLM_ENABLED || "").trim().toLowerCase() === "true";

// Upstream timeout: a slow/hanging vendor call must abort and fall back to the
// deterministic blocks instead of holding the serverless function until its
// platform maxDuration (which surfaces to the client as a 504). Default 30s.
const LLM_TIMEOUT_MS = Number(process.env.ROOMIX_AGENT_LLM_TIMEOUT_MS || 30000);

// Bounds the WHOLE upstream call — request, headers AND the body read
// (response.json()) — under one AbortController. A vendor that returns headers
// fast but streams the body slowly (NVIDIA NIM under load) would otherwise hang
// past the abort and hold the function until its platform maxDuration (a 504).
// On timeout the fetch is aborted so the event loop drains and the caller falls
// back to the deterministic blocks.
const fetchJsonWithTimeout = async (
  url: string,
  options: RequestInit,
  timeoutMs: number,
): Promise<{ ok: boolean; status: number; payload: any }> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    if (!response.ok) return { ok: false, status: response.status, payload: null };
    const payload = await response.json();
    return { ok: true, status: response.status, payload };
  } finally {
    clearTimeout(timer);
  }
};

// API key resolution shared by the OpenAI/NVIDIA-compatible path.
const resolveLlmApiKey = () =>
  process.env.ROOMIX_AGENT_LLM_API_KEY ||
  process.env.NVIDIA_API_KEY ||
  process.env.OPENAI_API_KEY ||
  process.env.ROOMIX_OPENAI_API_KEY;

// Model resolution. Honors a generic override first, then the legacy vars.
const resolveLlmModel = () =>
  process.env.ROOMIX_AGENT_LLM_MODEL ||
  process.env.OPENAI_MODEL ||
  process.env.ROOMIX_OPENAI_MODEL ||
  "gpt-4o-mini";

const normalizeProviderCode = (value: string | undefined): AgentLlmProviderCode => {
  const normalized = String(value || "openai").trim().toLowerCase();
  if (normalized === "claude") return "anthropic";
  if (["openai", "anthropic", "gemini", "minimax", "mock"].includes(normalized)) {
    return normalized as AgentLlmProviderCode;
  }
  return "mock";
};

const providerModelFor = (provider: AgentLlmProviderCode) => {
  if (provider === "openai") return process.env.ROOMIX_AGENT_LLM_MODEL || process.env.OPENAI_MODEL || process.env.ROOMIX_OPENAI_MODEL || "gpt-4o-mini";
  if (provider === "anthropic") return process.env.ANTHROPIC_MODEL || process.env.ROOMIX_ANTHROPIC_MODEL || "claude-3-5-haiku-latest";
  if (provider === "gemini") return process.env.GEMINI_MODEL || process.env.ROOMIX_GEMINI_MODEL || "gemini-1.5-flash";
  if (provider === "minimax") return process.env.MINIMAX_MODEL || process.env.ROOMIX_MINIMAX_MODEL || "minimax-text-01";
  return "local-rules";
};

const providerKeyFor = (provider: AgentLlmProviderCode) => {
  if (provider === "openai")
    return (
      process.env.ROOMIX_AGENT_LLM_API_KEY ||
      process.env.NVIDIA_API_KEY ||
      process.env.OPENAI_API_KEY ||
      process.env.ROOMIX_OPENAI_API_KEY
    );
  if (provider === "anthropic") return process.env.ANTHROPIC_API_KEY || process.env.ROOMIX_ANTHROPIC_API_KEY;
  if (provider === "gemini") return process.env.GEMINI_API_KEY || process.env.ROOMIX_GEMINI_API_KEY;
  if (provider === "minimax") return process.env.MINIMAX_API_KEY || process.env.ROOMIX_MINIMAX_API_KEY;
  return undefined;
};

const mockMetadata = (
  requestedProvider: AgentLlmProviderCode,
  reason: string,
): AgentLlmProviderStatus => ({
  provider: "mock",
  requestedProvider,
  model: "local-rules",
  status: requestedProvider === "mock" ? "fallback" : providerKeyFor(requestedProvider) ? "fallback" : "missing_key",
  reason,
});

export const getAgentLlmProviderStatus = (): AgentLlmProviderStatus => {
  const requestedProvider = normalizeProviderCode(process.env.ROOMIX_AGENT_LLM_PROVIDER);
  if (requestedProvider === "mock") {
    return mockMetadata("mock", "mock_selected");
  }
  const key = providerKeyFor(requestedProvider);
  if (!key) {
    return mockMetadata(requestedProvider, "provider_key_missing");
  }
  if (requestedProvider !== "openai") {
    return mockMetadata(requestedProvider, "provider_not_implemented_yet");
  }
  // FAIL-CLOSED GATE: key is present but real calls are not enabled yet.
  // Report mock/disabled so the diagnostic is honest and behavior is unchanged.
  if (!LLM_ENABLED) {
    return mockMetadata(requestedProvider, "llm_disabled");
  }
  return {
    provider: "openai",
    requestedProvider,
    model: providerModelFor("openai"),
    status: "configured",
  };
};

const extractOutputText = (payload: any): string => {
  if (typeof payload?.output_text === "string") return payload.output_text;
  const output = Array.isArray(payload?.output) ? payload.output : [];
  const texts: string[] = [];
  for (const item of output) {
    const content = Array.isArray(item?.content) ? item.content : [];
    for (const part of content) {
      if (typeof part?.text === "string") texts.push(part.text);
      if (typeof part?.output_text === "string") texts.push(part.output_text);
    }
  }
  return texts.join("\n").trim();
};

// Chat Completions extractor. Reasoning models (e.g. NVIDIA NIM kimi/deepseek)
// may put the answer in message.content, or leave content empty and emit a
// vendor-specific message.reasoning_content. We also strip any <think>...</think>
// chain-of-thought wrapper so the downstream tryParseJson sees clean JSON.
const stripThinkTags = (text: string) =>
  text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();

const extractChatContent = (payload: any): string => {
  const message = payload?.choices?.[0]?.message;
  if (!message || typeof message !== "object") return "";
  const content =
    typeof message.content === "string" && message.content.trim()
      ? message.content
      : typeof message.reasoning_content === "string"
        ? message.reasoning_content
        : "";
  return stripThinkTags(String(content));
};

const tryParseJson = (text: string) => {
  if (!text) return null;
  const direct = (() => {
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  })();
  if (direct) return direct;
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    return JSON.parse(match[0]);
  } catch {
    return null;
  }
};

const normalizeBlocks = (value: unknown): AgentResponseBlock[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  return value
    .map((block): AgentResponseBlock | null => {
      if (!block || typeof block !== "object") return null;
      const record = block as Record<string, unknown>;
      const type = String(record.type || record.kind || "analysis") as AgentResponseBlock["type"];
      const items = Array.isArray(record.items)
        ? record.items.map((item) => String(item)).filter(Boolean)
        : undefined;
      return {
        type,
        kind: type,
        title: String(record.title || "Analise"),
        content: typeof record.content === "string" ? record.content : undefined,
        text: typeof record.text === "string" ? record.text : undefined,
        items,
        severity:
          record.severity === "success" ||
          record.severity === "warning" ||
          record.severity === "danger"
            ? record.severity
            : "info",
      };
    })
    .filter((block): block is AgentResponseBlock => Boolean(block));
};

// Builds the SYSTEM instructions. For the GUIDE agent (and any how-to/explain
// question) we compose a system-aware guide: the per-agent persona + a guide
// persona + a compact Roomix product-knowledge layer + the current-screen
// description. The safe context/tool data stays in the user role and the JSON
// response contract is preserved verbatim so the widget's parser is unaffected.
const buildOpenAIInstructions = (input?: AgentLlmInput) => {
  const language = input?.context?.language;
  const isGuideAgent = input?.agent?.code === "roomix_guide";
  const isGuideQuestion = input ? looksLikeGuideQuestion(input.message) : false;
  const useGuide = isGuideAgent || isGuideQuestion;
  const screenLine = input
    ? describeScreenContext(language, input.context.view, input.context.route)
    : null;

  const lines: string[] = [
    "Voce e o Roomix Agent: um assistente que conhece o sistema Roomix e ajuda o usuario a USAR e ENTENDER seus recursos. Retorne somente JSON valido.",
  ];

  // Per-agent persona (from the registry) so each agent keeps its job.
  if (input?.agent?.systemInstructions) {
    lines.push(input.agent.systemInstructions);
  }

  if (useGuide) {
    // Guide persona + compact product knowledge so the LLM can explain features
    // and give a clear step-by-step, grounded in what Roomix actually does.
    lines.push(getRoomixGuidePersona(language));
    lines.push(getRoomixFeatureKnowledge(language));
  }

  // Ground answers in where the user is, when we recognize the screen.
  if (screenLine) {
    lines.push(screenLine);
    lines.push(
      "Quando fizer sentido, conecte a resposta a esta tela e ao que o usuario pode fazer aqui.",
    );
  }

  lines.push(
    "A fase atual e read-only: explique COMO fazer, mas nunca afirme que executou ou alterou algo.",
    "Use apenas o contexto e os resultados de tools fornecidos; quando houver resultados de tools, baseie o diagnostico neles.",
    "Responda no idioma do usuario (campo context.language).",
    "Nao inclua secrets, tokens, documentos brutos, emails ou telefones.",
  );

  if (useGuide) {
    lines.push(
      "Esta e uma pergunta de uso/como-fazer: priorize uma explicacao clara e um passo a passo nos blocos recommendations, usando analysis/status para o contexto. Se nao souber, diga com franqueza.",
    );
  }

  lines.push(
    "Formato obrigatorio: {\"status\":\"ok|warning|error\",\"title\":\"...\",\"summary\":\"...\",\"blocks\":[{\"type\":\"status|analysis|good_points|pending_items|risks|recommendations|next_best_step|suggested_actions\",\"title\":\"...\",\"content\":\"...\",\"items\":[\"...\"]}]}",
    "Para roomix_property_ops_analyst, use blocos curtos: Situacao geral, Pontos bons, Pendencias, Riscos, Recomendacoes e Proximo melhor passo.",
  );

  return lines.join("\n");
};

const buildProviderResponse = (parsed: any): Partial<AgentChatResponse> | null => {
  if (!parsed || typeof parsed !== "object") return null;
  return {
    status:
      parsed.status === "error" || parsed.status === "warning"
        ? parsed.status
        : "ok",
    title: typeof parsed.title === "string" ? parsed.title : undefined,
    summary: typeof parsed.summary === "string" ? parsed.summary : undefined,
    blocks: normalizeBlocks(parsed.blocks),
  } satisfies Partial<AgentChatResponse>;
};

export const createOpenAIProvider = (): AgentLlmProvider | null => {
  // FAIL-CLOSED GATE: never contact upstream unless explicitly enabled.
  if (!LLM_ENABLED) return null;
  const apiKey = resolveLlmApiKey();
  if (!apiKey) return null;
  const model = resolveLlmModel();

  return {
    provider: "openai",
    metadata: {
      provider: "openai",
      requestedProvider: "openai",
      model,
      status: "configured",
    },
    async generate(input) {
      // --- Chat Completions style (OpenAI-compatible, e.g. NVIDIA NIM) ------
      if (LLM_API_STYLE === "chat") {
        const { ok, status, payload } = await fetchJsonWithTimeout(
          LLM_CHAT_COMPLETIONS_URL,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${apiKey}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              model,
              messages: [
                { role: "system", content: buildOpenAIInstructions(input) },
                { role: "user", content: JSON.stringify(buildSafeLlmInput(input)) },
              ],
              max_tokens: Number(process.env.ROOMIX_AGENT_LLM_MAX_OUTPUT_TOKENS || 900),
              response_format: { type: "json_object" },
            }),
          },
          LLM_TIMEOUT_MS,
        );

        if (!ok) {
          throw new Error(`LLM_PROVIDER_${status}`);
        }

        const parsed = tryParseJson(extractChatContent(payload));
        return buildProviderResponse(parsed);
      }

      // --- Responses style (default; preserves exact pre-existing behavior) -
      const { ok, status, payload } = await fetchJsonWithTimeout(
        OPENAI_RESPONSES_URL,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model,
            instructions: buildOpenAIInstructions(input),
            input: JSON.stringify(buildSafeLlmInput(input)),
            max_output_tokens: Number(process.env.ROOMIX_AGENT_LLM_MAX_OUTPUT_TOKENS || 900),
            store: false,
          }),
        },
        LLM_TIMEOUT_MS,
      );

      if (!ok) {
        throw new Error(`OPENAI_PROVIDER_${status}`);
      }

      const parsed = tryParseJson(extractOutputText(payload));
      return buildProviderResponse(parsed);
    },
  };
};

export const createAgentLlmProvider = (): AgentLlmProvider => {
  const metadata = getAgentLlmProviderStatus();
  if (metadata.provider === "openai") {
    return (
      createOpenAIProvider() || {
        provider: "mock",
        // Distinguish the gate being off (key present, not enabled) from a
        // genuinely missing key. Either way generate() returns null →
        // deterministic blocks, so live behavior is unchanged.
        metadata: mockMetadata(
          metadata.requestedProvider,
          !LLM_ENABLED && resolveLlmApiKey() ? "llm_disabled" : "provider_key_missing",
        ),
        async generate() {
          return null;
        },
      }
    );
  }
  if (metadata.provider === "mock") {
    return {
      provider: "mock",
      metadata,
      async generate() {
        return null;
      },
    };
  }
  return {
    provider: "mock",
    metadata: mockMetadata(metadata.requestedProvider, "provider_fallback"),
    async generate() {
      return null;
    },
  };
};
