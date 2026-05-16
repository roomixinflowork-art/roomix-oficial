import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Bot,
  CheckCircle2,
  Clock,
  Copy,
  Database,
  Filter,
  RefreshCw,
  Search,
  ShieldCheck,
  TrendingUp,
  X,
} from "lucide-react";
import {
  roomixAgentsService,
  type AgentModuleCoverageReport,
  type AgentRecommendationStatus,
  type AgentCenterPropertyHealth,
  type AgentCenterRecommendation,
  type AgentCenterRun,
  type AgentCenterSecurityAudit,
  type AgentCenterSummary,
  type RoomixAgentChatResponse,
} from "../services/roomixAgentsService";

type Language = "en" | "pt-BR" | "es";

type AgentCenterProps = {
  lang: Language;
  showToast: (message: string, type?: "success" | "error" | "info" | "warning") => void;
};

const MODULE_COVERAGE_LOAD_LABEL = "cobertura dos modulos";

const formatDate = (value?: string, lang: Language = "pt-BR") => {
  if (!value) return "Sem registro";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Sem registro";
  return new Intl.DateTimeFormat(lang, {
    dateStyle: "short",
    timeStyle: "short",
  }).format(date);
};

const formatDuration = (value?: number) => {
  if (!value) return "-";
  if (value < 1000) return `${value} ms`;
  return `${Math.round(value / 100) / 10}s`;
};

const statusTone = (status?: string) => {
  const key = String(status || "").toLowerCase();
  if (key.includes("failed") || key.includes("error") || key.includes("critical")) return "bg-red-50 text-red-700 border-red-100";
  if (key.includes("not_ready") || key.includes("warning") || key.includes("attention") || key.includes("high") || key.includes("partial") || key.includes("at_risk") || key.includes("missing")) return "bg-amber-50 text-amber-700 border-amber-100";
  if (key.includes("healthy") || key.includes("excellent") || key.includes("completed") || key.includes("ok") || key === "ready") return "bg-emerald-50 text-emerald-700 border-emerald-100";
  return "bg-surface-muted text-text-muted border-border-subtle";
};

const levelLabel: Record<AgentCenterPropertyHealth["level"], string> = {
  critical: "Critica",
  attention: "Atencao",
  healthy: "Saudavel",
  excellent: "Excelente",
};

const priorityLabel: Record<AgentCenterRecommendation["priority"], string> = {
  low: "Baixa",
  medium: "Media",
  high: "Alta",
  critical: "Critica",
};

const recommendationStatusLabel: Record<string, string> = {
  open: "Aberta",
  in_review: "Em revisao",
  copied: "Copiada",
  resolved: "Resolvida",
  dismissed: "Dispensada",
};

const StatCard = ({
  label,
  value,
  detail,
  icon: Icon,
  tone = "text-text-vibrant",
}: {
  label: string;
  value: string | number;
  detail?: string;
  icon: React.ComponentType<{ size?: number; className?: string }>;
  tone?: string;
}) => (
  <div className="bg-white border border-border-subtle rounded-2xl p-5 shadow-sm">
    <div className="flex items-start justify-between gap-4">
      <div>
        <p className="text-[9px] font-black uppercase tracking-widest text-text-muted">{label}</p>
        <p className="mt-2 text-2xl font-black tracking-tight text-text-main">{value}</p>
      </div>
      <div className={`w-10 h-10 rounded-xl bg-surface-muted flex items-center justify-center ${tone}`}>
        <Icon size={18} />
      </div>
    </div>
    {detail && <p className="mt-3 text-[10px] font-bold text-text-muted leading-relaxed">{detail}</p>}
  </div>
);

const EmptyState = ({ label }: { label: string }) => (
  <div className="py-10 text-center text-xs font-bold text-text-muted">{label}</div>
);

