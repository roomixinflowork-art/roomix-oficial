// Roomix Agent Foundation — data retention & privacy (LGPD) mechanism.
//
// SAFE BY DEFAULT:
//   • Nothing is deleted automatically. The executor only deletes when it is
//     EXPLICITLY applied (apply:true) AND the category is enabled AND not
//     protected. The default policy has every purge disabled (dry-run).
//   • approval_requests and audit logs are PROTECTED — never purged here.
//   • Scope is per category; the planner reports exactly what WOULD be
//     deleted before anything happens.
//   • Every dry-run and every purge is auditable (no secrets / no PII in
//     the audit metadata).
//
// The mechanism is DB-agnostic: it operates through an injected
// AgentRetentionStore (count/delete by age), so it is fully unit-testable
// without a database and can be wired to SQLite/Postgres later without
// changing this policy logic.

export type AgentDataCategory =
  | "operational_log"
  | "audit_log"
  | "message"
  | "memory"
  | "recommendation"
  | "tool_call"
  | "approval"
  | "metric"
  | "error"
  | "trace";

export type PiiExposure = "none" | "minimized" | "possible";

export type RetentionRule = {
  category: AgentDataCategory;
  /** Backing agent_* table, or null when the category has no table yet. */
  table: string | null;
  /** Days to keep; null = keep indefinitely (no time-based purge). */
  retentionDays: number | null;
  /** Protected categories are NEVER purged by this mechanism. */
  protected: boolean;
  /** Per-category purge switch. Default false (purge disabled). */
  enabled: boolean;
  pii: PiiExposure;
  purpose: string;
};

// Conservative defaults: every purge disabled; approvals + audit protected.
// Retention windows are documented defaults, not legal advice — tune per
// the operator's LGPD assessment (see AGENT_DATA_GOVERNANCE.md).
export const DEFAULT_AGENT_RETENTION_POLICY: Record<AgentDataCategory, RetentionRule> = {
  operational_log: { category: "operational_log", table: "agent_runs", retentionDays: 180, protected: false, enabled: false, pii: "minimized", purpose: "Run lifecycle / observability." },
  message: { category: "message", table: "agent_messages", retentionDays: 90, protected: false, enabled: false, pii: "minimized", purpose: "Chat turns (user/assistant)." },
  tool_call: { category: "tool_call", table: "agent_tool_calls", retentionDays: 180, protected: false, enabled: false, pii: "minimized", purpose: "Per-tool audit of inputs/outputs (sanitized)." },
  audit_log: { category: "audit_log", table: "agent_audit_logs", retentionDays: null, protected: true, enabled: false, pii: "minimized", purpose: "Agent audit trail — compliance evidence." },
  approval: { category: "approval", table: "approval_requests", retentionDays: null, protected: true, enabled: false, pii: "possible", purpose: "Human-in-the-loop governance record." },
  recommendation: { category: "recommendation", table: "agent_recommendations", retentionDays: null, protected: false, enabled: false, pii: "minimized", purpose: "Insight/recommendation feed (business value)." },
  memory: { category: "memory", table: null, retentionDays: null, protected: false, enabled: false, pii: "none", purpose: "No persistent agent memory table exists (stateless per request)." },
  metric: { category: "metric", table: null, retentionDays: null, protected: false, enabled: false, pii: "none", purpose: "Operational metrics (no dedicated agent table)." },
  error: { category: "error", table: null, retentionDays: null, protected: false, enabled: false, pii: "minimized", purpose: "Error records (captured in tool_call/audit)." },
  trace: { category: "trace", table: null, retentionDays: null, protected: false, enabled: false, pii: "none", purpose: "Request/trace ids (carried in metadata, not a table)." },
};

export type AgentRetentionStore = {
  countOlderThan(table: string, cutoffIso: string): Promise<number>;
  deleteOlderThan(table: string, cutoffIso: string): Promise<number>;
};

export type RetentionAuditFn = (
  event: "agent_retention_dry_run" | "agent_retention_purge",
  metadata: Record<string, unknown>,
) => Promise<void>;

export type RetentionPlanItem = {
  category: AgentDataCategory;
  table: string | null;
  retentionDays: number | null;
  cutoffIso: string | null;
  protected: boolean;
  enabled: boolean;
  /** Rows currently eligible (older than cutoff). 0 when no table/window. */
  eligible: number;
  /** Whether this run will actually delete (apply + enabled + !protected + table + window). */
  willDelete: boolean;
};

export type RetentionRunResult = {
  apply: boolean;
  generatedAt: string;
  plan: RetentionPlanItem[];
  deletedByCategory: Partial<Record<AgentDataCategory, number>>;
  totalDeleted: number;
};

const cutoffFor = (now: Date, retentionDays: number | null): string | null =>
  retentionDays == null ? null : new Date(now.getTime() - retentionDays * 86_400_000).toISOString();

export const planAgentDataRetention = async ({
  store,
  policy = DEFAULT_AGENT_RETENTION_POLICY,
  now = new Date(),
  apply = false,
}: {
  store: AgentRetentionStore;
  policy?: Record<AgentDataCategory, RetentionRule>;
  now?: Date;
  apply?: boolean;
}): Promise<RetentionPlanItem[]> => {
  const items: RetentionPlanItem[] = [];
  for (const rule of Object.values(policy)) {
    const cutoffIso = cutoffFor(now, rule.retentionDays);
    const hasWindow = Boolean(rule.table && cutoffIso);
    const eligible = hasWindow ? await store.countOlderThan(rule.table as string, cutoffIso as string) : 0;
    const willDelete = Boolean(apply && rule.enabled && !rule.protected && hasWindow && eligible > 0);
    items.push({
      category: rule.category,
      table: rule.table,
      retentionDays: rule.retentionDays,
      cutoffIso,
      protected: rule.protected,
      enabled: rule.enabled,
      eligible,
      willDelete,
    });
  }
  return items;
};

export const executeAgentDataRetention = async ({
  store,
  policy = DEFAULT_AGENT_RETENTION_POLICY,
  now = new Date(),
  apply = false,
  audit,
}: {
  store: AgentRetentionStore;
  policy?: Record<AgentDataCategory, RetentionRule>;
  now?: Date;
  apply?: boolean;
  audit?: RetentionAuditFn;
}): Promise<RetentionRunResult> => {
  const generatedAt = now.toISOString();
  const plan = await planAgentDataRetention({ store, policy, now, apply });
  const deletedByCategory: Partial<Record<AgentDataCategory, number>> = {};
  let totalDeleted = 0;

  for (const item of plan) {
    if (!item.willDelete || !item.table || !item.cutoffIso) continue;
    // Defense in depth: never delete a protected category even if a caller
    // mis-toggled the policy.
    if (item.protected) continue;
    const deleted = await store.deleteOlderThan(item.table, item.cutoffIso);
    deletedByCategory[item.category] = deleted;
    totalDeleted += deleted;
    if (audit) {
      await audit("agent_retention_purge", {
        category: item.category,
        table: item.table,
        cutoffIso: item.cutoffIso,
        deleted,
      });
    }
  }

  if (!apply && audit) {
    await audit("agent_retention_dry_run", {
      eligibleByCategory: Object.fromEntries(plan.map((p) => [p.category, p.eligible])),
      generatedAt,
    });
  }

  return { apply, generatedAt, plan, deletedByCategory, totalDeleted };
};

/** Read the operator's enable switch. Disabled unless explicitly "true". */
export const isAgentRetentionEnabled = (): boolean =>
  String(process.env.ROOMIX_AGENT_RETENTION_ENABLED || "").trim().toLowerCase() === "true";
