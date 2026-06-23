// Roomix Agent Operational Loops — REAL executors.
//
// These run real, read-only, codebase-level analyzers that already exist:
//   • buildAgentModuleCoverageReport — static module/coverage analyzer (33 modules)
//   • buildTenantIsolationAuditReport — static security/tenant-isolation audit
// They need NO DB connection and NO property scope, so a platform-level loop
// produces honest, evidence-backed results. Property-specific DEEP metrics that
// require a single property scope are reported as "insufficient_data" with a
// recommendation to run the per-property analysis (Agent Center), never as a
// system error. No external write, no domain mutation, no external calls.

import fs from "node:fs";
import path from "node:path";
import { buildAgentModuleCoverageReport, type AgentModuleCoverageItem } from "../moduleCoverage.ts";
import { buildTenantIsolationAuditReport, type SecurityFinding } from "../securityAudit.ts";
import { registerLoopExecutor } from "./loopRuntime.ts";
import type {
  LoopExecutionResult,
  LoopExecutor,
  LoopFinding,
  LoopModuleResult,
  ModuleReadiness,
} from "./loopTypes.ts";

export const SYSTEM_READINESS_LOOP_ID = "roomix-system-readiness";
export const PROPERTY_OPS_LOOP_ID = "property-operations-watch";
export const SECURITY_COMPLIANCE_LOOP_ID = "security-compliance-watch";

const HEALTHY_SUMMARY = "Nenhuma falha acionável encontrada. Verificação concluída com sucesso.";

// Map a module-coverage item to the official readiness taxonomy. Absence of a
// client/data is NEVER a system error — it becomes not_confirmed / no_configuration.
const readinessFor = (item: AgentModuleCoverageItem): ModuleReadiness => {
  if (!item.exists) return "unavailable";
  if (!item.realData) return "not_confirmed";
  let r: ModuleReadiness;
  switch (item.coverage) {
    case "complete":
    case "good":
      r = "healthy";
      break;
    case "partial":
      r = "degraded";
      break;
    case "basic":
      r = "incomplete";
      break;
    case "none":
      r = item.agentAware ? "no_configuration" : "incomplete";
      break;
    default:
      r = "not_confirmed";
  }
  // A confirmed tenant-guard / sanitization gap downgrades a "healthy" module.
  if (r === "healthy" && (!item.tenantGuard || !item.sanitized)) r = "degraded";
  return r;
};

const toModuleResult = (label: string, item: AgentModuleCoverageItem | undefined): LoopModuleResult => {
  if (!item) {
    return {
      module: label,
      readiness: "not_confirmed",
      evidence: "Sem entrada de cobertura dedicada (não confirmado por varredura).",
      origin: "code:moduleCoverage",
      impact: "Não foi possível confirmar o estado a partir do scan atual.",
      recommendedAction: "Adicionar cobertura/observabilidade dedicada para este módulo.",
    };
  }
  const readiness = readinessFor(item);
  return {
    module: label,
    readiness,
    evidence: item.sourceEvidence[0] || item.label,
    origin: "code:moduleCoverage",
    impact:
      readiness === "healthy"
        ? "Sem impacto observado."
        : item.limitations[0] || "Cobertura/observabilidade incompleta.",
    recommendedAction: readiness === "healthy" ? "Manter." : item.nextToolNeeded || "Revisar configuração/cobertura.",
  };
};

const findingSeverity = (s: SecurityFinding["severity"]): LoopFinding["severity"] =>
  s === "critical" || s === "high" ? "high" : s === "medium" ? "medium" : s === "low" ? "low" : "info";

const auditFindings = (root: string): { findings: LoopFinding[]; overallRisk: string; positives: number } => {
  const report = buildTenantIsolationAuditReport(root, "codebase");
  const findings: LoopFinding[] = report.findings.map((f) => ({
    title: f.title,
    severity: findingSeverity(f.severity),
    detail: f.impact || f.recommendation || "",
    evidence: f.file || f.endpoint || undefined,
  }));
  return { findings, overallRisk: String(report.overallRisk), positives: report.positiveControls.length };
};

const statusFromModules = (
  modules: LoopModuleResult[],
  findings: LoopFinding[],
): LoopExecutionResult["status"] => {
  if (findings.some((f) => f.severity === "high")) return "degraded";
  if (modules.some((m) => m.readiness === "degraded" || m.readiness === "unavailable")) return "findings";
  if (findings.length > 0) return "findings";
  return "healthy";
};

