import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Clock,
  GripHorizontal,
  Loader2,
  Maximize2,
  Minus,
  Send,
  ShieldCheck,
  X,
} from "lucide-react";
import {
  RoomixAgentsApiError,
  roomixAgentsService,
  type RoomixAgentActionProposal,
  type RoomixAgentActionSuggestion,
  type RoomixAgentChatBlock,
  type RoomixAgentChatContext,
  type RoomixAgentChatResponse,
  type RoomixAgentLlmProviderStatus,
} from "../services/roomixAgentsService";

type Language = "pt-BR" | "en" | "es" | string;

export type RoomixAgentWidgetContext = RoomixAgentChatContext;

type DisplayBlockKind =
  | "status"
  | "analysis"
  | "good_points"
  | "pendencies"
  | "risks"
  | "recommendations"
  | "next_best_step"
  | "suggested_actions";

type DisplayBlock = {
  kind: DisplayBlockKind;
  title: string;
  items: string[];
  severity?: "info" | "success" | "warning" | "danger";
};

type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  text?: string;
  blocks?: DisplayBlock[];
  suggestedPrompts?: string[];
  actionSuggestions?: RoomixAgentActionSuggestion[];
  actionProposals?: RoomixAgentActionProposal[];
  llmProvider?: RoomixAgentLlmProviderStatus;
  createdAt: string;
};

type WidgetPosition = {
  right: number;
  bottom: number;
};

type WidgetUiState = {
  isOpen: boolean;
  isMinimized: boolean;
  position: WidgetPosition;
};

type RoomixAgentWidgetProps = {
  context: RoomixAgentWidgetContext;
  lang?: Language;
  enabled?: boolean;
};

const UI_STORAGE_KEY = "roomix.agentWidget.ui";
const MESSAGES_STORAGE_KEY = "roomix.agentWidget.messages";
const DEFAULT_POSITION: WidgetPosition = { right: 24, bottom: 92 };
const PANEL_WIDTH = 440;
const PANEL_HEIGHT = 720;
const MINIMIZED_HEIGHT = 64;
// Above common Roomix overlays (600-1300), below critical blockers (2000).
const AGENT_WIDGET_LAYER_CLASS = "z-[1600]";