const ResponseBlocks = ({ response }: { response?: RoomixAgentChatResponse | null }) => {
  const blocks = Array.isArray(response?.blocks) ? response?.blocks || [] : [];
  if (!response || blocks.length === 0) return null;
  return (
    <div className="space-y-3">
      {blocks.slice(0, 6).map((block, index) => (
        <section key={`${block.title || block.type}-${index}`} className="border border-border-subtle rounded-2xl p-4 bg-white">
          <p className="text-[9px] font-black uppercase tracking-widest text-text-muted mb-2">
            {block.title || block.type || "Analise"}
          </p>
          {block.content && <p className="text-xs font-semibold text-text-main leading-relaxed">{block.content}</p>}
          {block.text && <p className="text-xs font-semibold text-text-main leading-relaxed">{block.text}</p>}
          {Array.isArray(block.items) && block.items.length > 0 && (
            <ul className="space-y-1.5">
              {block.items.slice(0, 6).map((item, itemIndex) => (
                <li key={itemIndex} className="text-xs font-medium text-text-muted leading-relaxed">
                  {typeof item === "string" ? item : JSON.stringify(item)}
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}
    </div>
  );
};

export const RoomixAgentCenter = ({ lang, showToast }: AgentCenterProps) => {
  const [summary, setSummary] = useState<AgentCenterSummary | null>(null);
  const [properties, setProperties] = useState<AgentCenterPropertyHealth[]>([]);
  const [runs, setRuns] = useState<AgentCenterRun[]>([]);
  const [audits, setAudits] = useState<AgentCenterSecurityAudit | null>(null);
  const [moduleCoverage, setModuleCoverage] = useState<AgentModuleCoverageReport | null>(null);
  const [recommendations, setRecommendations] = useState<AgentCenterRecommendation[]>([]);
  const [selectedPropertyId, setSelectedPropertyId] = useState<string | null>(null);
  const [selectedRun, setSelectedRun] = useState<AgentCenterRun | null>(null);
  const [selectedRecommendation, setSelectedRecommendation] = useState<AgentCenterRecommendation | null>(null);
  const [latestAnalysis, setLatestAnalysis] = useState<RoomixAgentChatResponse | null>(null);
  const [query, setQuery] = useState("");
  const [levelFilter, setLevelFilter] = useState<"all" | AgentCenterPropertyHealth["level"]>("all");
  const [sortKey, setSortKey] = useState<"risk" | "score">("risk");
  const [recommendationQuery, setRecommendationQuery] = useState("");
  const [recommendationPriorityFilter, setRecommendationPriorityFilter] = useState<"all" | AgentCenterRecommendation["priority"]>("all");
  const [recommendationStatusFilter, setRecommendationStatusFilter] = useState<"active" | "open" | "in_review" | "copied" | "resolved" | "dismissed" | "all">("active");
  const [recommendationTypeFilter, setRecommendationTypeFilter] = useState("all");
  const [recommendationBusyId, setRecommendationBusyId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [runningAudit, setRunningAudit] = useState(false);
  const [analyzingPropertyId, setAnalyzingPropertyId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [loadErrors, setLoadErrors] = useState<string[]>([]);
  const [moduleCoverageLoadError, setModuleCoverageLoadError] = useState(false);

  const selectedProperty = useMemo(
    () => properties.find((property) => property.propertyId === selectedPropertyId) || null,
    [properties, selectedPropertyId],
  );

  const loadAll = useCallback(async () => {
    setLoadError(false);
    setLoadErrors([]);
    const errors: string[] = [];
    const safeLoad = async <T,>(label: string, loader: () => Promise<T>, fallback: T): Promise<T> => {
      try {
        return await loader();
      } catch (error) {
        errors.push(label);
        console.warn(`[RoomixAgentCenter] ${label} indisponivel`, error);
        return fallback;
      }
    };

    const [summaryResponse, healthResponse, runsResponse, auditResponse, moduleCoverageResponse, recommendationResponse] = await Promise.all([
      safeLoad("resumo", () => roomixAgentsService.getAgentCenterSummary(), { summary: null as unknown as AgentCenterSummary }),
      safeLoad("saude das propriedades", () => roomixAgentsService.getAgentCenterPropertiesHealth(), { properties: [] }),
      safeLoad("execucoes dos agentes", () => roomixAgentsService.getAgentCenterRuns({ limit: 80 }), { runs: [] }),
      safeLoad("auditoria de seguranca", () => roomixAgentsService.getAgentCenterAudits(), null),
      safeLoad(MODULE_COVERAGE_LOAD_LABEL, () => roomixAgentsService.getAgentCenterModuleCoverage(), { coverage: null }),
      safeLoad("recomendacoes", () => roomixAgentsService.getAgentRecommendations({ limit: 80, status: "active" }), { recommendations: [] }),
    ]);
    setSummary(summaryResponse.summary);
    setProperties(Array.isArray(healthResponse.properties) ? healthResponse.properties : []);
    setRuns(Array.isArray(runsResponse.runs) ? runsResponse.runs : []);
    setAudits(auditResponse);
    setModuleCoverage(moduleCoverageResponse.coverage || null);
    setRecommendations(Array.isArray(recommendationResponse.recommendations) ? recommendationResponse.recommendations : []);
    setLoadErrors(errors);
    setModuleCoverageLoadError(errors.includes(MODULE_COVERAGE_LOAD_LABEL));
    setLoadError(errors.some((label) => label !== MODULE_COVERAGE_LOAD_LABEL));
    return errors;
  }, []);

  useEffect(() => {
    setLoading(true);
    loadAll()
      .catch(() => {
        setLoadError(true);
      })
      .finally(() => setLoading(false));
  }, [loadAll]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const errors = await loadAll();
      if (errors.length > 0) {
        showToast("Agent Center atualizado com pendencias especificas.", "warning");
      } else {
        showToast("Agent Center atualizado.", "success");
      }
    } catch {
      setLoadError(true);
      showToast("Nao foi possivel atualizar o Agent Center.", "error");
    } finally {
      setRefreshing(false);
    }
  }, [loadAll, showToast]);

  const runSecurityAudit = useCallback(async () => {
    setRunningAudit(true);
    try {
      const response = await roomixAgentsService.runAgentCenterSecurityAudit();
      setLatestAnalysis(response);
      await loadAll();
      showToast("Auditoria read-only concluida.", "success");
    } catch {
      showToast("Auditoria nao pode ser executada.", "error");
    } finally {
      setRunningAudit(false);
    }
  }, [loadAll, showToast]);

  const analyzeProperty = useCallback(async (propertyId: string) => {
    setAnalyzingPropertyId(propertyId);
    try {
      const response = await roomixAgentsService.analyzeAgentCenterProperty(propertyId);
      setLatestAnalysis(response);
      setSelectedPropertyId(propertyId);
      const [healthResponse, runsResponse, recommendationResponse, summaryResponse] = await Promise.all([
        roomixAgentsService.getAgentCenterPropertiesHealth(),
        roomixAgentsService.getAgentCenterRuns({ limit: 80 }),
        roomixAgentsService.getAgentRecommendations({ limit: 80, status: "active" }),
        roomixAgentsService.getAgentCenterSummary(),
      ]);
      setProperties(healthResponse.properties || []);
      setRuns(runsResponse.runs || []);
      setRecommendations(recommendationResponse.recommendations || []);
      setSummary(summaryResponse.summary);
      showToast("Diagnostico read-only concluido.", "success");
    } catch {
      showToast("Nao foi possivel analisar a propriedade.", "error");
    } finally {
      setAnalyzingPropertyId(null);
    }
  }, [showToast]);

  const filteredProperties = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return properties
      .filter((property) => {
        const matchesQuery =
          !normalized ||
          property.propertyName.toLowerCase().includes(normalized) ||
          String(property.accountName || property.accountId || "").toLowerCase().includes(normalized);
        const matchesLevel = levelFilter === "all" || property.level === levelFilter;
        return matchesQuery && matchesLevel;
      })
      .sort((a, b) => {
        if (sortKey === "score") return b.score - a.score || a.propertyName.localeCompare(b.propertyName);
        return b.riskSignals.length - a.riskSignals.length || a.score - b.score;
      });
  }, [properties, query, levelFilter, sortKey]);

  const selectedPropertyRuns = useMemo(
    () => runs.filter((run) => run.propertyId === selectedPropertyId).slice(0, 8),
    [runs, selectedPropertyId],
  );

  const filteredRecommendations = useMemo(() => {
    const normalized = recommendationQuery.trim().toLowerCase();
    return recommendations
      .filter((recommendation) => {
        const status = recommendation.status || "open";
        const matchesStatus =
          recommendationStatusFilter === "all" ||
          (recommendationStatusFilter === "active" && ["open", "in_review", "copied"].includes(status)) ||
          status === recommendationStatusFilter;
        const matchesPriority =
          recommendationPriorityFilter === "all" || recommendation.priority === recommendationPriorityFilter;
        const matchesType = recommendationTypeFilter === "all" || recommendation.type === recommendationTypeFilter;
        const matchesQuery =
          !normalized ||
          String(recommendation.title || "").toLowerCase().includes(normalized) ||
          String(recommendation.propertyName || recommendation.propertyId || "").toLowerCase().includes(normalized) ||
          String(recommendation.reason || recommendation.summary || "").toLowerCase().includes(normalized);
        return matchesStatus && matchesPriority && matchesType && matchesQuery;
      })
      .slice(0, 20);
  }, [
    recommendations,
    recommendationPriorityFilter,
    recommendationQuery,
    recommendationStatusFilter,
    recommendationTypeFilter,
  ]);

  const highFindings = useMemo(
    () => audits?.report.findings.filter((finding) => ["critical", "high"].includes(finding.severity)) || [],
    [audits],
  );
  const mediumLowFindings = useMemo(
    () => audits?.report.findings.filter((finding) => ["medium", "low"].includes(finding.severity)) || [],
    [audits],
  );
  const securityGate = summary?.securityGate;
  const securityGateStatus = securityGate?.status === "missing" ? "Nao rodado" : securityGate?.status || "Nao rodado";
  const securityGateDetail = securityGate?.generatedAt
    ? `${securityGate.activeFindings} achados ativos, ${securityGate.allowlisted} allowlisted`
    : "Relatorio local/CI ainda nao gerado";
  const llmProvider = summary?.llmProvider;
  const llmProviderValue =
    !llmProvider || llmProvider.provider === "mock" || llmProvider.status !== "configured"
      ? "Fallback local"
      : llmProvider.provider;
  const llmProviderDetail =
    !llmProvider
      ? "Metadata indisponivel"
      : llmProvider.status === "configured"
        ? `${llmProvider.model || "modelo padrao"} configurado`
        : `${llmProvider.requestedProvider || "provider"}: ${llmProvider.reason || llmProvider.status}`;
  const coverageSummary = moduleCoverage?.summary;
  const coverageRows = moduleCoverage?.modules || [];
  const coverageRiskCount =
    coverageRows.filter((item) => item.coverage === "none" || !item.readOnlyTool || !item.tested || !item.tenantGuard).length;
  const coreLoadErrors = loadErrors.filter((label) => label !== MODULE_COVERAGE_LOAD_LABEL);

  const patchRecommendation = useCallback((updated: AgentCenterRecommendation) => {
    setRecommendations((current) => current.map((item) => (item.id === updated.id ? updated : item)));
    setSelectedRecommendation((current) => (current?.id === updated.id ? updated : current));
  }, []);

  const updateRecommendationStatus = useCallback(async (id: string, status: AgentRecommendationStatus) => {
    setRecommendationBusyId(id);
    try {
      const response = await roomixAgentsService.updateAgentRecommendationStatus(id, status);
      patchRecommendation(response.recommendation);
      showToast("Recomendacao atualizada.", "success");
    } catch {
      showToast("Nao foi possivel atualizar a recomendacao.", "error");
    } finally {
      setRecommendationBusyId(null);
    }
  }, [patchRecommendation, showToast]);

  const resolveRecommendation = useCallback(async (id: string) => {
    if (!window.confirm("Marcar esta recomendacao como resolvida?")) return;
    setRecommendationBusyId(id);
    try {
      const response = await roomixAgentsService.resolveAgentRecommendation(id);
      patchRecommendation(response.recommendation);
      showToast("Recomendacao resolvida.", "success");
    } catch {
      showToast("Nao foi possivel resolver a recomendacao.", "error");
    } finally {
      setRecommendationBusyId(null);
    }
  }, [patchRecommendation, showToast]);

  const dismissRecommendation = useCallback(async (id: string) => {
    if (!window.confirm("Dispensar esta recomendacao interna?")) return;
    setRecommendationBusyId(id);
    try {
      const response = await roomixAgentsService.dismissAgentRecommendation(id);
      patchRecommendation(response.recommendation);
      showToast("Recomendacao dispensada.", "success");
    } catch {
      showToast("Nao foi possivel dispensar a recomendacao.", "error");
    } finally {
      setRecommendationBusyId(null);
    }
  }, [patchRecommendation, showToast]);

  const copyMessage = useCallback(async (message?: string, recommendationId?: string) => {
    if (!message) return;
    try {
      await navigator.clipboard.writeText(message);
      if (recommendationId) {
        const response = await roomixAgentsService.updateAgentRecommendationStatus(recommendationId, "copied");
        patchRecommendation(response.recommendation);
      }
      showToast("Mensagem copiada.", "success");
    } catch {
      showToast("Nao foi possivel copiar.", "error");
    }
  }, [patchRecommendation, showToast]);

  return (
    <div className="h-full min-h-0 flex flex-col bg-surface-muted/20 text-text-main overflow-hidden">
      <header className="bg-white border-b border-border-subtle px-6 py-4 flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex items-center gap-4">
          <div className="w-11 h-11 rounded-2xl bg-text-main text-white flex items-center justify-center shadow-lg shadow-black/10">
            <Bot size={20} />
          </div>
          <div>
            <p className="text-[9px] font-black uppercase tracking-[0.22em] text-text-muted">Roomix interno</p>
            <h1 className="text-xl font-black tracking-tight text-text-main">Agent Center</h1>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={runSecurityAudit}
            disabled={runningAudit}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-border-subtle bg-white text-[10px] font-black uppercase tracking-widest text-text-main hover:bg-surface-muted disabled:opacity-50"
          >
            <ShieldCheck size={14} />
            {runningAudit ? "Auditando..." : "Rodar auditoria agora"}
          </button>
          <button
            type="button"
            onClick={refresh}
            disabled={refreshing}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-text-main text-white text-[10px] font-black uppercase tracking-widest hover:bg-text-main/90 disabled:opacity-50"
          >
            <RefreshCw size={14} className={refreshing ? "animate-spin" : ""} />
            Atualizar
          </button>
        </div>
      </header>

      <main className="flex-1 min-h-0 overflow-auto custom-scrollbar p-6 space-y-6">
        {loadError && (
          <div className="bg-red-50 border border-red-200 rounded-2xl p-4 flex items-center gap-3">
            <AlertTriangle size={16} className="text-red-600" />
            <p className="text-xs font-bold text-red-700">
              Agent Center carregou parcialmente. Falha em: {coreLoadErrors.join(", ") || "endpoint interno"}.
            </p>
          </div>
        )}

        {loading ? (
          <div className="h-72 flex items-center justify-center">
            <RefreshCw size={24} className="animate-spin text-text-muted" />
          </div>
        ) : (
          <>
            <section className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-6 gap-4">
              <StatCard
                label="Saude operacional"
                value={summary?.operationalHealth.averageScore ?? 0}
                detail={`${summary?.operationalHealth.totalProperties || 0} propriedades, ${summary?.operationalHealth.critical || 0} criticas`}
                icon={TrendingUp}
                tone="text-emerald-600"
              />
              <StatCard
                label="Seguranca"
                value={(summary?.security.overallRisk || "unknown").toUpperCase()}
                detail={`${summary?.security.findingsBySeverity?.high || 0} high, ${summary?.security.findingsBySeverity?.medium || 0} medium`}
                icon={ShieldCheck}
                tone="text-amber-600"
              />
              <StatCard
                label="Security Gate"
                value={securityGateStatus}
                detail={securityGateDetail}
                icon={securityGate?.status === "FAIL" ? AlertTriangle : ShieldCheck}
                tone={securityGate?.status === "FAIL" ? "text-red-600" : securityGate?.status === "PASS" ? "text-emerald-600" : "text-text-muted"}
              />
              <StatCard
                label="Provider LLM"
                value={llmProviderValue}
                detail={llmProviderDetail}
                icon={Bot}
                tone={llmProvider?.status === "configured" ? "text-blue-600" : "text-text-muted"}
              />
              <StatCard
                label="Uso dos agentes"
                value={summary?.agentUsage.totalRuns ?? 0}
                detail={`${summary?.agentUsage.errorRuns || 0} runs com erro`}
                icon={Activity}
                tone="text-blue-600"
              />
              <StatCard
                label="Recomendacoes"
                value={summary?.recommendations.pending ?? 0}
                detail={`${summary?.recommendations.followUpProperties || 0} propriedades com follow-up`}
                icon={Database}
                tone="text-text-vibrant"
              />
            </section>

            <section className="bg-white border border-border-subtle rounded-2xl shadow-sm overflow-hidden">
              <div className="p-5 border-b border-border-subtle flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
                <div>
                  <h2 className="text-sm font-black uppercase tracking-tight text-text-main">Cobertura dos Agentes</h2>
                  <p className="text-[10px] font-bold text-text-muted mt-1">
                    Matriz read-only dos modulos reais que o Roomix Agent consegue enxergar, analisar ou ainda precisa cobrir.
                  </p>
                </div>
                <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
                  <div className="rounded-xl bg-surface-muted/40 p-3">
                    <p className="text-[9px] font-black uppercase text-text-muted">Modulos</p>
                    <p className="text-lg font-black text-text-main">{coverageSummary?.totalModules || 0}</p>
                  </div>
                  <div className="rounded-xl bg-surface-muted/40 p-3">
                    <p className="text-[9px] font-black uppercase text-text-muted">Good+</p>
                    <p className="text-lg font-black text-emerald-700">{(coverageSummary?.good || 0) + (coverageSummary?.complete || 0)}</p>
                  </div>
                  <div className="rounded-xl bg-surface-muted/40 p-3">
                    <p className="text-[9px] font-black uppercase text-text-muted">Parcial</p>
                    <p className="text-lg font-black text-amber-700">{coverageSummary?.partial || 0}</p>
                  </div>
                  <div className="rounded-xl bg-surface-muted/40 p-3">
                    <p className="text-[9px] font-black uppercase text-text-muted">Sem tool</p>
                    <p className="text-lg font-black text-red-700">{coverageSummary?.withoutTool || 0}</p>
                  </div>
                  <div className="rounded-xl bg-surface-muted/40 p-3">
                    <p className="text-[9px] font-black uppercase text-text-muted">Riscos</p>
                    <p className="text-lg font-black text-text-main">{coverageRiskCount}</p>
                  </div>
                </div>
              </div>
              <div className="overflow-auto">
                {moduleCoverageLoadError ? (
                  <div className="m-5 rounded-2xl border border-amber-100 bg-amber-50 p-4">
                    <div className="flex items-start gap-3">
                      <AlertTriangle size={16} className="mt-0.5 text-amber-700" />
                      <div>
                        <p className="text-xs font-black uppercase tracking-widest text-amber-800">
                          Cobertura dos modulos indisponivel
                        </p>
                        <p className="mt-1 text-xs font-semibold leading-relaxed text-amber-800">
                          O endpoint de module coverage falhou nesta leitura. As demais secoes permanecem visiveis; atualize novamente depois de verificar o backend.
                        </p>
                      </div>
                    </div>
                  </div>
                ) : coverageRows.length === 0 ? (
                  <EmptyState label="Matriz de cobertura ainda nao foi gerada." />
                ) : (
                  <table className="w-full min-w-[1080px] text-left">
                    <thead className="bg-surface-muted/50 text-[9px] font-black uppercase tracking-widest text-text-muted">
                      <tr>
                        <th className="px-5 py-3">Modulo</th>
                        <th className="px-5 py-3">Cobertura</th>
                        <th className="px-5 py-3">Tools</th>
                        <th className="px-5 py-3">Dados reais</th>
                        <th className="px-5 py-3">Teste</th>
                        <th className="px-5 py-3">Tenant guard</th>
                        <th className="px-5 py-3">Limitacao</th>
                        <th className="px-5 py-3">Proximo passo</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border-subtle">
                      {coverageRows.map((item) => (
                        <tr key={item.module} className="hover:bg-surface-muted/30">
                          <td className="px-5 py-4">
                            <p className="text-xs font-black text-text-main">{item.label}</p>
                            <p className="text-[10px] font-bold text-text-muted">{item.module}</p>
                          </td>
                          <td className="px-5 py-4">
                            <span className={`inline-flex border px-2.5 py-1 rounded-full text-[9px] font-black uppercase tracking-widest ${statusTone(item.coverage)}`}>
                              {item.coverage}
                            </span>
                          </td>
                          <td className="px-5 py-4 text-[10px] font-bold text-text-muted max-w-[220px]">
                            {item.tools.length > 0 ? item.tools.join(", ") : "Sem tool"}
                          </td>
                          <td className="px-5 py-4 text-xs font-black text-text-main">{item.realData ? "Sim" : "Nao"}</td>
                          <td className="px-5 py-4 text-xs font-black text-text-main">{item.tested ? "Sim" : "Nao"}</td>
                          <td className="px-5 py-4 text-xs font-black text-text-main">{item.tenantGuard ? "Sim" : "Nao"}</td>
                          <td className="px-5 py-4 text-xs font-semibold text-text-muted max-w-xs">
                            {item.limitations[0] || "Sem limitacao registrada."}
                          </td>
                          <td className="px-5 py-4 text-xs font-bold text-text-main">{item.nextToolNeeded}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </section>

            <section className="grid grid-cols-1 xl:grid-cols-[minmax(0,1.5fr)_minmax(340px,0.8fr)] gap-6">
              <div className="bg-white border border-border-subtle rounded-2xl shadow-sm overflow-hidden">
                <div className="p-5 border-b border-border-subtle flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                  <div>
                    <h2 className="text-sm font-black uppercase tracking-tight text-text-main">Saude das propriedades</h2>
                    <p className="text-[10px] font-bold text-text-muted mt-1">Diagnostico operacional read-only das propriedades conhecidas.</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="relative">
                      <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" />
                      <input
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder="Buscar propriedade"
                        className="pl-8 pr-3 py-2 w-48 rounded-xl border border-border-subtle bg-surface-muted/30 text-xs font-bold outline-none focus:border-text-vibrant"
                      />
                    </label>
                    <label className="inline-flex items-center gap-2 px-3 py-2 rounded-xl border border-border-subtle bg-white text-[10px] font-black uppercase tracking-widest text-text-muted">
                      <Filter size={12} />
                      <select
                        value={levelFilter}
                        onChange={(event) => setLevelFilter(event.target.value as typeof levelFilter)}
                        className="bg-transparent outline-none text-text-main"
                      >
                        <option value="all">Todos</option>
                        <option value="critical">Criticas</option>
                        <option value="attention">Atencao</option>
                        <option value="healthy">Saudaveis</option>
                        <option value="excellent">Excelentes</option>
                      </select>
                    </label>
                    <button
                      type="button"
                      onClick={() => setSortKey(sortKey === "risk" ? "score" : "risk")}
                      className="px-3 py-2 rounded-xl border border-border-subtle text-[10px] font-black uppercase tracking-widest text-text-muted hover:text-text-main"
                    >
                      {sortKey === "risk" ? "Ordenar: risco" : "Ordenar: score"}
                    </button>
                  </div>
                </div>
                <div className="overflow-auto">
                  {filteredProperties.length === 0 ? (
                    <EmptyState label="Nenhuma propriedade encontrada." />
                  ) : (
                    <table className="w-full min-w-[920px] text-left">
                      <thead className="bg-surface-muted/50 text-[9px] font-black uppercase tracking-widest text-text-muted">
                        <tr>
                          <th className="px-5 py-3">Propriedade</th>
                          <th className="px-5 py-3">Score</th>
                          <th className="px-5 py-3">Nivel</th>
                          <th className="px-5 py-3">Reservas futuras</th>
                          <th className="px-5 py-3">Pendencias</th>
                          <th className="px-5 py-3">Ultimo diagnostico</th>
                          <th className="px-5 py-3">Proximo passo</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border-subtle">
                        {filteredProperties.map((property) => (
                          <tr key={property.propertyId} className="hover:bg-surface-muted/30">
                            <td className="px-5 py-4">
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedPropertyId(property.propertyId);
                                  setLatestAnalysis(null);
                                }}
                                className="text-left group"
                              >
                                <span className="block text-xs font-black text-text-main group-hover:text-text-vibrant">{property.propertyName}</span>
                                <span className="block text-[10px] font-bold text-text-muted">{property.accountName || property.accountId || "Conta nao informada"}</span>
                              </button>
                            </td>
                            <td className="px-5 py-4 text-sm font-black text-text-main">{property.score}</td>
                            <td className="px-5 py-4">
                              <span className={`inline-flex border px-2.5 py-1 rounded-full text-[9px] font-black uppercase tracking-widest ${statusTone(property.level)}`}>
                                {levelLabel[property.level]}
                              </span>
                            </td>
                            <td className="px-5 py-4 text-xs font-bold text-text-main">{property.futureReservations}</td>
                            <td className="px-5 py-4 text-xs font-bold text-text-muted">{property.pendingItems.length}</td>
                            <td className="px-5 py-4 text-[10px] font-bold text-text-muted">{formatDate(property.lastDiagnosisAt, lang)}</td>
                            <td className="px-5 py-4 text-xs font-semibold text-text-main max-w-xs truncate">{property.nextBestStep}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>

              <aside className="space-y-6">
                <section className="bg-white border border-border-subtle rounded-2xl shadow-sm overflow-hidden">
                  <div className="p-5 border-b border-border-subtle flex items-center justify-between">
                    <div>
                      <h2 className="text-sm font-black uppercase tracking-tight text-text-main">Auditoria de seguranca</h2>
                      <p className="text-[10px] font-bold text-text-muted mt-1">Ultima leitura: {formatDate(audits?.latestAuditAt, lang)}</p>
                    </div>
                    <span className={`border px-2.5 py-1 rounded-full text-[9px] font-black uppercase tracking-widest ${statusTone(audits?.report.overallRisk)}`}>
                      {audits?.report.overallRisk || "unknown"}
                    </span>
                  </div>
                  <div className="p-5 space-y-4">
                    <div className="grid grid-cols-3 gap-2">
                      <div className="rounded-xl bg-surface-muted/40 p-3">
                        <p className="text-[9px] font-black uppercase text-text-muted">Controles</p>
                        <p className="text-lg font-black text-text-main">{audits?.report.positiveControls.length || 0}</p>
                      </div>
                      <div className="rounded-xl bg-surface-muted/40 p-3">
                        <p className="text-[9px] font-black uppercase text-text-muted">High+</p>
                        <p className="text-lg font-black text-amber-700">{highFindings.length}</p>
                      </div>
                      <div className="rounded-xl bg-surface-muted/40 p-3">
                        <p className="text-[9px] font-black uppercase text-text-muted">Testes</p>
                        <p className="text-lg font-black text-text-main">{audits?.report.testsRecommended.length || 0}</p>
                      </div>
                    </div>
                    {audits?.report.summary && <p className="text-xs font-semibold text-text-muted leading-relaxed">{audits.report.summary}</p>}
                    <div className="space-y-2">
                      {highFindings.slice(0, 4).map((finding) => (
                        <div key={finding.id} className="border border-amber-100 bg-amber-50 rounded-xl p-3">
                          <p className="text-[9px] font-black uppercase tracking-widest text-amber-700">{finding.severity}</p>
                          <p className="text-xs font-black text-text-main mt-1">{finding.title}</p>
                          <p className="text-[10px] font-bold text-text-muted mt-1">{finding.file}</p>
                        </div>
                      ))}
                      {highFindings.length === 0 && <EmptyState label="Sem achados critical/high no relatorio atual." />}
                    </div>
                  </div>
                </section>

                <section className="bg-white border border-border-subtle rounded-2xl shadow-sm overflow-hidden">
                  <div className="p-5 border-b border-border-subtle">
                    <h2 className="text-sm font-black uppercase tracking-tight text-text-main">Execucoes recentes</h2>
                  </div>
                  <div className="divide-y divide-border-subtle">
                    {runs.slice(0, 8).map((run) => (
                      <button
                        type="button"
                        key={run.runId}
                        onClick={() => setSelectedRun(run)}
                        className="w-full p-4 text-left hover:bg-surface-muted/30"
                      >
                        <div className="flex items-center justify-between gap-3">
                          <p className="text-xs font-black text-text-main truncate">{run.agent}</p>
                          <span className={`border px-2 py-0.5 rounded-full text-[8px] font-black uppercase tracking-widest ${statusTone(run.status)}`}>
                            {run.status}
                          </span>
                        </div>
                        <p className="mt-1 text-[10px] font-bold text-text-muted">{formatDate(run.startedAt, lang)} - {run.toolsCalled.length} tools</p>
                      </button>
                    ))}
                    {runs.length === 0 && <EmptyState label="Nenhuma execucao registrada." />}
                  </div>
                </section>
              </aside>
            </section>

            <section className="grid grid-cols-1 xl:grid-cols-2 gap-6">
              <div className="bg-white border border-border-subtle rounded-2xl shadow-sm overflow-hidden">
                <div className="p-5 border-b border-border-subtle space-y-4">
                  <div>
                    <h2 className="text-sm font-black uppercase tracking-tight text-text-main">Recomendacoes</h2>
                    <p className="text-[10px] font-bold text-text-muted mt-1">Persistencia interna; nenhuma mensagem e enviada.</p>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-2">
                    <label className="relative">
                      <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" />
                      <input
                        value={recommendationQuery}
                        onChange={(event) => setRecommendationQuery(event.target.value)}
                        placeholder="Buscar recomendacao"
                        className="pl-8 pr-3 py-2 w-full rounded-xl border border-border-subtle bg-surface-muted/30 text-xs font-bold outline-none focus:border-text-vibrant"
                      />
                    </label>
                    <select
                      value={recommendationPriorityFilter}
                      onChange={(event) => setRecommendationPriorityFilter(event.target.value as typeof recommendationPriorityFilter)}
                      className="px-3 py-2 rounded-xl border border-border-subtle bg-white text-xs font-bold text-text-main outline-none"
                    >
                      <option value="all">Todas prioridades</option>
                      <option value="critical">Criticas</option>
                      <option value="high">Altas</option>
                      <option value="medium">Medias</option>
                      <option value="low">Baixas</option>
                    </select>
                    <select
                      value={recommendationStatusFilter}
                      onChange={(event) => setRecommendationStatusFilter(event.target.value as typeof recommendationStatusFilter)}
                      className="px-3 py-2 rounded-xl border border-border-subtle bg-white text-xs font-bold text-text-main outline-none"
                    >
                      <option value="active">Ativas</option>
                      <option value="open">Abertas</option>
                      <option value="in_review">Em revisao</option>
                      <option value="copied">Copiadas</option>
                      <option value="resolved">Resolvidas</option>
                      <option value="dismissed">Dispensadas</option>
                      <option value="all">Todas</option>
                    </select>
                    <select
                      value={recommendationTypeFilter}
                      onChange={(event) => setRecommendationTypeFilter(event.target.value)}
                      className="px-3 py-2 rounded-xl border border-border-subtle bg-white text-xs font-bold text-text-main outline-none"
                    >
                      <option value="all">Todos tipos</option>
                      <option value="customer_success">CS</option>
                      <option value="operational_health">Saude operacional</option>
                      <option value="security">Seguranca</option>
                      <option value="configuration">Configuracao</option>
                      <option value="automation_opportunity">Automacao</option>
                      <option value="integration">Integracao</option>
                      <option value="billing">Pagamentos/checkout</option>
                      <option value="onboarding">Onboarding</option>
                    </select>
                  </div>
                </div>
                <div className="divide-y divide-border-subtle">
                  {filteredRecommendations.map((recommendation) => (
                    <article key={recommendation.id} className="p-5">
                      <div className="flex items-start justify-between gap-4">
                        <div>
                          <button
                            type="button"
                            onClick={() => setSelectedRecommendation(recommendation)}
                            className="text-left"
                          >
                            <p className="text-xs font-black text-text-main hover:text-text-vibrant">
                              {recommendation.title || recommendation.propertyName || recommendation.propertyId || "Recomendacao"}
                            </p>
                          </button>
                          <p className="text-[10px] font-bold text-text-muted mt-1">
                            {recommendation.propertyName || recommendation.propertyId || "Global"} - {recommendation.sourceAgent || "agent"}
                          </p>
                        </div>
                        <div className="flex flex-wrap justify-end gap-1.5">
                          <span className={`border px-2 py-0.5 rounded-full text-[8px] font-black uppercase tracking-widest ${statusTone(recommendation.priority)}`}>
                            {priorityLabel[recommendation.priority] || recommendation.priority}
                          </span>
                          <span className={`border px-2 py-0.5 rounded-full text-[8px] font-black uppercase tracking-widest ${statusTone(recommendation.status)}`}>
                            {recommendationStatusLabel[recommendation.status || "open"] || recommendation.status || "open"}
                          </span>
                        </div>
                      </div>
                      <p className="mt-3 text-[10px] font-bold text-text-muted leading-relaxed">{recommendation.reason}</p>
                      <p className="mt-3 text-xs font-bold text-text-main">{recommendation.recommendedAction}</p>
                      <div className="mt-4 flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => setSelectedRecommendation(recommendation)}
                          className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border border-border-subtle text-[9px] font-black uppercase tracking-widest text-text-muted hover:text-text-main"
                        >
                          <Database size={12} />
                          Detalhe
                        </button>
                        {recommendation.messageSuggestion && (
                          <button
                            type="button"
                            onClick={() => copyMessage(recommendation.messageSuggestion, recommendation.id)}
                            disabled={recommendationBusyId === recommendation.id}
                            className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border border-border-subtle text-[9px] font-black uppercase tracking-widest text-text-vibrant hover:text-text-main disabled:opacity-50"
                          >
                            <Copy size={12} />
                            Copiar
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => updateRecommendationStatus(recommendation.id, "in_review")}
                          disabled={recommendationBusyId === recommendation.id || recommendation.status === "in_review"}
                          className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border border-border-subtle text-[9px] font-black uppercase tracking-widest text-text-muted hover:text-text-main disabled:opacity-50"
                        >
                          <Clock size={12} />
                          Revisar
                        </button>
                        <button
                          type="button"
                          onClick={() => resolveRecommendation(recommendation.id)}
                          disabled={recommendationBusyId === recommendation.id || recommendation.status === "resolved"}
                          className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border border-emerald-100 text-[9px] font-black uppercase tracking-widest text-emerald-700 hover:bg-emerald-50 disabled:opacity-50"
                        >
                          <CheckCircle2 size={12} />
                          Resolver
                        </button>
                        <button
                          type="button"
                          onClick={() => dismissRecommendation(recommendation.id)}
                          disabled={recommendationBusyId === recommendation.id || recommendation.status === "dismissed"}
                          className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border border-red-100 text-[9px] font-black uppercase tracking-widest text-red-700 hover:bg-red-50 disabled:opacity-50"
                        >
                          <X size={12} />
                          Dispensar
                        </button>
                      </div>
                    </article>
                  ))}
                  {filteredRecommendations.length === 0 && <EmptyState label="Sem recomendacoes para os filtros atuais." />}
                </div>
              </div>

              <div className="bg-white border border-border-subtle rounded-2xl shadow-sm overflow-hidden">
                <div className="p-5 border-b border-border-subtle">
                  <h2 className="text-sm font-black uppercase tracking-tight text-text-main">Testes e pontos inconclusivos</h2>
                  <p className="text-[10px] font-bold text-text-muted mt-1">Leitura do security auditor interno.</p>
                </div>
                <div className="p-5 space-y-5">
                  <div>
                    <p className="text-[9px] font-black uppercase tracking-widest text-text-muted mb-2">Testes recomendados</p>
                    <ul className="space-y-2">
                      {(audits?.report.testsRecommended || []).slice(0, 5).map((test) => (
                        <li key={test} className="text-xs font-semibold text-text-main leading-relaxed flex gap-2">
                          <CheckCircle2 size={13} className="text-text-vibrant mt-0.5 shrink-0" />
                          <span>{test}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                  <div>
                    <p className="text-[9px] font-black uppercase tracking-widest text-text-muted mb-2">Achados medios/baixos</p>
                    <div className="space-y-2">
                      {mediumLowFindings.slice(0, 5).map((finding) => (
                        <div key={finding.id} className="rounded-xl border border-border-subtle p-3">
                          <p className="text-[9px] font-black uppercase tracking-widest text-text-muted">{finding.severity} - {finding.area}</p>
                          <p className="text-xs font-bold text-text-main mt-1">{finding.title}</p>
                        </div>
                      ))}
                      {mediumLowFindings.length === 0 && <EmptyState label="Sem achados medios/baixos." />}
                    </div>
                  </div>
                </div>
              </div>
            </section>

            {latestAnalysis && (
              <section className="bg-white border border-border-subtle rounded-2xl shadow-sm p-5 space-y-4">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-black uppercase tracking-tight text-text-main">{latestAnalysis.summary || "Ultima analise"}</h2>
                    <p className="text-[10px] font-bold text-text-muted mt-1">{latestAnalysis.agent} - {formatDate(latestAnalysis.createdAt, lang)}</p>
                  </div>
                  <span className={`border px-2.5 py-1 rounded-full text-[9px] font-black uppercase tracking-widest ${statusTone(latestAnalysis.status)}`}>
                    {latestAnalysis.status || "ok"}
                  </span>
                </div>
                <ResponseBlocks response={latestAnalysis} />
              </section>
            )}
          </>
        )}
      </main>

      {selectedProperty && (
        <div className="fixed inset-0 z-[180] bg-black/20 flex justify-end" role="dialog" aria-modal="true">
          <div className="w-full max-w-xl h-full bg-white shadow-2xl flex flex-col">
            <header className="p-5 border-b border-border-subtle flex items-start justify-between gap-4">
              <div>
                <p className="text-[9px] font-black uppercase tracking-[0.22em] text-text-muted">Detalhe da propriedade</p>
                <h2 className="text-lg font-black text-text-main mt-1">{selectedProperty.propertyName}</h2>
                <p className="text-[10px] font-bold text-text-muted mt-1">{selectedProperty.accountName || selectedProperty.accountId}</p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedPropertyId(null)}
                className="p-2 rounded-xl border border-border-subtle hover:bg-surface-muted"
                aria-label="Fechar detalhe"
              >
                <X size={16} />
              </button>
            </header>
            <div className="flex-1 overflow-auto custom-scrollbar p-5 space-y-4">
              <div className="grid grid-cols-3 gap-3">
                <StatCard label="Score" value={selectedProperty.score} icon={TrendingUp} />
                <StatCard label="Nivel" value={levelLabel[selectedProperty.level]} icon={Activity} />
                <StatCard label="Futuras" value={selectedProperty.futureReservations} icon={Clock} />
              </div>
              <section className="border border-border-subtle rounded-2xl p-4">
                <p className="text-[9px] font-black uppercase tracking-widest text-text-muted mb-2">Diagnostico geral</p>
                <p className="text-sm font-semibold text-text-main leading-relaxed">{selectedProperty.nextBestStep}</p>
              </section>
              <section className="border border-border-subtle rounded-2xl p-4">
                <div className="flex items-start justify-between gap-3 mb-3">
                  <div>
                    <p className="text-[9px] font-black uppercase tracking-widest text-text-muted">Inventario e housekeeping</p>
                    <p className="text-xs font-bold text-text-main mt-1">
                      {selectedProperty.roomInventory?.summary || "Sem leitura de inventario/housekeeping para esta propriedade."}
                    </p>
                  </div>
                  <span className={`border px-2 py-0.5 rounded-full text-[8px] font-black uppercase tracking-widest ${statusTone(selectedProperty.roomInventory?.status)}`}>
                    {selectedProperty.roomInventory?.status || "unavailable"}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2 mb-3">
                  <div className="rounded-xl bg-surface-muted/40 px-3 py-2">
                    <p className="text-[9px] font-black uppercase tracking-widest text-text-muted">Unidades ativas</p>
                    <p className="text-sm font-black text-text-main">
                      {selectedProperty.roomInventory?.inventory?.activeRoomsCount ?? 0}/{selectedProperty.roomInventory?.inventory?.roomsCount ?? 0}
                    </p>
                  </div>
                  <div className="rounded-xl bg-surface-muted/40 px-3 py-2">
                    <p className="text-[9px] font-black uppercase tracking-widest text-text-muted">Room types</p>
                    <p className="text-sm font-black text-text-main">
                      {selectedProperty.roomInventory?.inventory?.activeRoomTypesCount ?? 0}/{selectedProperty.roomInventory?.inventory?.roomTypesCount ?? 0}
                    </p>
                  </div>
                  <div className="rounded-xl bg-surface-muted/40 px-3 py-2">
                    <p className="text-[9px] font-black uppercase tracking-widest text-text-muted">Limpeza</p>
                    <p className="text-sm font-black text-text-main">
                      {selectedProperty.roomInventory?.housekeeping?.cleanCount ?? 0} limpas
                    </p>
                  </div>
                  <div className="rounded-xl bg-surface-muted/40 px-3 py-2">
                    <p className="text-[9px] font-black uppercase tracking-widest text-text-muted">Manutencao</p>
                    <p className="text-sm font-black text-text-main">
                      {selectedProperty.roomInventory?.housekeeping?.maintenanceCount ?? 0}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2 mb-3">
                  <span className="rounded-full border border-border-subtle px-2.5 py-1 text-[10px] font-bold text-text-main">
                    Sujas/limpeza: {selectedProperty.roomInventory?.housekeeping?.dirtyCount ?? 0}
                  </span>
                  <span className="rounded-full border border-border-subtle px-2.5 py-1 text-[10px] font-bold text-text-main">
                    Fora de servico: {selectedProperty.roomInventory?.housekeeping?.outOfServiceCount ?? 0}
                  </span>
                  <span className="rounded-full border border-border-subtle px-2.5 py-1 text-[10px] font-bold text-text-main">
                    Tarefas abertas: {selectedProperty.roomInventory?.housekeeping?.openTasksCount ?? 0}
                  </span>
                  <span className="rounded-full border border-border-subtle px-2.5 py-1 text-[10px] font-bold text-text-main">
                    Reservas em risco: {selectedProperty.roomInventory?.reservationAssignmentRisks?.length ?? 0}
                  </span>
                </div>
                {selectedProperty.roomInventory?.inventory?.roomTypesWithoutRooms?.length ? (
                  <p className="text-xs font-semibold text-amber-700 leading-relaxed mb-3">
                    Room types sem unidade ativa: {selectedProperty.roomInventory.inventory.roomTypesWithoutRooms.slice(0, 4).join(", ")}
                  </p>
                ) : null}
                {(selectedProperty.roomInventory?.blockingIssues?.length || 0) > 0 ? (
                  <ul className="space-y-1.5 mb-3">
                    {selectedProperty.roomInventory?.blockingIssues.slice(0, 5).map((issue) => (
                      <li key={issue} className="text-xs font-semibold text-amber-700 leading-relaxed">{issue}</li>
                    ))}
                  </ul>
                ) : (selectedProperty.roomInventory?.warnings?.length || 0) > 0 ? (
                  <ul className="space-y-1.5 mb-3">
                    {selectedProperty.roomInventory?.warnings.slice(0, 5).map((warning) => (
                      <li key={warning} className="text-xs font-semibold text-text-muted leading-relaxed">{warning}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs font-bold text-text-muted mb-3">Nenhum bloqueio de inventario destacado.</p>
                )}
                {selectedProperty.roomInventory?.recommendations?.[0] && (
                  <p className="text-xs font-semibold text-text-main leading-relaxed">
                    {selectedProperty.roomInventory.recommendations[0]}
                  </p>
                )}
              </section>
              <section className="border border-border-subtle rounded-2xl p-4">
                <div className="flex items-start justify-between gap-3 mb-3">
                  <div>
                    <p className="text-[9px] font-black uppercase tracking-widest text-text-muted">Usuarios e permissoes</p>
                    <p className="text-xs font-bold text-text-main mt-1">
                      {selectedProperty.usersPermissions?.summary || "Sem leitura de usuarios/permissoes para esta propriedade."}
                    </p>
                  </div>
                  <span className={`border px-2 py-0.5 rounded-full text-[8px] font-black uppercase tracking-widest ${statusTone(selectedProperty.usersPermissions?.status)}`}>
                    {selectedProperty.usersPermissions?.status || "unavailable"}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2 mb-3">
                  <div className="rounded-xl bg-surface-muted/40 px-3 py-2">
                    <p className="text-[9px] font-black uppercase tracking-widest text-text-muted">Usuarios ativos</p>
                    <p className="text-sm font-black text-text-main">{selectedProperty.usersPermissions?.activeUsersCount ?? 0}</p>
                  </div>
                  <div className="rounded-xl bg-surface-muted/40 px-3 py-2">
                    <p className="text-[9px] font-black uppercase tracking-widest text-text-muted">Roles</p>
                    <p className="text-sm font-black text-text-main">{selectedProperty.usersPermissions?.roles?.length ?? 0}</p>
                  </div>
                </div>
                {selectedProperty.usersPermissions?.roles?.length ? (
                  <div className="flex flex-wrap gap-2 mb-3">
                    {selectedProperty.usersPermissions.roles.slice(0, 8).map((role) => (
                      <span key={role.role} className="rounded-full border border-border-subtle px-2.5 py-1 text-[10px] font-bold text-text-main">
                        {role.role}: {role.activeUsersCount}
                      </span>
                    ))}
                  </div>
                ) : null}
                {(selectedProperty.usersPermissions?.risks?.length || 0) > 0 ? (
                  <ul className="space-y-1.5 mb-3">
                    {selectedProperty.usersPermissions?.risks.slice(0, 5).map((risk) => (
                      <li key={risk} className="text-xs font-semibold text-amber-700 leading-relaxed">{risk}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs font-bold text-text-muted mb-3">Nenhum risco de permissionamento destacado.</p>
                )}
                {selectedProperty.usersPermissions?.recommendations?.[0] && (
                  <p className="text-xs font-semibold text-text-main leading-relaxed">
                    {selectedProperty.usersPermissions.recommendations[0]}
                  </p>
                )}
              </section>
              <section className="border border-border-subtle rounded-2xl p-4">
                <div className="flex items-start justify-between gap-3 mb-3">
                  <div>
                    <p className="text-[9px] font-black uppercase tracking-widest text-text-muted">Disponibilidade e calendario</p>
                    <p className="text-xs font-bold text-text-main mt-1">
                      {selectedProperty.availability?.summary || "Sem leitura de disponibilidade para esta propriedade."}
                    </p>
                  </div>
                  <span className={`border px-2 py-0.5 rounded-full text-[8px] font-black uppercase tracking-widest ${statusTone(selectedProperty.availability?.status)}`}>
                    {selectedProperty.availability?.status || "unavailable"}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-2 mb-3">
                  <div className="rounded-xl bg-surface-muted/40 px-3 py-2">
                    <p className="text-[9px] font-black uppercase tracking-widest text-text-muted">30 dias</p>
                    <p className="text-sm font-black text-text-main">{selectedProperty.availability?.coverage?.next30Days ?? 0}%</p>
                  </div>
                  <div className="rounded-xl bg-surface-muted/40 px-3 py-2">
                    <p className="text-[9px] font-black uppercase tracking-widest text-text-muted">60 dias</p>
                    <p className="text-sm font-black text-text-main">{selectedProperty.availability?.coverage?.next60Days ?? 0}%</p>
                  </div>
                  <div className="rounded-xl bg-surface-muted/40 px-3 py-2">
                    <p className="text-[9px] font-black uppercase tracking-widest text-text-muted">90 dias</p>
                    <p className="text-sm font-black text-text-main">{selectedProperty.availability?.coverage?.next90Days ?? 0}%</p>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2 mb-3">
                  <div className="rounded-xl bg-surface-muted/40 px-3 py-2">
                    <p className="text-[9px] font-black uppercase tracking-widest text-text-muted">Unidades ativas</p>
                    <p className="text-sm font-black text-text-main">{selectedProperty.availability?.inventory?.activeRoomsCount ?? 0}</p>
                  </div>
                  <div className="rounded-xl bg-surface-muted/40 px-3 py-2">
                    <p className="text-[9px] font-black uppercase tracking-widest text-text-muted">Room types ativos</p>
                    <p className="text-sm font-black text-text-main">{selectedProperty.availability?.inventory?.activeRoomTypesCount ?? 0}</p>
                  </div>
                </div>
                {selectedProperty.availability?.availabilitySignals?.length ? (
                  <ul className="space-y-1.5 mb-3">
                    {selectedProperty.availability.availabilitySignals.slice(0, 4).map((signal) => (
                      <li key={signal} className="text-xs font-semibold text-text-muted leading-relaxed">{signal}</li>
                    ))}
                  </ul>
                ) : null}
                {(selectedProperty.availability?.blockingIssues?.length || 0) > 0 ? (
                  <ul className="space-y-1.5 mb-3">
                    {selectedProperty.availability?.blockingIssues.slice(0, 5).map((issue) => (
                      <li key={issue} className="text-xs font-semibold text-amber-700 leading-relaxed">{issue}</li>
                    ))}
                  </ul>
                ) : (selectedProperty.availability?.warnings?.length || 0) > 0 ? (
                  <ul className="space-y-1.5 mb-3">
                    {selectedProperty.availability?.warnings.slice(0, 5).map((warning) => (
                      <li key={warning} className="text-xs font-semibold text-text-muted leading-relaxed">{warning}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs font-bold text-text-muted mb-3">Nenhum bloqueio de disponibilidade destacado.</p>
                )}
                <div className="flex flex-wrap gap-2 mb-3">
                  <span className="rounded-full border border-border-subtle px-2.5 py-1 text-[10px] font-bold text-text-main">
                    Sem venda: {selectedProperty.availability?.missingDates?.length ?? 0}
                  </span>
                  <span className="rounded-full border border-border-subtle px-2.5 py-1 text-[10px] font-bold text-text-main">
                    Bloqueadas: {selectedProperty.availability?.blockedDates?.length ?? 0}
                  </span>
                  <span className="rounded-full border border-border-subtle px-2.5 py-1 text-[10px] font-bold text-text-main">
                    Esgotadas: {selectedProperty.availability?.soldOutDates?.length ?? 0}
                  </span>
                  <span className="rounded-full border border-border-subtle px-2.5 py-1 text-[10px] font-bold text-text-main">
                    Overbooking: {selectedProperty.availability?.overbookingRisks?.length ?? 0}
                  </span>
                </div>
                {selectedProperty.availability?.recommendations?.[0] && (
                  <p className="text-xs font-semibold text-text-main leading-relaxed">
                    {selectedProperty.availability.recommendations[0]}
                  </p>
                )}
              </section>
              <section className="border border-border-subtle rounded-2xl p-4">
                <div className="flex items-start justify-between gap-3 mb-3">
                  <div>
                    <p className="text-[9px] font-black uppercase tracking-widest text-text-muted">Booking Engine</p>
                    <p className="text-xs font-bold text-text-main mt-1">
                      {selectedProperty.bookingEngine?.summary || "Sem leitura de Booking Engine para esta propriedade."}
                    </p>
                  </div>
                  <span className={`border px-2 py-0.5 rounded-full text-[8px] font-black uppercase tracking-widest ${statusTone(selectedProperty.bookingEngine?.status)}`}>
                    {selectedProperty.bookingEngine?.status || "unavailable"}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-2 mb-3">
                  <div className="rounded-xl bg-surface-muted/40 px-3 py-2">
                    <p className="text-[9px] font-black uppercase tracking-widest text-text-muted">Score</p>
                    <p className="text-sm font-black text-text-main">{selectedProperty.bookingEngine?.score ?? 0}</p>
                  </div>
                  <div className="rounded-xl bg-surface-muted/40 px-3 py-2">
                    <p className="text-[9px] font-black uppercase tracking-widest text-text-muted">Publicado</p>
                    <p className="text-sm font-black text-text-main">{selectedProperty.bookingEngine?.publicStatus?.published ? "Sim" : "Nao"}</p>
                  </div>
                  <div className="rounded-xl bg-surface-muted/40 px-3 py-2">
                    <p className="text-[9px] font-black uppercase tracking-widest text-text-muted">Link</p>
                    <p className="text-sm font-black text-text-main truncate">{selectedProperty.bookingEngine?.publicStatus?.slug || "-"}</p>
                  </div>
                </div>
                {selectedProperty.bookingEngine?.publicStatus?.publicUrl && (
                  <p className="text-[10px] font-bold text-text-muted mb-3 break-all">
                    {selectedProperty.bookingEngine.publicStatus.publicUrl}
                  </p>
                )}
                {selectedProperty.bookingEngine?.requirements?.length ? (
                  <div className="flex flex-wrap gap-2 mb-3">
                    {selectedProperty.bookingEngine.requirements.slice(0, 8).map((requirement) => (
                      <span key={requirement.key} className={`rounded-full border px-2.5 py-1 text-[10px] font-bold ${statusTone(requirement.status)}`}>
                        {requirement.label}: {requirement.status}
                      </span>
                    ))}
                  </div>
                ) : null}
                {(selectedProperty.bookingEngine?.blockingIssues?.length || 0) > 0 ? (
                  <ul className="space-y-1.5 mb-3">
                    {selectedProperty.bookingEngine?.blockingIssues.slice(0, 5).map((issue) => (
                      <li key={issue} className="text-xs font-semibold text-amber-700 leading-relaxed">{issue}</li>
                    ))}
                  </ul>
                ) : (selectedProperty.bookingEngine?.warnings?.length || 0) > 0 ? (
                  <ul className="space-y-1.5 mb-3">
                    {selectedProperty.bookingEngine?.warnings.slice(0, 5).map((warning) => (
                      <li key={warning} className="text-xs font-semibold text-text-muted leading-relaxed">{warning}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs font-bold text-text-muted mb-3">Nenhum bloqueio principal destacado.</p>
                )}
                {selectedProperty.bookingEngine?.recommendations?.[0] && (
                  <p className="text-xs font-semibold text-text-main leading-relaxed">
                    {selectedProperty.bookingEngine.recommendations[0]}
                  </p>
                )}
              </section>
              <section className="border border-border-subtle rounded-2xl p-4">
                <div className="flex items-start justify-between gap-3 mb-3">
                  <div>
                    <p className="text-[9px] font-black uppercase tracking-widest text-text-muted">Pagamentos e checkout</p>
                    <p className="text-xs font-bold text-text-main mt-1">
                      {selectedProperty.paymentsFinancial?.summary || "Sem leitura de pagamentos/checkout para esta propriedade."}
                    </p>
                  </div>
                  <span className={`border px-2 py-0.5 rounded-full text-[8px] font-black uppercase tracking-widest ${statusTone(selectedProperty.paymentsFinancial?.status)}`}>
                    {selectedProperty.paymentsFinancial?.status || "unavailable"}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-2 mb-3">
                  <div className="rounded-xl bg-surface-muted/40 px-3 py-2">
                    <p className="text-[9px] font-black uppercase tracking-widest text-text-muted">Checkout</p>
                    <p className="text-sm font-black text-text-main truncate">
                      {selectedProperty.paymentsFinancial?.checkoutReadiness?.status || "unavailable"}
                    </p>
                  </div>
                  <div className="rounded-xl bg-surface-muted/40 px-3 py-2">
                    <p className="text-[9px] font-black uppercase tracking-widest text-text-muted">Score</p>
                    <p className="text-sm font-black text-text-main">{selectedProperty.paymentsFinancial?.checkoutReadiness?.score ?? 0}</p>
                  </div>
                  <div className="rounded-xl bg-surface-muted/40 px-3 py-2">
                    <p className="text-[9px] font-black uppercase tracking-widest text-text-muted">Pagamento direto</p>
                    <p className="text-sm font-black text-text-main">
                      {selectedProperty.paymentsFinancial?.checkoutReadiness?.canAcceptDirectBookingPayment ? "Sim" : "Nao"}
                    </p>
                  </div>
                </div>
                {selectedProperty.paymentsFinancial?.paymentMethods?.length ? (
                  <div className="flex flex-wrap gap-2 mb-3">
                    {selectedProperty.paymentsFinancial.paymentMethods.filter((method) => method.enabled).slice(0, 8).map((method) => (
                      <span key={`${method.type}-${method.safeLabel}`} className={`rounded-full border px-2.5 py-1 text-[10px] font-bold ${statusTone(method.status)}`}>
                        {method.safeLabel}: {method.status}
                      </span>
                    ))}
                  </div>
                ) : null}
                {selectedProperty.paymentsFinancial?.gatewayConnections?.length ? (
                  <div className="flex flex-wrap gap-2 mb-3">
                    {selectedProperty.paymentsFinancial.gatewayConnections.slice(0, 5).map((connection) => (
                      <span key={`${connection.provider}-${connection.safeAccountLabel}`} className={`rounded-full border px-2.5 py-1 text-[10px] font-bold ${statusTone(connection.status)}`}>
                        {connection.safeAccountLabel}: {connection.status}/{connection.mode}
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs font-bold text-text-muted mb-3">Nenhum gateway conectado exibido nesta leitura.</p>
                )}
                <div className="grid grid-cols-2 gap-2 mb-3">
                  <div className="rounded-xl bg-surface-muted/40 px-3 py-2">
                    <p className="text-[9px] font-black uppercase tracking-widest text-text-muted">Pagas recentes</p>
                    <p className="text-sm font-black text-text-main">
                      {selectedProperty.paymentsFinancial?.reservationPaymentSignals?.recentPaidReservations ?? 0}
                    </p>
                  </div>
                  <div className="rounded-xl bg-surface-muted/40 px-3 py-2">
                    <p className="text-[9px] font-black uppercase tracking-widest text-text-muted">Pendentes/falhas</p>
                    <p className="text-sm font-black text-text-main">
                      {(selectedProperty.paymentsFinancial?.reservationPaymentSignals?.recentPendingPayments ?? 0) +
                        (selectedProperty.paymentsFinancial?.reservationPaymentSignals?.recentFailedPayments ?? 0)}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2 mb-3">
                  <span className="rounded-full border border-border-subtle px-2.5 py-1 text-[10px] font-bold text-text-main">
                    Politica pagamento: {selectedProperty.paymentsFinancial?.financialConfiguration?.hasPaymentPolicy ? "sim" : "nao"}
                  </span>
                  <span className="rounded-full border border-border-subtle px-2.5 py-1 text-[10px] font-bold text-text-main">
                    Cancelamento: {selectedProperty.paymentsFinancial?.financialConfiguration?.hasCancellationPolicy ? "sim" : "nao"}
                  </span>
                  <span className="rounded-full border border-border-subtle px-2.5 py-1 text-[10px] font-bold text-text-main">
                    Deposito: {selectedProperty.paymentsFinancial?.financialConfiguration?.hasDepositRule ? "sim" : "nao"}
                  </span>
                  <span className="rounded-full border border-border-subtle px-2.5 py-1 text-[10px] font-bold text-text-main">
                    Taxas/fees: {selectedProperty.paymentsFinancial?.financialConfiguration?.hasTaxesOrFeesConfig ? "sim" : "nao"}
                  </span>
                </div>
                {(selectedProperty.paymentsFinancial?.blockingIssues?.length || 0) > 0 ? (
                  <ul className="space-y-1.5 mb-3">
                    {selectedProperty.paymentsFinancial?.blockingIssues.slice(0, 5).map((issue) => (
                      <li key={issue} className="text-xs font-semibold text-amber-700 leading-relaxed">{issue}</li>
                    ))}
                  </ul>
                ) : (selectedProperty.paymentsFinancial?.warnings?.length || 0) > 0 ? (
                  <ul className="space-y-1.5 mb-3">
                    {selectedProperty.paymentsFinancial?.warnings.slice(0, 5).map((warning) => (
                      <li key={warning} className="text-xs font-semibold text-text-muted leading-relaxed">{warning}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs font-bold text-text-muted mb-3">Nenhum bloqueio de pagamentos/checkout destacado.</p>
                )}
                {selectedProperty.paymentsFinancial?.recommendations?.[0] && (
                  <p className="text-xs font-semibold text-text-main leading-relaxed">
                    {selectedProperty.paymentsFinancial.recommendations[0]}
                  </p>
                )}
              </section>
              {[
                ["Pontos bons", selectedProperty.goodSignals],
                ["Pendencias", selectedProperty.pendingItems],
                ["Riscos", selectedProperty.riskSignals],
                ["Recomendacoes", selectedProperty.recommendations],
              ].map(([title, values]) => (
                <section key={title as string} className="border border-border-subtle rounded-2xl p-4">
                  <p className="text-[9px] font-black uppercase tracking-widest text-text-muted mb-2">{title as string}</p>
                  {(values as string[]).length === 0 ? (
                    <p className="text-xs font-bold text-text-muted">Nada relevante detectado.</p>
                  ) : (
                    <ul className="space-y-1.5">
                      {(values as string[]).slice(0, 8).map((value) => (
                        <li key={value} className="text-xs font-semibold text-text-main leading-relaxed">{value}</li>
                      ))}
                    </ul>
                  )}
                </section>
              ))}
              <section className="border border-border-subtle rounded-2xl p-4">
                <div className="flex items-center justify-between gap-3 mb-3">
                  <p className="text-[9px] font-black uppercase tracking-widest text-text-muted">Historico de runs</p>
                  <button
                    type="button"
                    onClick={() => analyzeProperty(selectedProperty.propertyId)}
                    disabled={analyzingPropertyId === selectedProperty.propertyId}
                    className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-text-main text-white text-[9px] font-black uppercase tracking-widest disabled:opacity-50"
                  >
                    <RefreshCw size={12} className={analyzingPropertyId === selectedProperty.propertyId ? "animate-spin" : ""} />
                    Analisar novamente
                  </button>
                </div>
                <div className="space-y-2">
                  {selectedPropertyRuns.map((run) => (
                    <button
                      type="button"
                      key={run.runId}
                      onClick={() => setSelectedRun(run)}
                      className="w-full rounded-xl border border-border-subtle p-3 text-left hover:bg-surface-muted/30"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <p className="text-xs font-black text-text-main">{run.agent}</p>
                        <span className={`border px-2 py-0.5 rounded-full text-[8px] font-black uppercase tracking-widest ${statusTone(run.status)}`}>
                          {run.status}
                        </span>
                      </div>
                      <p className="text-[10px] font-bold text-text-muted mt-1">{formatDate(run.startedAt, lang)} - {formatDuration(run.durationMs)}</p>
                    </button>
                  ))}
                  {selectedPropertyRuns.length === 0 && <EmptyState label="Sem runs para esta propriedade." />}
                </div>
              </section>
              <ResponseBlocks response={latestAnalysis} />
            </div>
          </div>
        </div>
      )}

      {selectedRecommendation && (
        <div className="fixed inset-0 z-[185] bg-black/20 flex justify-end" role="dialog" aria-modal="true">
          <div className="w-full max-w-lg h-full bg-white shadow-2xl flex flex-col">
            <header className="p-5 border-b border-border-subtle flex items-start justify-between gap-4">
              <div>
                <p className="text-[9px] font-black uppercase tracking-[0.22em] text-text-muted">Recomendacao interna</p>
                <h2 className="text-lg font-black text-text-main mt-1">{selectedRecommendation.title || "Recomendacao"}</h2>
                <p className="text-[10px] font-bold text-text-muted mt-1">
                  {selectedRecommendation.sourceAgent || "agent"} - {selectedRecommendation.sourceTool || "origem nao informada"}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedRecommendation(null)}
                className="p-2 rounded-xl border border-border-subtle hover:bg-surface-muted"
                aria-label="Fechar recomendacao"
              >
                <X size={16} />
              </button>
            </header>
            <div className="flex-1 overflow-auto custom-scrollbar p-5 space-y-4">
              <div className="flex flex-wrap gap-2">
                <span className={`border px-2.5 py-1 rounded-full text-[9px] font-black uppercase tracking-widest ${statusTone(selectedRecommendation.priority)}`}>
                  {priorityLabel[selectedRecommendation.priority] || selectedRecommendation.priority}
                </span>
                <span className={`border px-2.5 py-1 rounded-full text-[9px] font-black uppercase tracking-widest ${statusTone(selectedRecommendation.status)}`}>
                  {recommendationStatusLabel[selectedRecommendation.status || "open"] || selectedRecommendation.status || "open"}
                </span>
                {selectedRecommendation.type && (
                  <span className="border border-border-subtle px-2.5 py-1 rounded-full text-[9px] font-black uppercase tracking-widest text-text-muted">
                    {selectedRecommendation.type}
                  </span>
                )}
              </div>
              <section className="border border-border-subtle rounded-2xl p-4">
                <p className="text-[9px] font-black uppercase tracking-widest text-text-muted mb-2">Resumo</p>
                <p className="text-sm font-semibold text-text-main leading-relaxed">{selectedRecommendation.summary || selectedRecommendation.reason}</p>
              </section>
              <section className="border border-border-subtle rounded-2xl p-4">
                <p className="text-[9px] font-black uppercase tracking-widest text-text-muted mb-2">Acao recomendada</p>
                <p className="text-sm font-semibold text-text-main leading-relaxed">{selectedRecommendation.recommendedAction}</p>
              </section>
              {selectedRecommendation.messageSuggestion && (
                <section className="border border-border-subtle rounded-2xl p-4">
                  <p className="text-[9px] font-black uppercase tracking-widest text-text-muted mb-2">Mensagem sugerida</p>
                  <p className="text-xs font-semibold text-text-main leading-relaxed">{selectedRecommendation.messageSuggestion}</p>
                  <button
                    type="button"
                    onClick={() => copyMessage(selectedRecommendation.messageSuggestion, selectedRecommendation.id)}
                    className="mt-3 inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border border-border-subtle text-[9px] font-black uppercase tracking-widest text-text-vibrant hover:text-text-main"
                  >
                    <Copy size={12} />
                    Copiar texto
                  </button>
                </section>
              )}
              {[
                ["Topicos de treinamento", selectedRecommendation.trainingTopics],
                ["Oportunidades de automacao", selectedRecommendation.automationOpportunities],
                ["Riscos detectados", selectedRecommendation.detectedRisks],
              ].map(([title, values]) => (
                <section key={title as string} className="border border-border-subtle rounded-2xl p-4">
                  <p className="text-[9px] font-black uppercase tracking-widest text-text-muted mb-2">{title as string}</p>
                  {(values as string[]).length === 0 ? (
                    <p className="text-xs font-bold text-text-muted">Nada registrado.</p>
                  ) : (
                    <ul className="space-y-1.5">
                      {(values as string[]).slice(0, 8).map((value) => (
                        <li key={value} className="text-xs font-semibold text-text-main leading-relaxed">{value}</li>
                      ))}
                    </ul>
                  )}
                </section>
              ))}
              <section className="border border-border-subtle rounded-2xl p-4">
                <p className="text-[9px] font-black uppercase tracking-widest text-text-muted mb-2">Evidencias seguras</p>
                <pre className="max-h-52 overflow-auto custom-scrollbar text-[10px] leading-relaxed text-text-muted whitespace-pre-wrap">
                  {JSON.stringify(selectedRecommendation.evidence || {}, null, 2)}
                </pre>
              </section>
              <section className="border border-border-subtle rounded-2xl p-4">
                <p className="text-[9px] font-black uppercase tracking-widest text-text-muted mb-3">Status</p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => updateRecommendationStatus(selectedRecommendation.id, "in_review")}
                    className="px-3 py-1.5 rounded-xl border border-border-subtle text-[9px] font-black uppercase tracking-widest text-text-main hover:bg-surface-muted"
                  >
                    Em revisao
                  </button>
                  <button
                    type="button"
                    onClick={() => resolveRecommendation(selectedRecommendation.id)}
                    className="px-3 py-1.5 rounded-xl border border-emerald-100 text-[9px] font-black uppercase tracking-widest text-emerald-700 hover:bg-emerald-50"
                  >
                    Resolvida
                  </button>
                  <button
                    type="button"
                    onClick={() => dismissRecommendation(selectedRecommendation.id)}
                    className="px-3 py-1.5 rounded-xl border border-red-100 text-[9px] font-black uppercase tracking-widest text-red-700 hover:bg-red-50"
                  >
                    Dispensada
                  </button>
                </div>
              </section>
              <p className="text-[10px] font-bold text-text-muted">
                Criada em {formatDate(selectedRecommendation.createdAt, lang)} - Atualizada em {formatDate(selectedRecommendation.updatedAt, lang)}
              </p>
            </div>
          </div>
        </div>
      )}

      {selectedRun && (
        <div className="fixed inset-0 z-[190] bg-black/20 flex justify-end" role="dialog" aria-modal="true">
          <div className="w-full max-w-lg h-full bg-white shadow-2xl flex flex-col">
            <header className="p-5 border-b border-border-subtle flex items-start justify-between gap-4">
              <div>
                <p className="text-[9px] font-black uppercase tracking-[0.22em] text-text-muted">Execucao do agente</p>
                <h2 className="text-lg font-black text-text-main mt-1">{selectedRun.agent}</h2>
                <p className="text-[10px] font-bold text-text-muted mt-1">{formatDate(selectedRun.startedAt, lang)}</p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedRun(null)}
                className="p-2 rounded-xl border border-border-subtle hover:bg-surface-muted"
                aria-label="Fechar run"
              >
                <X size={16} />
              </button>
            </header>
            <div className="flex-1 overflow-auto custom-scrollbar p-5 space-y-4">
              <section className="border border-border-subtle rounded-2xl p-4">
                <p className="text-[9px] font-black uppercase tracking-widest text-text-muted mb-2">Resumo</p>
                <p className="text-sm font-semibold text-text-main leading-relaxed">{selectedRun.summary || "Run registrado sem resumo adicional."}</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <span className={`border px-2.5 py-1 rounded-full text-[9px] font-black uppercase tracking-widest ${statusTone(selectedRun.status)}`}>{selectedRun.status}</span>
                  <span className="border border-border-subtle px-2.5 py-1 rounded-full text-[9px] font-black uppercase tracking-widest text-text-muted">
                    {selectedRun.readOnly ? "Read-only" : "Nao read-only"}
                  </span>
                  <span className="border border-border-subtle px-2.5 py-1 rounded-full text-[9px] font-black uppercase tracking-widest text-text-muted">
                    {formatDuration(selectedRun.durationMs)}
                  </span>
                </div>
              </section>
              <section className="border border-border-subtle rounded-2xl p-4">
                <p className="text-[9px] font-black uppercase tracking-widest text-text-muted mb-3">Tools chamadas</p>
                <div className="space-y-2">
                  {selectedRun.toolCalls.map((tool) => (
                    <div key={tool.id} className="rounded-xl bg-surface-muted/30 p-3">
                      <div className="flex items-center justify-between gap-3">
                        <p className="text-xs font-black text-text-main">{tool.toolName}</p>
                        <span className={`border px-2 py-0.5 rounded-full text-[8px] font-black uppercase tracking-widest ${statusTone(tool.status)}`}>
                          {tool.status}
                        </span>
                      </div>
                      {tool.errorCode && <p className="mt-1 text-[10px] font-bold text-red-700">{tool.errorCode}</p>}
                    </div>
                  ))}
                  {selectedRun.toolCalls.length === 0 && <EmptyState label="Nenhuma tool chamada." />}
                </div>
              </section>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default RoomixAgentCenter;