// ---- 1. System Readiness --------------------------------------------------

const REQUIRED_MODULES: Array<{ label: string; key: string | null }> = [
  { label: "Propriedades", key: "properties" },
  { label: "Usuários e permissões", key: "users_permissions" },
  { label: "Reservas", key: "reservations" },
  { label: "Disponibilidade", key: "availability" },
  { label: "Booking Engine", key: "booking_engine" },
  { label: "Channel Manager", key: "channel_manager" },
  { label: "Overbookings", key: null },
  { label: "FNRH / Compliance", key: "fnrh" },
  { label: "Pagamentos e faturas", key: "payments" },
  { label: "Solicitações", key: "commercial_requests" },
  { label: "Automações", key: "messages_automations" },
  { label: "Agentes", key: "agent_center" },
  { label: "Auditoria", key: "audit_logs" },
  { label: "Integrações", key: "integrations" },
  { label: "APIs internas", key: null },
  { label: "Jobs", key: null },
  { label: "Filas", key: "channel_manager" },
];

export const systemReadinessExecutor: LoopExecutor = async ({ now }) => {
  const root = process.cwd();
  const coverage = buildAgentModuleCoverageReport(root);
  const byKey = new Map(coverage.modules.map((m) => [m.module, m]));
  const lastChecked = now.toISOString();
  const modules: LoopModuleResult[] = REQUIRED_MODULES.map((req) =>
    ({ ...toModuleResult(req.label, req.key ? byKey.get(req.key) : undefined), ...{} }),
  ).map((m) => ({ ...m, evidence: `${m.evidence} · últ. verificação ${lastChecked}` }));

  const { findings, overallRisk } = auditFindings(root);
  const status = statusFromModules(modules, findings);
  const degraded = modules.filter((m) => m.readiness === "degraded" || m.readiness === "unavailable").length;
  const notConfirmed = modules.filter((m) => m.readiness === "not_confirmed").length;
  const summary =
    status === "healthy"
      ? HEALTHY_SUMMARY
      : `Prontidão verificada: ${degraded} módulo(s) degradado(s)/indisponível(is), ${notConfirmed} não confirmado(s); risco de segurança ${overallRisk}.`;
  return { status, summary, modules, findings, tokens: 0 };
};

// ---- 2. Property Operations Watch -----------------------------------------

const PROPERTY_MODULE_KEYS = [
  "properties", "reservations", "availability", "rates", "booking_engine",
  "payments", "rooms_units", "room_types", "fnrh", "housekeeping", "checkin", "reservation_calendar",
];

export const propertyOpsExecutor: LoopExecutor = async ({ now }) => {
  const root = process.cwd();
  const coverage = buildAgentModuleCoverageReport(root);
  const byKey = new Map(coverage.modules.map((m) => [m.module, m]));
  const lastChecked = now.toISOString();
  const modules: LoopModuleResult[] = PROPERTY_MODULE_KEYS.map((key) => {
    const item = byKey.get(key);
    const base = toModuleResult(item?.label || key, item);
    return { ...base, evidence: `${base.evidence} · últ. verificação ${lastChecked}` };
  });
  // Internal recommendations (findings) for operational coverage gaps.
  const findings: LoopFinding[] = modules
    .filter((m) => m.readiness === "degraded" || m.readiness === "incomplete" || m.readiness === "no_configuration")
    .map((m) => ({ title: `Cobertura operacional: ${m.module}`, severity: "medium", detail: m.impact, evidence: m.module }));
  // Per-property deep metrics require a single property scope (not available in a platform loop).
  findings.push({
    title: "Métricas operacionais por propriedade exigem escopo de propriedade",
    severity: "info",
    detail: "Execução de nível de plataforma: análise profunda por propriedade deve ser disparada via Agent Center (análise da propriedade).",
  });
  const status: LoopExecutionResult["status"] = findings.some((f) => f.severity === "medium") ? "findings" : "healthy";
  const summary = status === "healthy" ? HEALTHY_SUMMARY : `Recomendações internas: ${findings.filter((f) => f.severity === "medium").length} lacuna(s) de cobertura operacional.`;
  return { status, summary, modules, findings, tokens: 0 };
};

// ---- 3. Security Compliance Watch -----------------------------------------