const labelsByLanguage = {
  "pt-BR": {
    title: "Roomix Agent",
    subtitle: "Modo leitura",
    buttonLabel: "Abrir Roomix Agent",
    close: "Fechar",
    minimize: "Minimizar",
    restore: "Maximizar",
    dragHandle: "Mover janela do Roomix Agent",
    placeholder: "Pergunte sobre esta tela ou propriedade",
    send: "Enviar",
    readOnly: "Read-only",
    context: "Contexto",
    route: "Tela",
    property: "Propriedade",
    noProperty: "Sem propriedade selecionada",
    thinking: "Analisando contexto",
    promptSuggestions: "Atalhos",
    localFallback: "IA: fallback local",
    provider: "IA",
    actionProposal: "Acao sugerida",
    viewProposal: "Ver proposta",
    prepare: "Preparar",
    cancel: "Cancelar",
    approvalSoon: "Aprovacao em breve",
    unavailable: "Agente indisponivel",
    unavailableDetail:
      "O endpoint /api/agent/chat ainda nao respondeu para esta sessao.",
    unavailableAction:
      "Tente novamente quando o Agent Orchestrator estiver ativo no backend.",
    welcomeStatus:
      "Estou em modo read-only. Posso analisar e recomendar sem executar acoes.",
    welcomeAnalysis:
      "Vou usar somente o contexto seguro da tela atual e da propriedade selecionada.",
    welcomeAction: "Envie uma pergunta objetiva para receber uma resposta em blocos.",
    blocks: {
      status: "Status",
      analysis: "Analise",
      good_points: "Pontos bons",
      pendencies: "Pendencias",
      risks: "Riscos",
      recommendations: "Recomendacoes",
      next_best_step: "Proximo passo",
      suggested_actions: "Acoes sugeridas",
    },
  },
  en: {
    title: "Roomix Agent",
    subtitle: "Read-only mode",
    buttonLabel: "Open Roomix Agent",
    close: "Close",
    minimize: "Minimize",
    restore: "Maximize",
    dragHandle: "Move Roomix Agent window",
    placeholder: "Ask about this screen or property",
    send: "Send",
    readOnly: "Read-only",
    context: "Context",
    route: "Screen",
    property: "Property",
    noProperty: "No property selected",
    thinking: "Analyzing context",
    promptSuggestions: "Shortcuts",
    localFallback: "AI: local fallback",
    provider: "AI",
    actionProposal: "Suggested action",
    viewProposal: "View proposal",
    prepare: "Prepare",
    cancel: "Cancel",
    approvalSoon: "Approval soon",
    unavailable: "Agent unavailable",
    unavailableDetail:
      "The /api/agent/chat endpoint did not respond for this session.",
    unavailableAction:
      "Try again when the Agent Orchestrator is active on the backend.",
    welcomeStatus:
      "I am in read-only mode. I can analyze and recommend without taking actions.",
    welcomeAnalysis:
      "I will use only the safe context from the current screen and selected property.",
    welcomeAction: "Send a focused question to get a structured answer.",
    blocks: {
      status: "Status",
      analysis: "Analysis",
      good_points: "Good Points",
      pendencies: "Pending Items",
      risks: "Risks",
      recommendations: "Recommendations",
      next_best_step: "Next Step",
      suggested_actions: "Suggested Actions",
    },
  },
  es: {
    title: "Roomix Agent",
    subtitle: "Modo lectura",
    buttonLabel: "Abrir Roomix Agent",
    close: "Cerrar",
    minimize: "Minimizar",
    restore: "Maximizar",
    dragHandle: "Mover ventana de Roomix Agent",
    placeholder: "Pregunta sobre esta pantalla o propiedad",
    send: "Enviar",
    readOnly: "Read-only",
    context: "Contexto",
    route: "Pantalla",
    property: "Propiedad",
    noProperty: "Sin propiedad seleccionada",
    thinking: "Analizando contexto",
    promptSuggestions: "Atajos",
    localFallback: "IA: fallback local",
    provider: "IA",
    actionProposal: "Accion sugerida",
    viewProposal: "Ver propuesta",
    prepare: "Preparar",
    cancel: "Cancelar",
    approvalSoon: "Aprobacion pronto",
    unavailable: "Agente no disponible",
    unavailableDetail:
      "El endpoint /api/agent/chat aun no respondio para esta sesion.",
    unavailableAction:
      "Intenta de nuevo cuando el Agent Orchestrator este activo en el backend.",
    welcomeStatus:
      "Estoy en modo read-only. Puedo analizar y recomendar sin ejecutar acciones.",
    welcomeAnalysis:
      "Usare solo el contexto seguro de la pantalla actual y la propiedad seleccionada.",
    welcomeAction: "Envia una pregunta concreta para recibir una respuesta estructurada.",
    blocks: {
      status: "Status",
      analysis: "Analisis",
      good_points: "Puntos buenos",
      pendencies: "Pendencias",
      risks: "Riesgos",
      recommendations: "Recomendaciones",
      next_best_step: "Proximo paso",
      suggested_actions: "Acciones sugeridas",
    },
  },
} as const;

const getLabels = (lang?: Language) => {
  if (lang === "en") return labelsByLanguage.en;
  if (lang === "es") return labelsByLanguage.es;
  return labelsByLanguage["pt-BR"];
};

const blockOrder: DisplayBlockKind[] = [
  "status",
  "analysis",
  "good_points",
  "pendencies",
  "risks",
  "recommendations",
  "next_best_step",
  "suggested_actions",
];

const aliases: Record<string, DisplayBlockKind> = {
  status: "status",
  state: "status",
  summary: "analysis",
  analysis: "analysis",
  analise: "analysis",
  good_points: "good_points",
  goodPoints: "good_points",
  pontos_bons: "good_points",
  pendencies: "pendencies",
  pending: "pendencies",
  pending_items: "pendencies",
  pendencias: "pendencies",
  blockers: "pendencies",
  risks: "risks",
  risk: "risks",
  risk_signals: "risks",
  riscos: "risks",
  recommendations: "recommendations",
  recomendacoes: "recommendations",
  next_best_step: "next_best_step",
  nextBestStep: "next_best_step",
  next_step: "next_best_step",
  proximo_passo: "next_best_step",
  suggested_actions: "suggested_actions",
  suggestedActions: "suggested_actions",
  actions: "suggested_actions",
  acoes_sugeridas: "suggested_actions",
};

const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), Math.max(min, max));

