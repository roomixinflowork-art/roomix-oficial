import type { ApprovalRequestRecord, ApprovalRiskLevel } from "./db/approvalRequestsRepository.ts";

// Maps an approved approval_request to the existing backend operation that
// fulfils it. The dispatcher is the ONLY place a gated action turns into a
// real effect, and it runs exclusively on rows that already reached
// status = 'approved'. An action that is not wired returns ACTION_NOT_WIRED
// (recorded as execution failure) instead of silently doing nothing.
//
// Phase 1 wires a single, deliberately inert action — insight.publish — to
// validate the approve->execute->audit path end to end without mutating any
// domain table. overbooking.resolve is catalogued but intentionally NOT wired
// yet; it is deferred to a later homolog step once the queue/RBAC/audit path
// is proven.

export type ApprovalAuditFn = (action: string, metadata: Record<string, unknown>) => Promise<void>;

export type ApprovalExecutorDeps = {
  // Records an audit entry attributed to the proposing agent (SPEC §3.6:
  // every execution has an audit row with actor = agent).
  recordAgentAudit: ApprovalAuditFn;
};

export type ApprovalExecutionOutcome =
  | { status: "executed"; result: Record<string, unknown> }
  | { status: "failed"; error: string; result?: Record<string, unknown> };

type ApprovalActionExecutor = (
  record: ApprovalRequestRecord,
  deps: ApprovalExecutorDeps,
) => Promise<Record<string, unknown>>;

export type ApprovalActionDefinition = {
  actionType: string;
  wired: boolean;
  riskLevel: ApprovalRiskLevel;
  description: string;
  execute?: ApprovalActionExecutor;
};

const cleanString = (value: unknown, max: number) => {
  const text = String(value ?? "");
  let out = "";
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    out += code < 0x20 || code === 0x7f ? " " : ch;
  }
  return out.replace(/\s+/g, " ").trim().slice(0, max);
};

// insight.publish — inert by design. It only emits an agent-attributed audit
// entry describing the insight; it never writes to a domain table. This is the
// first (and in Phase 1 the only) wired gated action.
const executeInsightPublish: ApprovalActionExecutor = async (record, deps) => {
  const payload = record.payload || {};
  const insight = {
    title: cleanString(payload.title ?? "Agent insight", 200) || "Agent insight",
    body: cleanString(payload.body ?? payload.summary ?? "", 2000),
    severity: cleanString(payload.severity ?? "info", 24) || "info",
  };
  await deps.recordAgentAudit("agent.insight.published", {
    approvalId: record.id,
    agentId: record.agentId,
    actionType: record.actionType,
    payloadHash: record.payloadHash,
    propertyId: record.propertyId,
    insight,
  });
  return { published: true, insight };
};

const ACTION_CATALOG: ApprovalActionDefinition[] = [
  {
    actionType: "insight.publish",
    wired: true,
    riskLevel: "low",
    description: "Publish an agent-generated insight/summary to the audit trail (no domain mutation).",
    execute: executeInsightPublish,
  },
  {
    actionType: "overbooking.resolve",
    wired: false,
    riskLevel: "high",
    description: "Resolve an open overbooking incident via the existing resolution service. Deferred — not wired in Phase 1.",
  },
  // Billing & Payments Core (Fase A) — ações financeiras sensíveis do Domínio A
  // (assinatura Roomix). Catalogadas como DEFERRED (wired:false, sem `execute`):
  // aparecem como "exige aprovação humana" e o dispatcher devolve ACTION_NOT_WIRED
  // se alguém tentar executá-las. Serão ligadas em fases futuras (executor +
  // auditoria + evidência). NUNCA tocam o Domínio B (pagamentos dos hotéis).
  {
    actionType: "billing.invoice.issue",
    wired: false,
    riskLevel: "medium",
    description: "Emitir fatura manual da assinatura Roomix. Deferred — exige aprovacao humana; sem efeito real na Fase A.",
  },
  {
    actionType: "billing.plan.change",
    wired: false,
    riskLevel: "medium",
    description: "Alterar plano de uma assinatura Roomix. Deferred — exige aprovacao humana; sem efeito real na Fase A.",
  },
  {
    actionType: "billing.invoice.mark_paid",
    wired: false,
    riskLevel: "high",
    description: "Baixa manual de fatura como paga (somente com evidencia valida). Deferred — exige aprovacao humana; sem efeito real na Fase A.",
  },
  {
    actionType: "billing.invoice.cancel",
    wired: false,
    riskLevel: "medium",
    description: "Cancelar/anular uma fatura da assinatura Roomix. Deferred — exige aprovacao humana; sem efeito real na Fase A.",
  },
  {
    actionType: "billing.writeoff",
    wired: false,
    riskLevel: "high",
    description: "Baixa contabil (write-off) de fatura inadimplente. Deferred — exige aprovacao humana; sem efeito real na Fase A.",
  },
  {
    actionType: "billing.refund",
    wired: false,
    riskLevel: "high",
    description: "Reembolso de cobranca da assinatura Roomix. Deferred — exige aprovacao humana; sem efeito real na Fase A.",
  },
];

const CATALOG_BY_TYPE = new Map(ACTION_CATALOG.map((def) => [def.actionType, def]));

export const getApprovalActionDefinition = (actionType: string): ApprovalActionDefinition | undefined =>
  CATALOG_BY_TYPE.get(actionType);

export const listApprovalActionCatalog = (): Array<Omit<ApprovalActionDefinition, "execute">> =>
  ACTION_CATALOG.map(({ execute: _execute, ...rest }) => rest);

// Execute an APPROVED proposal. Caller (the approve route) must pass a record
// whose status is already 'approved'; this function re-checks as defense in
// depth and never executes anything that is not approved + wired.
export const dispatchApprovedAction = async (
  record: ApprovalRequestRecord,
  deps: ApprovalExecutorDeps,
): Promise<ApprovalExecutionOutcome> => {
  if (record.status !== "approved") {
    return { status: "failed", error: "ACTION_NOT_APPROVED" };
  }
  const def = CATALOG_BY_TYPE.get(record.actionType);
  if (!def) {
    return { status: "failed", error: "ACTION_UNKNOWN" };
  }
  if (!def.wired || !def.execute) {
    return { status: "failed", error: "ACTION_NOT_WIRED" };
  }
  try {
    const result = await def.execute(record, deps);
    return { status: "executed", result };
  } catch (error) {
    return {
      status: "failed",
      error: error instanceof Error ? error.message : "ACTION_EXECUTION_ERROR",
    };
  }
};
