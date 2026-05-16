import type {
  AgentChatResponse,
  AgentLlmProviderCode,
  AgentLlmProvider,
  AgentLlmProviderStatus,
  AgentResponseBlock,
} from "./types.ts";
import { buildSafeLlmInput } from "./safety.ts";

const OPENAI_RESPONSES_URL = "https://api.openai.com/v1/responses";

const normalizeProviderCode = (value: string | undefined): AgentLlmProviderCode => {
  const normalized = String(value || "openai").trim().toLowerCase();
  if (normalized === "claude") return "anthropic";
  if (["openai", "anthropic", "gemini", "minimax", "mock"].includes(normalized)) {
    return normalized as AgentLlmProviderCode;
  }
  return "mock";
};

const providerModelFor = (provider: AgentLlmProviderCode) => {
  if (provider === "openai") return process.env.OPENAI_MODEL || process.env.ROOMIX_OPENAI_MODEL || "gpt-4o-mini";
  if (provider === "anthropic") return process.env.ANTHROPIC_MODEL || process.env.ROOMIX_ANTHROPIC_MODEL || "claude-3-5-haiku-latest";
  if (provider === "gemini") return process.env.GEMINI_MODEL || process.env.ROOMIX_GEMINI_MODEL || "gemini-1.5-flash";
  if (provider === "minimax") return process.env.MINIMAX_MODEL || process.env.ROOMIX_MINIMAX_MODEL || "minimax-text-01";
  return "local-rules";
};

const providerKeyFor = (provider: AgentLlmProviderCode) => {
  if (provider === "openai") return process.env.OPENAI_API_KEY || process.env.ROOMIX_OPENAI_API_KEY;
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

const buildOpenAIInstructions = () =>
  [
    "Voce e o Roomix Agent backend. Retorne somente JSON valido.",
    "A fase atual e read-only: nao proponha executar alteracoes automaticamente.",
    "Use apenas o contexto e os resultados de tools fornecidos.",
    "Nao inclua secrets, tokens, documentos brutos, emails ou telefones.",
    "Formato obrigatorio: {\"status\":\"ok|warning|error\",\"title\":\"...\",\"summary\":\"...\",\"blocks\":[{\"type\":\"status|analysis|good_points|pending_items|risks|recommendations|next_best_step|suggested_actions\",\"title\":\"...\",\"content\":\"...\",\"items\":[\"...\"]}]}",
    "Para roomix_property_ops_analyst, use blocos curtos: Situacao geral, Pontos bons, Pendencias, Riscos, Recomendacoes e Proximo melhor passo.",
  ].join("\n");

export const createOpenAIProvider = (): AgentLlmProvider | null => {
  const apiKey = process.env.OPENAI_API_KEY || process.env.ROOMIX_OPENAI_API_KEY;
  if (!apiKey) return null;
  const model = process.env.OPENAI_MODEL || process.env.ROOMIX_OPENAI_MODEL || "gpt-4o-mini";

  return {
    provider: "openai",
    metadata: {
      provider: "openai",
      requestedProvider: "openai",
      model,
      status: "configured",
    },
    async generate(input) {
      const response = await fetch(OPENAI_RESPONSES_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model,
          instructions: buildOpenAIInstructions(),
          input: JSON.stringify(buildSafeLlmInput(input)),
          max_output_tokens: Number(process.env.ROOMIX_AGENT_LLM_MAX_OUTPUT_TOKENS || 900),
          store: false,
        }),
      });

      if (!response.ok) {
        throw new Error(`OPENAI_PROVIDER_${response.status}`);
      }

      const payload = await response.json();
      const parsed = tryParseJson(extractOutputText(payload));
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
    },
  };
};

export const createAgentLlmProvider = (): AgentLlmProvider => {
  const metadata = getAgentLlmProviderStatus();
  if (metadata.provider === "openai") {
    return (
      createOpenAIProvider() || {
        provider: "mock",
        metadata: mockMetadata(metadata.requestedProvider, "provider_key_missing"),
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