export const securityComplianceExecutor: LoopExecutor = async ({ now }) => {
  const root = process.cwd();
  const { findings, overallRisk, positives } = auditFindings(root);
  const coverage = buildAgentModuleCoverageReport(root);
  const lastChecked = now.toISOString();
  // Surface modules with confirmed tenant-guard / sanitization gaps.
  const modules: LoopModuleResult[] = coverage.modules
    .filter((m) => m.exists && (!m.tenantGuard || !m.sanitized))
    .map((m) => ({
      module: m.label,
      readiness: "degraded" as ModuleReadiness,
      evidence: `${(m.tenantGuard ? "" : "sem tenant guard ") + (m.sanitized ? "" : "sem sanitização")}`.trim() || m.label,
      origin: "code:moduleCoverage",
      impact: "Possível exposição de isolamento/dados.",
      recommendedAction: m.nextToolNeeded || "Adicionar guard/sanitização.",
    }))
    .map((m) => ({ ...m, evidence: `${m.evidence} · últ. verificação ${lastChecked}` }));
  const high = findings.filter((f) => f.severity === "high").length;
  const status: LoopExecutionResult["status"] =
    high > 0 ? "degraded" : findings.length > 0 || modules.length > 0 ? "findings" : "healthy";
  const summary =
    status === "healthy"
      ? `${HEALTHY_SUMMARY} (${positives} controles confirmados, risco ${overallRisk})`
      : `Auditoria de segurança: risco ${overallRisk}, ${high} achado(s) alto(s)/crítico(s), ${modules.length} módulo(s) com gap de guard/sanitização.`;
  return { status, summary, modules, findings, tokens: 0 };
};

// ---- 4. Loop Engineering — ENGINEERING_REPORT (read-only, no executor) -----

export const ENGINEERING_REPORT_LOOP_ID = "loop-engineering-report";

// Honest: no durable engineering executor exists (no queue/cron/edge-fn/
// Octokit/Claude-Code/Ruflo) and no GitHub API access is configured. This
// report correlates only locally-available, re-derivable signals:
// module-coverage + tenant-isolation audit + the cached security-gate report.
// It NEVER pretends to reach GitHub/CI/PRs, and ENGINEERING_DRAFT_PR stays
// blocked by the runtime.
export const engineeringReportExecutor: LoopExecutor = async () => {
  const root = process.cwd();
  const coverage = buildAgentModuleCoverageReport(root);
  const { findings: secFindings, overallRisk } = auditFindings(root);

  let gateStatus = "missing";
  try {
    const reportPath = path.join(root, "tmp", "agent-security-gate-report.json");
    if (fs.existsSync(reportPath)) {
      const parsed = JSON.parse(fs.readFileSync(reportPath, "utf8")) as { status?: unknown };
      gateStatus = String(parsed.status ?? "unknown");
    }
  } catch {
    gateStatus = "unreadable";
  }

  const findings: LoopFinding[] = [];
  for (const m of coverage.modules.filter((x) => x.exists && x.coverage === "none").slice(0, 10)) {
    findings.push({ title: `Sem cobertura de agente: ${m.label}`, severity: "low", detail: m.limitations[0] || "", evidence: m.module });
  }
  for (const f of secFindings.filter((x) => x.severity === "high")) findings.push(f);

  const status: LoopExecutionResult["status"] = findings.some((f) => f.severity === "high")
    ? "degraded"
    : findings.length > 0
      ? "findings"
      : "healthy";
  const tail = "Executor de engenharia não configurado — modo: relatório interno; criação de PR rascunho indisponível por política e infraestrutura.";
  const summary =
    status === "healthy"
      ? `${HEALTHY_SUMMARY} (security-gate: ${gateStatus}, risco ${overallRisk}). ${tail}`
      : `Relatório de engenharia: ${findings.length} item(ns) (security-gate: ${gateStatus}, risco ${overallRisk}). ${tail}`;
  return { status, summary, findings, modules: [], tokens: 0 };
};

// ---- Registration ---------------------------------------------------------

export const registerAllLoopExecutors = () => {
  registerLoopExecutor(SYSTEM_READINESS_LOOP_ID, systemReadinessExecutor);
  registerLoopExecutor(PROPERTY_OPS_LOOP_ID, propertyOpsExecutor);
  registerLoopExecutor(SECURITY_COMPLIANCE_LOOP_ID, securityComplianceExecutor);
  registerLoopExecutor(ENGINEERING_REPORT_LOOP_ID, engineeringReportExecutor);
};