const createId = (prefix: string) =>
  `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

const readUiState = (): WidgetUiState => {
  if (typeof window === "undefined") {
    return {
      isOpen: false,
      isMinimized: false,
      position: DEFAULT_POSITION,
    };
  }

  try {
    const parsed = JSON.parse(
      window.localStorage.getItem(UI_STORAGE_KEY) || "{}",
    ) as Partial<WidgetUiState>;
    return {
      isOpen: Boolean(parsed.isOpen),
      isMinimized: Boolean(parsed.isMinimized),
      position: {
        right:
          typeof parsed.position?.right === "number"
            ? parsed.position.right
            : DEFAULT_POSITION.right,
        bottom:
          typeof parsed.position?.bottom === "number"
            ? parsed.position.bottom
            : DEFAULT_POSITION.bottom,
      },
    };
  } catch {
    return {
      isOpen: false,
      isMinimized: false,
      position: DEFAULT_POSITION,
    };
  }
};

const readMessages = (): ChatMessage[] => {
  if (typeof window === "undefined") return [];
  try {
    const parsed = JSON.parse(window.sessionStorage.getItem(MESSAGES_STORAGE_KEY) || "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((message) => message && (message.role === "user" || message.role === "assistant"))
      .slice(-60) as ChatMessage[];
  } catch {
    return [];
  }
};

const persistMessages = (messages: ChatMessage[]) => {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(
      MESSAGES_STORAGE_KEY,
      JSON.stringify(messages.slice(-60)),
    );
  } catch {
    // Best-effort UI state only. The backend audit log remains authoritative.
  }
};

const getProviderLabel = (
  provider: RoomixAgentLlmProviderStatus | undefined,
  labels: ReturnType<typeof getLabels>,
) => {
  if (!provider || provider.provider === "mock" || provider.status !== "configured") {
    return labels.localFallback;
  }
  const model = provider.model ? ` / ${provider.model}` : "";
  return `${labels.provider}: ${provider.provider}${model}`;
};

const formatRoute = (context: RoomixAgentWidgetContext) =>
  context.view || context.route || "/";

const safeString = (value: unknown): string => {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return safeString(
      record.text ||
        record.label ||
        record.title ||
        record.action ||
        record.reason ||
        record.message,
    );
  }
  return "";
};

const normalizeItems = (value: unknown): string[] => {
  if (Array.isArray(value)) {
    return value.map(safeString).filter(Boolean);
  }
  const text = safeString(value);
  return text ? [text] : [];
};

const normalizeBlockKind = (value: unknown): DisplayBlockKind | null => {
  const raw = safeString(value).replace(/[\s-]+/g, "_");
  return aliases[raw] || null;
};

const normalizeResponseBlocks = (
  response: RoomixAgentChatResponse,
  labels: ReturnType<typeof getLabels>,
): DisplayBlock[] => {
  const blocks: DisplayBlock[] = [];
  const pushBlock = (
    kind: DisplayBlockKind,
    value: unknown,
    fallbackTitle?: string,
  ) => {
    const record =
      value && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};
    const items = normalizeItems(record.items || record.text || record.content || value);
    if (items.length === 0) return;
    blocks.push({
      kind,
      title: safeString(record.title) || fallbackTitle || labels.blocks[kind],
      items,
      severity: safeString(record.severity) as DisplayBlock["severity"],
    });
  };

  if (Array.isArray(response.blocks)) {
    response.blocks.forEach((block) => {
      const kind = normalizeBlockKind(block.kind || block.type || block.id);
      if (!kind) return;
      pushBlock(kind, block, block.title);
    });
  } else if (response.blocks && typeof response.blocks === "object") {
    Object.entries(response.blocks).forEach(([key, value]) => {
      const kind = normalizeBlockKind(key);
      if (!kind) return;
      pushBlock(kind, value);
    });
  }

  blockOrder.forEach((kind) => {
    const value = (response as Record<string, unknown>)[kind];
    if (value !== undefined) pushBlock(kind, value);
  });

  if (response.status && !blocks.some((block) => block.kind === "status")) {
    pushBlock("status", response.status);
  }

  if (blocks.length === 0) {
    const fallback =
      response.answer ||
      response.message ||
      response.summary ||
      "Sem resposta estruturada retornada pelo agente.";
    pushBlock("analysis", fallback);
  }

  return blockOrder.flatMap((kind) =>
    blocks.filter((block) => block.kind === kind),
  );
};

const getErrorBlocks = (
  error: unknown,
  labels: ReturnType<typeof getLabels>,
): DisplayBlock[] => {
  const code =
    error instanceof RoomixAgentsApiError
      ? error.code || `HTTP_${error.status}`
      : error instanceof Error
        ? error.message
        : "AGENT_CHAT_ERROR";
  return [
    {
      kind: "status",
      title: labels.blocks.status,
      severity: "warning",
      items: [labels.unavailable],
    },
    {
      kind: "pendencies",
      title: labels.blocks.pendencies,
      severity: "warning",
      items: [labels.unavailableDetail, code],
    },
    {
      kind: "suggested_actions",
      title: labels.blocks.suggested_actions,
      items: [labels.unavailableAction],
    },
  ];
};

const getBlockIcon = (kind: DisplayBlockKind, severity?: DisplayBlock["severity"]) => {
  if (severity === "warning" || severity === "danger") return AlertTriangle;
  if (kind === "status") return ShieldCheck;
  if (kind === "pendencies") return Clock;
  if (kind === "recommendations") return CheckCircle2;
  return Bot;
};

const getBlockClassName = (
  kind: DisplayBlockKind,
  severity?: DisplayBlock["severity"],
) => {
  if (severity === "danger") {
    return "border-state-unpaid/25 bg-state-unpaid/10 text-state-unpaid";
  }
  if (severity === "warning" || kind === "pendencies") {
    return "border-state-pending/30 bg-state-pending/10 text-text-main";
  }
  if (severity === "success" || kind === "recommendations" || kind === "good_points") {
    return "border-state-paid/25 bg-state-paid/10 text-text-main";
  }
  if (kind === "status") {
    return "border-text-vibrant/25 bg-text-vibrant/10 text-text-main";
  }
  return "border-border-subtle bg-surface-muted/45 text-text-main";
};

export const RoomixAgentWidget = ({
  context,
  lang = "pt-BR",
  enabled = true,
}: RoomixAgentWidgetProps) => {
  const labels = useMemo(() => getLabels(lang), [lang]);
  const [uiState, setUiState] = useState<WidgetUiState>(readUiState);
  const [input, setInput] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isCompactViewport, setIsCompactViewport] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth < 640 : false,
  );
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
  const messagesRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const dragRef = useRef<{
    startX: number;
    startY: number;
    startRight: number;
    startBottom: number;
  } | null>(null);

  const contextFingerprint = `${context.accountId || ""}|${context.propertyId || ""}|${context.view || ""}|${context.selectedEntity?.type || ""}|${context.selectedEntity?.id || ""}`;

  const welcomeMessage = useMemo<ChatMessage>(
    () => ({
      id: `welcome-${contextFingerprint}`,
      role: "assistant",
      createdAt: new Date().toISOString(),
      blocks: [
        {
          kind: "status",
          title: labels.blocks.status,
          severity: "success",
          items: [labels.welcomeStatus],
        },
        {
          kind: "analysis",
          title: labels.blocks.analysis,
          items: [
            labels.welcomeAnalysis,
            `${labels.route}: ${formatRoute(context)}`,
            context.propertyName
              ? `${labels.property}: ${context.propertyName}`
              : labels.noProperty,
          ],
        },
        {
          kind: "suggested_actions",
          title: labels.blocks.suggested_actions,
          items: [labels.welcomeAction],
        },
      ],
    }),
    [context, contextFingerprint, labels],
  );

  const [messages, setMessages] = useState<ChatMessage[]>(() => {
    const persisted = readMessages();
    return persisted.length > 0 ? persisted : [welcomeMessage];
  });

  const isOpen = uiState.isOpen;
  const isMinimized = uiState.isMinimized;
  const position = uiState.position;

  useEffect(() => {
    if (typeof document === "undefined") return;
    setPortalTarget(document.body);
  }, []);

  const renderInPortal = (node: React.ReactElement) =>
    portalTarget ? createPortal(node, portalTarget) : node;

  const setPosition = useCallback((position: WidgetPosition) => {
    setUiState((current) => ({ ...current, position }));
  }, []);

  const clampPosition = useCallback(
    (next: WidgetPosition) => {
      if (typeof window === "undefined") return next;
      const panelWidth = Math.min(PANEL_WIDTH, window.innerWidth - 24);
      const panelHeight = isMinimized
        ? MINIMIZED_HEIGHT
        : Math.min(PANEL_HEIGHT, window.innerHeight - 96);
      return {
        right: clamp(next.right, 12, window.innerWidth - panelWidth - 12),
        bottom: clamp(next.bottom, 24, window.innerHeight - panelHeight - 12),
      };
    },
    [isMinimized],
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleResize = () => {
      setIsCompactViewport(window.innerWidth < 640);
      setPosition(clampPosition(position));
    };
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, [clampPosition, position, setPosition]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(UI_STORAGE_KEY, JSON.stringify(uiState));
  }, [uiState]);

  useEffect(() => {
    if (messages.length === 0) setMessages([welcomeMessage]);
  }, [messages.length, welcomeMessage]);

  useEffect(() => {
    persistMessages(messages);
  }, [messages]);

  useEffect(() => {
    if (!isOpen || isMinimized) return;
    messagesRef.current?.scrollTo({
      top: messagesRef.current.scrollHeight,
      behavior: "smooth",
    });
  }, [isOpen, isMinimized, isSending, messages]);

  useEffect(() => {
    if (!isOpen || isMinimized) return;
    window.setTimeout(() => inputRef.current?.focus(), 0);
  }, [isOpen, isMinimized]);

  useEffect(() => {
    if (!isDragging) return;

    const handleMove = (event: PointerEvent) => {
      if (!dragRef.current) return;
      const deltaX = event.clientX - dragRef.current.startX;
      const deltaY = event.clientY - dragRef.current.startY;
      setPosition(
        clampPosition({
          right: dragRef.current.startRight - deltaX,
          bottom: dragRef.current.startBottom - deltaY,
        }),
      );
    };

    const handleEnd = () => {
      dragRef.current = null;
      setIsDragging(false);
    };

    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleEnd);
    window.addEventListener("pointercancel", handleEnd);

    return () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleEnd);
      window.removeEventListener("pointercancel", handleEnd);
    };
  }, [clampPosition, isDragging, setPosition]);

  if (!enabled) return null;

  const openWidget = () =>
    setUiState((current) => ({
      ...current,
      isOpen: true,
      isMinimized: false,
    }));

  const closeWidget = () =>
    setUiState((current) => ({
      ...current,
      isOpen: false,
      isMinimized: false,
    }));

  const toggleMinimized = () =>
    setUiState((current) => ({
      ...current,
      isOpen: true,
      isMinimized: !current.isMinimized,
    }));

  const handleDragStart = (event: React.PointerEvent<HTMLElement>) => {
    if (isCompactViewport) return;
    event.preventDefault();
    dragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      startRight: position.right,
      startBottom: position.bottom,
    };
    setIsDragging(true);
  };

  const handleHeaderDragStart = (event: React.PointerEvent<HTMLElement>) => {
    if (isCompactViewport) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest("button, a, input, textarea, select")) return;
    handleDragStart(event);
  };

  const handleDragKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (isCompactViewport) return;
    const step = event.shiftKey ? 48 : 16;
    const next = { ...position };
    if (event.key === "ArrowRight") next.right -= step;
    if (event.key === "ArrowLeft") next.right += step;
    if (event.key === "ArrowUp") next.bottom += step;
    if (event.key === "ArrowDown") next.bottom -= step;
    if (event.key === "Home") {
      next.right = DEFAULT_POSITION.right;
      next.bottom = DEFAULT_POSITION.bottom;
    }
    if (
      ["ArrowRight", "ArrowLeft", "ArrowUp", "ArrowDown", "Home"].includes(
        event.key,
      )
    ) {
      event.preventDefault();
      setPosition(clampPosition(next));
    }
  };

  const sendMessage = async (messageOverride?: string) => {
    const trimmed = (messageOverride ?? input).trim();
    if (!trimmed || isSending) return;

    const userMessage: ChatMessage = {
      id: createId("user"),
      role: "user",
      text: trimmed,
      createdAt: new Date().toISOString(),
    };

    setMessages((current) => [...current, userMessage]);
    setInput("");
    setIsSending(true);

    try {
      const response = await roomixAgentsService.chatAgent({
        message: trimmed,
        context: {
          ...context,
          readOnly: true,
        },
      });
      setMessages((current) => [
        ...current,
        {
          id: response.messageId || createId("assistant"),
          role: "assistant",
          text: response.answer || response.summary || response.message,
          blocks: normalizeResponseBlocks(response, labels),
          suggestedPrompts: response.suggestedPrompts,
          actionSuggestions: response.actionSuggestions,
          actionProposals: response.actionProposals,
          llmProvider: response.llmProvider,
          createdAt: response.createdAt || new Date().toISOString(),
        },
      ]);
    } catch (error) {
      setMessages((current) => [
        ...current,
        {
          id: createId("assistant-error"),
          role: "assistant",
          blocks: getErrorBlocks(error, labels),
          createdAt: new Date().toISOString(),
        },
      ]);
    } finally {
      setIsSending(false);
    }
  };

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void sendMessage();
    }
  };

  const panelStyle: React.CSSProperties = isCompactViewport
    ? {
        left: 0,
        right: 0,
        bottom: 0,
        width: "100%",
        height: "min(82dvh, 720px)",
        maxHeight: "calc(100dvh - 72px)",
      }
    : {
        right: position.right,
        bottom: position.bottom,
        width: `min(${PANEL_WIDTH}px, calc(100vw - 32px))`,
        height: `min(${PANEL_HEIGHT}px, calc(100dvh - 96px))`,
        maxHeight: "calc(100dvh - 96px)",
      };

  const sendQuickMessage = (message: string) => {
    if (!message || isSending) return;
    void sendMessage(message);
  };

  const renderAssistantActions = (message: ChatMessage) => {
    const promptChips = (message.suggestedPrompts || [])
      .filter(Boolean)
      .slice(0, 6)
      .map((prompt, index) => ({
        id: `prompt-${index}-${prompt}`,
        label: prompt,
        message: prompt,
        requiresApproval: false,
        type: "prompt",
      }));
    const actionChips = (message.actionSuggestions || []).slice(0, 8);
    const chips = [...actionChips, ...promptChips].slice(0, 9);
    const proposals = (message.actionProposals || []).slice(0, 3);

    if (chips.length === 0 && proposals.length === 0) return null;

    return (
      <div className="space-y-2 pt-1">
        {chips.length > 0 && (
          <div className="rounded-xl border border-border-subtle bg-surface-base p-2">
            <p className="mb-2 px-1 text-[9px] font-black uppercase tracking-[0.18em] text-text-muted">
              {labels.promptSuggestions}
            </p>
            <div className="flex flex-wrap gap-2">
              {chips.map((chip) => (
                <button
                  key={chip.id}
                  type="button"
                  disabled={isSending}
                  onClick={() => sendQuickMessage(chip.message)}
                  className={`rounded-full border px-3 py-1.5 text-[11px] font-black transition-all focus-visible:ring-2 focus-visible:ring-text-vibrant disabled:cursor-not-allowed disabled:opacity-50 ${
                    chip.requiresApproval
                      ? "border-state-pending/30 bg-state-pending/10 text-text-main hover:bg-state-pending/15"
                      : "border-border-subtle bg-surface-muted/50 text-text-main hover:border-text-vibrant/40 hover:bg-surface-base"
                  }`}
                >
                  {chip.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {proposals.map((proposal) => (
          <div
            key={proposal.id}
            className="rounded-xl border border-state-pending/30 bg-state-pending/10 p-3 text-text-main"
          >
            <div className="mb-2 flex items-center justify-between gap-3">
              <p className="text-[9px] font-black uppercase tracking-[0.18em] text-state-pending">
                {labels.actionProposal}
              </p>
              <span className="rounded-full border border-state-pending/20 bg-surface-base px-2 py-0.5 text-[9px] font-black uppercase tracking-widest text-state-pending">
                {proposal.riskLevel}
              </span>
            </div>
            <h3 className="text-xs font-black text-text-main">{proposal.title}</h3>
            <p className="mt-1 text-xs font-semibold leading-relaxed text-text-muted">
              {proposal.description}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={isSending}
                onClick={() => sendQuickMessage(`Explique a proposta: ${proposal.title}`)}
                className="rounded-full border border-state-pending/30 bg-surface-base px-3 py-1.5 text-[10px] font-black uppercase tracking-widest text-text-main hover:bg-state-pending/10 disabled:opacity-50"
              >
                {labels.viewProposal}
              </button>
              <button
                type="button"
                disabled={isSending}
                onClick={() => sendQuickMessage(`Prepare a proposta read-only: ${proposal.title}`)}
                className="rounded-full bg-text-main px-3 py-1.5 text-[10px] font-black uppercase tracking-widest text-white hover:bg-text-main/90 disabled:opacity-50"
              >
                {labels.prepare}
              </button>
              <button
                type="button"
                disabled
                title={labels.approvalSoon}
                className="rounded-full border border-border-subtle bg-surface-muted px-3 py-1.5 text-[10px] font-black uppercase tracking-widest text-text-muted opacity-70"
              >
                {labels.cancel}
              </button>
            </div>
          </div>
        ))}
      </div>
    );
  };

  if (!isOpen) {
    return renderInPortal(
      <button
        type="button"
        aria-label={labels.buttonLabel}
        title={labels.buttonLabel}
        onClick={openWidget}
        data-roomix-agent-widget="launcher"
        className={`fixed bottom-6 right-6 ${AGENT_WIDGET_LAYER_CLASS} flex h-14 w-14 items-center justify-center rounded-2xl border border-border-subtle bg-text-main text-white shadow-2xl shadow-black/20 transition-all hover:-translate-y-0.5 hover:bg-text-main/95 focus-visible:ring-2 focus-visible:ring-text-vibrant focus-visible:ring-offset-2 active:scale-95`}
      >
        <Bot size={24} strokeWidth={2.4} />
        <span className="absolute -right-0.5 -top-0.5 h-3.5 w-3.5 rounded-full border-2 border-white bg-state-paid" />
      </button>,
    );
  }

  if (isMinimized) {
    const minimizedStyle: React.CSSProperties = isCompactViewport
      ? {
          left: 12,
          right: 12,
          bottom: 82,
          width: "auto",
        }
      : {
          right: position.right,
          bottom: position.bottom,
          width: PANEL_WIDTH,
          maxWidth: "calc(100vw - 32px)",
        };
    return renderInPortal(
      <div
        data-roomix-agent-widget="minimized"
        className={`fixed ${AGENT_WIDGET_LAYER_CLASS} flex items-center gap-2 rounded-2xl border border-border-subtle bg-surface-base p-2 shadow-2xl shadow-black/15`}
        style={minimizedStyle}
      >
        <button
          type="button"
          aria-label={labels.dragHandle}
          title={labels.dragHandle}
          onPointerDown={handleDragStart}
          onKeyDown={handleDragKeyDown}
          className="hidden h-9 w-9 items-center justify-center rounded-xl text-text-muted hover:bg-surface-muted focus-visible:ring-2 focus-visible:ring-text-vibrant sm:flex"
        >
          <GripHorizontal size={16} />
        </button>
        <button
          type="button"
          onClick={toggleMinimized}
          className="flex min-w-0 flex-1 items-center gap-3 rounded-xl px-2 py-1 text-left transition-colors hover:bg-surface-muted focus-visible:ring-2 focus-visible:ring-text-vibrant"
        >
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-text-main text-white">
            <Bot size={18} />
          </span>
          <span className="min-w-0">
            <span className="block truncate text-sm font-black text-text-main">
              {labels.title}
            </span>
            <span className="block truncate text-[10px] font-black uppercase tracking-widest text-text-muted">
              {labels.subtitle}
            </span>
          </span>
        </button>
        <button
          type="button"
          aria-label={labels.restore}
          title={labels.restore}
          onClick={toggleMinimized}
          className="flex h-9 w-9 items-center justify-center rounded-xl text-text-muted transition-colors hover:bg-surface-muted hover:text-text-main focus-visible:ring-2 focus-visible:ring-text-vibrant"
        >
          <Maximize2 size={16} />
        </button>
        <button
          type="button"
          aria-label={labels.close}
          title={labels.close}
          onClick={closeWidget}
          className="flex h-9 w-9 items-center justify-center rounded-xl text-text-muted transition-colors hover:bg-red-50 hover:text-state-unpaid focus-visible:ring-2 focus-visible:ring-state-unpaid"
        >
          <X size={16} />
        </button>
      </div>,
    );
  }

  return renderInPortal(
    <section
      role="dialog"
      aria-label={labels.title}
      data-roomix-agent-widget="panel"
      className={`fixed ${AGENT_WIDGET_LAYER_CLASS} flex overflow-hidden border border-border-subtle bg-surface-base text-text-main shadow-2xl shadow-black/20 ${isCompactViewport ? "rounded-t-2xl" : "rounded-2xl"}`}
      style={panelStyle}
    >
      <div className="flex h-full min-h-0 w-full flex-col">
        <header
          onPointerDown={handleHeaderDragStart}
          className={`flex shrink-0 items-center gap-3 border-b border-border-subtle bg-surface-base/95 p-3 backdrop-blur ${isCompactViewport ? "" : "cursor-move"}`}
        >
          <button
            type="button"
            aria-label={labels.dragHandle}
            title={labels.dragHandle}
            onPointerDown={handleDragStart}
            onKeyDown={handleDragKeyDown}
            className={`hidden h-10 w-10 shrink-0 items-center justify-center rounded-xl text-text-muted transition-colors hover:bg-surface-muted focus-visible:ring-2 focus-visible:ring-text-vibrant sm:flex ${isDragging ? "bg-surface-muted text-text-main" : ""}`}
          >
            <GripHorizontal size={16} />
          </button>
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-text-main text-white shadow-lg shadow-black/10">
            <Bot size={20} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2">
              <h2 className="truncate text-sm font-black uppercase tracking-tight text-text-main">
                {labels.title}
              </h2>
              <span className="rounded-md border border-text-vibrant/25 bg-text-vibrant/10 px-2 py-0.5 text-[9px] font-black uppercase tracking-widest text-text-vibrant">
                {labels.readOnly}
              </span>
            </div>
            <p className="truncate text-[10px] font-bold text-text-muted">
              {context.propertyName || labels.noProperty}
            </p>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label={labels.minimize}
              title={labels.minimize}
              onClick={toggleMinimized}
              className="flex h-9 w-9 items-center justify-center rounded-xl text-text-muted transition-colors hover:bg-surface-muted hover:text-text-main focus-visible:ring-2 focus-visible:ring-text-vibrant"
            >
              <Minus size={16} />
            </button>
            <button
              type="button"
              aria-label={labels.close}
              title={labels.close}
              onClick={closeWidget}
              className="flex h-9 w-9 items-center justify-center rounded-xl text-text-muted transition-colors hover:bg-red-50 hover:text-state-unpaid focus-visible:ring-2 focus-visible:ring-state-unpaid"
            >
              <X size={16} />
            </button>
          </div>
        </header>

        <div className="shrink-0 border-b border-border-subtle bg-surface-muted/35 px-4 py-3">
          <div className="flex flex-wrap items-center gap-2 text-[10px] font-black uppercase tracking-widest text-text-muted">
            <span className="rounded-md border border-border-subtle bg-surface-base px-2.5 py-1">
              {labels.context}
            </span>
            <span className="rounded-md border border-border-subtle bg-surface-base px-2.5 py-1">
              {labels.route}: {formatRoute(context)}
            </span>
            <span className="rounded-md border border-border-subtle bg-surface-base px-2.5 py-1">
              {context.userRole}
            </span>
          </div>
        </div>

        <div
          ref={messagesRef}
          className="custom-scrollbar flex-1 space-y-4 overflow-y-auto bg-surface-base p-4 select-text"
        >
          {messages.map((message) => (
            <article
              key={message.id}
              className={`flex ${message.role === "user" ? "justify-end" : "justify-start"}`}
            >
              {message.role === "user" ? (
                <div className="max-w-[84%] rounded-2xl bg-text-main px-4 py-3 text-sm font-semibold leading-relaxed text-white shadow-lg shadow-black/10">
                  {message.text}
                </div>
              ) : (
                <div className="w-full space-y-2">
                  <div className="flex flex-wrap items-center gap-2 text-[10px] font-black uppercase tracking-widest text-text-muted">
                    <Bot size={12} />
                    <span>{labels.title}</span>
                    {message.llmProvider && (
                      <span className="rounded-full border border-border-subtle bg-surface-base px-2 py-0.5 text-[9px] text-text-muted">
                        {getProviderLabel(message.llmProvider, labels)}
                      </span>
                    )}
                  </div>
                  {message.blocks?.map((block, index) => {
                    const Icon = getBlockIcon(block.kind, block.severity);
                    return (
                      <div
                        key={`${message.id}-${block.kind}-${index}`}
                        className={`rounded-xl border p-3 ${getBlockClassName(block.kind, block.severity)}`}
                      >
                        <div className="mb-2 flex items-center gap-2 text-[10px] font-black uppercase tracking-widest">
                          <Icon size={13} />
                          <span>{block.title}</span>
                        </div>
                        <ul className="space-y-1.5">
                          {block.items.map((item, itemIndex) => (
                            <li
                              key={`${item}-${itemIndex}`}
                              className="text-xs font-bold leading-relaxed text-inherit"
                            >
                              {item}
                            </li>
                          ))}
                        </ul>
                      </div>
                    );
                  })}
                  {!message.blocks && message.text && (
                    <div className="rounded-xl border border-border-subtle bg-surface-muted/45 p-3 text-xs font-bold leading-relaxed text-text-main">
                      {message.text}
                    </div>
                  )}
                  {renderAssistantActions(message)}
                </div>
              )}
            </article>
          ))}

          {isSending && (
            <div className="flex items-center gap-2 rounded-xl border border-border-subtle bg-surface-muted/45 p-3 text-xs font-black uppercase tracking-widest text-text-muted">
              <Loader2 size={14} className="animate-spin text-text-vibrant" />
              {labels.thinking}
            </div>
          )}
        </div>

        <footer className="border-t border-border-subtle bg-surface-base p-3">
          <div className="flex items-end gap-2 rounded-2xl border border-border-subtle bg-surface-muted/45 p-2 focus-within:border-text-vibrant focus-within:bg-surface-base">
            <textarea
              ref={inputRef}
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={handleInputKeyDown}
              rows={2}
              placeholder={labels.placeholder}
              className="custom-scrollbar min-h-[44px] flex-1 resize-none border-0 !bg-transparent px-2 py-2 text-sm font-semibold text-text-main placeholder:text-text-muted focus:outline-none"
            />
            <button
              type="button"
              aria-label={labels.send}
              title={labels.send}
              onClick={() => void sendMessage()}
              disabled={!input.trim() || isSending}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-text-main text-white shadow-lg shadow-black/10 transition-all hover:-translate-y-0.5 hover:bg-text-main/95 focus-visible:ring-2 focus-visible:ring-text-vibrant focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-text-muted/30 disabled:shadow-none disabled:hover:translate-y-0"
            >
              {isSending ? (
                <Loader2 size={17} className="animate-spin" />
              ) : (
                <Send size={17} />
              )}
            </button>
          </div>
        </footer>
      </div>
    </section>,
  );
};
